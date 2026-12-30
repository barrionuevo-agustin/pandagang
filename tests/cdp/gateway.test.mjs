import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { host, startFixture } from './fixture.mjs';

const authorization = 'Bearer gateway-integration-test';
const lightpanda = process.env.LIGHTPANDA_PATH || '/usr/local/bin/lightpanda';

async function until(check, description, ms = 4_000) {
  const end = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(10);
  } while (Date.now() < end);
  assert.fail(`Timed out waiting for ${description}`);
}

async function startGateway(t, config = {}, directory) {
  if (!directory) directory = await mkdtemp(join(tmpdir(), 'pg-test-'));
  const file = join(directory, 'gateway.toml');
  const { proxies, ...settings } = config;
  const entries = (table) => Object.entries(table)
    .map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join('\n');
  const profiles = Object.entries(proxies ?? {}).map(([name, profile]) =>
    `[proxies.${JSON.stringify(name)}]\n${entries(profile)}`);
  await writeFile(file, [entries({
    listen: `${host}:0`, lightpanda_path: lightpanda, max_sessions: 5, max_queued: 2,
    queue_timeout_ms: 2_500, session_timeout_ms: 15_000, shutdown_grace_ms: 100,
    ...settings,
  }), ...profiles].join('\n\n'));
  const child = spawn(process.env.PANDAGANG_BIN || 'pandagang', ['serve', file], {
    env: { ...process.env, TMPDIR: directory, PANDAGANG_TOKEN: authorization.split(' ')[1] },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  closed.catch(() => {});
  const lines = [];
  const events = [];
  const browsers = new Set();
  const pids = new Set();
  let addr;
  let metricsAddr;
  let queued = 0;
  let peak = 0;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      lines.push(line);
      addr ??= /gateway listening address=(\S+)/.exec(line)?.[1];
      metricsAddr ??= /metrics listening address=(\S+)/.exec(line)?.[1];
      if (line.includes('session queued')) queued += 1;
      const event = /lightpanda (started|reaped) pid=(\d+)/.exec(line);
      if (event) {
        const [, kind, pid] = event;
        events.push({ kind, pid: Number(pid) });
        if (kind === 'started') pids.add(Number(pid));
        else pids.delete(Number(pid));
        peak = Math.max(peak, pids.size);
      }
    });
  }
  t.after(async () => {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 4_000);
    try { await closed; } finally { clearTimeout(force); }
    await Promise.allSettled([...browsers].map((browser) => browser.close()));
    await rm(directory, { recursive: true, force: true });
  });
  await until(() => {
    if (child.exitCode !== null) assert.fail(lines.join('\n'));
    return addr;
  }, 'the gateway listener');

  return {
    child, closed, events, pids, directory,
    get peak() { return peak; },
    get queued() { return queued; },
    get logs() { return lines.join('\n'); },
    async connect(path = '/cdp') {
      const browser = await chromium.connectOverCDP(`ws://${addr}${path}`, {
        headers: { authorization }, timeout: 5_000,
      });
      browsers.add(browser);
      browser.once('disconnected', () => browsers.delete(browser));
      return browser;
    },
    upgrade({ path = '/cdp', headers = {} } = {}) {
      const req = request(`http://${addr}${path}`, {
        headers: {
          connection: 'Upgrade', upgrade: 'websocket', authorization,
          'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64'),
          ...headers,
        },
      });
      const response = new Promise((resolve, reject) => {
        req.on('error', reject);
        req.on('response', (res) => { res.resume(); resolve(res); });
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res); });
      });
      req.end();
      return { req, response };
    },
    get(path) { return fetch(`http://${addr}${path}`); },
    fetchPage(url, proxy, options = {}) {
      return fetch(`http://${addr}/v1/fetch`, {
        method: 'POST',
        body: JSON.stringify({ url, proxy }),
        signal: options.signal,
        headers: { authorization, 'content-type': 'application/json', ...options.headers },
      });
    },
    async metrics() {
      await until(() => metricsAddr, 'the metrics listener');
      const response = await fetch(`http://${metricsAddr}/metrics`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /openmetrics-text/);
      return response.text();
    },
  };
}

async function childPids(gateway) {
  const tasks = `/proc/${gateway.child.pid}/task`;
  const threads = await readdir(tasks);
  const children = await Promise.all(threads.map((thread) => readFile(`${tasks}/${thread}/children`, 'utf8')));
  return new Set(children.join(' ').trim().split(/\s+/).filter(Boolean).map(Number));
}

async function stalledEngine() {
  const directory = await mkdtemp(join(tmpdir(), 'pg-timeout-'));
  const lightpanda_path = join(directory, 'stall');
  await writeFile(lightpanda_path, '#!/bin/sh\nexec /bin/sleep 30\n', { mode: 0o700 });
  return { directory, lightpanda_path };
}

async function startEgress(t, directory, port, fixture, validCredentials = true) {
  const { hostname, port: upstreamPort, username, password } = new URL(fixture.proxyUrl);
  const originPorts = [fixture.httpUrl, fixture.httpsUrl].map((url) => new URL(url).port);
  const config = join(directory, `squid-${port}.conf`);
  await writeFile(config, `
visible_hostname pandagang-fixture
http_port ${host}:${port}
pid_filename none
cache_log ${directory}/squid-${port}.log
access_log none
coredump_dir ${directory}
shutdown_lifetime 0 seconds
pinger_enable off
acl fixture_ports port ${originPorts.join(' ')}
http_access deny !fixture_ports
http_access allow localhost
http_access deny all
cache deny all
cache_peer ${hostname} parent ${upstreamPort} 0 no-query default proxy-only login=${username}:${validCredentials ? password : 'incorrect'}
never_direct allow all
`, { mode: 0o600 });
  const child = spawn('squid', ['-N', '-f', config], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-4096); });
  const closed = once(child, 'close');
  closed.catch((error) => { errors += error.message; });
  const stop = async () => {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try { await closed; } finally { clearTimeout(force); }
  };
  t.after(stop);
  await until(() => {
    if (!child.pid || child.exitCode !== null) assert.fail(errors);
    return new Promise((resolve) => {
      const socket = createConnection({ host, port });
      socket.once('error', () => resolve(false));
      socket.once('connect', () => { socket.destroy(); resolve(true); });
    });
  }, 'Squid accepting connections');
  return { server: `http://${host}:${port}`, stop };
}

test('per-session HTTP and HTTPS egress through a locally authenticated upstream', { timeout: 25_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pg-proxy-'));
  const fixture = await startFixture(t, directory);
  const egress = await startEgress(t, directory, 3128, fixture);
  const denied = await startEgress(t, directory, 3129, fixture, false);
  const gateway = await startGateway(t, {
    default_proxy: 'residential', lightpanda_ca_cert: fixture.cert,
    proxies: {
      direct: { kind: 'direct' },
      residential: { kind: 'http', server: egress.server },
      denied: { kind: 'http', server: denied.server },
    },
  }, directory);

  const direct = await gateway.connect('/cdp?proxy=direct');
  const directPage = await direct.newPage();
  await directPage.goto(fixture.httpUrl);
  await directPage.locator('#catalog[data-ready="true"]').waitFor();
  assert.equal(fixture.proxiedHttpPaths.size, 0);

  const residential = await gateway.connect();
  const page = await residential.newPage();
  for (const url of [fixture.httpUrl, fixture.httpsUrl]) {
    const response = await page.goto(`${url}/redirect`);
    assert.equal(response.status(), 200);
    assert.equal(page.url(), `${url}/`);
    assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
  }
  for (const path of ['/redirect', '/', '/catalog.js', '/catalog.json']) {
    assert.ok(fixture.proxiedHttpPaths.has(path), `Missing authenticated HTTP request for ${path}`);
    assert.ok(fixture.originRequests.some((request) => request.scheme === 'https' && request.path === path));
  }
  assert.ok(fixture.connectCount > 0, 'Expected authenticated HTTPS CONNECT');

  const initialTunnels = fixture.connectCount;
  fixture.proxiedHttpPaths.clear();
  const httpFetch = await gateway.fetchPage(`${fixture.httpUrl}/redirect`);
  assert.equal(httpFetch.status, 200);
  assert.equal((await httpFetch.json()).url, `${fixture.httpUrl}/`);
  for (const path of ['/redirect', '/', '/catalog.js', '/catalog.json']) {
    assert.ok(fixture.proxiedHttpPaths.has(path), `Missing proxied fetch request for ${path}`);
  }
  const httpsFetch = await gateway.fetchPage(fixture.httpsUrl, 'residential');
  assert.equal(httpsFetch.status, 200);
  assert.match((await httpsFetch.json()).html, /bamboo, fern/);
  assert.ok(fixture.connectCount > initialTunnels, 'HTTP endpoint must use HTTPS CONNECT');

  const originCount = fixture.originRequests.length;
  const invalid = await gateway.connect('/cdp?proxy=denied');
  const invalidPage = await invalid.newPage();
  for (const url of [fixture.httpUrl, fixture.httpsUrl]) {
    const response = await invalidPage.goto(url, { timeout: 3_000 }).catch(() => null);
    assert.notEqual(response?.ok(), true);
  }
  assert.ok(fixture.proxyDenials >= 2);
  assert.equal(fixture.originRequests.length, originCount);

  await residential.close();
  await egress.stop();
  const unavailable = await gateway.connect('/cdp?proxy=residential');
  const unavailablePage = await unavailable.newPage();
  for (const url of [fixture.httpUrl, fixture.httpsUrl]) {
    const response = await unavailablePage.goto(url, { timeout: 3_000 }).catch(() => null);
    assert.notEqual(response?.ok(), true);
  }
  const fetchUnavailable = await gateway.fetchPage(fixture.httpsUrl);
  assert.equal(fetchUnavailable.status, 502);
  assert.deepEqual(await fetchUnavailable.json(), { error: 'fetch_failed' });
  assert.equal(fixture.originRequests.length, originCount, 'proxy failures must not connect directly');
  await directPage.goto(fixture.httpUrl);
  assert.equal(await directPage.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
});

test('HTTP fetch validates input and returns rendered HTML and origin status as JSON', { timeout: 20_000 }, async (t) => {
  const gateway = await startGateway(t);
  const fixture = await startFixture(t, gateway.directory);
  assert.equal((await gateway.fetchPage(fixture.httpUrl, undefined, { headers: { authorization: 'Bearer invalid' } })).status, 401);
  const invalid = await gateway.fetchPage('file:///etc/hosts');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_url' });
  assert.equal((await gateway.fetchPage(fixture.httpUrl, 'unknown')).status, 400);
  assert.equal((await gateway.fetchPage('x'.repeat(17_000))).status, 413);
  assert.equal(gateway.events.length, 0);

  const ok = await gateway.fetchPage(`${fixture.httpUrl}/redirect`);
  assert.equal(ok.status, 200);
  const page = await ok.json();
  assert.equal(page.url, `${fixture.httpUrl}/`);
  assert.equal(page.http_status, 200);
  assert.equal(page.title, 'PandaGang smoke fixture');
  assert.match(page.html, /bamboo, fern/);

  const missing = await gateway.fetchPage(`${fixture.httpUrl}/missing`);
  assert.equal(missing.status, 200);
  assert.equal((await missing.json()).http_status, 404);

  const large = await gateway.fetchPage(`${fixture.httpUrl}/large`);
  assert.equal(large.status, 502);
  assert.deepEqual(await large.json(), { error: 'response_too_large' });
  await until(() => gateway.events.length === 6 && gateway.pids.size === 0, 'all fetch processes reaped');
  assert.deepEqual(await childPids(gateway), new Set());
});

test('HTTP fetch and CDP compete for the same FIFO queue and process slot', { timeout: 20_000 }, async (t) => {
  const gateway = await startGateway(t, { max_sessions: 1 });
  const fixture = await startFixture(t, gateway.directory);
  const firstBrowser = await gateway.connect();
  const httpWaiting = gateway.fetchPage(`${fixture.httpUrl}/held`);
  httpWaiting.catch(() => {});
  await until(() => gateway.queued === 1, 'HTTP request waiting behind CDP');
  let cdpAdmitted = false;
  const cdpWaiting = gateway.connect().then((browser) => { cdpAdmitted = true; return browser; });
  cdpWaiting.catch(() => {});
  await until(() => gateway.queued === 2, 'second CDP request waiting behind HTTP');
  const overflow = await gateway.fetchPage(fixture.httpUrl);
  assert.equal(overflow.status, 429);
  assert.ok(Number(overflow.headers.get('retry-after')) > 0);
  assert.deepEqual(await overflow.json(), { error: 'session_queue_busy' });

  await firstBrowser.close();
  await until(() => fixture.originRequests.some(({ path }) => path === '/held'), 'HTTP fetch admitted first');
  assert.equal(cdpAdmitted, false);
  assert.equal((await childPids(gateway)).size, 1);
  fixture.releaseHeld();
  const response = await httpWaiting;
  assert.equal(response.status, 200);
  assert.match((await response.json()).html, /Released/);

  const nextBrowser = await cdpWaiting;
  await nextBrowser.close();
  await until(() => gateway.events.length === 6 && gateway.pids.size === 0, 'all mixed sessions reaped');
  assert.deepEqual(gateway.events.map(({ kind }) => kind), ['started', 'reaped', 'started', 'reaped', 'started', 'reaped']);
  assert.equal(gateway.peak, 1);
});

test('fetch timeout or client disconnect reclaims the worker', { timeout: 15_000 }, async (t) => {
  await t.test('deadline expires while Lightpanda is fetching', async (t) => {
    const gateway = await startGateway(t, { max_sessions: 1, session_timeout_ms: 750 });
    const fixture = await startFixture(t, gateway.directory);
    const response = await gateway.fetchPage(`${fixture.httpUrl}/held`);
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), { error: 'fetch_timeout' });
    await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'timed-out fetch reaped');
  });
  await t.test('HTTP client closes while Lightpanda is fetching', async (t) => {
    const gateway = await startGateway(t, { max_sessions: 1, session_timeout_ms: 10_000 });
    const fixture = await startFixture(t, gateway.directory);
    const abort = new AbortController();
    const response = gateway.fetchPage(`${fixture.httpUrl}/held`, undefined, { signal: abort.signal });
    const disconnected = assert.rejects(response, { name: 'AbortError' });
    await until(() => fixture.originRequests.some(({ path }) => path === '/held'), 'request to held origin');
    abort.abort();
    await disconnected;
    await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'cancelled fetch reaped');
    assert.deepEqual(await childPids(gateway), new Set());
  });
});

test('five Lightpanda processes, FIFO queue and no early release during cleanup', { timeout: 20_000 }, async (t) => {
  const gateway = await startGateway(t, { metrics_listen: `${host}:0` });
  assert.equal((await gateway.get('/healthz')).status, 200);
  assert.equal((await gateway.get('/readyz')).status, 200);

  const firstBrowser = await gateway.connect('/cdp?proxy=direct');
  const firstPid = gateway.events[0].pid;
  const otherBrowsers = await Promise.all(Array.from({ length: 4 }, () => gateway.connect()));
  const initialPids = await childPids(gateway);
  assert.equal(initialPids.size, 5);
  for (const pid of initialPids) assert.equal(await readlink(`/proc/${pid}/exe`), lightpanda);

  const fixture = await startFixture(t, gateway.directory);
  const page = await firstBrowser.newPage();
  await page.goto(fixture.httpUrl);
  assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
  await page.close();

  const firstWaiting = gateway.connect();
  firstWaiting.catch(() => {});
  await until(() => gateway.queued === 1, 'first queue entry');
  let secondAdmitted = false;
  const secondWaiting = gateway.connect().then((browser) => { secondAdmitted = true; return browser; });
  secondWaiting.catch(() => {});
  await until(() => gateway.queued === 2, 'second queue entry');
  assert.equal((await gateway.get('/metrics')).status, 404);
  const metrics = await gateway.metrics();
  assert.match(metrics, /^pandagang_sessions_in_use 5$/m);
  assert.match(metrics, /^pandagang_sessions_active 5$/m);
  assert.match(metrics, /^pandagang_sessions_queued 2$/m);
  assert.match(metrics, /^pandagang_startup_seconds_count 5$/m);
  const overflow = await gateway.upgrade().response;
  assert.equal(overflow.statusCode, 429);
  assert.ok(Number(overflow.headers['retry-after']) > 0);
  assert.deepEqual(await childPids(gateway), initialPids);

  // Hold a real child in cleanup long enough to verify that its slot remains occupied.
  process.kill(firstPid, 'SIGSTOP');
  await firstBrowser.close();
  await until(() => gateway.logs.includes(`session ended pid=${firstPid}`), 'cleanup of stopped child');
  assert.deepEqual(await childPids(gateway), initialPids);
  const sixthBrowser = await firstWaiting;
  assert.equal(secondAdmitted, false);
  const reapedIndex = gateway.events.findIndex((event) => event.kind === 'reaped' && event.pid === firstPid);
  assert.ok(reapedIndex >= 5);
  assert.equal(gateway.events[reapedIndex + 1].kind, 'started');
  assert.equal((await childPids(gateway)).size, 5);
  await assert.rejects(readlink(`/proc/${firstPid}/exe`), { code: 'ENOENT' });

  await otherBrowsers[0].close();
  const seventhBrowser = await secondWaiting;
  await Promise.all([...otherBrowsers.slice(1), sixthBrowser, seventhBrowser].map((browser) => browser.close()));
  await until(() => gateway.events.length === 14 && gateway.pids.size === 0, 'all seven children reaped');
  assert.deepEqual(await childPids(gateway), new Set());
  assert.equal(gateway.peak, 5);
  await until(async () => (await readdir(gateway.directory)).length === 3, 'all private socket directories removed');
  assert.deepEqual((await readdir(gateway.directory)).sort(), ['ca.pem', 'gateway.toml', 'key.pem']);
  const idleMetrics = await until(async () => {
    const body = await gateway.metrics();
    return /^pandagang_sessions_in_use 0$/m.test(body) && body;
  }, 'metrics to report all slots released');
  assert.match(idleMetrics, /^pandagang_queue_wait_seconds_count 2$/m);
  const ends = [...idleMetrics.matchAll(/^pandagang_session_ends_total\{[^}]+\} (\d+)$/gm)];
  assert.equal(ends.reduce((total, match) => total + Number(match[1]), 0), 7);
});

test('invalid requests consume no slot and cancelled or expired waiters are removed', { timeout: 15_000 }, async (t) => {
  const gateway = await startGateway(t, { max_sessions: 1, max_queued: 1, queue_timeout_ms: 800 });
  assert.equal((await gateway.upgrade({ headers: { authorization: 'Bearer invalid' } }).response).statusCode, 401);
  assert.equal((await gateway.upgrade({ headers: { host: 'invalid.local' } }).response).statusCode, 400);
  assert.equal((await gateway.upgrade({ headers: { origin: 'https://invalid.local' } }).response).statusCode, 403);
  assert.equal((await gateway.upgrade({ path: '/cdp?proxy=invalid' }).response).statusCode, 400);
  assert.equal((await gateway.upgrade({ headers: { 'sec-websocket-key': 'invalid' } }).response).statusCode, 400);
  assert.equal((await gateway.get('/cdp')).status, 401);
  assert.equal(gateway.events.length, 0);

  const browser = await gateway.connect();
  const cancelled = gateway.upgrade();
  const rejected = assert.rejects(cancelled.response, { code: 'ECONNRESET' });
  await until(() => gateway.queued === 1, 'cancelled request in queue');
  cancelled.req.destroy();
  await rejected;
  const expired = gateway.upgrade();
  assert.equal((await expired.response).statusCode, 429);
  assert.equal(gateway.queued, 2, 'the cancelled request must make space before its deadline');
  await browser.close();
  await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'only the admitted child reaped');
});

test('engine death and session timeout both reclaim a slot with queueing disabled', { timeout: 15_000 }, async (t) => {
  const gateway = await startGateway(t, { max_sessions: 1, max_queued: 0, session_timeout_ms: 750 });
  const first = await gateway.connect();
  assert.equal((await gateway.upgrade().response).statusCode, 429);
  assert.equal(gateway.queued, 0);
  process.kill(gateway.events[0].pid, 'SIGKILL');
  await until(() => !first.isConnected() && gateway.events.length === 2, 'crashed session closed and reaped');

  const second = await gateway.connect();
  await until(() => !second.isConnected() && gateway.events.length === 4, 'expired session closed and reaped');
  assert.ok(gateway.logs.includes('session timeout'));
  assert.deepEqual(await childPids(gateway), new Set());
});

test('startup failures and timeouts respond before upgrade and release capacity', { timeout: 15_000 }, async (t) => {
  await t.test('engine exits with a startup error', async (t) => {
    const gateway = await startGateway(t, { lightpanda_path: '/bin/false', max_queued: 0 });
    assert.equal((await gateway.upgrade().response).statusCode, 502);
    await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'failed engine reaped');
  });
  await t.test('engine misses startup deadline', async (t) => {
    const { directory, lightpanda_path } = await stalledEngine();
    const gateway = await startGateway(t, {
      lightpanda_path, startup_timeout_ms: 200, max_sessions: 1, max_queued: 0,
    }, directory);
    assert.equal((await gateway.upgrade().response).statusCode, 504);
    await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'timed-out engine reaped');
    assert.equal((await gateway.upgrade().response).statusCode, 504);
  });
  await t.test('client disconnects while the upgrade is waiting for startup', async (t) => {
    const { directory, lightpanda_path } = await stalledEngine();
    const gateway = await startGateway(t, { lightpanda_path, startup_timeout_ms: 10_000 }, directory);
    const pending = gateway.upgrade();
    const disconnected = assert.rejects(pending.response, { code: 'ECONNRESET' });
    await until(() => gateway.pids.size === 1, 'engine starting for the pending upgrade');
    pending.req.destroy();
    await disconnected;
    await until(() => gateway.events.length === 2 && gateway.pids.size === 0, 'engine reaped before startup timeout');
    assert.deepEqual(await childPids(gateway), new Set());
  });
});

test('SIGTERM rejects queued requests and reaps active children', { timeout: 15_000 }, async (t) => {
  const gateway = await startGateway(t, { max_sessions: 1 });
  const browser = await gateway.connect();
  const pending = gateway.upgrade();
  await until(() => gateway.queued === 1, 'waiting request before shutdown');
  gateway.child.kill('SIGTERM');
  assert.equal((await pending.response).statusCode, 503);
  await until(() => !browser.isConnected(), 'active session disconnected');
  assert.deepEqual(await gateway.closed, [0, null]);
  assert.equal(gateway.pids.size, 0);
  assert.equal(gateway.events.length, 2);
});
