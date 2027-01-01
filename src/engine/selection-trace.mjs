/**
 * Full-pipeline selection provenance & audit trace (`src/engine/selection-trace.mjs`).
 *
 * Stored in the backend (`data/runs/<date>/selection-trace.json` and sidecar
 * `outbox/<date>/selection-trace.json`) so operators/devs can inspect EXACTLY
 * why every topic was selected, ranked, downgraded, warned, or blocked — without
 * leaking internal fields into ShowMe's Topic Brief v3.0 schema.
 */

export function buildSelectionTracePayload({
  date = '',
  engineVersion = 'fuxi-v5.0',
  hotwordReport = null,
  brandPulse = null,
  signalHub = null,
  rawSeedCount = 0,
  rejectedSeeds = [],
  grayZoneQueue = [],
  perBloggerDecisions = {},
  seedLedger = [],
  rollingBenchMeta = null,
  dryGoodsGaps = null,
} = {}) {
  const allPicked = Object.values(perBloggerDecisions).flatMap((b) => b.selected_top3 || []);
  const multiSkuCount = allPicked.filter((x) => (x.sku_count || 0) >= 2).length;
  const hotwordOrTrendCount = allPicked.filter((x) => ['hotword_trend_cluster', 'brand_boost_window', 'category_roundup', 'brand_full_line', 'action_method', 'external_signal', 'angle_evergreen_blue_ocean'].includes(x.source_kind)).length;
  const softCautionCount = allPicked.filter((x) => (x.soft_warnings || []).some((w) => w.includes('SOFT_AD_CAUTION'))).length;
  const angleHitCount = allPicked.filter((x) => (x.angle_ids_used || []).length > 0).length;
  const lightBridgeCount = allPicked.filter((x) => x.dry_goods_tier === 'light_bridge').length;
  const totalSlotsSkipped = Object.values(perBloggerDecisions).reduce((acc, b) => acc + Math.max(0, 3 - (b.selected_top3 || []).length), 0);

  return {
    schema_version: '1.1',
    engine_version: engineVersion,
    date,
    generatedAt: new Date().toISOString(),
    rolling_benchmark_meta: rollingBenchMeta || null,
    summary: {
      raw_seeds_generated: rawSeedCount,
      rejected_hard_ad_or_l0: rejectedSeeds.length,
      gray_zone_blocked_from_top_slots: grayZoneQueue.length,
      total_top3_selected: allPicked.length,
      total_slots_skipped: totalSlotsSkipped,
      multi_sku_selected_count: multiSkuCount,
      multi_sku_share_pct: allPicked.length ? Math.round((multiSkuCount / allPicked.length) * 1000) / 10 : 0,
      trend_or_roundup_selected_count: hotwordOrTrendCount,
      trend_or_roundup_share_pct: allPicked.length ? Math.round((hotwordOrTrendCount / allPicked.length) * 1000) / 10 : 0,
      angle_hit_count: angleHitCount,
      angle_hit_share_pct: allPicked.length ? Math.round((angleHitCount / allPicked.length) * 1000) / 10 : 0,
      light_bridge_selected_count: lightBridgeCount,
      dry_goods_gaps_count: dryGoodsGaps?.gaps?.length || 0,
      soft_ad_caution_surfaced_count: softCautionCount,
      hotword_clusters_kept: hotwordReport?.clusters?.length || 0,
      hotword_raw_dropped_noise: hotwordReport?.totalDropped || 0,
      unmapped_hotword_fragments_count: hotwordReport?.unmappedFragments?.length || 0,
      boost_window_brands: brandPulse?.summary?.boostWindowBrands || [],
      active_category_resonances: brandPulse?.summary?.activeCategoryResonances || [],
      external_sources_loaded: (signalHub?.loadedExternalSources || []).map((s) => `${s.source_layer}(${s.count})`),
      cross_source_concepts_count: (signalHub?.crossSourceConcepts || []).length,
    },
    hotword_audit: hotwordReport ? {
      total_raw: hotwordReport.totalRaw,
      total_kept_normalized: hotwordReport.totalKeptNormalized,
      total_dropped: hotwordReport.totalDropped,
      top_clusters: (hotwordReport.clusters || []).slice(0, 15).map((c) => ({
        cluster_id: c.cluster_id,
        canonical_keyword: c.canonical_keyword,
        signal_class: c.signal_class,
        cluster_score: c.cluster_score,
        max_heat: c.max_heat,
        max_delta_pct: c.max_delta_pct,
        distinct_member_count: c.distinct_member_count,
        resonance_bonus: c.resonance_bonus,
        suspected_ad_wave: c.suspected_ad_wave,
        members: (c.members || []).map((m) => m.raw_keyword),
      })),
      dropped_samples: (hotwordReport.droppedNoise || []).slice(0, 40),
      unmapped_fragments: (hotwordReport.unmappedFragments || []).slice(0, 30),
    } : null,
    dry_goods_gaps_summary: dryGoodsGaps ? {
      total_detected: dryGoodsGaps.total_detected,
      gaps: dryGoodsGaps.gaps,
    } : null,
    brand_pulse_summary: brandPulse?.summary || null,
    signal_hub_summary: signalHub ? {
      layer_counts: signalHub.layerCounts,
      cross_source_concepts: (signalHub.crossSourceConcepts || []).slice(0, 12),
      cross_source_brands: (signalHub.crossSourceBrands || []).slice(0, 12),
    } : null,
    rejected_hard_ad_or_l0: rejectedSeeds,
    gray_zone_review_queue: grayZoneQueue,
    per_blogger_decisions: perBloggerDecisions,
    seed_ledger: seedLedger,
  };
}
