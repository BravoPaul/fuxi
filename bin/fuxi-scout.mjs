#!/usr/bin/env node
/**
 * Lightweight standalone PM2 entrypoint for `fuxi-sku-scout`.
 * Intentionally avoids importing `exceljs` / `playwright-core` to keep RSS < 90MB.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneCatalogNoise, summarizeCatalog } from '../src/catalog/catalog-store.mjs';
import { runScoutLoop } from '../src/catalog/scout-daemon.mjs';

const __filename = fileURLToPath(import.meta.url);
const FUXI_ROOT = path.resolve(path.dirname(__filename), '..');

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      flags[k] = true;
    } else {
      flags[k] = next;
      i++;
    }
  }
  return flags;
}

const flags = parseFlags(process.argv.slice(2));

async function main() {
  if (flags.status) {
    console.log(JSON.stringify(summarizeCatalog(FUXI_ROOT), null, 2));
    return;
  }
  if (flags.prune) {
    const res = pruneCatalogNoise(FUXI_ROOT);
    console.log('=== CATALOG PRUNED ===');
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const res = await runScoutLoop({
    fuxiRoot: FUXI_ROOT,
    once: Boolean(flags.once),
    phase: flags.phase ? String(flags.phase) : 'all',
    maxRequests: flags['max-requests'] ? Number(flags['max-requests']) : 40,
  });
  console.log('=== CATALOG SCOUT EXIT ===', JSON.stringify(res));
}

main().catch((err) => {
  console.error('FUXI SCOUT ERROR:', err.message);
  process.exit(1);
});
