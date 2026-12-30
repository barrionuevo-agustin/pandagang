import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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
    case '/selector-redirect':
      response.writeHead(302, { location: '/selector-present' }).end();
      break;
    case '/selector-present':
      response.writeHead(404, { 'content-type': 'text/html' })
        .end('<!doctype html><title>Selector fixture</title><p id="present" hidden>Available</p>');
      break;
    case '/selector-delayed':
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
        <title>Delayed selector fixture</title>
        <script>
          fetch('/selector-data').then(response => response.text()).then(text => {
            const node = document.createElement('output');
            node.id = 'delayed';
            node.textContent = text;
            document.body.append(node);
          });
        </script>`);
      break;
    case '/selector-data': {
      const timer = setTimeout(() => {
        response.writeHead(200, { 'content-type': 'text/plain' }).end('Loaded asynchronously');
      }, 300);
      response.once('close', () => clearTimeout(timer));
      break;
    }
    case '/extract-redirect':
      response.writeHead(302, { location: '/extract-catalog' }).end();
      break;
    case '/extract-catalog':
      response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
        <title>Extraction fixture</title>
        <h1> Catálogo <span>verde</span> </h1>
        <a class="product" href="/productos/uno" data-stock=""> Uno </a>
        <a class="product"> Dos </a>
        <div id="blank">   </div>
        <script>
          document.querySelectorAll = () => [];
          Element.prototype.getAttribute = () => "page override";
        </script>`);
      break;
    case '/extract-many':
      response.writeHead(200, { 'content-type': 'text/html' })
        .end(`<!doctype html>${'<p>item</p>'.repeat(501)}`);
      break;
    case '/extract-large':
      response.writeHead(200, { 'content-type': 'text/html' })
        .end(`<!doctype html><p>${'x'.repeat(1_100_000)}</p>`);
      break;
    case '/advanced':
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
        <iframe title="Catalog frame" src="/frame"></iframe>
        <a href="/popup" target="_blank">Open popup</a>
        <a href="/download">Download catalog</a>`);
      break;
    case '/frame':
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1>Frame catalog</h1>');
      break;
    case '/popup':
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1>Popup catalog</h1>');
      break;
    case '/download':
      response.writeHead(200, {
        'content-type': 'text/plain',
        'content-disposition': 'attachment; filename="catalog.txt"',
      }).end('bamboo, fern\n');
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

export function createFixtureCertificate(directory) {
  const cert = join(directory, 'ca.pem');
  const key = join(directory, 'key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
    '-subj', `/CN=${host}`, '-addext', `subjectAltName=IP:${host}`,
    '-keyout', key, '-out', cert,
  ], { stdio: 'pipe' });
  return { cert, key };
}

export async function startFixture(t, directory, { cert, key } = createFixtureCertificate(directory)) {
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

export async function until(check, description, ms = 4_000) {
  const end = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(10);
  } while (Date.now() < end);
  assert.fail(`Timed out waiting for ${description}`);
}

export async function startEgress(t, directory, port, fixture, validCredentials = true) {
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
