#!/usr/bin/env node
/**
 * Safe One-Way Asset Pusher (`collectors/push-assets.mjs`).
 *
 * STRICT ALLOWLIST (single-writer ownership):
 *   - data/catalog/angle-bank.json  (validated Schema v1.0 before push)
 *   - data/signals/<date>/
 *   - data/signals/latest/
 *   - data/reference/inci-index.json
 *
 * HARD FORBIDDEN (never synced from Mac to volc-server):
 *   - data/catalog/sku-master.json
 *   - data/catalog/action-master.json
 *   - .env / .secrets / cookies.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readJsonSafe, validateBank } from './lib/angle-schema.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) out[k] = true;
      else { out[k] = next; i++; }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const date = String(args.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
const remoteHost = String(args.host || process.env.FUXI_REMOTE_HOST || 'volc-server');
const remoteBase = String(args['remote-base'] || '/root/apps/fuxi').replace(/\/+$/, '');
const dryRun = Boolean(args['dry-run']);

const ALLOWLIST = [
  { rel: 'data/catalog/angle-bank.json', type: 'file', validate: 'angle_bank' },
  { rel: `data/signals/${date}`, type: 'dir' },
  { rel: 'data/signals/latest', type: 'dir' },
  { rel: 'data/reference/inci-index.json', type: 'file', validate: 'inci_index' },
];

const results = [];

for (const item of ALLOWLIST) {
  // Hard invariant guard against forbidden paths
  if (/sku-master|action-master|\.env|\.secrets|cookies\.json/i.test(item.rel)) {
    throw new Error(`SECURITY VIOLATION: Forbidden asset path in allowlist: ${item.rel}`);
  }
  const localPath = path.join(FUXI_ROOT, item.rel);
  if (!fs.existsSync(localPath)) {
    results.push({ rel: item.rel, status: 'skipped_missing' });
    continue;
  }

  if (item.validate === 'angle_bank') {
    const doc = readJsonSafe(localPath, null);
    const check = validateBank(doc);
    if (!check.valid) {
      throw new Error(`angle-bank validation failed before push: ${check.errors.join(' | ')}`);
    }
  } else if (item.validate === 'inci_index') {
    const doc = readJsonSafe(localPath, null);
    if (!doc || !Array.isArray(doc.items) || doc.items.length === 0) {
      throw new Error('inci-index.json validation failed before push');
    }
  }

  if (dryRun) {
    results.push({ rel: item.rel, status: 'would_push', dest: `${remoteHost}:${remoteBase}/${item.rel}` });
    continue;
  }

  const remoteDir = item.type === 'dir' ? `${remoteBase}/${item.rel}` : path.posix.dirname(`${remoteBase}/${item.rel}`);
  execFileSync('ssh', ['-o', 'ConnectTimeout=10', remoteHost, `mkdir -p '${remoteDir}'`], { stdio: 'pipe' });
  const srcArg = item.type === 'dir' ? `${localPath}/` : localPath;
  const dstArg = item.type === 'dir' ? `${remoteHost}:${remoteBase}/${item.rel}/` : `${remoteHost}:${remoteBase}/${item.rel}`;
  execFileSync('rsync', ['-az', '--exclude=.DS_Store', srcArg, dstArg], { stdio: 'pipe' });
  results.push({ rel: item.rel, status: 'pushed', dest: dstArg });
}

console.log(JSON.stringify({ ok: true, date, dryRun, remoteHost, results }, null, 2));
