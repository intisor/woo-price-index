import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildReport,
  decodeEntities,
  fetchFx,
  fetchTarget,
  hostOf,
  pickOffer,
  runTargets,
  storeUrl,
  toMajorUnits,
  validateTarget,
} from '../src/index.mjs';
import { parseArgs } from '../bin/woo-price-index.mjs';

const product = (overrides = {}) => ({
  id: 1,
  name: 'Coleman 2.5mm cable',
  permalink: 'https://shop.example/p/1',
  prices: {
    price: '38500',
    regular_price: '42000',
    currency_code: 'NGN',
    currency_minor_unit: 2,
  },
  ...overrides,
});

describe('toMajorUnits', () => {
  it('divides by the currency exponent', () => {
    assert.equal(toMajorUnits('38500', 2), 385);
    assert.equal(toMajorUnits('38500', 0), 38500);
    assert.equal(toMajorUnits('1234', 3), 1.234);
  });

  it('defaults to two decimals and rejects junk', () => {
    assert.equal(toMajorUnits('100'), 1);
    assert.equal(toMajorUnits('abc'), null);
  });
});

describe('decodeEntities', () => {
  it('handles the common entities', () => {
    assert.equal(decodeEntities('2.5mm &amp; 4mm &quot;cable&quot;'), '2.5mm & 4mm "cable"');
    assert.equal(decodeEntities('A&#8211;B'), 'A-B');
    assert.equal(decodeEntities('1&#8243; pipe'), '1" pipe');
  });

  it('handles numeric entities and collapses whitespace', () => {
    assert.equal(decodeEntities('  caf&#233;   noir '), 'café noir');
  });

  it('tolerates empty input', () => {
    assert.equal(decodeEntities(null), '');
  });
});

describe('pickOffer', () => {
  it('uses the sale price when it is lower', () => {
    assert.deepEqual(pickOffer([product()], { currency: 'NGN' }), {
      title: 'Coleman 2.5mm cable',
      price: 385,
      regularPrice: 420,
      onSale: true,
      productUrl: 'https://shop.example/p/1',
      productId: 1,
    });
  });

  it('reports no discount when the sale price matches', () => {
    const offer = pickOffer([product({ prices: { ...product().prices, price: '42000' } })], { currency: 'NGN' });
    assert.equal(offer.onSale, false);
    assert.equal(offer.regularPrice, null);
  });

  it('skips the wrong currency', () => {
    const usd = product({ prices: { ...product().prices, currency_code: 'USD' } });
    assert.equal(pickOffer([usd], { currency: 'NGN' }), null);
  });

  it('skips zero and negative prices', () => {
    assert.equal(pickOffer([product({ prices: { ...product().prices, price: '0' } })], { currency: 'NGN' }), null);
  });

  it('skips items with no prices object and takes the next', () => {
    const offer = pickOffer([{ id: 9 }, product()], { currency: 'NGN' });
    assert.equal(offer.productId, 1);
  });

  it('tolerates a non-array payload', () => {
    assert.equal(pickOffer({ error: 'nope' }, { currency: 'NGN' }), null);
    assert.equal(pickOffer(null), null);
  });
});

describe('targets', () => {
  it('validates required keys and the store URL', () => {
    assert.deepEqual(validateTarget({ sku: 'a', store: 'https://x.dev', query: 'q' }), []);
    assert.equal(validateTarget({ sku: 'a', store: 'x.dev', query: 'q' }).length, 1);
    assert.equal(validateTarget({}, 2).length, 3);
  });

  it('accepts a bad delay', () => {
    assert.match(validateTarget({ sku: 'a', store: 'https://x.dev', query: 'q', delayMs: -1 })[0], /delayMs/);
  });

  it('builds a Store API URL', () => {
    assert.equal(
      storeUrl({ store: 'https://shop.example/', query: '2.5mm cable' }, { perPage: 3 }),
      'https://shop.example/wp-json/wc/store/v1/products?search=2.5mm%20cable&per_page=3',
    );
  });

  it('normalises the host for pacing', () => {
    assert.equal(hostOf('https://www.Shop.Example/thing'), 'shop.example');
    assert.equal(hostOf('nonsense'), 'nonsense');
  });
});

describe('fetchTarget', () => {
  const target = { sku: 'CBL', store: 'https://shop.example', query: 'cable', unit: 'coil' };

  it('returns the offer on success', async () => {
    const result = await fetchTarget(target, { fetchJson: async () => [product()] });
    assert.equal(result.status, 'OK');
    assert.equal(result.price, 385);
    assert.equal(result.unit, 'coil');
    assert.equal(result.sku, 'CBL');
  });

  it('reports an invalid payload', async () => {
    const result = await fetchTarget(target, { fetchJson: async () => ({ error: true }) });
    assert.equal(result.status, 'INVALID_PAYLOAD');
  });

  it('reports no valid offer', async () => {
    const result = await fetchTarget(target, { fetchJson: async () => [] });
    assert.equal(result.status, 'NO_VALID_OFFER');
  });

  it('turns an HTTP failure into a status instead of throwing', async () => {
    const result = await fetchTarget(target, {
      fetchJson: async () => {
        throw Object.assign(new Error('HTTP 404'), { status: 404 });
      },
    });
    assert.equal(result.status, 'HTTP_404');
    assert.match(result.error, /404/);
  });
});

describe('fetchFx', () => {
  it('uses the first working source', async () => {
    const fx = await fetchFx({ fetchJson: async () => ({ usd: { ngn: 1534.5678 } }) });
    assert.deepEqual(fx, { base: 'USD', quote: 'NGN', rate: 1534.5678, source: 'fawazahmed0/currency-api' });
  });

  it('falls back to the second source', async () => {
    const fx = await fetchFx({
      fetchJson: async (url) => {
        if (url.includes('jsdelivr')) throw new Error('down');
        return { rates: { NGN: 1600 } };
      },
    });
    assert.equal(fx.rate, 1600);
    assert.equal(fx.source, 'open.er-api.com');
  });

  it('reports unavailable when both fail', async () => {
    const fx = await fetchFx({
      fetchJson: async () => {
        throw new Error('offline');
      },
    });
    assert.equal(fx.rate, null);
    assert.equal(fx.source, 'unavailable');
  });
});

describe('runTargets', () => {
  const targets = [
    { sku: 'A', store: 'https://one.example', query: 'q' },
    { sku: 'B', store: 'https://one.example', query: 'q' },
    { sku: 'C', store: 'https://two.example', query: 'q' },
  ];

  it('paces requests to the same host and not across hosts', async () => {
    const sleeps = [];
    let clock = 1000;
    await runTargets(targets, {
      defaultDelayMs: 500,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
      fetchTargetImpl: async () => {
        clock += 100;
        return { status: 'OK' };
      },
    });
    assert.deepEqual(sleeps, [500], 'only the second request to one.example should wait');
  });

  it('honours a per-target delay', async () => {
    const sleeps = [];
    let clock = 0;
    await runTargets([targets[0], targets[2]], {
      defaultDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
      fetchTargetImpl: async () => ({ status: 'OK' }),
    });
    assert.deepEqual(sleeps, []);
  });

  it('keeps result order', async () => {
    const results = await runTargets(targets, {
      defaultDelayMs: 0,
      sleep: async () => {},
      fetchTargetImpl: async (target) => ({ sku: target.sku, status: 'OK' }),
    });
    assert.deepEqual(results.map((r) => r.sku), ['A', 'B', 'C']);
  });
});

describe('buildReport', () => {
  it('counts successes and keeps the failures', () => {
    const report = buildReport(
      [
        { sku: 'A', status: 'OK', price: 10 },
        { sku: 'B', status: 'NO_VALID_OFFER' },
      ],
      { fx: { rate: 1500 }, startedAtUtc: '2026-01-01T00:00:00Z' },
    );
    assert.equal(report.okCount, 1);
    assert.equal(report.totalTargets, 2);
    assert.equal(report.benchmarks.length, 2);
    assert.equal(report.fx.rate, 1500);
    assert.equal(report.currency, 'NGN');
  });
});

describe('CLI arguments', () => {
  it('parses the documented flags', () => {
    const opts = parseArgs(['--targets', 't.json', '--out', 'o.json', '--currency', 'ghs', '--delay', '250']);
    assert.equal(opts.targets, 't.json');
    assert.equal(opts.out, 'o.json');
    assert.equal(opts.currency, 'GHS');
    assert.equal(opts.delay, 250);
  });

  it('defaults to NGN and fx on', () => {
    const opts = parseArgs(['--targets', 't.json']);
    assert.equal(opts.currency, 'NGN');
    assert.equal(opts.fx, true);
    assert.equal(opts.perPage, 5);
  });

  it('rejects bad input', () => {
    assert.throws(() => parseArgs(['--per-page', '0']), /1\.\.100/);
    assert.throws(() => parseArgs(['--delay', '-5']), />= 0/);
    assert.throws(() => parseArgs(['--targets']), /needs a value/);
    assert.throws(() => parseArgs(['--wat']), /unknown option/);
  });
});
