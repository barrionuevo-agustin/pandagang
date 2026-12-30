use std::collections::BTreeMap;
use std::error::Error;
use std::fs;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use axum::http::{Uri, uri::Authority};
use serde::Deserialize;
use tokio::sync::Semaphore;

#[derive(Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Config {
    pub listen: SocketAddr,
    pub metrics_listen: Option<SocketAddr>,
    pub allowed_hosts: Vec<String>,
    pub lightpanda_path: PathBuf,
    pub lightpanda_ca_cert: Option<PathBuf>,
    pub max_sessions: usize,
    pub max_queued: usize,
    pub queue_timeout_ms: u64,
    pub startup_timeout_ms: u64,
    pub session_timeout_ms: u64,
    pub shutdown_grace_ms: u64,
    pub default_proxy: String,
    pub proxies: BTreeMap<String, ProxyProfile>,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ProxyProfile {
    Direct,
    Http { server: String },
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([127, 0, 0, 1], 8080)),
            metrics_listen: None,
            allowed_hosts: Vec::new(),
            lightpanda_path: PathBuf::from("/usr/local/bin/lightpanda"),
            lightpanda_ca_cert: None,
            max_sessions: 4,
            max_queued: 8,
            queue_timeout_ms: 3_000,
            startup_timeout_ms: 5_000,
            session_timeout_ms: 60_000,
            shutdown_grace_ms: 5_000,
            default_proxy: "direct".into(),
            proxies: BTreeMap::from([("direct".into(), ProxyProfile::Direct)]),
        }
    }
}

impl Config {
    pub(crate) fn load(path: &Path) -> Result<Self, Box<dyn Error>> {
        let mut config: Self = toml::from_str(&fs::read_to_string(path)?)?;
        if !(1..=Semaphore::MAX_PERMITS).contains(&config.max_sessions) {
            return Err("max_sessions must be positive and within the semaphore limit".into());
        }
        if config.max_queued > Semaphore::MAX_PERMITS {
            return Err("max_queued exceeds the semaphore limit".into());
        }
        for (name, value) in [
            ("queue_timeout_ms", config.queue_timeout_ms),
            ("startup_timeout_ms", config.startup_timeout_ms),
            ("session_timeout_ms", config.session_timeout_ms),
            ("shutdown_grace_ms", config.shutdown_grace_ms),
        ] {
            if !(1..=86_400_000).contains(&value) {
                return Err(format!("{name} must be between 1 ms and 24 hours").into());
            }
        }
        if !config.listen.ip().is_loopback() && config.allowed_hosts.is_empty() {
            return Err("allowed_hosts is required for a non-loopback listener".into());
        }
        if config
            .metrics_listen
            .is_some_and(|address| !address.ip().is_loopback())
        {
            return Err("metrics_listen must be a loopback address".into());
        }
        for host in &config.allowed_hosts {
            if host.contains('@') || host.parse::<Authority>().is_err() {
                return Err(format!("invalid allowed_hosts entry: {host}").into());
            }
        }
        config.validate_proxies()?;
        config.lightpanda_path = config.lightpanda_path.canonicalize().map_err(|error| {
            format!(
                "invalid lightpanda_path {}: {error}",
                config.lightpanda_path.display()
            )
        })?;
        let metadata = fs::metadata(&config.lightpanda_path)?;
        if !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
            return Err("lightpanda_path must point to an executable file".into());
        }
        if let Some(cert) = &mut config.lightpanda_ca_cert {
            *cert = cert
                .canonicalize()
                .map_err(|error| format!("invalid lightpanda_ca_cert: {error}"))?;
            if !cert.is_file() {
                return Err("lightpanda_ca_cert must point to a PEM file".into());
            }
            fs::File::open(cert)
                .map_err(|error| format!("could not read lightpanda_ca_cert: {error}"))?;
        }
        Ok(config)
    }

    fn validate_proxies(&self) -> Result<(), String> {
        if !self.proxies.contains_key(&self.default_proxy) {
            return Err("default_proxy must name a configured profile".into());
        }
        for (name, profile) in &self.proxies {
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
            {
                return Err(
                    "proxy profile names must contain only ASCII letters, numbers, '.', '-' or '_'"
                        .into(),
                );
            }
            if let ProxyProfile::Http { server } = profile {
                let valid = server.parse::<Uri>().ok().is_some_and(|uri| {
                    matches!(uri.scheme_str(), Some("http" | "https"))
                        && uri.authority().is_some_and(|authority| {
                            !authority.host().is_empty()
                                && !authority.as_str().contains('@')
                                && authority.port_u16().is_some_and(|port| port > 0)
                        })
                        && matches!(uri.path(), "" | "/")
                        && uri.query().is_none()
                        && !server.contains('#')
                });
                if !valid {
                    return Err(format!(
                        "proxy profile {name} requires an HTTP(S) server with an explicit port and no credentials, path, query or fragment"
                    ));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_profiles_replace_the_implicit_direct_profile() {
        let config: Config = toml::from_str(
            r#"
            default_proxy = "residential"
            [proxies.residential]
            kind = "http"
            server = "https://[::1]:3128"
        "#,
        )
        .unwrap();
        assert!(config.validate_proxies().is_ok());
        assert!(!config.proxies.contains_key("direct"));
        assert!(
            Config {
                default_proxy: "direct".into(),
                ..config
            }
            .validate_proxies()
            .is_err()
        );
    }

    #[test]
    fn proxy_credentials_and_non_endpoint_urls_are_rejected_without_echoing_them() {
        for server in [
            "http://user:fixture-secret@127.0.0.1:3128",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:3128/path",
            "https://127.0.0.1:3128?query=1",
            "https://127.0.0.1:3128#fragment",
            "socks5://127.0.0.1:3128",
        ] {
            let config = Config {
                default_proxy: "residential".into(),
                proxies: BTreeMap::from([(
                    "residential".into(),
                    ProxyProfile::Http {
                        server: server.into(),
                    },
                )]),
                ..Config::default()
            };
            let error = config.validate_proxies().unwrap_err();
            assert!(!error.contains(server));
        }
    }
}
