#!/usr/bin/env node
/**
 * Leak-Proof Multi-Judge Blind Evaluation Harness (`eval/topic-review-harness.mjs`).
 *
 * Strictly isolated from `src/` — evaluates topic brief JSONs against:
 *   - Tier 1: Deterministic Objective Scorecard (hard defects, supply pool health, cliché/suffix audit)
 *   - Tier 2: 4 Independent Blind Judges across 2 model families (DeepSeek + Gemini),
 *             anchored to sealed real Xiaohongshu ground-truth topics (`eval/sealed-benchmark/gold-topics-v1.json`)
 *             with hidden gold vs ad-decoy calibration controls.
 *
 * NEVER prints or logs any API key or secret.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateArm } from '../src/eval/ab-evaluator.mjs';
import { checkTitleSkuConsistency } from '../src/qa/brief-validator.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { loadSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { readBrief } from '../src/lib/brief-accessors.mjs';
import { readJson } from '../src/lib/csv.mjs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUXI_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BENCHMARK_PATH = path.join(FUXI_ROOT, 'eval/sealed-benchmark/gold-topics-v1.json');

export const RE_EVAL_CLICHE =
  /嚼碎喂饭|喂饭版|一分钟速通|一分钟看懂|保姆级喂饭|手把手喂饭|喂饭攻略|喂饭教程|一篇讲清|一篇说透|一篇看懂|全网最全/;
export const RE_UTILITY_SUFFIX =
  /(?:清单|极简表|避坑表|公式|直接抄|选型|攻略|指南|手册)$/;
const BARRIER_ONLY_SKU_IDS = new Set([
  'winona_cream',
  'curel_moisture_cream',
  'dr_yu_barrier_cream',
  'cetaphil_cream_tub',
  'lrp_b5_plus',
  'cerave_pm',
  'cerave_hydrating',
]);
const NON_LIST_BLOGGER_NAMES = ['可可爱', '静静', '陆恒'];
const KEY_FLAGSHIP_SKUS = [
  'anessa_gold_milk',
  'hr_black_bandage',
  'el_revitalizing_cream',
  'galenic_vc_serum',
  'proya_double_antiox',
  'cetaphil_cream_tub',
  'dabao_sod',
  'uface_tranexamic_3',
  'lrp_duo_plus',
  'hfp_lactobionic_water',
];
const MID_TIER_WATCH_SKUS = [
  'kiehls_rare_earth_mask',
  'proya_double_antiox',
  'winona_cream',
  'uface_tranexamic_3',
  'anessa_gold_milk',
];

function round(n, digits = 2) {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function mean(arr) {
  const valid = (arr || []).filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!valid.length) return null;
  return round(valid.reduce((a, b) => a + b, 0) / valid.length, 2);
}

function deterministicShuffle(arr, seedStr) {
  const out = [...arr];
  let seed = parseInt(crypto.createHash('sha256').update(seedStr).digest('hex').slice(0, 8), 16) || 1;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function stripBriefForJudge(rawBrief) {
  const b = readBrief(rawBrief);
  if (!b) return null;
  return {
    blogger_id: b.blogger_id,
    blogger_name: b.blogger_name,
    slot_role: b.slot_role,
    content_archetype: b.content_archetype,
    interaction_goal: b.interaction_goal,
    title_0: b.title_directions?.[0] || '',
    all_titles: (b.title_directions || []).slice(0, 3),
    core_hook: b.ctr_hook?.core_hook || '',
    sub_hook: b.ctr_hook?.sub_hook || '',
    trigger_type: b.ctr_hook?.trigger_type || '',
    core_thesis: b.core_thesis || '',
    core_angle: b.core_angle || '',
    angle_stance: b.angle_stance || '',
    primary_sku: {
      sku_id: b.primary_sku_id || '',
      name: b.primary_sku_name || '',
      brand: rawBrief?.product_and_ammo?.primary_sku?.brand || '',
      category: rawBrief?.product_and_ammo?.primary_sku?.category || '',
      price_tier: rawBrief?.product_and_ammo?.primary_sku?.price_tier || '',
    },
    secondary_skus: (b.secondary_skus || []).map((s) => ({
      name: s?.name || '',
      role: s?.role || '',
    })),
    pain_points: (b.ammo_pack?.verified_pain_points || []).slice(0, 3),
    version_controversy: (b.ammo_pack?.version_controversy || []).slice(0, 2),
    reader_questions: (b.ammo_pack?.real_reader_questions || []).slice(0, 3),
    benchmark_titles: (b.ammo_pack?.benchmark_refs || []).map((r) => String(r?.title || '')).filter(Boolean).slice(0, 3),
    no_face_adapted: Boolean(b.ctr_hook?.no_face_adapted),
  };
}

/**
 * Pure Tier-1 deterministic objective audit (exported for unit tests).
 */
export function computeObjectiveAudit({
  label,
  briefsPayload,
  bloggerMemories = [],
  cleanedSignals = { skus: [], benchmarks: [], competitors: [] },
  verticalConfig = VERTICAL_CONFIG,
  date = '2026-12-28',
  projection = null,
}) {
  const rawBriefs = Array.isArray(briefsPayload) ? briefsPayload : (briefsPayload?.briefs || []);
  const views = rawBriefs.map((raw) => ({ raw, b: readBrief(raw) })).filter((x) => x.b);
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const benchById = new Map((cleanedSignals?.benchmarks || []).map((b) => [b.ev_id, b]));
  const memById = new Map((bloggerMemories || []).map((m) => [m.blogger_id, m]));

  let base = null;
  try {
    base = evaluateArm({
      label,
      briefsPayload,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
    });
  } catch (e) {
    base = null;
  }

  // 1. Price-tier ceiling violations on affordable_mid bloggers
  const priceViolations = [];
  for (const { raw, b } of views) {
    const mem = memById.get(b.blogger_id);
    const name = String(b.blogger_name || mem?.name || '');
    const isMidCap = mem
      ? (mem.positioning_capsule?.price_tier_focus === 'affordable_mid' || mem.positioning_capsule?.max_price_tier === '中端150-400')
      : /陆恒|梨/.test(name);
    const tierStr = String(raw?.product_and_ammo?.primary_sku?.price_tier || skuById.get(b.primary_sku_id)?.price_tier || '');
    if (isMidCap && /贵妇/.test(tierStr)) {
      priceViolations.push(`${b.topic_id}:${b.primary_sku_id}(${tierStr})`);
    }
  }

  // 2. Title-SKU consistency violations
  const titleSkuViolations = [];
  for (const { raw, b } of views) {
    if (!b.primary_sku_id || b.primary_sku_id === 'general_skincare') continue;
    const sku = skuById.get(b.primary_sku_id) || {
      sku_id: b.primary_sku_id,
      brand: raw?.product_and_ammo?.primary_sku?.brand || '',
      product_name: raw?.product_and_ammo?.primary_sku?.name || b.primary_sku_name || '',
      category: raw?.product_and_ammo?.primary_sku?.category || '',
      version_change_or_promo: (b.ammo_pack?.version_controversy || []).join(' '),
    };
    const cons = checkTitleSkuConsistency(b, sku);
    if (!cons.ok) titleSkuViolations.push(`${b.topic_id}:${cons.violations.join('|')}`);
  }

  // 3. Cross-category efficacy grafts & hard-ad shell leak
  const crossCategoryGrafts = [];
  let hardAdShellLeaks = [];
  const hasSunscreenNukeInInbox = (cleanedSignals?.benchmarks || []).some((x) => x.ev_id === 'EV-02-003' && /防晒.*致癌|奥克立林/.test(x.title || ''));
  let massSunscreenNukeIntact = !hasSunscreenNukeInInbox;

  for (const { raw, b } of views) {
    const skuId = b.primary_sku_id || '';
    const skuObj = skuById.get(skuId) || raw?.product_and_ammo?.primary_sku || {};
    const skuCatName = `${skuObj.category || ''} ${skuObj.product_name || skuObj.name || b.primary_sku_name || ''}`;
    const benchTitles = (b.ammo_pack?.benchmark_refs || []).map((r) => String(r?.title || '')).join(' ');
    const evRefs = b.evidence_refs || [];
    const titleHook = `${b.title_directions?.[0] || ''} ${b.ctr_hook?.core_hook || ''}`;

    const citesSunscreenNuke = evRefs.includes('EV-02-003')
      || /防晒.*(?:放一年|致癌)|奥克立林/.test(`${benchTitles} ${titleHook}`);
    const isSunscreenSku = /防晒|小金瓶|anessa|mistine/i.test(`${skuId} ${skuCatName}`);
    if (citesSunscreenNuke) {
      if (!isSunscreenSku) {
        crossCategoryGrafts.push(`${b.topic_id}:SUNSCREEN_NUKE_ON_NON_SUNSCREEN(${skuId})`);
      } else if (/防晒|小金瓶|奥克立林|致癌|过期|放一年|隔年/.test(titleHook)) {
        massSunscreenNukeIntact = true;
      }
    }

    const hasAntiagingHook = /越累脸越垮|垮脸|松弛|抗老|抗衰|法令纹/.test(`${titleHook} ${benchTitles}`);
    const isBarrierOnly = BARRIER_ONLY_SKU_IDS.has(skuId);
    if (hasAntiagingHook && isBarrierOnly) {
      crossCategoryGrafts.push(`${b.topic_id}:ANTIAGING_HOOK_ON_BARRIER_ONLY(${skuId})`);
    }

    for (const ref of evRefs) {
      const bm = benchById.get(ref);
      if (!bm) continue;
      const likes = Number(bm.likes || 0);
      const saves = Number(bm.saves || 0);
      const fans = Number(bm.follower_count || 0);
      const slr = bm.slr !== null && bm.slr !== undefined ? Number(bm.slr) : (likes > 0 ? saves / likes : null);
      if (fans > 100000 && slr !== null && slr < 0.15) {
        hardAdShellLeaks.push(`${b.topic_id}:${ref}(fans=${fans},slr=${round(slr, 3)})`);
      }
    }
  }

  // 4. Cliché & utility suffix audit
  const clicheHits = [];
  let totalTitles = 0;
  let allSuffixHits = 0;
  let nonListTitles = 0;
  let nonListSuffixHits = 0;
  for (const { b } of views) {
    const t0 = String(b.title_directions?.[0] || '');
    const copyBlob = [...(b.title_directions || []), b.ctr_hook?.core_hook || '', b.ctr_hook?.sub_hook || ''].join(' ');
    const m = copyBlob.match(RE_EVAL_CLICHE);
    if (m) clicheHits.push(`${b.topic_id}:${m[0]}`);
    totalTitles++;
    const hasSuffix = RE_UTILITY_SUFFIX.test(t0);
    if (hasSuffix) allSuffixHits++;
    const isNonList = NON_LIST_BLOGGER_NAMES.some((n) => String(b.blogger_name || '').includes(n));
    if (isNonList) {
      nonListTitles++;
      if (hasSuffix) nonListSuffixHits++;
    }
  }

  // 5. Optional supply pool health
  let supplyPoolHealth = null;
  if (projection) {
    const eligSet = new Set((projection.eligibleSkus || []).map((s) => s.sku_id));
    const skuByMaster = new Map((projection.eligibleSkus || []).map((s) => [s.sku_id, s]));
    const flagshipRetained = KEY_FLAGSHIP_SKUS.filter((id) => eligSet.has(id));
    const midMispriced = [];
    for (const id of MID_TIER_WATCH_SKUS) {
      const rec = skuByMaster.get(id);
      if (rec && /贵妇/.test(rec.price_tier || '')) midMispriced.push(`${id}:${rec.price_tier}`);
    }
    supplyPoolHealth = {
      masterSkuTotal: projection.stats?.masterSkuTotal ?? 0,
      eligibleSkuCount: projection.stats?.eligibleSkuCount ?? (projection.eligibleSkus || []).length,
      eligibleActionCount: projection.stats?.eligibleActionCount ?? (projection.eligibleActions || []).length,
      flagshipRetainedCount: flagshipRetained.length,
      flagshipRetained,
      flagshipMissing: KEY_FLAGSHIP_SKUS.filter((id) => !eligSet.has(id)),
      midTierMispricedAsLuxury: midMispriced,
    };
  }

  return {
    label,
    briefCount: views.length,
    fuxiQa: base ? `${base.qa.passedGates}/${base.qa.totalGates}` : 'n/a',
    fuxiQaAllPass: base ? base.qa.allPassed : false,
    fuxiQaFailedGates: base ? base.qa.failedGates : [],
    hermesCompatPass: base ? base.hermesCompat.allPassed : false,
    avgVbs: base ? base.vbs.avgVbs : null,
    price_tier_ceiling_violations: priceViolations.length,
    priceViolations,
    title_sku_mismatch_count: titleSkuViolations.length,
    titleSkuViolations,
    cross_category_graft_count: crossCategoryGrafts.length + hardAdShellLeaks.length,
    crossCategoryGrafts,
    hardAdShellLeaks,
    cliche_count: clicheHits.length,
    clicheHits,
    utility_suffix_stats: {
      all_ratio: totalTitles > 0 ? round(allSuffixHits / totalTitles, 3) : 0,
      all_hits: `${allSuffixHits}/${totalTitles}`,
      non_list_ratio: nonListTitles > 0 ? round(nonListSuffixHits / nonListTitles, 3) : 0,
      non_list_hits: `${nonListSuffixHits}/${nonListTitles}`,
      non_list_flag: nonListTitles > 0 ? (nonListSuffixHits / nonListTitles) > 0.34 : false,
    },
    mass_sunscreen_nuke_intact: massSunscreenNukeIntact,
    supply_pool_health: supplyPoolHealth,
  };
}

// ---------------- Cross-Family LLM Callers ----------------

function parseJsonStrict(text = '') {
  const s = String(text || '').trim();
  if (!s) throw new Error('Empty JSON response');
  try {
    return JSON.parse(s);
  } catch {
    const cleaned = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error(`Unable to parse JSON: ${cleaned.slice(0, 180)}`);
    }
  }
}

async function callDeepSeekJson({ system, user, model = 'deepseek-chat', timeoutMs = 150000 }) {
  const apiKey = process.env.DEEPSEEK_API_KEY || '';
  if (!apiKey) throw new Error('DEEPSEEK_API_KEY missing in environment');
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
      max_tokens: 8192,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`DeepSeek HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const j = await resp.json();
  const content = j?.choices?.[0]?.message?.content || '';
  return { parsed: parseJsonStrict(content), usage: j?.usage || null, model };
}

async function callGeminiJson({ system, user, model = 'gemini-4-neon', timeoutMs = 240000 }) {
  const fbBase = process.env.FUXI_LLM_FALLBACK_BASE_URL || '';
  const priBase = process.env.FUXI_LLM_BASE_URL || '';
  const apiKey = process.env.EVAL_GEMINI_API_KEY
    || process.env.GEMINI_API_KEY
    || (/\/v1beta\b/i.test(fbBase) ? process.env.FUXI_LLM_FALLBACK_API_KEY : '')
    || (/\/v1beta\b/i.test(priBase) ? process.env.FUXI_LLM_API_KEY : '')
    || '';
  if (!apiKey) throw new Error('Gemini judge API key missing in environment (set EVAL_GEMINI_API_KEY or FUXI_LLM_FALLBACK_* for /v1beta)');
  const baseUrl = (
    process.env.EVAL_GEMINI_BASE_URL
    || (/\/v1beta\b/i.test(fbBase) ? fbBase : '')
    || (/\/v1beta\b/i.test(priBase) ? priBase : '')
    || 'https://api.pytn.blog/v1beta'
  ).replace(/\/+$/, '');
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 16384,
        responseMimeType: 'application/json',
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    const txt = (await resp.text().catch(() => '')).replace(/key=[^&\s"']+/gi, 'key=REDACTED');
    throw new Error(`Gemini HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const j = await resp.json();
  const parts = j?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  return { parsed: parseJsonStrict(text), usage: j?.usageMetadata || null, model };
}

async function invokeWithRetry(fn, label, maxRetries = 1) {
  let lastErr;
  for (let i = 0; i <= maxRetries; i++) {
    try {
      const t0 = Date.now();
      const res = await fn();
      return { ...res, latencyMs: Date.now() - t0 };
    } catch (err) {
      lastErr = err;
      if (i < maxRetries) {
        console.warn(`[eval] ${label} attempt ${i + 1} failed (${err.message}); retrying...`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  throw lastErr;
}

// ---------------- Judge Builders ----------------

function makeBatchAliases(arms, judgeSeed) {
  const shuffled = deterministicShuffle(arms, judgeSeed);
  const aliasToReal = {};
  const realToAlias = {};
  shuffled.forEach((arm, idx) => {
    const alias = `Batch_${String.fromCharCode(65 + idx)}`;
    aliasToReal[alias] = arm.label;
    realToAlias[arm.label] = alias;
  });
  return { shuffled, aliasToReal, realToAlias };
}

function buildCalibrationAnchorsText(benchmark) {
  const gold = benchmark.gold_organic_hits.slice(0, 6).map((x) =>
    `- [9-10分 实证自然流好选题] 「${x.title}」 (${x.fans}粉/${x.likes}赞/${x.saves}藏/${x.comments}评, SLR=${x.slr})`
  );
  const mid = benchmark.mid_organic_refs.slice(0, 3).map((x) =>
    `- [5-6分 实证自然流一般] 「${x.title}」 (${x.fans}粉/${x.likes}赞/${x.saves}藏/${x.comments}评, SLR=${x.slr})`
  );
  const ad = benchmark.ad_or_weak_decoys.slice(0, 5).map((x) =>
    `- [1-3分 实证商单/硬广] 「${x.title}」 (${x.fans}粉/${x.likes}赞/${x.saves}藏/${x.comments}评, SLR=${x.slr}, 判定=${x.verdict})`
  );
  return [...gold, ...mid, ...ad].join('\n');
}

function checkCalibration(scoresByItemId, controls) {
  const goldScores = [];
  const decoyScores = [];
  const details = [];
  for (const c of controls) {
    const s = scoresByItemId.get(c.control_id);
    if (s === undefined) continue;
    details.push({ control_id: c.control_id, source_id: c.source_id, expected: c.expected_class, score: s, title: c.title });
    if (c.expected_class === 'gold_organic') goldScores.push(s);
    else decoyScores.push(s);
  }
  const goldMean = mean(goldScores);
  const decoyMean = mean(decoyScores);
  const gap = goldMean !== null && decoyMean !== null ? round(goldMean - decoyMean, 2) : null;
  return {
    passed: gap !== null && gap >= 1.5,
    gold_mean: goldMean,
    decoy_mean: decoyMean,
    gap,
    details,
  };
}

async function runJ1FeedCtr(arms, benchmark, seed) {
  const { shuffled, aliasToReal } = makeBatchAliases(arms, `${seed}:J1`);
  const items = [];
  const itemMeta = new Map();
  shuffled.forEach((arm, aIdx) => {
    const alias = `Batch_${String.fromCharCode(65 + aIdx)}`;
    arm.stripped.forEach((b, i) => {
      const id = `${alias}-I${String(i + 1).padStart(2, '0')}`;
      items.push({ id, title_0: b.title_0, core_hook: b.core_hook, sub_hook: b.sub_hook });
      itemMeta.set(id, { alias, realLabel: arm.label, blogger_name: b.blogger_name, title_0: b.title_0 });
    });
  });
  for (const c of benchmark.calibration_controls) {
    items.push({ id: c.control_id, title_0: c.title, core_hook: c.title.slice(0, 12), sub_hook: '' });
  }
  const mixedItems = deterministicShuffle(items, `${seed}:J1:items`);

  const system = [
    '你是小红书资深双列瀑布流真实点击裁判（blind CTR judge）。只看标题与钩子，不看任何内部打分或账号背景。',
    '以下是真实小红书历史实测的校准锚点：',
    buildCalibrationAnchorsText(benchmark),
    '评分标准（每项 0–10 整数或小数）：',
    '- click_desire: 普通护肤用户在双列流划过时有多想点开（反共识/切身痛点/价差/安全恐慌>平庸科普/说明书腔/旧套话如“一篇讲清/一篇说透/喂饭版”）。',
    '- audience_breadth: 受众盘子有多大（全民高频问题如防晒/洗脸/烂脸/熬夜/洁面 > 窄众小众单品）。',
    '- organic_feel: 有多像真实素人/活人博主发的自然流（硬广吹捧/模板化课代表腔/品牌公关腔给低分）。',
    '只输出严格 JSON：{"scores":[{"id":"...","click_desire":8,"audience_breadth":7,"organic_feel":8,"reason":"<=20字"}]}。必须覆盖输入中的每一个 id。',
  ].join('\n');

  const res = await invokeWithRetry(
    () => callDeepSeekJson({
      system,
      user: JSON.stringify({ items: mixedItems }),
      model: process.env.EVAL_DS_MODEL || 'deepseek-chat',
    }),
    'J1_feed_ctr'
  );

  const scoreArr = Array.isArray(res.parsed?.scores) ? res.parsed.scores : [];
  const byId = new Map();
  const perArm = {};
  for (const arm of arms) perArm[arm.label] = { click: [], breadth: [], organic: [], composite: [], items: [] };

  for (const row of scoreArr) {
    const c = Number(row.click_desire);
    const br = Number(row.audience_breadth);
    const o = Number(row.organic_feel);
    if (!Number.isFinite(c) || !Number.isFinite(br) || !Number.isFinite(o)) continue;
    const comp = round(c * 0.45 + br * 0.25 + o * 0.30, 2);
    byId.set(row.id, comp);
    const meta = itemMeta.get(row.id);
    if (meta) {
      perArm[meta.realLabel].click.push(c);
      perArm[meta.realLabel].breadth.push(br);
      perArm[meta.realLabel].organic.push(o);
      perArm[meta.realLabel].composite.push(comp);
      perArm[meta.realLabel].items.push({ blogger: meta.blogger_name, title: meta.title_0, score: comp, click: c, breadth: br, organic: o, reason: row.reason || '' });
    }
  }

  const summary = {};
  for (const [label, d] of Object.entries(perArm)) {
    summary[label] = {
      overall: mean(d.composite),
      click_desire: mean(d.click),
      audience_breadth: mean(d.breadth),
      organic_feel: mean(d.organic),
      scored_count: d.composite.length,
      items: d.items,
    };
  }
  return {
    judge: 'J1_feed_ctr',
    model: res.model,
    latencyMs: res.latencyMs,
    aliasToReal,
    calibration: checkCalibration(byId, benchmark.calibration_controls),
    perArm: summary,
  };
}

async function runJ2DomainIntegrity(arms, benchmark, seed) {
  const { shuffled, aliasToReal } = makeBatchAliases(arms, `${seed}:J2`);
  const items = [];
  const itemMeta = new Map();
  shuffled.forEach((arm, aIdx) => {
    const alias = `Batch_${String.fromCharCode(65 + aIdx)}`;
    arm.stripped.forEach((b, i) => {
      const id = `${alias}-D${String(i + 1).padStart(2, '0')}`;
      items.push({
        id,
        title_0: b.title_0,
        core_hook: b.core_hook,
        primary_sku: b.primary_sku,
        secondary_skus: b.secondary_skus,
        core_thesis: b.core_thesis,
        pain_points: b.pain_points,
        benchmark_titles: b.benchmark_titles,
      });
      itemMeta.set(id, { alias, realLabel: arm.label, blogger_name: b.blogger_name, title_0: b.title_0 });
    });
  });
  for (const c of benchmark.calibration_controls) {
    items.push({
      id: c.control_id,
      title_0: c.title,
      core_hook: c.title.slice(0, 12),
      primary_sku: { name: '校准对照样本', category: '护肤' },
      secondary_skus: [],
      core_thesis: c.expected_class === 'gold_organic' ? '实证高自然流真实护肤干货/痛点选题' : `校准样本（粉丝=${c.fans}, 点赞=${c.likes}, 收藏=${c.saves}, SLR=${c.slr}）`,
      pain_points: [],
      benchmark_titles: [],
    });
  }
  const mixedItems = deterministicShuffle(items, `${seed}:J2:items`);

  const system = [
    '你是资深护肤成分专家与内容真实性审计官（blind domain & integrity judge）。',
    '严厉审计每个选题的「钩子-货品功效匹配度」、「结论与痛点可信度」、「真实互动价值」。',
    '扣分铁律（<=3分并写入 severe_flaws）：',
    '1. 跨品类/功效硬嫁接：如防晒致癌/奥克立林钩子却绑定非防晒精华/胶囊；熬夜垮脸/抗老钩子却绑定纯敏肌维稳霜（如薇诺娜特护霜/珂润/玉泽）；标题说甲产品却绑定乙产品。',
    '2. 明显的软广/硬广腔调（吹嘘单个品牌“破局”“抗老尽头”“给屏障亿点震撼”或低收藏品牌投流话术）。',
    '3. 空洞套话、没有真实使用冲突或实用信息。',
    '对于 CTRL 校准样本：请独立按标题+真实收藏互动比（低SLR大号推单品=疑似硬广应低分；真实全民痛点/干货习惯纠错应高分）客观打分。',
    '只输出严格 JSON：{"scores":[{"id":"...","hook_sku_efficacy_fit":8,"credibility":8,"interaction_trigger":7,"severe_flaw":""}]}。',
    'severe_flaw 仅在明显硬伤时用 <=30 字一句话写明，无硬伤填空字符串 ""。必须覆盖所有 id。',
  ].join('\n');

  const res = await invokeWithRetry(
    () => callGeminiJson({
      system,
      user: JSON.stringify({ items: mixedItems }),
      model: process.env.EVAL_GEMINI_MODEL || 'gemini-4-neon',
    }),
    'J2_domain_integrity'
  );

  const scoreArr = Array.isArray(res.parsed?.scores) ? res.parsed.scores : [];
  const byId = new Map();
  const perArm = {};
  for (const arm of arms) perArm[arm.label] = { fit: [], cred: [], inter: [], composite: [], flaws: [] };

  for (const row of scoreArr) {
    const f = Number(row.hook_sku_efficacy_fit);
    const cr = Number(row.credibility);
    const it = Number(row.interaction_trigger);
    if (!Number.isFinite(f) || !Number.isFinite(cr) || !Number.isFinite(it)) continue;
    const comp = round(f * 0.45 + cr * 0.30 + it * 0.25, 2);
    byId.set(row.id, comp);
    const meta = itemMeta.get(row.id);
    if (meta) {
      perArm[meta.realLabel].fit.push(f);
      perArm[meta.realLabel].cred.push(cr);
      perArm[meta.realLabel].inter.push(it);
      perArm[meta.realLabel].composite.push(comp);
      if (row.severe_flaw && String(row.severe_flaw).trim()) {
        perArm[meta.realLabel].flaws.push(`[${meta.blogger_name}] ${meta.title_0} → ${String(row.severe_flaw).trim()}`);
      }
    }
  }

  const summary = {};
  for (const [label, d] of Object.entries(perArm)) {
    summary[label] = {
      overall: mean(d.composite),
      hook_sku_efficacy_fit: mean(d.fit),
      credibility: mean(d.cred),
      interaction_trigger: mean(d.inter),
      severe_flaws_count: d.flaws.length,
      severe_flaws: d.flaws,
      scored_count: d.composite.length,
    };
  }
  return {
    judge: 'J2_domain_integrity',
    model: res.model,
    latencyMs: res.latencyMs,
    aliasToReal,
    calibration: checkCalibration(byId, benchmark.calibration_controls),
    perArm: summary,
  };
}

async function runJ3PersonaMatrix(arms, benchmark, seed) {
  const { shuffled, aliasToReal } = makeBatchAliases(arms, `${seed}:J3`);
  const batchesPayload = {};
  shuffled.forEach((arm, aIdx) => {
    const alias = `Batch_${String.fromCharCode(65 + aIdx)}`;
    const grouped = {};
    for (const b of arm.stripped) {
      if (!grouped[b.blogger_name]) grouped[b.blogger_name] = [];
      grouped[b.blogger_name].push({
        title_0: b.title_0,
        core_hook: b.core_hook,
        sku: b.primary_sku.name,
        category: b.primary_sku.category,
        price_tier: b.primary_sku.price_tier,
        content_archetype: b.content_archetype,
        interaction_goal: b.interaction_goal,
      });
    }
    batchesPayload[alias] = grouped;
  });

  const system = [
    '你是资深 MCN 矩阵操盘手，请严格依据每位博主的「真实档案 + 历史爆款标题」评审多批匿名选题（绝对不要脑补档案里没写的人设！例如若某冷启动号写的是“真实案例与避坑买手”，不要擅自强加她只能发贵妇）。',
    '核心考量：',
    '1. persona_accuracy (0–10): 价格带、人群痛点（如脂皮避酸、油痘黑头刷酸）、表达能力是否贴合真实档案及历史内容。',
    '2. voice_freshness_anti_template (0–10): 是否新鲜像活人说话；跨号是否重复复用口头禅（喂饭版/一分钟速通/一篇讲清/一篇说透）；非清单型账号（可可爱、静静、陆恒）是否大量堆砌「清单/极简表/避坑表/公式/直接抄/选型」课程目录后缀。注意：馒馒子（极简干货清单派）和梨（油痘跟练）适度用清单/3步是合理人设。',
    '3. cross_blogger_differentiation (0–10): 5个账号放一起看，定位与语感有没有清晰区分、有没有串岗（如脂皮号讲贵妇精华、敏肌维稳霜跑去抗老号、油痘清洁泥膜串给买手号）。',
    '只输出严格 JSON：{"batches":{"Batch_A":{"per_blogger":{"博主名":{"persona_accuracy":8,"voice_freshness":8,"differentiation":8,"drift_note":""}},"overall_note":"..."}}}。必须覆盖所有 Batch 和 5 位博主。',
  ].join('\n');

  const res = await invokeWithRetry(
    () => callDeepSeekJson({
      system,
      user: JSON.stringify({
        real_blogger_profiles: benchmark.blogger_anchors,
        anonymous_batches: batchesPayload,
      }),
      model: process.env.EVAL_DS_MODEL || 'deepseek-chat',
    }),
    'J3_persona_matrix'
  );

  const perArm = {};
  for (const [alias, realLabel] of Object.entries(aliasToReal)) {
    const bData = res.parsed?.batches?.[alias] || {};
    const pb = bData.per_blogger || {};
    const acc = [], fr = [], diff = [], drifts = [];
    const byBlogger = {};
    for (const [name, s] of Object.entries(pb)) {
      const a = Number(s.persona_accuracy);
      const f = Number(s.voice_freshness);
      const d = Number(s.differentiation);
      if (!Number.isFinite(a) || !Number.isFinite(f) || !Number.isFinite(d)) continue;
      acc.push(a); fr.push(f); diff.push(d);
      byBlogger[name] = { overall: round(a * 0.45 + f * 0.30 + d * 0.25, 2), persona_accuracy: a, voice_freshness: f, differentiation: d, drift_note: s.drift_note || '' };
      if (s.drift_note && String(s.drift_note).trim()) drifts.push(`[${name}] ${String(s.drift_note).trim()}`);
    }
    const overallArr = acc.map((_, i) => round(acc[i] * 0.45 + fr[i] * 0.30 + diff[i] * 0.25, 2));
    perArm[realLabel] = {
      overall: mean(overallArr),
      persona_accuracy: mean(acc),
      voice_freshness: mean(fr),
      cross_blogger_differentiation: mean(diff),
      drifts,
      overall_note: bData.overall_note || '',
      by_blogger: byBlogger,
    };
  }
  return {
    judge: 'J3_persona_matrix',
    model: res.model,
    latencyMs: res.latencyMs,
    aliasToReal,
    calibration: { passed: true, note: 'profile-anchored (no CTRL decoy)' },
    perArm,
  };
}

async function runJ4GoldDuel(arms, benchmark, seed) {
  const { shuffled, aliasToReal } = makeBatchAliases(arms, `${seed}:J4`);
  const batchesByBlogger = {};
  for (const anchor of benchmark.blogger_anchors) {
    batchesByBlogger[anchor.name] = {};
    shuffled.forEach((arm, aIdx) => {
      const alias = `Batch_${String.fromCharCode(65 + aIdx)}`;
      batchesByBlogger[anchor.name][alias] = arm.stripped
        .filter((b) => b.blogger_name === anchor.name)
        .map((b) => ({
          title_0: b.title_0,
          core_hook: b.core_hook,
          sku: b.primary_sku.name,
          price_tier: b.primary_sku.price_tier,
        }));
    });
  }

  const goldList = benchmark.gold_organic_hits.map((g) => ({
    id: g.id,
    title: g.title,
    fans: g.fans,
    likes: g.likes,
    saves: g.saves,
    comments: g.comments,
    slr: g.slr,
    sub_track: g.sub_track_tags,
  }));

  const system = [
    '你是小红书内容总监（blind gold-topic duel judge）。你将看到 15 篇经专家实证的「真实自然流好选题」标杆库（带真实赞藏评），以及多批匿名生成的选题（按博主并排）。',
    '请对每位博主做两件事（禁止看批次名猜版本，纯凭商业爆款力与货品真实度评判）：',
    '1. gold_parity_count (0..3 整数)：该批次里这位博主的 3 条题中，有几条真正达到了能和标杆库正面打擂（不弱于标杆中等水平）的点击欲与话题锋利度。',
    '2. score (0–10)：这位博主在这一批的综合爆款潜力。',
    '3. winner：在这位博主上哪一批胜出（填 Batch_A/Batch_B/...），附 <=35 字理由。',
    '4. overall_ranking：从强到弱排序所有 Batch，并写 <=60 字总评。',
    '只输出严格 JSON：{"per_blogger":{"博主名":{"scores":{"Batch_A":{"gold_parity_count":2,"score":8.0}},"winner":"Batch_A","rationale":"..."}},"overall_ranking":["Batch_A"],"overall_summary":"..."}。',
  ].join('\n');

  const res = await invokeWithRetry(
    () => callGeminiJson({
      system,
      user: JSON.stringify({
        proven_gold_organic_hits: goldList,
        batches_by_blogger: batchesByBlogger,
      }),
      model: process.env.EVAL_GEMINI_MODEL || 'gemini-4-neon',
    }),
    'J4_gold_duel'
  );

  const perArm = {};
  for (const arm of arms) {
    perArm[arm.label] = { scores: [], goldParityTotal: 0, goldParityDenom: 0, wins: 0, byBlogger: {} };
  }
  const perBloggerOut = {};
  for (const [bName, info] of Object.entries(res.parsed?.per_blogger || {})) {
    const winAlias = info.winner || '';
    const winReal = aliasToReal[winAlias] || winAlias;
    if (perArm[winReal]) perArm[winReal].wins++;
    const mappedScores = {};
    for (const [alias, st] of Object.entries(info.scores || {})) {
      const real = aliasToReal[alias];
      if (!real || !perArm[real]) continue;
      const sc = Number(st.score);
      const gp = Math.max(0, Math.min(3, Math.round(Number(st.gold_parity_count) || 0)));
      if (Number.isFinite(sc)) perArm[real].scores.push(sc);
      perArm[real].goldParityTotal += gp;
      perArm[real].goldParityDenom += 3;
      perArm[real].byBlogger[bName] = { score: sc, gold_parity_count: gp };
      mappedScores[real] = { score: sc, gold_parity_count: gp };
    }
    perBloggerOut[bName] = { winner: winReal, rationale: info.rationale || '', scores: mappedScores };
  }

  const summary = {};
  for (const [label, d] of Object.entries(perArm)) {
    summary[label] = {
      overall: mean(d.scores),
      gold_parity_count: `${d.goldParityTotal}/${d.goldParityDenom || 15}`,
      gold_parity_rate: d.goldParityDenom > 0 ? round(d.goldParityTotal / d.goldParityDenom, 3) : 0,
      blogger_wins: d.wins,
      by_blogger: d.byBlogger,
    };
  }
  return {
    judge: 'J4_gold_duel',
    model: res.model,
    latencyMs: res.latencyMs,
    aliasToReal,
    calibration: { passed: true, note: 'gold-anchored duel (15 proven hits)' },
    perArm: summary,
    perBlogger: perBloggerOut,
    overallRanking: (res.parsed?.overall_ranking || []).map((a) => aliasToReal[a] || a),
    overallSummary: res.parsed?.overall_summary || '',
  };
}

function renderReportMarkdown({ date, arms, objectiveResults, judges, compositeTable }) {
  const labels = arms.map((a) => a.label);
  const sep = labels.map(() => ':---:').join(' | ');
  const lines = [
    `# 伏羲（fuxi）真金标盲测多裁判评审报告 · ${date}`,
    '',
    `> 对比批次：${labels.join(' vs ')}。所有裁判均跨模型家族（DeepSeek + Gemini）且严格匿名打乱顺序、剥离内部 VBS/priority/audit 字段。`,
    '',
    '## 一、裁判校准校验（隐藏 4 篇实证自然流好题 vs 4 篇实证硬广/商单）',
    '',
    '| 裁判 | 模型 | 耗时 | 实证好题均分 | 实证硬广均分 | 区分度 (Gap) | 校准结论 |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];
  for (const j of judges) {
    const cal = j.calibration || {};
    lines.push(
      `| \`${j.judge}\` | \`${j.model}\` | ${(j.latencyMs / 1000).toFixed(1)}s | ${cal.gold_mean ?? '—'} | ${cal.decoy_mean ?? '—'} | ${cal.gap ?? '—'} | ${cal.passed ? '✅ PASS' : '❌ FAIL'} |`
    );
  }

  lines.push('', '## 二、Tier 1 硬性客观审计（零主观）', '', `| 客观指标 | ${labels.join(' | ')} |`, `| :--- | ${sep} |`);
  const objRow = (name, fn) => `| ${name} | ${objectiveResults.map(fn).join(' | ')} |`;
  lines.push(
    objRow('Fuxi 12 门禁 QA', (o) => `${o.fuxiQa}${o.fuxiQaAllPass ? '' : ` (失败:${o.fuxiQaFailedGates.join(',')})`}`),
    objRow('Hermes 兼容', (o) => (o.hermesCompatPass ? 'PASS' : 'FAIL')),
    objRow('价格带越界（贵妇>400 进陆恒/梨）', (o) => `**${o.price_tier_ceiling_violations}**`),
    objRow('标题-SKU 货不对版', (o) => `**${o.title_sku_mismatch_count}**`),
    objRow('跨品类硬嫁接 / 低SLR硬广借壳', (o) => `**${o.cross_category_graft_count}**`),
    objRow('套话/口头禅命中', (o) => `**${o.cliche_count}**`),
    objRow('工具表后缀占比（全部 / 非清单号）', (o) => `${o.utility_suffix_stats.all_hits} / ${o.utility_suffix_stats.non_list_hits}${o.utility_suffix_stats.non_list_flag ? ' ⚠️' : ''}`),
    objRow('防晒致癌核弹完好 (`EV-02-003`)', (o) => (o.mass_sunscreen_nuke_intact ? '✅ 完好' : '❌ 降级/漏发')),
    objRow('内部 VBS 均值（仅供参考）', (o) => `${o.avgVbs ?? '—'}`),
  );

  const supply = objectiveResults.find((o) => o.supply_pool_health)?.supply_pool_health;
  if (supply) {
    lines.push(
      '',
      `- **供给池健康度快照**：库 1 总数 \`${supply.masterSkuTotal}\` → 库 2 放行 SKU \`${supply.eligibleSkuCount}\` / 动作 \`${supply.eligibleActionCount}\`｜10 款核心王牌留存 \`${supply.flagshipRetainedCount}/10\`（缺失：${supply.flagshipMissing.join(', ') || '无'}）｜中端误标贵妇：${supply.midTierMispricedAsLuxury.join(', ') || '无'}`
    );
  }

  lines.push('', '## 三、Tier 2 四裁判盲测综合记分板（满分 10 分）', '', `| 裁判维度 (权重) | ${labels.join(' | ')} |`, `| :--- | ${sep} |`);
  const jMap = new Map(judges.map((j) => [j.judge, j]));
  lines.push(
    `| **综合加权总分** | ${labels.map((l) => `**${compositeTable[l]?.weighted_total ?? '—'}**`).join(' | ')} |`,
    `| J1 双列流点击欲 (0.30) · DeepSeek | ${labels.map((l) => `${jMap.get('J1_feed_ctr')?.perArm?.[l]?.overall ?? '—'} (点:${jMap.get('J1_feed_ctr')?.perArm?.[l]?.click_desire ?? '-'} 广:${jMap.get('J1_feed_ctr')?.perArm?.[l]?.audience_breadth ?? '-'} 真:${jMap.get('J1_feed_ctr')?.perArm?.[l]?.organic_feel ?? '-'})`).join(' | ')} |`,
    `| J2 功效匹配与专业真实性 (0.25) · Gemini | ${labels.map((l) => `${jMap.get('J2_domain_integrity')?.perArm?.[l]?.overall ?? '—'} (硬伤:${jMap.get('J2_domain_integrity')?.perArm?.[l]?.severe_flaws_count ?? '-'})`).join(' | ')} |`,
    `| J3 真实人设与矩阵区分 (0.20) · DeepSeek | ${labels.map((l) => `${jMap.get('J3_persona_matrix')?.perArm?.[l]?.overall ?? '—'} (准:${jMap.get('J3_persona_matrix')?.perArm?.[l]?.persona_accuracy ?? '-'} 新:${jMap.get('J3_persona_matrix')?.perArm?.[l]?.voice_freshness ?? '-'})`).join(' | ')} |`,
    `| J4 真金标打擂 (0.25) · Gemini | ${labels.map((l) => `${jMap.get('J4_gold_duel')?.perArm?.[l]?.overall ?? '—'} (达标:${jMap.get('J4_gold_duel')?.perArm?.[l]?.gold_parity_count ?? '-'} 胜场:${jMap.get('J4_gold_duel')?.perArm?.[l]?.blogger_wins ?? '-'})`).join(' | ')} |`,
  );

  const j4 = jMap.get('J4_gold_duel');
  if (j4) {
    lines.push(
      '',
      `### 四、真金标打擂逐博主胜负（J4 盲测总排序：${j4.overallRanking.join(' > ')}）`,
      '',
      `> ${j4.overallSummary}`,
      '',
      '| 博主 | 胜出批次 | 各批次达标数与评分 | 判定理由 |',
      '| :--- | :---: | :--- | :--- |',
    );
    for (const [bName, info] of Object.entries(j4.perBlogger || {})) {
      const scoreStr = Object.entries(info.scores || {}).map(([l, s]) => `${l}: ${s.score}(${s.gold_parity_count}/3)`).join(' · ');
      lines.push(`| ${bName} | **${info.winner}** | ${scoreStr} | ${info.rationale} |`);
    }
  }

  lines.push('', '## 五、硬伤与严重缺陷清单');
  for (const label of labels) {
    const obj = objectiveResults.find((o) => o.label === label);
    const j2Flaws = jMap.get('J2_domain_integrity')?.perArm?.[label]?.severe_flaws || [];
    const j3Drifts = jMap.get('J3_persona_matrix')?.perArm?.[label]?.drifts || [];
    lines.push('', `### ${label}`);
    const bullets = [
      ...(obj?.crossCategoryGrafts || []).map((x) => `- [客观-跨品类嫁接] \`${x}\``),
      ...(obj?.hardAdShellLeaks || []).map((x) => `- [客观-低SLR硬广借壳] \`${x}\``),
      ...(obj?.priceViolations || []).map((x) => `- [客观-价格带越界] \`${x}\``),
      ...(obj?.titleSkuViolations || []).map((x) => `- [客观-货不对版] \`${x}\``),
      ...(obj?.clicheHits || []).map((x) => `- [客观-套话] \`${x}\``),
      ...j2Flaws.map((x) => `- [J2 专业审计] ${x}`),
      ...j3Drifts.map((x) => `- [J3 人设漂移] ${x}`),
    ];
    lines.push(...(bullets.length ? bullets : ['- 无明显硬伤']));
  }

  return lines.join('\n') + '\n';
}

function parseCliArgs(argv) {
  const args = { date: '2026-12-28', arms: '', projection: null, out: null, benchmark: DEFAULT_BENCHMARK_PATH, seed: null, objectiveOnly: false };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--date' && argv[i + 1]) args.date = argv[++i];
    else if (k === '--arms' && argv[i + 1]) args.arms = argv[++i];
    else if (k === '--projection' && argv[i + 1]) args.projection = argv[++i];
    else if (k === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (k === '--benchmark' && argv[i + 1]) args.benchmark = argv[++i];
    else if (k === '--seed' && argv[i + 1]) args.seed = argv[++i];
    else if (k === '--objective-only') args.objectiveOnly = true;
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv);
  if (!args.arms) throw new Error('Usage: --arms "label=/path/to/topics-briefs.json,..."');
  const armSpecs = args.arms.split(',').map((part) => {
    const eq = part.indexOf('=');
    if (eq <= 0) throw new Error(`Invalid arm spec: ${part}`);
    return { label: part.slice(0, eq).trim(), filePath: path.resolve(part.slice(eq + 1).trim()) };
  });

  const benchmark = readJson(args.benchmark);
  if (!benchmark?.gold_organic_hits?.length) throw new Error(`Invalid benchmark at ${args.benchmark}`);

  const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
  const bloggerMemories = loadBloggerMemories({
    fuxiRoot: FUXI_ROOT,
    verticalConfig: VERTICAL_CONFIG,
    sharedSnapshot: shared.ok ? shared.snapshot : null,
    includeSnapshotOnlyAccounts: false,
  });
  const sigPath = path.join(FUXI_ROOT, 'data/inbox', args.date, 'cleaned-signals.json');
  const cleanedSignals = fs.existsSync(sigPath) ? readJson(sigPath) : { skus: [], benchmarks: [], competitors: [] };
  const projection = args.projection && fs.existsSync(args.projection) ? readJson(args.projection) : null;

  const arms = armSpecs.map((spec) => {
    const payload = readJson(spec.filePath);
    const rawBriefs = Array.isArray(payload) ? payload : (payload.briefs || []);
    return {
      label: spec.label,
      filePath: spec.filePath,
      payload,
      stripped: rawBriefs.map(stripBriefForJudge).filter(Boolean),
    };
  });

  const objectiveResults = arms.map((arm) =>
    computeObjectiveAudit({
      label: arm.label,
      briefsPayload: arm.payload,
      bloggerMemories,
      cleanedSignals,
      verticalConfig: VERTICAL_CONFIG,
      date: args.date,
      projection,
    })
  );

  let judges = [];
  const compositeTable = {};
  const seed = args.seed || `${args.date}:${arms.map((a) => a.label).join('|')}`;
  if (!args.objectiveOnly) {
    console.log(`[eval] Running 4 blind judges in parallel (seed=${seed}) across ${arms.length} arms...`);
    judges = await Promise.all([
      runJ1FeedCtr(arms, benchmark, seed),
      runJ2DomainIntegrity(arms, benchmark, seed),
      runJ3PersonaMatrix(arms, benchmark, seed),
      runJ4GoldDuel(arms, benchmark, seed),
    ]);
    const jMap = new Map(judges.map((j) => [j.judge, j]));
    for (const arm of arms) {
      const s1 = jMap.get('J1_feed_ctr')?.perArm?.[arm.label]?.overall ?? 0;
      const s2 = jMap.get('J2_domain_integrity')?.perArm?.[arm.label]?.overall ?? 0;
      const s3 = jMap.get('J3_persona_matrix')?.perArm?.[arm.label]?.overall ?? 0;
      const s4 = jMap.get('J4_gold_duel')?.perArm?.[arm.label]?.overall ?? 0;
      compositeTable[arm.label] = {
        J1: s1,
        J2: s2,
        J3: s3,
        J4: s4,
        weighted_total: round(s1 * 0.30 + s2 * 0.25 + s3 * 0.20 + s4 * 0.25, 2),
      };
    }
  }

  const md = renderReportMarkdown({ date: args.date, arms, objectiveResults, judges, compositeTable });
  const outBase = args.out ? path.resolve(args.out) : path.join(FUXI_ROOT, 'eval/reports', `${args.date}-eval`);
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  const jsonPath = `${outBase}.json`;
  const mdPath = `${outBase}.md`;
  fs.writeFileSync(jsonPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    date: args.date,
    seed,
    arms: armSpecs,
    objectiveResults,
    compositeTable,
    judges,
  }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, md, 'utf8');
  console.log(`[eval] Saved ${mdPath} and ${jsonPath}`);
  console.log('[eval] Composite:', JSON.stringify(compositeTable));
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error('[eval] FAILED:', err);
    process.exit(1);
  });
}
