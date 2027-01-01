import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { auditInbox } from '../src/qa/inbox-auditor.mjs';
import { buildSearchIndex, lookupSearchSignal, scoreTopicVBSv3 } from '../src/engine/tps-scorer.mjs';
import { validateBriefs } from '../src/qa/brief-validator.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { loadSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { recordFeedback } from '../src/evolution/record-feedback.mjs';
import { evolveStrategy } from '../src/evolution/evolve-strategy.mjs';
import { parseCSV, writeCsv, writeJson } from '../src/lib/csv.mjs';
import { renderMatrixXlsx, SUMMARY_COLUMNS, SUMMARY_SHEET_NAME, DETAIL_COLUMNS, DETAIL_SHEET_NAME, V3_COLUMNS, V3_SHEET_NAME } from '../src/render/render-matrix-xlsx.mjs';
import { generateDispatch, buildShortSkuQueries } from '../src/commander/generate-dispatch.mjs';
import { evaluateAdAndFraudRisk, annotateSignalsWithAdRisk } from '../src/qa/ad-fraud-detector.mjs';
import { buildDynamicKeywordPlan } from '../src/engine/dynamic-keyword-engine.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import {
  synthesizeWithLlm,
  resolveLlmApiConfig,
  resolveFallbackLlmApiConfig,
  buildCompactLlmContext,
  buildExclusiveBloggerLanes,
  buildFlagshipSystemPrompt,
  checkEditorialQuality,
  normalizeGeminiNativeResponse,
  extractJsonFromLlmResponse,
  readChatCompletionStream,
  hydrateLlmBriefs,
  isCleanStructuredPainpoint,
} from '../src/synthesis/llm-synthesizer.mjs';
import { convertLegacyV2BriefToV3 } from '../src/lib/brief-accessors.mjs';
import { classifyHookTransferability, inferSkuMechanismDomains, evaluateHookSubjectCompatibility } from '../src/engine/hook-taxonomy.mjs';
import { buildBloggerPersonaProfile, scorePersonaFit } from '../src/engine/persona-scorer.mjs';
import { loadTopicDecisions, checkBloggerTopicCooldown } from '../src/bridges/load-topic-decisions.mjs';
import { validateTopicBriefShape } from '../src/schemas/topic-brief.schema.mjs';
import { evaluateArm, runAbComparison } from '../src/eval/ab-evaluator.mjs';
import { isOnCooldown, loadCursorState, markScraped, saveCursorState, withHarvesterLock, getLockPath } from '../src/harvester/runtime.mjs';
import { ingestRawToInbox, runHuitunHarvester } from '../src/harvester/huitun-runner.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sanitizeLegacy20261227MockBriefs(briefs) {
  return (briefs || []).map((raw) => {
    const b = JSON.parse(JSON.stringify(raw));
    if (b.production?.track_id === 'ingredient_nerd') {
      b.production.track_id = 'general_image_text';
    }
    if (b.topic_id === 'FX-20261227-B05-02' && b.product_and_ammo?.primary_sku?.sku_id === 'clarins_double_serum') {
      b.product_and_ammo.primary_sku = {
        sku_id: 'proya_source_power',
        name: '珀莱雅 源力修护精华 2.0',
        brand: '珀莱雅',
        category: '面部精华',
        price_tier: '中端150-400',
      };
      b.product_and_ammo.secondary_skus = [];
      b.topic_and_hook.search_core_query = '珀莱雅源力精华脂皮';
      b.topic_and_hook.title_directions = [
        '脂皮慎入修护精华！珀莱雅源力实测避雷',
        '珀莱雅源力2.0也会泛红？脂皮人群自查',
        '脂皮维稳精华怎么选？源力2.0真实反馈',
      ];
      b.topic_and_hook.ctr_hook.core_hook = '脂皮用源力2.0会泛红？';
      b.topic_and_hook.ctr_hook.sub_hook = '脂皮维稳避雷与实测反馈拆解';
      b.topic_and_hook.ctr_hook.must_show_entities = ['珀莱雅源力修护精华2.0'];
      b.topic_and_hook.core_angle = '野生追爆辟谣｜修护精华脂皮能闭眼冲？拆解珀莱雅源力2.0泛红避雷真相';
      b.topic_and_hook.core_thesis = '拆解脂皮使用珀莱雅源力2.0出现红疹反馈的个体差异与选购自检标准。';
      b.audit_meta.evidence_refs = (b.audit_meta.evidence_refs || []).map((r) => (r === 'EV-04-clarins_double_serum' ? 'EV-04-proya_source_power' : r));
    }
    if (b.topic_id === 'FX-20261227-B04-01' && b.product_and_ammo?.primary_sku?.sku_id === 'galenic_vc_serum') {
      // Legacy 2026-12-27 mock paired sunscreen-panic EV-02-005 with a VC serum (caught by v4.2 sunscreen_safety_warning guard)
      b.audit_meta.evidence_refs = (b.audit_meta.evidence_refs || []).filter((r) => r !== 'EV-02-005');
      if (b.audit_meta.evidence_refs.length === 1) b.audit_meta.evidence_refs.unshift('EV-01-SEARCH-020');
      if (b.product_and_ammo?.ammo_pack?.benchmark_refs) {
        b.product_and_ammo.ammo_pack.benchmark_refs = b.product_and_ammo.ammo_pack.benchmark_refs.filter((r) => r.ev_id !== 'EV-02-005');
      }
    }
    const stripCliche = (s) => String(s || '').replace(/[（(]\s*(?:嚼碎喂饭|喂饭版)\s*[）)]/g, '').replace(/(?:嚼碎喂饭|喂饭版|一分钟速通|一分钟看懂|保姆级喂饭|手把手喂饭|一篇讲清|一篇说透|一篇看懂|全网最全)[!！:：·\s]*/g, '').trim();
    if (b.topic_and_hook) {
      b.topic_and_hook.title_directions = (b.topic_and_hook.title_directions || []).map(stripCliche);
      if (b.topic_and_hook.ctr_hook) {
        b.topic_and_hook.ctr_hook.core_hook = stripCliche(b.topic_and_hook.ctr_hook.core_hook);
        b.topic_and_hook.ctr_hook.sub_hook = stripCliche(b.topic_and_hook.ctr_hook.sub_hook);
      }
    }
    return b;
  });
}

describe('fuxi two-track inbox-auditor (唯爆论)', () => {
  it('keeps high-traffic low-SLR viral winners (金三米 57k) while quarantining lowfan36 defects, mismatch rows, lotteries, and example rows', () => {
    const tmp = makeTempDir('fuxi-audit-');
    const srcInbox = path.join(FUXI_ROOT, 'data/inbox/2026-12-25');
    const dstInbox = path.join(tmp, 'data/inbox/2026-12-25');
    fs.mkdirSync(dstInbox, { recursive: true });
    for (const fn of [
      '01_hotwords_and_sweetspot.csv',
      '02_lowfan_high_slr_bench.csv',
      '03_competitor_matrix_radar.csv',
      '04_sku_heat_and_painpoints.csv',
      '05_post_publish_feedback_qa.csv',
    ]) {
      fs.copyFileSync(path.join(srcInbox, fn), path.join(dstInbox, fn));
    }

    const { summary, cleanedSignals, quarantine } = auditInbox({
      fuxiRoot: tmp,
      date: '2026-12-25',
      verticalConfig: VERTICAL_CONFIG,
    });

    assert.equal(summary.schema01Detected, 'legacy_18col_compat');
    assert.equal(summary.tables['01_hotwords_and_sweetspot'].mismatchQuarantinedCount, 3);
    assert.equal(summary.tables['02_lowfan_high_slr_bench'].cleanVerifiedBenchmarks, 120);
    assert.equal(summary.tables['02_lowfan_high_slr_bench'].viralExplosionTrackCount, 33);
    assert.equal(summary.tables['02_lowfan_high_slr_bench'].quarantinedTotal, 36);
    assert.ok(!cleanedSignals.benchmarks.some((b) => String(b.note_id).startsWith('lowfan36_')));
    // 金三米 (57,000 likes, SLR 0.0909) MUST be retained under pure_traffic_explosion!
    assert.equal(summary.tables['03_competitor_matrix_radar'].pureTrafficExplosionCount, 1);
    assert.ok(cleanedSignals.competitors.some((c) => c.blogger_nickname.includes('金三米')));
    // 美妆圈陆恒 lottery MUST remain quarantined
    assert.ok(quarantine['03_competitor_matrix_radar'].some((q) => q.blogger_nickname.includes('陆恒')));
    assert.equal(summary.tables['04_sku_heat_and_painpoints'].verifiedRealSkuCount, 45);
    assert.equal(summary.tables['04_sku_heat_and_painpoints'].genericPendingSkuCount, 55);
    assert.equal(quarantine['05_post_publish_feedback_qa'].length, 3);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('supports new 20-col v2.1 01 CSV header with split board_note_count and search_note_count_30d', () => {
    const tmp = makeTempDir('fuxi-v21-');
    const dir = path.join(tmp, 'data/inbox/2026-12-26');
    fs.mkdirSync(dir, { recursive: true });
    writeCsv(
      path.join(dir, '01_hotwords_and_sweetspot.csv'),
      ['date','operator_id','source_board','supply_role','keyword','heat_value','heat_delta_pct','skincare_share_pct','board_note_count','search_note_count_30d','total_likes_30d','total_saves_30d','top1_likes','top1_slr','top5_median_slr','lowfan_hit_500','paid_rate_top5','header_list_mismatch','noise_flag','notes'],
      [
        { date: '2026-12-26', operator_id: 'M1', source_board: '热词总量榜_2026-12', supply_role: 'board_only', keyword: '面部提升紧致', heat_value: '250000', skincare_share_pct: '80', board_note_count: '31', search_note_count_30d: '', header_list_mismatch: 'no', noise_flag: 'no' },
        { date: '2026-12-26', operator_id: 'M1', source_board: '笔记搜索实测_D01', supply_role: 'candidate_probe', keyword: '面部提升紧致', skincare_share_pct: '100', board_note_count: '', search_note_count_30d: '631', total_likes_30d: '47000', total_saves_30d: '22000', top1_likes: '2125', top1_slr: '0.38', top5_median_slr: '0.491', lowfan_hit_500: 'yes', paid_rate_top5: '0.4', header_list_mismatch: 'no', noise_flag: 'no' },
        { date: '2026-12-26', operator_id: 'M1', source_board: '热词飙升榜_2026-12', supply_role: 'board_only', keyword: '天猫双十一攻略', heat_value: '50000', skincare_share_pct: '25', header_list_mismatch: 'no', noise_flag: 'no' },
      ]
    );
    writeCsv(path.join(dir, '02_lowfan_high_slr_bench.csv'), ['date','operator_id','source_board','note_id','note_url','title','author_name','follower_count','likes','saves','comments','shares','slr','is_paid_promo','inferred_template','sku_anchor','cover_hook_pattern','comment_source','hot_comment_question'], []);
    writeCsv(path.join(dir, '03_competitor_matrix_radar.csv'), ['date','operator_id','blogger_nickname','archetype','fans','post_polarity','recent_breakout_title','recent_breakout_likes','author_median_likes','wcm','slr','pcqi','dominant_template','sequel_fatigue_warning','replicable_angle'], []);
    writeCsv(path.join(dir, '04_sku_heat_and_painpoints.csv'), ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'], []);
    writeCsv(path.join(dir, '05_post_publish_feedback_qa.csv'), ['publish_date','operator_id','topic_id','blogger_id','blogger_name','fans','template_code','search_core_query','primary_sku_id','team_lead_verdict','blogger_status','blogger_feedback_type','blogger_feedback_note','reads_24h','likes_24h','saves_24h','slr_24h','likes_7d','saves_7d','comments_7d','shares_7d','slr_7d','shr_7d','author_med_likes','wcm_7d','pcqi_7d','verdict','next_action'], []);

    const { summary, cleanedSignals } = auditInbox({ fuxiRoot: tmp, date: '2026-12-26', verticalConfig: VERTICAL_CONFIG });
    assert.equal(summary.schema01Detected, 'v2.1_split_counts');
    assert.equal(cleanedSignals.hotwords[0].board_note_count, 31);
    assert.equal(cleanedSignals.searchProbes[0].search_note_count_30d, 631);
    assert.equal(summary.tables['01_hotwords_and_sweetspot'].missedNoiseAutoFlagged, 1);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('fuxi VBS v3.0 scorer', () => {
  it('rewards viral emotional hooks (发癫/无广/求助) while blocking fake mismatch rows and medical ban-words', () => {
    const w3 = VERTICAL_CONFIG.defaultWeightsV3_0;
    const viralClone = scoreTopicVBSv3({
      title: '用露得清A醇3个月皮肤好到发癫（无广）',
      query: '露得清A醇',
      templateCode: 'V1',
      archetype: 'B3',
      viralBenchRef: { likes: 13106, comments: 1801, shares: 461, slr: 0.704, follower_count: 92, is_paid_promo: false, multiHitCount: 3 },
      weightsV3: w3,
      verticalConfig: VERTICAL_CONFIG,
    });
    assert.ok(viralClone.total >= 90, `expected >=90, got ${viralClone.total}`);

    const mismatch = scoreTopicVBSv3({
      title: '白纱布4.0',
      query: '白纱布4.0',
      templateCode: 'V2',
      archetype: 'B1',
      searchSignal: { search_note_count_30d: 99, mismatchQuarantined: true, header_list_mismatch: true },
      weightsV3: w3,
      verticalConfig: VERTICAL_CONFIG,
    });
    assert.equal(mismatch.S, 4);
    assert.ok(mismatch.P <= 4);

    const banned = scoreTopicVBSv3({
      title: '三天祛斑彻底根治',
      query: '祛斑',
      templateCode: 'V2',
      archetype: 'B1',
      weightsV3: w3,
      verticalConfig: VERTICAL_CONFIG,
    });
    assert.equal(banned.M, 0);

    const idx = buildSearchIndex([{ keyword: 'TO护肤', search_note_count_30d: 170, supply_band: 'sweet_spot', mismatchQuarantined: false }], VERTICAL_CONFIG);
    assert.equal(lookupSearchSignal('The Ordinary全线', idx, VERTICAL_CONFIG)?.keyword, 'TO护肤');
  });
});

describe('fuxi brief-validator 12 gates (VBS v3.0)', () => {
  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/cleaned-signals.json'), 'utf8'));
  const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, includeInactive: true });
  const liveBriefs = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-25/topics-briefs.json'), 'utf8')).briefs;

  it('passes all 12/12 gates on the Day-1 viral briefs (including 无广 and V1/V2/V3)', () => {
    const res = validateBriefs({ briefs: liveBriefs, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-25', allowLegacyV2: true });
    assert.equal(res.allPassed, true, JSON.stringify(res.gates.filter((g) => !g.pass)));
    assert.equal(res.passedGates, 12);
    assert.ok(liveBriefs.some((b) => b.title_directions.join(' ').includes('无广')));
  });

  it('catches F03 history collision, F05 cross-blogger collision, F06 medical ban-word, F08 fake painpoint, and F09 slide script', () => {
    const mutated = JSON.parse(JSON.stringify(liveBriefs));
    mutated[0].title_directions[0] = '一篇说清楚The Ordinary家族怎么买❗️❗️';
    mutated[3].primary_sku_id = mutated[0].primary_sku_id;
    mutated[4].title_directions[0] = '这款面霜彻底根治痘痘100%有效';
    mutated[1].ammo_pack.verified_pain_points = ['【品类通用·待SKU巡检】厚重闷痘'];
    mutated[2].core_thesis = 'P1→P2先讲误区再讲步骤P3总结';

    const res = validateBriefs({ briefs: mutated, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-25', allowLegacyV2: true });
    const failedIds = new Set(res.gates.filter((g) => !g.pass).map((g) => g.id));
    for (const expected of ['F03', 'F05', 'F06', 'F08', 'F09']) {
      assert.ok(failedIds.has(expected), `expected ${expected} fail`);
    }
  });
});

describe('fuxi feedback separation & evolution', () => {
  it('writes hard_constraint to profile.json and queues subjective_opinion without mutating v3.0 weights', () => {
    const tmp = makeTempDir('fuxi-evo-');
    const bDir = path.join(tmp, 'data/bloggers/b1');
    fs.mkdirSync(bDir, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'data/strategy'), { recursive: true });
    writeJson(path.join(tmp, 'data/bloggers/roster.json'), { bloggers: [{ blogger_id: 'b1', name: '测试号', active: true }] });
    writeJson(path.join(bDir, 'profile.json'), {
      blogger_id: 'b1', name: '测试号', org_name: 'test', vertical: 'skincare', format: 'image_text',
      archetype: 'B1', positioning: 'test', content_pillars: [], preferred_templates: ['V1'],
      hard_boundaries: ['不露脸'], organic_only: true, metrics_baseline: { fans: 1000, author_median_likes: 50, total_archived_notes: 10 },
      source_meta: {},
    });
    const origWeights = { version: 'v3.0', params: { sweetSpotScore: 20 } };
    writeJson(path.join(tmp, 'data/strategy/weights-v3.0.json'), origWeights);

    recordFeedback({
      fuxiRoot: tmp,
      entry: { blogger_id: 'b1', feedback_type: 'hard_constraint', source_role: 'blogger', summary: '不推含香精产品', constraint: '不推含香精产品' },
    });
    recordFeedback({
      fuxiRoot: tmp,
      entry: { blogger_id: 'b1', feedback_type: 'subjective_opinion', source_role: 'blogger', summary: '我觉得翻拍洗稿太丢人' },
    });

    const updatedProfile = JSON.parse(fs.readFileSync(path.join(bDir, 'profile.json'), 'utf8'));
    const hyps = JSON.parse(fs.readFileSync(path.join(tmp, 'data/strategy/hypotheses.json'), 'utf8'));
    const afterWeights = JSON.parse(fs.readFileSync(path.join(tmp, 'data/strategy/weights-v3.0.json'), 'utf8'));
    const evo = evolveStrategy({ fuxiRoot: tmp, date: '2026-12-25' });

    assert.ok(updatedProfile.hard_boundaries.includes('不推含香精产品'));
    assert.equal(hyps.hypotheses.length, 1);
    assert.deepEqual(afterWeights, origWeights);
    assert.equal(evo.weightsMutated, false);
    assert.match(evo.northStar, /viral_hit_rate/);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('fuxi CSV UTF-8 BOM check', () => {
  it('writes UTF-8 BOM on generated CSVs and round-trips quoted fields', () => {
    const tmp = makeTempDir('fuxi-csv-');
    const fp = path.join(tmp, 'sample.csv');
    writeCsv(fp, ['a', 'b'], [{ a: '含,逗号', b: '双"引号' }]);
    const raw = fs.readFileSync(fp);
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const parsed = parseCSV(raw.toString('utf8'));
    assert.equal(parsed.rows[0].a, '含,逗号');
    assert.equal(parsed.rows[0].b, '双"引号');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('fuxi Excel matrix exporter', () => {
  it('exports styled two-sheet xlsx matching the exact 10 summary columns and all 15 live briefs', async () => {
    const tmp = makeTempDir('fuxi-xlsx-');
    const briefs = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-25/topics-briefs.json'), 'utf8')).briefs;
    const { xlsxPath, filename } = await renderMatrixXlsx({
      outDir: tmp,
      date: '2026-12-25',
      briefs,
      verticalConfig: VERTICAL_CONFIG,
    });

    assert.equal(filename, '00-全部选题一屏总矩阵-2026-12-25.xlsx');
    assert.ok(fs.existsSync(xlsxPath));
    assert.ok(fs.statSync(xlsxPath).size > 0);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(xlsxPath);

    const s1 = wb.getWorksheet(SUMMARY_SHEET_NAME);
    assert.ok(s1, 'Sheet 1 missing');
    assert.deepEqual(
      s1.getRow(1).values.slice(1),
      SUMMARY_COLUMNS.map((c) => c.header)
    );
    assert.equal(s1.rowCount, briefs.length + 1);
    assert.equal(s1.getRow(2).getCell(1).value, briefs[0].topic_id);
    assert.equal(s1.getRow(2).getCell(9).value, briefs[0].vbs_v3.total);
    assert.equal(typeof s1.getRow(2).getCell(9).value, 'number');
    assert.equal(s1.views[0].state, 'frozen');
    assert.equal(s1.views[0].ySplit, 1);
    assert.ok(s1.autoFilter);

    const s2 = wb.getWorksheet(DETAIL_SHEET_NAME);
    assert.ok(s2, 'Sheet 2 missing');
    assert.deepEqual(
      s2.getRow(1).values.slice(1),
      DETAIL_COLUMNS.map((c) => c.header)
    );
    assert.equal(s2.rowCount, briefs.length + 1);
    assert.equal(s2.getRow(2).getCell(1).value, briefs[0].topic_id);
    assert.equal(s2.getRow(2).getCell(20).value, briefs[0].vbs_v3.total);
    assert.equal(s2.getRow(2).getCell(22).dataValidation.type, 'list');

    const s3 = wb.getWorksheet(V3_SHEET_NAME);
    assert.ok(s3, 'Sheet 3 missing');
    assert.deepEqual(
      s3.getRow(1).values.slice(1),
      V3_COLUMNS.map((c) => c.header)
    );
    assert.equal(s3.rowCount, briefs.length + 1);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('fuxi C-Plan cloud harvester & dispatch', () => {
  it('enforces cooldowns, recovers stale lockfile, and rejects live lock contention', async () => {
    const tmp = makeTempDir('fuxi-lock-');
    const cursor = loadCursorState(tmp);
    const now = Date.parse('2026-12-26T12:00:00Z');
    markScraped(cursor, 'dual_probes', 'TO护肤', '2026-12-20T00:00:00Z');
    saveCursorState(tmp, cursor);
    const reloaded = loadCursorState(tmp);
    assert.equal(isOnCooldown(reloaded, 'dual_probes', 'TO护肤', 14, now), true);
    assert.equal(isOnCooldown(reloaded, 'dual_probes', 'TO护肤', 3, now), false);

    // Stale dead PID lock should auto-recover
    const lockPath = getLockPath(tmp);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: '2026-01-01T00:00:00Z' }), 'utf8');
    const recovered = await withHarvesterLock(tmp, async () => 'ok');
    assert.equal(recovered, 'ok');
    assert.equal(fs.existsSync(lockPath), false);

    // Live PID lock should throw LOCK_BUSY
    await withHarvesterLock(tmp, async () => {
      await assert.rejects(
        () => withHarvesterLock(tmp, async () => 'nope'),
        (err) => err.code === 'LOCK_BUSY' && err.exitCode === 6
      );
    });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('merges raw JSON into v2.1 inbox CSV without downgrading verified_real SKUs', () => {
    const tmp = makeTempDir('fuxi-ingest-');
    const inboxDir = path.join(tmp, 'data/inbox/2026-12-26');
    const rawDir = path.join(tmp, 'data/harvester/raw/2026-12-26');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.mkdirSync(rawDir, { recursive: true });

    writeCsv(
      path.join(inboxDir, '04_sku_heat_and_painpoints.csv'),
      ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'],
      [
        { date: '2026-12-26', operator_id: 'OP', sku_id: 'sku_a', priority_tier: 'P0', brand: 'B', product_name: '精华A', category: '精华', price_tier: '中', hot1000_rank: '10', hot1000_heat: '100', painpoint_evidence_tier: 'verified_real', top_pain_points: '实采痛点A' },
        { date: '2026-12-26', operator_id: 'OP', sku_id: 'sku_b', priority_tier: 'P1', brand: 'B', product_name: '面霜B', category: '面霜', price_tier: '中', hot1000_rank: '20', hot1000_heat: '80', painpoint_evidence_tier: 'generic_pending', top_pain_points: '通用占位' },
      ]
    );
    writeJson(path.join(rawDir, '04_sku_cloud.json'), [
      { sku_id: 'sku_a', painpoint_evidence_tier: 'generic_pending', top_pain_points: '企图降级', hot1000_rank: '9' },
      { sku_id: 'sku_b', painpoint_evidence_tier: 'verified_real', top_pain_points: '新实采痛点B' },
    ]);

    const res = ingestRawToInbox({ fuxiRoot: tmp, date: '2026-12-26', rawDir });
    assert.equal(res.tables['04'].merged, 2);
    const parsed = parseCSV(fs.readFileSync(path.join(inboxDir, '04_sku_heat_and_painpoints.csv'), 'utf8'));
    const byId = Object.fromEntries(parsed.rows.map((r) => [r.sku_id, r]));
    assert.equal(byId.sku_a.painpoint_evidence_tier, 'verified_real');
    assert.equal(byId.sku_a.top_pain_points, '实采痛点A');
    assert.equal(byId.sku_b.painpoint_evidence_tier, 'verified_real');
    assert.equal(byId.sku_b.top_pain_points, '新实采痛点B');
    const cursor = loadCursorState(tmp);
    assert.ok(cursor.buckets.skus.sku_b);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('defaults paid vendor CSV to 0 rows, populates P0-P5 queue, supports opt-in vendor batch, and runs dry-run', async () => {
    const tmp = makeTempDir('fuxi-dispatch-');
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/cleaned-signals.json'), 'utf8'));
    const qa = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/inbox-qa-report.json'), 'utf8'));
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, includeInactive: true });

    const defRes = generateDispatch({ fuxiRoot: tmp, dispatchDate: '2026-12-26', bloggerMemories: mems, cleanedSignals: sig, inboxQaReport: qa });
    assert.equal(defRes.vendorRowCount, 0);
    assert.equal(defRes.paidVendorEnabled, false);
    assert.ok(defRes.cloudQueueSummary.P0_morning > 10);
    assert.equal(defRes.cloudQueueSummary.P2_sku_ammo, 55);
    assert.equal(defRes.cloudQueueSummary.P3_dual_probes, 60);
    const vendorDefaultCsv = parseCSV(fs.readFileSync(path.join(defRes.dispatchDir, 'vendor-t1-urls.csv'), 'utf8'));
    assert.equal(vendorDefaultCsv.rows.length, 0);

    const dryRes = await runHuitunHarvester({ fuxiRoot: tmp, date: '2026-12-26', shift: 'night', limit: 12, dryRun: true });
    assert.equal(dryRes.status, 'DRY_RUN_OK');
    assert.equal(dryRes.totalSelected, 12);

    const optInRes = generateDispatch({ fuxiRoot: tmp, dispatchDate: '2026-12-27', bloggerMemories: mems, cleanedSignals: sig, inboxQaReport: qa, includeVendorSkuBatch: true });
    assert.equal(optInRes.vendorRowCount, 55);
    assert.equal(optInRes.paidVendorEnabled, true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('recognizes cloud search_probe / numeric lowfan_hit_500, strips fake numeric XHS URLs, and accepts huitun_api_hotwords', () => {
    const tmp = makeTempDir('fuxi-qa-cloud-');
    const dir = path.join(tmp, 'data/inbox/2026-12-26');
    fs.mkdirSync(dir, { recursive: true });
    writeCsv(
      path.join(dir, '01_hotwords_and_sweetspot.csv'),
      ['date','operator_id','source_board','supply_role','keyword','heat_value','heat_delta_pct','skincare_share_pct','board_note_count','search_note_count_30d','total_likes_30d','total_saves_30d','top1_likes','top1_slr','top5_median_slr','lowfan_hit_500','paid_rate_top5','header_list_mismatch','noise_flag','notes'],
      [
        { date: '2026-12-26', operator_id: 'CLOUD_HT', source_board: 'search_probe', supply_role: '', keyword: '修丽可CE搭配', search_note_count_30d: '320', total_likes_30d: '18000', total_saves_30d: '9000', top1_likes: '2100', top1_slr: '0.62', top5_median_slr: '0.51', lowfan_hit_500: '2', paid_rate_top5: '0.2', header_list_mismatch: 'no', noise_flag: '' },
        { date: '2026-12-26', operator_id: 'CLOUD_HT', source_board: '笔记搜索实测_CLOUD', supply_role: 'candidate_probe', keyword: '韩国oliveyoung护肤', search_note_count_30d: '996', total_likes_30d: '112188', total_saves_30d: '48586', top1_likes: '4554', top1_slr: '0.699', top5_median_slr: '0.421', lowfan_hit_500: '1', paid_rate_top5: '0.6', header_list_mismatch: 'no', noise_flag: '' },
      ]
    );
    writeCsv(
      path.join(dir, '02_lowfan_high_slr_bench.csv'),
      ['date','operator_id','source_board','note_id','note_url','title','author_name','follower_count','likes','saves','comments','shares','slr','is_paid_promo','inferred_template','sku_anchor','cover_hook_pattern','comment_source','hot_comment_question'],
      [
        { date: '2026-12-26', operator_id: 'CLOUD_HT', source_board: 'searchV2_UNDER1W_3D', note_id: '13314164335', note_url: 'https://www.xiaohongshu.com/explore/13314164335', title: '秋冬护肤精简面霜避雷', author_name: '小号测试', follower_count: '800', likes: '2200', saves: '1200', comments: '150', shares: '80', slr: '0.545', is_paid_promo: 'no', sku_anchor: '面霜', comment_source: 'huitun_api_hotwords', hot_comment_question: '热词:闷痘、保湿' },
      ]
    );
    writeCsv(path.join(dir, '03_competitor_matrix_radar.csv'), ['date','operator_id','blogger_nickname','archetype','fans','post_polarity','recent_breakout_title','recent_breakout_likes','author_median_likes','wcm','slr','pcqi','dominant_template','sequel_fatigue_warning','replicable_angle'], []);
    writeCsv(path.join(dir, '04_sku_heat_and_painpoints.csv'), ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'], []);
    writeCsv(path.join(dir, '05_post_publish_feedback_qa.csv'), ['publish_date','operator_id','topic_id','blogger_id','blogger_name','fans','template_code','search_core_query','primary_sku_id','team_lead_verdict','blogger_status','blogger_feedback_type','blogger_feedback_note','reads_24h','likes_24h','saves_24h','slr_24h','likes_7d','saves_7d','comments_7d','shares_7d','slr_7d','shr_7d','author_med_likes','wcm_7d','pcqi_7d','verdict','next_action'], []);

    const { summary, cleanedSignals } = auditInbox({ fuxiRoot: tmp, date: '2026-12-26', verticalConfig: VERTICAL_CONFIG });
    assert.equal(summary.tables['01_hotwords_and_sweetspot'].treatmentProbes, 2);
    assert.equal(summary.tables['01_hotwords_and_sweetspot'].sweetSpotValidCount, 2);
    assert.equal(cleanedSignals.searchProbes[0].lowfan_hit_500, true);
    assert.equal(cleanedSignals.searchProbes[1].lowfan_hit_500, true);
    assert.equal(cleanedSignals.benchmarks[0].note_url, '');
    assert.equal(cleanedSignals.benchmarks[0].fake_numeric_url_stripped, true);
    assert.equal(cleanedSignals.benchmarks[0].has_real_comments, true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('auto-creates empty 03/05 CSV headers and carries forward prior-day verified 04 SKUs without downgrading', () => {
    const tmp = makeTempDir('fuxi-carry-');
    const prevInbox = path.join(tmp, 'data/inbox/2026-12-25');
    const rawDir = path.join(tmp, 'data/harvester/raw/2026-12-26');
    fs.mkdirSync(prevInbox, { recursive: true });
    fs.mkdirSync(rawDir, { recursive: true });
    writeCsv(
      path.join(prevInbox, '04_sku_heat_and_painpoints.csv'),
      ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'],
      [
        { date: '2026-12-25', operator_id: 'OP', sku_id: 'sku_keep', priority_tier: 'P0', brand: 'B', product_name: '面霜Keep', category: '面霜', price_tier: '高', hot1000_rank: '1', hot1000_heat: '999', painpoint_evidence_tier: 'verified_real', top_pain_points: '旧实采痛点' },
        { date: '2026-12-25', operator_id: 'OP', sku_id: 'sku_upgrade', priority_tier: 'P1', brand: 'C', product_name: '精华Up', category: '精华', price_tier: '中', hot1000_rank: '2', hot1000_heat: '500', painpoint_evidence_tier: 'generic_pending', top_pain_points: '通用占位' },
      ]
    );
    writeJson(path.join(rawDir, '04_sku_search.json'), [
      { sku_id: 'sku_keep', painpoint_evidence_tier: 'generic_pending', top_pain_points: '不可覆盖' },
      { sku_id: 'sku_upgrade', painpoint_evidence_tier: 'verified_real', top_pain_points: '【灰豚实采·3篇】搓泥、闷痘' },
    ]);

    const res = ingestRawToInbox({ fuxiRoot: tmp, date: '2026-12-26', rawDir });
    assert.equal(res.tables['04'].carriedFrom, '2026-12-25');
    assert.equal(res.tables['04'].merged, 2);
    assert.equal(res.tables['03'].autoCreatedEmptyHeader, true);
    assert.equal(res.tables['05'].autoCreatedEmptyHeader, true);
    const outInbox = path.join(tmp, 'data/inbox/2026-12-26');
    for (const fn of ['01_hotwords_and_sweetspot.csv', '02_lowfan_high_slr_bench.csv', '03_competitor_matrix_radar.csv', '04_sku_heat_and_painpoints.csv', '05_post_publish_feedback_qa.csv']) {
      assert.ok(fs.existsSync(path.join(outInbox, fn)), `missing ${fn}`);
    }
    const parsed04 = parseCSV(fs.readFileSync(path.join(outInbox, '04_sku_heat_and_painpoints.csv'), 'utf8'));
    const byId = Object.fromEntries(parsed04.rows.map((r) => [r.sku_id, r]));
    assert.equal(byId.sku_keep.painpoint_evidence_tier, 'verified_real');
    assert.equal(byId.sku_keep.top_pain_points, '旧实采痛点');
    assert.equal(byId.sku_upgrade.painpoint_evidence_tier, 'verified_real');
    assert.equal(byId.sku_upgrade.priority_tier, 'P1');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('emits short SKU alias queries and searchV2 skincare params on P0-VIRAL dispatch items', () => {
    const tmp = makeTempDir('fuxi-shortq-');
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/cleaned-signals.json'), 'utf8'));
    const qa = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/inbox-qa-report.json'), 'utf8'));
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, includeInactive: true });

    const q = buildShortSkuQueries({ sku_id: 'to_aha_bha', brand: 'The Ordinary', product_name: '30%果酸+2%水杨酸面膜（血面膜）' });
    assert.equal(q[0], 'TO 血面膜');
    assert.ok(q[0].split(/\s+/).length <= 3);

    generateDispatch({ fuxiRoot: tmp, dispatchDate: '2026-12-27', bloggerMemories: mems, cleanedSignals: sig, inboxQaReport: qa });
    const hq = JSON.parse(fs.readFileSync(path.join(tmp, 'dispatch/2026-12-27/harvester-queue.json'), 'utf8'));
    const p0Viral = hq.queues.P0_morning.filter((i) => i.endpoint_slot === 'viral_lowfan_slice');
    assert.equal(p0Viral.length, 4);
    for (const item of p0Viral) {
      assert.equal(item.params.sourceApi, 'searchV2');
      assert.ok(String(item.params.tagList).includes('157'));
      assert.equal(item.params.noteType, 'normal');
    }
    const p0Comm = p0Viral.find((i) => i.task_id.startsWith('P0-VIRAL-COMMENTS'));
    assert.equal(p0Comm.params.sort, '3');
    for (const s of hq.queues.P2_sku_ammo) {
      assert.ok(s.params.queries[0].split(/\s+/).length <= 3, `queries[0] too long: ${s.params.queries[0]}`);
      assert.ok(!/避雷 翻车|改版 新版 变稀/.test(s.params.queries.join('|')));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('detects cooperateBind, businessNote, body desc CTA (AD-1F), and comment ad callouts (AD-1G) without false-triggering on 无广', () => {
    const bound = evaluateAdAndFraudRisk({
      title: '澳洲爆火国内小众痘肌品牌推荐',
      business_note: true,
      cooperate_bind: 'SkinB5',
      likes: 800,
      saves: 400,
      comments: 40,
    });
    assert.ok(bound.ad_risk_reasons.some((r) => r.rule_id === 'AD-1A' && /SkinB5/.test(r.detail)));
    assert.equal(bound.ad_risk_level, 'gray_zone');

    const descAd = evaluateAdAndFraudRisk({
      title: '秋冬面霜日常分享',
      desc: '戳链接进群领到手价买一送一，直接冲！',
      likes: 600,
      saves: 200,
      comments: 30,
    });
    assert.ok(descAd.ad_risk_reasons.some((r) => r.rule_id === 'AD-1F'));

    const callout = evaluateAdAndFraudRisk({
      title: '这个面霜真的好用',
      hot_comment_question: '热词: 广子(6)/水军(3)/太假(2)',
      likes: 1200,
      saves: 500,
      comments: 90,
    });
    assert.ok(callout.ad_risk_reasons.some((r) => r.rule_id === 'AD-1G' && r.score === 45));

    const organicNoAd = evaluateAdAndFraudRisk({
      title: '用露得清A醇3个月（无广）',
      hot_comment_question: '【灰豚评论分析实采】热词: 无广(5)/敏感(3)/保湿(2)',
      likes: 1500,
      saves: 1100,
      comments: 120,
    });
    assert.ok(!organicNoAd.ad_risk_reasons.some((r) => r.rule_id === 'AD-1G'));
    assert.equal(organicNoAd.ad_risk_level, 'clean');
  });

  it('retains 03 negative_control rows with low SLR/likes and aggregates per-blogger benchmark_accounts first in P4_competitor_radar', () => {
    const tmp = makeTempDir('fuxi-bench-');
    const dir = path.join(tmp, 'data/inbox/2026-12-27');
    fs.mkdirSync(dir, { recursive: true });
    writeCsv(path.join(dir, '01_hotwords_and_sweetspot.csv'), ['date','operator_id','source_board','supply_role','keyword','heat_value','heat_delta_pct','skincare_share_pct','board_note_count','search_note_count_30d','total_likes_30d','total_saves_30d','top1_likes','top1_slr','top5_median_slr','lowfan_hit_500','paid_rate_top5','header_list_mismatch','noise_flag','notes'], []);
    writeCsv(path.join(dir, '02_lowfan_high_slr_bench.csv'), ['date','operator_id','source_board','note_id','note_url','title','author_name','follower_count','likes','saves','comments','shares','slr','is_paid_promo','inferred_template','sku_anchor','cover_hook_pattern','comment_source','hot_comment_question'], []);
    writeCsv(
      path.join(dir, '03_competitor_matrix_radar.csv'),
      ['date','operator_id','blogger_nickname','archetype','fans','post_polarity','recent_breakout_title','recent_breakout_likes','author_median_likes','wcm','slr','pcqi','dominant_template','sequel_fatigue_warning','replicable_angle'],
      [
        { date: '2026-12-27', operator_id: 'CLOUD_HT', blogger_nickname: '在野的护肤日历', archetype: 'B1', fans: '6323', post_polarity: 'breakout', recent_breakout_title: '油皮秋冬精简护肤', recent_breakout_likes: '400', author_median_likes: '40', wcm: '10', slr: '0.65', pcqi: '60', dominant_template: 'T1', sequel_fatigue_warning: 'low', replicable_angle: '对标实采' },
        { date: '2026-12-27', operator_id: 'CLOUD_HT', blogger_nickname: '在野的护肤日历', archetype: 'B1', fans: '6323', post_polarity: 'negative_control', recent_breakout_title: '普通日常记录', recent_breakout_likes: '12', author_median_likes: '40', wcm: '0.3', slr: '0.1', pcqi: '20', dominant_template: 'T10', sequel_fatigue_warning: 'low', replicable_angle: '负样本对照' },
      ]
    );
    writeCsv(path.join(dir, '04_sku_heat_and_painpoints.csv'), ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'], []);
    writeCsv(path.join(dir, '05_post_publish_feedback_qa.csv'), ['publish_date','operator_id','topic_id','blogger_id','blogger_name','fans','template_code','search_core_query','primary_sku_id','team_lead_verdict','blogger_status','blogger_feedback_type','blogger_feedback_note','reads_24h','likes_24h','saves_24h','slr_24h','likes_7d','saves_7d','comments_7d','shares_7d','slr_7d','shr_7d','author_med_likes','wcm_7d','pcqi_7d','verdict','next_action'], []);

    const { summary, cleanedSignals } = auditInbox({ fuxiRoot: tmp, date: '2026-12-27', verticalConfig: VERTICAL_CONFIG });
    assert.equal(summary.tables['03_competitor_matrix_radar'].cleanCompetitors, 2);
    assert.equal(summary.tables['03_competitor_matrix_radar'].negativeControlsCount, 1);
    assert.equal(summary.tables['03_competitor_matrix_radar'].survivorshipBiasWarning, false);
    assert.equal(cleanedSignals.competitors.some((c) => c.post_polarity === 'negative_control'), true);

    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, includeInactive: true });
    generateDispatch({ fuxiRoot: tmp, dispatchDate: '2026-12-27', bloggerMemories: mems, cleanedSignals, inboxQaReport: summary });
    const hq = JSON.parse(fs.readFileSync(path.join(tmp, 'dispatch/2026-12-27/harvester-queue.json'), 'utf8'));
    const p4 = hq.queues.P4_competitor_radar;
    const p4Nicks = p4.map((i) => i.params.nickname);
    for (const expected of ['在野的护肤日历', '摸鱼的Ep', '懂成分的甄嬛（活人版）', '钮祜禄芝士（护肤成分版']) {
      const hit = p4.find((i) => i.params.nickname === expected);
      assert.ok(hit, `missing benchmark ${expected} in ${JSON.stringify(p4Nicks)}`);
      assert.equal(hit.params.is_blogger_benchmark, true);
      assert.ok(hit.params.referenced_by.length >= 1);
    }
    const selfManman = hq.queues.P0_morning.find((i) => i.task_id === 'P0-SELF-c-ob-1797862535617-00ebfd6a');
    assert.equal(selfManman.params.xhs_user_id, '6878ecba000000000d03f692');
    assert.equal(p4[0].params.is_blogger_benchmark, true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('fuxi V2 upgrades: 3-bucket ad routing, dynamic keywords, skin matching & translation', () => {
  it('handles all 40-note blind-test regressions (M31 rescue, M35 brand raffle block, M09/M22 prior, M14 empty desc, M38/M40 shell borrow)', () => {
    // M31: self-boosted organic (advert=true, businessNote=false, no cooperateBind, 1377 comments) -> rescued!
    const m31 = evaluateAdAndFraudRisk({
      title: '冰冰姐的面膜大法，会烂脸吗？',
      author_name: '无眠',
      is_paid_promo: true,
      business_note: false,
      cooperate_bind: '',
      likes: 3238,
      saves: 1072,
      comments: 1377,
    });
    assert.equal(m31.ad_risk_level, 'clean');
    assert.equal(m31.traffic_source_tag, 'self_boosted_organic');
    assert.equal(m31.signal_bucket, 'organic_replicable');

    // M35: brand self-operated account + raffle -> hard_ad_rejected!
    const m35 = evaluateAdAndFraudRisk({
      title: '安野屋护手霜哪个味道好闻？试试就知道！',
      author_name: '安野屋香铺',
      user_type: 1,
      business_note: false,
      note_desc: '小野来邀请你试香 #小样试香 #抽奖 #粉丝福利',
      likes: 1290,
      saves: 584,
      comments: 2475,
    });
    assert.equal(m35.ad_risk_level, 'hard_ad_rejected');
    assert.equal(m35.traffic_source_tag, 'brand_self_operated');
    assert.ok(m35.ad_risk_reasons.some((r) => r.rule_id === 'AD-1H'));

    // M09 / M22: high author historical commercial deal rate (>=60%) -> gray_zone even if businessNote=false
    const m22 = evaluateAdAndFraudRisk({
      title: '韩国这个黑头溶解剂好用到颠覆认知！！！',
      author_name: '鲨鱼小酥',
      business_note: false,
      author_biz_rate: 0.95,
      likes: 2601,
      saves: 1295,
      comments: 113,
    });
    assert.equal(m22.ad_risk_level, 'gray_zone');
    assert.ok(m22.ad_risk_reasons.some((r) => r.rule_id === 'AD-1I'));

    // M14: high likes + very low comment ratio + tag-only empty desc -> gray_zone via AD-3E
    const m14 = evaluateAdAndFraudRisk({
      title: '年少不懂次抛香！',
      author_name: '琳琳只喝冰美式.',
      business_note: false,
      note_desc: '#次抛 # #护肤分享 # #无限回购的变美清单 #',
      likes: 8538,
      saves: 6807,
      comments: 70,
    });
    assert.equal(m14.ad_risk_level, 'gray_zone');
    assert.ok(m14.ad_risk_reasons.some((r) => r.rule_id === 'AD-3E'));

    // M38/M40: Pugongying deal with solid saves/comments -> commercial_shell_borrow + sponsorBudgetRadar
    const annotated = annotateSignalsWithAdRisk({
      benchmarks: [
        {
          ev_id: 'EV-M38',
          title: 'John Jeff 最值得入的单品都在这了！',
          author_name: '摸鱼的Ep',
          business_note: true,
          cooperate_bind: 'John Jeff',
          likes: 549,
          saves: 252,
          comments: 55,
          slr: 0.459,
        },
        {
          ev_id: 'EV-M17',
          title: '家人们秋冬嘴巴这样是为啥呀？',
          author_name: '红星鱼',
          business_note: false,
          follower_count: 204,
          likes: 8913,
          saves: 3865,
          comments: 2501,
          slr: 0.434,
        },
      ],
      competitors: [],
      searchProbes: [],
      skus: [],
    });
    assert.equal(annotated.benchmarks[0].signal_bucket, 'commercial_shell_borrow');
    assert.equal(annotated.benchmarks[1].signal_bucket, 'amateur_pain_mine');
    assert.equal(annotated.sponsorBudgetRadar[0].brand, 'John Jeff');
  });

  it('auto-fills empty ingredient_nerd keywords, drops outdated summer terms, and strips acid conflict for LuHeng', () => {
    const cleanedSignals = {
      searchProbes: [
        { ev_id: 'EV-S1', keyword: '脂皮修护面霜', supply_band: 'sweet_spot', search_note_count_30d: 320, top5_median_slr: 0.58, lowfan_hit_500: true, paid_rate_top5: 0.3, mismatchQuarantined: false },
        { ev_id: 'EV-S2', keyword: '防晒成分避雷', supply_band: 'sweet_spot', search_note_count_30d: 510, top5_median_slr: 0.52, lowfan_hit_500: true, paid_rate_top5: 0.4, mismatchQuarantined: false },
      ],
      hotwords: [
        { ev_id: 'EV-H1', keyword: '秋冬唇炎护理', heat_value: 25000, heat_delta_pct: 45, broad_category_root: false },
      ],
      benchmarks: [],
      skus: [],
    };
    const fakeMemories = [
      { blogger_id: 'b_ing', name: '静静', track_id: 'general_image_text', group_kind: 'general', face_mode: 'no_face', group_public_keywords: [], account_unique_keywords: [], effective_keywords: [], activeHardConstraints: ['不露脸'], profile: { positioning: '通用图文' } },
      { blogger_id: 'b_li', name: '梨', track_id: 'oily_acne', group_kind: 'specific', face_mode: 'any', group_public_keywords: ['油痘肌护肤'], account_unique_keywords: ['夏季精简护肤'], effective_keywords: ['油痘肌护肤', '夏季精简护肤'], activeHardConstraints: ['不露脸'], profile: { positioning: '油痘肌' } },
      { blogger_id: 'b_lh', name: '陆恒', track_id: 'rosacea', group_kind: 'specific', face_mode: 'any', group_public_keywords: ['玫瑰痤疮修护'], account_unique_keywords: ['脂溢性皮炎日常', '脸颊退红维稳', '刷酸不翻车'], effective_keywords: ['玫瑰痤疮修护', '脂溢性皮炎日常', '脸颊退红维稳', '刷酸不翻车'], activeHardConstraints: [], profile: { positioning: '脂皮退红' } },
    ];
    const plan = buildDynamicKeywordPlan({ date: '2026-12-27', bloggerMemories: fakeMemories, cleanedSignals, verticalConfig: VERTICAL_CONFIG });
    assert.ok(plan.perBlogger.b_ing.dynamic_positioning_keywords.length >= 4);
    assert.ok(plan.perBlogger.b_li.dropped_keywords.some((d) => d.keyword === '夏季精简护肤'));
    assert.ok(!plan.perBlogger.b_li.dynamic_positioning_keywords.some((k) => /夏季/.test(k)));
    assert.ok(plan.perBlogger.b_lh.dropped_keywords.some((d) => d.keyword === '刷酸不翻车'));
    assert.ok(!plan.perBlogger.b_lh.dynamic_positioning_keywords.some((k) => /刷酸/.test(k)));
    assert.ok(plan.perTrackRecommendedKeywords.general_image_text.length >= 4);
  });

  it('enforces skin-free shooting boundary adaptation, 7:3 mix, and rejects forbidden skin fields in F09/F11', async () => {
    const sig = annotateSignalsWithAdRisk({
      searchProbes: [
        { ev_id: 'EV-01-S1', keyword: '秋冬面霜成分', supply_band: 'sweet_spot', search_note_count_30d: 400, top1_likes: 2000, top1_slr: 0.6, top5_median_slr: 0.52, lowfan_hit_500: true, paid_rate_top5: 0.2, mismatchQuarantined: false },
        { ev_id: 'EV-01-S2', keyword: '水杨酸vs壬二酸', supply_band: 'sweet_spot', search_note_count_30d: 300, top1_likes: 1800, top1_slr: 0.55, top5_median_slr: 0.5, lowfan_hit_500: true, paid_rate_top5: 0.3, mismatchQuarantined: false },
      ],
      hotwords: [],
      benchmarks: [
        { ev_id: 'EV-02-A1', title: '家人们秋冬嘴巴起皮为啥呀？', author_name: '素人', follower_count: 150, likes: 5600, saves: 2200, comments: 1200, slr: 0.39, business_note: false, has_real_comments: true, hot_comment_question: '热词: 唇炎(30)/唇膏(18)' },
        { ev_id: 'EV-02-B1', title: 'John Jeff 新品必吃榜', author_name: '达人', follower_count: 13000, likes: 1200, saves: 700, comments: 120, slr: 0.583, business_note: true, cooperate_bind: 'John Jeff' },
      ],
      competitors: [],
      skus: [
        { ev_id: 'EV-04-s1', sku_id: 'sku_bha', brand: '宝拉', product_name: '水杨酸精华', category: '酸类', evidence_tier: 'verified_real', top_pain_points: '【实采】刺激需耐受', local_asset_status: 'complete' },
        { ev_id: 'EV-04-s2', sku_id: 'sku_az', brand: 'TO', product_name: '壬二酸精华', category: '酸类', evidence_tier: 'verified_real', top_pain_points: '【实采】搓泥', local_asset_status: 'complete' },
      ],
    });
    const baseMem = (skins) => [{
      blogger_id: 'jj',
      account_id: 'jj',
      name: '静静',
      track_id: 'general_image_text',
      group_kind: 'general',
      face_mode: 'no_face',
      group_public_keywords: [],
      account_unique_keywords: [],
      effective_keywords: [],
      benchmark_accounts: [{ nickname: '摸鱼的Ep' }],
      locked_skins: skins,
      positioning_capsule: {
        track_id: 'general_image_text',
        group_kind: 'general',
        face_mode: 'no_face',
        no_face: true,
        home_only: true,
        avoid_acid: false,
        price_tier_focus: 'all',
        shooting_boundaries: { no_face: true, home_only: true, allow_hands_or_desk_realshot: true, avoid_acid: false, hard_rules: ['不露脸'] },
      },
      profile: { blogger_id: 'jj', name: '静静', vertical: 'skincare', format: 'image_text', archetype: 'B3', positioning: '成分党', preferred_templates: ['T7', 'T8', 'T1'], hard_boundaries: ['不露脸'], source_meta: {} },
      notes: [],
      allPastTitles: [],
      activeHardConstraints: ['不露脸'],
      recentPublishedTopics: [],
      checkHistoryCollision: () => ({ collided: false, maxTitleSim: 0 }),
    }];

    const memsA = baseMem([{ skin_id: 'bm_ep_pk', cover_mode: 'ep_red_top_compare', native_skin_type: 'light_bottle_hero' }]);
    const memsB = baseMem([{ skin_id: 'bm_other_99', cover_mode: 'zhenhuan_memo_cover', native_skin_type: 'minimal_white_table' }]);
    const oppPackA = buildOpportunityPack({ cleanedSignals: sig, bloggerMemories: memsA, b50: null, weights: VERTICAL_CONFIG.defaultWeightsV2_1, weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27' });
    const oppPackB = buildOpportunityPack({ cleanedSignals: sig, bloggerMemories: memsB, b50: null, weights: VERTICAL_CONFIG.defaultWeightsV2_1, weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27' });

    assert.deepEqual(
      oppPackA.perBlogger.jj.top_opportunities.map((o) => [o.seed_id, o.personalized_rank_score]),
      oppPackB.perBlogger.jj.top_opportunities.map((o) => [o.seed_id, o.personalized_rank_score]),
      'locked_skins must NOT affect opportunity ranking scores'
    );
    const amateurOpp = oppPackA.perBlogger.jj.top_opportunities.find((o) => o.signal_bucket === 'amateur_pain_mine');
    assert.ok(amateurOpp);
    assert.equal(amateurOpp.needs_no_face_adaptation, true);

    const synth = await synthesizeWithLlm({
      opportunityPack: oppPackA,
      bloggerMemories: memsA,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'deterministic',
      minPerBlogger: 3,
      requireStage0Fields: true,
    });
    assert.equal(synth.report.allPassed, true, JSON.stringify(synth.report.gates.filter((g) => !g.pass)));
    assert.ok(synth.briefs.every((b) => b.schema_version === '3.0' && b.topic_and_hook.ctr_hook.core_hook.length >= 2));

    // Inject forbidden downstream keys -> F09 & F11 MUST reject
    const bad = JSON.parse(JSON.stringify(synth.briefs));
    bad[0].recommended_skin_id = 'bm_ep_pk';
    bad[0].recommended_template = 'T7';
    bad[0].asset_completeness = 'complete';
    const badRep = validateBriefs({ briefs: bad, bloggerMemories: memsA, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27', minPerBlogger: 3, requireStage0Fields: true });
    assert.equal(badRep.gates.find((g) => g.id === 'F09').pass, false);
    assert.equal(badRep.gates.find((g) => g.id === 'F11').pass, false);
  });
});

describe('Option B: Flagship LLM synthesizer & A/B evaluator', () => {
  it('resolves DeepSeek defaults from DEEPSEEK_API_KEY and honors FUXI_LLM_* overrides', () => {
    const ds = resolveLlmApiConfig({}, { DEEPSEEK_API_KEY: 'sk-test-dummy' });
    assert.equal(ds.provider, 'deepseek');
    assert.equal(ds.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(ds.model, 'deepseek-v4-pro');
    assert.equal(ds.isReasoningModel, true);
    assert.equal(ds.maxTokens, 32768);
    assert.equal(ds.timeoutMs, 300_000);
    assert.equal(ds.omitTemperature, false);

    const ov = resolveLlmApiConfig({}, {
      DEEPSEEK_API_KEY: 'sk-ds',
      FUXI_LLM_BASE_URL: 'https://custom.local/v1',
      FUXI_LLM_API_KEY: 'sk-custom',
      FUXI_LLM_MODEL: 'deepseek-reasoner',
    });
    assert.equal(ov.baseUrl, 'https://custom.local/v1');
    assert.equal(ov.apiKey, 'sk-custom');
    assert.equal(ov.model, 'deepseek-reasoner');
    assert.equal(ov.omitTemperature, true);
  });

  it('builds compact LLM context under 65 KB, strips xsec_token, and flags noisy SKUs', () => {
    const sigPath = path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json');
    const packPath = path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json');
    const sig = JSON.parse(fs.readFileSync(sigPath, 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });

    const ctx = buildCompactLlmContext({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      minPerBlogger: 3,
      previousValidationErrors: 'TEST_ERR',
    });
    const raw = JSON.stringify(ctx);
    assert.ok(Buffer.byteLength(raw, 'utf8') < 65_000, `Expected <65KB, got ${Buffer.byteLength(raw, 'utf8')}`);
    assert.equal(raw.includes('xsec_token='), false);
    assert.equal(ctx.previousValidationErrors, 'TEST_ERR');

    const phyto = ctx.evidence_pool.verified_skus_04.find((s) => s.sku_id === 'skinceuticals_phyto');
    const haa = ctx.evidence_pool.verified_skus_04.find((s) => s.sku_id === 'haa_lip_balm');
    assert.ok(phyto, 'Expected skinceuticals_phyto in verified_skus_04');
    assert.ok(haa, 'Expected haa_lip_balm in verified_skus_04');
    assert.equal(phyto.painpoints_noisy, true);
    assert.equal(phyto.clean_pain_points, undefined);
    assert.equal(haa.painpoints_noisy, true);
    assert.equal(isCleanStructuredPainpoint('可爱、小猫、喜欢、学医'), false);
    assert.equal(isCleanStructuredPainpoint('【实采6篇·batch9】油油膜感'), true);
  });

  it('extracts fenced/plain JSON, rejects empty whitespace content, and hydrates factual metadata', () => {
    const fenced = extractJsonFromLlmResponse({
      choices: [{ finish_reason: 'stop', message: { content: '```json\n{"briefs":[{"topic_id":"T1"}]}\n```' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    assert.equal(fenced.parsed.briefs[0].topic_id, 'T1');
    assert.throws(() => extractJsonFromLlmResponse({
      choices: [{ finish_reason: 'stop', message: { content: '   ', reasoning_content: 'abc' } }],
    }), /empty JSON content/i);

    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, includeInactive: true });
    const bench = sig.benchmarks.find((b) => b.ev_id === 'EV-02-003');
    const [hydrated] = hydrateLlmBriefs({
      briefs: [{
        schema_version: '3.0',
        topic_id: 'FX-TEST-01',
        production: { blogger_id: mems[0].blogger_id, date: '2026-12-27' },
        topic_and_hook: { ctr_hook: { core_hook: '修丽可色修避坑', sub_hook: '', must_show_entities: ['修丽可色修'], no_face_adapted: false, source_hook_pattern: '' } },
        product_and_ammo: {
          primary_sku: { sku_id: 'skinceuticals_phyto', name: '修丽可 色修精华' },
          secondary_skus: ['珂润 润浸保湿滋养乳霜'],
          ammo_pack: {
            verified_pain_points: ['可爱、小猫、喜欢'],
            benchmark_refs: [{ ev_id: 'EV-02-003', why_ref: 'test' }],
          },
        },
        recommended_skin_id: 'should_be_stripped',
        asset_completeness: 'missing',
        audit_meta: { evidence_refs: ['EV-02-003', 'EV-04-skinceuticals_phyto'] },
      }],
      bloggerMemories: mems,
      cleanedSignals: sig,
      date: '2026-12-27',
    });
    assert.equal(hydrated.schema_version, '3.0');
    assert.equal('recommended_skin_id' in hydrated, false);
    assert.equal('asset_completeness' in hydrated, false);
    assert.equal(hydrated.product_and_ammo.secondary_skus[0].sku_id, 'curel_moisture_cream');
    assert.equal(hydrated.product_and_ammo.ammo_pack.benchmark_refs[0].note_url, bench.note_url);
    assert.equal(hydrated.product_and_ammo.ammo_pack.benchmark_refs[0].likes, bench.likes);
    assert.equal(hydrated.audit_meta.query_evidence.top1_likes, bench.likes);
    assert.deepEqual(hydrated.product_and_ammo.ammo_pack.verified_pain_points, []);
  });

  it('retries under strictEditorialChecks when avoid_acid blogger leaks acid or title >20 chars', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const luHeng = mems.find((m) => m.name === '陆恒');
    const cleanRef = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );

    let sawEditorialWarning = false;
    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      maxRetries: 2,
      strictEditorialChecks: true,
      llmFetcher: async (reqBody, attempt) => {
        if (attempt === 0) {
          const bad = JSON.parse(JSON.stringify(cleanRef));
          const luItem = bad.find((b) => b.production.blogger_id === luHeng.blogger_id);
          luItem.topic_and_hook.title_directions[0] = '这是一条绝对超过二十个字长度用来测试的刷酸标题哈哈哈哈';
          return { choices: [{ message: { content: JSON.stringify({ briefs: bad }) } }] };
        }
        const ctx = JSON.parse(reqBody.messages[1].content);
        sawEditorialWarning = String(ctx.previousValidationErrors || '').includes('editorialWarnings');
        return { choices: [{ message: { content: JSON.stringify({ briefs: cleanRef }) } }] };
      },
    });
    assert.equal(sawEditorialWarning, true);
    assert.equal(res.attempts, 2);
    assert.equal(res.autoRepaired, false);
    assert.equal(res.report.allPassed, true);
    assert.ok(res.llmMeta);
  });

  it('runs evaluateArm & runAbComparison and writes JSON + Markdown reports', () => {
    const tmp = makeTempDir('fuxi-ab-');
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const payload = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8'));
    payload.briefs = sanitizeLegacy20261227MockBriefs(payload.briefs);
    const single = evaluateArm({ label: 'Arm A', briefsPayload: payload, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27' });
    assert.equal(single.qa.allPassed, true);
    assert.equal(single.guardrailCleanliness.luHengAcidLeaks.length, 0);
    assert.equal(single.guardrailCleanliness.noisyPainpointLeaks.length, 0);

    const out = runAbComparison({
      arms: [
        { label: 'Arm A', briefsPayload: payload },
        { label: 'Arm B', briefsPayload: payload },
      ],
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      outDir: tmp,
    });
    assert.equal(fs.existsSync(out.jsonPath), true);
    assert.equal(fs.existsSync(out.mdPath), true);
    assert.equal(out.report.pairwiseAB.primarySkuOverlap.ratio, 1);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('parses SSE chat completion streams with reasoning_content and usage', async () => {
    const enc = new TextEncoder();
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"think "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"more","content":"{\\"briefs\\":["}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"]}"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":40,"total_tokens":140,"completion_tokens_details":{"reasoning_tokens":30}}}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(enc.encode(c));
        controller.close();
      },
    });
    const resp = new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    const assembled = await readChatCompletionStream(resp);
    assert.equal(assembled.choices[0].finish_reason, 'stop');
    assert.equal(assembled.choices[0].message.reasoning_content, 'think more');
    assert.equal(assembled.choices[0].message.content, '{"briefs":[]}');
    assert.equal(assembled.usage.completion_tokens_details.reasoning_tokens, 30);
  });

  it('splits track batches sequentially and passes reserved_from_prior_batches into Batch 2', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const cleanRef = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );

    const calls = [];
    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      batchStrategy: 'track',
      maxBloggersPerBatch: 3,
      llmFetcher: async (reqBody, attempt, info) => {
        const ctx = JSON.parse(reqBody.messages[1].content);
        calls.push({ label: info.batchLabel, bloggerCount: ctx.bloggers.length, reserved: ctx.reserved_from_prior_batches || null });
        const ids = new Set(info.batchMemories.map((m) => m.blogger_id));
        return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: cleanRef.filter((b) => ids.has(b.production.blogger_id)) }) } }] };
      },
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[0].label, 'general_image_text#1');
    assert.equal(calls[0].bloggerCount, 3);
    assert.equal(calls[0].reserved, null);
    assert.equal(calls[1].label, 'general_image_text:静静');
    assert.equal(calls[1].bloggerCount, 1);
    assert.equal(calls[2].label, 'oily_acne:陆恒');
    assert.equal(calls[2].bloggerCount, 1);
    assert.ok(calls[2].reserved.primary_sku_ids.length >= 6);
    assert.equal(res.llmMeta.batchCount, 3);
    assert.equal(res.report.allPassed, true);
    assert.equal(res.briefs.length, 15);
  });

  it('keeps upstream seeds persona/price-tier clean and orders compact context for prefix caching', () => {
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });

    const manmanzi = mems.find((m) => m.name === '成分党馒馒子');
    const li = mems.find((m) => m.name.includes('梨'));
    const luHeng = mems.find((m) => m.name === '陆恒');
    const mmTop5 = oppPack.perBlogger[manmanzi.blogger_id].top_opportunities.slice(0, 5);
    const liTop5 = oppPack.perBlogger[li.blogger_id].top_opportunities.slice(0, 5);
    const luTop5 = oppPack.perBlogger[luHeng.blogger_id].top_opportunities.slice(0, 5);

    assert.equal(mmTop5.some((o) => o.primary_sku_id === 'wanziquanhong_cream'), false, 'wanziquanhong should not appear in mid_high top 5');
    assert.equal(luTop5.some((o) => /护手霜/.test(`${o.query} ${o.label}`)), false, 'hand cream should not appear in LuHeng top 5');
    const liFirstOilOrBlackhead = liTop5.findIndex((o) => /黑头|闭口|果酸|卸妆油|控油/.test(`${o.query} ${o.label}`));
    const liFirstLipi = liTop5.findIndex((o) => /脂皮|脂溢性皮炎/.test(`${o.query} ${o.label}`));
    assert.ok(liFirstOilOrBlackhead >= 0 && (liFirstLipi === -1 || liFirstOilOrBlackhead < liFirstLipi), 'oily_acne non-avoid_acid should prioritize blackhead/acne over 脂皮');

    const idxMap = new Map(mems.map((m, i) => [m.blogger_id, i + 1]));
    const ctx = buildCompactLlmContext({
      opportunityPack: oppPack,
      bloggerMemories: [luHeng],
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      minPerBlogger: 3,
      bloggerGlobalIndexMap: idxMap,
    });
    const keys = Object.keys(ctx);
    assert.ok(keys.indexOf('evidence_pool') < keys.indexOf('bloggers'), 'evidence_pool must precede bloggers for prompt prefix caching');
    assert.equal(ctx.bloggers[0].suggested_topic_id_prefix, 'FX-20261227-B05');
    assert.ok(ctx.bloggers[0].positioning_bio.length > 0);
    assert.ok(ctx.bloggers[0].price_tier_rule.includes('护手霜'));
  });

  it('partitions disjoint exclusive blogger lanes with avoid_acid/price-tier separation', () => {
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const lanes = buildExclusiveBloggerLanes({ bloggerMemories: mems, opportunityPack: oppPack, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG });

    const allSkus = new Set();
    const allBr = new Set();
    const allPr = new Set();
    for (const mem of mems) {
      const l = lanes.get(mem.blogger_id);
      assert.ok(l.allowed_primary_sku_ids.length >= 5, `${mem.name} should have >=5 SKUs`);
      assert.ok(l.allowed_breakout_ev_ids.length >= 2, `${mem.name} should have >=2 breakouts`);
      for (const s of l.allowed_primary_sku_ids) {
        assert.equal(allSkus.has(s), false, `duplicate SKU across lanes: ${s}`);
        allSkus.add(s);
      }
      for (const b of l.allowed_breakout_ev_ids) {
        const bRow = sig.benchmarks.find((x) => x.ev_id === b) || sig.competitors.find((x) => x.ev_id === b);
        const hm = bRow ? (bRow.hook_meta || classifyHookTransferability(bRow)) : null;
        if (hm?.tier !== 'L1_UNIVERSAL_FRAME') {
          assert.equal(allBr.has(b), false, `duplicate L2/L3 breakout across lanes: ${b}`);
        }
        allBr.add(b);
      }
      for (const p of l.allowed_search_probe_ev_ids) {
        assert.equal(allPr.has(p), false, `duplicate probe across lanes: ${p}`);
        allPr.add(p);
      }
    }
    const lu = mems.find((m) => m.name === '陆恒');
    const luLane = lanes.get(lu.blogger_id);
    assert.ok(luLane.allowed_breakout_ev_ids.includes('EV-02-007') || luLane.allowed_breakout_ev_ids.includes('EV-03-020'));
    assert.equal(luLane.allowed_primary_sku_ids.includes('roopy_hand_cream'), false);
    const mm = mems.find((m) => m.name === '成分党馒馒子');
    assert.equal(lanes.get(mm.blogger_id).allowed_primary_sku_ids.includes('wanziquanhong_cream'), false);
  });

  it('catches same-blogger same-concept collisions, allows distinct facial serums, and normalizes commercial_shell_borrow', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const cleanRef = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );

    // Normalize mis-tagged commercial_shell_borrow on pure organic benchmark EV-03-020
    const [norm] = hydrateLlmBriefs({
      briefs: [{ schema_version: '3.0', topic_id: 'T1', production: { blogger_id: mems[0].blogger_id, slot_role: 'commercial_shell_borrow' }, audit_meta: { evidence_refs: ['EV-03-020'] } }],
      bloggerMemories: mems,
      cleanedSignals: sig,
      date: '2026-12-27',
    });
    assert.equal(norm.production.slot_role, 'wild_viral_breakout');

    // Same-blogger spot-acne collision + general_skincare loophole triggers retry under strictEditorialChecks
    const li = mems.find((m) => m.name.includes('梨'));
    const liRef = cleanRef.filter((b) => b.production.blogger_id === li.blogger_id);
    let sawCollisionWarning = false;
    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: [li],
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      maxRetries: 2,
      strictEditorialChecks: true,
      llmFetcher: async (reqBody, attempt) => {
        if (attempt === 0) {
          const bad = JSON.parse(JSON.stringify(liRef));
          bad[1].product_and_ammo.primary_sku.sku_id = 'general_skincare';
          bad[1].product_and_ammo.primary_sku.name = '祛痘膏点涂通用';
          bad[1].topic_and_hook.title_directions[0] = '原来祛痘膏一直涂错了？';
          bad[1].topic_and_hook.search_core_query = '祛痘膏点涂错误';
          return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: bad }) } }] };
        }
        const ctx = JSON.parse(reqBody.messages[1].content);
        sawCollisionWarning = String(ctx.previousValidationErrors || '').includes('同博主同品类/同概念撞车')
          && String(ctx.previousValidationErrors || '').includes('general_skincare');
        return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: liRef }) } }] };
      },
    });
    assert.equal(sawCollisionWarning, true);
    assert.equal(res.attempts, 2);
    assert.equal(res.report.allPassed, true);
  });

  it('runs 5-way parallel synthesis and recovers via targeted Phase-2 collision retry only for colliding blogger', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const cleanRef = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );

    const callLog = [];
    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      batchStrategy: 'parallel',
      concurrency: 5,
      staggerMs: 0,
      llmFetcher: async (reqBody, attempt, info) => {
        const mem = info.batchMemories[0];
        const ctx = JSON.parse(reqBody.messages[1].content);
        callLog.push({ label: info.batchLabel, hasLane: Boolean(ctx.bloggers[0].exclusive_primary_lane), hasReserved: Boolean(ctx.reserved_from_prior_batches) });
        const mine = JSON.parse(JSON.stringify(cleanRef.filter((b) => b.production.blogger_id === mem.blogger_id)));
        // Force ONLY the last blogger to collide on Wave 1, then succeed on Phase-2 retry
        if (mem.name === '陆恒' && !info.batchLabel.includes('retry-collision')) {
          mine[0].product_and_ammo.primary_sku.sku_id = cleanRef[0].product_and_ammo.primary_sku.sku_id;
        }
        return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: mine }) } }] };
      },
    });
    assert.equal(callLog.length, 6, '5 parallel calls + 1 targeted retry only');
    assert.equal(callLog.every((c) => c.hasLane), true);
    assert.equal(callLog.some((c) => c.label.includes('retry-collision') && c.hasReserved), true);
    assert.equal(res.autoRepaired, false);
    assert.equal(res.report.allPassed, true);
    assert.equal(res.briefs.length, 15);
    assert.equal(res.llmMeta.batchStrategy, 'parallel');
    assert.equal(res.llmMeta.concurrency, 5);
    assert.ok(Number.isFinite(res.llmMeta.wallClockMs));
  });

  it('normalizes Gemini native generateContent responses (thought filtering + usageMetadata) and resolves gemini_native config', () => {
    const cfg = resolveLlmApiConfig({
      provider: 'gemini_native',
      baseUrl: 'https://relay.example/v1beta',
      apiKey: 'test-key',
      model: 'gemini-4-neon',
    }, {});
    assert.equal(cfg.provider, 'gemini_native');
    assert.equal(cfg.maxTokens, 16384);
    assert.equal(cfg.timeoutMs, 300_000);
    assert.equal(cfg.isReasoningModel, true);

    const aliasCfg = resolveLlmApiConfig({ provider: 'gemini', baseUrl: 'https://relay.example/v1beta', apiKey: 'test-key', model: 'gemini-4-neon' }, {});
    assert.equal(aliasCfg.provider, 'gemini_native');

    const inferredCfg = resolveLlmApiConfig({ baseUrl: 'https://relay.example/v1beta', apiKey: 'test-key', model: 'gemini-4-neon' }, { DEEPSEEK_API_KEY: 'ds-key' });
    assert.equal(inferredCfg.provider, 'gemini_native');

    const rawGemini = {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { thought: true, text: 'internal reasoning plan' },
              { text: '```json\n{"briefs":[{"topic_id":"FX-1"}]}\n```' },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 6889,
        candidatesTokenCount: 3862,
        thoughtsTokenCount: 531,
        cachedContentTokenCount: 120,
        totalTokenCount: 11282,
      },
    };
    const norm = normalizeGeminiNativeResponse(rawGemini);
    assert.equal(norm.choices[0].finish_reason, 'STOP');
    assert.equal(norm.choices[0].message.reasoning_content, 'internal reasoning plan');
    assert.equal(norm.usage.prompt_tokens, 6889);
    assert.equal(norm.usage.completion_tokens, 3862);
    assert.equal(norm.usage.completion_tokens_details.reasoning_tokens, 531);
    assert.equal(norm.usage.prompt_tokens_details.cached_tokens, 120);
    assert.equal(norm.usage.total_tokens, 11282);

    const extracted = extractJsonFromLlmResponse(rawGemini);
    assert.deepEqual(extracted.parsed, { briefs: [{ topic_id: 'FX-1' }] });
    assert.ok(extracted.reasoningChars > 0);
    assert.equal(extracted.usage.total_tokens, 11282);
  });

  it('scopes evidence_pool to exclusive lanes under 18KB per blogger and runs 5-way parallel gemini_native synthesis', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const cleanRef = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );
    const lanes = buildExclusiveBloggerLanes({ bloggerMemories: mems, opportunityPack: oppPack, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG });
    const sysPrompt = buildFlagshipSystemPrompt({ minPerBlogger: 3, date: '2026-12-27' });
    const idxMap = new Map(mems.map((m, i) => [m.blogger_id, i + 1]));

    for (const mem of mems) {
      const lane = lanes.get(mem.blogger_id);
      const ctx = buildCompactLlmContext({
        opportunityPack: oppPack,
        bloggerMemories: [mem],
        cleanedSignals: sig,
        verticalConfig: VERTICAL_CONFIG,
        date: '2026-12-27',
        bloggerGlobalIndexMap: idxMap,
        exclusiveLanesMap: lanes,
        scopePoolToLane: true,
      });
      const combined = `${sysPrompt}\n\n【输入数据 JSON】\n${JSON.stringify(ctx)}`;
      assert.ok(combined.length < 18000, `${mem.name} combined prompt length ${combined.length} should be < 18000`);
      const skuIds = new Set(ctx.evidence_pool.verified_skus_04.map((s) => s.sku_id));
      for (const laneSku of lane.allowed_primary_sku_ids) {
        assert.equal(skuIds.has(laneSku), true, `${mem.name} missing lane SKU ${laneSku}`);
      }
      const pkPeers = ctx.evidence_pool.verified_skus_04.filter((s) => s.pk_peer_only);
      assert.ok(pkPeers.length <= 5, `${mem.name} pk_peer_only count ${pkPeers.length} should be <= 5`);
      if (mem.name.includes('陆恒')) {
        for (const s of ctx.evidence_pool.verified_skus_04) {
          const skuLabel = `${s.brand || ''} ${s.product_name || ''}`.replace(/氨基酸/g, '');
          assert.equal(/果酸|水杨酸|杏仁酸|壬二酸|酸/.test(skuLabel), false, `陆恒 pool leaked acid SKU ${s.sku_id}`);
        }
      }
    }

    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      apiConfig: {
        provider: 'gemini_native',
        baseUrl: 'https://relay.example/v1beta',
        apiKey: 'test-key',
        model: 'gemini-4-neon',
      },
      batchStrategy: 'parallel',
      concurrency: 5,
      staggerMs: 0,
      llmFetcher: async (reqBody, attempt, info) => {
        assert.equal(info.provider, 'gemini_native');
        assert.ok(Array.isArray(reqBody.contents));
        assert.equal(reqBody.generationConfig.responseMimeType, 'application/json');
        const mem = info.batchMemories[0];
        const mine = JSON.parse(JSON.stringify(cleanRef.filter((b) => b.production.blogger_id === mem.blogger_id)));
        return {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { thought: true, text: 'plan' },
                  { text: JSON.stringify({ briefs: mine }) },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 5000,
            candidatesTokenCount: 2500,
            thoughtsTokenCount: 400,
            totalTokenCount: 7900,
          },
        };
      },
    });
    assert.equal(res.report.allPassed, true);
    assert.equal(res.autoRepaired, false);
    assert.equal(res.briefs.length, 15);
    assert.equal(res.llmMeta.provider, 'gemini_native');
    assert.equal(res.llmMeta.totalUsage.reasoning_tokens, 2000);
    assert.equal(res.llmMeta.totalUsage.total_tokens, 39500);
  });

  it('v3 decoupling: rejects layout leaks, enforces structured PK secondary_skus, 3D F12 diversity, cleanser fix, and primary->fallback failover', async () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const cleanV3 = sanitizeLegacy20261227MockBriefs(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
        .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
    );

    // 1. Layout leak in ctr_hook fails validateTopicBriefShape & F06
    const leakBriefs = JSON.parse(JSON.stringify(cleanV3));
    leakBriefs[0].topic_and_hook.ctr_hook.core_hook = '芝士黑底横幅';
    assert.equal(validateTopicBriefShape(leakBriefs[0]).ok, false);
    const leakQa = validateBriefs({ briefs: leakBriefs, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27', requireStage0Fields: true });
    assert.equal(leakQa.gates.find((g) => g.id === 'F06').pass, false);

    // 2. dual_sku_pk with empty secondary_skus fails F11 & checkEditorialQuality; version_variant with sku_id=null passes
    const pkBad = JSON.parse(JSON.stringify(cleanV3));
    pkBad[0].topic_and_hook.content_archetype = 'dual_sku_pk';
    pkBad[0].product_and_ammo.secondary_skus = [];
    assert.equal(validateTopicBriefShape(pkBad[0]).ok, false);
    assert.ok(checkEditorialQuality({ briefs: pkBad, bloggerMemories: mems, opportunityPack: oppPack, cleanedSignals: sig }).some((w) => w.includes('secondary_skus')));
    pkBad[0].product_and_ammo.secondary_skus = [{ sku_id: null, name: '优斐斯 5%传明酸精华液', role: 'version_variant' }];
    assert.equal(validateTopicBriefShape(pkBad[0]).ok, true);

    // 3. F12 3D diversity fails if interaction_goal collapses to 1 value for a blogger
    const flatGoal = JSON.parse(JSON.stringify(cleanV3));
    for (const b of flatGoal.filter((x) => x.production.blogger_id === mems[0].blogger_id)) {
      b.topic_and_hook.interaction_goal = 'save_utility';
    }
    const f12Qa = validateBriefs({ briefs: flatGoal, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-27', requireStage0Fields: true });
    assert.equal(f12Qa.gates.find((g) => g.id === 'F12').pass, false);

    // 4. cleanser false-positive fix: 白泥清洁面膜 + 至本洁面乳 do NOT collide
    const li = mems.find((m) => m.name.includes('梨'));
    const pair = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === li.blogger_id)));
    pair[0].product_and_ammo.primary_sku = { sku_id: 'kiehls_rare_earth_mask', name: '科颜氏 亚马逊白泥清洁面膜', brand: '科颜氏', category: '面膜', price_tier: '中端' };
    pair[0].topic_and_hook.search_core_query = '白泥清洁面膜用法';
    pair[0].topic_and_hook.title_directions[0] = '白泥清洁面膜怎么敷不辣脸';
    pair[2].product_and_ammo.primary_sku = { sku_id: 'zhiben_cleanser', name: '至本 舒颜修护洁面乳', brand: '至本', category: '洁面', price_tier: '平价' };
    pair[2].topic_and_hook.search_core_query = '至本洁面洗感';
    pair[2].topic_and_hook.title_directions[0] = '至本洁面适合油皮吗';
    const edPair = checkEditorialQuality({ briefs: pair, bloggerMemories: [li], opportunityPack: oppPack, cleanedSignals: sig });
    assert.equal(edPair.some((w) => w.includes('重复细分概念') && w.includes('cleanser')), false, `Unexpected cleanser collision: ${edPair.join('; ')}`);

    // 5. Primary (gemini_native) failure on 1 blogger fails over cleanly to fallback (deepseek-flash)
    const fbRes = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      apiConfig: { provider: 'gemini_native', baseUrl: 'https://relay.example/v1beta', apiKey: 'test-g', model: 'gemini-4-neon' },
      fallbackApiConfig: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'test-ds', model: 'deepseek-flash' },
      batchStrategy: 'parallel',
      concurrency: 5,
      staggerMs: 0,
      maxRetries: 1,
      llmFetcher: async (reqBody, attempt, info) => {
        const mem = info.batchMemories[0];
        if (info.provider === 'gemini_native' && mem.name === '陆恒') {
          throw new Error('simulated relay outage');
        }
        const mine = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === mem.blogger_id)));
        if (info.provider === 'gemini_native') {
          return {
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ briefs: mine }) }] } }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 },
          };
        }
        return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: mine }) } }], usage: { prompt_tokens: 900, completion_tokens: 450, total_tokens: 1350 } };
      },
    });
    assert.equal(fbRes.report.allPassed, true);
    assert.equal(fbRes.autoRepaired, false);
    assert.equal(fbRes.llmMeta.fallbackUsed, true);
    assert.equal(fbRes.llmMeta.fallbackModel, 'deepseek-flash');
    assert.equal(fbRes.llmMeta.fallbackBatches.length, 1);
    assert.ok(fbRes.llmMeta.fallbackBatches[0].includes('陆恒'));
  });

  it('resolveFallbackLlmApiConfig isolates primary FUXI_LLM_* env and supports auto deepseek-flash fallback', () => {
    const env = {
      FUXI_LLM_PROVIDER: 'gemini_native',
      FUXI_LLM_BASE_URL: 'https://api.pytn.blog/v1beta',
      FUXI_LLM_API_KEY: 'fake-gemini-key',
      FUXI_LLM_MODEL: 'gemini-4-neon',
      DEEPSEEK_API_KEY: 'fake-ds-key',
    };
    const primary = resolveLlmApiConfig({}, env);
    assert.equal(primary.provider, 'gemini_native');
    assert.equal(primary.baseUrl, 'https://api.pytn.blog/v1beta');
    assert.equal(primary.apiKey, 'fake-gemini-key');

    // Explicit DeepSeek fallback must NOT bleed primary Gemini relay baseUrl or apiKey
    const explicitFb = resolveFallbackLlmApiConfig({ provider: 'deepseek', model: 'deepseek-flash' }, env, primary);
    assert.ok(explicitFb);
    assert.equal(explicitFb.provider, 'deepseek');
    assert.equal(explicitFb.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(explicitFb.apiKey, 'fake-ds-key');
    assert.equal(explicitFb.model, 'deepseek-flash');

    // Implicit auto-fallback when primary is gemini_native and DEEPSEEK_API_KEY is present
    const autoFb = resolveFallbackLlmApiConfig(null, env, primary);
    assert.ok(autoFb);
    assert.equal(autoFb.provider, 'deepseek');
    assert.equal(autoFb.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(autoFb.apiKey, 'fake-ds-key');
    assert.equal(autoFb.model, 'deepseek-flash');

    // FUXI_LLM_FALLBACK_DISABLE=1 suppresses auto-fallback
    const disabledFb = resolveFallbackLlmApiConfig(null, { ...env, FUXI_LLM_FALLBACK_DISABLE: '1' }, primary);
    assert.equal(disabledFb, null);
  });

  it('normalizes EV-01-SEARCH-* benchmark_refs with note_url/likes/slr and rejects incomplete v3 benchmark_refs', () => {
    const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const probe = sig.searchProbes.find((p) => p.ev_id?.startsWith('EV-01-SEARCH-'));
    assert.ok(probe);

    const sample = convertLegacyV2BriefToV3(
      JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs[0],
      { bloggerMemories: mems, cleanedSignals: sig }
    );
    sample.product_and_ammo.ammo_pack.benchmark_refs = [{ ev_id: probe.ev_id, title: probe.keyword, why_ref: 'search test' }];
    assert.equal(validateTopicBriefShape(sample).ok, false);

    const [hydrated] = hydrateLlmBriefs({ briefs: [sample], bloggerMemories: mems, cleanedSignals: sig, date: '2026-12-27' });
    const ref = hydrated.product_and_ammo.ammo_pack.benchmark_refs[0];
    assert.equal(ref.ev_id, probe.ev_id);
    assert.equal(ref.note_url, '');
    assert.equal(ref.likes, typeof probe.top1_likes === 'number' ? probe.top1_likes : null);
    assert.equal(ref.slr, typeof probe.top1_slr === 'number' ? probe.top1_slr : null);
    assert.equal(ref.why_ref, 'search test');
    assert.equal(validateTopicBriefShape(hydrated).ok, true);

    // Also verify partial query_evidence ({ source }) on EV-04-only brief gets full nullable defaults
    const skuOnly = JSON.parse(JSON.stringify(hydrated));
    skuOnly.audit_meta.evidence_refs = ['EV-04-freeplus_cleanser'];
    skuOnly.audit_meta.query_evidence = { source: 'verified_sku_version_controversy' };
    assert.equal(validateTopicBriefShape(skuOnly).ok, false);
    const [hydSku] = hydrateLlmBriefs({ briefs: [skuOnly], bloggerMemories: mems, cleanedSignals: sig, date: '2026-12-27' });
    assert.equal(hydSku.audit_meta.query_evidence.source, 'verified_sku_version_controversy');
    assert.equal(hydSku.audit_meta.query_evidence.supply_band, 'unmeasured');
    assert.equal(hydSku.audit_meta.query_evidence.search_note_count_30d, null);
    assert.equal(hydSku.audit_meta.query_evidence.lowfan_hit_500, null);
    assert.equal(validateTopicBriefShape(hydSku).ok, true);
  });

  it('v4 hook taxonomy: quarantines real 2026-12-28 L0 noise and strictly enforces L2 compatibility', () => {
    // Real 2026-12-28 noise rows
    const n1 = classifyHookTransferability({ title: '冬天让哥帮忙擦身体乳', hot_comment_question: '【灰豚评论分析实采】热词: 身体(3)/涂到(3)/一句(3)/轻点(2)' });
    const n2 = classifyHookTransferability({ title: '存一些冬天哥帮忙擦身体乳的梦女梗', hot_comment_question: '' });
    const n3 = classifyHookTransferability({ title: '三问瑷尔博士', hot_comment_question: '【灰豚评论分析实采】热词: 于适(10)/品牌(8)/粉丝(4)/代言人(4)' });
    assert.equal(n1.tier, 'L0_NOISE');
    assert.equal(n2.tier, 'L0_NOISE');
    assert.equal(n3.tier, 'L0_NOISE');

    // Real 2026-12-28 valid L1 & L2 rows
    const l1 = classifyHookTransferability({ title: '原来自己涂护手霜的习惯是错误的', hot_comment_question: '热词: 护手霜(10)/擦干(3)' });
    const l2Ox = classifyHookTransferability({ title: '澳洲丨防晒放一年 致癌物翻倍', hot_comment_question: '热词: 防晒(28)/奥克(21)/立林(21)' });
    const l2Acid = classifyHookTransferability({ title: '韩国的毳毛黑头溶解剂好超前啊。。。', hot_comment_question: '热词: 黑头(8)/洁面(5)' });
    assert.equal(l1.tier, 'L1_UNIVERSAL_FRAME');
    assert.equal(l2Ox.tier, 'L2_MECHANISM_BOUND');
    assert.ok(l2Ox.mechanism_domains.includes('oxidation_degrade'));
    assert.equal(l2Acid.tier, 'L2_MECHANISM_BOUND');
    assert.ok(l2Acid.mechanism_domains.includes('pore_keratin_acid'));

    // Strict L2 compatibility matrix (4 = A)
    const anessa = { brand: '安热沙', product_name: '小金瓶防晒乳', category: '防晒' };
    const vc = { brand: '科兰黎', product_name: '抗氧1号VC精华', category: '面部精华' };
    const cleanser = { brand: '芙丽芳丝', product_name: '净润洗面霜', category: '洁面', top_pain_points: '【实采】氧化发黄? 假滑变涩' };
    const hfpAcid = { brand: 'HFP', product_name: '果酸精粹爽肤水', category: '化妆水' };
    const drYu = { brand: '玉泽', product_name: '皮肤屏障修护保湿霜', category: '乳液/面霜', top_pain_points: '【实采】不闷痘' };
    assert.equal(evaluateHookSubjectCompatibility(l1, cleanser).compatible, true);
    assert.equal(evaluateHookSubjectCompatibility(l2Ox, anessa).compatible, true);
    // Sunscreen-expiry/carcinogen warning must NOT downgrade to a non-sunscreen VC serum
    assert.equal(evaluateHookSubjectCompatibility(l2Ox, vc).compatible, false);
    const l2VcOx = classifyHookTransferability({ title: 'VC精华氧化发黄还能涂吗', hot_comment_question: '热词: 氧化/反黑' });
    assert.equal(evaluateHookSubjectCompatibility(l2VcOx, vc).compatible, true);
    assert.equal(evaluateHookSubjectCompatibility(l2Ox, cleanser).compatible, false);
    assert.equal(evaluateHookSubjectCompatibility(l2Acid, hfpAcid).compatible, true);
    assert.equal(evaluateHookSubjectCompatibility(l2Acid, drYu).compatible, false);
    assert.ok(!inferSkuMechanismDomains(cleanser).includes('oxidation_degrade'));
  });

  it('v4 6-dim persona scorer unlocks stage, narrative style, history viral DNA, and real memories', () => {
    const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: shared.ok ? shared.snapshot : null, includeSnapshotOnlyAccounts: false, includeInactive: true });
    const byName = (kw) => mems.find((m) => m.name.includes(kw));

    const mm = byName('馒馒子').persona_profile;
    assert.equal(mm.account_weight, 1.0);
    assert.equal(mm.stage, 'high_save_veteran');
    assert.equal(mm.narrative_style, 'checklist_minimalist');
    assert.ok(mm.history_dna.winning_patterns.includes('family_guide'));
    assert.ok(mm.real_experience_tokens.includes('壬二酸'));

    const kk = byName('可可爱').persona_profile;
    assert.equal(kk.stage, 'high_comment_companion');
    assert.ok(kk.history_dna.winning_patterns.includes('usage_reversal'));

    const li = byName('梨的护肤日常').persona_profile;
    assert.equal(li.stage, 'high_save_veteran');
    assert.equal(li.narrative_style, 'pro_breakdown');
    assert.ok(li.history_dna.winning_patterns.includes('family_guide'));

    const jj = byName('静静').persona_profile;
    assert.equal(jj.stage, 'cold_start');
    assert.equal(jj.narrative_style, 'pitfall_buyer');

    const lh = byName('陆恒');
    assert.equal(lh.persona_profile.stage, 'cold_start');
    assert.equal(lh.persona_profile.narrative_style, 'fast_qa_consultant');
    assert.equal(scorePersonaFit(lh, { textBlob: 'HFP果酸水刷酸去黑头' }).allowed, false);
    assert.equal(scorePersonaFit(lh, { textBlob: '玉泽屏障修护霜 脂皮维稳', content_archetype: 'pain_qa_diagnosis', interaction_goal: 'comment_debate' }).allowed, true);
  });

  it('v4 cooldown bridge enforces T-1 same-blogger only, releases T-2, and honors ShowMe topic-decisions.json', () => {
    const tmp = makeTempDir('fuxi-decisions-');
    fs.mkdirSync(path.join(tmp, 'outbox/2026-12-27'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'outbox/2026-12-26'), { recursive: true });
    writeJson(path.join(tmp, 'outbox/2026-12-27/topics-briefs.json'), {
      schema_version: '3.0',
      briefs: [{
        schema_version: '3.0',
        topic_id: 'FX-Y-01',
        production: { blogger_id: 'b_a', blogger_name: 'A' },
        topic_and_hook: { title_directions: ['防晒放一年真致癌？'] },
        product_and_ammo: { primary_sku: { sku_id: 'anessa_gold_milk', name: '安热沙小金瓶' } },
      }],
    });
    writeJson(path.join(tmp, 'outbox/2026-12-26/topics-briefs.json'), {
      schema_version: '3.0',
      briefs: [{
        schema_version: '3.0',
        topic_id: 'FX-T2-01',
        production: { blogger_id: 'b_a', blogger_name: 'A' },
        topic_and_hook: { title_directions: ['旧题T-2'] },
        product_and_ammo: { primary_sku: { sku_id: 'galenic_vc_serum', name: '科兰黎VC' } },
      }],
    });

    // Without ShowMe file -> graceful no-op, T-1 active for b_a only, T-2 released!
    const dNoShowme = loadTopicDecisions({ fuxiRoot: tmp, date: '2026-12-28', decisionsPath: path.join(tmp, 'missing.json') });
    assert.equal(dNoShowme.showmeLoaded, false);
    assert.equal(checkBloggerTopicCooldown(dNoShowme, 'b_a', { primarySkuId: 'anessa_gold_milk' }).cooldownType, 'yesterday_t1');
    assert.equal(checkBloggerTopicCooldown(dNoShowme, 'b_b', { primarySkuId: 'anessa_gold_milk' }).blocked, false);
    assert.equal(checkBloggerTopicCooldown(dNoShowme, 'b_a', { primarySkuId: 'galenic_vc_serum' }).blocked, false);

    // With ShowMe decisions snapshot -> adopted 14d + rejected 7d active
    const decPath = path.join(tmp, 'topic-decisions.json');
    writeJson(decPath, {
      schema_version: '1.0.0',
      decisions: [
        { blogger_id: 'b_a', date: '2026-12-20', primary_sku_id: 'dr_yu_barrier_cream', status: 'selected' },
        { blogger_id: 'b_a', date: '2026-12-24', primary_sku_id: 'fuerjia_white_mask', hook_ev_id: 'EV-02-099', status: 'archived' },
        { blogger_id: 'b_a', date: '2026-12-10', primary_sku_id: 'old_adopted_sku', status: 'selected' }, // 18d old -> expired!
      ],
    });
    const dWith = loadTopicDecisions({ fuxiRoot: tmp, date: '2026-12-28', decisionsPath: decPath });
    assert.equal(dWith.showmeLoaded, true);
    assert.equal(checkBloggerTopicCooldown(dWith, 'b_a', { primarySkuId: 'dr_yu_barrier_cream' }).cooldownType, 'adopted_14d');
    assert.equal(checkBloggerTopicCooldown(dWith, 'b_a', { primarySkuId: 'fuerjia_white_mask' }).cooldownType, 'rejected_7d');
    assert.equal(checkBloggerTopicCooldown(dWith, 'b_a', { primarySkuId: 'old_adopted_sku' }).blocked, false);
  });
});
