import { createServer } from 'node:http';

const html = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>${body}</html>`;
const items = Array.from({ length: 60 }, (_, index) => ({
  name: `Item ${index + 1}`,
  price: index + 1,
}));

const pages = {
  '/static': ['text/html', html('Catalog', '<h1>Catalog</h1><p id="items">60 items</p>')],
  '/dynamic': ['text/html', html('Order', `
    <h1>Order</h1>
    <output id="total"></output>
    <form><label>Name <input name="name"></label><button>Submit</button></form>
    <output id="result"></output>
    <script defer src="/catalog.js"></script>
  `)],
  '/catalog.js': ['application/javascript', `
    fetch('/items.json').then(response => response.json()).then(items => {
      const total = document.querySelector('#total');
      total.textContent = items.reduce((sum, item) => sum + item.price, 0);
      total.dataset.ready = 'true';
    });
    document.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      document.querySelector('#result').textContent = event.currentTarget.elements.name.value;
    });
  `],
  '/items.json': ['application/json', JSON.stringify(items)],
  '/extract': ['text/html', html('Plants', `
    <h1>Plants</h1>
    <div id="products"></div>
    <script defer src="/extract.js"></script>
  `)],
  '/extract.js': ['application/javascript', `
    fetch('/extract.json').then(response => response.json()).then(items => {
      const products = document.querySelector('#products');
      for (const [name, href, code] of items) {
        const link = document.createElement('a');
        link.className = 'product';
        link.setAttribute('href', href);
        if (code !== null) link.setAttribute('data-code', code);
        link.textContent = name;
        products.append(link);
      }
      products.dataset.ready = 'true';
    });
  `],
  '/extract.json': ['application/json', JSON.stringify([
    ['Fern', '/plants/fern', 'fern'],
    ['Bamboo', '/plants/bamboo', null],
  ])],
};

createServer((request, response) => {
  if (request.url === '/extract-redirect') {
    response.writeHead(302, { location: '/extract', 'cache-control': 'no-store' }).end();
    return;
  }
  const page = pages[request.url];
  if (!page) return response.writeHead(404).end();
  const [type, body] = page;
  const send = () => response.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(body);
  if (request.url === '/extract.json') {
    const timer = setTimeout(send, 150);
    response.once('close', () => clearTimeout(timer));
  } else {
    send();
  }
}).listen(8081, '0.0.0.0');
