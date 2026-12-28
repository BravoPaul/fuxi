import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSkuSearchQueryChain, cleanShortProductQuery } from '../src/catalog/scout-daemon.mjs';
import { isNoiseGoodsItem, resolveSkuPrice } from '../src/catalog/pricing-oracle.mjs';
import { evaluateActionLifecycle, evaluateSkuLifecycle, projectEligibleTopicPool } from '../src/catalog/lifecycle-engine.mjs';
import { classifyHookTransferability, evaluateHookSubjectCompatibility, inferSkuMechanismDomains } from '../src/engine/hook-taxonomy.mjs';
import { scorePersonaFit, buildBloggerPersonaProfile } from '../src/engine/persona-scorer.mjs';
import { evaluateAdAndFraudRisk } from '../src/qa/ad-fraud-detector.mjs';
import { RE_COMPETITOR_CATCHPHRASE_CLICHE } from '../src/qa/brief-validator.mjs';
import { checkEditorialQuality } from '../src/synthesis/llm-synthesizer.mjs';

test('buildSkuSearchQueryChain avoids mid-token SPF5 truncation and prefers nicknames', () => {
  const anessa = buildSkuSearchQueryChain({ brand: '安热沙', canonical_name: '小金瓶防晒乳 SPF50+ PA++++' });
  assert.ok(!anessa.some((q) => /SPF5$/i.test(q)), `Found truncated SPF5: ${anessa.join(', ')}`);
  assert.ok(anessa.includes('安热沙 小金瓶防晒乳') || anessa.includes('安热沙 小金瓶'));

  const hr = buildSkuSearchQueryChain({ brand: 'HR赫莲娜', canonical_name: '活颜修护舒缓晚霜（黑绷带）' });
  assert.equal(hr[0], 'HR赫莲娜 黑绷带');
  assert.equal(cleanShortProductQuery('丝塔芙', '致润保湿霜（大白罐）'), '丝塔芙 大白罐');
});

test('pricing oracle rejects bundles, cross-category masks, and 1.55x/2.5x outliers', () => {
  assert.equal(
    isNoiseGoodsItem(
      { title: '双抗焕亮精华面膜贴片面膜', price: '36.90', shopName: 'xx店' },
      { brand: '珀莱雅', productName: '双抗精华 3.0', category: '面部精华' }
    ),
    true
  );
  assert.equal(
    isNoiseGoodsItem(
      { title: '珀莱雅双抗精华礼盒装两瓶', price: '648.00', shopName: '珀莱雅官方旗舰店' },
      { brand: '珀莱雅', productName: '双抗精华 3.0', category: '面部精华' }
    ),
    true
  );
  // Same-trust outlier bundle filter: [379, 648] -> keeps 379 (中端150-400)
  const proya = resolveSkuPrice({
    brand: '珀莱雅',
    productName: '双抗精华 3.0',
    category: '面部精华',
    goodsItems: [
      { title: '双抗精华液美白特证版', price: '379.00', shopName: '珀莱雅PROYA官方旗舰店' },
      { title: '双抗精华液美白特证版', price: '648.00', shopName: '珀莱雅PROYA官方旗舰店' },
    ],
  });
  assert.equal(proya.price_cny, 379);
  assert.equal(proya.price_tier, '中端150-400');

  // Cross-trust single bogus outlier filter: overseas 1229 vs others 156/215/218/260 -> keeps median ~215 (中端150-400)
  const clay = resolveSkuPrice({
    brand: '科颜氏',
    productName: '亚马逊白泥净肤面膜',
    category: '面膜',
    goodsItems: [
      { title: '科颜氏亚马逊白泥净肤面膜125ml', price: '1229.00', shopName: 'HILINK海外旗舰店' },
      { title: '亚马逊白泥面膜125ml', price: '215.00', shopName: '美妆小铺' },
      { title: '亚马逊白泥清洁面膜125ml', price: '218.00', shopName: '优选美妆' },
      { title: '亚马逊白泥清洁面膜125ml', price: '156.00', shopName: '精选店' },
    ],
  });
  assert.equal(clay.price_tier, '中端150-400');
  assert.ok(clay.price_cny < 300);
});

test('lifecycle preserves legacy_bootstrap on zero-result miss and projects flagship SKUs + active actions', () => {
  const anessa = {
    sku_id: 'anessa_gold_milk',
    brand: '安热沙',
    canonical_name: '小金瓶防晒乳 SPF50+ PA++++',
    status: 'active',
    legacy_bootstrap: true,
    legacy_bootstrap_until: '2027-01-10',
    evidence_tier: 'verified_real',
    verified_pain_points: ['油膜感闷痘'],
    real_buying_questions: ['要卸妆吗'],
    price_tier: '中端150-400',
    has_acid: false,
    mechanism_domains: ['sun_protection'],
    low_heat_streak: 0,
    metrics_30d: { note_count: 0, organic_note_count: 0, paid_rate: null },
  };
  const updated = evaluateSkuLifecycle(anessa, { note_count: 0, organic_note_count: 0, paid_rate: null }, { nowIso: '2026-12-28T08:00:00Z' });
  assert.equal(updated.status, 'active');
  assert.equal(updated.legacy_bootstrap, true);
  assert.equal(updated.status_reason, 'zero_result_query_retry');

  const act = {
    action_id: 'act_cleansing_oil_emulsify',
    canonical_name: '卸妆油乳化手法',
    status: 'observed',
    evidence_tier: 'verified_real',
    verified_misconceptions: ['【灰豚实采·2篇】闭口、乳化、闷痘'],
    real_reader_questions: ['乳化要多久'],
    visual_demo_mode: 'pure_chart_text_ok',
    compliance_risk: 'low',
    metrics_30d: { note_count: 0, organic_note_count: 0, paid_rate: null },
  };
  const actUp = evaluateActionLifecycle(act, { note_count: 818, organic_note_count: 41, organic_sample_count: 2, paid_rate: 0.95, lowfan_hits_500: 1 }, { nowIso: '2026-12-28T08:00:00Z' });
  assert.equal(actUp.status, 'active');

  const proj = projectEligibleTopicPool({ skuMaster: { records: [updated] }, actionMaster: { records: [actUp] }, date: '2026-12-28' });
  assert.equal(proj.stats.eligibleSkuCount, 1);
  assert.equal(proj.stats.eligibleActionCount, 1);
});

test('hook-taxonomy blocks sunscreen-panic -> non-sunscreen and antiaging -> pure barrier cream', () => {
  const sunscreenHook = classifyHookTransferability({ title: '澳洲丨防晒放一年 致癌物翻倍' });
  assert.equal(sunscreenHook.pattern_family, 'sunscreen_safety_warning');
  assert.equal(
    evaluateHookSubjectCompatibility(sunscreenHook, { sku_id: 'arden_pink_capsules', brand: '雅顿', product_name: '粉胶精华', category: '面部精华' }).compatible,
    false
  );
  assert.equal(
    evaluateHookSubjectCompatibility(sunscreenHook, { sku_id: 'anessa_gold_milk', brand: '安热沙', product_name: '小金瓶防晒乳', category: '防晒' }).compatible,
    true
  );

  const winonaDomains = inferSkuMechanismDomains({ sku_id: 'winona_cream', brand: '薇诺娜', product_name: '舒敏保湿特护霜', category: '乳液/面霜' });
  assert.ok(!winonaDomains.includes('antiaging_firm'), `winona_cream falsely got antiaging_firm: ${winonaDomains.join(',')}`);
  const sagHook = classifyHookTransferability({ title: '越累脸越垮？抗老面霜怎么选' });
  assert.equal(
    evaluateHookSubjectCompatibility(sagHook, { sku_id: 'winona_cream', brand: '薇诺娜', product_name: '舒敏保湿特护霜', category: '乳液/面霜' }).compatible,
    false
  );
});

test('ad-fraud-detector blocks M10-style big-account low-SLR commercial note from shell borrow', () => {
  const m10 = evaluateAdAndFraudRisk({
    title: '越累脸越垮❓从成分看fresh古源乳霜怎么破局',
    follower_count: 150636,
    likes: 3141,
    saves: 136,
    comments: 75,
    slr: 0.043,
    business_note: true,
    cooperate_bind: 'fresh',
  });
  assert.equal(m10.signal_bucket, 'hard_ad_rejected');
  assert.equal(RE_COMPETITOR_CATCHPHRASE_CLICHE.test('一篇讲清兰蔻小黑瓶'), true);
});

test('persona-scorer differentiates pitfall_buyer away from clay masks and pure barrier creams', () => {
  const mem = {
    blogger_id: 'jj',
    name: '静静',
    archetype: 'B3',
    positioning: '真实案例与避坑买手',
    positioning_capsule: { price_tier_focus: 'mid_high', max_price_tier: '贵妇>400', avoid_acid: false, no_face: true, home_only: true },
  };
  const persona = buildBloggerPersonaProfile(mem);
  const luxuryScore = scorePersonaFit(mem, { textBlob: '雅诗兰黛智妍新旧版对比值不值', primary_sku: { price_tier: '贵妇>400', category: '乳液/面霜' } });
  const clayScore = scorePersonaFit(mem, { textBlob: '科颜氏亚马逊白泥泥膜敷着火辣', primary_sku: { price_tier: '中端150-400', category: '面膜' } });
  assert.ok(luxuryScore.scoreDelta > clayScore.scoreDelta + 10);
});

test('cooling mega-flagships recover on paid_rate=1.0, query roots are short, and 15ml mini jars rejected', () => {
  const hrCooling = {
    sku_id: 'hr_black_bandage',
    brand: 'HR赫莲娜',
    canonical_name: '活颜修护舒缓晚霜（黑绷带）',
    status: 'cooling',
    low_heat_streak: 2,
    evidence_tier: 'verified_real',
    verified_pain_points: ['贵、厚重搓泥'],
    real_buying_questions: ['和白绷带怎么选'],
    price_tier: '贵妇>400',
    has_acid: false,
    mechanism_domains: ['anti_aging'],
    metrics_30d: { note_count: 522, organic_note_count: 0, paid_rate: 1 },
  };
  const recovered = evaluateSkuLifecycle(hrCooling, { ...hrCooling.metrics_30d, skip_streak_update: true }, { nowIso: '2026-12-28T09:00:00Z' });
  assert.equal(recovered.status, 'active');
  assert.equal(recovered.low_heat_streak, 0);

  assert.ok(buildSkuSearchQueryChain({ brand: '娇韵诗', canonical_name: '双萃焕活修护精华露' }).includes('娇韵诗 双萃'));
  assert.ok(buildSkuSearchQueryChain({ brand: '伊丽莎白雅顿', canonical_name: '粉胶时空焕活夜间多效胶囊精华' }).includes('雅顿 粉胶'));
  assert.ok(buildSkuSearchQueryChain({ brand: '宝拉珍选', canonical_name: '2%水杨酸焕采精华液' }).includes('宝拉珍选 水杨酸'));

  assert.equal(
    isNoiseGoodsItem(
      { title: '欧莱雅小蜜罐胶原面霜15ml', price: '59.45', shopName: '某店' },
      { brand: '欧莱雅', productName: '小蜜罐面霜', category: '乳液/面霜' }
    ),
    true
  );
  // v4.3: reject grey-market personal shops & wide multi-box selectors
  assert.equal(
    isNoiseGoodsItem(
      { title: '氨基酸洗面奶温和清洁洁面乳 非全新瑕疵不退换', price: '36.00', shopName: '阿卫9ir的店' },
      { brand: '芙丽芳丝', productName: '净润洗面霜', category: '洁面' }
    ),
    true
  );
  const comfy = resolveSkuPrice({
    brand: '可复美',
    productName: '重组胶原蛋白敷料',
    category: '面膜',
    goodsItems: [
      { title: '可复美胶原蛋白敷料', price: '326.00~990.00', shopName: '可复美旗舰店' },
      { title: '可复美胶原棒面膜重组胶原蛋白', price: '279.00', shopName: '可复美旗舰店' },
    ],
  });
  assert.equal(comfy.price_tier, '中端150-400');
  assert.equal(comfy.price_cny, 279);
});

test('v4.4: mild cleansers cannot steal pore/acid L2 hooks, and editorial check catches repeated phrases & wrong audience call', () => {
  const freeplus = { sku_id: 'freeplus_cleanser', brand: '芙丽芳丝', product_name: '净润洗面霜', category: '洁面', top_pain_points: '【实采】闷闭口黑头洗不净' };
  const paula = { sku_id: 'paulas_bha_2', brand: '宝拉珍选', product_name: '2%水杨酸焕采精华液', category: '面部精华' };
  assert.ok(!inferSkuMechanismDomains(freeplus).includes('pore_keratin_acid'));
  const bhHook = classifyHookTransferability({ title: '韩国的毳毛黑头溶解剂好超前啊' });
  assert.equal(evaluateHookSubjectCompatibility(bhHook, freeplus).compatible, false);
  assert.equal(evaluateHookSubjectCompatibility(bhHook, paula).compatible, true);

  const mems = [
    { blogger_id: 'jj', name: '静静', positioning_capsule: { avoid_acid: false, price_tier_focus: 'mid_high' } },
    { blogger_id: 'lh', name: '陆恒', positioning_capsule: { avoid_acid: true, price_tier_focus: 'affordable_mid' } },
  ];
  const briefs = [
    {
      schema_version: '3.0',
      topic_id: 'T-JJ-1',
      production: { blogger_id: 'jj', blogger_name: '静静', slot_role: 'positioning_anchor' },
      topic_and_hook: { content_archetype: 'dual_sku_pk', interaction_goal: 'comment_debate', mix_bucket: '爆款', title_directions: ['三千块赫莲娜对比，买手劝别凑套'], ctr_hook: { core_hook: '赫莲娜买错肉疼' } },
      product_and_ammo: { primary_sku: { sku_id: 'hr_black_bandage', name: '黑绷带' }, secondary_skus: [], ammo_pack: {} },
      audit_meta: { evidence_refs: [] },
    },
    {
      schema_version: '3.0',
      topic_id: 'T-JJ-2',
      production: { blogger_id: 'jj', blogger_name: '静静', slot_role: 'positioning_anchor' },
      topic_and_hook: { content_archetype: 'single_sku_deep_review', interaction_goal: 'save_utility', mix_bucket: '实话', title_directions: ['弃大牌入红宝石？先别跟风凑套装'], ctr_hook: { core_hook: '红宝石3.0值吗' } },
      product_and_ammo: { primary_sku: { sku_id: 'proya_ruby_serum', name: '红宝石' }, secondary_skus: [], ammo_pack: {} },
      audit_meta: { evidence_refs: [] },
    },
    {
      schema_version: '3.0',
      topic_id: 'T-LH-1',
      production: { blogger_id: 'lh', blogger_name: '陆恒', slot_role: 'positioning_anchor' },
      topic_and_hook: { content_archetype: 'pain_qa_diagnosis', interaction_goal: 'comment_debate', mix_bucket: '问诊', title_directions: ['金盏花水湿敷刺痛？油痘肌快看'], ctr_hook: { core_hook: '金盏花水刺痛吗' } },
      product_and_ammo: { primary_sku: { sku_id: 'kiehls_calendula_toner', name: '金盏花水' }, secondary_skus: [], ammo_pack: {} },
      audit_meta: { evidence_refs: [] },
    },
  ];
  const warnings = checkEditorialQuality({
    briefs,
    bloggerMemories: mems,
    cleanedSignals: { skus: [], benchmarks: [], competitors: [] },
    minPerBlogger: 2,
  });
  assert.ok(warnings.some((w) => w.includes('重复使用短语') && w.includes('凑套')), `Expected repeated-phrase warning, got: ${warnings.join(' | ')}`);
  assert.ok(warnings.some((w) => w.includes('误称呼「油痘肌」')), `Expected avoid_acid audience warning, got: ${warnings.join(' | ')}`);
});
