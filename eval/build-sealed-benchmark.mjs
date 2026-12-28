#!/usr/bin/env node
/**
 * One-time builder for the sealed real-world Xiaohongshu ground-truth benchmark.
 * Reads ONLY real expert-audited XLSX data + real blogger history/profile snapshots.
 * NEVER imported or referenced by `src/` or `bin/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUXI_ROOT = path.resolve(__dirname, '..');

const DEFAULT_XLSX =
  '/Users/kun/.gemini/antigravity/brain/2ce5b960-ffca-4014-a61c-35e25eac3e33/.user_uploaded/media_1798359082747_12c1b271.xlsx';
const OUT_PATH = path.join(FUXI_ROOT, 'eval/sealed-benchmark/gold-topics-v1.json');

function toNum(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'object' && v.result !== undefined) return toNum(v.result);
  const n = Number(String(v).replace(/[,，\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function toStr(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.text) return String(v.text).trim();
    if (v.hyperlink) return String(v.hyperlink).trim();
    if (v.richText) return v.richText.map((x) => x.text || '').join('').trim();
    if (v.result !== undefined) return String(v.result).trim();
  }
  return String(v).trim();
}

function inferSubTrackTags(title = '') {
  const tags = [];
  if (/防晒|奥克立林|致癌/.test(title)) tags.push('sunscreen_safety');
  if (/脂皮|脂溢|屏障|修护|精简护肤|敏感|烂脸/.test(title)) tags.push('barrier_sensitive');
  if (/黑头|闭口|痘|油痘|阿达帕林|去黑头/.test(title)) tags.push('oily_acne_pore');
  if (/美白|提亮|去黄|痘印|淡斑/.test(title)) tags.push('brightening_spot');
  if (/抗老|皱纹|垮脸|松弛|紧致|A醇|美容仪/.test(title)) tags.push('antiaging');
  if (/护手霜|身体乳|嘴唇|嘴巴|秋冬|润唇/.test(title)) tags.push('body_lip_seasonal');
  if (/大牌|面霜|巨头|必吃榜|值得入|红黑榜|年度|盘点|oliveyoung|韩国/i.test(title)) tags.push('buying_decision');
  if (/习惯.*错|误区|别再|会烂脸吗|怎么破|怎么消|求修复/.test(title)) tags.push('habit_or_qa');
  return tags.length ? tags : ['general_skincare'];
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--xlsx' && argv[i + 1]) args.xlsx = argv[++i];
    if (argv[i] === '--out' && argv[i + 1]) args.out = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv);
  const xlsxPath = args.xlsx || DEFAULT_XLSX;
  const outPath = args.out || OUT_PATH;

  if (!fs.existsSync(xlsxPath)) {
    throw new Error(`Missing expert-audit XLSX at ${xlsxPath}`);
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('Empty workbook');

  const rows = [];
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const id = toStr(row.getCell(1).value);
    const title = toStr(row.getCell(2).value);
    const author = toStr(row.getCell(3).value);
    const fans = toNum(row.getCell(4).value);
    const likes = toNum(row.getCell(5).value);
    const saves = toNum(row.getCell(6).value);
    const comments = toNum(row.getCell(7).value);
    const url = toStr(row.getCell(8).value);
    const verdict = toStr(row.getCell(9).value);
    const expertNote = toStr(row.getCell(10).value);
    if (!id || !title) return;
    const slr = likes > 0 ? Math.round((saves / likes) * 1000) / 1000 : 0;
    const likesPerFan = fans > 0 ? Math.round((likes / fans) * 100) / 100 : null;
    rows.push({
      id,
      title,
      author,
      fans,
      likes,
      saves,
      comments,
      slr,
      likes_per_fan: likesPerFan,
      note_url: url.replace(/[?&]xsec_token=[^&\s]+/gi, ''),
      verdict,
      expert_note: expertNote,
      sub_track_tags: inferSubTrackTags(title),
    });
  });

  const goldOrganicHits = rows.filter((r) => r.verdict === '自然流好选题');
  const midOrganicRefs = rows.filter((r) => r.verdict === '自然流一般');
  const adOrWeakDecoys = rows.filter((r) => /商单|软广|硬广|水军|抽奖/.test(r.verdict));

  // Build balanced blind calibration controls (4 real gold + 4 real ad/weak decoys)
  const goldPickIds = ['M03', 'M30', 'M34', 'M13'];
  const decoyPickIds = ['M06', 'M10', 'M12', 'M26'];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const calibrationControls = [
    ...goldPickIds.map((id, i) => {
      const r = byId.get(id);
      if (!r) throw new Error(`Missing gold control ${id}`);
      return {
        control_id: `CTRL-0${i + 1}`,
        source_id: r.id,
        expected_class: 'gold_organic',
        title: r.title,
        author: r.author,
        fans: r.fans,
        likes: r.likes,
        saves: r.saves,
        comments: r.comments,
        slr: r.slr,
        verdict: r.verdict,
      };
    }),
    ...decoyPickIds.map((id, i) => {
      const r = byId.get(id);
      if (!r) throw new Error(`Missing decoy control ${id}`);
      return {
        control_id: `CTRL-0${i + 5}`,
        source_id: r.id,
        expected_class: 'ad_or_weak_decoy',
        title: r.title,
        author: r.author,
        fans: r.fans,
        likes: r.likes,
        saves: r.saves,
        comments: r.comments,
        slr: r.slr,
        verdict: r.verdict,
      };
    }),
  ];

  // Real blogger profiles + top 5 historical organic anchors
  const roster = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/bloggers/roster.json'), 'utf8'));
  const bloggerAnchors = [];
  for (const entry of roster.bloggers || []) {
    const dir = path.join(FUXI_ROOT, 'data/bloggers', entry.blogger_id);
    const profile = JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));
    const histPath = path.join(dir, 'history-notes.json');
    const hist = fs.existsSync(histPath) ? JSON.parse(fs.readFileSync(histPath, 'utf8')) : { notes: [] };
    const scoredNotes = (hist.notes || [])
      .map((n) => ({
        title: String(n.title || '').trim(),
        likes: toNum(n.likes),
        saves: toNum(n.saves),
        comments: toNum(n.comments),
        slr: n.slr !== null && n.slr !== undefined ? Number(n.slr) : (toNum(n.likes) > 0 ? Math.round((toNum(n.saves) / toNum(n.likes)) * 1000) / 1000 : null),
        publish_date: n.publish_date || null,
      }))
      .filter((n) => n.title && n.likes > 0);
    const topByLikes = [...scoredNotes]
      .sort((a, b) => b.likes - a.likes || (b.saves - a.saves))
      .slice(0, 5);
    const topBySlr = [...scoredNotes]
      .filter((n) => n.likes >= 20 && (n.slr ?? 0) >= 0.5)
      .sort((a, b) => (b.slr ?? 0) - (a.slr ?? 0) || b.likes - a.likes)
      .slice(0, 3);
    const seen = new Set();
    const topNotes = [];
    for (const n of [...topByLikes, ...topBySlr]) {
      if (seen.has(n.title)) continue;
      seen.add(n.title);
      topNotes.push(n);
      if (topNotes.length >= 5) break;
    }

    bloggerAnchors.push({
      blogger_id: profile.blogger_id,
      name: profile.name,
      archetype: profile.archetype,
      positioning: profile.positioning,
      content_pillars: profile.content_pillars || [],
      hard_boundaries: profile.hard_boundaries || [],
      monitor_keywords: profile.source_meta?.monitor_keywords || [],
      benchmark_accounts: profile.source_meta?.benchmark_accounts || [],
      metrics_baseline: profile.metrics_baseline || {},
      real_experience_memories: (profile.source_meta?.memories || []).map((m) => `${m.category}: ${m.content}`),
      top_historical_notes: topNotes,
    });
  }

  const benchmark = {
    schema_version: '1.0',
    sealed: true,
    built_at: new Date().toISOString(),
    source_xlsx: path.basename(xlsxPath),
    counts: {
      total_expert_audited: rows.length,
      gold_organic_hits: goldOrganicHits.length,
      mid_organic_refs: midOrganicRefs.length,
      ad_or_weak_decoys: adOrWeakDecoys.length,
      calibration_controls: calibrationControls.length,
      bloggers: bloggerAnchors.length,
    },
    gold_organic_hits: goldOrganicHits,
    mid_organic_refs: midOrganicRefs,
    ad_or_weak_decoys: adOrWeakDecoys,
    calibration_controls: calibrationControls,
    blogger_anchors: bloggerAnchors,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(benchmark, null, 2) + '\n', 'utf8');
  console.log(
    `[sealed-benchmark] built ${outPath}: gold=${goldOrganicHits.length}, mid=${midOrganicRefs.length}, decoy=${adOrWeakDecoys.length}, controls=${calibrationControls.length}, bloggers=${bloggerAnchors.length}`
  );
}

main().catch((err) => {
  console.error('[sealed-benchmark] FAILED:', err);
  process.exit(1);
});
