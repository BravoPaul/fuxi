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
import { recordFeedback } from '../src/evolution/record-feedback.mjs';
import { evolveStrategy } from '../src/evolution/evolve-strategy.mjs';
import { parseCSV, writeCsv, writeJson } from '../src/lib/csv.mjs';
import { renderMatrixXlsx, SUMMARY_COLUMNS, SUMMARY_SHEET_NAME, DETAIL_COLUMNS, DETAIL_SHEET_NAME } from '../src/render/render-matrix-xlsx.mjs';
import { generateDispatch, buildShortSkuQueries } from '../src/commander/generate-dispatch.mjs';
import { isOnCooldown, loadCursorState, markScraped, saveCursorState, withHarvesterLock, getLockPath } from '../src/harvester/runtime.mjs';
import { ingestRawToInbox, runHuitunHarvester } from '../src/harvester/huitun-runner.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
  const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
  const liveBriefs = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-25/topics-briefs.json'), 'utf8')).briefs;

  it('passes all 12/12 gates on the Day-1 viral briefs (including 无广 and V1/V2/V3)', () => {
    const res = validateBriefs({ briefs: liveBriefs, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-25' });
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

    const res = validateBriefs({ briefs: mutated, bloggerMemories: mems, cleanedSignals: sig, verticalConfig: VERTICAL_CONFIG, date: '2026-12-25' });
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
    assert.equal(s1.getRow(2).getCell(8).value, briefs[0].vbs_v3.total);
    assert.equal(typeof s1.getRow(2).getCell(8).value, 'number');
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
    assert.equal(s2.getRow(2).getCell(19).value, briefs[0].vbs_v3.total);
    assert.equal(s2.getRow(2).getCell(21).dataValidation.type, 'list');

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
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });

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
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });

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
});
