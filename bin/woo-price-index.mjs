#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DELAY_MS, buildReport, fetchFx, runTargets, validateTarget } from '../src/index.mjs';

const HELP = `
woo-price-index — benchmark prices from public WooCommerce stores.

Usage
  woo-price-index --targets targets.json [options]
  woo-price-index --targets targets.json --dry-run

Options
  --targets <file>    JSON array of { sku, store, query, unit?, delayMs? }   (required)
  --out <file>        where to write the report   (default: benchmarks.json)
  --currency <code>   ISO currency to accept      (default: NGN)
  --per-page <n>      products to request         (default: 5)
  --delay <ms>        minimum gap per store        (default: ${DEFAULT_DELAY_MS})
  --no-fx             skip the exchange-rate lookup
  --dry-run           validate targets and print the plan, fetch nothing
  --json              print the report to stdout as well
  --help

A target file looks like:
  [
    { "sku": "CBL-2.5", "store": "https://shop.example", "query": "2.5mm cable", "unit": "coil" }
  ]

Notes
  The store must expose the public WooCommerce Store API at
  /wp-json/wc/store/v1/products. That is the endpoint the block cart itself uses,
  so it is public; if a store has disabled it you get HTTP_404 and no data.
`;

export function parseArgs(argv) {
  const opts = {
    targets: null,
    out: 'benchmarks.json',
    currency: 'NGN',
    perPage: 5,
    delay: DEFAULT_DELAY_MS,
    fx: true,
    dryRun: false,
    json: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      return next;
    };

    switch (arg) {
      case '--helpers':
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--targets':
        opts.targets = value();
        break;
      case '--out':
        opts.out = value();
        break;
      case '--currency':
        opts.currency = value().toUpperCase();
        break;
      case '--per-page': {
        const parsed = Number(value());
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new Error('--per-page must be 1..100');
        opts.perPage = parsed;
        break;
      }
      case '--delay': {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error('--delay must be >= 0');
        opts.delay = parsed;
        break;
      }
      case '--no-fx':
        opts.fx = false;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--json':
        opts.json = true;
        break;
      default:
        throw new Error(`unknown option ${arg}`);
    }
  }

  return opts;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(`error: ${error.message}\n`);
    console.error(HELP.trim());
    return 2;
  }

  if (opts.help) {
    console.log(HELP.trim());
    return 0;
  }
  if (!opts.targets) {
    console.error('error: --targets <file> is required. See --help.');
    return 2;
  }

  const path = resolve(opts.targets);
  let targets;
  try {
    targets = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    console.error(`error: cannot read ${path}: ${error.message}`);
    return 2;
  }
  if (!Array.isArray(targets) || targets.length === 0) {
    console.error('error: the target file must be a non-empty JSON array');
    return 2;
  }

  const problems = targets.flatMap((target, index) => validateTarget(target, index));
  if (problems.length > 0) {
    for (const problem of problems) console.error(`error: ${problem}`);
    return 2;
  }

  if (opts.dryRun) {
    console.log(`${targets.length} targets, currency ${opts.currency}, per-store delay ${opts.delay} ms`);
    for (const target of targets) {
      console.log(`  ${String(target.sku).padEnd(20)} ${target.store}  "${target.query}"`);
    }
    return 0;
  }

  const startedAtUtc = new Date().toISOString();
  const fx = opts.fx ? await fetchFx() : null;

  const results = await runTargets(targets, {
    currency: opts.currency,
    perPage: opts.perPage,
    defaultDelayMs: opts.delay,
    onResult: undefined,
  });

  for (const result of results) {
    const detail =
      result.status === 'OK'
        ? `${result.currency ?? opts.currency} ${result.price}${result.unit ? ` / ${result.unit}` : ''}`
        : result.error ?? '';
    console.log(`${result.status.padEnd(16)} ${String(result.sku).padEnd(20)} ${detail}`);
  }

  const report = buildReport(results, { fx, startedAtUtc, currency: opts.currency });
  await mkdir(dirname(resolve(opts.out)), { recursive: true });
  await writeFile(resolve(opts.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (fx?.rate) console.log(`\nFX ${fx.base}/${fx.quote} = ${fx.rate} (${fx.source})`);
  console.log(`${report.okCount}/${report.totalTargets} priced -> ${opts.out}`);

  if (opts.json) console.log(JSON.stringify(report, null, 2));

  return report.okCount === 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`error: ${error?.message ?? error}`);
      process.exit(1);
    },
  );
}

export { main };
