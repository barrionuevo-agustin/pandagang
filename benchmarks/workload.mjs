import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createFetchSession } from './fetch-workload.mjs';

const [, , target, lanes, count, warmupCount, scenario = 'playwright'] = process.argv;
const concurrency = Number(lanes);
const token = process.env.BENCH_TOKEN;
const site = 'http://fixture:8081';
const endpoint = target === 'pandagang'
  ? 'ws://pandagang:8080/cdp'
  : `ws://browserless:3000/chromium?token=${encodeURIComponent(token)}`;
const ready = target === 'pandagang'
  ? 'http://pandagang:8080/readyz'
  : `http://browserless:3000/pressure?token=${encodeURIComponent(token)}`;
const input = createInterface({ input: process.stdin });
const commands = input[Symbol.asyncIterator]();

async function waitReady(url) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(600) })
      .then(async (response) => { await response.arrayBuffer(); return response.ok; }).catch(() => false);
    if (ok) return;
    await sleep(250);
  }
  throw new Error(`Not ready: ${new URL(url).pathname}`);
}

async function expectCommand(command) {
  assert.equal((await commands.next()).value, command);
}

function send(event, data = {}) {
  console.log(JSON.stringify({ event, ...data }));
}

async function playwrightSession(index) {
  const workflow = index % 2 === 0 ? 'static' : 'dynamic';
  const started = performance.now();
  let browser;
  try {
    browser = await chromium.connectOverCDP(endpoint, {
      timeout: 15_000,
      ...(target === 'pandagang' ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    });
    const connectMs = performance.now() - started;
    const browserVersion = browser.version();
    const context = await browser.newContext();
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    const response = await page.goto(`${site}/${workflow}`, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    if (workflow === 'static') {
      assert.equal(await page.locator('h1').textContent(), 'Catalog');
      assert.equal(await page.locator('#items').textContent(), '60 items');
    } else {
      assert.equal(await page.locator('#total[data-ready="true"]').textContent(), '1830');
      await page.getByLabel('Name').fill('PandaGang');
      await page.getByRole('button', { name: 'Submit' }).click();
      assert.equal(await page.locator('#result').textContent(), 'PandaGang');
    }
    const validatedMs = performance.now() - started;
    await context.close();
    await browser.close();
    return { workflow, browserVersion, connectMs, validatedMs, completeMs: performance.now() - started };
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    return { workflow, error: error.message.replaceAll(token, '[token]').slice(0, 1000), completeMs: performance.now() - started };
  }
}

const session = scenario === 'playwright'
  ? playwrightSession
  : await createFetchSession({ target, scenario, site, token });

async function run(sessions) {
  const results = new Array(sessions);
  const start = performance.now();
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < sessions) {
      const index = next++;
      results[index] = await session(index);
    }
  }));
  return { elapsedMs: performance.now() - start, results };
}

try {
  await Promise.all([waitReady(ready), waitReady(`${site}/static`)]);
  send('ready');
  await expectCommand('warmup');
  send('warmed', await run(Number(warmupCount)));
  await expectCommand('measure');
  send('measured', await run(Number(count)));
} finally {
  input.close();
}
