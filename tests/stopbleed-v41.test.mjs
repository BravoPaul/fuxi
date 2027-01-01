import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { loadSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { scorePersonaFit } from '../src/engine/persona-scorer.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import {
  buildCompactLlmContext,
  buildExclusiveBloggerLanes,
  checkEditorialQuality,
} from '../src/synthesis/llm-synthesizer.mjs';
import {
  RE_COMPETITOR_CATCHPHRASE_CLICHE,
  checkTitleSkuConsistency,
  stripCompetitorCatchphrases,
  validateBriefs,
} from '../src/qa/brief-validator.mjs';
import { loadTopicDecisions } from '../src/bridges/load-topic-decisions.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadReal20261228() {
  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-28/cleaned-signals.json'), 'utf8'));
  const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-28/opportunity-pack.json'), 'utf8'));
  const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
  const mems = loadBloggerMemories({
    fuxiRoot: FUXI_ROOT,
    verticalConfig: VERTICAL_CONFIG,
    sharedSnapshot: shared.ok ? shared.snapshot : null,
    includeSnapshotOnlyAccounts: false,
  });
  const decisions = loadTopicDecisions({ fuxiRoot: FUXI_ROOT, date: '2026-12-28' });
  return { sig, oppPack, mems, decisions };
}

test('Fix 1: Specific avoid_acid account enforces affordable_mid ceiling while Li (general_image_text) unlocks full skincare pool', () => {
  const { sig, oppPack, mems, decisions } = loadReal20261228();
  const li = mems.find((m) => m.name.includes('梨'));
  const lu = {
    ...li,
    blogger_id: 'c-fixture-specific-avoid-acid',
    name: '测试特定组敏肌号',
    track_id: 'rosacea',
    group_kind: 'specific',
    positioning_capsule: {
      ...li.positioning_capsule,
      group_kind: 'specific',
      avoid_acid: true,
      price_tier_focus: 'affordable_mid',
      max_price_tier: '中端150-400',
    },
    persona_profile: {
      ...li.persona_profile,
      avoid_acid: true,
      price_tier_focus: 'affordable_mid',
      max_price_tier: '中端150-400',
    },
  };
  assert.equal(lu.positioning_capsule.price_tier_focus, 'affordable_mid');
  assert.equal(lu.positioning_capsule.max_price_tier, '中端150-400');
  assert.equal(li.track_id, 'general_image_text');
  assert.equal(li.positioning_capsule.group_kind, 'general');
  assert.equal(li.positioning_capsule.price_tier_focus, 'all');
  assert.equal(li.positioning_capsule.max_price_tier, '贵妇>400');

  const whiteBandage = sig.skus.find((s) => s.sku_id === 'hr_white_bandage');
  const lamer = sig.skus.find((s) => s.sku_id === 'lamer_treatment_lotion');
  const clarifique = sig.skus.find((s) => s.sku_id === 'lancome_clarifique');
  assert.equal(scorePersonaFit(lu, { primary_sku: whiteBandage, primary_sku_price_tier: whiteBandage.price_tier }).allowed, false);
  assert.equal(scorePersonaFit(lu, { primary_sku: lamer, primary_sku_price_tier: lamer.price_tier }).allowed, false);
  assert.equal(scorePersonaFit(li, { primary_sku: clarifique, primary_sku_price_tier: clarifique.price_tier }).allowed, true);

  const lanes = buildExclusiveBloggerLanes({
    bloggerMemories: [...mems, lu],
    opportunityPack: {
      ...oppPack,
      perBlogger: {
        ...oppPack.perBlogger,
        [lu.blogger_id]: oppPack.perBlogger[li.blogger_id],
      },
    },
    cleanedSignals: sig,
    verticalConfig: VERTICAL_CONFIG,
    topicDecisions: decisions,
  });
  const luSkuIds = lanes.get(lu.blogger_id).allowed_primary_sku_ids;
  for (const sid of luSkuIds) {
    const s = sig.skus.find((x) => x.sku_id === sid);
    assert.equal(String(s?.price_tier || '').includes('贵妇'), false, `${lu.name} lane leaked luxury SKU ${sid}`);
  }
});

test('Fix 2: checkTitleSkuConsistency blocks 果酸水 vs 兰蔻极光水 and allows valid PK pairs', () => {
  const { sig } = loadReal20261228();
  const clarifique = sig.skus.find((s) => s.sku_id === 'lancome_clarifique');
  const bad = checkTitleSkuConsistency({
    primary_sku_id: 'lancome_clarifique',
    primary_sku_name: '兰蔻极光水',
    title_directions: ['果酸水去黑头别乱湿敷！油皮3步刷酸公式'],
    ctr_hook: { core_hook: '果酸水去黑头别乱敷' },
    secondary_skus: [],
  }, clarifique);
  assert.equal(bad.ok, false);
  assert.ok(bad.violations.some((v) => v.includes('果酸水')));

  const dabao = sig.skus.find((s) => s.sku_id === 'dabao_sod');
  const okPk = checkTitleSkuConsistency({
    primary_sku_id: 'dabao_sod',
    primary_sku_name: '大宝SOD蜜',
    title_directions: ['十几块大宝能平替智妍吗？实测对照'],
    ctr_hook: { core_hook: '十几块大宝平替智妍？' },
    secondary_skus: [{ sku_id: 'el_revitalizing_cream', name: '雅诗兰黛智妍胶原霜', role: 'price_alternative' }],
  }, dabao);
  assert.equal(okPk.ok, true);

  const anessa = sig.skus.find((s) => s.sku_id === 'anessa_gold_milk');
  const okSun = checkTitleSkuConsistency({
    primary_sku_id: 'anessa_gold_milk',
    primary_sku_name: '安热沙小金瓶防晒乳',
    title_directions: ['防晒放一年真会致癌？小金瓶自检'],
    ctr_hook: { core_hook: '隔年防晒真会致癌？' },
    secondary_skus: [],
  }, anessa);
  assert.equal(okSun.ok, true);
});

test('Fix 3: strips competitor catchphrase cliches and rejects them in checkEditorialQuality & F06', () => {
  assert.equal(RE_COMPETITOR_CATCHPHRASE_CLICHE.test('一分钟速通黑白绷带怎么选'), true);
  assert.equal(RE_COMPETITOR_CATCHPHRASE_CLICHE.test('一篇讲清白绷带（嚼碎喂饭版）'), true);
  assert.equal(stripCompetitorCatchphrases('修丽可功课喂饭版！色修CE搭配清单'), '修丽可功课色修CE搭配清单');
  assert.equal(stripCompetitorCatchphrases('一分钟看懂小黑瓶新旧版对比'), '小黑瓶新旧版对比');

  const { sig, oppPack, mems } = loadReal20261228();
  const mm = mems.find((m) => m.name === '成分党馒馒子');
  const fakeBrief = {
    schema_version: '3.0',
    topic_id: 'FX-20261228-B01-01',
    production: { date: '2026-12-28', blogger_id: mm.blogger_id, blogger_name: mm.name, track_id: mm.track_id, priority: 'P0', slot_role: 'positioning_anchor', vertical: 'skincare', format: 'image_text', commercial_mode: 'organic_only', effective_keywords: mm.effective_keywords, dynamic_keywords_used: [] },
    topic_and_hook: {
      content_archetype: 'ingredient_decision_guide',
      interaction_goal: 'save_utility',
      mix_bucket: '常青搜索',
      viral_mechanism: '配方拆解',
      search_core_query: '修丽可色修搭配',
      core_angle: '修丽可怎么配',
      angle_stance: '客观拆分',
      core_thesis: '给出早晚搭配顺序与耐受提示。',
      persona_fit_reason: '成分党适配',
      title_directions: ['修丽可功课喂饭版！色修怎么搭'],
      ctr_hook: { trigger_type: 'list_shortcut', core_hook: '修丽可功课一分钟速通', sub_hook: '', must_show_entities: ['修丽可色修'], no_face_adapted: false, source_hook_pattern: '配方拆解' },
    },
    product_and_ammo: { primary_sku: { sku_id: 'skinceuticals_phyto', name: '修丽可色修精华', brand: '修丽可', category: '面部精华', price_tier: '贵妇>400' }, secondary_skus: [], ammo_pack: { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [] } },
    boundaries: { compliance_notes: '仅分享肤感', shooting_boundaries: mm.positioning_capsule.shooting_boundaries, boundary_check_note: 'ok' },
    audit_meta: { vbs_v3: { total: 80, E: 20, H: 15, S: 15, I: 12, P: 10, M: 8 }, ad_risk: { level: 'clean', score: 0, reasons: [], requires_manual_review: false }, query_evidence: { source: 'huitun_sweet_spot', search_note_count_30d: 100, supply_band: 'sweet_spot', top1_likes: 500, top1_slr: 0.5, top5_median_slr: 0.45, paid_rate_top5: 0.1, lowfan_hit_500: true }, history_dedup_check: { checked_history_count: 74, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: 'ok' }, target_gates: { likes_target: '>=500', wcm_gate: '>=2x', slr_or_comment_gate: '>=0.45' }, evidence_refs: ['EV-04-skinceuticals_phyto'] },
  };
  const warns = checkEditorialQuality({ briefs: [fakeBrief], bloggerMemories: [mm], opportunityPack: oppPack, cleanedSignals: sig, minPerBlogger: 1 });
  assert.ok(warns.some((w) => w.includes('口头禅')));
  const qa = validateBriefs({ briefs: [fakeBrief], bloggerMemories: [mm], cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-28', minPerBlogger: 1 });
  const f06 = qa.gates.find((g) => g.id === 'F06');
  assert.equal(f06.pass, false);
  assert.ok(f06.detail.clicheHits.length >= 1);
});

test('Fix 4: buildExclusiveBloggerLanes atomically binds EV-02-003 (防晒放一年致癌) with anessa_gold_milk', () => {
  const { sig, oppPack, mems, decisions } = loadReal20261228();
  const lanes = buildExclusiveBloggerLanes({
    bloggerMemories: mems,
    opportunityPack: oppPack,
    cleanedSignals: sig,
    verticalConfig: VERTICAL_CONFIG,
    topicDecisions: decisions,
  });
  let holder = null;
  for (const m of mems) {
    const lane = lanes.get(m.blogger_id);
    if (lane.atomic_l2_pairs.some((p) => p.breakout_ev_id === 'EV-02-003')) {
      holder = { m, lane };
      break;
    }
  }
  assert.ok(holder, 'EV-02-003 must be atomically reserved for a blogger lane');
  const pair = holder.lane.atomic_l2_pairs.find((p) => p.breakout_ev_id === 'EV-02-003');
  assert.equal(pair.sku_id, 'anessa_gold_milk');
  assert.ok(holder.lane.allowed_breakout_ev_ids.includes('EV-02-003'));
  assert.ok(holder.lane.allowed_primary_sku_ids.includes('anessa_gold_milk'));

  const ctx = buildCompactLlmContext({
    opportunityPack: oppPack,
    bloggerMemories: [holder.m],
    cleanedSignals: sig,
    verticalConfig: VERTICAL_CONFIG,
    date: '2026-12-28',
    exclusiveLanesMap: lanes,
    scopePoolToLane: true,
    topicDecisions: decisions,
  });
  const laneInCtx = ctx.bloggers[0].exclusive_primary_lane;
  assert.ok(laneInCtx.atomic_l2_pairs?.some((p) => p.breakout_ev_id === 'EV-02-003' && p.sku_id === 'anessa_gold_milk'));
  assert.ok(Buffer.byteLength(JSON.stringify(ctx), 'utf8') < 18500, 'scoped context must stay compact');
});
