# Changelog

## v0.2.0

- `POST /v1/fetch` accepts `wait_for` to wait for a CSS selector in the main document and return the updated HTML. The API reports an invalid selector separately from an expired wait.
- `extract` returns named fields under `data`, including text, literal attributes, ordered arrays, and missing values. Use it with `wait_for` to capture structured data and HTML from the same DOM state.
- The production image is tested with Playwright for Node.js and Python over CDP. The compatibility matrix records the verified flows and the observed iframe and download limitations. [Playwright compatibility](https://github.com/barrionuevo-agustin/pandagang/blob/v0.2.0/docs/playwright-compatibility.md)
- The v0.2 candidate benchmark validated 2,400 operations versus Browserless at one and five concurrent sessions. It reports Playwright CDP, static HTTP, and HTTP with selector wait and extraction separately. [Results, raw data, and reproduction commands](https://github.com/barrionuevo-agustin/pandagang/blob/v0.2.0/docs/benchmark-v0.2.md)

The production image is `ghcr.io/barrionuevo-agustin/pandagang:0.2.0` for Linux `amd64`, with Lightpanda `1.0.11`. [Deployment and n8n](https://github.com/barrionuevo-agustin/pandagang/blob/v0.2.0/docs/deployment.md) · [Third-party notices](https://github.com/barrionuevo-agustin/pandagang/blob/v0.2.0/THIRD_PARTY_NOTICES.md)

## v0.1.0

PandaGang is a self-hosted Rust gateway for Lightpanda browser sessions. The first release packages both binaries in a single Linux `amd64` container.

- Connect Playwright to `/cdp` and run one Lightpanda process per admitted connection.
- Call `POST /v1/fetch` from n8n or an HTTP client to get the final URL, origin status, title and rendered HTML.
- Share configurable concurrency, FIFO queueing, timeouts and outbound proxy profiles across both endpoints.
- Use a private HTTP proxy relay for DataImpulse. The local integration suite covers authenticated HTTP forwarding and HTTPS `CONNECT`.
- Monitor `/healthz`, `/readyz` and an optional loopback OpenMetrics listener.

The production image is `ghcr.io/barrionuevo-agustin/pandagang:0.1.0`. It runs as a non-root user and expects `PANDAGANG_TOKEN` at startup. The image includes Lightpanda 1.0.11. [Deployment and n8n](https://github.com/barrionuevo-agustin/pandagang/blob/v0.1.0/docs/deployment.md) · [DataImpulse setup](https://github.com/barrionuevo-agustin/pandagang/blob/v0.1.0/docs/dataimpulse.md)

The benchmark covers 1,200 successful Playwright sessions across PandaGang and Browserless at one and five concurrent sessions. It records CPU, RAM, disk and latency for the tested DOM and JavaScript workloads. [Benchmark report and reproduction commands](https://github.com/barrionuevo-agustin/pandagang/blob/v0.1.0/docs/benchmark-results.md)

PandaGang is MIT licensed. The image includes the notices and corresponding source references for the bundled browser. [Third-party notices](https://github.com/barrionuevo-agustin/pandagang/blob/v0.1.0/THIRD_PARTY_NOTICES.md)
