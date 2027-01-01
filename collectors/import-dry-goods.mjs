#!/usr/bin/env node
/**
 * Local Dry-Goods Importer (`collectors/import-dry-goods.mjs`).
 *
 * Scans `collectors/inbox/` (or `--input <file|dir>`) for WeChat 10w+ articles,
 * Markdown notes, TXT, or JSON files. Distills structured atomic logic skeletons
 * (NEVER stores raw article bodies), validates Schema v1.0, and appends verified
 * bricks into `data/catalog/angle-bank.json`.
 *
 * Usage:
 *   node collectors/import-dry-goods.mjs [--input path] [--source-layer wechat_10w] [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  distillDryGoodsToBrick,
  readJsonSafe,
  validateBank,
  validateBrick,
  writeJsonAtomic,
} from './lib/angle-schema.mjs';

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

function parseTextFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const meta = {};
  let bodyStart = 0;

  // Support simple KV header lines (author:, url:, proven_metric:, source_layer:, title:)
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const line = lines[i].trim();
    if (!line || line === '---') {
      if (line === '---' && i > 0) { bodyStart = i + 1; break; }
      continue;
    }
    const m = line.match(/^(title|title_origin|author|url|proven_metric|source_layer|core_thesis|status)\s*[:：]\s*(.+)$/i);
    if (m) {
      meta[m[1].toLowerCase()] = m[2].trim();
      bodyStart = i + 1;
    } else if (line.startsWith('# ')) {
      if (!meta.title) meta.title = line.slice(2).trim();
      bodyStart = i + 1;
    } else {
      break;
    }
  }

  const content = lines.slice(bodyStart).join('\n').trim();
  const baseName = path.basename(filePath, path.extname(filePath));
  return {
    title: meta.title || meta.title_origin || baseName,
    author: meta.author || '本机导入',
    url: meta.url || '',
    proven_metric: meta.proven_metric || '本机公众号/外部干货导入',
    source_layer: meta.source_layer || undefined,
    core_thesis: meta.core_thesis || '',
    status: meta.status || 'verified',
    content,
  };
}

function loadEntriesFromFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    const parsed = readJsonSafe(filePath, null);
    if (!parsed) return [];
    return Array.isArray(parsed) ? parsed : (Array.isArray(parsed.records) ? parsed.records : (Array.isArray(parsed.items) ? parsed.items : [parsed]));
  }
  if (ext === '.md' || ext === '.txt') {
    return [parseTextFile(filePath)];
  }
  return [];
}

const args = parseArgs(process.argv.slice(2));
const dryRun = Boolean(args['dry-run']);
const defaultLayer = String(args['source-layer'] || 'wechat_10w');
const bankPath = path.resolve(String(args.bank || path.join(FUXI_ROOT, 'data/catalog/angle-bank.json')));
const inputTarget = path.resolve(String(args.input || path.join(FUXI_ROOT, 'collectors/inbox')));

const files = [];
if (fs.existsSync(inputTarget)) {
  const stat = fs.statSync(inputTarget);
  if (stat.isFile()) {
    files.push(inputTarget);
  } else if (stat.isDirectory()) {
    for (const name of fs.readdirSync(inputTarget).sort()) {
      if (name === 'processed' || name.startsWith('.')) continue;
      const fp = path.join(inputTarget, name);
      if (fs.statSync(fp).isFile() && /\.(json|md|txt)$/i.test(name)) files.push(fp);
    }
  }
}

const bankDoc = readJsonSafe(bankPath, { schema_version: '1.0', updatedAt: null, records: [] });
const records = Array.isArray(bankDoc.records) ? [...bankDoc.records] : [];
const existingIds = new Set(records.map((r) => r.angle_id));
const existingTitles = new Set(records.map((r) => String(r.source_ref?.title_origin || '').trim().toLowerCase()));

const added = [];
const skipped = [];
const invalid = [];

for (const fp of files) {
  const entries = loadEntriesFromFile(fp);
  for (const e of entries) {
    const brick = distillDryGoodsToBrick(e, defaultLayer);
    if (!brick) {
      skipped.push({ file: path.basename(fp), reason: 'empty_title' });
      continue;
    }
    const titleKey = brick.source_ref.title_origin.trim().toLowerCase();
    if (existingIds.has(brick.angle_id) || existingTitles.has(titleKey)) {
      skipped.push({ file: path.basename(fp), angle_id: brick.angle_id, title: brick.source_ref.title_origin, reason: 'duplicate' });
      continue;
    }
    const check = validateBrick(brick);
    if (!check.valid) {
      invalid.push({ file: path.basename(fp), title: brick.source_ref.title_origin, errors: check.errors });
      continue;
    }
    existingIds.add(brick.angle_id);
    existingTitles.add(titleKey);
    records.push(brick);
    added.push({ angle_id: brick.angle_id, title: brick.source_ref.title_origin, source_layer: brick.source_layer, concepts: brick.concept_keys });
  }
}

if (!dryRun && added.length > 0) {
  const nextDoc = { schema_version: '1.0', updatedAt: new Date().toISOString(), records };
  const bankCheck = validateBank(nextDoc);
  if (!bankCheck.valid) {
    console.error('ERROR: Refusing to save invalid angle-bank:', bankCheck.errors.join(' | '));
    process.exit(1);
  }
  writeJsonAtomic(bankPath, nextDoc);

  // Move processed inbox files when using default inbox dir
  if (!args.input && fs.existsSync(inputTarget)) {
    const procDir = path.join(inputTarget, 'processed');
    fs.mkdirSync(procDir, { recursive: true });
    for (const fp of files) {
      fs.renameSync(fp, path.join(procDir, `${Date.now()}-${path.basename(fp)}`));
    }
  }
}

console.log(JSON.stringify({
  ok: invalid.length === 0,
  dryRun,
  inputTarget,
  filesScanned: files.length,
  addedCount: added.length,
  added,
  skippedCount: skipped.length,
  skipped,
  invalidCount: invalid.length,
  invalid,
  totalBankRecords: records.length,
}, null, 2));
