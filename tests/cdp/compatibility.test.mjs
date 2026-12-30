import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { startEgress, startFixture, until } from './fixture.mjs';

const gateway = '127.0.0.1:8080';
const endpoint = `ws://${gateway}/cdp`;
const authorization = `Bearer ${process.env.PANDAGANG_TOKEN}`;
const python = promisify(execFile);

async function connect(t, profile = 'direct') {
  const browser = await chromium.connectOverCDP(`${endpoint}?proxy=${profile}`, {
    headers: { authorization }, timeout: 5_000,
  });
  t.after(() => browser.close());
  return browser;
}

async function catalog(page, origin) {
  page.setDefaultTimeout(3_000);
  const response = await page.goto(`${origin}/redirect`, { waitUntil: 'domcontentloaded', timeout: 5_000 });
  assert.equal(response.status(), 200);
  assert.equal(response.request().redirectedFrom()?.url(), `${origin}/redirect`);
  assert.equal(page.url(), `${origin}/`);
  const readyCatalog = page.locator('#catalog[data-ready="true"]');
  await readyCatalog.waitFor({ state: 'attached' });
  assert.equal(await readyCatalog.textContent(), 'bamboo, fern');
  assert.equal(await page.evaluate(() => document.title), 'PandaGang smoke fixture');
  await page.getByLabel('Name').fill('PandaGang');
  await page.getByRole('button', { name: 'Submit' }).click();
  assert.equal(await page.locator('#result').textContent(), 'PandaGang');
}

async function sessionCounts() {
  const response = await fetch('http://127.0.0.1:9090/metrics', { signal: AbortSignal.timeout(1_000) });
  assert.equal(response.status, 200);
  const metrics = await response.text();
  const count = (name) => {
    const value = new RegExp(`^pandagang_sessions_${name} (\\d+)$`, 'm').exec(metrics)?.[1];
    assert.ok(value, `missing session metric ${name}`);
    return Number(value);
  };
  return { inUse: count('in_use'), queued: count('queued') };
}

test('required CDP flows on the production image', async (t) => {
  assert.ok(process.env.PANDAGANG_TOKEN, 'PANDAGANG_TOKEN is required');
  await until(() => fetch(`http://${gateway}/readyz`, { signal: AbortSignal.timeout(250) })
    .then((response) => response.ok).catch(() => false), 'production gateway readiness', 5_000);
  const directory = await mkdtemp(join(tmpdir(), 'pg-compatibility-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = await startFixture(t, directory, {
    cert: '/compatibility/ca.pem',
    key: '/compatibility/key.pem',
  });

  await t.test('rejects missing and invalid Bearer credentials', { timeout: 12_000 }, async () => {
    await assert.rejects(chromium.connectOverCDP(endpoint, { timeout: 4_000 }), /401/);
    await assert.rejects(chromium.connectOverCDP(endpoint, {
      headers: { authorization: 'Bearer invalid' }, timeout: 4_000,
    }), /401/);
    assert.deepEqual(await sessionCounts(), { inUse: 0, queued: 0 });
  });

  await t.test('navigates, waits for DOM changes, submits JS forms and closes pages and contexts', { timeout: 15_000 }, async (subtest) => {
    const browser = await connect(subtest);
    const context = await browser.newContext();
    const page = await context.newPage();
    await catalog(page, fixture.httpUrl);
    await page.evaluate(() => setTimeout(() => {
      const marker = document.createElement('span');
      marker.id = 'inserted-later';
      marker.textContent = 'ready';
      document.body.append(marker);
    }, 100));
    const marker = page.locator('#inserted-later');
    await marker.waitFor({ state: 'attached' });
    assert.equal(await marker.textContent(), 'ready');
    await assert.rejects(page.locator('#never-present').waitFor({ state: 'attached', timeout: 250 }), { name: 'TimeoutError' });
    await page.close();
    assert.equal(page.isClosed(), true);
    assert.equal(context.pages().length, 0);
    await context.close();
    assert.ok(!browser.contexts().includes(context));
    const next = await browser.newContext();
    const nextPage = await next.newPage();
    await catalog(nextPage, fixture.httpUrl);
    await next.close();
    assert.equal(nextPage.isClosed(), true);
    await browser.close();
    assert.equal(browser.isConnected(), false);
  });

  await t.test('receives and isolates cookies across simultaneous sessions', { timeout: 15_000 }, async (subtest) => {
    const first = await connect(subtest);
    const second = await connect(subtest);
    const source = await first.newContext();
    const other = await second.newContext();
    const page = await source.newPage();
    await page.goto(fixture.httpUrl, { timeout: 4_000 });
    assert.ok((await source.cookies(fixture.httpUrl))
      .some(({ name, value }) => name === 'fixture' && value === 'catalog'));
    await source.addCookies([{ name: 'session', value: 'first', url: fixture.httpUrl }]);
    const otherPage = await other.newPage();
    await otherPage.goto(fixture.httpUrl, { timeout: 4_000 });
    assert.equal(await page.evaluate(() => document.cookie.includes('session=first')), true);
    assert.ok((await other.cookies(fixture.httpUrl)).every(({ name }) => name !== 'session'));
    assert.equal(await otherPage.evaluate(() => document.cookie.includes('session=first')), false);
  });

  await t.test('navigates HTTP and HTTPS with the named profile through an authenticated upstream', { timeout: 15_000 }, async (subtest) => {
    await startEgress(subtest, directory, 3128, fixture);
    const browser = await connect(subtest, 'residential');
    const page = await browser.newPage();
    const originStart = fixture.originRequests.length;
    await catalog(page, fixture.httpUrl);
    await catalog(page, fixture.httpsUrl);
    for (const path of ['/redirect', '/', '/catalog.js', '/catalog.json']) {
      assert.ok(fixture.proxiedHttpPaths.has(path), `missing authenticated HTTP request for ${path}`);
      assert.ok(fixture.originRequests.slice(originStart).some((entry) => entry.scheme === 'https' && entry.path === path));
    }
    assert.ok(fixture.connectCount > 0, 'expected authenticated HTTPS CONNECT');
    assert.equal(fixture.proxyDenials, 0);
  });

  await t.test('runs the Playwright Python client over authenticated CDP', { timeout: 15_000 }, async () => {
    await python('/opt/playwright-python/bin/python', ['production-python.py', endpoint, fixture.httpUrl], { timeout: 10_000 });
  });

  await t.test('queues the sixth request behind three CDP sessions and two fetch jobs', { timeout: 15_000 }, async (subtest) => {
    await until(async () => (await sessionCounts()).inUse === 0, 'the previous sessions to be reaped');
    const browsers = await Promise.all(Array.from({ length: 3 }, () => connect(subtest)));
    const requests = new AbortController();
    subtest.after(() => requests.abort());
    const jobs = Promise.all(Array.from({ length: 2 }, async (_, index) => {
      const extract = index === 0 ? { body: { selector: 'body' } } : undefined;
      const response = await fetch(`http://${gateway}/v1/fetch`, {
        method: 'POST', headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ url: `${fixture.httpUrl}/held`, extract }),
        signal: requests.signal,
      });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.match(result.html, /Released/);
      assert.deepEqual(result.data, extract ? { body: 'Released' } : undefined);
    }));
    jobs.catch(() => {});
    await until(() => fixture.originRequests.filter(({ path }) => path === '/held').length === 2, 'both fetch jobs to reach the held origin');
    assert.deepEqual(await sessionCounts(), { inUse: 5, queued: 0 });
    let admitted = false;
    const sixth = connect(subtest).then((browser) => {
      admitted = true;
      return browser;
    });
    sixth.catch(() => {});
    await until(async () => {
      assert.equal(admitted, false, 'sixth request started before a slot was released');
      const counts = await sessionCounts();
      assert.equal(counts.inUse, 5);
      return counts.queued === 1;
    }, 'the sixth request to enter the shared queue', 2_000);

    await browsers[0].close();
    const next = await sixth;
    assert.deepEqual(await sessionCounts(), { inUse: 5, queued: 0 });
    fixture.releaseHeld();
    await jobs;
    await Promise.all([...browsers.slice(1), next].map((browser) => browser.close()));
    await until(async () => (await sessionCounts()).inUse === 0, 'all admitted processes to be reaped');
    assert.deepEqual(await sessionCounts(), { inUse: 0, queued: 0 });
  });
});
