# woo-price-index

<p>
  <a href="https://github.com/intisor/woo-price-index/actions/workflows/test.yml"><img alt="tests" src="https://github.com/intisor/woo-price-index/actions/workflows/test.yml/badge.svg"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%E2%89%A518-339933?style=flat-square&labelColor=111">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-2ea44f?style=flat-square">
  <img alt="tests" src="https://img.shields.io/badge/tests-33_passing-2ea44f?style=flat-square">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

**Benchmark what a product actually costs across public WooCommerce storefronts.** Zero
dependencies, integer money, per-store pacing, exchange-rate fallback.

> Agents and editors: [`llms.txt`](llms.txt) is the machine-readable spec — the Store API
> response shape, status codes, and the minor-unit maths that is wrong by 100× if skipped.

```bash
npx woo-price-index --targets targets.json --currency NGN --out benchmarks.json
```

```
ok              CBL-CU-2.5           NGN 385 / coil
ok              BRK-63A-3P           NGN 12450 / unit
HTTP_404        HVAC-BRAZE-1KG

FX USD/NGN = 1357.59 (fawazahmed0/currency-api)
2/3 priced -> benchmarks.json
```

## Why the Store API

`/wp-json/wc/store/v1/products` is the endpoint WooCommerce's own block cart calls, so on
any modern store it is public and unauthenticated. It returns structured JSON with prices as
**integers plus a currency exponent**:

```json
{ "prices": { "price": "38500", "regular_price": "42000",
              "currency_code": "NGN", "currency_minor_unit": 2 } }
```

That means no HTML parsing, no price-string rounding bugs, and no scraping library. If a
store has disabled the Store API you get `HTTP_404` and no guessing.

## Targets file

```json
[
  { "sku": "CBL-CU-2.5", "store": "https://shop.example", "query": "2.5mm cable", "unit": "coil" },
  { "sku": "BRK-63A-3P", "store": "https://shop.example", "query": "63A 3 pole MCB", "delayMs": 5000 }
]
```

`sku`, `store` and `query` are required. `unit` is carried through to the report; `delayMs`
overrides the per-store gap for slow hosts.

## Report

```json
{
  "generatedAtUtc": "2026-12-01T14:30:22.000Z",
  "currency": "NGN",
  "fx": { "base": "USD", "quote": "NGN", "rate": 1357.5945, "source": "fawazahmed0/currency-api" },
  "okCount": 2,
  "totalTargets": 3,
  "benchmarks": [
    { "sku": "CBL-CU-2.5", "status": "OK", "title": "Coleman 2.5mm Cable",
      "price": 385, "regularPrice": 420, "onSale": true,
      "productUrl": "https://shop.example/p/1", "productId": 1,
      "store": "https://shop.example", "unit": "coil", "sourceUrl": "…" }
  ]
}
```

Every target produces exactly one entry. A failure keeps its status and error, so a partial
run is still a useful report — `okCount` tells you how much to trust it.

Statuses: `OK`, `NO_VALID_OFFER`, `INVALID_PAYLOAD`, `HTTP_<code>`, `ERROR`.

## Options

| Flag | Default | |
| :--- | :--- | :--- |
| `--targets <file>` | — | required |
| `--out <file>` | `benchmarks.json` | |
| `--currency <code>` | `NGN` | only offers in this currency are accepted |
| `--per-page <n>` | `5` | products requested per search |
| `--delay <ms>` | `500` | minimum gap between requests to one host |
| `--no-fx` | off | skip the rate lookup |
| `--dry-run` | off | validate and print the plan, fetch nothing |
| `--json` | off | also print the report to stdout |

## Behaviour

- **Money never touches a float until display.** `price / 10 ** minor_unit`, rounded once.
- **Sale price wins.** `regularPrice` is kept so you can report a discount honestly.
- **Requests to one host are paced**, and the clock resets per host, so five SKUs at one
  store do not arrive as a burst while a second store is queried immediately.
- **Failures are values, not exceptions.** A dead store cannot abort the run.
- **Exit code** is `1` when nothing priced, so a scheduled job can tell "no data" from "all
  fine".
- **The user agent identifies the tool**, because a benchmark scraper that impersonates a
  browser is a scraper that deserves to be blocked.

## Politeness

This is a read-only benchmark of publicly listed prices — the same data a shopper sees. It
does not log in, add to cart, or place orders. Still: keep the delay, keep the UA honest, and
if you are hitting one store heavily, ask them. Prices move; a daily run is enough.

## Test

```bash
npm test    # node --test, 33 assertions
```

Includes an integration test that spins up a local HTTP server returning a real Store API
payload, so the fetch path, entity decoding, currency filtering and minor-unit maths are
covered without depending on a third party staying online.

## License

MIT © 2026 Abdulawwal Intisor

---

<sub>Built by **[INTItech.dev](https://intitech.dev)** — Intisor Abdulawwal</sub>
