import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const waitFor = { selector: '#products[data-ready="true"]', timeout_ms: 5_000 };
const fields = {
  title: { selector: 'h1' },
  names: { selector: '.product', many: true },
  links: { selector: '.product', attribute: 'href', many: true },
  codes: { selector: '.product', attribute: 'data-code', many: true },
  missing: { selector: '#missing' },
};
const expectedData = {
  title: 'Plants',
  names: ['Fern', 'Bamboo'],
  links: ['/plants/fern', '/plants/bamboo'],
  codes: ['fern', null],
  missing: null,
};

function browserlessFunction(capture) {
  return `export default async ({ page, context }) => {
    const response = await page.goto(context.url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    const result = { url: page.url(), http_status: response.status() };
    ${capture ? `
      await page.waitForSelector(context.wait_for.selector, { timeout: context.wait_for.timeout_ms });
      const snapshot = await page.evaluate((${capture}), Object.entries(context.extract), 500, 2097152);
      if (snapshot.status !== 'complete') throw new Error(snapshot.status);
      return { ...result, title: snapshot.title, html: snapshot.html, data: snapshot.data };
    ` : `
      return { ...result, title: await page.title(), html: await page.content() };
    `}
  };`;
}

export async function createFetchSession({ target, scenario, site, token }) {
  const extraction = scenario === 'fetch-extract';
  const url = `${site}${extraction ? '/extract-redirect' : '/static'}`;
  const request = extraction ? { url, wait_for: waitFor, extract: fields } : { url };
  const panda = target === 'pandagang';
  const endpoint = panda
    ? 'http://pandagang:8080/v1/fetch'
    : `http://browserless:3000/chromium/function?token=${encodeURIComponent(token)}`;
  const headers = { 'content-type': 'application/json' };
  if (panda) headers.authorization = `Bearer ${token}`;
  // Use the same DOM capture routine for Browserless, with explicit defaults on the wire.
  const capture = !panda && extraction ? await readFile(new URL('./extract.js', import.meta.url), 'utf8') : null;
  const extract = Object.fromEntries(Object.entries(fields)
    .map(([name, field]) => [name, { attribute: null, many: false, ...field }]));
  const context = extraction ? { ...request, extract } : request;
  const body = JSON.stringify(panda ? request : { code: browserlessFunction(capture), context });

  return async () => {
    const started = performance.now();
    try {
      const response = await fetch(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(25_000) });
      const text = await response.text();
      assert.equal(response.status, 200, `HTTP ${response.status}: ${text.slice(0, 400)}`);
      const result = JSON.parse(text);
      assert.equal(result.http_status, 200);
      assert.equal(result.url, extraction ? `${site}/extract` : url);
      assert.equal(result.title, extraction ? 'Plants' : 'Catalog');
      if (extraction) {
        assert.deepEqual(result.data, expectedData);
        assert.match(result.html, /data-ready="true"/);
        assert.match(result.html, /href="\/plants\/fern"/);
      } else {
        assert.equal(Object.hasOwn(result, 'data'), false);
        assert.match(result.html, /<h1>Catalog<\/h1>/);
        assert.match(result.html, /<p id="items">60 items<\/p>/);
      }
      const completeMs = performance.now() - started;
      return { workflow: scenario, validatedMs: completeMs, completeMs };
    } catch (error) {
      return { workflow: scenario, error: error.message.replaceAll(token, '[token]').slice(0, 1_000), completeMs: performance.now() - started };
    }
  };
}
