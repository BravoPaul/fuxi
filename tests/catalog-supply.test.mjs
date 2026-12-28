import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BRAND_LINE_SEEDS,
  DISCOVERY_NOTE_STEMS,
  FACE_CORE_RADAR_CATS,
  HUITUN_SKINCARE_CATS,
  SEED_SKINCARE_ACTIONS,
  detectHasAcid,
} from '../src/catalog/skincare-taxonomy.mjs';
import {
  extractNoteTextPrices,
  inferPriceTierFromCny,
  isNoiseGoodsItem,
  resolveSkuPrice,
} from '../src/catalog/pricing-oracle.mjs';
import {
  cleanCandidateName,
  extractSkincareActionCandidates,
  extractSkincareSkuCandidates,
} from '../src/catalog/entity-extractor.mjs';
import {
  canAdmitActionToMaster,
  canAdmitSkuToMaster,
  evaluateActionLifecycle,
  evaluateSkuLifecycle,
  projectEligibleTopicPool,
} from '../src/catalog/lifecycle-engine.mjs';
import {
  bootstrapCatalogFromInbox,
  loadActionMaster,
  loadPriceOverrides,
  loadSkuMaster,
  pruneCatalogNoise,
  saveSkuMaster,
  summarizeCatalog,
} from '../src/catalog/catalog-store.mjs';
import {
  computeAdaptiveQuota,
  isInMorningYieldWindow,
  mergeWithDiscoveryStaging,
  runScoutCycle,
} from '../src/catalog/scout-daemon.mjs';
import { HuitunAuthError, createHuitunApiClient } from '../src/harvester/huitun-api-client.mjs';
import { V21_HEADERS, ingestRawToInbox } from '../src/harvester/huitun-runner.mjs';
import { auditInbox } from '../src/qa/inbox-auditor.mjs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { writeCsv } from '../src/lib/csv.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTempDir(prefix = 'fuxi-catalog-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('taxonomy covers all 28 Huitun tagId=79 subcategories and 20 action seeds', () => {
  assert.equal(HUITUN_SKINCARE_CATS.length, 28);
  assert.equal(HUITUN_SKINCARE_CATS.find((c) => c.tagId === 16227).include_in_radar, false);
  assert.equal(HUITUN_SKINCARE_CATS.find((c) => c.tagId === 16238).face_core, true);
  assert.ok(SEED_SKINCARE_ACTIONS.length >= 20);
  const massage = SEED_SKINCARE_ACTIONS.find((a) => a.action_id === 'act_facial_massage_lift');
  assert.equal(massage.visual_demo_mode, 'requires_face_demo');
  assert.equal(massage.no_face_reframe_allowed, true);
  assert.equal(massage.recommended_stance_bias, 'myth_bust_preferred');
  assert.equal(detectHasAcid('博乐达水杨酸面膜'), true);
  assert.equal(detectHasAcid('丝塔芙大白罐保湿霜'), false);
});

test('pricing oracle prioritizes official flagship, blocks pump heads & 5ml samples, applies brand floor', () => {
  // Official flagship wins over third-party store
  const zhiben = resolveSkuPrice({
    brand: '至本',
    productName: '舒颜修护洁面乳',
    category: '洁面',
    goodsItems: [
      { brandName: '惠の本铺', price: '16.00', avgPrice: '16.0', shopName: '惠之本铺旗舰店', title: '海泥洁面膏' },
      { brandName: '至本', price: '52.00~55.00', avgPrice: '55.0', shopName: '至本旗舰店', title: '舒颜修护洁面乳氨基酸洗面奶' },
    ],
  });
  assert.equal(zhiben.price_source, 'official_flagship');
  assert.equal(zhiben.price_tier, '平价<150');
  assert.equal(zhiben.price_cny, 55);

  const yuze = resolveSkuPrice({
    brand: '玉泽',
    productName: '皮肤屏障修护保湿霜',
    category: '乳液/面霜',
    goodsItems: [
      { brandName: '玉泽', price: '15.00~78.00', avgPrice: '43.5', shopName: '正品宝藏小铺（省钱版）的店', title: '面霜皮肤屏障修护保湿霜' },
      { brandName: '玉泽', price: '198.00', avgPrice: '198.0', shopName: '玉泽Dr.Yu旗舰店', title: '皮肤屏障修护保湿霜50G干敏霜油敏霜' },
    ],
  });
  assert.equal(yuze.price_source, 'official_flagship');
  assert.equal(yuze.price_tier, '中端150-400');
  assert.equal(yuze.price_cny, 198);

  // Pump head and 5ml sample rejected -> luxury brand floor kicks in!
  const lamer = resolveSkuPrice({
    brand: '海蓝之谜',
    productName: '修护精萃水',
    category: '化妆水/爽肤水',
    goodsItems: [
      { brandName: 'OTHER', price: '8.33~9.80', avgPrice: '9.07', shopName: '泵头严选的店', title: '适用新款海蓝之谜精粹液泵头按压头' },
    ],
  });
  assert.equal(lamer.price_tier, '贵妇>400');
  assert.equal(lamer.price_source, 'brand_prior');
  assert.equal(lamer.price_confidence, 'low');
  assert.equal(lamer.floor_guard_applied, true);

  assert.equal(
    isNoiseGoodsItem(
      { brandName: '赫莲娜', price: '129.90', avgPrice: '129.9', shopName: '大脸萌萌的店', title: '黑绷带面霜5ml 28年11月效期' },
      { brand: 'HR赫莲娜', category: '乳液/面霜' }
    ),
    true
  );

  // L2 note text median extraction
  const notePrices = extractNoteTextPrices(['这瓶面霜¥199挺值', '我双十一200块买的']);
  assert.deepEqual(notePrices, [199, 200]);
  const l2 = resolveSkuPrice({
    brand: '某新锐品牌',
    productName: '积雪草面霜',
    category: '乳液/面霜',
    noteTexts: ['专柜卖¥189', '活动199元入手'],
  });
  assert.equal(l2.price_source, 'note_text_median');
  assert.equal(l2.price_confidence, 'medium');
  assert.equal(inferPriceTierFromCny(l2.price_cny), '中端150-400');

  // L4 manual override always wins
  const l4 = resolveSkuPrice({
    brand: '某品牌',
    productName: '测试霜',
    existingOverride: { price_cny: 420, note: '运营核定' },
    goodsItems: [{ brandName: '某品牌', price: '99.00', shopName: '某品牌旗舰店', title: '测试霜50g' }],
  });
  assert.equal(l4.price_source, 'manual_override');
  assert.equal(l4.price_tier, '贵妇>400');
});

test('entity extractor deduplicates aliases, excludes makeup/haircare, and extracts actions', () => {
  const existingSkus = [
    { sku_id: 'cetaphil_cream_tub', brand: '丝塔芙', canonical_name: '致润保湿霜（大白罐）', aliases: ['大白罐', '丝塔芙大白罐'], category_l2: '乳液/面霜' },
    { sku_id: 'hr_black_bandage', brand: 'HR赫莲娜', canonical_name: '活颜修护舒缓晚霜（黑绷带）', aliases: ['黑绷带'], category_l2: '乳液/面霜' },
  ];
  const skuCands = extractSkincareSkuCandidates({
    notes: [
      { noteId: '1', title: '大白罐涂错闷痘了怎么办', brand: '丝塔芙', like: 1200, coll: 600 },
      { noteId: '2', title: '黑绷带值不值', brand: '赫莲娜', like: 800, coll: 400 },
      { noteId: '3', title: '这支口红显白绝了', brand: 'MAC', like: 5000, coll: 1200 },
      { noteId: '4', title: '洗发水控油蓬松', brand: '海飞丝', like: 3000, coll: 900 },
      { noteId: '5', title: '优时颜第2代微笑眼霜搓泥吗', brand: '优时颜', relatBrands: '优时颜,UNISKIN', like: 900, coll: 500 },
      { noteId: '6', title: '修护面霜实测', relatBrands: { 0: '珂润' }, like: 400, coll: 200 },
    ],
    existingSkus,
  });
  assert.ok(skuCands.some((c) => c.matched_existing_sku_id === 'cetaphil_cream_tub'));
  assert.ok(skuCands.some((c) => c.matched_existing_sku_id === 'hr_black_bandage'));
  assert.ok(!skuCands.some((c) => /口红|洗发水/.test(`${c.brand}${c.canonical_name}`)));
  const newEye = skuCands.find((c) => c.brand === '优时颜');
  assert.ok(newEye);
  assert.equal(canAdmitSkuToMaster(newEye).admit, true);

  const actCands = extractSkincareActionCandidates({
    notes: [
      { noteId: '10', title: '每天面部提拉按摩真的不垮脸吗', like: 700 },
      { noteId: '11', title: '新手早C晚A翻车爆皮怎么办', like: 900 },
    ],
    existingActions: SEED_SKINCARE_ACTIONS,
  });
  assert.ok(actCands.some((a) => a.matched_existing_action_id === 'act_facial_massage_lift'));
  assert.ok(actCands.some((a) => a.matched_existing_action_id === 'act_morning_c_night_a'));
  assert.equal(canAdmitActionToMaster({ canonical_name: '每天按摩脸部', notes_30d: 4 }).admit, true);
  assert.equal(canAdmitActionToMaster({ canonical_name: '超声炮提升', notes_30d: 100 }).admit, false);
});

test('lifecycle state machine handles promotion, eviction, blacklist, seasonal sleep, and revival', () => {
  const base = {
    sku_id: 'sku_demo_cream',
    brand: '某小众',
    canonical_name: '演示面霜',
    category_l2: '乳液/面霜',
    seasonality: 'all_year',
    evidence_tier: 'verified_real',
    verified_pain_points: ['【灰豚实采·3篇】闷痘、泛红'],
    real_buying_questions: ['油皮能不能用？'],
    status: 'observed',
    low_heat_streak: 0,
    metrics_30d: {},
  };

  // Promote observed -> active
  const active = evaluateSkuLifecycle(base, { organic_note_count: 120, paid_rate: 0.2, lowfan_hits_500: 2, notes_7d: 12 });
  assert.equal(active.status, 'active');

  // 2 consecutive low-heat cycles -> cooling -> 4 -> retired
  const low1 = evaluateSkuLifecycle(active, { organic_note_count: 10, paid_rate: 0.2, notes_7d: 1 });
  assert.equal(low1.status, 'active');
  assert.equal(low1.low_heat_streak, 1);
  const low2 = evaluateSkuLifecycle(low1, { organic_note_count: 8, paid_rate: 0.2, notes_7d: 0 });
  assert.equal(low2.status, 'cooling');
  const low3 = evaluateSkuLifecycle(low2, { organic_note_count: 5, paid_rate: 0.2, notes_7d: 0 });
  const low4 = evaluateSkuLifecycle(low3, { organic_note_count: 5, paid_rate: 0.2, notes_7d: 0 });
  assert.equal(low4.status, 'retired');

  // Revival on viral spike
  const revived = evaluateSkuLifecycle(low4, { fresh_spike: true, max_organic_likes: 1200 });
  assert.equal(revived.status, 'observed');
  assert.equal(revived.low_heat_streak, 0);

  // Pure ad-farm blacklist (unknown brand, paid_rate >= 0.9, no real pain)
  const adFarm = evaluateSkuLifecycle(
    { ...base, brand: '白牌XYZ', evidence_tier: 'empty', verified_pain_points: [], real_buying_questions: [], status: 'observed', low_heat_streak: 1 },
    { organic_note_count: 5, paid_rate: 0.95, notes_7d: 0 }
  );
  assert.equal(adFarm.status, 'blacklisted');

  // Seasonal sleep in July for winter_peak item
  const seasonal = evaluateSkuLifecycle(
    { ...active, seasonality: 'winter_peak', low_heat_streak: 1 },
    { organic_note_count: 10, paid_rate: 0.1, notes_7d: 1 },
    { nowIso: '2026-07-15T00:00:00Z', month: 7 }
  );
  assert.equal(seasonal.status, 'cooling_seasonal');

  // Action medical block
  const blockedAct = evaluateActionLifecycle(
    { action_id: 'act_x', compliance_risk: 'high_medical_block', recommended_stance_bias: 'tutorial_preferred', status: 'observed' },
    { organic_note_count: 100 }
  );
  assert.equal(blockedAct.status, 'blocked');
});

test('Library 2 strict 6-gate projection blocks non-active, high-paid, unknown-price, and empty-ammo SKUs', () => {
  const goodSku = {
    sku_id: 'good_sku',
    brand: '至本',
    canonical_name: '舒颜修护洁面乳',
    category_l2: '洁面',
    price_tier: '平价<150',
    has_acid: false,
    mechanism_domains: ['gentle_cleanse'],
    status: 'active',
    refresh_tier: 'S',
    evidence_tier: 'verified_real',
    verified_pain_points: ['【灰豚实采·3篇】油皮清洁弱'],
    real_buying_questions: ['油痘肌能用吗？'],
    metrics_30d: { organic_note_count: 150, paid_rate: 0.15, lowfan_hits_500: 2, median_slr: 0.52 },
  };
  const proj = projectEligibleTopicPool({
    skuMaster: {
      records: [
        goodSku,
        { ...goodSku, sku_id: 'obs_sku', status: 'observed' },
        { ...goodSku, sku_id: 'paid_sku', metrics_30d: { ...goodSku.metrics_30d, paid_rate: 0.78 } },
        { ...goodSku, sku_id: 'noprice_sku', price_tier: 'unknown' },
        { ...goodSku, sku_id: 'nopain_sku', evidence_tier: 'generic_pending', verified_pain_points: [], real_buying_questions: [] },
        { ...goodSku, sku_id: 'lowheat_sku', metrics_30d: { organic_note_count: 10, paid_rate: 0.1, lowfan_hits_500: 0, median_slr: 0.1 } },
      ],
    },
    actionMaster: {
      records: [
        {
          action_id: 'act_ok',
          canonical_name: '卸妆油乳化手法',
          visual_demo_mode: 'hands_or_diagram_ok',
          compliance_risk: 'low',
          status: 'active',
          evidence_tier: 'verified_real',
          verified_misconceptions: ['【灰豚实采·2篇】没乳化就冲水'],
          real_reader_questions: ['要乳化几次？'],
          metrics_30d: { organic_note_count: 60, paid_rate: 0.1, lowfan_hits_500: 1, median_slr: 0.5 },
        },
        {
          action_id: 'act_blocked',
          canonical_name: '高危医美',
          visual_demo_mode: 'pure_chart_text_ok',
          compliance_risk: 'high_medical_block',
          status: 'active',
          evidence_tier: 'verified_real',
          verified_misconceptions: ['x'],
          metrics_30d: { organic_note_count: 80, paid_rate: 0.1, lowfan_hits_500: 2 },
        },
      ],
    },
    date: '2026-12-28',
  });

  assert.deepEqual(proj.eligibleSkus.map((s) => s.sku_id), ['good_sku']);
  assert.equal(proj.table04Rows.length, 1);
  assert.equal(proj.table04Rows[0].sku_id, 'good_sku');
  assert.deepEqual(proj.eligibleActions.map((a) => a.action_id), ['act_ok']);
  assert.equal(proj.stats.rejectedSkuCount, 5);
  assert.equal(proj.stats.rejectedActionCount, 1);
});

test('bootstrapCatalogFromInbox migrates 2026-12-28 SKUs + 20 actions idempotently and integrates with ingest/audit', () => {
  const tmp = makeTempDir();
  const inboxSrc = path.join(FUXI_ROOT, 'data/inbox/2026-12-28/04_sku_heat_and_painpoints.csv');
  const dstInbox = path.join(tmp, 'data/inbox/2026-12-28');
  fs.mkdirSync(dstInbox, { recursive: true });
  fs.copyFileSync(inboxSrc, path.join(dstInbox, '04_sku_heat_and_painpoints.csv'));
  for (const fn of ['01_hotwords_and_sweetspot.csv', '02_lowfan_high_slr_bench.csv', '03_competitor_matrix_radar.csv', '05_post_publish_feedback_qa.csv']) {
    const code = fn.slice(0, 2);
    writeCsv(path.join(dstInbox, fn), V21_HEADERS[code], []);
  }

  const r1 = bootstrapCatalogFromInbox({ fuxiRoot: tmp, date: '2026-12-28' });
  assert.ok(r1.totalSkus >= 70 && r1.totalSkus <= 120, `unexpected totalSkus=${r1.totalSkus}`);
  assert.equal(r1.totalActions, 20);

  // Re-running is idempotent and preserves enriched records
  const doc = loadSkuMaster(tmp);
  doc.records[0].price_cny = 55;
  doc.records[0].price_source = 'official_flagship';
  fs.writeFileSync(path.join(tmp, 'data/catalog/sku-master.json'), JSON.stringify(doc, null, 2));
  const r2 = bootstrapCatalogFromInbox({ fuxiRoot: tmp, date: '2026-12-28' });
  assert.equal(r2.skusAdded, 0);
  assert.equal(r2.totalSkus, r1.totalSkus);
  assert.equal(loadSkuMaster(tmp).records[0].price_cny, 55);
  assert.equal(loadActionMaster(tmp).records.length, 20);

  const summary = summarizeCatalog(tmp);
  assert.equal(summary.skus.byStatus.active, summary.skus.byEvidenceTier.verified_real);
  assert.equal(summary.skus.byStatus.observed || 0, r1.totalSkus - summary.skus.byEvidenceTier.verified_real);
  assert.ok((summary.skus.byStatus.active || 0) >= 70);

  // ingestRawToInbox auto-projects Library 1 -> Library 2 -> 04b_eligible_actions.json
  const ing = ingestRawToInbox({ fuxiRoot: tmp, date: '2026-12-28' });
  assert.ok(ing.catalogProjection);
  assert.ok(ing.catalogProjection.eligibleSkuCount >= 60);
  assert.equal(fs.existsSync(path.join(dstInbox, '04b_eligible_actions.json')), true);

  const audit = auditInbox({ fuxiRoot: tmp, date: '2026-12-28', verticalConfig: VERTICAL_CONFIG });
  assert.equal(audit.summary.tables['04_sku_heat_and_painpoints'].eligibleActionsCount, 0);
});

test('morning yield window (06:55-07:50 Asia/Shanghai) and Huitun 1001 auth circuit breaker work accurately', async () => {
  // 2026-12-28 07:05 CST = 2026-12-27 23:05 UTC
  assert.equal(isInMorningYieldWindow(new Date('2026-12-27T23:05:00Z')), true);
  // 2026-12-28 06:54 CST = 2026-12-27 22:54 UTC
  assert.equal(isInMorningYieldWindow(new Date('2026-12-27T22:54:00Z')), false);
  // 2026-12-28 07:50 CST = 2026-12-27 23:50 UTC
  assert.equal(isInMorningYieldWindow(new Date('2026-12-27T23:50:00Z')), false);
  // 2026-12-28 08:00 CST = 2026-12-28 00:00 UTC
  assert.equal(isInMorningYieldWindow(new Date('2026-12-28T00:00:00Z')), false);

  const tmp = makeTempDir();
  fs.mkdirSync(path.join(tmp, '.secrets'), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, '.secrets/huitun-storage-state.json'),
    JSON.stringify({ cookies: [{ domain: '.huitun.com', name: 'sid', value: 'dummy' }] })
  );
  const client = createHuitunApiClient({
    fuxiRoot: tmp,
    decryptKey: '1234567890123456',
    minDelayMs: 0,
    maxDelayMs: 0,
    fetchImpl: async () => ({
      status: 200,
      json: async () => ({ status: 1001, message: '未登入', extData: null }),
    }),
  });
  await assert.rejects(() => client.getHotwords(), HuitunAuthError);
});

test('runScoutCycle executes discovery -> pricing -> enrich with mock client cleanly', async () => {
  const tmp = makeTempDir();
  const inboxSrc = path.join(FUXI_ROOT, 'data/inbox/2026-12-28/04_sku_heat_and_painpoints.csv');
  const dstInbox = path.join(tmp, 'data/inbox/2026-12-28');
  fs.mkdirSync(dstInbox, { recursive: true });
  fs.copyFileSync(inboxSrc, path.join(dstInbox, '04_sku_heat_and_painpoints.csv'));
  bootstrapCatalogFromInbox({ fuxiRoot: tmp, date: '2026-12-28' });

  let reqs = 0;
  const mockClient = {
    getStats: () => ({ requestCount: reqs }),
    getHotwords: async () => { reqs++; return { ok: true, data: { list: [{ keyword: '修丽可色修精华' }] } }; },
    searchNotes: async () => {
      reqs++;
      return {
        ok: true,
        data: {
          total: 260,
          list: [
            { noteId: '101', title: '修丽可色修值不值？敏皮实测', like: 900, coll: 500, fans: 4000, isAd: false },
            { noteId: '102', title: '泛红退红修护面霜实测', like: 600, coll: 300, fans: 3000, isAd: false },
          ],
        },
      };
    },
    getHotNotes: async () => { reqs++; return { ok: true, data: { list: [] } }; },
    searchGoods: async () => {
      reqs++;
      return {
        ok: true,
        data: {
          list: [{ brandName: '至本', price: '55.00', avgPrice: '55.0', shopName: '至本旗舰店', title: '舒颜修护洁面乳120g', noteNum30: 120 }],
        },
      };
    },
    getCommentHotwords: async () => { reqs++; return { ok: true, data: { wordCounter: { 闷痘: 12, 泛红: 8, 保湿: 5 } } }; },
  };

  const res = await runScoutCycle({
    fuxiRoot: tmp,
    client: mockClient,
    phase: 'all',
    maxRequests: 16,
    log: () => {},
  });
  assert.ok(res.requestsUsed > 0);
  assert.ok(res.pricedSkus >= 1);
  assert.ok(res.enrichedSkus >= 1);
  assert.ok(res.enrichedActions >= 1);
});

test('Phase A: adaptive quota handles cold_start, steady_state, idle rollover, and action anti-starvation', () => {
  assert.ok(DISCOVERY_NOTE_STEMS.length >= 60);
  assert.ok(BRAND_LINE_SEEDS.length >= 30);
  assert.ok(!FACE_CORE_RADAR_CATS.some((c) => c.tagId === 16226));

  const cold = computeAdaptiveQuota({ masterSkuCount: 108, maxRequests: 40, stalePriceCount: 40, dueSkuCount: 50, dueActionCount: 20 });
  assert.equal(cold.mode, 'cold_start');
  assert.equal(cold.discoveryBudget, 22);
  assert.equal(cold.actionSlots, 2);
  assert.equal(cold.priceSlots, 4);
  assert.equal(cold.skuSlots, 2);

  const steady = computeAdaptiveQuota({ masterSkuCount: 950, maxRequests: 40, stalePriceCount: 10, dueSkuCount: 20, dueActionCount: 5 });
  assert.equal(steady.mode, 'steady_state');
  assert.equal(steady.discoveryBudget, 8);
  assert.equal(steady.actionSlots, 2);
  assert.equal(steady.priceSlots, 6);

  const idle = computeAdaptiveQuota({ masterSkuCount: 120, maxRequests: 40, stalePriceCount: 0, dueSkuCount: 0, dueActionCount: 0 });
  assert.equal(idle.discoveryBudget, 40);
  assert.equal(idle.skuSlots, 0);
  assert.equal(idle.actionSlots, 0);
});

test('Phase A: 72h cross-cycle staging accumulates mentions, promotes on cycle 2, and expires stale entries', () => {
  const now1 = '2026-12-28T07:00:00Z';
  const now2 = '2026-12-29T07:00:00Z';
  const later = '2027-01-02T08:00:00Z';
  const baseCand = {
    matched_existing_sku_id: null,
    sku_id: 'sku_demo_serum',
    brand: '珀莱雅',
    canonical_name: '双抗精华',
    category_l2: '面部精华',
    mentions: 1,
    max_organic_likes: 120,
    channels: ['viral_note'],
  };

  // Cycle 1: 1 mention stays in staging
  const s1 = mergeWithDiscoveryStaging(undefined, { skuCandidates: [baseCand], nowIso: now1 });
  assert.equal(s1.readySkus.length, 0);
  assert.equal(Object.keys(s1.stagingDoc.skus).length, 1);

  // Cycle 2 (24h later): 2nd mention promotes to readySkus
  const s2 = mergeWithDiscoveryStaging(s1.stagingDoc, { skuCandidates: [baseCand], nowIso: now2 });
  assert.equal(s2.readySkus.length, 1);
  assert.equal(s2.promotedSkuFromStaging, 1);
  assert.equal(s2.readySkus[0].promoted_from_staging, true);
  assert.equal(Object.keys(s2.stagingDoc.skus).length, 0);

  // Expiration > 72h
  const s3 = mergeWithDiscoveryStaging(s1.stagingDoc, { skuCandidates: [], nowIso: later, ttlHours: 72 });
  assert.equal(Object.keys(s3.stagingDoc.skus).length, 0);
});

test('Phase A: extractor and pruneCatalogNoise reject deodorants, giveaways, and clean truncated SEO names', () => {
  const badCands = extractSkincareSkuCandidates({
    notes: [
      { noteId: '901', title: '惊喜派送中🎁特护霜陪你皮实', brand: '敷尔佳', like: 2000, coll: 900 },
      { noteId: '902', title: '腋下除臭喷雾止汗露去狐味', brand: '民仙', like: 1500, coll: 800 },
    ],
    goods: [
      { brandName: '缤飞露', title: '去狐味腋下异味汗臭除', price: '168.00', avgPrice: '168.0', shopName: '缤飞露旗舰店', noteNum30: 200 },
    ],
    existingSkus: [],
  });
  assert.equal(badCands.length, 0);

  assert.equal(cleanCandidateName('冰肌VC透亮焕白水喷雾美白祛', '自然堂'), '冰肌VC水喷雾');
  assert.equal(cleanCandidateName('原棒抗皱紧致淡纹涂抹次抛', '韩束'), '原棒次抛');
  assert.equal(cleanCandidateName('暗沉粗糙光滑透亮保湿精华', '优碧丝'), '');
  assert.equal(cleanCandidateName('全世界的卸妆油', 'John Jeff'), '');
  assert.equal(cleanCandidateName('我丢这瓶精华', 'PURITO'), '');
  assert.equal(cleanCandidateName('脂皮可用面霜', '适乐肤'), '');

  // Hex IDs in n.brand must be ignored; real names from relatBrands dict win
  const hexCands = extractSkincareSkuCandidates({
    notes: [
      { noteId: '903', title: '植村秀琥珀臻萃卸妆油好用吗', brand: ['5cfb4c81000000001100674c'], relatBrands: { std146088: '植村秀' }, like: 800, coll: 300 },
    ],
    existingSkus: [],
  });
  assert.ok(!hexCands.some((c) => /^[a-f0-9]{16,}$/i.test(c.brand)));
  assert.equal(hexCands[0]?.brand, '植村秀');
  assert.equal(hexCands[0]?.canonical_name, '琥珀臻萃卸妆油');

  const tmp = makeTempDir();
  saveSkuMaster(tmp, {
    records: [
      { sku_id: 'manual_ok', brand: '至本', canonical_name: '舒颜修护洁面乳', discovered_from: 'manual', status: 'active' },
      { sku_id: 'sku_minxian', brand: '民仙', canonical_name: '腋下除臭喷雾止汗露腋窝去汗臭', discovered_from: 'goods_radar', status: 'observed' },
      { sku_id: 'sku_binfeilu', brand: '缤飞露', canonical_name: '去狐味腋下异味汗臭除', discovered_from: 'goods_radar', status: 'observed' },
      { sku_id: 'sku_fuerjia_promo', brand: '敷尔佳', canonical_name: '惊喜派送中🎁特护霜陪你皮实', discovered_from: 'viral_note', status: 'observed' },
      { sku_id: 'sku_chando', brand: '自然堂', canonical_name: '冰肌VC透亮焕白水喷雾美白祛', discovered_from: 'goods_radar', status: 'observed' },
      { sku_id: 'sku_generic', brand: '优碧丝', canonical_name: '暗沉粗糙光滑透亮保湿精华', discovered_from: 'goods_radar', status: 'observed' },
    ],
  });
  const pruned = pruneCatalogNoise(tmp);
  assert.equal(pruned.removedCount, 4);
  assert.equal(pruned.renamedCount, 1);
  assert.equal(pruned.remainingTotal, 2);
  const kept = loadSkuMaster(tmp).records;
  assert.equal(kept.find((r) => r.sku_id === 'sku_chando').canonical_name, '冰肌VC水喷雾');
  const bl = loadPriceOverrides(tmp).blacklisted_skus;
  assert.ok(bl.includes('sku_minxian'));
  assert.ok(bl.includes('sku_binfeilu'));
  assert.ok(bl.includes('sku_fuerjia_promo'));
});
