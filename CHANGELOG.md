# Changelog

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
