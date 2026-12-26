import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseCSV, writeJson } from '../lib/csv.mjs';

const DEFAULT_XIUJIAN_ROOT = '/Users/kun/antigravity/xiujian';

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function copyFileReadOnly(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return {
    src,
    dest,
    bytes: fs.statSync(dest).size,
    sha256: sha256File(dest),
  };
}

export function importXiujianBaseline({
  fuxiRoot,
  xiujianRoot = DEFAULT_XIUJIAN_ROOT,
  date = '2026-12-25',
  inboxVariant = '2026-12-25-sim30-run2',
} = {}) {
  const baselineDir = path.join(fuxiRoot, 'verticals/skincare-image-text/baseline');
  const inboxDir = path.join(fuxiRoot, 'data/inbox', date);
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(inboxDir, { recursive: true });

  const baselineCopies = [
    ['data/topic-system/live-backtest-summary.json', 'live-backtest-30.json'],
    ['data/methodology/bloggers-50.json', 'bloggers-50.json'],
    ['data/skincare-100/procurement-100-skus.json', 'procurement-100-skus.json'],
  ];

  const copiedBaseline = [];
  for (const [relSrc, destName] of baselineCopies) {
    const src = path.join(xiujianRoot, relSrc);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing xiujian baseline file: ${src}`);
    }
    copiedBaseline.push(copyFileReadOnly(src, path.join(baselineDir, destName)));
  }

  const csvNames = [
    '01_hotwords_and_sweetspot.csv',
    '02_lowfan_high_slr_bench.csv',
    '03_competitor_matrix_radar.csv',
    '04_sku_heat_and_painpoints.csv',
    '05_post_publish_feedback_qa.csv',
  ];

  const srcInboxDir = path.join(xiujianRoot, 'data/ops-topic-engine/daily-inbox', inboxVariant);
  const copiedInbox = [];
  const rowCounts = {};
  for (const fn of csvNames) {
    const src = path.join(srcInboxDir, fn);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing xiujian inbox CSV: ${src}`);
    }
    const dest = path.join(inboxDir, fn);
    const info = copyFileReadOnly(src, dest);
    const parsed = parseCSV(fs.readFileSync(dest, 'utf8'));
    rowCounts[fn] = parsed.rows.length;
    copiedInbox.push({ ...info, rows: parsed.rows.length, cols: parsed.headers.length });
  }

  const manifest = {
    importedAt: new Date().toISOString(),
    date,
    sourceRoot: xiujianRoot,
    sourceInboxVariant: inboxVariant,
    readOnlySourceGuaranteed: true,
    baselineFiles: copiedBaseline,
    inboxFiles: copiedInbox,
    rowCounts,
  };
  writeJson(path.join(inboxDir, 'source-manifest.json'), manifest);
  return manifest;
}
