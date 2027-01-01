/**
 * Unified TopicSignal Hub (`src/engine/topic-signal-hub.mjs`).
 *
 * Normalizes signals from Fuxi (Huitun) AND optional external open-source layers
 * dropped under `data/signals/<date>/` or `data/signals/latest/`:
 *   - last30days-youtube.json  (overseas derm/pro videos + comment hooks)
 *   - we-mp-rss.json           (domestic derm/formulator/NMPA articles)
 *   - trendradar-events.json   (breaking regulatory/safety/myth-bust events)
 *   - inci-lens-cards.json     (local INCI compatibility/comedogenic/regulatory cards)
 *   - xhs-spotcheck.json       (low-frequency XHS MCP spot check comments)
 *   - manual-seed-refs.json    (operator-fed viral reference notes to clone)
 *
 * Computes cross-source resonance across ALL loaded layers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/csv.mjs';
import { inferCategoryFromText, inferMechanismDomains } from '../catalog/skincare-taxonomy.mjs';
import { extractCanonicalBrandsFromText } from './brand-pulse.mjs';

const EXTERNAL_SOURCE_FILES = [
  { file: 'last30days-youtube.json', source_layer: 'last30days_youtube', signal_type: 'overseas_early_trend' },
  { file: 'we-mp-rss.json', source_layer: 'we_mp_rss', signal_type: 'specialist_article' },
  { file: 'trendradar-events.json', source_layer: 'trendradar_event', signal_type: 'breaking_event' },
  { file: 'inci-lens-cards.json', source_layer: 'inci_lens', signal_type: 'ingredient_fact_card' },
  { file: 'xhs-spotcheck.json', source_layer: 'xhs_mcp_spotcheck', signal_type: 'live_comment_check' },
  { file: 'manual-seed-refs.json', source_layer: 'manual_ref', signal_type: 'operator_fed_viral' },
];

const CONCEPT_RESONANCE_KEYS = [
  ['retinol_a', /a醇|视黄醇|retinol|tretinoin|adapalene|阿达帕林|早c晚a/i],
  ['oil_skincare', /以油养肤|油养肤|面油|精华油|山茶花油/i],
  ['brighten_dull', /黑黄皮|冷白皮|美白|去黄|暗沉|提亮|烟酰胺|小白瓶|377|vc/i],
  ['barrier_repair', /屏障|泛红|敏感肌|敏肌|脂皮|退红|b5|修护|神经酰胺/i],
  ['pore_acne', /黑头|闭口|毛孔|水杨酸|果酸|壬二酸|杏仁酸|泥膜|刷酸/i],
  ['anti_aging', /抗初老|抗老|垮脸|淡纹|紧致|法令纹|玻色因|胜肽|胶原/i],
  ['sunscreen', /防晒|紫外线|光老化|晒黑|sunscreen/i],
  ['hand_body', /漫画手|护手|身体乳|全身美白|鸡皮/i],
  ['cleanse_makeup', /卸妆|乳化|洁面|洗面奶/i],
  ['immersive_routine', /沉浸式护肤|精简护肤|步骤顺序|湿敷/i],
  ['lip_care', /唇膏|唇炎|润唇|干裂/i],
  ['regulatory_safety', /央视|曝光|违禁|召回|致癌|假货|药监|面瘫/i],
];

function detectConceptKeys(text = '') {
  const s = String(text || '');
  const out = [];
  for (const [k, re] of CONCEPT_RESONANCE_KEYS) {
    if (re.test(s)) out.push(k);
  }
  return out;
}

export function loadExternalSignals({ fuxiRoot = null, date = '' } = {}) {
  if (!fuxiRoot) return { loadedSources: [], signals: [] };
  const dirs = [
    date ? path.join(fuxiRoot, 'data/signals', date) : null,
    path.join(fuxiRoot, 'data/signals/latest'),
  ].filter(Boolean);
  const loadedSources = [];
  const signals = [];
  const seenFiles = new Set();

  for (const spec of EXTERNAL_SOURCE_FILES) {
    for (const dir of dirs) {
      const fp = path.join(dir, spec.file);
      if (!fs.existsSync(fp) || seenFiles.has(spec.file)) continue;
      const raw = readJson(fp, null);
      const items = Array.isArray(raw) ? raw : (raw?.items || raw?.signals || raw?.entries || []);
      if (!Array.isArray(items) || items.length === 0) continue;
      seenFiles.add(spec.file);
      loadedSources.push({ source_layer: spec.source_layer, file: fp, count: items.length });
      items.forEach((it, idx) => {
        const title = String(it.title || it.keyword_or_title || it.keyword || '').trim();
        if (!title) return;
        const text = `${title} ${it.summary || ''} ${it.comment_insight || ''} ${(it.ingredients || []).join(' ')}`;
        signals.push({
          signal_id: it.signal_id || `EXT-${spec.source_layer.toUpperCase()}-${String(idx + 1).padStart(3, '0')}`,
          source_layer: spec.source_layer,
          signal_type: it.signal_type || spec.signal_type,
          keyword_or_title: title,
          summary: String(it.summary || it.comment_insight || it.angle_hint || '').slice(0, 280),
          brands: Array.isArray(it.brands) && it.brands.length ? it.brands : extractCanonicalBrandsFromText(text),
          category: it.category || inferCategoryFromText(text),
          mechanism_domains: inferMechanismDomains(text),
          concept_keys: detectConceptKeys(text),
          heat_raw: Number(it.views || it.likes || it.heat_raw || it.heat_value || 0) || 0,
          heat_normalized: Math.min(100, Number(it.heat_normalized ?? (it.views ? Math.round(Math.log10(Math.max(10, it.views)) * 16) : 55))),
          evidence_refs: Array.isArray(it.evidence_refs) ? it.evidence_refs : [],
          url: String(it.url || it.note_url || ''),
          published_at: String(it.published_at || it.date || date || ''),
          verified_status: it.verified_status || (spec.source_layer === 'inci_lens' ? 'snapshot_2016_verify_nmpa' : 'external_fetched'),
          format_fit: it.format_fit || 'image_text_adaptable',
          ad_risk_level: it.ad_risk_level || 'clean',
          compliance_notes: String(it.compliance_notes || (spec.source_layer === 'inci_lens' ? '基于2016 CosIng快照，发布前请核对现行NMPA/CosIng法规' : '')),
          raw_meta: it,
        });
      });
    }
  }
  return { loadedSources, signals };
}

/**
 * Unifies Fuxi signals + optional external signals and computes cross-source resonance map.
 */
export function buildTopicSignalHub({
  date = '',
  hotwordClusters = [],
  brandPulse = { brands: [], categories: [] },
  benchmarks = [],
  searchProbes = [],
  eligibleActions = [],
  externalSignals = null,
  fuxiRoot = null,
} = {}) {
  const ext = externalSignals || loadExternalSignals({ fuxiRoot, date });
  const signals = [];

  for (const hc of hotwordClusters || []) {
    const text = `${hc.canonical_keyword} ${hc.query_hint || ''} ${(hc.members || []).map((m) => m.raw_keyword).join(' ')}`;
    signals.push({
      signal_id: `SIG-HW-${hc.cluster_id}`,
      source_layer: 'fuxi_hotword_cluster',
      signal_type: hc.signal_class || 'pain_method_trend',
      keyword_or_title: hc.canonical_keyword,
      summary: `簇主词=${hc.canonical_keyword}，成员=${hc.distinct_member_count}，最高热度=${hc.max_heat}，最高涨幅=${hc.max_delta_pct}%（非求和计分）`,
      brands: hc.brand_hint ? [hc.brand_hint] : extractCanonicalBrandsFromText(text),
      category: hc.category || '其他护肤',
      mechanism_domains: hc.mechanism_domains || inferMechanismDomains(text),
      concept_keys: detectConceptKeys(text),
      heat_raw: hc.max_heat,
      heat_normalized: hc.cluster_score,
      evidence_refs: hc.evidence_refs || [],
      url: '',
      published_at: date,
      verified_status: hc.suspected_ad_wave ? 'huitun_hotword_ad_wave_flagged' : 'huitun_hotword_verified',
      format_fit: 'image_text_adaptable',
      ad_risk_level: hc.suspected_ad_wave ? 'gray_zone' : 'clean',
      compliance_notes: hc.image_text_note || '',
    });
  }

  for (const b of (brandPulse?.brands || []).filter((x) => x.boost_window || x.pulse_state === 'rising')) {
    const text = `${b.brand} ${(b.categories || []).join(' ')} ${(b.sample_titles || []).join(' ')}`;
    signals.push({
      signal_id: `SIG-BP-${b.brand}`,
      source_layer: 'fuxi_brand_pulse',
      signal_type: b.boost_window ? 'brand_boost_window' : 'brand_rising',
      keyword_or_title: `${b.brand}${b.boost_window ? ' 推流窗口' : ' 热度上升'}`,
      summary: (b.boost_reasons || []).join(' / ') || `tier=${b.tier_label} heat=${b.brand_heat_score}`,
      brands: [b.brand],
      category: b.categories?.[0] || '其他护肤',
      mechanism_domains: inferMechanismDomains(text),
      concept_keys: detectConceptKeys(text),
      heat_raw: b.hotword_heat || b.avg_viral_likes || 0,
      heat_normalized: b.brand_heat_score,
      evidence_refs: b.evidence_refs || [],
      url: '',
      published_at: date,
      verified_status: b.boost_window ? 'proxy_detected_verify_post_publish' : 'huitun_pulse',
      format_fit: 'image_text_adaptable',
      ad_risk_level: 'clean',
      compliance_notes: (b.soft_warnings || []).join('；'),
    });
  }

  for (const bm of benchmarks || []) {
    if (bm.ad_risk_level === 'hard_ad_rejected') continue;
    const text = `${bm.title || ''} ${bm.sku_anchor || ''} ${bm.hot_comment_question || ''}`;
    signals.push({
      signal_id: `SIG-BM-${bm.ev_id}`,
      source_layer: 'fuxi_viral_bench',
      signal_type: bm.signal_bucket || 'organic_replicable',
      keyword_or_title: bm.title || '',
      summary: `赞=${bm.likes ?? 0} 藏=${bm.saves ?? 0} 粉=${bm.follower_count ?? '?'} SLR=${bm.slr ?? '—'}`,
      brands: extractCanonicalBrandsFromText(text),
      category: inferCategoryFromText(text),
      mechanism_domains: inferMechanismDomains(text),
      concept_keys: detectConceptKeys(text),
      heat_raw: Number(bm.likes || 0) || 0,
      heat_normalized: Math.min(100, Math.round(Math.log10(Math.max(10, Number(bm.likes || 10))) * 24)),
      evidence_refs: [bm.ev_id],
      url: bm.note_url || '',
      published_at: bm.date || date,
      verified_status: 'huitun_viral_verified',
      format_fit: 'image_text_adaptable',
      ad_risk_level: bm.ad_risk_level || 'clean',
      compliance_notes: '',
    });
  }

  for (const p of (searchProbes || []).filter((x) => !x.mismatchQuarantined && x.group !== 'control' && x.supply_band === 'sweet_spot')) {
    const text = p.keyword || '';
    signals.push({
      signal_id: `SIG-SP-${p.ev_id}`,
      source_layer: 'fuxi_search_sweet_spot',
      signal_type: 'search_sweet_spot',
      keyword_or_title: p.keyword,
      summary: `30d篇数=${p.search_note_count_30d} Top5中位SLR=${p.top5_median_slr ?? '—'} 投流率=${p.paid_rate_top5 ?? '—'}`,
      brands: extractCanonicalBrandsFromText(text),
      category: inferCategoryFromText(text),
      mechanism_domains: inferMechanismDomains(text),
      concept_keys: detectConceptKeys(text),
      heat_raw: Number(p.search_note_count_30d || 0),
      heat_normalized: 65,
      evidence_refs: [p.ev_id],
      url: '',
      published_at: date,
      verified_status: 'huitun_search_verified',
      format_fit: 'image_text_adaptable',
      ad_risk_level: p.ad_risk_level || 'clean',
      compliance_notes: '',
    });
  }

  for (const act of eligibleActions || []) {
    const text = `${act.canonical_name || ''} ${(act.aliases || []).join(' ')}`;
    signals.push({
      signal_id: `SIG-ACT-${act.action_id}`,
      source_layer: 'fuxi_action_method',
      signal_type: 'action_method',
      keyword_or_title: act.canonical_name,
      summary: (act.verified_misconceptions || []).join(' / ').slice(0, 140),
      brands: [],
      category: inferCategoryFromText(text),
      mechanism_domains: inferMechanismDomains(text),
      concept_keys: detectConceptKeys(text),
      heat_raw: Number(act.metrics_30d?.note_count || 0),
      heat_normalized: 58,
      evidence_refs: [`EV-ACT-${act.action_id}`],
      url: '',
      published_at: date,
      verified_status: 'catalog_action_active',
      format_fit: 'image_text_adaptable',
      ad_risk_level: 'clean',
      compliance_notes: act.compliance_guardrail || '',
    });
  }

  // Append external open-source signals
  signals.push(...(ext.signals || []));

  // Build cross-source resonance by concept key & canonical brand
  const conceptSources = new Map();
  const brandSources = new Map();
  for (const s of signals) {
    for (const ck of s.concept_keys || []) {
      if (!conceptSources.has(ck)) conceptSources.set(ck, new Set());
      conceptSources.get(ck).add(s.source_layer);
    }
    for (const b of s.brands || []) {
      if (!brandSources.has(b)) brandSources.set(b, new Set());
      brandSources.get(b).add(s.source_layer);
    }
  }

  const getCrossSourceInfo = (text = '', brands = []) => {
    const cKeys = detectConceptKeys(text);
    const layers = new Set();
    const matchedConcepts = [];
    for (const ck of cKeys) {
      const set = conceptSources.get(ck);
      if (set && set.size >= 2) {
        matchedConcepts.push(ck);
        for (const l of set) layers.add(l);
      }
    }
    const matchedBrands = [];
    for (const b of brands) {
      const set = brandSources.get(b);
      if (set && set.size >= 2) {
        matchedBrands.push(b);
        for (const l of set) layers.add(l);
      }
    }
    return {
      concept_keys: cKeys,
      matched_sources: [...layers],
      cross_source_count: layers.size,
      matched_concepts: matchedConcepts,
      matched_brands: matchedBrands,
      resonance_bonus: Math.min(12, Math.max(0, layers.size - 1) * 4),
    };
  };

  const layerCounts = {};
  for (const s of signals) layerCounts[s.source_layer] = (layerCounts[s.source_layer] || 0) + 1;

  return {
    date,
    generatedAt: new Date().toISOString(),
    loadedExternalSources: ext.loadedSources || [],
    layerCounts,
    totalSignals: signals.length,
    crossSourceConcepts: [...conceptSources.entries()]
      .filter(([, set]) => set.size >= 2)
      .map(([concept, set]) => ({ concept, source_count: set.size, sources: [...set] }))
      .sort((a, b) => b.source_count - a.source_count),
    crossSourceBrands: [...brandSources.entries()]
      .filter(([, set]) => set.size >= 2)
      .map(([brand, set]) => ({ brand, source_count: set.size, sources: [...set] }))
      .sort((a, b) => b.source_count - a.source_count),
    externalSignals: ext.signals || [],
    signals,
    getCrossSourceInfo,
  };
}
