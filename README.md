<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/svg/pandagang-firma-60-30-10.svg">
    <img src="docs/brand/pandagang-readme.svg" alt="PandaGang" width="602">
  </picture>
</h1>

PandaGang is an open-source project for self-hosting Lightpanda browser sessions behind a lightweight Rust gateway. It exposes a CDP WebSocket for Playwright, manages session capacity and timeouts, and supports outbound HTTP proxy profiles such as DataImpulse.

The gateway runs one Lightpanda process per admitted CDP session or HTTP fetch, with shared concurrency, queueing and outbound proxy profiles. The [production image and n8n guide](docs/deployment.md) show how to deploy both binaries in one container and call `POST /v1/fetch`. See the [architecture](docs/design.md) and the [v0.2 implementation plan](docs/implementation-plan-v0.2.md) for release milestones.

See the [v0.1.0 release notes](CHANGELOG.md) and the [GHCR release process](docs/releasing.md).

## Playwright benchmark

Published PandaGang v0.1.0 vs. Browserless v2.66.0, using Playwright 1.66.1 over CDP. 1,200 of 1,200 measured sessions passed across a static HTML workload and a JavaScript and form workload. The fixture ran on a local Docker network.

| Concurrent sessions | System | Passed | Sessions/s | Total p95 (ms) | CPU/success (ms) | Peak RAM (MiB) | Image (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 300/300 | 2.86 | 486.4 | 55.85 | 13.3 | 154.7 |
| 1 | Browserless | 300/300 | 2.02 | 665.8 | 1184.56 | 568.8 | 2452.1 |
| 5 | PandaGang | 300/300 | 12.99 | 530.1 | 51.13 | 42.0 | 154.7 |
| 5 | Browserless | 300/300 | 3.12 | 2156.7 | 1213.42 | 1209.7 | 2452.1 |

Total p95 includes opening and closing the session. Peak RAM is sampled. [Full report, disk I/O, and reproduction commands](docs/benchmark-v0.1.0-ghcr.md) · [Raw data](benchmarks/results/pandagang-0.1.0-ghcr.json.gz) · [Website](https://barrionuevo-agustin.github.io/pandagang/#benchmark)

## Build and verify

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

## Proxy profiles

Select a profile with `/cdp?proxy=residential`. Omit `proxy` to use `default_proxy`. With no profile configuration, PandaGang provides `direct` as its default. If you declare profiles, list every profile you want available.

```toml
default_proxy = "direct"

[proxies.direct]
kind = "direct"

[proxies.residential]
kind = "http"
server = "http://127.0.0.1:3128"
```

Keep `default_proxy` at the top level of the TOML file, before the profile tables. HTTP profiles accept `http://` and `https://` proxy servers with explicit ports. Store upstream credentials in a private proxy of your own. The [DataImpulse setup](docs/dataimpulse.md) shows a Squid relay that authenticates with the provider. For a private PKI, `lightpanda_ca_cert` optionally points to a PEM CA bundle that replaces Lightpanda's system trust store. [Lightpanda TLS options](https://lightpanda.io/docs/reference/cli/common-options)

Set `metrics_listen = "127.0.0.1:9090"` at the top level to enable OpenMetrics at `/metrics` on a separate loopback listener. It reports session slots in use, active WebSockets, queued requests, queue wait and startup histograms, startup failures, and session closures by reason.

## Integration tests

The suite uses Lightpanda `1.0.11`, `playwright-core` `1.66.1`, and a local site with external networking disabled. It covers the gateway, queueing and cleanup as well as direct CDP over TCP and a private Unix socket. The proxy tests exercise both Lightpanda's native Basic authentication and a named PandaGang profile routed through Squid to an authenticated upstream for HTTP and HTTPS `CONNECT`.

```sh
docker build --tag pandagang-cdp-smoke -f tests/cdp/Dockerfile .
docker run --rm --init --network none pandagang-cdp-smoke
```

CI also runs the Playwright compatibility suite against the production image with the Node.js and Python clients. See the [compatibility matrix and Docker commands](docs/playwright-compatibility.md) for verified flows and current iframe and download limitations.

PandaGang is licensed under the [MIT License](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for the components in the production image.
