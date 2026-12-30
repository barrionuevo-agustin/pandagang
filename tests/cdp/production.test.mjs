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

test('production image serves JSON fetch and Playwright CDP from its default configuration', { timeout: 15_000 }, async (t) => {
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

  const response = await fetch(`http://${gateway}/v1/fetch`, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ url: `${fixture.httpUrl}/redirect` }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.http_status, 200);
  assert.equal(result.url, `${fixture.httpUrl}/`);
  assert.match(result.html, /bamboo, fern/);

  const browser = await chromium.connectOverCDP(`ws://${gateway}/cdp`, { headers: { authorization } });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(fixture.httpUrl);
  assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'bamboo, fern');
});
