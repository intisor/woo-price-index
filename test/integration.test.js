import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';

import { fetchTarget, runTargets } from '../src/index.mjs';

/**
 * End-to-end against a local server that speaks the Store API shape, so the real
 * fetch path is covered without depending on a third party staying up.
 */
const payload = [
  {
    id: 7,
    name: 'Coleman 1.5mm &amp; 2.5mm Cable',
    permalink: 'https://shop.test/p/7',
    prices: { price: '2400000', regular_price: '2650000', currency_code: 'NGN', currency_minor_unit: 2 },
  },
  {
    id: 8,
    name: 'Imported cable',
    permalink: 'https://shop.test/p/8',
    prices: { price: '9900', regular_price: '9900', currency_code: 'USD', currency_minor_unit: 2 },
  },
];

let server;
let base;

before(async () => {
  server = createServer((request, response) => {
    if (request.url.startsWith('/wp-json/wc/store/v1/products')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
      return;
    }
    if (request.url.startsWith('/broken')) {
      response.writeHead(500);
      response.end('boom');
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

describe('integration', () => {
  it('reads a real Store API response over HTTP', async () => {
    const result = await fetchTarget({ sku: 'CBL', store: base, query: 'cable', unit: 'coil' });
    assert.equal(result.status, 'OK');
    assert.equal(result.price, 24000, 'minor units converted with the reported exponent');
    assert.equal(result.regularPrice, 26500);
    assert.equal(result.onSale, true);
    assert.equal(result.title, 'Coleman 1.5mm & 2.5mm Cable', 'entities decoded');
    assert.equal(result.unit, 'coil');
  });

  it('skips the USD row and takes the NGN one', async () => {
    const result = await fetchTarget({ sku: 'CBL', store: base, query: 'cable' }, { currency: 'NGN' });
    assert.equal(result.productId, 7);
  });

  it('reports a non-200 without throwing', async () => {
    const result = await fetchTarget({ sku: 'X', store: `${base}/broken`, query: 'q' });
    assert.equal(result.status, 'HTTP_500');
  });

  it('prices a whole list through runTargets', async () => {
    const results = await runTargets([
      { sku: 'A', store: base, query: 'cable' },
      { sku: 'B', store: base, query: 'cable' },
    ], { defaultDelayMs: 0 });
    assert.deepEqual(results.map((r) => r.status), ['OK', 'OK']);
  });
});
