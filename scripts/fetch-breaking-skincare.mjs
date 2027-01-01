#!/usr/bin/env node
/**
 * Login-free cloud breaking regulatory/safety/myth-bust radar (`scripts/fetch-breaking-skincare.mjs`).
 *
 * Strictly requires BOTH a skincare entity AND a regulatory/safety/myth-bust cue
 * so general entertainment hot-list items never pollute `trendradar-events.json`.
 * Zero fabrication: writes file ONLY when genuine matching hits exist.
 */

import fs from 'node:fs';
import path from 'node:path';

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

export const RE_SKINCARE_CORE = /护肤|面膜|防晒|美妆|化妆品|面霜|精华|洗面奶|洁面|卸妆|挤痘|面瘫|医美|皮肤科|皮肤|烂脸|激素|铅汞|酱油.*黑|化妆品监管|美容|水杨酸|a醇|视黄醇/i;
export const RE_BREAKING_CUE = /央视|曝光|违禁|召回|致癌|假货|药监|通报|不合格|抽检|误区|真的吗|警示|塌房|翻车|禁用|停产|处罚|查处/;

export function matchesBreakingSkincareEvent(title = '') {
  const s = String(title || '').trim();
  if (!s) return false;
  return RE_SKINCARE_CORE.test(s) && (RE_BREAKING_CUE.test(s) || /挤痘|面瘫|违禁|召回|药监通报|化妆品不合格/.test(s));
}

async function fetchJsonSafe(url, headers = {}) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', ...headers }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const date = String(args.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  const dryRun = Boolean(args['dry-run']);
  const candidates = [];

  // 1) Weibo ajax hot search (public, login-free)
  const wb = await fetchJsonSafe('https://weibo.com/ajax/side/hotSearch');
  for (const r of wb?.data?.realtime || []) {
    const word = String(r?.word || r?.note || '').trim();
    if (word) candidates.push({ platform: 'weibo', title: word, url: `https://s.weibo.com/weibo?q=${encodeURIComponent(word)}`, rank: r?.realpos ?? null });
  }

  // 2) Baidu hot board (public, login-free)
  const bd = await fetchJsonSafe('https://top.baidu.com/api/board?platform=wise&tab=realtime');
  for (const card of bd?.data?.cards || []) {
    for (const c of card?.content || []) {
      const word = String(c?.word || c?.query || '').trim();
      if (word) candidates.push({ platform: 'baidu', title: word, url: String(c?.url || ''), rank: c?.index ?? null });
    }
  }

  // 3) Optional custom feed JSON URL / file for testing
  if (args['input-json'] && fs.existsSync(String(args['input-json']))) {
    const raw = JSON.parse(fs.readFileSync(String(args['input-json']), 'utf8'));
    for (const it of Array.isArray(raw) ? raw : (raw?.items || [])) {
      candidates.push({ platform: String(it.platform || 'custom'), title: String(it.title || ''), url: String(it.url || ''), rank: it.rank ?? null });
    }
  }

  const seen = new Set();
  const matched = [];
  for (const c of candidates) {
    if (!matchesBreakingSkincareEvent(c.title)) continue;
    const key = c.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push({
      signal_id: `EXT-BRK-${date.replace(/-/g, '')}-${String(matched.length + 1).padStart(3, '0')}`,
      title: c.title,
      summary: `突发监管/辟谣雷达 平台=${c.platform} 排名=#${c.rank ?? '—'}`,
      url: c.url,
      published_at: date,
      signal_type: 'breaking_event',
      verified_status: 'cloud_breaking_radar',
    });
  }

  const outPath = path.join(FUXI_ROOT, 'data/signals', date, 'trendradar-events.json');
  if (!dryRun && matched.length > 0) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(matched, null, 2) + '\n', 'utf8');
  }

  console.log(JSON.stringify({ ok: true, date, dryRun, candidatesScanned: candidates.length, matchedCount: matched.length, matched, writtenTo: !dryRun && matched.length > 0 ? outPath : null }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
