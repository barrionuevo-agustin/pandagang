FROM node:24.19.0-trixie-slim
WORKDIR /bench
COPY tests/cdp/package.json tests/cdp/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY benchmarks/fixture.mjs benchmarks/workload.mjs benchmarks/fetch-workload.mjs ./
COPY src/fetch/extract.js ./
USER node
