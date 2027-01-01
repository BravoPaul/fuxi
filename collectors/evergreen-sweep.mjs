#!/usr/bin/env node
/**
 * Weekly Evergreen Sweep & Top-5 Spotcheck Helper (`collectors/evergreen-sweep.mjs`).
 *
 * Detects suspicious same-province comment clusters (`ipLocation` concentration)
 * and outputs sanitized `data/signals/<date>/xhs-spotcheck.json` if live MCP data
 * is collected. Zero fabrication, zero imports from `src/engine/*`.
 */

import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './lib/angle-schema.mjs';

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

/**
 * Flags suspicious brand-seed campaigns where >=60% (min 3) comments share one IP province.
 */
export function detectSameIpSeeding(comments = []) {
  const counts = {};
  let total = 0;
  for (const c of comments) {
    const loc = String(c?.ipLocation || c?.ip_location || '').trim();
    if (!loc) continue;
    counts[loc] = (counts[loc] || 0) + 1;
    total++;
  }
  if (total < 3) return { suspected: false, topProvince: null, share: 0, counts };
  const [topProvince, topCount] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const share = Math.round((topCount / total) * 1000) / 1000;
  return { suspected: topCount >= 3 && share >= 0.6, topProvince, topCount, total, share, counts };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const date = String(args.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  const dryRun = Boolean(args['dry-run']);
  const commentsInput = args['audit-comments-json'] ? path.resolve(String(args['audit-comments-json'])) : null;

  if (commentsInput) {
    const data = readJsonSafe(commentsInput, []);
    const comments = Array.isArray(data) ? data : (data?.comments || []);
    console.log(JSON.stringify({ ok: true, file: commentsInput, ipAudit: detectSameIpSeeding(comments) }, null, 2));
    process.exit(0);
  }

  const outPath = path.join(FUXI_ROOT, 'data/signals', date, 'xhs-spotcheck.json');
  const existing = readJsonSafe(outPath, []);
  console.log(JSON.stringify({
    ok: true,
    date,
    dryRun,
    outPath,
    existingSpotcheckCount: Array.isArray(existing) ? existing.length : 0,
    note: 'Use --audit-comments-json <file> for IP-seeding audit or run reverse-harvest.mjs for gap-driven MCP queries.',
  }, null, 2));
  if (!dryRun && !existing.length && args['init-empty']) {
    writeJsonAtomic(outPath, []);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
