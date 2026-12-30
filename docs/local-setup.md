# Build and verify

On Linux or WSL2, build with Rust 1.85 or newer. Point the version check at an installed Lightpanda executable.

```sh
cargo build --locked
cargo run --locked -- check-lightpanda /path/to/lightpanda
```

Save this example as `pandagang.toml` and adjust `lightpanda_path` to your installation.

```toml
listen = "127.0.0.1:8080"
lightpanda_path = "/usr/local/bin/lightpanda"
max_sessions = 5
max_queued = 8
queue_timeout_ms = 3000
startup_timeout_ms = 5000
session_timeout_ms = 60000
shutdown_grace_ms = 5000
```

Set `PANDAGANG_TOKEN` in the gateway and client environments, sourcing it from your deployment secret. Start the gateway with `cargo run --release --locked -- serve pandagang.toml`. A change to the configuration takes effect on restart.

```js
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP('ws://127.0.0.1:8080/cdp', {
  headers: { Authorization: `Bearer ${process.env.PANDAGANG_TOKEN}` },
});
```

Close the browser to release the session. A slot stays occupied while its Lightpanda process starts, runs and shuts down. With `max_queued = 0`, excess requests receive `429` immediately. A full queue or an expired wait also returns `429` with `Retry-After`.

`GET /healthz` and `GET /readyz` report service health. The gateway rejects WebSocket requests with an `Origin` header. On a loopback listener, its default allowed authorities are the bound address and `localhost` with the bound port. To set explicit authorities, use `allowed_hosts = ["panda.example.com"]`, including the port when the client sends one. Use an explicit allowlist for a non-loopback listener and terminate TLS at the reverse proxy for remote deployments. WebSocket messages are limited to 1 MiB in both directions.
