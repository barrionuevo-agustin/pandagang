import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { startFixture } from './fixture.mjs';

const endpoint = process.env.CDP_PROBE_ENDPOINT ?? 'ws://127.0.0.1:8080/cdp';
const diagnostic = process.env.CDP_PROBE_ENDPOINT !== undefined;
const headers = process.env.PANDAGANG_TOKEN
  ? { authorization: `Bearer ${process.env.PANDAGANG_TOKEN}` }
  : {};

async function openPage(t, url) {
  const browser = await chromium.connectOverCDP(endpoint, { headers, timeout: 5_000 });
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(3_000);
  if (url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 5_000 });
  return page;
}

async function downloadCatalog(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download catalog' }).click(),
  ]);
  return download;
}

test('advanced Playwright CDP flows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pg-cdp-advanced-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = await startFixture(t, directory);
  const advanced = `${fixture.httpUrl}/advanced`;

  await t.test('reads the iframe element and can navigate directly to its source', { timeout: 12_000 }, async (subtest) => {
    const page = await openPage(subtest, advanced);
    assert.equal(await page.locator('iframe').getAttribute('src'), '/frame');
    await page.goto(`${fixture.httpUrl}/frame`, { timeout: 5_000 });
    assert.equal(await page.getByRole('heading').textContent(), 'Frame catalog');
  });

  await t.test('reads a same-origin iframe with frameLocator', {
    timeout: 12_000,
    todo: diagnostic ? false : 'Lightpanda 1.0.11 does not load the child frame in this fixture',
  }, async (subtest) => {
    const page = await openPage(subtest, advanced);
    assert.equal(await page.frameLocator('iframe').getByRole('heading').textContent(), 'Frame catalog');
  });

  await t.test('receives a popup Page event and reads its DOM', { timeout: 12_000 }, async (subtest) => {
    const page = await openPage(subtest, advanced);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('link', { name: 'Open popup' }).click(),
    ]);
    assert.equal(await popup.getByRole('heading').textContent(), 'Popup catalog');
  });

  await t.test('receives an attachment download with a filename and successful completion', { timeout: 12_000 }, async (subtest) => {
    const page = await openPage(subtest, advanced);
    const download = await downloadCatalog(page);
    assert.equal(download.suggestedFilename(), 'catalog.txt');
    assert.equal(await download.failure(), null);
  });

  await t.test('reads the attachment contents from the Playwright client', {
    timeout: 12_000,
    todo: diagnostic ? false : 'The download stream returns no bytes from the separate client container',
  }, async (subtest) => {
    const page = await openPage(subtest, advanced);
    const download = await downloadCatalog(page);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString('utf8'), 'bamboo, fern\n');
  });

  await t.test('intercepts a fetch with page.route and serves a replacement JSON body', { timeout: 12_000 }, async (subtest) => {
    const page = await openPage(subtest);
    const originStart = fixture.originRequests.length;
    await page.route('**/catalog.json', (route) => route.fulfill({ json: { items: ['cedar'] } }));
    await page.goto(fixture.httpUrl, { waitUntil: 'domcontentloaded', timeout: 5_000 });
    assert.equal(await page.locator('#catalog[data-ready="true"]').textContent(), 'cedar');
    assert.ok(fixture.originRequests.slice(originStart).every(({ path }) => path !== '/catalog.json'));
  });
});
