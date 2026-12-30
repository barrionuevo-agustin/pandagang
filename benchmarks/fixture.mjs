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
};

createServer((request, response) => {
  const page = pages[request.url];
  if (!page) return response.writeHead(404).end();
  const [type, body] = page;
  response.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(body);
}).listen(8081, '0.0.0.0');
