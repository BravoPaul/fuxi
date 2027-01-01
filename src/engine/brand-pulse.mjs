/**
 * Brand Heat, Category Resonance & Boost-Window Radar (`src/engine/brand-pulse.mjs`).
 *
 * Design rules:
 *   - ZERO hardcoded `bd_protect` blacklist! Cold/low-heat items naturally sink in scoring;
 *     if they suddenly surge on Huitun hotwords or trigger a boost window, they can run.
 *   - `soft_ad_caution_brands` ONLY emit a non-blocking soft warning tag for operator visibility.
 *   - Canonicalizes brand aliases (e.g., `L'OREAL欧莱雅` + `欧莱雅中国` -> `欧莱雅`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { median, round } from '../lib/stats.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';
import { canonicalizeBrand, findBrandFloor, inferCategoryFromText } from '../catalog/skincare-taxonomy.mjs';

const BRAND_DICT_PATH = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../verticals/skincare-image-text/dictionaries/brand-aliases.json'
);

function loadBrandAliasesDict() {
  try {
    if (fs.existsSync(BRAND_DICT_PATH)) {
      return JSON.parse(fs.readFileSync(BRAND_DICT_PATH, 'utf8'));
    }
  } catch {
    // fallback defaults below
  }
  return null;
}

const _BRAND_DICT = loadBrandAliasesDict();

const BRAND_ALIAS_RULES = (_BRAND_DICT?.alias_rules || []).map((r) => [new RegExp(r.pattern, r.flags || ''), r.canonical]);
const BIG_EVERGREEN_BRANDS = new Set(_BRAND_DICT?.big_evergreen_brands || []);
const MID_MAINSTREAM_BRANDS = new Set(_BRAND_DICT?.mid_mainstream_brands || []);
// Soft non-blocking commercial caution ONLY (operator sees warning tag; NEVER blocks a surging brand!)
const DEFAULT_SOFT_AD_CAUTION_BRANDS = new Set(_BRAND_DICT?.soft_ad_caution_brands || ['芙丽芳丝', '玉泽', '逐本']);

export function normalizeBrandAlias(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  for (const [re, canonical] of BRAND_ALIAS_RULES) {
    if (re.test(s)) return canonical;
  }
  const c = canonicalizeBrand(s);
  return c || s;
}

export function extractCanonicalBrandsFromText(text = '') {
  const s = String(text || '');
  if (!s) return [];
  const hits = new Set();
  for (const [re, canonical] of BRAND_ALIAS_RULES) {
    if (re.test(s)) hits.add(canonical);
  }
  return [...hits];
}

export function getBrandTier(canonicalBrand) {
  if (BIG_EVERGREEN_BRANDS.has(canonicalBrand) || findBrandFloor(canonicalBrand)?.floorTier === '贵妇>400') {
    return 'big_evergreen';
  }
  if (MID_MAINSTREAM_BRANDS.has(canonicalBrand)) return 'mid_mainstream';
  return 'niche_emerging';
}

/**
 * Builds `brand-pulse.json` combining hotword clusters, catalog SKUs,
 * rolling 7-day benchmarks, competitors, and sponsorBudgetRadar.
 */
export function buildBrandPulse({
  date = '',
  hotwordClusters = [],
  skus = [],
  benchmarks = [],
  rollingBenchmarks = [],
  competitors = [],
  sponsorBudgetRadar = [],
  softAdCautionBrands = DEFAULT_SOFT_AD_CAUTION_BRANDS,
} = {}) {
  const brandMap = new Map();
  const ensureBrand = (raw) => {
    const brand = normalizeBrandAlias(raw);
    if (!brand || brand.length < 2) return null;
    if (!brandMap.has(brand)) {
      const tier = getBrandTier(brand);
      const isCaution = softAdCautionBrands.has(brand);
      brandMap.set(brand, {
        brand,
        tier_label: tier,
        soft_ad_caution: isCaution,
        hotword_heat: 0,
        hotword_delta_pct: 0,
        hotword_member_count: 0,
        hotword_ad_wave: false,
        sku_count_in_catalog: 0,
        verified_sku_count: 0,
        best_hot1000_rank: null,
        note_counts: [],
        paid_rates: [],
        trends: [],
        organic_sample_total: 0,
        categories: new Set(),
        viral_hits_7d: 0,
        organic_lowfan_hits: 0,
        paid_viral_hits: 0,
        viral_likes_sum: 0,
        boost_authors: new Set(),
        sponsor_radar_count: 0,
        sample_titles: [],
        evidence_refs: new Set(),
      });
    }
    return brandMap.get(brand);
  };

  // 1) Hotword clusters
  for (const hc of hotwordClusters || []) {
    const bList = hc.brand_hint
      ? [hc.brand_hint]
      : extractCanonicalBrandsFromText(`${hc.canonical_keyword || ''} ${(hc.members || []).map((m) => m.repaired_keyword).join(' ')}`);
    for (const bName of bList) {
      const rec = ensureBrand(bName);
      if (!rec) continue;
      if (Number(hc.max_heat || 0) > rec.hotword_heat) rec.hotword_heat = Number(hc.max_heat || 0);
      if (Number(hc.max_delta_pct || 0) > rec.hotword_delta_pct) rec.hotword_delta_pct = Number(hc.max_delta_pct || 0);
      rec.hotword_member_count = Math.max(rec.hotword_member_count, Number(hc.distinct_member_count || 1));
      if (hc.suspected_ad_wave) rec.hotword_ad_wave = true;
      if (hc.category && hc.category !== '其他护肤') rec.categories.add(hc.category);
      for (const er of hc.evidence_refs || []) rec.evidence_refs.add(er);
    }
  }

  // 2) Catalog / Table-04 SKUs
  for (const s of skus || []) {
    const rec = ensureBrand(s.brand);
    if (!rec) continue;
    rec.sku_count_in_catalog += 1;
    if (s.evidence_tier === 'verified_real') rec.verified_sku_count += 1;
    const rank = Number(s.hot1000_rank);
    if (Number.isFinite(rank) && rank > 0) {
      rec.best_hot1000_rank = rec.best_hot1000_rank === null ? rank : Math.min(rec.best_hot1000_rank, rank);
    }
    const m = s.metrics_30d || {};
    const nc = Number(m.note_count ?? s.note_count_30d);
    if (Number.isFinite(nc) && nc > 0) rec.note_counts.push(nc);
    const pr = m.paid_rate;
    if (pr !== null && pr !== undefined && Number.isFinite(Number(pr))) rec.paid_rates.push(Number(pr));
    const tr = m.heat_trend_7d_vs_30d;
    if (tr !== null && tr !== undefined && Number.isFinite(Number(tr))) rec.trends.push(Number(tr));
    if (Number(m.organic_sample_count || 0) > 0) rec.organic_sample_total += Number(m.organic_sample_count);
    const cat = s.category || s.category_l2;
    if (cat && cat !== '其他护肤') rec.categories.add(cat);
    if (s.ev_id) rec.evidence_refs.add(s.ev_id);
  }

  // 3) Deduplicated rolling 7-day benchmarks (today + prior days)
  const seenBench = new Set();
  const allBench = [...(benchmarks || []), ...(rollingBenchmarks || [])];
  for (const b of allBench) {
    if (b.ad_risk_level === 'hard_ad_rejected') continue;
    const dedupKey = b.note_id || b.note_url || normalizeZhText(b.title || '');
    if (!dedupKey || seenBench.has(dedupKey)) continue;
    seenBench.add(dedupKey);
    const detected = new Set([
      ...(b.brand_names ? String(b.brand_names).split(/[,，、/|;；]/).map((x) => normalizeBrandAlias(x)).filter(Boolean) : []),
      ...extractCanonicalBrandsFromText(`${b.title || ''} ${b.sku_anchor || ''}`),
    ]);
    const cat = inferCategoryFromText(`${b.title || ''} ${b.sku_anchor || ''}`);
    const likes = Number(b.likes || 0) || 0;
    const fans = b.follower_count !== null && b.follower_count !== undefined ? Number(b.follower_count) : null;
    const isLowFan = fans !== null && fans <= 15000 && likes >= 500;
    const isPaid = Boolean(b.is_paid_promo || b.cooperate_bind || b.business_note);
    for (const bName of detected) {
      const rec = ensureBrand(bName);
      if (!rec) continue;
      rec.viral_hits_7d += 1;
      rec.viral_likes_sum += likes;
      if (isPaid) rec.paid_viral_hits += 1;
      else if (isLowFan || likes >= 800) rec.organic_lowfan_hits += 1;
      if (b.author_name) rec.boost_authors.add(normalizeZhText(b.author_name));
      if (cat && cat !== '其他护肤') rec.categories.add(cat);
      if (rec.sample_titles.length < 3 && b.title) rec.sample_titles.push(b.title);
      if (b.ev_id) rec.evidence_refs.add(b.ev_id);
    }
  }

  // 4) Sponsor budget radar (previously computed and ignored!)
  for (const sr of sponsorBudgetRadar || []) {
    const rec = ensureBrand(sr.brand);
    if (!rec) continue;
    rec.sponsor_radar_count += Number(sr.count || 0) || 1;
    for (const t of sr.sample_titles || []) {
      if (rec.sample_titles.length < 3 && t && !rec.sample_titles.includes(t)) rec.sample_titles.push(t);
    }
  }

  // 5) Competitor breakout references
  for (const c of competitors || []) {
    if (c.ad_risk_level === 'hard_ad_rejected') continue;
    const detected = extractCanonicalBrandsFromText(`${c.recent_breakout_title || ''} ${c.replicable_angle || ''}`);
    for (const bName of detected) {
      const rec = ensureBrand(bName);
      if (!rec) continue;
      if ((Number(c.recent_breakout_likes || 0) >= 2000) || (Number(c.wcm || 0) >= 4)) {
        rec.organic_lowfan_hits += 1;
        if (rec.sample_titles.length < 3 && c.recent_breakout_title) rec.sample_titles.push(c.recent_breakout_title);
      }
      if (c.ev_id) rec.evidence_refs.add(c.ev_id);
    }
  }

  const brands = [];
  const categoryAgg = new Map();

  // Compute batch-level commercial paid_rate baseline to prevent false boost_window alerts on chronically-paid categories
  const batchPaidSamples = [...brandMap.values()]
    .map((r) => (r.paid_rates.length ? r.paid_rates.reduce((a, b) => a + b, 0) / r.paid_rates.length : null))
    .filter((v) => v !== null && Number.isFinite(v));
  const paidRateBaseline = batchPaidSamples.length >= 3 ? round(median(batchPaidSamples), 3) : 0.55;

  for (const r of brandMap.values()) {
    const avgNoteCount = r.note_counts.length ? round(r.note_counts.reduce((a, b) => a + b, 0) / r.note_counts.length, 1) : 0;
    const avgPaidRate = r.paid_rates.length ? round(r.paid_rates.reduce((a, b) => a + b, 0) / r.paid_rates.length, 3) : null;
    const maxTrend = r.trends.length ? Math.max(...r.trends) : null;
    const avgViralLikes = r.viral_hits_7d ? Math.round(r.viral_likes_sum / r.viral_hits_7d) : 0;
    // B6: Brand must be verified in catalog or search/note-count probes to earn boost-window & extra brand-heat lift
    const catalogOrProbeVerified = r.sku_count_in_catalog > 0 || r.note_counts.length > 0;

    // Detect Boost Window (v5.0 B3: relative divergence vs batch paid_rate baseline + multi-signal resonance)
    const boostReasons = [];
    let boostScore = 0;
    if (catalogOrProbeVerified) {
      if (r.viral_hits_7d >= 2 || r.boost_authors.size >= 2 || r.sponsor_radar_count >= 2) {
        boostReasons.push(`7d_multi_breakout(hits=${r.viral_hits_7d},authors=${r.boost_authors.size},radar=${r.sponsor_radar_count})`);
        boostScore += 35;
      }
      const relativePaidHigh = avgPaidRate !== null && avgPaidRate >= Math.max(0.55, paidRateBaseline + 0.12);
      const hasSurgeMomentum = r.hotword_delta_pct >= 30 || (maxTrend !== null && maxTrend >= 1.3);
      if (
        (relativePaidHigh && r.organic_lowfan_hits >= 2) ||
        (r.paid_viral_hits >= 1 && r.organic_lowfan_hits >= 2) ||
        (avgPaidRate !== null && avgPaidRate >= 0.45 && r.organic_lowfan_hits >= 1 && hasSurgeMomentum)
      ) {
        boostReasons.push(`paid_organic_divergence(paid=${avgPaidRate ?? r.paid_viral_hits},base=${paidRateBaseline},organic=${r.organic_lowfan_hits})`);
        boostScore += 28;
      }
      if (r.hotword_delta_pct >= 50 && r.hotword_heat >= 8000) {
        boostReasons.push(`hotword_surge(heat=${r.hotword_heat},delta=${r.hotword_delta_pct}%)`);
        boostScore += 30;
      }
      if (maxTrend !== null && maxTrend >= 1.5) {
        boostReasons.push(`trend_accel(${maxTrend}x)`);
        boostScore += 20;
      }
    }
    boostScore = Math.min(100, boostScore);
    const boostWindow = catalogOrProbeVerified && boostScore >= 30;

    // Unified brand_heat_score (0..100) — NO hard ban for soft_ad_caution!
    const tierBase = r.tier_label === 'big_evergreen' ? 42 : r.tier_label === 'mid_mainstream' ? 24 : 10;
    const hwPts = catalogOrProbeVerified
      ? (r.hotword_heat >= 30000 ? 28 : r.hotword_heat >= 10000 ? 20 : r.hotword_heat >= 5000 ? 12 : 0)
      : 0;
    const rankPts = r.best_hot1000_rank !== null
      ? (r.best_hot1000_rank <= 50 ? 18 : r.best_hot1000_rank <= 200 ? 12 : 7)
      : 0;
    const notePts = avgNoteCount >= 100 ? 10 : avgNoteCount >= 20 ? 6 : 0;
    const boostPts = Math.round(boostScore * 0.22);
    const brandHeatScore = Math.min(100, tierBase + hwPts + rankPts + notePts + boostPts);

    const hasRealSignal = r.hotword_heat > 0 || r.viral_hits_7d > 0 || r.best_hot1000_rank !== null || avgNoteCount >= 15 || r.organic_sample_total > 0 || boostWindow;
    let pulseState = 'steady';
    if (boostWindow) pulseState = 'boost_window';
    else if (r.hotword_delta_pct >= 30 || (maxTrend !== null && maxTrend >= 1.3)) pulseState = 'rising';
    else if (r.tier_label === 'big_evergreen') pulseState = 'evergreen_strong';
    else if (!hasRealSignal) pulseState = 'cold_no_signal';

    const softWarnings = [];
    if (r.soft_ad_caution) {
      softWarnings.push(
        boostWindow || r.hotword_heat >= 10000
          ? 'SOFT_AD_CAUTION_HOT:历史偏常投广品牌，但当前有实时热度/推流信号，可酌情接写'
          : 'SOFT_AD_CAUTION:历史偏强广/常投广品牌，且当前热词无信号，建议酌情评估商单冲突'
      );
    }
    if (r.hotword_ad_wave) {
      softWarnings.push('HOTWORD_AD_WAVE_SUSPECTED:热词榜涨幅>=80%且护肤占比高，疑似品牌集中推词');
    }

    const cats = [...r.categories];
    const row = {
      brand: r.brand,
      tier_label: r.tier_label,
      pulse_state: pulseState,
      brand_heat_score: brandHeatScore,
      has_real_signal: hasRealSignal,
      boost_window: boostWindow,
      boost_score: boostScore,
      boost_reasons: boostReasons,
      hotword_heat: r.hotword_heat,
      hotword_delta_pct: r.hotword_delta_pct,
      hotword_member_count: r.hotword_member_count,
      hotword_ad_wave: Boolean(r.hotword_ad_wave),
      catalog_or_probe_verified: Boolean(catalogOrProbeVerified),
      sku_count_in_catalog: r.sku_count_in_catalog,
      verified_sku_count: r.verified_sku_count,
      best_hot1000_rank: r.best_hot1000_rank,
      avg_note_count_30d: avgNoteCount,
      avg_paid_rate: avgPaidRate,
      organic_sample_total: r.organic_sample_total,
      viral_hits_7d: r.viral_hits_7d,
      organic_lowfan_hits: r.organic_lowfan_hits,
      paid_viral_hits: r.paid_viral_hits,
      avg_viral_likes: avgViralLikes,
      sponsor_radar_count: r.sponsor_radar_count,
      categories: cats,
      sample_titles: r.sample_titles,
      soft_ad_caution: r.soft_ad_caution,
      soft_warnings: softWarnings,
      evidence_refs: [...r.evidence_refs].slice(0, 8),
    };
    brands.push(row);

    for (const cat of cats) {
      if (!categoryAgg.has(cat)) {
        categoryAgg.set(cat, { category: cat, brands: [], rising_or_boost_brands: [], hotword_clusters: [], total_skus: 0 });
      }
      const ca = categoryAgg.get(cat);
      ca.brands.push(r.brand);
      ca.total_skus += r.sku_count_in_catalog;
      if (pulseState === 'boost_window' || pulseState === 'rising') {
        ca.rising_or_boost_brands.push({ brand: r.brand, pulse_state: pulseState, brand_heat_score: brandHeatScore });
      }
    }
  }

  for (const hc of hotwordClusters || []) {
    if (!hc.category || hc.category === '其他护肤') continue;
    if (!categoryAgg.has(hc.category)) {
      categoryAgg.set(hc.category, { category: hc.category, brands: [], rising_or_boost_brands: [], hotword_clusters: [], total_skus: 0 });
    }
    categoryAgg.get(hc.category).hotword_clusters.push({
      cluster_id: hc.cluster_id,
      canonical_keyword: hc.canonical_keyword,
      cluster_score: hc.cluster_score,
      max_heat: hc.max_heat,
    });
  }

  brands.sort((a, b) => b.brand_heat_score - a.brand_heat_score || b.boost_score - a.boost_score);

  const categories = [...categoryAgg.values()]
    .map((ca) => {
      const resonanceActive = ca.rising_or_boost_brands.length >= 2 || ca.hotword_clusters.length >= 2 || (ca.rising_or_boost_brands.length >= 1 && ca.hotword_clusters.length >= 1);
      const maxHw = ca.hotword_clusters.reduce((mx, x) => Math.max(mx, x.cluster_score || 0), 0);
      const score = Math.min(100, ca.rising_or_boost_brands.length * 22 + ca.hotword_clusters.length * 14 + Math.round(maxHw * 0.35));
      return {
        category: ca.category,
        category_resonance_active: resonanceActive,
        resonance_score: score,
        total_skus: ca.total_skus,
        brand_count: ca.brands.length,
        rising_or_boost_brands: ca.rising_or_boost_brands.sort((a, b) => b.brand_heat_score - a.brand_heat_score).slice(0, 5),
        hotword_clusters: ca.hotword_clusters.sort((a, b) => b.cluster_score - a.cluster_score).slice(0, 5),
      };
    })
    .sort((a, b) => b.resonance_score - a.resonance_score);

  const byBrand = Object.fromEntries(brands.map((b) => [b.brand, b]));
  const byCategory = Object.fromEntries(categories.map((c) => [c.category, c]));

  return {
    date,
    generatedAt: new Date().toISOString(),
    summary: {
      totalBrands: brands.length,
      boostWindowBrands: brands.filter((b) => b.boost_window).map((b) => b.brand),
      risingBrands: brands.filter((b) => b.pulse_state === 'rising').map((b) => b.brand),
      evergreenStrongBrands: brands.filter((b) => b.tier_label === 'big_evergreen').length,
      coldNoSignalBrands: brands.filter((b) => b.pulse_state === 'cold_no_signal').length,
      activeCategoryResonances: categories.filter((c) => c.category_resonance_active).map((c) => c.category),
      softAdCautionActive: brands.filter((b) => b.soft_ad_caution).map((b) => ({ brand: b.brand, pulse_state: b.pulse_state, brand_heat_score: b.brand_heat_score })),
    },
    brands,
    categories,
    byBrand,
    byCategory,
  };
}
