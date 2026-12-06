/**
 * woo-price-index — benchmark prices from public WooCommerce storefronts.
 *
 * The Store API (`/wp-json/wc/store/v1/products`) is what the block-based cart itself
 * calls, so it is public, stable and returns money as an integer plus a currency
 * exponent. That is a far better source than scraping HTML, and it needs no key.
 *
 * All arithmetic happens in integer minor units. A price is only converted to a float
 * at the last possible moment, for display.
 */

export const DEFAULT_DELAY_MS = 500;
export const DEFAULT_PER_PAGE = 5;

/* ------------------------------------------------------------------ money */

/** WooCommerce returns `"price": "12450"` + `"currency_minor_unit": 2` for 124.50. */
export function toMajorUnits(minor, exponent = 2) {
  const value = Number(minor);
  if (!Number.isFinite(value)) return null;
  const scale = 10 ** (Number.isInteger(exponent) ? exponent : 2);
  return Number((value / scale).toFixed(4));
}

/* ------------------------------------------------------------------ text */

const ENTITIES = {
  '&amp;': '&',
  '&#038;': '&',
  '&#8211;': '-',
  '&#8212;': '-',
  '&#8216;': "'",
  '&#8217;': "'",
  '&#8220;': '"',
  '&#8221;': '"',
  '&#8243;': '"',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
  '&lt;': '<',
  '&gt;': '>',
};

/** Decode the small entity set WooCommerce actually emits. */
export function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (match, code) => {
      const mapped = ENTITIES[match];
      if (mapped !== undefined) return mapped;
      const point = Number(code);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    })
    .replace(/&[a-zA-Z]+;/g, (match) => ENTITIES[match] ?? match)
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ offers */

/**
 * Choose the first sellable offer in a Store API product list.
 *
 * Rejects: wrong currency, no prices object, non-positive price, missing minor unit.
 * Sale prices are used when present, because that is what a buyer pays.
 *
 * @param {any[]} items
 * @param {{ currency: string }} options
 * @returns {{ title: string, price: number, regularPrice: number|null, onSale: boolean,
 *             productUrl: string|null, productId: number|null } | null}
 */
export function pickOffer(items, { currency = 'NGN' } = {}) {
  if (!Array.isArray(items)) return null;
  const wanted = currency.toUpperCase();

  for (const item of items) {
    const prices = item?.prices;
    if (!prices) continue;
    if (String(prices.currency_code ?? '').toUpperCase() !== wanted) continue;

    const exponent = Number.isInteger(prices.currency_minor_unit) ? prices.currency_minor_unit : 2;
    const price = toMajorUnits(prices.price, exponent);
    if (price === null || price <= 0) continue;

    const regular = toMajorUnits(prices.regular_price, exponent);
    return {
      title: decodeEntities(item.name),
      price,
      regularPrice: regular !== null && regular > price ? regular : null,
      onSale: regular !== null && regular > price,
      productUrl: item.permalink ?? null,
      productId: Number.isInteger(item.id) ? item.id : null,
    };
  }

  return null;
}

/* ------------------------------------------------------------------ targets */

const REQUIRED = ['sku', 'store', 'query'];

/** Validate one target entry, returning a list of problems (empty when fine). */
export function validateTarget(target, index = 0) {
  const problems = [];
  for (const key of REQUIRED) {
    if (!target?.[key]) problems.push(`targets[${index}].${key} is required`);
  }
  if (target?.store && !/^https?:\/\//.test(target.store)) {
    problems.push(`targets[${index}].store must be an http(s) URL`);
  }
  if (target?.delayMs !== undefined && (!Number.isFinite(target.delayMs) || target.delayMs < 0)) {
    problems.push(`targets[${index}].delayMs must be a non-negative number`);
  }
  return problems;
}

/** `https://shop.example` -> `shop.example`, for per-store pacing. */
export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return String(url);
  }
}

export function storeUrl(target, { perPage = DEFAULT_PER_PAGE } = {}) {
  const base = target.store.replace(/\/+$/, '');
  const search = encodeURIComponent(target.query);
  return `${base}/wp-json/wc/store/v1/products?search=${search}&per_page=${perPage}`;
}

/* ------------------------------------------------------------------ network */

const USER_AGENT = 'woo-price-index/0.1 (+https://github.com/intisor/woo-price-index)';

async function getJson(url, { timeoutMs = 10000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/** Fetch one target. Never throws: failures become a `status` on the result. */
export async function fetchTarget(target, { currency = 'NGN', perPage = DEFAULT_PER_PAGE, fetchJson = getJson } = {}) {
  const url = storeUrl(target, { perPage });
  try {
    const items = await fetchJson(url);
    if (!Array.isArray(items)) {
      return { sku: target.sku, status: 'INVALID_PAYLOAD', sourceUrl: url };
    }
    const offer = pickOffer(items, { currency });
    if (!offer) {
      return { sku: target.sku, status: 'NO_VALID_OFFER', sourceUrl: url, results: items.length };
    }
    return {
      sku: target.sku,
      status: 'OK',
      unit: target.unit ?? null,
      store: target.store,
      sourceUrl: url,
      ...offer,
    };
  } catch (error) {
    return {
      sku: target.sku,
      status: error?.status ? `HTTP_${error.status}` : 'ERROR',
      error: String(error?.message ?? error),
      sourceUrl: url,
    };
  }
}

/** USD -> NGN from two keyless sources, first one that answers wins. */
export async function fetchFx({ base = 'USD', quote = 'NGN', fetchJson = getJson } = {}) {
  const b = base.toLowerCase();
  const q = quote.toLowerCase();
  const sources = [
    {
      label: 'fawazahmed0/currency-api',
      url: `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${b}.min.json`,
      pick: (data) => data?.[b]?.[q],
    },
    {
      label: 'open.er-api.com',
      url: `https://open.er-api.com/v6/latest/${base.toUpperCase()}`,
      pick: (data) => data?.rates?.[quote.toUpperCase()],
    },
  ];

  for (const source of sources) {
    try {
      const rate = Number(source.pick(await fetchJson(source.url, { timeoutMs: 8000 })));
      if (Number.isFinite(rate) && rate > 0) {
        return { base: base.toUpperCase(), quote: quote.toUpperCase(), rate: Number(rate.toFixed(4)), source: source.label };
      }
    } catch {
      // try the next source
    }
  }
  return { base: base.toUpperCase(), quote: quote.toUpperCase(), rate: null, source: 'unavailable' };
}

/* ------------------------------------------------------------------ run */

/**
 * Run every target, pacing requests per host.
 *
 * `sleep` is injectable so a test can prove the pacing without waiting.
 */
export async function runTargets(targets, options = {}) {
  const {
    currency = 'NGN',
    perPage = DEFAULT_PER_PAGE,
    defaultDelayMs = DEFAULT_DELAY_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetchTargetImpl = fetchTarget,
    now = () => Date.now(),
  } = options;

  const lastCallByHost = new Map();
  const results = [];

  for (const target of targets) {
    const host = hostOf(target.store);
    const delay = Number.isFinite(target.delayMs) ? target.delayMs : defaultDelayMs;
    const previous = lastCallByHost.get(host);

    if (previous !== undefined) {
      const elapsed = now() - previous;
      if (elapsed < delay) await sleep(delay - elapsed);
    }

    results.push(await fetchTargetImpl(target, { currency, perPage }));
    lastCallByHost.set(host, now());
  }

  return results;
}

/** Wrap results in the file format the CLI writes. */
export function buildReport(results, { fx = null, startedAtUtc = new Date().toISOString(), currency = 'NGN' } = {}) {
  const ok = results.filter((result) => result.status === 'OK');
  return {
    generatedAtUtc: new Date().toISOString(),
    startedAtUtc,
    currency,
    fx,
    okCount: ok.length,
    totalTargets: results.length,
    benchmarks: results,
  };
}
