import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { connectStreams, host, listen, startFixture } from './fixture.mjs';

const executable = process.env.LIGHTPANDA_PATH || 'lightpanda';
const tcpPort = process.env.LIGHTPANDA_CDP_PORT ?? '9222';

async function withLightpanda(args, endpoint, run) {
  const child = spawn(executable, ['serve', ...args], {
    env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: 'true', NO_PROXY: '', no_proxy: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const collect = (chunk) => { output = (output + chunk).slice(-4096); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  let childError;
  child.on('error', (error) => { childError = error; });
  const closed = new Promise((resolve) => child.once('close', resolve));

  try {
    const deadline = Date.now() + 5_000;
    while (true) {
      if (childError) throw childError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error('Lightpanda exited before accepting CDP connections');
      }
      const version = await fetch(`http://${endpoint}/json/version`, {
        signal: AbortSignal.timeout(250),
      }).then((response) => response.ok ? response.json() : null).catch(() => null);
      if (version) {
        assert.match(version.Browser, /^Lightpanda\//i);
        break;
      }
      if (Date.now() >= deadline) throw new Error('Lightpanda CDP startup timed out');
      await delay(50);
    }
    const browser = await chromium.connectOverCDP(`ws://${endpoint}/`, { timeout: 5_000 });
    try {
      await run(browser);
    } finally {
      await browser.close();
      assert.equal(browser.isConnected(), false);
    }
  } catch (error) {
    throw new Error(`${error.message}\nLightpanda output:\n${output}`, { cause: error });
  } finally {
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 1_000);
    try {
      await closed;
    } finally {
      clearTimeout(kill);
    }
  }
}

async function verifyCatalog(browser, url) {
  const context = await browser.newContext();
  context.setDefaultTimeout(4_000);
  try {
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    assert.equal(await page.locator('h1').textContent(), 'Catalog');
    assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
    assert.equal(await page.evaluate(() => document.title), 'PandaGang smoke fixture');
    await page.getByLabel('Name').fill('PandaGang');
    await page.getByRole('button', { name: 'Submit' }).click();
    assert.equal(await page.locator('#result').textContent(), 'PandaGang');
    const cookies = await context.cookies(url);
    assert.ok(cookies.some(({ name, value }) => name === 'fixture' && value === 'catalog'));
  } finally {
    await context.close();
  }
}

test('Playwright connects to Lightpanda over CDP', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pandagang-'));
  try {
    const fixture = await startFixture(t, directory);
    const tcpArgs = ['--host', host, '--port', tcpPort];
    await t.test('TCP WebSocket', { timeout: 25_000 }, async () => {
      await withLightpanda(tcpArgs, `${host}:${tcpPort}`, (browser) => verifyCatalog(browser, fixture.httpUrl));
    });

    await t.test('WebSocket over a private Unix socket', { timeout: 25_000 }, async (subtest) => {
      const socket = join(directory, 'cdp.sock');
      const bridge = createServer((client) => connectStreams(client, createConnection(socket)));
      const port = await listen(bridge);
      subtest.after(() => new Promise((resolve) => bridge.close(resolve)));
      await withLightpanda(['--unix-socket', socket], `${host}:${port}`, async (browser) => {
        assert.equal((await stat(socket)).mode & 0o777, 0o600);
        await verifyCatalog(browser, fixture.httpUrl);
      });
    });

    await t.test('authenticated HTTP proxy, including HTTPS CONNECT', { timeout: 25_000 }, async () => {
      await withLightpanda([
        ...tcpArgs, '--http-proxy', fixture.proxyUrl, '--ca-cert', fixture.cert,
      ], `${host}:${tcpPort}`, async (browser) => {
        await verifyCatalog(browser, fixture.httpUrl);
        for (const path of ['/', '/catalog.js', '/catalog.json']) {
          assert.ok(fixture.proxiedHttpPaths.has(path), `Missing proxied HTTP request for ${path}`);
        }
        await verifyCatalog(browser, fixture.httpsUrl);
        assert.ok(fixture.connectCount > 0, 'Expected an authenticated CONNECT tunnel');
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
