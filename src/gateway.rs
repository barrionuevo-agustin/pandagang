use std::error::Error;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::{DefaultBodyLimit, Query, Request, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::{
    Json, Router,
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, oneshot};
use tokio::time::{Instant, sleep, timeout};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::config::{Config, ProxyProfile};
use crate::fetch;
use crate::metrics::Metrics;
use crate::session::{self, StartError};

struct Gateway {
    config: Arc<Config>,
    token: String,
    sessions: Arc<Semaphore>,
    queued: Arc<Semaphore>,
    draining: CancellationToken,
    stop_sessions: CancellationToken,
    supervisors: TaskTracker,
    metrics: Option<Arc<Metrics>>,
}

pub(crate) async fn serve(mut config: Config, token: String) -> Result<(), Box<dyn Error>> {
    if token.is_empty()
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~+/=".contains(&byte))
    {
        return Err("PANDAGANG_TOKEN must contain a nonempty bearer token".into());
    }
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let listener = TcpListener::bind(config.listen).await?;
    let metrics_listener = match config.metrics_listen {
        Some(address) => Some(TcpListener::bind(address).await?),
        None => None,
    };
    let local_address = listener.local_addr()?;
    if config.allowed_hosts.is_empty() {
        config.allowed_hosts = vec![
            local_address.to_string(),
            format!("localhost:{}", local_address.port()),
        ];
    }
    tracing::info!(address = %local_address, max_sessions = config.max_sessions, max_queued = config.max_queued, "gateway listening");

    let gateway = Arc::new(Gateway {
        sessions: Arc::new(Semaphore::new(config.max_sessions)),
        queued: Arc::new(Semaphore::new(config.max_queued)),
        metrics: metrics_listener.as_ref().map(|_| Arc::new(Metrics::new())),
        config: Arc::new(config),
        token,
        draining: CancellationToken::new(),
        stop_sessions: CancellationToken::new(),
        supervisors: TaskTracker::new(),
    });
    let router = Router::new()
        .route("/cdp", get(connect))
        .route(
            "/v1/fetch",
            post(fetch_page).layer(DefaultBodyLimit::max(fetch::REQUEST_LIMIT)),
        )
        .route_layer(middleware::from_fn_with_state(gateway.clone(), authorize))
        .route("/healthz", get(|| async { StatusCode::OK }))
        .route("/readyz", get(ready))
        .with_state(gateway.clone());

    let metrics_server = if let Some(listener) = metrics_listener {
        tracing::info!(address = %listener.local_addr()?, "metrics listening");
        let metrics_router = Router::new()
            .route("/metrics", get(scrape))
            .with_state(gateway.clone());
        let draining = gateway.draining.clone();
        Some(tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, metrics_router)
                .with_graceful_shutdown(draining.cancelled_owned())
                .await
            {
                tracing::warn!(%error, "metrics listener stopped");
            }
        }))
    } else {
        None
    };

    let shutdown_gateway = gateway.clone();
    let shutdown = tokio::spawn(async move {
        tokio::select! {
            _ = term.recv() => {},
            _ = interrupt.recv() => {},
        }
        tracing::info!("gateway draining");
        shutdown_gateway.draining.cancel();
        sleep(Duration::from_millis(
            shutdown_gateway.config.shutdown_grace_ms,
        ))
        .await;
        shutdown_gateway.stop_sessions.cancel();
    });

    let result = axum::serve(listener, router)
        .with_graceful_shutdown(gateway.draining.clone().cancelled_owned())
        .await;
    if result.is_err() {
        gateway.draining.cancel();
        gateway.stop_sessions.cancel();
    }
    gateway.supervisors.close();
    gateway.supervisors.wait().await;
    if let Some(metrics_server) = metrics_server {
        metrics_server.abort();
    }
    shutdown.abort();
    Ok(result?)
}

async fn scrape(State(gateway): State<Arc<Gateway>>) -> Response {
    let Some(metrics) = &gateway.metrics else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let in_use = gateway.config.max_sessions - gateway.sessions.available_permits();
    let queued = gateway.config.max_queued - gateway.queued.available_permits();
    match metrics.scrape(in_use, queued) {
        Ok(body) => (
            [(
                header::CONTENT_TYPE,
                "application/openmetrics-text; version=1.0.0; charset=utf-8",
            )],
            body,
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn ready(State(gateway): State<Arc<Gateway>>) -> StatusCode {
    if gateway.draining.is_cancelled() {
        StatusCode::SERVICE_UNAVAILABLE
    } else {
        StatusCode::OK
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConnectOptions {
    proxy: Option<String>,
}

async fn authorize(State(gateway): State<Arc<Gateway>>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    if !gateway.host_allowed(headers) {
        return (StatusCode::BAD_REQUEST, "Invalid Host").into_response();
    }
    if headers.contains_key(header::ORIGIN) {
        return (StatusCode::FORBIDDEN, "Origin is not allowed").into_response();
    }
    if !gateway.authorized(headers) {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
        )
            .into_response();
    }
    next.run(request).await
}

async fn connect(
    State(gateway): State<Arc<Gateway>>,
    Query(options): Query<ConnectOptions>,
    headers: HeaderMap,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let (Ok(upgrade), true) = (upgrade, valid_websocket_key(&headers)) else {
        return (StatusCode::BAD_REQUEST, "Invalid WebSocket upgrade").into_response();
    };
    let Some(proxy) = gateway.profile(options.proxy.as_deref()) else {
        return (StatusCode::BAD_REQUEST, "Unknown proxy profile").into_response();
    };
    let permit = match gateway.admit().await {
        Ok(permit) => permit,
        Err(AdmissionError::Draining) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Err(AdmissionError::Busy) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [(header::RETRY_AFTER, gateway.retry_after())],
                "Session queue is full or the wait expired",
            )
                .into_response();
        }
    };

    let (ready_tx, ready_rx) = oneshot::channel();
    let (client_tx, client_rx) = oneshot::channel();
    gateway.supervisors.spawn(session::supervise(
        gateway.config.clone(),
        proxy.clone(),
        gateway.draining.clone(),
        gateway.stop_sessions.clone(),
        permit,
        session::Upgrade {
            ready: ready_tx,
            client: client_rx,
        },
        gateway.metrics.clone(),
    ));
    match ready_rx.await {
        Ok(Ok(())) => upgrade
            .read_buffer_size(session::BUFFER_SIZE)
            .write_buffer_size(session::BUFFER_SIZE)
            .max_write_buffer_size(session::MAX_WRITE_BUFFER)
            .max_message_size(session::MESSAGE_LIMIT)
            .max_frame_size(session::MESSAGE_LIMIT)
            .on_upgrade(move |client| async move {
                let _ = client_tx.send(client);
            }),
        Ok(Err(StartError::Draining)) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Ok(Err(StartError::Timeout)) => {
            (StatusCode::GATEWAY_TIMEOUT, "Lightpanda startup timed out").into_response()
        }
        Ok(Err(StartError::Failed)) | Err(_) => (
            StatusCode::BAD_GATEWAY,
            "Lightpanda could not start a CDP session",
        )
            .into_response(),
    }
}

async fn fetch_page(
    State(gateway): State<Arc<Gateway>>,
    payload: Result<Json<fetch::Request>, JsonRejection>,
) -> Response {
    let Json(request) = match payload {
        Ok(body) => body,
        Err(error) => return fetch::error(error.status(), "invalid_request_body"),
    };
    if !fetch::valid_url(&request.url) {
        return fetch::error(StatusCode::BAD_REQUEST, "invalid_url");
    }
    if let Err(failure) = request.validate_options() {
        return failure.into_response();
    }
    let Some(proxy) = gateway.profile(request.proxy.as_deref()) else {
        return fetch::error(StatusCode::BAD_REQUEST, "unknown_proxy_profile");
    };
    let permit = match gateway.admit().await {
        Ok(permit) => permit,
        Err(AdmissionError::Draining) => return fetch::Failure::Draining.into_response(),
        Err(AdmissionError::Busy) => {
            let mut response = fetch::error(StatusCode::TOO_MANY_REQUESTS, "session_queue_busy");
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, gateway.retry_after());
            return response;
        }
    };
    let (result, completed) = oneshot::channel();
    gateway.supervisors.spawn(fetch::supervise(
        gateway.config.clone(),
        proxy.clone(),
        gateway.draining.clone(),
        gateway.stop_sessions.clone(),
        permit,
        fetch::Fetch {
            url: request.url,
            wait_for: request.wait_for,
            extract: request.extract,
            result,
        },
        gateway.metrics.clone(),
    ));
    match completed.await {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err(failure)) => failure.into_response(),
        Err(_) => fetch::Failure::Engine.into_response(),
    }
}

fn valid_websocket_key(headers: &HeaderMap) -> bool {
    let mut decoded = [0; 18];
    single_header(headers, header::SEC_WEBSOCKET_KEY)
        .is_some_and(|key| key.len() == 24 && STANDARD.decode_slice(key, &mut decoded) == Ok(16))
}

enum AdmissionError {
    Busy,
    Draining,
}

impl Gateway {
    fn profile(&self, name: Option<&str>) -> Option<&ProxyProfile> {
        self.config
            .proxies
            .get(name.unwrap_or(&self.config.default_proxy))
    }

    fn retry_after(&self) -> HeaderValue {
        HeaderValue::from(self.config.queue_timeout_ms.div_ceil(1_000))
    }

    fn host_allowed(&self, headers: &HeaderMap) -> bool {
        single_header(headers, header::HOST).is_some_and(|host| {
            self.config
                .allowed_hosts
                .iter()
                .any(|allowed| host.eq_ignore_ascii_case(allowed))
        })
    }

    fn authorized(&self, headers: &HeaderMap) -> bool {
        single_header(headers, header::AUTHORIZATION)
            .and_then(|value| value.split_once(' '))
            .is_some_and(|(scheme, token)| {
                scheme.eq_ignore_ascii_case("bearer")
                    && bool::from(token.as_bytes().ct_eq(self.token.as_bytes()))
            })
    }

    async fn admit(&self) -> Result<OwnedSemaphorePermit, AdmissionError> {
        if self.draining.is_cancelled() {
            return Err(AdmissionError::Draining);
        }
        if let Ok(permit) = self.sessions.clone().try_acquire_owned() {
            return Ok(permit);
        }
        let _queue_slot = self
            .queued
            .try_acquire()
            .map_err(|_| AdmissionError::Busy)?;
        tracing::info!("session queued");
        let entered_queue = Instant::now();
        let wait = timeout(
            Duration::from_millis(self.config.queue_timeout_ms),
            self.sessions.clone().acquire_owned(),
        );
        let result = tokio::select! {
            biased;
            _ = self.draining.cancelled() => Err(AdmissionError::Draining),
            result = wait => match result {
                Ok(permit) => permit.map_err(|_| AdmissionError::Draining),
                Err(_) => Err(AdmissionError::Busy),
            }
        };
        if let Some(metrics) = &self.metrics {
            metrics
                .queue_wait
                .observe(entered_queue.elapsed().as_secs_f64());
        }
        result
    }
}

fn single_header(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values
        .next()
        .and_then(|value: &HeaderValue| value.to_str().ok())?;
    if values.next().is_some() {
        return None;
    }
    Some(value)
}
