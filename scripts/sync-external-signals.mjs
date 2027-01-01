#!/usr/bin/env node
/**
 * Optional read-only bridge ingesting real open-source discovery outputs into
 * `<fuxiRoot>/data/signals/<date>/*.json` for `topic-signal-hub.mjs`.
 *
 * Strictly zero fabrication:
 *   - Skips missing or empty DBs cleanly.
 *   - Never treats bundled historical TrendRadar DBs as "live today" (only reads matching `<date>.db`).
 *   - Accepts optional `--last30days-json <file>` from a real `last30days-skill --search=youtube` run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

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

const RE_SKINCARE_CORE = /护肤|面膜|防晒|美妆|化妆品|面霜|精华|洗面奶|洁面|卸妆|挤痘|面瘫|医美|皮肤科|皮肤|烂脸|激素|铅汞|酱油.*黑|化妆品监管|美容/;
const RE_BREAKING_EVENT = /央视|曝光|违禁|召回|致癌|假货|药监|剧本杀|误区|真的吗|警示|塌房|翻车/;
const matchesBreakingSkincare = (title = '') => {
  const s = String(title || '');
  return RE_SKINCARE_CORE.test(s) && (RE_BREAKING_EVENT.test(s) || /挤痘|面瘫|皮肤科|违禁|召回|酱油.*黑/.test(s));
};

function readSqliteJson(dbPath, sql) {
  if (!fs.existsSync(dbPath)) return [];
  try {
    const raw = execFileSync('sqlite3', ['-json', dbPath, sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeIfNonEmpty(filePath, items) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(items, null, 2) + '\n', 'utf8');
}

const args = parseArgs(process.argv.slice(2));
const date = String(args.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
const outDir = path.join(FUXI_ROOT, 'data/signals', date);
const summary = { date, outDir, written: {}, skipped: [] };

// 1. TrendRadar (strictly matching `<date>.db` so historical samples never masquerade as today)
const trDb = path.join(String(args['trendradar-dir'] || '/Users/kun/antigravity/opensource/TrendRadar'), 'output/news', `${date}.db`);
if (fs.existsSync(trDb)) {
  const tables = readSqliteJson(trDb, "SELECT name FROM sqlite_master WHERE type='table'");
  const hasNews = tables.some((t) => t.name === 'news_items');
  if (hasNews) {
    const rows = readSqliteJson(trDb, "SELECT title, platform_id, rank, url FROM news_items ORDER BY rank ASC LIMIT 500");
    const matched = rows
      .filter((r) => matchesBreakingSkincare(String(r.title || '')))
      .map((r, i) => ({
        signal_id: `EXT-TR-${date.replace(/-/g, '')}-${String(i + 1).padStart(3, '0')}`,
        title: String(r.title || '').trim(),
        summary: `TrendRadar 平台=${r.platform_id || '—'} 排名=#${r.rank ?? '—'}`,
        url: String(r.url || ''),
        published_at: date,
        signal_type: 'breaking_event',
        verified_status: 'trendradar_live_db',
      }));
    if (matched.length) {
      writeIfNonEmpty(path.join(outDir, 'trendradar-events.json'), matched);
      summary.written.trendradar = matched.length;
    } else {
      summary.skipped.push(`trendradar:${date}.db(0_skincare_breaking_hits)`);
    }
  } else {
    summary.skipped.push(`trendradar:${date}.db(no_news_items_table)`);
  }
} else {
  summary.skipped.push(`trendradar:${trDb}(not_found)`);
}

// 2. we-mp-rss (SQLite — value-gated: skip empty/diary/low-signal posts without proven metrics or structured skincare value)
const RE_VALUE_ARTICLE = /对比|横评|盘点|怎么选|区别|误区|辟谣|成分|配方|浓度|避雷|避坑|测评|实测|指南|清单|教程|步骤|逻辑|真相|值不值|新版|旧版|改版|假货|违禁|召回|防晒|美白|抗老|修护|屏障|刷酸|a醇|视黄醇|壬二酸|烟酰胺|玻色因|神经酰胺|洁面|卸妆|面霜|精华/i;
const rssDb = String(args['wemprss-db'] || '/Users/kun/antigravity/opensource/we-mp-rss/data/db.db');
if (fs.existsSync(rssDb)) {
  const tables = readSqliteJson(rssDb, "SELECT name FROM sqlite_master WHERE type='table'");
  if (tables.some((t) => t.name === 'articles')) {
    const rows = readSqliteJson(rssDb, "SELECT title, description, content, url, publish_time FROM articles ORDER BY publish_time DESC LIMIT 120");
    let skippedLowValue = 0;
    const items = [];
    for (const r of rows) {
      const title = String(r.title || '').trim();
      const desc = String(r.description || '').trim();
      const bodyLen = String(r.content || '').trim().length;
      if (!title) continue;
      // Without read/like counts from WeRead cover API, reject short diary-like posts lacking skincare value cues & body text
      if (!RE_VALUE_ARTICLE.test(`${title} ${desc}`) && bodyLen < 200) {
        skippedLowValue++;
        continue;
      }
      items.push({
        signal_id: `EXT-RSS-${date.replace(/-/g, '')}-${String(items.length + 1).padStart(3, '0')}`,
        title,
        summary: desc.slice(0, 220),
        url: String(r.url || ''),
        published_at: String(r.publish_time || date),
        signal_type: 'specialist_article',
      });
    }
    if (items.length) {
      writeIfNonEmpty(path.join(outDir, 'we-mp-rss.json'), items);
      summary.written.we_mp_rss = items.length;
    } else {
      if (fs.existsSync(path.join(outDir, 'we-mp-rss.json'))) fs.unlinkSync(path.join(outDir, 'we-mp-rss.json'));
      summary.skipped.push(skippedLowValue ? `we_mp_rss:filtered_low_value(${skippedLowValue})` : 'we_mp_rss:0_articles_subscribed');
    }
    if (skippedLowValue && items.length) summary.skipped.push(`we_mp_rss:filtered_low_value(${skippedLowValue})`);
  } else {
    summary.skipped.push('we_mp_rss:no_articles_table');
  }
} else {
  summary.skipped.push(`we_mp_rss:${rssDb}(not_found)`);
}

// 3. Optional last30days YouTube JSON
if (args['last30days-json'] && fs.existsSync(String(args['last30days-json']))) {
  const raw = JSON.parse(fs.readFileSync(String(args['last30days-json']), 'utf8'));
  const arr = Array.isArray(raw) ? raw : (raw.items || raw.videos || []);
  if (arr.length) {
    writeIfNonEmpty(path.join(outDir, 'last30days-youtube.json'), arr);
    summary.written.last30days_youtube = arr.length;
  }
}

console.log(JSON.stringify(summary, null, 2));
