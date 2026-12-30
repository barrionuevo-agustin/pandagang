use std::path::Path;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::{Error, Message};

use super::{Extract, ExtractData, Failure, MATCH_LIMIT, Page, WaitFor};
use crate::config::Config;
use crate::engine::FETCH_OUTPUT_LIMIT;
use crate::session::{BUFFER_SIZE, EngineSocket, connect_engine};

// Leave room for the CDP envelope, then enforce the limit on the HTTP result.
const FETCH_MESSAGE_LIMIT: usize = FETCH_OUTPUT_LIMIT + BUFFER_SIZE;

#[derive(Deserialize)]
struct Reply {
    id: Option<u32>,
    result: Option<Value>,
}

#[derive(Deserialize)]
struct PageStatus {
    url: String,
    #[serde(rename = "httpStatus")]
    http_status: u16,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Capture {
    Complete {
        title: String,
        html: String,
        data: ExtractData,
    },
    TooLarge,
    TooManyMatches,
}

struct Cdp {
    socket: EngineSocket,
    next_id: u32,
    session_id: Option<String>,
}

impl Cdp {
    async fn command(&mut self, method: &str, params: Value) -> Result<Value, Failure> {
        self.next_id += 1;
        let id = self.next_id;
        let mut request = json!({ "id": id, "method": method, "params": params });
        if let Some(session_id) = &self.session_id {
            request["sessionId"] = json!(session_id);
        }
        self.socket
            .send(Message::Text(request.to_string().into()))
            .await
            .map_err(|_| Failure::Engine)?;

        while let Some(message) = self.socket.next().await {
            match message {
                Ok(Message::Text(text)) => {
                    let reply: Reply = serde_json::from_str(&text).map_err(|_| Failure::Engine)?;
                    if reply.id == Some(id) {
                        return reply.result.ok_or(Failure::Engine);
                    }
                }
                Err(Error::Capacity(_)) => return Err(Failure::TooLarge),
                Err(_) | Ok(Message::Close(_)) => break,
                _ => {}
            }
        }
        Err(Failure::Engine)
    }

    async fn evaluate(
        &mut self,
        expression: &str,
        context_id: Option<u64>,
    ) -> Result<Value, Failure> {
        let mut params = json!({ "expression": expression, "returnByValue": true });
        if let Some(context_id) = context_id {
            params["contextId"] = json!(context_id);
        }
        let mut result = self.command("Runtime.evaluate", params).await?;
        if result.get("exceptionDetails").is_some() {
            return Err(Failure::Engine);
        }
        result
            .pointer_mut("/result/value")
            .map(Value::take)
            .ok_or(Failure::Engine)
    }
}

pub(super) async fn read_page(
    socket_path: &Path,
    config: &Config,
    url: &str,
    wait: Option<&WaitFor>,
    extract: Option<&Extract>,
) -> Result<Page, Failure> {
    let socket = timeout(
        Duration::from_millis(config.startup_timeout_ms),
        connect_engine(socket_path, FETCH_MESSAGE_LIMIT),
    )
    .await
    .map_err(|_| Failure::Timeout)?
    .map_err(|_| Failure::Engine)?;
    let mut cdp = Cdp {
        socket,
        next_id: 0,
        session_id: None,
    };
    let target = cdp
        .command("Target.createTarget", json!({ "url": "about:blank" }))
        .await?;
    let target_id = target["targetId"].as_str().ok_or(Failure::Engine)?;
    let attached = cdp
        .command(
            "Target.attachToTarget",
            json!({ "targetId": target_id, "flatten": true }),
        )
        .await?;
    cdp.session_id = Some(
        attached["sessionId"]
            .as_str()
            .ok_or(Failure::Engine)?
            .into(),
    );

    // Validate on the blank document. Selectors are serialized as JS string literals.
    let selectors: Vec<_> = wait
        .into_iter()
        .map(|wait| &wait.selector)
        .chain(
            extract
                .into_iter()
                .flat_map(|fields| fields.values().map(|field| &field.selector)),
        )
        .collect();
    let selector_check = format!(
        r#"((selectors) => {{
            try {{ for (const selector of selectors) document.querySelector(selector); return true; }}
            catch (error) {{ if (error.name === "SyntaxError") return false; throw error; }}
        }})({})"#,
        json!(selectors),
    );
    if !cdp
        .evaluate(&selector_check, None)
        .await?
        .as_bool()
        .ok_or(Failure::Engine)?
    {
        return Err(Failure::InvalidSelector);
    }

    let navigation = cdp.command("Page.navigate", json!({ "url": url })).await?;
    if navigation["errorText"]
        .as_str()
        .is_some_and(|error| !error.is_empty())
    {
        return Err(Failure::Engine);
    }
    // The Rust deadlines own timeout classification. Give the engine a longer fallback.
    let load_timeout = config
        .session_timeout_ms
        .saturating_add(1_000)
        .min(u64::from(u32::MAX));
    cdp.command(
        "LP.waitUntil",
        json!({ "until": "domcontentloaded", "timeout": load_timeout }),
    )
    .await?;
    if let Some(wait) = wait {
        let selector_timeout = wait.timeout_ms.get();
        timeout(
            Duration::from_millis(u64::from(selector_timeout)),
            cdp.command(
                "LP.waitForSelector",
                json!({ "selector": wait.selector, "timeout": selector_timeout.saturating_add(1_000) }),
            ),
        )
        .await
        .map_err(|_| Failure::SelectorTimeout)??;
    }

    let status: PageStatus =
        serde_json::from_value(cdp.command("LP.getPageStatus", json!({})).await?)
            .map_err(|_| Failure::Engine)?;
    if !(100..=599).contains(&status.http_status) {
        return Err(Failure::Engine);
    }
    let (title, html, data) = if let Some(fields) = extract {
        let frame_id = navigation["frameId"].as_str().ok_or(Failure::Engine)?;
        let world = cdp
            .command(
                "Page.createIsolatedWorld",
                json!({ "frameId": frame_id, "worldName": "pandagang" }),
            )
            .await?;
        let context_id = world["executionContextId"]
            .as_u64()
            .ok_or(Failure::Engine)?;
        let fields: Vec<_> = fields.iter().collect();
        let expression = format!(
            "({})({}, {MATCH_LIMIT}, {FETCH_OUTPUT_LIMIT})",
            include_str!("extract.js"),
            json!(fields),
        );
        let captured = cdp.evaluate(&expression, Some(context_id)).await?;
        match serde_json::from_value(captured).map_err(|_| Failure::Engine)? {
            Capture::Complete { title, html, data } => (title, html, Some(data)),
            Capture::TooLarge => return Err(Failure::TooLarge),
            Capture::TooManyMatches => return Err(Failure::ExtractionLimit),
        }
    } else {
        let title = cdp.evaluate("document.title", None).await?;
        let dump = cdp
            .command(
                "LP.dump",
                json!({ "format": "html", "maxBytes": FETCH_OUTPUT_LIMIT }),
            )
            .await?;
        let html = dump["content"].as_str().ok_or(Failure::Engine)?;
        if html.ends_with("\n\n[truncated]\n") {
            return Err(Failure::TooLarge);
        }
        (
            title.as_str().ok_or(Failure::Engine)?.into(),
            html.into(),
            None,
        )
    };
    let page = Page {
        url: status.url,
        http_status: status.http_status,
        title,
        html,
        data,
    };
    if serde_json::to_vec(&page)
        .map_err(|_| Failure::Engine)?
        .len()
        > FETCH_OUTPUT_LIMIT
    {
        return Err(Failure::TooLarge);
    }
    Ok(page)
}
