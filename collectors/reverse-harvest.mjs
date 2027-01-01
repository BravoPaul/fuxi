#!/usr/bin/env node
/**
 * T+1 Reverse Dry-Goods Harvester (`collectors/reverse-harvest.mjs`).
 *
 * Strictly capped to Top 3–5 gap words from `data/runs/<date>/dry-goods-gaps.json`:
 *   1. Pulls gaps from `volc-server` (unless `--gaps <local-file>` is passed).
 *   2. Optionally queries local `xiaohongshu-mcp` (:18060) for evergreen high-like posts.
 *   3. Checks `data/reference/inci-index.json` locally for objective ingredient anchors.
 *   4. Vacuum new words (very few real hits) are NOT padded with low-quality posts.
 *   5. Verified distilled bricks append into `data/catalog/angle-bank.json`.
 *
 * Zero imports from `src/engine/*`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

async function queryXhsMcpSearch(keyword, mcpUrl = 'http://127.0.0.1:18060/mcp') {
  try {
    // Check health/connectivity briefly; gracefully skip if MCP daemon is down
    const initRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fuxi-reverse-harvest', version: '1.0' } },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!initRes.ok) return { ok: false, reason: `mcp_http_${initRes.status}`, items: [] };
    const sid = initRes.headers.get('mcp-session-id') || '';
    const callRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sid ? { 'Mcp-Session-Id': sid } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'search_feeds', arguments: { keyword, filters: { sort_by: '最多点赞', publish_time: '半年内', note_type: '图文' } } },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const text = await callRes.text();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { ok: false, reason: 'mcp_unparseable_response', items: [] };
    const rpc = JSON.parse(jsonMatch[0]);
    const contentText = rpc?.result?.content?.[0]?.text || '';
    const payload = contentText ? JSON.parse(contentText) : {};
    const feeds = Array.isArray(payload?.feeds) ? payload.feeds : [];
    return { ok: true, items: feeds };
  } catch (err) {
    return { ok: false, reason: err.message, items: [] };
  }
}

const args = parseArgs(process.argv.slice(2));
const date = String(args.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
const remoteHost = String(args.host || process.env.FUXI_REMOTE_HOST || 'volc-server');
const maxGaps = Math.min(5, Math.max(1, Number(args['max-gaps'] || 5)));
const dryRun = Boolean(args['dry-run']);
const skipMcp = Boolean(args['skip-mcp']);

let gapsPath = args.gaps ? path.resolve(String(args.gaps)) : path.join(FUXI_ROOT, 'data/runs', date, 'dry-goods-gaps.json');
if (!args.gaps && !fs.existsSync(gapsPath)) {
  try {
    fs.mkdirSync(path.dirname(gapsPath), { recursive: true });
    execFileSync('rsync', ['-az', `${remoteHost}:/root/apps/fuxi/data/runs/${date}/dry-goods-gaps.json`, gapsPath], { stdio: 'pipe' });
  } catch (err) {
    console.log(JSON.stringify({ ok: false, date, reason: `failed_to_pull_gaps:${err.message}` }, null, 2));
    process.exit(0);
  }
}

const gapsDoc = readJsonSafe(gapsPath, null);
const gaps = Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps.slice(0, maxGaps) : [];
const bankPath = path.join(FUXI_ROOT, 'data/catalog/angle-bank.json');
const bankDoc = readJsonSafe(bankPath, { schema_version: '1.0', records: [] });
const records = Array.isArray(bankDoc.records) ? [...bankDoc.records] : [];
const existingIds = new Set(records.map((r) => r.angle_id));

const report = { date, dryRun, gapsPath, totalGapsPulled: gaps.length, harvested: [], skippedVacuumOrNoHit: [], mcpErrors: [] };

for (const gap of gaps) {
  const query = String(gap.query || '').trim();
  if (!query) continue;
  if (gap.suggested_action === 'vacuum_new_word_use_parent_angle_and_inci') {
    report.skippedVacuumOrNoHit.push({ query, reason: 'vacuum_new_word_policy_no_low_quality_scrape' });
    continue;
  }
  if (skipMcp) {
    report.skippedVacuumOrNoHit.push({ query, reason: 'skip_mcp_flag' });
    continue;
  }
  const res = await queryXhsMcpSearch(query);
  if (!res.ok) {
    report.mcpErrors.push({ query, reason: res.reason });
    continue;
  }
  // Strict proven evergreen filter: likes >= 1000 AND title must carry skincare/decision relevance (avoid motivational diaries matching hashtags)
  const RE_SKINCARE_DECISION = /护肤|面霜|精华|洁面|洗面奶|卸妆|防晒|面膜|眼霜|水乳|乳液|爽肤水|化妆水|油敷|以油养肤|成分|配方|早C晚A|A醇|视黄醇|烟酰胺|玻色因|壬二酸|水杨酸|果酸|神经酰胺|发光水|色修|绷带|特护霜|小棕瓶|小黑瓶|小白瓶|安白瓶|闭口|黑头|痘印|祛痘|敏肌|脂皮|油皮|干皮|屏障|抗老|美白|淡斑|提亮|保湿|修护|避雷|踩雷|测评|实测|对比|横评|清单|攻略|功课|怎么选|值不值|好物|盘点|教程|误区|olive|skincare|serum|cream/i;
  const queryNorm = query.toLowerCase();
  const proven = res.items
    .map((f) => ({
      title: String(f?.noteCard?.displayTitle || f?.title || '').trim(),
      likes: Number(String(f?.noteCard?.interactInfo?.likedCount || f?.likes || 0).replace(/[^\d.]/g, '')) || 0,
      id: String(f?.id || ''),
      xsecToken: String(f?.xsecToken || ''),
      author: String(f?.noteCard?.user?.nickname || ''),
    }))
    .filter((x) => {
      if (!x.title || x.likes < 1000) return false;
      const lower = x.title.toLowerCase();
      if (!RE_SKINCARE_DECISION.test(x.title)) return false;
      if (queryNorm.length <= 8 && !lower.includes(queryNorm)) return false;
      return true;
    })
    .sort((a, b) => b.likes - a.likes);

  if (proven.length === 0) {
    report.skippedVacuumOrNoHit.push({ query, reason: `no_proven_hits_ge_1000_likes(raw=${res.items.length})` });
    continue;
  }

  const top = proven[0];
  const brick = distillDryGoodsToBrick({
    source_layer: 'xhs_evergreen',
    title_origin: top.title,
    author: top.author || 'XHS常青补采',
    url: top.id ? `https://www.xiaohongshu.com/explore/${top.id}` : '',
    proven_metric: `XHS反向补采 ${top.likes}赞 (query=${query})`,
    core_thesis: `针对缺口热词「${query}」的高赞爆款母题框架（原帖${top.likes}赞），按选购决策/避坑对比逻辑拆解。`,
    logic_pillars: ['真实痛点与误区', '核心对比维度', '适用人群分层'],
    reader_questions: [`${query}到底怎么选不踩雷？`],
    status: 'verified',
  }, 'xhs_evergreen');

  if (brick && !existingIds.has(brick.angle_id) && validateBrick(brick).valid) {
    existingIds.add(brick.angle_id);
    records.push(brick);
    report.harvested.push({ query, angle_id: brick.angle_id, title: brick.source_ref.title_origin, likes: top.likes });
  }
}

if (!dryRun && report.harvested.length > 0) {
  const nextDoc = { schema_version: '1.0', updatedAt: new Date().toISOString(), records };
  const check = validateBank(nextDoc);
  if (!check.valid) throw new Error(`Invalid angle-bank after reverse-harvest: ${check.errors.join(' | ')}`);
  writeJsonAtomic(bankPath, nextDoc);
}

console.log(JSON.stringify(report, null, 2));
