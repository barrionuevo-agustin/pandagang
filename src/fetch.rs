use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::sync::{OwnedSemaphorePermit, oneshot};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::config::{Config, ProxyProfile};
use crate::engine::{FETCH_OUTPUT_LIMIT, Job, Lightpanda};
use crate::metrics::Metrics;

pub(crate) const REQUEST_LIMIT: usize = 16 * 1024;
const URL_LIMIT: usize = 8 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub url: String,
    pub proxy: Option<String>,
}

pub(crate) fn valid_url(url: &str) -> bool {
    url.len() <= URL_LIMIT
        && !url.contains('\\')
        && url.parse::<Uri>().ok().is_some_and(|uri| {
            matches!(uri.scheme_str(), Some("http" | "https"))
                && uri.authority().is_some_and(|authority| {
                    !authority.host().is_empty() && !authority.as_str().contains('@')
                })
        })
}

#[derive(Serialize)]
pub(crate) struct Page {
    url: String,
    http_status: u16,
    title: String,
    html: String,
}

#[derive(Deserialize)]
struct Report {
    url: String,
    http_status: u16,
    title: String,
    content: String,
    error: Option<String>,
    terminated: bool,
}

pub(crate) enum Failure {
    Engine,
    TooLarge,
    Timeout,
    Draining,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            Self::Engine => (StatusCode::BAD_GATEWAY, "fetch_failed"),
            Self::TooLarge => (StatusCode::BAD_GATEWAY, "response_too_large"),
            Self::Timeout => (StatusCode::GATEWAY_TIMEOUT, "fetch_timeout"),
            Self::Draining => (StatusCode::SERVICE_UNAVAILABLE, "gateway_draining"),
        };
        error(status, code)
    }
}

pub(crate) fn error(status: StatusCode, error: &'static str) -> Response {
    #[derive(Serialize)]
    struct ErrorBody {
        error: &'static str,
    }
    (status, Json(ErrorBody { error })).into_response()
}

pub(crate) struct Fetch {
    pub url: String,
    pub result: oneshot::Sender<Result<Page, Failure>>,
}

pub(crate) async fn supervise(
    config: Arc<Config>,
    proxy: ProxyProfile,
    draining: CancellationToken,
    stop: CancellationToken,
    permit: OwnedSemaphorePermit,
    Fetch { url, mut result }: Fetch,
    metrics: Option<Arc<Metrics>>,
) {
    if draining.is_cancelled() {
        let _ = result.send(Err(Failure::Draining));
        return;
    }
    if result.is_closed() {
        return;
    }
    let mut process = match Lightpanda::spawn(&config, &proxy, Job::Fetch(&url), permit) {
        Ok(process) => process,
        Err(error) => {
            tracing::warn!(%error, "lightpanda fetch spawn failed");
            if let Some(metrics) = &metrics {
                metrics.startup_failures.inc();
            }
            let _ = result.send(Err(Failure::Engine));
            return;
        }
    };

    let active = metrics.as_deref().map(Metrics::active_session);
    let outcome = tokio::select! {
        biased;
        _ = result.closed() => None,
        _ = stop.cancelled() => Some(Err(Failure::Draining)),
        outcome = timeout(Duration::from_millis(config.session_timeout_ms), read_page(&mut process)) => {
            Some(outcome.unwrap_or(Err(Failure::Timeout)))
        }
    };
    drop(active);

    let reason = match &outcome {
        None => "fetch client disconnected",
        Some(Ok(_)) => "fetch completed",
        Some(Err(Failure::Engine)) => "fetch failed",
        Some(Err(Failure::TooLarge)) => "fetch response too large",
        Some(Err(Failure::Timeout)) => "fetch timeout",
        Some(Err(Failure::Draining)) => "gateway shutting down",
    };
    tracing::info!(pid = process.pid, reason, "fetch ended");
    if let Some(metrics) = &metrics {
        metrics.session_ended(reason);
    }
    if let Some(outcome) = outcome {
        let _ = result.send(outcome);
    }
    process.stop().await;
}

async fn read_page(process: &mut Lightpanda) -> Result<Page, Failure> {
    let stdout = process.child.stdout.take().ok_or(Failure::Engine)?;
    let mut output = Vec::new();
    stdout
        .take(FETCH_OUTPUT_LIMIT as u64 + 1)
        .read_to_end(&mut output)
        .await
        .map_err(|_| Failure::Engine)?;
    if output.len() > FETCH_OUTPUT_LIMIT {
        return Err(Failure::TooLarge);
    }
    let status = process.child.wait().await.map_err(|_| Failure::Engine)?;
    process.reaped = true;
    let report: Report = serde_json::from_slice(&output).map_err(|_| Failure::Engine)?;
    if report.terminated {
        return Err(Failure::Timeout);
    }
    if !status.success() || report.error.is_some() || !(100..=599).contains(&report.http_status) {
        return Err(Failure::Engine);
    }
    Ok(Page {
        url: report.url,
        http_status: report.http_status,
        title: report.title,
        html: report.content,
    })
}

#[cfg(test)]
mod tests {
    use super::valid_url;

    #[test]
    fn fetch_requires_an_absolute_http_url_without_userinfo() {
        assert!(valid_url("https://example.com/a?b=c"));
        assert!(valid_url("http://[::1]:8080/page"));
        for invalid in [
            "file:///tmp/test",
            "ftp://example.com/",
            "//example.com",
            "--help",
            "http://user:pass@example.com/",
            "http://example.com\\elsewhere",
        ] {
            assert!(!valid_url(invalid));
        }
    }
}
