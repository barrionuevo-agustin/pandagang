FROM lightpanda/browser:1.0.11@sha256:a289d34334a95307e8143d3925cd1d5fe80c55321d0daac00dafba535147bb8d AS lightpanda

FROM rust:1.100.1-bookworm@sha256:06c6f058ead65e977c85a8efe6896e543d0785db44c185831733b58ec74084cd AS gateway
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src/ ./src/
RUN cargo build --locked

FROM node:24.19.0-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libatomic1 openssl python3-venv squid \
    && rm -rf /var/lib/apt/lists/*
COPY --from=lightpanda /bin/lightpanda /usr/local/bin/lightpanda
COPY --from=gateway /build/target/debug/pandagang /usr/local/bin/pandagang
WORKDIR /smoke
COPY tests/cdp/package.json tests/cdp/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tests/cdp/requirements.txt ./
RUN python3 -m venv /opt/playwright-python \
    && /opt/playwright-python/bin/pip install --no-cache-dir -r requirements.txt
COPY tests/cdp/*.mjs tests/cdp/production-python.py tests/cdp/compatibility.toml ./
ENV LIGHTPANDA_PATH=/usr/local/bin/lightpanda
USER node
CMD ["npm", "test"]
