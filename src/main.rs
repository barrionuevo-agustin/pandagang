use std::env;
use std::ffi::OsStr;
use std::process::{Command, ExitCode};

#[cfg(unix)]
mod config;
#[cfg(unix)]
mod engine;
#[cfg(unix)]
mod fetch;
#[cfg(unix)]
mod gateway;
#[cfg(unix)]
mod metrics;
#[cfg(unix)]
mod session;

const USAGE: &str =
    "Usage: pandagang [--help | --version | check-lightpanda <path> | serve <config.toml>]";

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [] => println!("{USAGE}"),
        [flag] if flag == "--help" || flag == "-h" => println!("{USAGE}"),
        [flag] if flag == "--version" || flag == "-V" => {
            println!("pandagang {}", env!("CARGO_PKG_VERSION"));
        }
        [command, path] if command == "check-lightpanda" => return check_lightpanda(path),
        [command, path] if command == "serve" => return serve(path),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    }
    ExitCode::SUCCESS
}

#[cfg(unix)]
fn serve(path: &OsStr) -> ExitCode {
    let result = (|| {
        let config = config::Config::load(path.as_ref())?;
        let token =
            env::var("PANDAGANG_TOKEN").map_err(|error| format!("PANDAGANG_TOKEN: {error}"))?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()?;
        tracing_subscriber::fmt()
            .without_time()
            .with_ansi(false)
            .init();
        runtime.block_on(gateway::serve(config, token))
    })();
    if let Err(error) = result {
        eprintln!("PandaGang could not serve requests: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

#[cfg(not(unix))]
fn serve(_: &OsStr) -> ExitCode {
    eprintln!("The gateway needs a Unix-domain socket. Run it on Linux or WSL2.");
    ExitCode::FAILURE
}

fn check_lightpanda(path: &OsStr) -> ExitCode {
    match Command::new(path).arg("version").status() {
        Ok(status) if status.success() => ExitCode::SUCCESS,
        Ok(status) => {
            eprintln!("Lightpanda version check failed ({status})");
            ExitCode::FAILURE
        }
        Err(error) => {
            eprintln!("Could not run Lightpanda at {path:?}: {error}");
            ExitCode::FAILURE
        }
    }
}
