/**
 * Atomic JSON store & idempotent bootstrap for Library 1 (Master Catalog).
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseCSV, parseNum, readJson } from '../lib/csv.mjs';
import {
  RE_GIVEAWAY_CHALLENGE,
  RE_NON_SKINCARE_EXCLUDE,
  SEED_SKINCARE_ACTIONS,
  canonicalizeBrand,
  detectHasAcid,
  inferMechanismDomains,
  inferSeasonality,
} from './skincare-taxonomy.mjs';
import { cleanCandidateName } from './entity-extractor.mjs';

export function CATALOG_PATHS(fuxiRoot) {
  const dir = path.join(fuxiRoot, 'data/catalog');
  return {
    dir,
    skuMaster: path.join(dir, 'sku-master.json'),
    actionMaster: path.join(dir, 'action-master.json'),
    priceOverrides: path.join(dir, 'price-overrides.json'),
    discoveryStaging: path.join(dir, 'discovery-staging.json'),
    scoutState: path.join(dir, 'scout-state.json'),
    projectionsDir: path.join(dir, 'projections'),
  };
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadSkuMaster(fuxiRoot) {
  return readJson(CATALOG_PATHS(fuxiRoot).skuMaster, {
    schema_version: '1.0',
    track_id: 'skincare',
    updatedAt: null,
    records: [],
  });
}

export function saveSkuMaster(fuxiRoot, doc) {
  const out = {
    schema_version: '1.0',
    track_id: 'skincare',
    updatedAt: new Date().toISOString(),
    records: doc.records || [],
  };
  writeJsonAtomic(CATALOG_PATHS(fuxiRoot).skuMaster, out);
  return out;
}

export function loadActionMaster(fuxiRoot) {
  return readJson(CATALOG_PATHS(fuxiRoot).actionMaster, {
    schema_version: '1.0',
    track_id: 'skincare',
    updatedAt: null,
    records: [],
  });
}

export function saveActionMaster(fuxiRoot, doc) {
  const out = {
    schema_version: '1.0',
    track_id: 'skincare',
    updatedAt: new Date().toISOString(),
    records: doc.records || [],
  };
  writeJsonAtomic(CATALOG_PATHS(fuxiRoot).actionMaster, out);
  return out;
}

export function loadPriceOverrides(fuxiRoot) {
  return readJson(CATALOG_PATHS(fuxiRoot).priceOverrides, {
    overrides: {},
    blacklisted_skus: [],
    blacklisted_brands: [],
  });
}

export function savePriceOverrides(fuxiRoot, doc) {
  const out = {
    overrides: doc.overrides || {},
    blacklisted_skus: [...new Set(doc.blacklisted_skus || [])],
    blacklisted_brands: [...new Set(doc.blacklisted_brands || [])],
  };
  writeJsonAtomic(CATALOG_PATHS(fuxiRoot).priceOverrides, out);
  return out;
}

export function loadDiscoveryStaging(fuxiRoot) {
  return readJson(CATALOG_PATHS(fuxiRoot).discoveryStaging, {
    schema_version: '1.0',
    updatedAt: null,
    skus: {},
    actions: {},
  });
}

export function saveDiscoveryStaging(fuxiRoot, doc) {
  const out = {
    schema_version: '1.0',
    updatedAt: new Date().toISOString(),
    skus: doc.skus || {},
    actions: doc.actions || {},
  };
  writeJsonAtomic(CATALOG_PATHS(fuxiRoot).discoveryStaging, out);
  return out;
}

export function pruneCatalogNoise(fuxiRoot, { dryRun = false } = {}) {
  const skuDoc = loadSkuMaster(fuxiRoot);
  const overrides = loadPriceOverrides(fuxiRoot);
  const blacklistSet = new Set(overrides.blacklisted_skus || []);

  const kept = [];
  const removedItems = [];
  const renamedItems = [];
  const mergedDuplicates = [];
  const seenBrandCanonical = new Map();

  for (const r of skuDoc.records || []) {
    if (r.discovered_from === 'manual') {
      const k = `${String(r.brand || '').toLowerCase()}::${String(r.canonical_name || '').toLowerCase()}`;
      seenBrandCanonical.set(k, r);
      kept.push(r);
      continue;
    }
    const text = `${r.brand || ''} ${r.canonical_name || ''}`;
    const isHexBrand = /^(?:[a-f0-9]{16,}|\d+)$/i.test(String(r.brand || '').trim());
    const isNonSkincare = RE_NON_SKINCARE_EXCLUDE.test(text);
    const isGiveaway = RE_GIVEAWAY_CHALLENGE.test(text) || /惊喜派送|🎁/.test(text);
    const hasHardNameNoise = /扒一扒|消耗面膜|大牌精华|值不值|踩雷|红黑榜|合集|真假/.test(String(r.canonical_name || ''));
    if (isHexBrand || isNonSkincare || isGiveaway) {
      removedItems.push({ sku_id: r.sku_id, brand: r.brand, canonical_name: r.canonical_name, reason: isHexBrand ? 'hex_brand' : isNonSkincare ? 'non_skincare' : 'giveaway' });
      if (isNonSkincare || isGiveaway) blacklistSet.add(r.sku_id);
      continue;
    }
    if (hasHardNameNoise) {
      const stripped = String(r.canonical_name || '')
        .replace(/扒一扒|消耗|大牌|值不值|踩雷|红黑榜|合集|真假/g, '')
        .trim();
      const reclean = cleanCandidateName(stripped, r.brand || '');
      if (!reclean) {
        removedItems.push({ sku_id: r.sku_id, brand: r.brand, canonical_name: r.canonical_name, reason: 'colloquial_name_noise' });
        continue;
      }
      renamedItems.push({ sku_id: r.sku_id, from: r.canonical_name, to: reclean });
      r.canonical_name = reclean;
    }
    const cleaned = cleanCandidateName(r.canonical_name || '', r.brand || '');
    if (!cleaned) {
      removedItems.push({ sku_id: r.sku_id, brand: r.brand, canonical_name: r.canonical_name, reason: 'failed_clean_candidate' });
      continue;
    }
    if (cleaned !== r.canonical_name) {
      renamedItems.push({ sku_id: r.sku_id, from: r.canonical_name, to: cleaned });
      r.canonical_name = cleaned;
    }
    // Alias merge duplicate (same brand + canonical_name)
    const dedupKey = `${String(r.brand || '').toLowerCase()}::${String(r.canonical_name || '').toLowerCase()}`;
    const prev = seenBrandCanonical.get(dedupKey);
    if (prev) {
      prev.aliases = [...new Set([...(prev.aliases || []), ...(r.aliases || []), r.canonical_name])];
      mergedDuplicates.push({ dropped_sku_id: r.sku_id, merged_into: prev.sku_id, name: `${r.brand} ${r.canonical_name}` });
      continue;
    }
    seenBrandCanonical.set(dedupKey, r);
    kept.push(r);
  }

  const staging = loadDiscoveryStaging(fuxiRoot);
  let stagingRemoved = 0;
  const cleanStagingSkus = {};
  for (const [k, v] of Object.entries(staging.skus || {})) {
    const t = `${v.brand || ''} ${v.canonical_name || ''}`;
    const isHex = /^(?:[a-f0-9]{16,}|\d+)$/i.test(String(v.brand || '').trim());
    if (isHex || RE_NON_SKINCARE_EXCLUDE.test(t) || RE_GIVEAWAY_CHALLENGE.test(t) || /扒一扒|消耗面膜|大牌精华|值不值|踩雷|红黑榜/.test(t)) {
      stagingRemoved++;
      continue;
    }
    cleanStagingSkus[k] = v;
  }

  if (!dryRun) {
    saveSkuMaster(fuxiRoot, { records: kept });
    savePriceOverrides(fuxiRoot, {
      ...overrides,
      blacklisted_skus: [...blacklistSet],
    });
    if (stagingRemoved > 0) {
      saveDiscoveryStaging(fuxiRoot, { ...staging, skus: cleanStagingSkus });
    }
  }

  return {
    dryRun,
    removedCount: removedItems.length,
    removedIds: removedItems.map((x) => x.sku_id),
    removedItems,
    renamedCount: renamedItems.length,
    renamedItems,
    mergedCount: mergedDuplicates.length,
    mergedDuplicates,
    stagingRemoved,
    remainingTotal: kept.length,
  };
}

export function loadScoutState(fuxiRoot) {
  return readJson(CATALOG_PATHS(fuxiRoot).scoutState, {
    mode: 'idle',
    updatedAt: null,
    dayKey: null,
    requestsToday: 0,
    cursors: {
      hotwordPage: 1,
      stemIdx: 0,
      brandIdx: 0,
      goodsCatIdx: 0,
      hotNotePage: 1,
    },
    lastCycle: null,
  });
}

export function saveScoutState(fuxiRoot, state) {
  const out = { ...state, updatedAt: new Date().toISOString() };
  writeJsonAtomic(CATALOG_PATHS(fuxiRoot).scoutState, out);
  return out;
}

function addDaysIsoDate(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function findLatest04InboxDate(fuxiRoot) {
  const inboxRoot = path.join(fuxiRoot, 'data/inbox');
  if (!fs.existsSync(inboxRoot)) return null;
  const dirs = fs.readdirSync(inboxRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(inboxRoot, d, '04_sku_heat_and_painpoints.csv')))
    .sort()
    .reverse();
  return dirs[0] || null;
}

export function bootstrapCatalogFromInbox({ fuxiRoot, date = null }) {
  const paths = CATALOG_PATHS(fuxiRoot);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.mkdirSync(paths.projectionsDir, { recursive: true });

  if (!fs.existsSync(paths.priceOverrides)) {
    writeJsonAtomic(paths.priceOverrides, {
      overrides: {},
      blacklisted_skus: [],
      blacklisted_brands: [],
    });
  }

  const targetDate = date && fs.existsSync(path.join(fuxiRoot, 'data/inbox', date, '04_sku_heat_and_painpoints.csv'))
    ? date
    : findLatest04InboxDate(fuxiRoot);
  if (!targetDate) {
    throw new Error('No inbox 04_sku_heat_and_painpoints.csv found to bootstrap catalog.');
  }

  const nowIso = new Date().toISOString();
  const bootstrapUntil = addDaysIsoDate(targetDate, 14);
  const csvPath = path.join(fuxiRoot, 'data/inbox', targetDate, '04_sku_heat_and_painpoints.csv');
  const { rows } = parseCSV(fs.readFileSync(csvPath, 'utf8'));

  const skuDoc = loadSkuMaster(fuxiRoot);
  const skuMap = new Map((skuDoc.records || []).map((r) => [r.sku_id, r]));
  let skusAdded = 0;
  let skusUpdated = 0;

  for (const r of rows) {
    const skuId = String(r.sku_id || '').trim();
    if (!skuId) continue;
    const prev = skuMap.get(skuId);
    const brand = canonicalizeBrand(r.brand || '') || String(r.brand || '').trim();
    const productName = String(r.product_name || '').trim();
    const category = String(r.category || '其他护肤').trim();
    const priceTier = String(r.price_tier || '').trim() || 'unknown';
    const pains = String(r.top_pain_points || '').trim();
    const qs = String(r.top_buying_questions || '').trim();
    const ver = String(r.version_change_or_promo || '').trim();
    const isVerified = r.painpoint_evidence_tier === 'verified_real'
      || (/^【实采|^【灰豚实采/.test(pains) && pains.length > 4);
    const hasVerControversy = Boolean(
      ver && !/常规核价\/版本待运营确认/.test(ver) && /实采|对比|改版|变稀|新版|旧版|换版|停产|代|DUO\+M|Soft|香型混杂/i.test(ver)
    );
    const hotRank = parseNum(r.hot1000_rank);
    const hotHeat = parseNum(r.hot1000_heat);

    // Build alias list including nickname inside parentheses e.g. （大白罐）
    const aliases = new Set([`${brand}${productName}`]);
    const parenMatch = productName.match(/[（(]([^）)]+)[）)]/);
    if (parenMatch) {
      aliases.add(parenMatch[1].trim());
      aliases.add(`${brand}${parenMatch[1].trim()}`);
    }
    const cleanName = productName.replace(/[（(][^）)]+[）)]/g, '').trim();
    if (cleanName && cleanName !== productName) aliases.add(`${brand}${cleanName}`);

    if (!prev) {
      const fullText = `${brand} ${productName} ${category} ${pains} ${ver}`;
      skuMap.set(skuId, {
        sku_id: skuId,
        brand,
        canonical_name: productName,
        aliases: [...aliases].filter(Boolean),
        track_id: 'skincare',
        category_l2: category,
        huitun_cat_id: null,
        price_cny: null,
        price_range: priceTier !== 'unknown' ? priceTier : '',
        price_tier: priceTier,
        price_source: priceTier !== 'unknown' ? 'legacy_csv_seed' : 'brand_prior',
        price_confidence: priceTier !== 'unknown' ? 'medium' : 'low',
        price_checked_at: null,
        matched_shop: '',
        key_ingredients: [],
        has_acid: detectHasAcid(fullText),
        mechanism_domains: inferMechanismDomains(fullText),
        skin_type_fit: [],
        seasonality: inferSeasonality(category, fullText),
        metrics_30d: {
          note_count: 0,
          organic_note_count: 0,
          paid_rate: null,
          median_slr: null,
          lowfan_hits_500: 0,
          notes_7d: 0,
          heat_trend_7d_vs_30d: null,
        },
        evidence_tier: isVerified ? 'verified_real' : 'generic_pending',
        verified_pain_points: isVerified && pains ? [pains] : [],
        version_controversy: hasVerControversy ? [ver] : [],
        real_buying_questions: isVerified && qs ? [qs] : [],
        top_benchmark_refs: [],
        status: isVerified ? 'active' : 'observed',
        refresh_tier: (!isVerified || hasVerControversy || hotRank) ? 'S' : 'A',
        legacy_bootstrap: isVerified,
        legacy_bootstrap_until: isVerified ? bootstrapUntil : null,
        legacy_operator_id: r.operator_id || 'OP_SEED',
        hot1000_rank: hotRank,
        hot1000_heat: hotHeat,
        local_asset_status: r.local_asset_status || 'missing',
        discovered_from: 'manual',
        first_seen_at: nowIso,
        last_refreshed_at: null,
        low_heat_streak: 0,
        status_reason: isVerified ? 'bootstrapped_verified_active' : 'bootstrapped_pending_enrich',
      });
      skusAdded++;
    } else {
      // Idempotent merge: NEVER clobber scout-enriched fields!
      const mergedAliases = new Set([...(prev.aliases || []), ...aliases]);
      prev.aliases = [...mergedAliases].filter(Boolean);
      if (hotRank && !prev.hot1000_rank) prev.hot1000_rank = hotRank;
      if (hotHeat && !prev.hot1000_heat) prev.hot1000_heat = hotHeat;
      if (isVerified && prev.evidence_tier !== 'verified_real') {
        prev.evidence_tier = 'verified_real';
        prev.verified_pain_points = pains ? [pains] : prev.verified_pain_points;
        prev.real_buying_questions = qs ? [qs] : prev.real_buying_questions;
      }
      skuMap.set(skuId, prev);
      skusUpdated++;
    }
  }

  saveSkuMaster(fuxiRoot, { records: [...skuMap.values()] });

  // Seed 20 skincare actions idempotently
  const actDoc = loadActionMaster(fuxiRoot);
  const actMap = new Map((actDoc.records || []).map((r) => [r.action_id, r]));
  let actionsAdded = 0;

  for (const seed of SEED_SKINCARE_ACTIONS) {
    if (actMap.has(seed.action_id)) continue;
    actMap.set(seed.action_id, {
      ...seed,
      track_id: 'skincare',
      metrics_30d: {
        note_count: 0,
        organic_note_count: 0,
        paid_rate: null,
        median_slr: null,
        lowfan_hits_500: 0,
      },
      evidence_tier: 'empty',
      verified_misconceptions: [],
      real_reader_questions: [],
      top_benchmark_refs: [],
      status: 'observed',
      refresh_tier: 'S',
      low_heat_streak: 0,
      first_seen_at: nowIso,
      last_refreshed_at: null,
      status_reason: 'seeded_awaiting_huitun_validation',
    });
    actionsAdded++;
  }

  saveActionMaster(fuxiRoot, { records: [...actMap.values()] });

  return {
    sourceDate: targetDate,
    bootstrapUntil,
    skusAdded,
    skusUpdated,
    totalSkus: skuMap.size,
    actionsAdded,
    totalActions: actMap.size,
  };
}

export function summarizeCatalog(fuxiRoot) {
  const skuDoc = loadSkuMaster(fuxiRoot);
  const actDoc = loadActionMaster(fuxiRoot);
  const scoutState = loadScoutState(fuxiRoot);
  const staging = loadDiscoveryStaging(fuxiRoot);

  const countBy = (arr, fn) => {
    const out = {};
    for (const x of arr) {
      const k = String(fn(x) ?? 'unknown');
      out[k] = (out[k] || 0) + 1;
    }
    return out;
  };

  return {
    skuUpdatedAt: skuDoc.updatedAt,
    actionUpdatedAt: actDoc.updatedAt,
    skus: {
      total: (skuDoc.records || []).length,
      byStatus: countBy(skuDoc.records || [], (r) => r.status),
      byRefreshTier: countBy(skuDoc.records || [], (r) => r.refresh_tier),
      byEvidenceTier: countBy(skuDoc.records || [], (r) => r.evidence_tier),
      byPriceTier: countBy(skuDoc.records || [], (r) => r.price_tier),
      byPriceSource: countBy(skuDoc.records || [], (r) => r.price_source),
    },
    actions: {
      total: (actDoc.records || []).length,
      byStatus: countBy(actDoc.records || [], (r) => r.status),
      byEvidenceTier: countBy(actDoc.records || [], (r) => r.evidence_tier),
      byType: countBy(actDoc.records || [], (r) => r.action_type),
    },
    staging: {
      skus: Object.keys(staging.skus || {}).length,
      actions: Object.keys(staging.actions || {}).length,
      updatedAt: staging.updatedAt,
    },
    scout: {
      mode: scoutState.mode,
      updatedAt: scoutState.updatedAt,
      dayKey: scoutState.dayKey,
      requestsToday: scoutState.requestsToday,
      lastCycle: scoutState.lastCycle,
    },
  };
}
