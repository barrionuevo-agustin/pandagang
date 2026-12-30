use std::collections::BTreeMap;
use std::num::NonZeroU32;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Deserializer, Serialize};
use tokio::io::AsyncReadExt;
use tokio::sync::{OwnedSemaphorePermit, oneshot};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::config::{Config, ProxyProfile};
use crate::engine::{FETCH_OUTPUT_LIMIT, Job, Lightpanda};
use crate::metrics::Metrics;

mod cdp;

pub(crate) const REQUEST_LIMIT: usize = 16 * 1024;
const URL_LIMIT: usize = 8 * 1024;
const SELECTOR_LIMIT: usize = 512;
const FIELD_LIMIT: usize = 32;
const MATCH_LIMIT: usize = 500;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub url: String,
    pub proxy: Option<String>,
    pub wait_for: Option<WaitFor>,
    #[serde(default, deserialize_with = "deserialize_extract")]
    pub extract: Option<Extract>,
}

pub(crate) type Extract = BTreeMap<String, ExtractField>;
type ExtractData = BTreeMap<String, ExtractValue>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExtractField {
    selector: String,
    attribute: Option<String>,
    #[serde(default)]
    many: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum ExtractValue {
    Multiple(Vec<Option<String>>),
    Single(Option<String>),
}

fn deserialize_extract<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Extract>, D::Error> {
    Extract::deserialize(deserializer).map(Some)
}

impl Request {
    pub(crate) fn validate_options(&self) -> Result<(), Failure> {
        if self
            .wait_for
            .as_ref()
            .is_some_and(|wait| !valid_selector_size(&wait.selector))
        {
            return Err(Failure::InvalidSelector);
        }
        if let Some(fields) = &self.extract {
            if fields.len() > FIELD_LIMIT
                || fields
                    .iter()
                    .any(|(name, field)| name.is_empty() || field.attribute.as_deref() == Some(""))
            {
                return Err(Failure::InvalidExtract);
            }
            if fields
                .values()
                .any(|field| !valid_selector_size(&field.selector))
            {
                return Err(Failure::InvalidSelector);
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WaitFor {
    selector: String,
    #[serde(default = "default_selector_timeout")]
    timeout_ms: NonZeroU32,
}

fn default_selector_timeout() -> NonZeroU32 {
    NonZeroU32::new(5_000).unwrap()
}

fn valid_selector_size(selector: &str) -> bool {
    !selector.trim_ascii().is_empty() && selector.len() <= SELECTOR_LIMIT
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
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<ExtractData>,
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
    SelectorTimeout,
    InvalidSelector,
    InvalidExtract,
    ExtractionLimit,
    Draining,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            Self::Engine => (StatusCode::BAD_GATEWAY, "fetch_failed"),
            Self::TooLarge => (StatusCode::BAD_GATEWAY, "response_too_large"),
            Self::Timeout => (StatusCode::GATEWAY_TIMEOUT, "fetch_timeout"),
            Self::SelectorTimeout => (StatusCode::GATEWAY_TIMEOUT, "selector_timeout"),
            Self::InvalidSelector => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_selector"),
            Self::InvalidExtract => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_extract"),
            Self::ExtractionLimit => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "extraction_limit_exceeded",
            ),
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
    pub wait_for: Option<WaitFor>,
    pub extract: Option<Extract>,
    pub result: oneshot::Sender<Result<Page, Failure>>,
}

pub(crate) async fn supervise(
    config: Arc<Config>,
    proxy: ProxyProfile,
    draining: CancellationToken,
    stop: CancellationToken,
    permit: OwnedSemaphorePermit,
    Fetch {
        url,
        wait_for,
        extract,
        mut result,
    }: Fetch,
    metrics: Option<Arc<Metrics>>,
) {
    if draining.is_cancelled() {
        let _ = result.send(Err(Failure::Draining));
        return;
    }
    if result.is_closed() {
        return;
    }
    let use_cdp = wait_for.is_some() || extract.is_some();
    let job = if use_cdp {
        Job::FetchCdp
    } else {
        Job::Fetch(&url)
    };
    let mut process = match Lightpanda::spawn(&config, &proxy, job, permit) {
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
    let navigation = async {
        if use_cdp {
            tokio::select! {
                exited = process.child.wait() => {
                    process.reaped = exited.is_ok();
                    Err(Failure::Engine)
                }
                page = cdp::read_page(&process.socket, &config, &url, wait_for.as_ref(), extract.as_ref()) => page,
            }
        } else {
            read_page(&mut process).await
        }
    };
    let outcome = tokio::select! {
        biased;
        _ = result.closed() => None,
        _ = stop.cancelled() => Some(Err(Failure::Draining)),
        outcome = timeout(Duration::from_millis(config.session_timeout_ms), navigation) => {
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
        Some(Err(Failure::SelectorTimeout)) => "fetch selector timeout",
        Some(Err(Failure::InvalidSelector)) => "fetch invalid selector",
        Some(Err(Failure::InvalidExtract)) => "fetch invalid extract",
        Some(Err(Failure::ExtractionLimit)) => "fetch extraction limit exceeded",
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
        data: None,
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
