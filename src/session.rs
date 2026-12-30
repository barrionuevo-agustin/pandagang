use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, close_code};
use futures_util::{SinkExt, StreamExt};
use tokio::net::UnixStream;
use tokio::sync::{OwnedSemaphorePermit, oneshot};
use tokio::time::{Instant, sleep, timeout, timeout_at};
use tokio_tungstenite::tungstenite::{Message as EngineMessage, protocol::WebSocketConfig};
use tokio_tungstenite::{WebSocketStream, client_async_with_config};
use tokio_util::sync::CancellationToken;

use crate::config::{Config, ProxyProfile};
use crate::engine::{Job, Lightpanda};
use crate::metrics::Metrics;

pub(crate) const BUFFER_SIZE: usize = 16 * 1024;
pub(crate) const MESSAGE_LIMIT: usize = 1024 * 1024;
pub(crate) const MAX_WRITE_BUFFER: usize = BUFFER_SIZE + MESSAGE_LIMIT + 1024;
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const CLOSE_TIMEOUT: Duration = Duration::from_millis(200);

pub(crate) type EngineSocket = WebSocketStream<UnixStream>;

pub(crate) enum StartError {
    Failed,
    Timeout,
    Draining,
}

pub(crate) struct Upgrade {
    pub ready: oneshot::Sender<Result<(), StartError>>,
    pub client: oneshot::Receiver<WebSocket>,
}

pub(crate) async fn supervise(
    config: Arc<Config>,
    proxy: ProxyProfile,
    draining: CancellationToken,
    stop: CancellationToken,
    permit: OwnedSemaphorePermit,
    Upgrade { mut ready, client }: Upgrade,
    metrics: Option<Arc<Metrics>>,
) {
    if draining.is_cancelled() {
        let _ = ready.send(Err(StartError::Draining));
        return;
    }
    if ready.is_closed() {
        return;
    }

    let started = Instant::now();
    let deadline = started + Duration::from_millis(config.startup_timeout_ms);
    let mut process = match Lightpanda::spawn(&config, &proxy, Job::Cdp, permit) {
        Ok(process) => process,
        Err(error) => {
            tracing::warn!(%error, "lightpanda spawn failed");
            if let Some(metrics) = &metrics {
                metrics.startup_failures.inc();
            }
            let _ = ready.send(Err(StartError::Failed));
            return;
        }
    };

    let startup = tokio::select! {
        biased;
        _ = draining.cancelled() => Err(StartError::Draining),
        _ = ready.closed() => { process.stop().await; return; }
        result = process.child.wait() => {
            process.reaped = result.is_ok();
            tracing::warn!(pid = process.pid, ?result, "lightpanda exited during startup");
            Err(StartError::Failed)
        }
        result = timeout_at(deadline, connect_engine(&process.socket, MESSAGE_LIMIT)) => match result {
            Ok(Ok(socket)) => Ok(socket),
            Ok(Err(error)) => {
                tracing::warn!(pid = process.pid, %error, "lightpanda handshake failed");
                Err(StartError::Failed)
            }
            Err(_) => Err(StartError::Timeout),
        },
    };

    let mut engine = match startup {
        Ok(engine) => engine,
        Err(error) => {
            if let Some(metrics) = &metrics {
                if matches!(error, StartError::Failed | StartError::Timeout) {
                    metrics.startup_failures.inc();
                }
            }
            let _ = ready.send(Err(error));
            process.stop().await;
            return;
        }
    };
    if let Some(metrics) = &metrics {
        metrics.startup.observe(started.elapsed().as_secs_f64());
    }
    if ready.send(Ok(())).is_ok() {
        let client = tokio::select! {
            biased;
            _ = stop.cancelled() => None,
            result = process.child.wait() => {
                process.reaped = result.is_ok();
                None
            }
            result = timeout_at(deadline, client) => result.ok().and_then(Result::ok),
        };
        if let Some(mut client) = client {
            let _active = metrics.as_deref().map(Metrics::active_session);
            let limit = Duration::from_millis(config.session_timeout_ms);
            let (code, reason) = tokio::select! {
                _ = stop.cancelled() => (close_code::AWAY, "gateway shutting down"),
                _ = sleep(limit) => (close_code::AWAY, "session timeout"),
                result = process.child.wait() => {
                    process.reaped = result.is_ok();
                    (close_code::ERROR, "lightpanda exited")
                }
                outcome = relay(&mut client, &mut engine) => outcome,
            };
            tracing::info!(pid = process.pid, reason, "session ended");
            if let Some(metrics) = &metrics {
                metrics.session_ended(reason);
            }
            let close = Message::Close(Some(CloseFrame {
                code,
                reason: reason.into(),
            }));
            let _ = tokio::join!(
                timeout(CLOSE_TIMEOUT, client.send(close)),
                timeout(CLOSE_TIMEOUT, engine.close(None))
            );
        }
    }
    drop(engine);
    process.stop().await;
}

pub(crate) async fn connect_engine(
    path: &Path,
    message_limit: usize,
) -> Result<EngineSocket, Box<dyn std::error::Error + Send + Sync>> {
    let stream = loop {
        match UnixStream::connect(path).await {
            Ok(stream) => break stream,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                sleep(Duration::from_millis(10)).await;
            }
            Err(error) => return Err(error.into()),
        }
    };
    let settings = WebSocketConfig::default()
        .read_buffer_size(BUFFER_SIZE)
        .write_buffer_size(BUFFER_SIZE)
        .max_write_buffer_size(MAX_WRITE_BUFFER)
        .max_message_size(Some(message_limit))
        .max_frame_size(Some(message_limit));
    let (socket, _) = client_async_with_config("ws://127.0.0.1/", stream, Some(settings)).await?;
    Ok(socket)
}

async fn relay(client: &mut WebSocket, engine: &mut EngineSocket) -> (u16, &'static str) {
    let (mut client_write, mut client_read) = client.split();
    let (mut engine_write, mut engine_read) = engine.split();

    let to_engine = async {
        while let Some(Ok(message)) = client_read.next().await {
            let outgoing = match message {
                Message::Text(text) => {
                    let Ok(text) = tokio_tungstenite::tungstenite::Utf8Bytes::try_from(
                        axum::body::Bytes::from(text),
                    ) else {
                        return (close_code::INVALID, "invalid client text");
                    };
                    EngineMessage::Text(text)
                }
                Message::Binary(bytes) => EngineMessage::Binary(bytes),
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => continue,
            };
            if !matches!(
                timeout(WRITE_TIMEOUT, engine_write.send(outgoing)).await,
                Ok(Ok(()))
            ) {
                return (close_code::ERROR, "lightpanda write failed");
            }
        }
        (close_code::NORMAL, "client disconnected")
    };
    let to_client = async {
        while let Some(Ok(message)) = engine_read.next().await {
            let outgoing = match message {
                EngineMessage::Text(text) => {
                    let Ok(text) =
                        axum::extract::ws::Utf8Bytes::try_from(axum::body::Bytes::from(text))
                    else {
                        return (close_code::INVALID, "invalid lightpanda text");
                    };
                    Message::Text(text)
                }
                EngineMessage::Binary(bytes) => Message::Binary(bytes),
                EngineMessage::Close(_) => {
                    return (close_code::NORMAL, "lightpanda closed the socket");
                }
                EngineMessage::Ping(_) | EngineMessage::Pong(_) | EngineMessage::Frame(_) => {
                    continue;
                }
            };
            if !matches!(
                timeout(WRITE_TIMEOUT, client_write.send(outgoing)).await,
                Ok(Ok(()))
            ) {
                return (close_code::ERROR, "client write failed");
            }
        }
        (close_code::ERROR, "lightpanda disconnected")
    };
    tokio::select! {
        outcome = to_engine => outcome,
        outcome = to_client => outcome,
    }
}
