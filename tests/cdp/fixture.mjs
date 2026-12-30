import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createConnection } from 'node:net';
import { join } from 'node:path';

export const host = '127.0.0.1';
const proxyCredentials = 'fixture-user:fixture-password';
const proxyAuthorization = `Basic ${Buffer.from(proxyCredentials).toString('base64')}`;

const html = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>PandaGang smoke fixture</title>
  <h1>Catalog</h1>
  <output id="catalog"></output>
  <form>
    <label>Name <input name="name"></label>
    <button>Submit</button>
  </form>
  <output id="result"></output>
  <script src="/catalog.js" defer></script>
</html>`;

const script = `
const catalog = document.querySelector('#catalog');
fetch('/catalog.json')
  .then((response) => response.json())
  .then(({ items }) => {
    catalog.textContent = items.join(', ');
    catalog.dataset.ready = 'true';
  });
document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault();
  document.querySelector('#result').textContent = event.currentTarget.elements.name.value;
});`;

function serveCatalog(incoming, response) {
  assert.equal(incoming.headers['proxy-authorization'], undefined);
  switch (incoming.url) {
    case '/redirect':
      response.writeHead(302, { location: '/', 'cache-control': 'no-store' }).end();
      break;
    case '/':
    case '/missing':
      response.writeHead(incoming.url === '/missing' ? 404 : 200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'fixture=catalog; Path=/',
      }).end(html);
      break;
    case '/large':
      response.writeHead(200, { 'content-type': 'text/html' })
        .end(`<html><body>${'x'.repeat(2 * 1024 * 1024 + 128)}</body></html>`);
      break;
    case '/catalog.js':
      response.writeHead(200, { 'content-type': 'application/javascript' }).end(script);
      break;
    case '/catalog.json':
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ items: ['bamboo', 'fern'] }));
      break;
    default:
      response.writeHead(404).end();
  }
}

export async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

export function connectStreams(client, upstream) {
  client.once('error', () => upstream.destroy());
  upstream.once('error', () => client.destroy());
  client.once('close', () => upstream.destroy());
  upstream.once('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
}

export async function startFixture(t, directory) {
  const cert = join(directory, 'ca.pem');
  const key = join(directory, 'key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
    '-subj', `/CN=${host}`, '-addext', `subjectAltName=IP:${host}`,
    '-keyout', key, '-out', cert,
  ], { stdio: 'pipe' });

  const originRequests = [];
  const held = new Set();
  const track = (scheme) => (incoming, response) => {
    originRequests.push({ scheme, path: incoming.url });
    if (incoming.url === '/held') {
      held.add(response);
      response.once('close', () => held.delete(response));
      return;
    }
    serveCatalog(incoming, response);
  };
  const http = createServer(track('http'));
  const https = createHttpsServer({ cert: await readFile(cert), key: await readFile(key) }, track('https'));
  const httpPort = await listen(http);
  t.after(() => new Promise((resolve) => {
    http.close(resolve);
    http.closeAllConnections();
  }));
  const httpsPort = await listen(https);
  t.after(() => new Promise((resolve) => {
    https.close(resolve);
    https.closeAllConnections();
  }));
  const httpUrl = `http://${host}:${httpPort}`;
  const httpsUrl = `https://${host}:${httpsPort}`;

  const proxiedHttpPaths = new Set();
  const tunnels = new Set();
  let connectCount = 0;
  let proxyDenials = 0;
  const proxy = createServer((incoming, response) => {
    if (incoming.headers['proxy-authorization'] !== proxyAuthorization) {
      proxyDenials += 1;
      response.writeHead(407, { 'proxy-authenticate': 'Basic realm="fixture"' }).end();
      return;
    }
    const target = new URL(incoming.url, 'http://invalid.local');
    if (incoming.method !== 'GET' || target.origin !== httpUrl) {
      response.writeHead(403).end();
      return;
    }
    const path = target.pathname + target.search;
    proxiedHttpPaths.add(path);
    const upstream = request({ host, port: httpPort, path }, (result) => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    });
    upstream.once('error', () => response.writeHead(502).end());
    upstream.end();
  });
  proxy.on('connect', (incoming, client, head) => {
    if (incoming.headers['proxy-authorization'] !== proxyAuthorization) {
      proxyDenials += 1;
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\nConnection: close\r\n\r\n');
      return;
    }
    if (incoming.url !== `${host}:${httpsPort}`) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    tunnels.add(client);
    client.once('close', () => tunnels.delete(client));
    const upstream = createConnection({ host, port: httpsPort }, () => {
      connectCount += 1;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      connectStreams(client, upstream);
    });
    upstream.once('error', () => client.destroy());
    client.once('error', () => upstream.destroy());
  });
  const proxyPort = await listen(proxy);
  t.after(() => {
    for (const tunnel of tunnels) tunnel.destroy();
    return new Promise((resolve) => proxy.close(resolve));
  });

  return {
    cert, httpUrl, httpsUrl, proxiedHttpPaths, originRequests,
    releaseHeld() {
      for (const response of held) {
        response.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>Released</body></html>');
      }
    },
    proxyUrl: `http://${proxyCredentials}@${host}:${proxyPort}`,
    get connectCount() { return connectCount; },
    get proxyDenials() { return proxyDenials; },
  };
}
