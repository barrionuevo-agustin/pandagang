import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startFixture } from './fixture.mjs';

const gateway = '127.0.0.1:8080';
const authorization = `Bearer ${process.env.PANDAGANG_TOKEN}`;

function fetchPage(url, wait_for, extract) {
  return fetch(`http://${gateway}/v1/fetch`, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ url, wait_for, extract }),
    signal: AbortSignal.timeout(8_000),
  });
}

test('production image serves JSON fetch and Playwright CDP from its default configuration', { timeout: 25_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pg-production-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = await startFixture(t, directory);

  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
    ready = await fetch(`http://${gateway}/readyz`, { signal: AbortSignal.timeout(200) })
      .then((response) => response.ok).catch(() => false);
    if (!ready) await delay(50);
  }
  assert.ok(ready, 'production gateway did not become ready');

  const response = await fetchPage(`${fixture.httpUrl}/redirect`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.http_status, 200);
  assert.equal(result.url, `${fixture.httpUrl}/`);
  assert.match(result.html, /bamboo, fern/);
  assert.equal(Object.hasOwn(result, 'data'), false);

  const browser = await chromium.connectOverCDP(`ws://${gateway}/cdp`, { headers: { authorization } });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(fixture.httpUrl);
  assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
  await browser.close();

  await t.test('captures a present hidden selector after redirect and preserves the origin status', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/selector-redirect`, { selector: '#present' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.url, `${fixture.httpUrl}/selector-present`);
    assert.equal(result.http_status, 404);
    assert.equal(result.title, 'Selector fixture');
    assert.match(result.html, /<p\b(?=[^>]*\bid="present")(?=[^>]*\bhidden\b)[^>]*>Available<\/p>/);
  });

  await t.test('waits for a selector inserted after an asynchronous HTTP response', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/selector-delayed`, { selector: '#delayed', timeout_ms: 2_000 });
    assert.equal(response.status, 200);
    assert.match((await response.json()).html, /<output id="delayed">Loaded asynchronously<\/output>/);
  });

  await t.test('reports selector_timeout when the selector never appears', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/selector-present`, { selector: '#never', timeout_ms: 200 });
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), { error: 'selector_timeout' });
  });

  await t.test('rejects invalid CSS before navigating to the requested URL', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/missing`, { selector: '[' });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: 'invalid_selector' });
    assert.ok(!fixture.originRequests.some(({ path }) => path === '/missing'));
  });

  await t.test('validates selector size and timeout values', async () => {
    const url = `${fixture.httpUrl}/selector-present`;
    for (const selector of ['', ' \t', 'a'.repeat(513)]) {
      const response = await fetchPage(url, { selector });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: 'invalid_selector' });
    }
    for (const timeout_ms of [0, -1, 1.5, '200', 2 ** 32, null]) {
      const response = await fetchPage(url, { selector: '#present', timeout_ms });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: 'invalid_request_body' });
    }
  });

  await t.test('rejects an oversized HTML snapshot instead of returning a truncated page', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/large`, { selector: 'body' });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'response_too_large' });
  });

  await t.test('extracts text, literal attributes, ordered arrays and missing fields after a redirect', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/extract-redirect`, undefined, {
      title: { selector: 'h1' },
      first: { selector: '.product' },
      products: { selector: '.product', many: true },
      hrefs: { selector: '.product', attribute: 'href', many: true },
      stock: { selector: '.product', attribute: 'data-stock' },
      notFound: { selector: '#absent' },
      noMatches: { selector: '#absent', many: true },
      noAttribute: { selector: 'h1', attribute: 'href' },
      blank: { selector: '#blank' },
      ['__proto__']: { selector: 'h1' },
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.url, `${fixture.httpUrl}/extract-catalog`);
    assert.equal(result.http_status, 404);
    assert.equal(result.title, 'Extraction fixture');
    assert.match(result.html, /^<!DOCTYPE html>/i);
    assert.match(result.html, /<h1> Catálogo <span>verde<\/span> <\/h1>/);
    assert.deepEqual(result.data, {
      title: 'Catálogo verde', first: 'Uno', products: ['Uno', 'Dos'],
      hrefs: ['/productos/uno', null], stock: '', notFound: null,
      noMatches: [], noAttribute: null, blank: '', ['__proto__']: 'Catálogo verde',
    });
  });

  await t.test('captures the extracted fields and HTML after wait_for observes an asynchronous insertion', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/selector-delayed`, { selector: '#delayed', timeout_ms: 2_000 }, {
      loaded: { selector: '#delayed' },
      ids: { selector: 'output', attribute: 'id', many: true },
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.match(result.html, /<output id="delayed">Loaded asynchronously<\/output>/);
    assert.deepEqual(result.data, { loaded: 'Loaded asynchronously', ids: ['delayed'] });
  });

  await t.test('returns an empty data object for an empty extraction map', async () => {
    const response = await fetchPage(`${fixture.httpUrl}/extract-catalog`, undefined, {});
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, {});
  });

  await t.test('rejects malformed or oversized extraction options before navigation', async () => {
    const fields = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`field${index}`, { selector: 'h1' }]));
    for (const [extract, error] of [
      [null, 'invalid_request_body'],
      [{ field: { selector: 'h1', many: 'true' } }, 'invalid_request_body'],
      [fields, 'invalid_extract'],
      [{ field: { selector: 'h1', attribute: '' } }, 'invalid_extract'],
      [{ field: { selector: 'a'.repeat(513) } }, 'invalid_selector'],
      [{ field: { selector: '[' } }, 'invalid_selector'],
    ]) {
      const response = await fetchPage(`${fixture.httpUrl}/missing`, undefined, extract);
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error });
    }
    assert.ok(!fixture.originRequests.some(({ path }) => path === '/missing'));
  });

  await t.test('enforces match and combined response limits without returning partial results', async () => {
    const scalar = await fetchPage(`${fixture.httpUrl}/extract-many`, undefined, { first: { selector: 'p' } });
    assert.equal(scalar.status, 200);
    assert.equal((await scalar.json()).data.first, 'item');
    const many = await fetchPage(`${fixture.httpUrl}/extract-many`, undefined, { items: { selector: 'p', many: true } });
    assert.equal(many.status, 422);
    assert.deepEqual(await many.json(), { error: 'extraction_limit_exceeded' });

    const oversized = await fetchPage(`${fixture.httpUrl}/extract-large`, undefined, { contents: { selector: 'p' } });
    assert.equal(oversized.status, 502);
    assert.deepEqual(await oversized.json(), { error: 'response_too_large' });
  });
});
