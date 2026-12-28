/**
 * Dual-Library Admission, Eviction/Revival Lifecycle State Machine & Strict 6-Gate Projection.
 *
 * Library 1 (Master Catalog): Wide-in (`observed`), soft-eviction (`cooling` -> `retired`),
 *                             auto-revival on spike, `blacklisted` / `blocked` hard stops.
 * Library 2 (Eligible Pool):  Strict 6-gate read-only daily projection for topic selection.
 */

import {
  RE_GENERIC_UNBRANDED_SKU,
  RE_NON_FULLSIZE_GOODS,
  RE_NON_SKINCARE_EXCLUDE,
  isKnownSkincareBrand,
} from './skincare-taxonomy.mjs';
import { VERTICAL_CONFIG } from '../../verticals/skincare-image-text/config.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';

export const REFRESH_INTERVAL_MS = {
  S: 48 * 3600 * 1000,   // 2 days
  A: 7 * 24 * 3600 * 1000, // 7 days
  B: 14 * 24 * 3600 * 1000, // 14 days
};

// ---------------- Library 1: Wide-In Admission ----------------

export function canAdmitSkuToMaster(candidate, { blacklistedIds = [], blacklistedBrands = [] } = {}) {
  if (!candidate || typeof candidate !== 'object') return { admit: false, reason: 'empty_candidate' };
  const brand = String(candidate.brand || '').trim();
  const name = String(candidate.canonical_name || '').trim();
  if (!brand || !name || name.length < 2) return { admit: false, reason: 'missing_brand_or_name' };
  if (RE_GENERIC_UNBRANDED_SKU.test(name)) return { admit: false, reason: 'generic_unbranded_sku' };
  if (RE_NON_FULLSIZE_GOODS.test(`${brand} ${name}`)) return { admit: false, reason: 'non_fullsize_goods' };
  if (RE_NON_SKINCARE_EXCLUDE.test(`${brand} ${name}`)) return { admit: false, reason: 'non_skincare_domain' };
  if (candidate.sku_id && blacklistedIds.includes(candidate.sku_id)) {
    return { admit: false, reason: 'blacklisted_sku_id' };
  }
  const normBrand = normalizeZhText(brand);
  if (blacklistedBrands.some((b) => normalizeZhText(b) === normBrand)) {
    return { admit: false, reason: 'blacklisted_brand' };
  }
  const hasDomain = VERTICAL_CONFIG.RE_SKINCARE_DOMAIN.test(`${brand} ${name} ${candidate.category_l2 || ''}`);
  if (!hasDomain && candidate.category_l2 === '其他护肤') {
    return { admit: false, reason: 'not_skincare_domain' };
  }
  const hasExistenceSignal = Boolean(
    (Number(candidate.mentions || 0) >= 2) ||
    (Number(candidate.max_organic_likes || 0) >= 500) ||
    candidate.from_goods_radar_verified === true ||
    candidate.is_legacy_seed === true
  );
  if (!hasExistenceSignal) return { admit: false, reason: 'weak_existence_signal' };
  return { admit: true, reason: 'admitted_observed' };
}

export function canAdmitActionToMaster(candidate) {
  if (!candidate || typeof candidate !== 'object') return { admit: false, reason: 'empty_candidate' };
  const name = String(candidate.canonical_name || '').trim();
  if (!name || name.length < 3) return { admit: false, reason: 'missing_action_name' };
  if (RE_NON_SKINCARE_EXCLUDE.test(name) || /热玛吉|超声炮|玻尿酸注射|水光针注射|手术/.test(name)) {
    return { admit: false, reason: 'medical_or_non_skincare' };
  }
  const hasDemand = Boolean(
    candidate.is_seed === true ||
    Number(candidate.notes_30d || 0) >= 3 ||
    Number(candidate.max_organic_likes || 0) >= 500
  );
  if (!hasDemand) return { admit: false, reason: 'weak_action_demand' };
  return { admit: true, reason: 'admitted_observed' };
}

// ---------------- Seasonality helpers ----------------

function isOutOfSeason(seasonality = 'all_year', month = 12) {
  if (seasonality === 'winter_peak') return month >= 5 && month <= 8;
  if (seasonality === 'summer_peak') return month === 11 || month === 12 || month <= 2;
  return false;
}

function isPreSeasonWakeup(seasonality = 'all_year', month = 12) {
  if (seasonality === 'winter_peak') return month === 9;
  if (seasonality === 'summer_peak') return month === 3;
  return false;
}

// ---------------- Lifecycle State Machine ----------------

function computeSkuRefreshTier(record, metrics) {
  if (record.status === 'cooling' || record.status === 'cooling_seasonal') return 'B';
  if (record.status === 'retired' || record.status === 'blacklisted') return 'B';
  const orgNotes = Number(metrics.organic_note_count ?? 0);
  const lowfan = Number(metrics.lowfan_hits_500 ?? 0);
  const trend = Number(metrics.heat_trend_7d_vs_30d ?? 0);
  if (orgNotes >= 300 || lowfan >= 3 || trend >= 1.5 || record.version_controversy?.length > 0) {
    return 'S';
  }
  return 'A';
}

export function evaluateSkuLifecycle(record, freshMetrics = {}, { nowIso = new Date().toISOString(), month = null } = {}) {
  const m = month ?? (new Date(nowIso).getUTCMonth() + 1);
  const prevStatus = record.status || 'observed';
  const next = { ...record };

  const prevMetrics = record.metrics_30d || {};
  const metrics = {
    note_count: freshMetrics.note_count ?? prevMetrics.note_count ?? 0,
    organic_note_count: freshMetrics.organic_note_count ?? prevMetrics.organic_note_count ?? 0,
    organic_sample_count: freshMetrics.organic_sample_count ?? prevMetrics.organic_sample_count ?? 0,
    paid_rate: freshMetrics.paid_rate ?? prevMetrics.paid_rate ?? null,
    median_slr: freshMetrics.median_slr ?? prevMetrics.median_slr ?? null,
    lowfan_hits_500: freshMetrics.lowfan_hits_500 ?? prevMetrics.lowfan_hits_500 ?? 0,
    notes_7d: freshMetrics.notes_7d ?? prevMetrics.notes_7d ?? 0,
    heat_trend_7d_vs_30d: freshMetrics.heat_trend_7d_vs_30d ?? prevMetrics.heat_trend_7d_vs_30d ?? null,
  };
  next.metrics_30d = metrics;
  next.last_refreshed_at = nowIso;

  // Hard blacklist stays terminal unless manual unblock
  if (prevStatus === 'blacklisted') {
    next.status_reason = next.status_reason || 'blacklisted_manual_or_ad_farm';
    next.refresh_tier = 'B';
    return next;
  }

  const hasRealPain = next.evidence_tier === 'verified_real'
    && ((next.verified_pain_points?.length || 0) > 0 || (next.real_buying_questions?.length || 0) > 0);
  const paidRate = metrics.paid_rate === null || metrics.paid_rate === undefined ? 0 : Number(metrics.paid_rate);
  const isZeroMiss = Number(metrics.note_count) === 0 && metrics.paid_rate === null;
  const knownBrand = isKnownSkincareBrand(next.brand);
  const isKnownFlagshipWithVolume = hasRealPain && knownBrand && Number(metrics.note_count) >= 15;
  const isLowHeat = !isKnownFlagshipWithVolume && Number(metrics.organic_note_count) < 30 && Number(metrics.notes_7d ?? 0) <= 3;
  const freshSpike = Boolean(
    freshMetrics.fresh_spike === true ||
    Number(freshMetrics.max_organic_likes || 0) >= 500 ||
    Number(freshMetrics.fresh_mentions || 0) >= 5 ||
    (prevStatus === 'cooling_seasonal' && isPreSeasonWakeup(next.seasonality, m))
  );

  // Revival check for dormant/retired items
  if ((prevStatus === 'retired' || prevStatus === 'cooling' || prevStatus === 'cooling_seasonal') && freshSpike) {
    next.status = 'observed';
    next.low_heat_streak = 0;
    next.status_reason = 'revived_by_fresh_spike_or_preseason';
    next.refresh_tier = 'S';
    return next;
  }

  // Update low_heat_streak (do NOT penalize zero-result query misses on verified known brands)
  let streak = Number(record.low_heat_streak || 0);
  if (freshMetrics.skip_streak_update !== true && !(isZeroMiss && hasRealPain && knownBrand)) {
    streak = isLowHeat ? streak + 1 : 0;
  }
  next.low_heat_streak = streak;

  // Pure ad-farm blacklist
  if (paidRate >= 0.90 && !hasRealPain && !knownBrand && streak >= 2) {
    next.status = 'blacklisted';
    next.status_reason = `ad_farm_paid_rate_${paidRate}`;
    next.refresh_tier = 'B';
    return next;
  }

  if (prevStatus === 'observed') {
    const canPromote = paidRate < 0.75
      && hasRealPain
      && (
        Number(metrics.organic_note_count) >= 20 ||
        Number(metrics.lowfan_hits_500) >= 1 ||
        Number(metrics.heat_trend_7d_vs_30d ?? 0) >= 1.5
      );
    if (canPromote) {
      next.status = 'active';
      next.legacy_bootstrap = false;
      next.status_reason = 'promoted_to_active';
    } else if (streak >= 4) {
      next.status = 'retired';
      next.status_reason = 'observed_expired_low_heat';
    } else {
      next.status = 'observed';
      next.status_reason = !hasRealPain ? 'awaiting_verified_painpoints' : 'awaiting_heat_or_organic_threshold';
    }
  } else if (prevStatus === 'active') {
    if (isZeroMiss && hasRealPain && knownBrand) {
      // Preserve active & legacy_bootstrap flags on transient 0-result search miss
      next.status = 'active';
      next.status_reason = 'zero_result_query_retry';
    } else if (paidRate >= 0.85 && !hasRealPain) {
      next.status = 'cooling';
      next.status_reason = `high_paid_rate_${paidRate}_no_organic_pain`;
    } else if (streak >= 2) {
      if (isOutOfSeason(next.seasonality, m)) {
        next.status = 'cooling_seasonal';
        next.status_reason = 'seasonal_off_peak_low_heat';
      } else {
        next.status = 'cooling';
        next.status_reason = `low_heat_streak_${streak}`;
      }
    } else {
      next.status = 'active';
      if (Number(metrics.note_count) > 0 && metrics.paid_rate !== null) {
        next.legacy_bootstrap = false;
      }
      next.status_reason = 'active_healthy';
    }
  } else if (prevStatus === 'cooling' || prevStatus === 'cooling_seasonal') {
    if (streak >= 4) {
      next.status = 'retired';
      next.status_reason = `retired_low_heat_streak_${streak}`;
    } else if (!isLowHeat && hasRealPain && (paidRate < 0.75 || (knownBrand && Number(metrics.note_count) >= 20))) {
      next.status = 'active';
      next.low_heat_streak = 0;
      next.status_reason = 'recovered_to_active';
    }
  }

  next.refresh_tier = computeSkuRefreshTier(next, metrics);
  return next;
}

export function evaluateActionLifecycle(record, freshMetrics = {}, { nowIso = new Date().toISOString() } = {}) {
  const prevStatus = record.status || 'observed';
  const next = { ...record };

  const prevMetrics = record.metrics_30d || {};
  const metrics = {
    note_count: freshMetrics.note_count ?? prevMetrics.note_count ?? 0,
    organic_note_count: freshMetrics.organic_note_count ?? prevMetrics.organic_note_count ?? 0,
    organic_sample_count: freshMetrics.organic_sample_count ?? prevMetrics.organic_sample_count ?? 0,
    paid_rate: freshMetrics.paid_rate ?? prevMetrics.paid_rate ?? null,
    median_slr: freshMetrics.median_slr ?? prevMetrics.median_slr ?? null,
    lowfan_hits_500: freshMetrics.lowfan_hits_500 ?? prevMetrics.lowfan_hits_500 ?? 0,
  };
  next.metrics_30d = metrics;
  next.last_refreshed_at = nowIso;

  if (next.compliance_risk === 'high_medical_block' && next.recommended_stance_bias !== 'myth_bust_preferred') {
    next.status = 'blocked';
    next.status_reason = 'high_medical_compliance_block';
    next.refresh_tier = 'B';
    return next;
  }
  if (prevStatus === 'blocked') return next;

  const hasAmmo = next.evidence_tier === 'verified_real'
    && ((next.verified_misconceptions?.length || 0) > 0 || (next.real_reader_questions?.length || 0) > 0);
  const paidRate = metrics.paid_rate === null || metrics.paid_rate === undefined ? 0 : Number(metrics.paid_rate);
  const isLowHeat = Number(metrics.note_count) < 20 && Number(metrics.organic_note_count) < 15;
  const freshSpike = Boolean(freshMetrics.fresh_spike === true || Number(freshMetrics.max_organic_likes || 0) >= 500);

  if ((prevStatus === 'retired' || prevStatus === 'cooling') && freshSpike) {
    next.status = 'observed';
    next.low_heat_streak = 0;
    next.status_reason = 'revived_by_fresh_spike';
    next.refresh_tier = 'S';
    return next;
  }

  let streak = Number(record.low_heat_streak || 0);
  if (freshMetrics.skip_streak_update !== true) {
    streak = isLowHeat ? streak + 1 : 0;
  }
  next.low_heat_streak = streak;

  if (prevStatus === 'observed') {
    const paidOk = paidRate < 0.75 || (hasAmmo && Number(metrics.note_count) >= 60 && paidRate < 0.96);
    const demandOk = Number(metrics.note_count) >= 40 || Number(metrics.organic_note_count) >= 15 || Number(metrics.lowfan_hits_500) >= 1;
    if (hasAmmo && paidOk && demandOk) {
      next.status = 'active';
      next.status_reason = 'promoted_to_active';
    } else if (streak >= 4) {
      next.status = 'retired';
      next.status_reason = 'observed_expired_low_heat';
    }
  } else if (prevStatus === 'active') {
    if (streak >= 2 || (paidRate >= 0.98 && !hasAmmo)) {
      next.status = 'cooling';
      next.status_reason = paidRate >= 0.98 ? `high_paid_rate_${paidRate}` : `low_heat_streak_${streak}`;
    }
  } else if (prevStatus === 'cooling') {
    if (streak >= 4) {
      next.status = 'retired';
      next.status_reason = `retired_low_heat_streak_${streak}`;
    } else if (!isLowHeat && (paidRate < 0.75 || (hasAmmo && Number(metrics.note_count) >= 60 && paidRate < 0.96)) && hasAmmo) {
      next.status = 'active';
      next.status_reason = 'recovered_to_active';
    }
  }

  next.refresh_tier = next.status === 'active'
    ? (Number(metrics.organic_note_count) >= 200 || Number(metrics.lowfan_hits_500) >= 2 ? 'S' : 'A')
    : 'B';
  return next;
}

// ---------------- Library 2: Strict 6-Gate Projection ----------------

function buildTodayPulseMatcher(dailyHotSignals = {}) {
  const texts = [
    ...(dailyHotSignals.hotwords || []).map((r) => `${r.keyword || r.word || ''}`),
    ...(dailyHotSignals.benchmarks || []).map((r) => `${r.title || ''} ${r.sku_anchor || ''}`),
    ...(dailyHotSignals.competitors || []).map((r) => `${r.recent_breakout_title || ''}`),
  ];
  const blob = normalizeZhText(texts.join(' '));
  return (names = []) => names.some((n) => {
    const norm = normalizeZhText(n);
    return norm.length >= 2 && blob.includes(norm);
  });
}

export function toV21Table04Row(sku, date) {
  const pains = (sku.verified_pain_points || []).join(' / ');
  const qs = (sku.real_buying_questions || []).join(' / ');
  const ver = (sku.version_controversy || []).join(' / ') || '常规核价/版本待运营确认';
  return {
    date: sku.last_refreshed_at ? String(sku.last_refreshed_at).slice(0, 10) : date,
    operator_id: sku.legacy_operator_id || 'SCOUT_HT',
    sku_id: sku.sku_id,
    priority_tier: sku.refresh_tier === 'S' ? 'S_ACTIVE_CATALOG' : 'A_ACTIVE_CATALOG',
    brand: sku.brand,
    product_name: sku.canonical_name,
    category: sku.category_l2 || '其他护肤',
    price_tier: sku.price_tier,
    hot1000_rank: sku.hot1000_rank ?? '',
    hot1000_heat: sku.hot1000_heat ?? '',
    painpoint_evidence_tier: 'verified_real',
    version_change_or_promo: ver,
    top_pain_points: pains,
    top_buying_questions: qs,
    local_asset_status: sku.local_asset_status || 'missing',
  };
}

export function projectEligibleTopicPool({
  skuMaster = { records: [] },
  actionMaster = { records: [] },
  date = new Date().toISOString().slice(0, 10),
  dailyHotSignals = {},
} = {}) {
  const hitsPulse = buildTodayPulseMatcher(dailyHotSignals);
  const eligibleSkus = [];
  const rejectedSkus = [];

  for (const r of skuMaster.records || []) {
    const inBootstrap = Boolean(r.legacy_bootstrap === true && r.legacy_bootstrap_until && date <= r.legacy_bootstrap_until);
    const reasons = [];

    // Gate 1: lifecycle must be active
    if (r.status !== 'active') reasons.push(`G1_status:${r.status || 'unknown'}`);

    const hasPain = r.evidence_tier === 'verified_real'
      && ((r.verified_pain_points?.length || 0) > 0 || (r.real_buying_questions?.length || 0) > 0);
    const knownBrand = isKnownSkincareBrand(r.brand);
    const noteCount = Number(r.metrics_30d?.note_count ?? 0);
    const orgSample = Number(r.metrics_30d?.organic_sample_count ?? 0);

    // Gate 2: paid_rate < 0.70 (calibrated so Huitun sort=1 top-20 ad skew does not kill verified flagship brands)
    const pr = r.metrics_30d?.paid_rate;
    if (pr === null || pr === undefined) {
      const zeroMissFlagship = hasPain && knownBrand && noteCount === 0;
      if (!inBootstrap && !zeroMissFlagship) reasons.push('G2_paid_rate_missing');
    } else if (Number(pr) >= 0.70) {
      const verifiedKnownFlagship = hasPain && knownBrand && (noteCount >= 20 || orgSample >= 2);
      if (!verifiedKnownFlagship) reasons.push(`G2_paid_rate_high:${pr}`);
    }

    // Gate 3: demand or live pulse met
    const orgNotes = Number(r.metrics_30d?.organic_note_count ?? 0);
    const lowfan = Number(r.metrics_30d?.lowfan_hits_500 ?? 0);
    const medSlr = r.metrics_30d?.median_slr !== null && r.metrics_30d?.median_slr !== undefined ? Number(r.metrics_30d.median_slr) : 0;
    const trend = Number(r.metrics_30d?.heat_trend_7d_vs_30d ?? 0);
    const hitTodayPulse = hitsPulse([r.brand, r.canonical_name, ...(r.aliases || [])]);
    const demandOk = (orgNotes >= 30 && (lowfan >= 1 || medSlr >= 0.35 || hasPain))
      || (noteCount >= 15 && hasPain && knownBrand)
      || trend >= 1.5
      || hitTodayPulse
      || (inBootstrap && hasPain);
    if (!demandOk) reasons.push('G3_demand_or_pulse_not_met');

    // Gate 4: verified_real painpoints / questions required
    if (!hasPain) reasons.push('G4_no_verified_real_ammo');

    // Gate 5: priced tier known (low confidence is flagged for price-sensitive bloggers downstream)
    if (!r.price_tier || r.price_tier === 'unknown') reasons.push('G5_price_tier_unknown');

    // Gate 6: acid & mechanism tags populated
    if (typeof r.has_acid !== 'boolean' || !Array.isArray(r.mechanism_domains) || r.mechanism_domains.length < 1) {
      reasons.push('G6_missing_acid_or_mechanism_tags');
    }

    if (reasons.length === 0) {
      eligibleSkus.push({ ...r, hit_today_pulse: hitTodayPulse, in_legacy_bootstrap: inBootstrap });
    } else {
      rejectedSkus.push({ sku_id: r.sku_id, reasons });
    }
  }

  const eligibleActions = [];
  const rejectedActions = [];
  for (const a of actionMaster.records || []) {
    const reasons = [];
    const hasAmmo = a.evidence_tier === 'verified_real'
      && ((a.verified_misconceptions?.length || 0) > 0 || (a.real_reader_questions?.length || 0) > 0);
    const noteCount = Number(a.metrics_30d?.note_count ?? 0);
    const orgNotes = Number(a.metrics_30d?.organic_note_count ?? 0);
    const orgSample = Number(a.metrics_30d?.organic_sample_count ?? 0);
    if (a.status !== 'active') reasons.push(`G1_status:${a.status || 'unknown'}`);
    const pr = a.metrics_30d?.paid_rate;
    if (pr === null || pr === undefined) {
      if (!(orgSample >= 1 && hasAmmo)) reasons.push('G2_paid_rate_missing');
    } else if (Number(pr) >= 0.96 && !(orgSample >= 1 && hasAmmo)) {
      reasons.push(`G2_paid_rate_high:${pr}`);
    }
    const lowfan = Number(a.metrics_30d?.lowfan_hits_500 ?? 0);
    const medSlr = a.metrics_30d?.median_slr !== null && a.metrics_30d?.median_slr !== undefined ? Number(a.metrics_30d.median_slr) : 0;
    const hitTodayPulse = hitsPulse([a.canonical_name, ...(a.aliases || [])]);
    if (!((noteCount >= 40 && hasAmmo) || (orgNotes >= 20 && (lowfan >= 1 || medSlr >= 0.35)) || hitTodayPulse)) {
      reasons.push('G3_demand_or_pulse_not_met');
    }
    if (!hasAmmo) reasons.push('G4_no_verified_real_ammo');
    if (a.compliance_risk === 'high_medical_block') reasons.push('G5_compliance_blocked');
    if (!a.visual_demo_mode) reasons.push('G6_missing_visual_demo_mode');

    if (reasons.length === 0) {
      eligibleActions.push({ ...a, hit_today_pulse: hitTodayPulse });
    } else {
      rejectedActions.push({ action_id: a.action_id, reasons });
    }
  }

  const rejectReasonCounts = {};
  for (const rej of [...rejectedSkus, ...rejectedActions]) {
    for (const reason of rej.reasons) {
      const k = reason.split(':')[0];
      rejectReasonCounts[k] = (rejectReasonCounts[k] || 0) + 1;
    }
  }

  return {
    date,
    generatedAt: new Date().toISOString(),
    stats: {
      masterSkuTotal: (skuMaster.records || []).length,
      eligibleSkuCount: eligibleSkus.length,
      rejectedSkuCount: rejectedSkus.length,
      masterActionTotal: (actionMaster.records || []).length,
      eligibleActionCount: eligibleActions.length,
      rejectedActionCount: rejectedActions.length,
      rejectReasonCounts,
    },
    eligibleSkus,
    eligibleActions,
    table04Rows: eligibleSkus.map((s) => toV21Table04Row(s, date)),
    rejectedSummary: {
      skus: rejectedSkus.slice(0, 60),
      actions: rejectedActions.slice(0, 40),
    },
  };
}
