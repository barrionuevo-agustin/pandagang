<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/svg/pandagang-firma-60-30-10.svg">
    <img src="docs/brand/pandagang-readme.svg" alt="PandaGang" width="602">
  </picture>
</h1>

PandaGang is an open-source project for self-hosting Lightpanda browser sessions behind a lightweight Rust gateway. It exposes a CDP WebSocket for Playwright, manages session capacity and timeouts, and supports outbound HTTP proxy profiles such as DataImpulse.

The gateway runs one Lightpanda process per admitted CDP session or HTTP fetch, with shared concurrency, queueing and outbound proxy profiles. The [production image and n8n guide](docs/deployment.md) show how to deploy both binaries in one container and call `POST /v1/fetch`. See the [architecture](docs/design.md) and the [v0.2 implementation plan](docs/implementation-plan-v0.2.md) for release milestones.

See the [v0.2.0 release notes](CHANGELOG.md#v020) and the [GHCR release process](docs/releasing.md).

## Playwright benchmark

PandaGang v0.2 candidate vs. Browserless v2.66.0, using Playwright 1.66.1 over CDP. 1,200 of 1,200 sessions passed on static HTML and a JavaScript and form workload.

| Concurrent sessions | System | Passed | Sessions/s | Total p95 (ms) | CPU/success (ms) | Peak RAM (MiB) | Image (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 300/300 | 2.90 | 479.8 | 51.63 | 13.5 | 155.1 |
| 1 | Browserless | 300/300 | 2.34 | 514.1 | 1038.95 | 502.3 | 2452.1 |
| 5 | PandaGang | 300/300 | 13.21 | 532.2 | 50.02 | 41.7 | 155.1 |
| 5 | Browserless | 300/300 | 3.12 | 2178.5 | 1211.01 | 1192.9 | 2452.1 |

## HTTP fetch benchmark

1,200 of 1,200 requests passed in two separate workloads. Both use a local fixture. The comparison pairs PandaGang’s `POST /v1/fetch` with Browserless’s `POST /chromium/function` and checks the same response fields.

### Static HTML

| Concurrent sessions | System | Passed | Requests/s | Total p95 (ms) | CPU/success (ms) | Peak RAM (MiB) | Image (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 150/150 | 54.80 | 22.3 | 15.38 | 12.0 | 155.1 |
| 1 | Browserless | 150/150 | 1.90 | 696.4 | 1353.86 | 510.9 | 2452.1 |
| 5 | PandaGang | 150/150 | 187.28 | 35.9 | 14.39 | 32.8 | 155.1 |
| 5 | Browserless | 150/150 | 2.69 | 2261.7 | 1425.27 | 1373.4 | 2452.1 |

### Wait for selector and extract fields

| Concurrent sessions | System | Passed | Requests/s | Total p95 (ms) | CPU/success (ms) | Peak RAM (MiB) | Image (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 150/150 | 5.48 | 191.6 | 30.52 | 8.8 | 155.1 |
| 1 | Browserless | 150/150 | 1.54 | 750.6 | 1382.58 | 529.4 | 2452.1 |
| 5 | PandaGang | 150/150 | 25.72 | 208.6 | 27.68 | 30.1 | 155.1 |
| 5 | Browserless | 150/150 | 2.58 | 2328.9 | 1503.87 | 1441.2 | 2452.1 |

HTTP p95 includes receiving the body and validating the result. Peak RAM is sampled. [Full report, disk I/O, raw data, and reproduction commands](docs/benchmark-v0.2.md) · [v0.1.0 baseline](docs/benchmark-v0.1.0-ghcr.md) · [Website](https://barrionuevo-agustin.github.io/pandagang/#benchmark)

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
