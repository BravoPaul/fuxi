import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHotwordClusters } from '../src/engine/hotword-cluster.mjs';
import { buildBrandPulse, extractCanonicalBrandsFromText, normalizeBrandAlias } from '../src/engine/brand-pulse.mjs';
import { buildTopicSignalHub } from '../src/engine/topic-signal-hub.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('v4.5 hotword-cluster repairs truncations, drops ASMR/noise/promo, and scores non-additively', () => {
  const res = buildHotwordClusters([
    { ev_id: 'HW1', keyword: '老面', heat_value: 58642, heat_delta_pct: 99.5, skincare_share_pct: 98.6, board_note_count: 729 },
    { ev_id: 'HW2', keyword: '抗老面霜', heat_value: 58009, heat_delta_pct: 15.8, skincare_share_pct: 99.6, board_note_count: 719 },
    { ev_id: 'HW3', keyword: '沉浸式护肤asmr', heat_value: 53729, heat_delta_pct: 99.8, skincare_share_pct: 55.6, board_note_count: 10 },
    { ev_id: 'HW4', keyword: '沉浸式护肤', heat_value: 64504, heat_delta_pct: 79.2, skincare_share_pct: 75.4, board_note_count: 508 },
    { ev_id: 'HW5', keyword: '油养', heat_value: 39074, heat_delta_pct: 26.7, skincare_share_pct: 81.6, board_note_count: 971 },
    { ev_id: 'HW6', keyword: '以油养肤', heat_value: 37306, heat_delta_pct: 27.5, skincare_share_pct: 81.4, board_note_count: 912 },
    { ev_id: 'HW7', keyword: '油养肤', heat_value: 37419, heat_delta_pct: 26.4, skincare_share_pct: 81.5, board_note_count: 916 },
    { ev_id: 'HW8', keyword: '从黑黄皮逆袭冷白皮', heat_value: 13817, heat_delta_pct: 71.6, skincare_share_pct: 61.3, board_note_count: 90 },
    { ev_id: 'HW9', keyword: '黑黄皮逆袭冷白皮', heat_value: 13821, heat_delta_pct: 71.6, skincare_share_pct: 61.8, board_note_count: 91 },
    { ev_id: 'HW10', keyword: '漫画手', heat_value: 35016, heat_delta_pct: 81.8, skincare_share_pct: 56.4, board_note_count: 454 },
    { ev_id: 'HW11', keyword: 'HB', heat_value: 12056, heat_delta_pct: 100, skincare_share_pct: 49.5, board_note_count: 274 },
    { ev_id: 'HW12', keyword: '欧莱雅新年礼盒', heat_value: 8603, heat_delta_pct: 83.2, skincare_share_pct: 89.5, board_note_count: 89 },
    { ev_id: 'HW13', keyword: 'NA', heat_value: 20408, heat_delta_pct: 91.5, skincare_share_pct: 16.7, board_note_count: 761 },
  ]);

  assert.ok(res.droppedNoise.some((d) => d.keyword === '沉浸式护肤asmr' && d.reason === 'format_mismatch_video_only_asmr'));
  assert.ok(res.droppedNoise.some((d) => d.keyword === '欧莱雅新年礼盒' && d.reason === 'promo_giftbox_or_spokesperson_campaign'));
  assert.ok(res.droppedNoise.some((d) => d.keyword === 'NA'));

  const oil = res.clusters.find((c) => c.cluster_id === 'hc_oil_skincare');
  assert.ok(oil);
  // Strictly non-additive: max_heat must be 39074, NOT 39074+37306+37419!
  assert.equal(oil.max_heat, 39074);
  assert.equal(oil.distinct_member_count, 3);
  assert.equal(oil.resonance_bonus, 6);

  const cream = res.clusters.find((c) => c.cluster_id === 'hc_cream_antiaging');
  assert.ok(cream);
  assert.equal(cream.max_heat, 58642);
  assert.ok(cream.members.some((m) => m.raw_keyword === '老面' && m.repaired_keyword === '抗老面霜'));

  assert.ok(res.clusters.some((c) => c.cluster_id === 'hc_yellow_to_fair'));
  assert.ok(res.clusters.some((c) => c.cluster_id === 'hc_immersive_routine'));
  assert.ok(res.clusters.some((c) => c.cluster_id === 'hc_comic_hands'));
  assert.ok(res.normalizedHotwords.some((h) => h.raw_keyword === 'HB' && h.repaired_keyword === 'HBN'));
});

test('v4.5 brand-pulse canonicalizes aliases, avoids "how to" false match, detects boost window, and keeps soft cautions non-blocking', () => {
  assert.equal(normalizeBrandAlias("L'OREAL欧莱雅"), '欧莱雅');
  assert.equal(normalizeBrandAlias('欧莱雅中国'), '欧莱雅');
  assert.deepEqual(extractCanonicalBrandsFromText('How to build a retinol skincare routine'), []);
  assert.deepEqual(extractCanonicalBrandsFromText('TO烟酰胺搓泥怎么解决'), ['The Ordinary']);

  const pulseCold = buildBrandPulse({
    date: '2026-12-31',
    hotwordClusters: [
      { cluster_id: 'hc1', canonical_keyword: '理肤泉B5', category: '面部精华', max_heat: 25000, max_delta_pct: 64, distinct_member_count: 3, brand_hint: '理肤泉', cluster_score: 70, evidence_refs: ['HW1'] },
    ],
    skus: [
      { sku_id: 'dr_yu', brand: '玉泽', product_name: '屏障霜', category: '乳液/面霜', evidence_tier: 'verified_real', metrics_30d: { note_count: 0, paid_rate: null } },
      { sku_id: 'lrp_b5', brand: '理肤泉', product_name: 'B5精华', category: '面部精华', evidence_tier: 'verified_real', metrics_30d: { note_count: 150, paid_rate: 0.55 } },
    ],
    benchmarks: [
      { ev_id: 'B1', note_id: 'n1', title: '理肤泉B5修护实测', author_name: 'a1', follower_count: 1200, likes: 1500, is_paid_promo: false, brand_names: '理肤泉', ad_risk_level: 'clean' },
      { ev_id: 'B2', note_id: 'n2', title: '理肤泉B5厚敷心得', author_name: 'a2', follower_count: 900, likes: 1200, is_paid_promo: false, brand_names: '理肤泉', ad_risk_level: 'clean' },
    ],
    sponsorBudgetRadar: [
      { brand: "L'OREAL欧莱雅", count: 1, sample_titles: ['t1'] },
      { brand: '欧莱雅中国', count: 1, sample_titles: ['t2'] },
    ],
  });

  assert.equal(pulseCold.byBrand['玉泽'].pulse_state, 'cold_no_signal');
  assert.equal(pulseCold.byBrand['玉泽'].soft_ad_caution, true);
  assert.ok(pulseCold.byBrand['玉泽'].soft_warnings.some((w) => w.startsWith('SOFT_AD_CAUTION:')));
  assert.equal(pulseCold.byBrand['理肤泉'].boost_window, true);
  assert.equal(pulseCold.byBrand['欧莱雅'].sponsor_radar_count, 2);

  // If 玉泽 suddenly surges on hotwords, it automatically upgrades to boost_window (NO hard block!)
  const pulseSurge = buildBrandPulse({
    date: '2027-01-05',
    hotwordClusters: [
      { cluster_id: 'hc_yuzu', canonical_keyword: '玉泽屏障霜', category: '乳液/面霜', max_heat: 35000, max_delta_pct: 90, distinct_member_count: 2, brand_hint: '玉泽', cluster_score: 78, evidence_refs: ['HW9'] },
    ],
    skus: [
      { sku_id: 'dr_yu', brand: '玉泽', product_name: '屏障霜', category: '乳液/面霜', evidence_tier: 'verified_real', metrics_30d: { note_count: 50, paid_rate: 0.3 } },
    ],
  });
  assert.equal(pulseSurge.byBrand['玉泽'].boost_window, true);
  assert.ok(pulseSurge.byBrand['玉泽'].soft_warnings.some((w) => w.startsWith('SOFT_AD_CAUTION_HOT:')));
});

test('v4.5 topic-signal-hub detects cross-source resonance with external open-source signals', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxi-sig-hub-'));
  const sigDir = path.join(tmp, 'data/signals/2027-01-01');
  fs.mkdirSync(sigDir, { recursive: true });
  fs.writeFileSync(path.join(sigDir, 'last30days-youtube.json'), JSON.stringify([
    { title: 'Retinol vs Tretinoin vs Adapalene guide', views: 127780, url: 'https://youtube.com/watch?v=test', comment_insight: 'use 3 months minimum' },
  ]));
  fs.writeFileSync(path.join(sigDir, 'inci-lens-cards.json'), JSON.stringify([
    { title: 'A醇与阿达帕林叠涂冲突核查', ingredients: ['Retinol', 'Adapalene'] },
  ]));

  const hub = buildTopicSignalHub({
    date: '2027-01-01',
    fuxiRoot: tmp,
    hotwordClusters: [
      { cluster_id: 'hc_m', canonical_keyword: '早C晚A', category: '面部精华', max_heat: 15000, max_delta_pct: 66, distinct_member_count: 3, cluster_score: 65, evidence_refs: ['HW1'] },
    ],
  });
  const res = hub.getCrossSourceInfo('早C晚A Retinol A醇 对比', []);
  assert.ok(res.cross_source_count >= 3);
  assert.ok(res.matched_sources.includes('fuxi_hotword_cluster'));
  assert.ok(res.matched_sources.includes('last30days_youtube'));
  assert.ok(res.matched_sources.includes('inci_lens'));
  assert.ok(hub.externalSignals.some((s) => s.source_layer === 'inci_lens' && s.compliance_notes.includes('2016 CosIng')));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('v4.5 opportunity-matcher blocks gray_zone from Top 3, emits Pool H/M/W, demotes cold single SKU softly, and writes full selectionTrace', () => {
  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-28/cleaned-signals.json'), 'utf8'));
  const b50 = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/bloggers-50.json'), 'utf8'));
  const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });

  const oppPack = buildOpportunityPack({
    cleanedSignals: sig,
    bloggerMemories: mems,
    b50,
    weights: VERTICAL_CONFIG.defaultWeightsV2_1,
    weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0,
    verticalConfig: VERTICAL_CONFIG,
    date: '2026-12-28',
  });

  assert.ok((oppPack.seedsByKind.hotword_trend_cluster || 0) >= 5, 'Pool H hotword clusters must directly emit seeds');
  assert.ok((oppPack.seedsByKind.brand_full_line || 0) >= 1, 'Pool M1 brand full-line must emit multi-SKU seeds');
  assert.ok(oppPack.selectionTrace?.seed_ledger?.length > 0, 'selectionTrace seed_ledger must be populated');
  assert.ok(oppPack.selectionTrace?.hotword_audit?.top_clusters?.length > 0);

  for (const [bid, b] of Object.entries(oppPack.perBlogger)) {
    const top3 = b.top_opportunities.slice(0, 3);
    assert.equal(top3.length, 3, `${bid} should have 3 top opps`);
    for (const o of top3) {
      assert.notEqual(o.ad_risk_level, 'gray_zone', `${bid} Top 3 must never contain gray_zone`);
      assert.notEqual(o.ad_risk_level, 'hard_ad_rejected');
      assert.ok(o.why_selected && o.why_selected.length > 5);
      assert.ok(o.topic_score_v45 && typeof o.topic_score_v45.total === 'number');
    }
  }
});

test('v4.5 3-day concept cooldown rotates repeated hotword clusters & strict mechanism filters brightening SKUs', async () => {
  const { loadConceptCooldown } = await import('../src/bridges/load-topic-decisions.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxi-cd3-'));
  const run28 = path.join(tmp, 'data/runs/2026-12-28');
  fs.mkdirSync(run28, { recursive: true });
  fs.writeFileSync(path.join(run28, 'selection-trace.json'), JSON.stringify({
    per_blogger_decisions: {
      'c-ob-1797862535617-00ebfd6a': {
        selected_top3: [
          { seed_id: 'SEED-H-hc_yellow_to_fair', query: '黑黄皮去黄提亮美白怎么选', selection_signals: { hotword_cluster_id: 'hc_yellow_to_fair' } },
        ],
      },
    },
  }));
  const cd = loadConceptCooldown({ fuxiRoot: tmp, date: '2026-12-30', windowDays: 3 });
  assert.deepEqual(cd.scannedDates, ['2026-12-28']);

  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-28/cleaned-signals.json'), 'utf8'));
  const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
  const oppPack = buildOpportunityPack({
    cleanedSignals: sig,
    bloggerMemories: mems,
    b50: null,
    weights: VERTICAL_CONFIG.defaultWeightsV2_1,
    weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0,
    verticalConfig: VERTICAL_CONFIG,
    date: '2026-12-30',
    conceptCooldown: cd,
  });
  const manmanzi = oppPack.perBlogger['c-ob-1797862535617-00ebfd6a'];
  assert.ok(!manmanzi.top_opportunities.slice(0, 3).some((o) => o.selection_signals?.hotword_cluster_id === 'hc_yellow_to_fair'), '3-day cooled cluster must rotate out of Top 3');

  // Verify strict mechanism filtering for hc_yellow_to_fair never picks 修丽可色修精华/小黑瓶/小棕瓶
  const oppNoCd = buildOpportunityPack({
    cleanedSignals: sig,
    bloggerMemories: mems,
    b50: null,
    weights: VERTICAL_CONFIG.defaultWeightsV2_1,
    weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0,
    verticalConfig: VERTICAL_CONFIG,
    date: '2026-12-28',
  });
  const yellowSeed = Object.values(oppNoCd.perBlogger)
    .flatMap((b) => b.top_opportunities)
    .find((o) => o.selection_signals?.hotword_cluster_id === 'hc_yellow_to_fair');
  if (yellowSeed) {
    const names = [yellowSeed.primary_sku_name, ...(yellowSeed.candidate_secondary_skus || []).map((s) => s.name)].filter(Boolean).join(' | ');
    assert.ok(!names.includes('色修'), `Brightening cluster should not pick 修丽可色修: ${names}`);
    assert.ok(!names.includes('小黑瓶'), `Brightening cluster should not pick 小黑瓶: ${names}`);
    assert.ok(!names.includes('小棕瓶'), `Brightening cluster should not pick 小棕瓶: ${names}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
