/**
 * 24h Beauty/Skincare Huitun Scout Daemon (`src/catalog/scout-daemon.mjs`).
 *
 * Responsibilities (Library 1 maintenance — completely decoupled from fast morning harvest):
 *   1. Yield pause during `06:55 ~ 07:50` Asia/Shanghai (zero contention with morning harvest/run-daily).
 *   2. Auth-alert pause & automatic resume when `.secrets/huitun-storage-state.json` is refreshed.
 *   3. 4-stage weighted cycle:
 *        discovery -> pricing -> tiered enrich + lifecycle (eviction/revival) -> atomic flush.
 *   4. `runUrgentEnrich` fast-path invoked by morning `fuxi-ops.sh` for newly spiked SKUs.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  BRAND_LINE_SEEDS,
  DISCOVERY_NOTE_STEMS,
  FACE_CORE_RADAR_CATS,
  RE_VERSION_CONTROVERSY,
  SKINCARE_HOTWORD_TAG_ID,
  detectHasAcid,
  inferMechanismDomains,
  isKnownSkincareBrand,
} from './skincare-taxonomy.mjs';
import { resolveSkuPrice } from './pricing-oracle.mjs';
import { extractSkincareActionCandidates, extractSkincareSkuCandidates } from './entity-extractor.mjs';
import {
  REFRESH_INTERVAL_MS,
  canAdmitActionToMaster,
  canAdmitSkuToMaster,
  evaluateActionLifecycle,
  evaluateSkuLifecycle,
} from './lifecycle-engine.mjs';
import {
  loadActionMaster,
  loadDiscoveryStaging,
  loadPriceOverrides,
  loadScoutState,
  loadSkuMaster,
  saveActionMaster,
  saveDiscoveryStaging,
  saveScoutState,
  saveSkuMaster,
} from './catalog-store.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';
import {
  HuitunAuthError,
  createHuitunApiClient,
  formatShanghaiDate,
  getShanghaiHourMinute,
  writeAuthAlert,
} from '../harvester/huitun-api-client.mjs';
import { VERTICAL_CONFIG } from '../../verticals/skincare-image-text/config.mjs';
import { readJson } from '../lib/csv.mjs';

const RE_AD_CALLOUT = /广子|广告|恰饭|水军|太假|接广|商单|软广|全是托|刷评|买粉|推广费/;
const RE_QUESTION_LINE = /[?？]|怎么选|能不能|会不会|值不值|适合|区别|新版|旧版|平替|真假|搓泥|闷痘/;

export function isInMorningYieldWindow(now = new Date()) {
  const { hour, minute } = getShanghaiHourMinute(now);
  const mins = hour * 60 + minute;
  // 06:55 (415) <= t < 07:50 (470)
  return mins >= 415 && mins < 470;
}

function shouldPauseForAuth(fuxiRoot) {
  const alertPath = path.join(fuxiRoot, 'data/harvester/auth-alert.json');
  const statePath = path.join(fuxiRoot, '.secrets/huitun-storage-state.json');
  if (!fs.existsSync(statePath)) return { paused: true, reason: 'missing_storage_state' };
  if (!fs.existsSync(alertPath)) return { paused: false, reason: null };
  const alertMtime = fs.statSync(alertPath).mtimeMs;
  const stateMtime = fs.statSync(statePath).mtimeMs;
  if (stateMtime > alertMtime) {
    // Cookie file was refreshed after alert -> clear stale alert and resume
    try { fs.unlinkSync(alertPath); } catch {}
    return { paused: false, reason: 'cleared_after_state_refresh' };
  }
  return { paused: true, reason: 'auth_alert_active' };
}

function isCommercialNote(n) {
  const coop = String(n?.cooperateBind ?? '').trim();
  return Boolean(
    n?.isAd === true || n?.isAd === 1 || n?.isAd === '1' ||
    n?.advert === true || n?.advert === 1 ||
    n?.businessNote === true ||
    (coop && coop !== '0' && coop.toLowerCase() !== 'false')
  );
}

const POPULAR_SHORT_ROOTS = [
  '双萃', 'SOD蜜', '粉胶', '金胶', '果酸水', '水杨酸', '小金瓶', '抗氧1号',
  '大白罐', '山茶花洁面', '黑绷带', '白绷带', '极光水', '小黑瓶', '小棕瓶',
  '小灯泡', '智妍', '白泥', '双抗', '源力', '红宝石', '小蜜罐', '超红瓶',
  '小白瓶', '紫熨斗', '色修', '特护霜', '高保湿', '安白瓶', 'DUO+M',
];

export function buildSkuSearchQueryChain(sku = {}) {
  const brand = String(sku?.brand || '').trim();
  const shortBrand = brand
    .replace(/^伊丽莎白/, '')
    .replace(/^HR(?=赫莲娜)/i, '')
    .replace(/\s+/g, '')
    .trim() || brand;
  const rawName = String(sku?.canonical_name || sku?.product_name || '').trim();
  const queries = [];
  const push = (q) => {
    const cleaned = String(q || '').replace(/\s+/g, ' ').trim();
    if (cleaned.length >= 2 && !queries.includes(cleaned)) queries.push(cleaned);
  };

  // 1. Parenthetical nickname first (e.g. 黑绷带, 大白罐, 极光水, 色修)
  const parenMatch = rawName.match(/[（(]([^）)]+)[）)]/);
  if (parenMatch && parenMatch[1]) {
    const nick = parenMatch[1].replace(/（|）|\(|\)/g, '').trim();
    if (nick.length >= 2 && nick.length <= 8 && !/旧版|新版|代|升级/.test(nick)) {
      push(`${brand} ${nick}`);
    }
  }

  // 2. Popular short product root (e.g. 娇韵诗 双萃, 雅顿 粉胶, 宝拉珍选 水杨酸, HFP 果酸水)
  for (const root of POPULAR_SHORT_ROOTS) {
    if (rawName.includes(root)) {
      push(`${shortBrand} ${root}`);
      break;
    }
  }

  // 3. Strip parentheticals, SPF/PA tokens, and decimal versions cleanly (NEVER slice mid-token like SPF5!)
  const stripped = rawName
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/\bSPF\s*\d*\+*/gi, '')
    .replace(/\bPA\s*\+*/gi, '')
    .replace(/\b\d+\.\d+\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (stripped) {
    // Marketing-stripped concise stem (e.g. 宝拉珍选 2%水杨酸焕采精华液 -> 宝拉珍选 水杨酸)
    const concise = stripped
      .replace(/(?:焕活|修护|舒缓|净润|保湿|滋养|经典|夜间|多效|时空|焕采|精粹|氨基酸|润浸|舒敏|超分子|调理|美白|淡斑|抗皱|紧致|2%|3%|5%)/g, '')
      .replace(/(?:爽肤水|精华液|精华露|晚霜|日霜|乳霜|乳液|防晒乳|面膜|面霜|洁面乳|洗面奶|洁面)$/g, '')
      .trim();
    if (concise && concise.length >= 2 && concise.length <= 8) {
      push(`${shortBrand} ${concise}`);
    }
    push(`${brand} ${stripped}`);
    // 4. Shorter stem stripping trailing generic category words
    const shorter = stripped
      .replace(/(?:美白精华液|净肤面膜|滋润乳液|防晒乳|精华液|精华露|双重调理乳|双重精华水|修护舒缓晚霜|修护舒缓日霜|保湿滋养乳霜|保湿霜|乳霜|精华|面霜)$/g, '')
      .trim();
    if (shorter && shorter.length >= 2 && shorter !== stripped) {
      push(`${shortBrand} ${shorter}`);
    }
  }

  // 5. Known alias fallback if present
  for (const al of sku?.aliases || []) {
    const s = String(al || '').trim();
    if (s.length >= 2 && s.length <= 12 && !/SPF|PA\+/i.test(s) && !s.includes('（')) {
      push(s.includes(brand) ? s : `${shortBrand} ${s}`);
    }
  }

  if (queries.length === 0 && brand) push(brand);
  return queries.slice(0, 4);
}

export function cleanShortProductQuery(brand = '', canonicalName = '') {
  return buildSkuSearchQueryChain({ brand, canonical_name: canonicalName })[0] || `${brand} ${canonicalName}`.trim();
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 1000) / 1000;
}

function isPriceStale(sku, nowMs) {
  if (!sku.price_tier || sku.price_tier === 'unknown') return true;
  if (sku.price_source === 'legacy_csv_seed') return true;
  if (!sku.price_checked_at) return true;
  return (nowMs - Date.parse(sku.price_checked_at)) > 30 * 24 * 3600 * 1000;
}

function isRefreshDue(record, nowMs) {
  if (record.status === 'blacklisted' || record.status === 'blocked') return false;
  if (record.status === 'retired') return false;
  if (!record.last_refreshed_at) return true;
  const last = Date.parse(record.last_refreshed_at);
  if (!Number.isFinite(last)) return true;
  const interval = record.status === 'observed'
    ? 24 * 3600 * 1000
    : (REFRESH_INTERVAL_MS[record.refresh_tier] || REFRESH_INTERVAL_MS.A);
  return (nowMs - last) >= interval;
}

function sortByEnrichPriority(records, nowMs) {
  const rank = (r) => {
    if (r.status === 'observed' && !r.last_refreshed_at) return 0;
    if (r.status === 'observed') return 1;
    if (r.refresh_tier === 'S') return 2;
    if (r.refresh_tier === 'A') return 3;
    return 4;
  };
  return [...records]
    .filter((r) => isRefreshDue(r, nowMs))
    .sort((a, b) => rank(a) - rank(b) || (Date.parse(a.last_refreshed_at || '1970-01-01') - Date.parse(b.last_refreshed_at || '1970-01-01')));
}

async function computeNoteMetricsAndAmmo(client, list = [], { maxCommentNotes = 3, isAction = false } = {}) {
  const totalNotes = list.length;
  const commercialNotes = list.filter((n) => isCommercialNote(n));
  const organicNotes = list.filter((n) => !isCommercialNote(n));
  const paidRate = totalNotes > 0 ? Math.round((commercialNotes.length / totalNotes) * 1000) / 1000 : null;
  const slrs = organicNotes
    .map((n) => {
      const l = Number(n.like || 0);
      return l > 0 ? Math.round(((Number(n.coll || 0)) / l) * 1000) / 1000 : null;
    })
    .filter((x) => x !== null);
  const lowfanHits500 = organicNotes.filter((n) => Number(n.fans || 0) < 10000 && Number(n.like || 0) >= 500).length;

  const counter = {};
  const versionHits = new Set();
  const questionSnippets = [];
  const noteTexts = [];
  let notesWithHw = 0;

  for (const n of organicNotes.slice(0, 8)) {
    const t = `${n.title || ''} ${n.desc || ''}`.trim();
    if (t) noteTexts.push(t);
    const verMatches = t.match(new RegExp(RE_VERSION_CONTROVERSY.source, 'gi'));
    if (verMatches) verMatches.forEach((m) => versionHits.add(m));
    if (RE_QUESTION_LINE.test(n.title || '') && questionSnippets.length < 4) {
      questionSnippets.push(String(n.title || '').trim().slice(0, 50));
    }
  }

  for (const n of organicNotes.slice(0, 6)) {
    if (!n.noteId || notesWithHw >= maxCommentNotes) continue;
    const res = await client.getCommentHotwords(String(n.noteId));
    const wc = res?.data?.wordCounter;
    if (wc && typeof wc === 'object' && Object.keys(wc).length > 0) {
      notesWithHw++;
      for (const [w, c] of Object.entries(wc)) {
        if (!w || w.length < 2) continue;
        if (RE_AD_CALLOUT.test(w)) continue;
        counter[w] = (counter[w] || 0) + (Number(c) || 1);
      }
    }
  }

  const topWords = Object.entries(counter)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([w]) => w);

  const topBenchmarkRefs = organicNotes
    .sort((a, b) => (Number(b.like || 0)) - (Number(a.like || 0)))
    .slice(0, 3)
    .map((n) => ({
      ev_id: `HT-${n.noteId || 'na'}`,
      title: String(n.title || '').trim().slice(0, 56),
      note_url: '',
      likes: Number(n.like || 0),
      slr: Number(n.like || 0) > 0 ? Math.round(((Number(n.coll || 0)) / Number(n.like || 0)) * 1000) / 1000 : null,
    }));

  const hasVerified = notesWithHw >= 2 || (isAction && notesWithHw >= 1 && topWords.length >= 4);
  return {
    paidRate,
    medianSlr: median(slrs),
    lowfanHits500,
    organicSampleCount: organicNotes.length,
    notesWithHw,
    topWords,
    versionHits: [...versionHits].slice(0, 6),
    questionSnippets,
    noteTexts,
    topBenchmarkRefs,
    hasVerified,
  };
}

function upsertAdmittedSku(skuMap, cand, overrides, nowIso) {
  const existing = cand.matched_existing_sku_id ? skuMap.get(cand.matched_existing_sku_id) : skuMap.get(cand.sku_id);
  if (existing) {
    // Revive dormant/retired SKU on strong organic spike
    if (['retired', 'cooling', 'cooling_seasonal'].includes(existing.status) && (cand.max_organic_likes >= 500 || cand.mentions >= 5)) {
      skuMap.set(existing.sku_id, evaluateSkuLifecycle(existing, { fresh_spike: true, max_organic_likes: cand.max_organic_likes }, { nowIso }));
      return 'revived';
    }
    return 'existing';
  }
  const check = canAdmitSkuToMaster(cand, {
    blacklistedIds: overrides.blacklisted_skus || [],
    blacklistedBrands: overrides.blacklisted_brands || [],
  });
  if (!check.admit) return 'rejected';

  const priceInfo = resolveSkuPrice({
    brand: cand.brand,
    productName: cand.canonical_name,
    category: cand.category_l2,
    goodsItems: cand.seed_goods_item ? [cand.seed_goods_item] : [],
    nowIso,
  });

  skuMap.set(cand.sku_id, {
    sku_id: cand.sku_id,
    brand: cand.brand,
    canonical_name: cand.canonical_name,
    aliases: cand.aliases || [`${cand.brand}${cand.canonical_name}`],
    track_id: 'skincare',
    category_l2: cand.category_l2 || '其他护肤',
    huitun_cat_id: null,
    price_cny: priceInfo.price_cny,
    price_range: priceInfo.price_range,
    price_tier: priceInfo.price_tier,
    price_source: priceInfo.price_source,
    price_confidence: priceInfo.price_confidence,
    price_checked_at: cand.seed_goods_item ? priceInfo.price_checked_at : null,
    matched_shop: priceInfo.matched_shop,
    key_ingredients: [],
    has_acid: Boolean(cand.has_acid),
    mechanism_domains: cand.mechanism_domains || inferMechanismDomains(`${cand.brand} ${cand.canonical_name}`),
    skin_type_fit: [],
    seasonality: cand.seasonality || 'all_year',
    metrics_30d: {
      note_count: 0,
      organic_note_count: 0,
      paid_rate: null,
      median_slr: null,
      lowfan_hits_500: cand.max_organic_likes >= 500 ? 1 : 0,
      notes_7d: 0,
      heat_trend_7d_vs_30d: null,
    },
    evidence_tier: 'empty',
    verified_pain_points: [],
    version_controversy: [],
    real_buying_questions: [],
    top_benchmark_refs: cand.note_refs || [],
    status: 'observed',
    refresh_tier: 'S',
    legacy_bootstrap: false,
    legacy_bootstrap_until: null,
    discovered_from: cand.discovered_from || 'viral_note',
    first_seen_at: nowIso,
    last_refreshed_at: null,
    low_heat_streak: 0,
    status_reason: 'discovered_observed',
  });
  return 'added';
}

function upsertAdmittedAction(actMap, cand, nowIso) {
  if (cand.matched_existing_action_id && actMap.has(cand.matched_existing_action_id)) {
    const existing = actMap.get(cand.matched_existing_action_id);
    if (['retired', 'cooling'].includes(existing.status) && cand.max_organic_likes >= 500) {
      actMap.set(existing.action_id, evaluateActionLifecycle(existing, { fresh_spike: true, max_organic_likes: cand.max_organic_likes }, { nowIso }));
      return 'revived';
    }
    return 'existing';
  }
  if (actMap.has(cand.action_id)) return 'existing';
  const check = canAdmitActionToMaster(cand);
  if (!check.admit) return 'rejected';
  actMap.set(cand.action_id, {
    action_id: cand.action_id,
    canonical_name: cand.canonical_name,
    aliases: cand.aliases || [cand.canonical_name],
    track_id: 'skincare',
    action_type: cand.action_type || 'hands_on_technique',
    visual_demo_mode: cand.visual_demo_mode || 'pure_chart_text_ok',
    no_face_reframe_allowed: cand.no_face_reframe_allowed !== false,
    recommended_stance_bias: cand.recommended_stance_bias || 'tutorial_preferred',
    mechanism_domains: cand.mechanism_domains || ['barrier_repair'],
    target_skin_concerns: cand.target_skin_concerns || [],
    involves_acid_or_exfoliation: Boolean(cand.involves_acid_or_exfoliation),
    compliance_risk: cand.compliance_risk || 'low',
    compliance_guardrail: cand.compliance_guardrail || '聚焦居家日常护肤安全边界，禁作医疗承诺',
    sku_binding_mode: cand.sku_binding_mode || 'optional_companion',
    companion_categories: cand.companion_categories || [],
    search_queries: cand.search_queries || [cand.canonical_name],
    metrics_30d: {
      note_count: 0,
      organic_note_count: 0,
      paid_rate: null,
      median_slr: null,
      lowfan_hits_500: cand.max_organic_likes >= 500 ? 1 : 0,
    },
    evidence_tier: 'empty',
    verified_misconceptions: [],
    real_reader_questions: [],
    top_benchmark_refs: cand.note_refs || [],
    status: 'observed',
    refresh_tier: 'S',
    low_heat_streak: 0,
    first_seen_at: nowIso,
    last_refreshed_at: null,
    status_reason: 'discovered_observed',
  });
  return 'added';
}

function mergeNotesDedup(primary = [], secondary = []) {
  const seen = new Set();
  const out = [];
  for (const n of [...primary, ...secondary]) {
    const id = String(n?.noteId || '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    out.push(n);
  }
  return out;
}

async function fetchNotesWithOrganicBackfill(client, keyword, { days = 30, pageSize = 20 } = {}) {
  const res = await client.searchNotes({ keyword, days, sort: '1', page: 1, pageSize });
  const primaryList = res?.data?.list && Array.isArray(res.data.list) ? res.data.list : [];
  const total30 = Number(res?.data?.total || primaryList.length || 0);
  const primaryPaid = primaryList.length > 0
    ? primaryList.filter((n) => isCommercialNote(n)).length / primaryList.length
    : 0;
  let merged = primaryList;
  if (total30 >= 40 && primaryPaid >= 0.65) {
    // One secondary fetch from sort=6 (newest) to capture fresh organic posts buried beneath sort=1 sponsored top-20
    const secRes = await client.searchNotes({ keyword, days, sort: '6', page: 1, pageSize });
    const secList = secRes?.data?.list && Array.isArray(secRes.data.list) ? secRes.data.list : [];
    merged = mergeNotesDedup(primaryList, secList);
  }
  return { list: merged, total30 };
}

async function enrichSingleSku(client, sku, overrides, nowIso, { maxCommentNotes = 3, forceReprice = false, skipStreakUpdate = false } = {}) {
  const queryChain = buildSkuSearchQueryChain(sku);
  let winningQuery = queryChain[0] || `${sku.brand} ${sku.canonical_name}`;
  let bestList = [];
  let bestTotal30 = 0;
  for (const q of queryChain) {
    const { list, total30 } = await fetchNotesWithOrganicBackfill(client, q, { days: 30, pageSize: 20 });
    if (total30 > bestTotal30 || (total30 === bestTotal30 && list.length > bestList.length)) {
      bestTotal30 = total30;
      bestList = list;
      winningQuery = q;
    }
    if (total30 >= 20) break;
  }
  const list = bestList;
  const total30 = bestTotal30;
  const stats = await computeNoteMetricsAndAmmo(client, list, { maxCommentNotes, isAction: false });

  // Refresh price if stale or forced (uses goods/search + L2 noteTexts fallback)
  let nextSku = { ...sku };
  if (forceReprice || isPriceStale(nextSku, Date.parse(nowIso))) {
    const gRes = await client.searchGoods({ keyword: winningQuery, page: 1, pageSize: 10 });
    let gList = gRes?.data?.list && Array.isArray(gRes.data.list) ? gRes.data.list : [];
    if (gList.length < 3 && queryChain.length > 1) {
      const altQ = queryChain.find((x) => x !== winningQuery);
      if (altQ) {
        const gRes2 = await client.searchGoods({ keyword: altQ, page: 1, pageSize: 10 });
        gList = [...gList, ...(Array.isArray(gRes2?.data?.list) ? gRes2.data.list : [])];
      }
    }
    const priceInfo = resolveSkuPrice({
      brand: nextSku.brand,
      productName: nextSku.canonical_name,
      category: nextSku.category_l2,
      goodsItems: gList,
      noteTexts: stats.noteTexts,
      existingOverride: (overrides.overrides || {})[nextSku.sku_id] || null,
      existingTier: nextSku.price_tier !== 'unknown' ? nextSku.price_tier : '',
      nowIso,
    });
    nextSku = {
      ...nextSku,
      price_cny: priceInfo.price_cny,
      price_range: priceInfo.price_range,
      price_tier: priceInfo.price_tier,
      price_source: priceInfo.price_source,
      price_confidence: priceInfo.price_confidence,
      matched_shop: priceInfo.matched_shop,
      price_checked_at: priceInfo.price_checked_at,
    };
  }

  // NEVER downgrade rich verified_real painpoints if Huitun returns empty on this pass!
  const hadVerified = nextSku.evidence_tier === 'verified_real' && (nextSku.verified_pain_points?.length || 0) > 0;
  if (stats.hasVerified && stats.topWords.length > 0) {
    const hwLine = `【灰豚实采·${stats.notesWithHw}篇】${stats.topWords.join('、')}`;
    if (!hadVerified) {
      nextSku.evidence_tier = 'verified_real';
      nextSku.verified_pain_points = [hwLine];
    } else if (!nextSku.verified_pain_points.some((p) => p.includes('【灰豚实采'))) {
      nextSku.verified_pain_points = [nextSku.verified_pain_points[0], hwLine].slice(0, 3);
    }
    if (stats.questionSnippets.length > 0 && (nextSku.real_buying_questions?.length || 0) === 0) {
      nextSku.real_buying_questions = stats.questionSnippets;
    }
  }
  if (stats.versionHits.length > 0) {
    const vLine = `【灰豚实采】版本关键词：${stats.versionHits.join('/')}`;
    if (!nextSku.version_controversy?.some((v) => v.includes('版本关键词'))) {
      nextSku.version_controversy = [...(nextSku.version_controversy || []), vLine].slice(0, 3);
    }
  }
  if (stats.topBenchmarkRefs.length > 0) {
    nextSku.top_benchmark_refs = stats.topBenchmarkRefs;
  }

  // Estimate organic note count proportionally from list commercial share
  const estOrganic30 = stats.paidRate !== null
    ? Math.round(total30 * Math.max(0, 1 - stats.paidRate))
    : total30;
  const recent7dCutoff = Date.now() - 7 * 24 * 3600 * 1000;
  const notes7d = list.filter((n) => {
    const ts = Date.parse(String(n.publishTime || n.ts || n.date || ''));
    return Number.isFinite(ts) && ts >= recent7dCutoff;
  }).length;
  const trendRatio = total30 > 0 ? Math.round(((notes7d / 7) / (Math.max(1, list.length) / 30)) * 100) / 100 : null;

  nextSku.has_acid = Boolean(nextSku.has_acid || detectHasAcid(`${nextSku.brand} ${nextSku.canonical_name} ${stats.topWords.join(' ')}`));
  if (!nextSku.mechanism_domains?.length) {
    nextSku.mechanism_domains = inferMechanismDomains(`${nextSku.brand} ${nextSku.canonical_name} ${stats.topWords.join(' ')}`);
  }

  return evaluateSkuLifecycle(nextSku, {
    note_count: total30,
    organic_note_count: estOrganic30,
    organic_sample_count: stats.organicSampleCount,
    paid_rate: stats.paidRate,
    median_slr: stats.medianSlr,
    lowfan_hits_500: stats.lowfanHits500,
    notes_7d: notes7d,
    heat_trend_7d_vs_30d: notes7d > 0 ? trendRatio : null,
    skip_streak_update: skipStreakUpdate,
  }, { nowIso });
}

async function enrichSingleAction(client, act, nowIso, { maxCommentNotes = 3 } = {}) {
  const q = (act.search_queries && act.search_queries[0]) || act.canonical_name;
  const { list, total30 } = await fetchNotesWithOrganicBackfill(client, q, { days: 30, pageSize: 20 });
  const stats = await computeNoteMetricsAndAmmo(client, list, { maxCommentNotes, isAction: true });

  const nextAct = { ...act };
  const hadAmmo = nextAct.evidence_tier === 'verified_real' && (nextAct.verified_misconceptions?.length || 0) > 0;
  if (stats.hasVerified && stats.topWords.length > 0) {
    const hwLine = `【灰豚实采·${stats.notesWithHw}篇】${stats.topWords.join('、')}`;
    if (!hadAmmo) {
      nextAct.evidence_tier = 'verified_real';
      nextAct.verified_misconceptions = [hwLine];
    }
    if (stats.questionSnippets.length > 0 && (nextAct.real_reader_questions?.length || 0) === 0) {
      nextAct.real_reader_questions = stats.questionSnippets;
    }
  }
  if (stats.topBenchmarkRefs.length > 0) nextAct.top_benchmark_refs = stats.topBenchmarkRefs;

  const estOrganic30 = stats.paidRate !== null
    ? Math.round(total30 * Math.max(0, 1 - stats.paidRate))
    : total30;

  return evaluateActionLifecycle(nextAct, {
    note_count: total30,
    organic_note_count: estOrganic30,
    organic_sample_count: stats.organicSampleCount,
    paid_rate: stats.paidRate,
    median_slr: stats.medianSlr,
    lowfan_hits_500: stats.lowfanHits500,
  }, { nowIso });
}

export function computeAdaptiveQuota({
  masterSkuCount = 0,
  maxRequests = 40,
  stalePriceCount = 0,
  dueSkuCount = 0,
  dueActionCount = 0,
} = {}) {
  const mode = masterSkuCount < 800 ? 'cold_start' : 'steady_state';
  const baseDiscovery = mode === 'cold_start'
    ? Math.floor(maxRequests * 0.55)
    : Math.floor(maxRequests * 0.20);
  const targetMaint = Math.max(0, maxRequests - baseDiscovery);

  // Action anti-starvation: reserve slots for due actions before SKUs
  const actionBudgetCap = Math.max(3, Math.floor(targetMaint * 0.45));
  let actionSlots = dueActionCount > 0
    ? Math.min(dueActionCount, Math.min(2, Math.floor(actionBudgetCap / 3)))
    : 0;
  let actionReqs = actionSlots * 3;

  let priceCap = mode === 'cold_start' ? 4 : 6;
  let priceSlots = Math.min(stalePriceCount, priceCap, Math.max(0, targetMaint - actionReqs));
  // Ensure small budgets (e.g. maxRequests=16) still make progress on price + action + 1 sku
  if (dueSkuCount > 0 && targetMaint >= 4 && (targetMaint - actionReqs - priceSlots) < 4) {
    if (priceSlots > 1) priceSlots = 1;
    if (actionSlots > 1 && (targetMaint - actionReqs - priceSlots) < 4) {
      actionSlots = 1;
      actionReqs = 3;
    }
  }
  const remForSkus = Math.max(0, targetMaint - actionReqs - priceSlots);
  const skuSlots = Math.min(dueSkuCount, Math.floor(remForSkus / 4));
  const actualMaintNeed = priceSlots + actionReqs + skuSlots * 4;
  const rolloverToDiscovery = Math.max(0, targetMaint - actualMaintNeed);

  return {
    mode,
    discoveryBudget: baseDiscovery + rolloverToDiscovery,
    priceSlots,
    actionSlots,
    skuSlots,
    targetMaint,
  };
}

export function mergeWithDiscoveryStaging(
  stagingDoc = { schema_version: '1.0', updatedAt: null, skus: {}, actions: {} },
  {
    skuCandidates = [],
    actionCandidates = [],
    overrides = {},
    nowIso = new Date().toISOString(),
    ttlHours = 72,
    maxStagingEntries = 600,
  } = {}
) {
  const cutoffMs = Date.parse(nowIso) - ttlHours * 3600 * 1000;
  const nextSkus = {};
  for (const [k, v] of Object.entries(stagingDoc?.skus || {})) {
    const ts = Date.parse(v?.last_seen_at || '');
    if (Number.isFinite(ts) && ts >= cutoffMs) nextSkus[k] = v;
  }
  const nextActions = {};
  for (const [k, v] of Object.entries(stagingDoc?.actions || {})) {
    const ts = Date.parse(v?.last_seen_at || '');
    if (Number.isFinite(ts) && ts >= cutoffMs) nextActions[k] = v;
  }

  const readySkus = [];
  const readyActions = [];
  let promotedSkuFromStaging = 0;
  let promotedActionFromStaging = 0;

  for (const cand of skuCandidates) {
    if (cand.matched_existing_sku_id) {
      readySkus.push(cand);
      continue;
    }
    const key = `${normalizeZhText(cand.brand)}::${normalizeZhText(cand.canonical_name)}`;
    const prev = nextSkus[key];
    const merged = prev
      ? {
          ...cand,
          mentions: Number(prev.mentions || 0) + Number(cand.mentions || 1),
          max_organic_likes: Math.max(Number(prev.max_organic_likes || 0), Number(cand.max_organic_likes || 0)),
          channels: [...new Set([...(prev.channels || []), ...(cand.channels || [])])],
          note_refs: [...(prev.note_refs || []), ...(cand.note_refs || [])].slice(0, 5),
          from_goods_radar_verified: Boolean(prev.from_goods_radar_verified || cand.from_goods_radar_verified),
          first_seen_at: prev.first_seen_at || nowIso,
          last_seen_at: nowIso,
        }
      : {
          ...cand,
          first_seen_at: nowIso,
          last_seen_at: nowIso,
        };

    const check = canAdmitSkuToMaster(merged, {
      blacklistedIds: overrides.blacklisted_skus || [],
      blacklistedBrands: overrides.blacklisted_brands || [],
    });
    if (check.admit) {
      delete nextSkus[key];
      readySkus.push({ ...merged, promoted_from_staging: Boolean(prev) });
      if (prev) promotedSkuFromStaging++;
    } else if (check.reason === 'weak_existence_signal') {
      nextSkus[key] = merged;
    }
  }

  for (const cand of actionCandidates) {
    if (cand.matched_existing_action_id) {
      readyActions.push(cand);
      continue;
    }
    const key = normalizeZhText(cand.canonical_name);
    const prev = nextActions[key];
    const merged = prev
      ? {
          ...cand,
          notes_30d: Number(prev.notes_30d || 0) + Number(cand.notes_30d || 1),
          max_organic_likes: Math.max(Number(prev.max_organic_likes || 0), Number(cand.max_organic_likes || 0)),
          note_refs: [...(prev.note_refs || []), ...(cand.note_refs || [])].slice(0, 5),
          first_seen_at: prev.first_seen_at || nowIso,
          last_seen_at: nowIso,
        }
      : {
          ...cand,
          first_seen_at: nowIso,
          last_seen_at: nowIso,
        };
    const check = canAdmitActionToMaster(merged);
    if (check.admit || merged.notes_30d >= 2 || merged.max_organic_likes >= 500) {
      // Final safety check rejects medical/non-skincare even if mentions >= 2
      if (check.reason === 'medical_or_non_skincare') {
        delete nextActions[key];
        continue;
      }
      delete nextActions[key];
      readyActions.push({ ...merged, notes_30d: Math.max(merged.notes_30d, 3), promoted_from_staging: Boolean(prev) });
      if (prev) promotedActionFromStaging++;
    } else if (check.reason === 'weak_action_demand') {
      nextActions[key] = merged;
    }
  }

  const trimMap = (obj) => {
    const entries = Object.entries(obj);
    if (entries.length <= maxStagingEntries) return obj;
    entries.sort((a, b) => (Number(b[1].mentions || b[1].notes_30d || 0) - Number(a[1].mentions || a[1].notes_30d || 0)) || String(b[1].last_seen_at).localeCompare(String(a[1].last_seen_at)));
    return Object.fromEntries(entries.slice(0, maxStagingEntries));
  };

  return {
    stagingDoc: {
      schema_version: '1.0',
      updatedAt: nowIso,
      skus: trimMap(nextSkus),
      actions: trimMap(nextActions),
    },
    readySkus,
    readyActions,
    promotedSkuFromStaging,
    promotedActionFromStaging,
  };
}

export async function runScoutCycle({
  fuxiRoot,
  client = null,
  phase = 'all',
  maxRequests = 40,
  discoveryOnly = false,
  log = console.log,
} = {}) {
  const apiClient = client || createHuitunApiClient({ fuxiRoot });
  const overrides = loadPriceOverrides(fuxiRoot);
  const skuDoc = loadSkuMaster(fuxiRoot);
  const actDoc = loadActionMaster(fuxiRoot);
  let stagingDoc = loadDiscoveryStaging(fuxiRoot);
  const state = loadScoutState(fuxiRoot);
  const todayKey = formatShanghaiDate();
  if (state.dayKey !== todayKey) {
    state.dayKey = todayKey;
    state.requestsToday = 0;
  }

  const skuMap = new Map((skuDoc.records || []).map((r) => [r.sku_id, r]));
  const actMap = new Map((actDoc.records || []).map((r) => [r.action_id, r]));
  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const startReqs = apiClient.getStats().requestCount;
  const remaining = () => Math.max(0, maxRequests - (apiClient.getStats().requestCount - startReqs));

  const validMasterSkuCount = [...skuMap.values()].filter((r) => r.status !== 'blacklisted').length;
  const staleList = [...skuMap.values()]
    .filter((s) => !['retired', 'blacklisted'].includes(s.status) && isPriceStale(s, nowMs))
    .sort((a, b) => (a.status === 'observed' ? -1 : 1) - (b.status === 'observed' ? -1 : 1) || (a.refresh_tier === 'S' ? -1 : 1));
  const dueSkus = sortByEnrichPriority([...skuMap.values()], nowMs);
  const dueActions = sortByEnrichPriority([...actMap.values()], nowMs);

  const quota = phase === 'discovery'
    ? { mode: validMasterSkuCount < 800 ? 'cold_start' : 'steady_state', discoveryBudget: maxRequests, priceSlots: 0, actionSlots: 0, skuSlots: 0, targetMaint: 0 }
    : computeAdaptiveQuota({
        masterSkuCount: validMasterSkuCount,
        maxRequests,
        stalePriceCount: staleList.length,
        dueSkuCount: dueSkus.length,
        dueActionCount: dueActions.length,
      });

  const summary = {
    startedAt: nowIso,
    phase,
    mode: quota.mode,
    discoveryBudget: quota.discoveryBudget,
    discoveryReqs: 0,
    discoveredSkus: 0,
    revivedSkus: 0,
    discoveredActions: 0,
    promotedFromStaging: 0,
    stagedSkus: 0,
    stagedActions: 0,
    pricedSkus: 0,
    enrichedSkus: 0,
    enrichedActions: 0,
    requestsUsed: 0,
  };

  const flush = () => {
    saveSkuMaster(fuxiRoot, { records: [...skuMap.values()] });
    saveActionMaster(fuxiRoot, { records: [...actMap.values()] });
    saveDiscoveryStaging(fuxiRoot, stagingDoc);
    summary.stagedSkus = Object.keys(stagingDoc.skus || {}).length;
    summary.stagedActions = Object.keys(stagingDoc.actions || {}).length;
    state.requestsToday = (state.requestsToday || 0) + (apiClient.getStats().requestCount - startReqs - summary.requestsUsed);
    summary.requestsUsed = apiClient.getStats().requestCount - startReqs;
    state.lastCycle = { ...summary, finishedAt: new Date().toISOString() };
    saveScoutState(fuxiRoot, state);
  };

  const runDiscoveryPass = async (budget, { includeGoods = true } = {}) => {
    if (budget <= 0 || remaining() <= 0) return;
    const cap = Math.min(budget, remaining());
    const usedBefore = apiClient.getStats().requestCount;
    const hotwordsBatch = [];
    const notesBatch = [];
    const goodsBatch = [];
    const discLeft = () => cap - (apiClient.getStats().requestCount - usedBefore);

    // 1a. Hotwords (rotating 1..16; 2-3 pages when budget allows)
    const hwPages = cap >= 16 ? 3 : cap >= 8 ? 2 : 1;
    for (let i = 0; i < hwPages && discLeft() > 0; i++) {
      const page = ((state.cursors?.hotwordPage || 1) - 1) % 16 + 1;
      const hwRes = await apiClient.getHotwords({ tagId: SKINCARE_HOTWORD_TAG_ID, page, pageSize: 25, sort: '6' });
      const list = hwRes?.data?.list || hwRes?.data?.records || [];
      if (Array.isArray(list)) hotwordsBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), hotwordPage: (page % 16) + 1 };
    }

    // 1b. Skincare note stems (main content-field engine)
    const stemCount = cap >= 20 ? 5 : cap >= 12 ? 3 : cap >= 6 ? 2 : 1;
    for (let i = 0; i < stemCount && discLeft() > 0; i++) {
      const idx = (state.cursors?.stemIdx || 0) % DISCOVERY_NOTE_STEMS.length;
      const stem = DISCOVERY_NOTE_STEMS[idx];
      const nRes = await apiClient.searchNotes({ keyword: stem, days: 30, page: 1, pageSize: 20, sort: '1' });
      const list = nRes?.data?.list || [];
      if (Array.isArray(list)) notesBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), stemIdx: (idx + 1) % DISCOVERY_NOTE_STEMS.length };
    }

    // 1c. Brand-line discovery sweep (systematic hero-SKU coverage)
    const brandCount = cap >= 20 ? 4 : cap >= 12 ? 2 : cap >= 5 ? 1 : 0;
    for (let i = 0; i < brandCount && discLeft() > 0; i++) {
      const bIdx = (state.cursors?.brandIdx || 0) % BRAND_LINE_SEEDS.length;
      const bQuery = BRAND_LINE_SEEDS[bIdx];
      const nRes = await apiClient.searchNotes({ keyword: bQuery, days: 30, page: 1, pageSize: 20, sort: '1' });
      const list = nRes?.data?.list || [];
      if (Array.isArray(list)) notesBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), brandIdx: (bIdx + 1) % BRAND_LINE_SEEDS.length };
    }

    // 1d. Hot notes filtered to skincare domain (1-2 pages)
    const hnPages = cap >= 14 ? 2 : 1;
    for (let i = 0; i < hnPages && discLeft() > 0; i++) {
      const hnPage = ((state.cursors?.hotNotePage || 1) - 1) % 8 + 1;
      const hnRes = await apiClient.getHotNotes({ lastDays: 7, page: hnPage, pageSize: 20 });
      const list = (hnRes?.data?.list || []).filter((n) => VERTICAL_CONFIG.RE_SKINCARE_DOMAIN.test(`${n.title || ''} ${n.brand || ''}`));
      notesBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), hotNotePage: (hnPage % 8) + 1 };
    }

    // 1e. Face-core goods radar (max 1 call per pass — keeps >=90% budget on content field!)
    if (includeGoods && discLeft() > 0) {
      const cIdx = (state.cursors?.goodsCatIdx || 0) % FACE_CORE_RADAR_CATS.length;
      const cat = FACE_CORE_RADAR_CATS[cIdx];
      const gRes = await apiClient.searchGoods({ catIds: String(cat.tagId), page: 1, pageSize: 15, lastDays: '30' });
      const list = gRes?.data?.list || [];
      if (Array.isArray(list)) goodsBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), goodsCatIdx: (cIdx + 1) % FACE_CORE_RADAR_CATS.length };
    }

    // Use remaining discovery budget on additional stems/brand lines
    while (discLeft() > 0) {
      const idx = (state.cursors?.stemIdx || 0) % DISCOVERY_NOTE_STEMS.length;
      const stem = DISCOVERY_NOTE_STEMS[idx];
      const nRes = await apiClient.searchNotes({ keyword: stem, days: 30, page: 1, pageSize: 20, sort: '1' });
      const list = nRes?.data?.list || [];
      if (Array.isArray(list)) notesBatch.push(...list);
      state.cursors = { ...(state.cursors || {}), stemIdx: (idx + 1) % DISCOVERY_NOTE_STEMS.length };
    }

    summary.discoveryReqs += apiClient.getStats().requestCount - usedBefore;

    const skuCands = extractSkincareSkuCandidates({
      notes: notesBatch,
      hotwords: hotwordsBatch,
      goods: goodsBatch,
      existingSkus: [...skuMap.values()],
    });
    const actCands = extractSkincareActionCandidates({
      notes: notesBatch,
      hotwords: hotwordsBatch,
      existingActions: [...actMap.values()],
    });

    const staged = mergeWithDiscoveryStaging(stagingDoc, {
      skuCandidates: skuCands,
      actionCandidates: actCands,
      overrides,
      nowIso: new Date().toISOString(),
    });
    stagingDoc = staged.stagingDoc;
    summary.promotedFromStaging += staged.promotedSkuFromStaging + staged.promotedActionFromStaging;

    for (const c of staged.readySkus) {
      const res = upsertAdmittedSku(skuMap, c, overrides, nowIso);
      if (res === 'added') summary.discoveredSkus++;
      if (res === 'revived') summary.revivedSkus++;
    }
    for (const a of staged.readyActions) {
      const res = upsertAdmittedAction(actMap, a, nowIso);
      if (res === 'added') summary.discoveredActions++;
    }
  };

  try {
    // 1) Primary adaptive discovery pass
    if ((phase === 'all' || phase === 'discovery') && remaining() > 0) {
      await runDiscoveryPass(quota.discoveryBudget, { includeGoods: true });
      flush();
    }

    if (discoveryOnly) return summary;

    // 2) Pricing refresh for stale/unknown SKUs
    if ((phase === 'all' || phase === 'pricing') && remaining() > 0) {
      const maxPriceItems = phase === 'pricing' ? remaining() : Math.min(quota.priceSlots, remaining());
      for (const sku of staleList.slice(0, maxPriceItems)) {
        if (remaining() <= 0) break;
        const q = cleanShortProductQuery(sku.brand, sku.canonical_name);
        const gRes = await apiClient.searchGoods({ keyword: q, page: 1, pageSize: 8 });
        const gList = gRes?.data?.list || [];
        const priceInfo = resolveSkuPrice({
          brand: sku.brand,
          productName: sku.canonical_name,
          category: sku.category_l2,
          goodsItems: gList,
          existingOverride: (overrides.overrides || {})[sku.sku_id] || null,
          existingTier: sku.price_tier !== 'unknown' ? sku.price_tier : '',
          nowIso: new Date().toISOString(),
        });
        skuMap.set(sku.sku_id, {
          ...sku,
          price_cny: priceInfo.price_cny,
          price_range: priceInfo.price_range,
          price_tier: priceInfo.price_tier,
          price_source: priceInfo.price_source,
          price_confidence: priceInfo.price_confidence,
          matched_shop: priceInfo.matched_shop,
          price_checked_at: priceInfo.price_checked_at,
        });
        summary.pricedSkus++;
      }
      flush();
    }

    // 3) Action enrichment FIRST (anti-starvation), then SKU enrichment
    if ((phase === 'all' || phase === 'enrich') && remaining() >= 3) {
      const actLimit = phase === 'enrich' ? Math.min(4, dueActions.length) : quota.actionSlots;
      for (const act of dueActions.slice(0, actLimit)) {
        if (remaining() < 3) break;
        const updated = await enrichSingleAction(apiClient, act, new Date().toISOString(), { maxCommentNotes: 2 });
        actMap.set(act.action_id, updated);
        summary.enrichedActions++;
      }
      flush();

      const freshNowMs = Date.now();
      const freshDueSkus = sortByEnrichPriority([...skuMap.values()], freshNowMs);
      for (const sku of freshDueSkus) {
        if (remaining() < 4) break;
        const updated = await enrichSingleSku(apiClient, sku, overrides, new Date().toISOString(), { maxCommentNotes: 2 });
        skuMap.set(sku.sku_id, updated);
        summary.enrichedSkus++;
        if (summary.enrichedSkus % 3 === 0) flush();
      }
      flush();
    }

    // 4) Idle budget rollover: convert any leftover maintenance requests into content-field discovery!
    if (phase === 'all' && remaining() >= 2) {
      await runDiscoveryPass(remaining(), { includeGoods: false });
      flush();
    }

    log(`[scout] [${summary.mode}] +${summary.discoveredSkus} sku (+${summary.promotedFromStaging} from staging, staged=${summary.stagedSkus}), +${summary.discoveredActions} act, discReqs=${summary.discoveryReqs}, priced=${summary.pricedSkus}, enriched=${summary.enrichedSkus}sku/${summary.enrichedActions}act, reqs=${summary.requestsUsed}`);
    return summary;
  } catch (err) {
    flush();
    throw err;
  }
}

export async function runScoutLoop({
  fuxiRoot,
  once = false,
  phase = 'all',
  maxRequests = 40,
  idleSleepMs = 90000,
  yieldSleepMs = 60000,
  authSleepMs = 300000,
  log = console.log,
} = {}) {
  let client;
  try {
    client = createHuitunApiClient({ fuxiRoot });
  } catch (err) {
    log(`[scout] FATAL config: ${err.message}`);
    throw err;
  }

  let running = true;
  const stop = () => { running = false; };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  while (running) {
    if (isInMorningYieldWindow(new Date())) {
      const st = loadScoutState(fuxiRoot);
      saveScoutState(fuxiRoot, { ...st, mode: 'yield_pause' });
      log('[scout] 06:55-07:50 yield pause active (yielding to morning harvest)');
      if (once) return { paused: 'yield_pause' };
      await new Promise((r) => setTimeout(r, yieldSleepMs));
      continue;
    }

    const authCheck = shouldPauseForAuth(fuxiRoot);
    if (authCheck.paused) {
      const st = loadScoutState(fuxiRoot);
      saveScoutState(fuxiRoot, { ...st, mode: 'auth_paused' });
      log(`[scout] auth paused (${authCheck.reason}); waiting for fresh storage state`);
      if (once) return { paused: authCheck.reason };
      await new Promise((r) => setTimeout(r, authSleepMs));
      continue;
    }

    try {
      const st = loadScoutState(fuxiRoot);
      saveScoutState(fuxiRoot, { ...st, mode: 'running' });
      const res = await runScoutCycle({ fuxiRoot, client, phase, maxRequests, log });
      if (once) return res;
      await new Promise((r) => setTimeout(r, idleSleepMs));
    } catch (err) {
      if (err instanceof HuitunAuthError) {
        writeAuthAlert(fuxiRoot, { shift: 'scout', message: err.message });
        const st = loadScoutState(fuxiRoot);
        saveScoutState(fuxiRoot, { ...st, mode: 'auth_paused' });
        log(`[scout] AUTH ABORT: ${err.message}`);
        if (once) throw err;
        await new Promise((r) => setTimeout(r, authSleepMs));
      } else if (err?.code === 'DAILY_CAP_REACHED') {
        const st = loadScoutState(fuxiRoot);
        saveScoutState(fuxiRoot, { ...st, mode: 'daily_cap_pause' });
        log(`[scout] ${err.message}; sleeping until next day`);
        if (once) return { paused: 'daily_cap_reached' };
        await new Promise((r) => setTimeout(r, authSleepMs));
      } else {
        log(`[scout] cycle error: ${err.message}`);
        if (once) throw err;
        await new Promise((r) => setTimeout(r, idleSleepMs));
      }
    }
  }
  return { stopped: true };
}

/**
 * Fast-path morning spike handler: enriches & prices up to `maxItems` newly spiked
 * skincare SKUs from today's morning raw viral/hotword slices so `huitun-ingest`
 * can immediately project them into Library 2.
 */
export async function runUrgentEnrich({ fuxiRoot, date, maxItems = 5, client = null, log = console.log } = {}) {
  const rawDir = path.join(fuxiRoot, 'data/harvester/raw', date);
  if (!fs.existsSync(rawDir)) return { skipped: true, reason: 'no_raw_dir', enriched: 0 };

  const viralRaw = readJson(path.join(rawDir, '02_viral_lowfan_slice.json'), []);
  const hotwordRaw = readJson(path.join(rawDir, '01_hotwords_board.json'), []);
  const hotNotes = (Array.isArray(viralRaw) ? viralRaw : []).filter((n) => Number(n.likes ?? n.like ?? 0) >= 500);
  if (!hotNotes.length) return { skipped: true, reason: 'no_hot_notes', enriched: 0 };

  const skuDoc = loadSkuMaster(fuxiRoot);
  const skuMap = new Map((skuDoc.records || []).map((r) => [r.sku_id, r]));
  const overrides = loadPriceOverrides(fuxiRoot);

  const cands = extractSkincareSkuCandidates({
    notes: hotNotes,
    hotwords: Array.isArray(hotwordRaw) ? hotwordRaw : [],
    existingSkus: [...skuMap.values()],
  });

  const urgentTargets = [];
  const nowIso = new Date().toISOString();
  for (const c of cands) {
    if (c.matched_existing_sku_id) {
      const existing = skuMap.get(c.matched_existing_sku_id);
      if (existing && existing.status !== 'active' && existing.status !== 'blacklisted') {
        urgentTargets.push(existing);
      }
    } else if (c.max_organic_likes >= 500 && canAdmitSkuToMaster(c, {
      blacklistedIds: overrides.blacklisted_skus || [],
      blacklistedBrands: overrides.blacklisted_brands || [],
    }).admit) {
      upsertAdmittedSku(skuMap, c, overrides, nowIso);
      const added = skuMap.get(c.sku_id);
      if (added) urgentTargets.push(added);
    }
  }

  const targets = urgentTargets.slice(0, maxItems);
  if (!targets.length) return { skipped: false, enriched: 0, reason: 'all_spiked_skus_already_active' };

  const apiClient = client || createHuitunApiClient({ fuxiRoot, minDelayMs: 900, maxDelayMs: 1800 });
  let enriched = 0;
  for (const sku of targets) {
    const updated = await enrichSingleSku(apiClient, sku, overrides, new Date().toISOString(), { maxCommentNotes: 2 });
    skuMap.set(sku.sku_id, updated);
    enriched++;
    log(`[urgent-enrich] ${sku.brand} ${sku.canonical_name} -> status=${updated.status} price=${updated.price_tier}`);
  }
  saveSkuMaster(fuxiRoot, { records: [...skuMap.values()] });
  return { skipped: false, enriched, totalCandidates: urgentTargets.length };
}

/**
 * Targeted catalog repair: re-enriches & reprices zero-result/high-paid-rate/mispriced flagship SKUs
 * and refreshes seed skincare actions using the improved query chain + organic backfill + bundle-filtered pricing oracle.
 */
export async function runCatalogRepair({ fuxiRoot, client = null, repriceAll = false, maxSkus = 30, maxActions = 20, log = console.log } = {}) {
  const skuDoc = loadSkuMaster(fuxiRoot);
  const actDoc = loadActionMaster(fuxiRoot);
  const overrides = loadPriceOverrides(fuxiRoot);
  const skuMap = new Map((skuDoc.records || []).map((r) => [r.sku_id, r]));
  const actMap = new Map((actDoc.records || []).map((r) => [r.action_id, r]));

  const flush = () => {
    saveSkuMaster(fuxiRoot, { records: [...skuMap.values()] });
    saveActionMaster(fuxiRoot, { records: [...actMap.values()] });
  };

  // Pass 0: Instant 0-API-call lifecycle re-evaluation on cooling verified flagships with fresh note_count >= 15
  let instantRecovered = 0;
  const nowIso0 = new Date().toISOString();
  for (const r of [...skuMap.values()]) {
    if ((r.status === 'cooling' || r.status === 'cooling_seasonal') && r.evidence_tier === 'verified_real' && Number(r.metrics_30d?.note_count ?? 0) >= 15) {
      const next = evaluateSkuLifecycle(r, { ...r.metrics_30d, skip_streak_update: true }, { nowIso: nowIso0 });
      if (next.status !== r.status) {
        skuMap.set(r.sku_id, next);
        instantRecovered++;
        log(`[repair-recover] ${r.sku_id} ${r.status} -> ${next.status} (n30=${r.metrics_30d?.note_count} paid=${r.metrics_30d?.paid_rate})`);
      }
    }
  }
  if (instantRecovered > 0) flush();

  // Pass 1: Strictly prioritize (a) note_count===0 -> (b) cooling/sparse verified -> (c) suspicious mid-tier pricing
  const priorityOf = (r) => {
    const m = r.metrics_30d || {};
    const n30 = Number(m.note_count ?? 0);
    if (n30 === 0 && r.evidence_tier === 'verified_real') return 0;
    if ((r.status === 'cooling' || r.status === 'cooling_seasonal') && r.evidence_tier === 'verified_real') return 1;
    if (n30 < 15 && r.evidence_tier === 'verified_real') return 2;
    if (r.price_tier === '贵妇>400' && /科颜氏|珀莱雅|薇诺娜|欧莱雅|OLAY|玉泽|珂润|优斐斯|安热沙|蜜丝婷|理肤泉|适乐肤|丝塔芙/i.test(`${r.brand}`)) return 3;
    if (r.sku_id === 'loreal_honey_cream' && r.price_tier === '平价<150') return 3;
    if (repriceAll && r.status === 'active') return 4;
    return 99;
  };
  const skuTargets = [...skuMap.values()]
    .filter((r) => r.status !== 'blacklisted' && r.status !== 'blocked' && priorityOf(r) < 99)
    .sort((a, b) => priorityOf(a) - priorityOf(b))
    .slice(0, maxSkus);

  const actTargets = maxActions > 0
    ? [...actMap.values()].filter((a) => a.status !== 'blocked' && /^act_[a-z_]+$/.test(a.action_id || '')).slice(0, maxActions)
    : [];

  const apiClient = (skuTargets.length > 0 || actTargets.length > 0)
    ? (client || createHuitunApiClient({ fuxiRoot, minDelayMs: 900, maxDelayMs: 1800, dailyCap: 6000 }))
    : null;
  let repairedSkus = 0;
  let repairedActions = 0;

  for (const sku of skuTargets) {
    const updated = await enrichSingleSku(apiClient, sku, overrides, new Date().toISOString(), {
      maxCommentNotes: 2,
      forceReprice: true,
      skipStreakUpdate: true,
    });
    skuMap.set(sku.sku_id, updated);
    repairedSkus++;
    log(`[repair-sku] ${sku.sku_id} q="${cleanShortProductQuery(sku.brand, sku.canonical_name)}" n30=${updated.metrics_30d?.note_count} paid=${updated.metrics_30d?.paid_rate} price=${updated.price_cny}(${updated.price_tier}) status=${updated.status}`);
    if (repairedSkus % 5 === 0) flush();
  }
  flush();

  for (const act of actTargets) {
    const updated = await enrichSingleAction(apiClient, act, new Date().toISOString(), { maxCommentNotes: 2 });
    actMap.set(act.action_id, updated);
    repairedActions++;
    log(`[repair-act] ${act.action_id} n30=${updated.metrics_30d?.note_count} org=${updated.metrics_30d?.organic_note_count} paid=${updated.metrics_30d?.paid_rate} tier=${updated.evidence_tier} status=${updated.status}`);
    if (repairedActions % 5 === 0) flush();
  }
  flush();
  return { instantRecovered, repairedSkus, repairedActions, targetedSkus: skuTargets.length, targetedActions: actTargets.length };
}
