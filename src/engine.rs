use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use rustix::process::{Pid, Signal, kill_process};
use tempfile::TempDir;
use tokio::process::{Child, Command};
use tokio::sync::OwnedSemaphorePermit;
use tokio::time::timeout;

use crate::config::{Config, ProxyProfile};

pub(crate) const FETCH_OUTPUT_LIMIT: usize = 2 * 1024 * 1024;
const FETCH_RESOURCE_LIMIT: &str = "16777216";
const KILL_GRACE: Duration = Duration::from_millis(500);

pub(crate) enum Job<'a> {
    Cdp,
    FetchCdp,
    Fetch(&'a str),
}

pub(crate) struct Lightpanda {
    pub child: Child,
    pub socket: PathBuf,
    pub pid: Option<u32>,
    pub reaped: bool,
    _directory: TempDir,
    permit: Option<OwnedSemaphorePermit>,
}

impl Lightpanda {
    pub(crate) fn spawn(
        config: &Config,
        proxy: &ProxyProfile,
        job: Job<'_>,
        permit: OwnedSemaphorePermit,
    ) -> io::Result<Self> {
        let directory = tempfile::Builder::new()
            .prefix("pg-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()?;
        let socket = directory.path().join("cdp.sock");
        let mut command = Command::new(&config.lightpanda_path);
        match job {
            Job::Cdp | Job::FetchCdp => {
                let path = socket.as_os_str().as_encoded_bytes();
                if !socket.is_absolute() || path.len() > 107 || path.contains(&b':') {
                    return Err(io::Error::other(
                        "Lightpanda needs a short, absolute socket path without colons",
                    ));
                }
                command
                    .args([
                        "serve",
                        "--cdp-max-connections",
                        "1",
                        "--disable-metrics",
                        "--unix-socket",
                    ])
                    .arg(&socket)
                    .stdout(Stdio::null());
                if matches!(job, Job::FetchCdp) {
                    command.args(["--http-max-response-size", FETCH_RESOURCE_LIMIT]);
                }
            }
            Job::Fetch(url) => {
                command
                    .args([
                        "fetch",
                        "--json",
                        "--dump",
                        "html",
                        "--wait-until",
                        "settled",
                        "--http-max-response-size",
                        FETCH_RESOURCE_LIMIT,
                        "--dump-max-bytes",
                    ])
                    .arg(FETCH_OUTPUT_LIMIT.to_string())
                    .arg(url)
                    .stdout(Stdio::piped());
            }
        }
        if let ProxyProfile::Http { server } = proxy {
            command.args(["--http-proxy", server]);
        }
        if let Some(cert) = &config.lightpanda_ca_cert {
            command.arg("--ca-cert").arg(cert);
        }
        let child = command
            .current_dir(directory.path())
            .env_clear()
            .env("TMPDIR", directory.path())
            .env("LIGHTPANDA_DISABLE_TELEMETRY", "true")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let pid = child.id();
        tracing::info!(pid, "lightpanda started");
        Ok(Self {
            child,
            socket,
            pid,
            reaped: false,
            _directory: directory,
            permit: Some(permit),
        })
    }

    pub(crate) async fn stop(mut self) {
        if !self.reaped {
            if let Some(pid) = self
                .child
                .id()
                .and_then(|id| i32::try_from(id).ok())
                .and_then(Pid::from_raw)
            {
                let _ = kill_process(pid, Signal::TERM);
            }
            let reaped = match timeout(KILL_GRACE, self.child.wait()).await {
                Ok(Ok(_)) => Ok(()),
                _ => {
                    let _ = self.child.start_kill();
                    self.child.wait().await.map(|_| ())
                }
            };
            if let Err(error) = reaped {
                tracing::error!(pid = self.pid, %error, "lightpanda could not be reaped; retaining capacity");
                return;
            }
            self.reaped = true;
        }
        tracing::info!(pid = self.pid, "lightpanda reaped");
    }
}

impl Drop for Lightpanda {
    fn drop(&mut self) {
        // A task cancelled during cleanup must not make its slot available prematurely.
        if !self.reaped {
            if let Some(permit) = self.permit.take() {
                permit.forget();
            }
        }
    }
}
