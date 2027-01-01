import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import {
  loadAngleBank,
  validateAngleBank,
  validateAngleBrick,
  matchAnglesForSeed,
} from '../src/catalog/angle-bank.mjs';
import { loadInciIndex, buildInciFactCheckCard } from '../src/catalog/inci-lookup.mjs';
import { cleanCandidateName } from '../src/catalog/entity-extractor.mjs';
import { pruneCatalogNoise } from '../src/catalog/catalog-store.mjs';
import { buildHotwordClusters } from '../src/engine/hotword-cluster.mjs';
import { buildBrandPulse } from '../src/engine/brand-pulse.mjs';
import { buildOpportunityPack, scoreTopicV45 } from '../src/engine/opportunity-matcher.mjs';
import {
  buildCompactLlmContext,
  buildFlagshipSystemPrompt,
  synthesizeDeterministicBriefs,
} from '../src/synthesis/llm-synthesizer.mjs';
import { validateBriefs } from '../src/qa/brief-validator.mjs';
import { checkHuitunHealthUnlocked } from '../src/harvester/huitun-auth.mjs';
import { matchesBreakingSkincareEvent } from '../scripts/fetch-breaking-skincare.mjs';
import { detectSameIpSeeding } from '../collectors/evergreen-sweep.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTmpDir(prefix = 'fuxi-v5-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeBlogger(overrides = {}) {
  return {
    blogger_id: overrides.blogger_id || 'b-test-01',
    account_id: overrides.blogger_id || 'b-test-01',
    name: overrides.name || '测试通用号',
    track_id: overrides.track_id || 'general_image_text',
    group_kind: overrides.group_kind || 'general',
    group_public_keywords: [],
    account_unique_keywords: [],
    effective_keywords: overrides.effective_keywords || [],
    benchmark_accounts: overrides.benchmark_accounts || [
      { nickname: '懂成分的甄嬛（活人版）', weight: 1, style_note: '直给短句+成分结论' },
    ],
    positioning_capsule: {
      group_kind: overrides.group_kind || 'general',
      avoid_acid: Boolean(overrides.avoid_acid),
      price_tier_focus: overrides.price_tier_focus || 'all',
      max_price_tier: overrides.max_price_tier || '贵妇>400',
      no_face: true,
      home_only: true,
      shooting_boundaries: { no_face: true, home_only: true, allow_hands_or_desk_realshot: true, avoid_acid: Boolean(overrides.avoid_acid), hard_rules: [] },
    },
    persona_profile: {
      stage: 'high_save_veteran',
      narrative_style: 'checklist_minimalist',
      narrative_style_label: '极简干货清单派',
      avoid_acid: Boolean(overrides.avoid_acid),
      price_tier_focus: overrides.price_tier_focus || 'all',
      max_price_tier: overrides.max_price_tier || '贵妇>400',
      stage_preferred_archetypes: ['ingredient_decision_guide'],
      stage_preferred_goals: ['save_utility'],
      style_preferred_archetypes: ['ingredient_decision_guide'],
      style_preferred_goals: ['save_utility'],
      history_dna: { winning_patterns: [], proven_keywords: [], top_breakout_titles: [] },
      real_experience_notes: [],
      real_experience_tokens: [],
    },
    profile: {
      blogger_id: overrides.blogger_id || 'b-test-01',
      name: overrides.name || '测试通用号',
      archetype: 'B1',
      positioning: '极简干货清单派',
    },
    notes: [],
    allPastTitles: [],
    activeHardConstraints: [],
    checkHistoryCollision: () => ({ collided: false, maxSimilarity: 0 }),
  };
}

test('v5 B8: cleanCandidateName rejects colloquial/review noise & pruneCatalogNoise supports dryRun', () => {
  assert.equal(cleanCandidateName('扒一扒特护霜', '薇诺娜'), '');
  assert.equal(cleanCandidateName('消耗面膜', '可复美'), '');
  assert.equal(cleanCandidateName('大牌精华', '海蓝之谜'), '');
  assert.equal(cleanCandidateName('平替贵妇精华', '雅诗兰黛'), '');
  assert.equal(cleanCandidateName('红宝石面霜 50g', '珀莱雅'), '红宝石面霜');

  const tmp = makeTmpDir('fuxi-prune-');
  try {
    const catDir = path.join(tmp, 'data/catalog');
    fs.mkdirSync(catDir, { recursive: true });
    fs.writeFileSync(path.join(catDir, 'sku-master.json'), JSON.stringify({
      records: [
        { sku_id: 's1', brand: '薇诺娜', canonical_name: '扒一扒特护霜', discovered_from: 'scout' },
        { sku_id: 's2', brand: '珀莱雅', canonical_name: '红宝石面霜', discovered_from: 'scout', aliases: ['红宝石'] },
        { sku_id: 's3', brand: '珀莱雅', canonical_name: '红宝石面霜', discovered_from: 'scout', aliases: ['珀莱雅红宝石'] },
      ],
    }));
    const dry = pruneCatalogNoise(tmp, { dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.removedCount, 1);
    assert.equal(dry.mergedCount, 1);
    // Original file untouched
    assert.equal(JSON.parse(fs.readFileSync(path.join(catDir, 'sku-master.json'), 'utf8')).records.length, 3);

    const live = pruneCatalogNoise(tmp, { dryRun: false });
    assert.equal(live.remainingTotal, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(catDir, 'sku-master.json'), 'utf8')).records.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v5 B6: externalized dictionaries load cleanly and hotword-cluster emits unmappedFragments', () => {
  const res = buildHotwordClusters([
    { keyword: '老面', heat_value: 20000, heat_delta_pct: 40, skincare_share_pct: 90, ev_id: 'EV-H1' },
    { keyword: '田栩宁代言人礼盒', heat_value: 50000, heat_delta_pct: 99, skincare_share_pct: 90, ev_id: 'EV-H2' },
    { keyword: '烟酰胺新词', heat_value: 15000, heat_delta_pct: 20, skincare_share_pct: 80, ev_id: 'EV-H3' },
  ]);
  assert.ok(res.clusters.some((c) => c.canonical_keyword === '抗老面霜'));
  assert.ok(res.droppedNoise.some((d) => String(d.raw_keyword || d.keyword || '').includes('田栩宁')));
  assert.ok(Array.isArray(res.unmappedFragments));
  assert.ok(res.unmappedFragments.some((u) => u.raw_keyword === '烟酰胺新词'));
});

test('v5 B3: paid_rate_top5 discounts sweet_spot score & brand-pulse blocks unverified/single-paid false boosts', () => {
  const lowPaid = scoreTopicV45({
    seed: { source_kind: 'huitun_sweet_spot', label: '脂皮面霜推荐', query: '脂皮面霜推荐', ad_risk_level: 'clean', search_signal: { supply_band: 'sweet_spot', search_note_count_30d: 111, paid_rate_top5: 0.2 } },
    skuCount: 1, verticalConfig: VERTICAL_CONFIG,
  });
  const highPaid = scoreTopicV45({
    seed: { source_kind: 'huitun_sweet_spot', label: 'A醇建立耐受', query: 'A醇建立耐受', ad_risk_level: 'clean', search_signal: { supply_band: 'sweet_spot', search_note_count_30d: 111, paid_rate_top5: 0.95 } },
    skuCount: 1, verticalConfig: VERTICAL_CONFIG,
  });
  assert.equal(lowPaid.supply_sweet_spot, 15);
  assert.equal(highPaid.paid_rate_penalty, 6);
  assert.equal(highPaid.supply_sweet_spot, 9);

  // Unverified brand with hotword surge must NOT trigger boost_window
  const bp = buildBrandPulse({
    date: '2027-01-01',
    hotwordClusters: [{ canonical_keyword: '未知新牌面霜', brand_hint: '未知虚构新牌', max_heat: 50000, max_delta_pct: 90, distinct_member_count: 2 }],
    skus: [
      { sku_id: 's_paid', brand: '某常态投流牌', category: '乳液/面霜', evidence_tier: 'verified_real', metrics_30d: { note_count: 50, paid_rate: 0.50 } },
    ],
    benchmarks: [
      { ev_id: 'EV-B1', title: '某常态投流牌面霜测评', sku_anchor: '某常态投流牌', likes: 900, follower_count: 5000, is_paid_promo: false },
    ],
  });
  assert.equal(bp.byBrand['未知虚构新牌']?.boost_window, false);
  assert.equal(bp.byBrand['某常态投流牌']?.boost_window, false, 'single chronically-paid hit without surge/multi-organic must not false-trigger boost_window');
});

test('v5 B1/B2/B4/B7 + AngleBank Pool A + DryGoodsGaps + INCI lookup', () => {
  const bank = loadAngleBank(FUXI_ROOT, { onlyVerified: true });
  assert.equal(validateAngleBank(bank).valid, true);
  assert.equal(bank.records.length >= 12, true);

  const inciIdx = loadInciIndex(FUXI_ROOT);
  assert.ok(inciIdx && inciIdx.items.length > 500);
  const card = buildInciFactCheckCard('A醇和烟酰胺与水杨酸叠涂', inciIdx);
  assert.ok(card && card.pairing_conflicts.some((c) => c.a_group === 'retinoids' && c.b_group === 'bha'));

  const lu = makeFakeBlogger({
    blogger_id: 'b-lu', name: '敏感特定号', track_id: 'rosacea', group_kind: 'specific',
    avoid_acid: true, price_tier_focus: 'affordable_mid', max_price_tier: '中端150-400',
  });
  const gen = makeFakeBlogger({ blogger_id: 'b-gen', name: '通用号', track_id: 'general_image_text', group_kind: 'general' });

  const cleanedSignals = {
    hotwords: [
      { ev_id: 'EV-HW-WAVE', keyword: '兰蔻面霜爆推', heat_value: 25000, heat_delta_pct: 95, skincare_share_pct: 95 },
      { ev_id: 'EV-HW-NOANG', keyword: '无干货热门护手仪式', heat_value: 30000, heat_delta_pct: 40, skincare_share_pct: 80 },
    ],
    searchProbes: [
      { ev_id: 'EV-S-K', keyword: '科颜氏安白瓶新版', supply_band: 'sweet_spot', search_note_count_30d: 3, paid_rate_top5: 0, top5_median_slr: 0.67 },
    ],
    skus: [
      { sku_id: 'hr_white_bandage', ev_id: 'EV-04-hr', brand: 'HR赫莲娜', product_name: '白绷带面霜', category: '乳液/面霜', price_tier: '贵妇>400', evidence_tier: 'verified_real', top_pain_points: '修护泛红', hot1000_rank: 5 },
      { sku_id: 'wave_sku_1', ev_id: 'EV-04-w1', brand: '兰蔻', product_name: '菁纯面霜A', category: '乳液/面霜', price_tier: '贵妇>400', evidence_tier: 'verified_real', top_pain_points: '保湿', metrics_30d: { note_count: 60, paid_rate: 0.9 } },
      { sku_id: 'wave_sku_2', ev_id: 'EV-04-w2', brand: '兰蔻', product_name: '塑颜面霜B', category: '乳液/面霜', price_tier: '贵妇>400', evidence_tier: 'verified_real', top_pain_points: '修护', metrics_30d: { note_count: 60, paid_rate: 0.9 } },
    ],
    benchmarks: [],
    competitors: [],
    controlProbes: [],
    externalSignals: [],
  };

  const extSignals = {
    loadedSources: [{ source_layer: 'last30days_youtube', count: 2 }],
    signals: [
      {
        signal_id: 'EXT-YT-LONG',
        source_layer: 'last30days_youtube',
        signal_type: 'evergreen_proven_hit',
        keyword_or_title: 'How I healed my damaged skin barrier routine in one week complete guide',
        summary: 'YouTube 2.6M views',
        brands: [],
        category: '乳液/面霜',
        heat_raw: 2625342,
        raw_meta: { views: 2625342, likes: 42779 },
      },
      {
        signal_id: 'EXT-FRESH-SMALL',
        source_layer: 'xhs_mcp_spotcheck',
        signal_type: 'live_comment_check',
        keyword_or_title: '秋冬换季到底要不要换面霜的小白指南',
        summary: 'small live post',
        brands: [],
        category: '乳液/面霜',
        heat_raw: 382,
        raw_meta: { likes: 382 },
      },
    ],
  };

  const pack = buildOpportunityPack({
    cleanedSignals,
    bloggerMemories: [lu, gen],
    b50: [],
    weights: VERTICAL_CONFIG.defaultWeightsV2_1,
    weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0,
    verticalConfig: VERTICAL_CONFIG,
    date: '2027-01-01',
    externalSignals: extSignals,
    angleBank: bank,
    inciIndex: inciIdx,
    allowSkip: true,
    minQualityScore: 60,
  });

  // B1: lu must NOT get luxury hr_white_bandage as primary_sku
  assert.equal(pack.perBlogger['b-lu'].top_opportunities.some((o) => o.primary_sku_id === 'hr_white_bandage'), false);
  const luHrLedger = pack.selectionTrace.seed_ledger.find((s) => s.seed_id === 'SEED-B-hr_white_bandage');
  assert.equal(luHrLedger?.decisions_by_blogger['b-lu']?.decision, 'rejected_primary_sku_capsule');

  // B2: wave brand full-line seed must NOT bypass risk as clean!
  const waveSeed = pack.selectionTrace.seed_ledger.find((s) => s.seed_id.includes('SEED-M-BRAND-') && s.label.includes('兰蔻'));
  assert.ok(waveSeed, 'expected wave brand seed in ledger');
  assert.notEqual(waveSeed.ad_risk_level, 'clean');

  // B4: Pool X query not clipped at 16 chars & brandless science article keeps primary_sku null
  const ytSeed = pack.selectionTrace.seed_ledger.find((s) => s.seed_id === 'SEED-X-EXT-YT-LONG');
  assert.ok(ytSeed);
  assert.ok(ytSeed.query.length > 16);
  assert.equal(ytSeed.primary_sku, null);

  // B7: 2.6M evergreen YouTube hit scores higher hot_search than small 382-like fresh post
  const ytScore = scoreTopicV45({
    seed: { source_kind: 'external_signal', external_signal_ref: extSignals.signals[0], label: ytSeed.label, query: ytSeed.query, ad_risk_level: 'clean' },
    skuCount: 0, verticalConfig: VERTICAL_CONFIG,
  });
  const smallScore = scoreTopicV45({
    seed: { source_kind: 'external_signal', external_signal_ref: extSignals.signals[1], label: 'small', query: 'small', ad_risk_level: 'clean' },
    skuCount: 0, verticalConfig: VERTICAL_CONFIG,
  });
  assert.equal(ytScore.hot_search, 18);
  assert.equal(smallScore.hot_search, 8);

  // Pool A created for 科颜氏安白瓶新版
  assert.ok(pack.selectionTrace.seed_ledger.some((s) => s.source_kind === 'angle_evergreen_blue_ocean' && s.query.includes('科颜氏安白瓶新版')));
  // Trace includes v5 fields
  assert.equal(pack.engineVersion, 'fuxi-v5.0');
  assert.ok('angle_hit_count' in pack.selectionTrace.summary);
  assert.ok('dry_goods_gaps_count' in pack.selectionTrace.summary);
});

test('v5 B5 & B9: benchmark_accounts injected into LLM prompt & allowSkip passes F01/F08/F12 (0..1 briefs)', () => {
  const gen = makeFakeBlogger();
  const oppPack = { perBlogger: { [gen.blogger_id]: { top_opportunities: [] } }, dynamicKeywordPlan: { perBlogger: {} } };
  const ctx = buildCompactLlmContext({ opportunityPack: oppPack, bloggerMemories: [gen], cleanedSignals: { skus: [] }, verticalConfig: VERTICAL_CONFIG, date: '2027-01-01' });
  assert.equal(ctx.bloggers[0].benchmark_accounts[0].nickname, '懂成分的甄嬛（活人版）');
  const sysPrompt = buildFlagshipSystemPrompt({ minPerBlogger: 0, date: '2027-01-01' });
  assert.match(sysPrompt, /benchmark_accounts/);

  // Deterministic allowSkip with empty pool produces 0 briefs (never pads weak fallback!)
  const detBriefs = synthesizeDeterministicBriefs({
    opportunityPack: oppPack, bloggerMemories: [gen], cleanedSignals: { skus: [], benchmarks: [], hotwords: [], searchProbes: [] },
    verticalConfig: VERTICAL_CONFIG, date: '2027-01-01', minPerBlogger: 0, allowSkip: true,
  });
  assert.equal(detBriefs.length, 0);

  // F01 passes on 0 briefs (allSkipped=true), F12 passes on 0 briefs
  const zeroReport = validateBriefs({
    briefs: [], bloggerMemories: [gen], cleanedSignals: { skus: [], benchmarks: [], hotwords: [], searchProbes: [] },
    verticalConfig: VERTICAL_CONFIG, date: '2027-01-01', allowSkip: true,
  });
  assert.equal(zeroReport.gates.find((g) => g.id === 'F01').pass, true);
  assert.equal(zeroReport.gates.find((g) => g.id === 'F01').detail.allSkipped, true);
  assert.equal(zeroReport.gates.find((g) => g.id === 'F12').pass, true);

  // F08 indexes EXT-*, ANG-*, and EV-ACT-*
  const fakeSingle = {
    schema_version: '3.0',
    topic_id: 'FX-20270101-B01-01',
    production: { date: '2027-01-01', blogger_id: gen.blogger_id, blogger_name: gen.name, track_id: gen.track_id, priority: 'P0', slot_role: 'wild_viral_breakout', vertical: 'skincare', format: 'image_text', commercial_mode: 'organic_only', effective_keywords: [], dynamic_keywords_used: [] },
    topic_and_hook: { content_archetype: 'ingredient_decision_guide', interaction_goal: 'save_utility', mix_bucket: '常青搜索', viral_mechanism: '成分对比', search_core_query: '科颜氏安白瓶新版', core_angle: '新版成分核查', angle_stance: '理性对比', core_thesis: '对比新版旧版核心活性与刺激变化。', persona_fit_reason: '通用图文号', title_directions: ['科颜氏安白瓶新版值不值？3点核查'], ctr_hook: { trigger_type: 'compare_verdict', core_hook: '新版安白瓶变化在哪', sub_hook: '对比旧版看值不值', must_show_entities: ['科颜氏安白瓶'], no_face_adapted: false, source_hook_pattern: '成分对比' } },
    product_and_ammo: { primary_sku: { sku_id: 'general_skincare', name: '科颜氏安白瓶新版', brand: '科颜氏', category: '面部精华', price_tier: '贵妇>400' }, secondary_skus: [], ammo_pack: { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [] } },
    boundaries: { compliance_notes: '仅陈述成分', shooting_boundaries: gen.positioning_capsule.shooting_boundaries, boundary_check_note: 'ok' },
    audit_meta: { vbs_v3: { total: 80, E: 20, H: 15, S: 15, I: 12, P: 10, M: 8 }, ad_risk: { level: 'clean', score: 0, reasons: [], requires_manual_review: false }, query_evidence: { source: 'angle_evergreen_blue_ocean' }, history_dedup_check: { checked_history_count: 0, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: 'ok' }, target_gates: { likes_target: '>=500', wcm_gate: '>=2x', slr_or_comment_gate: '>=0.45' }, evidence_refs: ['EXT-XHS-20270101-001', 'ANG-PRICE-VS-VALUE', 'EV-ACT-wash_face'] },
  };
  const oneReport = validateBriefs({
    briefs: [fakeSingle],
    bloggerMemories: [gen],
    cleanedSignals: {
      skus: [], benchmarks: [], hotwords: [], searchProbes: [],
      externalSignals: [{ signal_id: 'EXT-XHS-20270101-001' }],
      angleRecords: [{ angle_id: 'ANG-PRICE-VS-VALUE' }],
      eligibleActions: [{ action_id: 'wash_face' }],
    },
    verticalConfig: VERTICAL_CONFIG, date: '2027-01-01', allowSkip: true,
  });
  assert.equal(oneReport.gates.find((g) => g.id === 'F08').pass, true, JSON.stringify(oneReport.gates.find((g) => g.id === 'F08').detail));
  assert.equal(oneReport.gates.find((g) => g.id === 'F12').pass, true, '1 brief must pass adaptive F12 in allowSkip mode');
});

test('v5 B10: checkHuitunHealthUnlocked flags status=1001 as AUTH_EXPIRED (exitCode=2) and passes status=0', async () => {
  const tmp = makeTmpDir('fuxi-health-');
  try {
    fs.mkdirSync(path.join(tmp, '.secrets'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.secrets/huitun-storage-state.json'), JSON.stringify({ cookies: [{ domain: '.huitun.com', name: 'sid', value: 'dummy' }] }));

    const failRes = await checkHuitunHealthUnlocked({
      fuxiRoot: tmp,
      apiClientFactory: () => ({ getHotwords: async () => ({ ok: false, status: 1001, message: '未登入', data: null }) }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, 'AUTH_EXPIRED');
    assert.equal(failRes.exitCode, 2);
    assert.equal(fs.existsSync(path.join(tmp, 'data/harvester/auth-alert.json')), true);

    const okRes = await checkHuitunHealthUnlocked({
      fuxiRoot: tmp,
      apiClientFactory: () => ({ getHotwords: async () => ({ ok: true, status: 0, message: 'ok', data: { list: [{ keyword: '面霜' }] } }) }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 'OK');
    assert.equal(okRes.exitCode, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'data/harvester/auth-alert.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v5 Phase 3: collectors isolation, dry-goods import, IP-seeding audit & breaking radar dual-hit filter', () => {
  // Verify zero imports from src/engine inside collectors/
  const collectorFiles = [
    'collectors/lib/angle-schema.mjs',
    'collectors/import-dry-goods.mjs',
    'collectors/reverse-harvest.mjs',
    'collectors/evergreen-sweep.mjs',
    'collectors/push-assets.mjs',
  ];
  for (const rel of collectorFiles) {
    const content = fs.readFileSync(path.join(FUXI_ROOT, rel), 'utf8');
    assert.equal(/^\s*import\b.*['"].*(?:src\/engine|src\/synthesis)/m.test(content), false, `${rel} violated decoupling rule`);
  }

  // Dual-hit breaking skincare filter
  assert.equal(matchesBreakingSkincareEvent('央视跨年晚会阵容曝光'), false);
  assert.equal(matchesBreakingSkincareEvent('央视曝光某款面膜检出违禁激素'), true);
  assert.equal(matchesBreakingSkincareEvent('挤痘导致面瘫警示'), true);

  // Same-IP seeding audit
  assert.equal(detectSameIpSeeding([
    { ipLocation: '山东' }, { ipLocation: '山东' }, { ipLocation: '山东' }, { ipLocation: '北京' },
  ]).suspected, true);
  assert.equal(detectSameIpSeeding([
    { ipLocation: '北京' }, { ipLocation: '上海' }, { ipLocation: '广东' }, { ipLocation: '四川' },
  ]).suspected, false);

  // Local dry-goods importer end-to-end on temp bank
  const tmp = makeTmpDir('fuxi-import-');
  try {
    const mdPath = path.join(tmp, 'sample.md');
    const bankPath = path.join(tmp, 'angle-bank.json');
    fs.writeFileSync(mdPath, `title: 刷酸翻车急救指南\nauthor: 测试皮肤科\nproven_metric: 阅读10万+\nsource_layer: wechat_10w\n---\n核心结论：刺痛泛红期立刻停酸只留基础保湿与温和洁面。\n- 停酸信号排查\n- 极简修护3步\n- 什么时候能恢复刷酸？\n`);
    const out = JSON.parse(execFileSync('node', [
      path.join(FUXI_ROOT, 'collectors/import-dry-goods.mjs'),
      '--input', mdPath,
      '--bank', bankPath,
    ], { encoding: 'utf8' }));
    assert.equal(out.ok, true);
    assert.equal(out.addedCount, 1);
    const saved = JSON.parse(fs.readFileSync(bankPath, 'utf8'));
    assert.equal(saved.records.length, 1);
    assert.equal(saved.records[0].status, 'verified');
    assert.equal('raw_body' in saved.records[0], false);
    assert.equal(validateAngleBrick(saved.records[0]).valid, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
