import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import {
  ALLOWED_NATIVE_SKIN_TYPES,
  ALLOWED_TRACK_IDS,
  validateSharedProfileSnapshot,
} from '../src/schemas/shared-profile-snapshot.schema.mjs';
import {
  loadSharedProfiles,
  resolveSharedSnapshotPath,
  syncSharedProfiles,
} from '../src/bridges/load-shared-profiles.mjs';
import {
  annotateSignalsWithAdRisk,
  evaluateAdAndFraudRisk,
} from '../src/qa/ad-fraud-detector.mjs';
import { auditInbox } from '../src/qa/inbox-auditor.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import { loadOrInitWeights, loadOrInitWeightsV3 } from '../src/engine/tps-scorer.mjs';
import { validateTopicBriefShape } from '../src/schemas/topic-brief.schema.mjs';
import { validateBriefs } from '../src/qa/brief-validator.mjs';
import { synthesizeWithLlm } from '../src/synthesis/llm-synthesizer.mjs';
import { renderOutbox } from '../src/render/render-outbox.mjs';
import { parseCSV, writeCsv, writeJson } from '../src/lib/csv.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleSnapshot() {
  return {
    schema_version: '1.0.0',
    exported_at: '2026-12-26T09:00:00.000Z',
    source: 'showme',
    org_id: 'org_yayou',
    track_groups: [
      {
        track_id: 'oily_acne',
        name: '油痘肌',
        group_public_keywords: ['油痘肌护肤', '去闭口', '刷酸'],
        compliance_profile: 'skincare_active_acid',
        status: 'active',
      },
      {
        track_id: 'dry_skin',
        name: '干皮',
        group_public_keywords: ['干皮保湿面霜', '秋冬起皮卡粉', '以油养肤'],
        compliance_profile: 'skincare_dry_moisturize',
        status: 'active',
      },
      {
        track_id: 'antiaging',
        name: '抗衰',
        group_public_keywords: ['25岁初抗老', '早C晚A进阶', '淡纹紧致面霜'],
        compliance_profile: 'skincare_antiaging',
        status: 'active',
      },
      {
        track_id: 'luxury_skincare',
        name: '贵妇护肤',
        group_public_keywords: ['贵妇面霜', '赫莲娜', '神仙水'],
        compliance_profile: 'skincare_luxury',
        status: 'active',
      },
      {
        track_id: 'ingredient_nerd',
        name: '成分党',
        group_public_keywords: ['成分拆解', '早C晚A', '浓度梯度'],
        compliance_profile: 'skincare_ingredient',
        status: 'active',
      },
      {
        track_id: 'fat_loss',
        name: '减脂',
        group_public_keywords: ['减脂食谱', '低卡碳水', '代谢提升'],
        compliance_profile: 'wellness_general',
        status: 'reserved',
      },
      {
        track_id: 'wellness_internal',
        name: '大健康内调',
        group_public_keywords: ['鱼油内调', '抗炎饮食', '补剂测评'],
        compliance_profile: 'wellness_supplement',
        status: 'reserved',
      },
    ],
    account_profiles: [
      {
        account_id: 'acc_manmanzi',
        blogger_id: 'c-ob-1797862535617-00ebfd6a',
        name: '成分党馒馒子',
        xhs_handle: '@成分党馒馒子',
        org_id: 'org_yayou',
        operator_id: 'op_manmanzi',
        account_tier: 'L1_REAL_OLD_ACCOUNT',
        track_id: 'oily_acne',
        group_public_keywords: ['油痘肌护肤', '去闭口', '刷酸'],
        account_unique_keywords: ['水杨酸湿敷', '壬二酸', '黑头毛孔'],
        effective_keywords: ['油痘肌护肤', '去闭口', '刷酸', '水杨酸湿敷', '壬二酸', '黑头毛孔'],
        benchmark_accounts: [
          { id: 'bm_1', nickname: '钮祜禄芝士', handle: '@钮祜禄芝士', xhs_user_id: 'u1', weight: 0.6, style_note: '白底大瓶主视觉' },
        ],
        locked_skins: [
          { skin_id: 'skin_1', native_skin_type: 'light_bottle_hero' },
          { skin_id: 'skin_2', native_skin_type: 'minimal_white_table' },
        ],
        hard_boundaries: ['不露脸拍摄/出镜', '仅居家/桌面场景，不拍门店或外部场地'],
        monthly_review_due: '2027-01-26',
      },
      {
        account_id: 'acc_li',
        blogger_id: 'c-ob-1798010707533-733921f1',
        name: '梨的护肤日常',
        xhs_handle: '@梨的护肤日常',
        org_id: 'org_yayou',
        operator_id: 'op_manmanzi',
        account_tier: 'L1_REAL_OLD_ACCOUNT',
        track_id: 'antiaging',
        group_public_keywords: ['25岁初抗老', '早C晚A进阶', '淡纹紧致面霜'],
        account_unique_keywords: ['林清轩', 'A醇晚霜', '颈纹'],
        effective_keywords: ['25岁初抗老', '早C晚A进阶', '淡纹紧致面霜', '林清轩', 'A醇晚霜', '颈纹'],
        benchmark_accounts: [
          { id: 'bm_2', nickname: '薛珍珠', handle: '@薛珍珠', xhs_user_id: 'u2', weight: 0.7, style_note: '实拍极简风' },
        ],
        locked_skins: [
          { skin_id: 'skin_3', native_skin_type: 'real_photo_minimal' },
          { skin_id: 'skin_4', native_skin_type: 'single_image_short' },
        ],
        hard_boundaries: ['不露脸拍摄/出镜'],
        monthly_review_due: '2027-01-26',
      },
    ],
  };
}

describe('Stage 0: shared account-profiles.json contract & loader', () => {
  it('validates 5+1+1 tracks, 3+3=6 keyword inheritance, and 4 native light skins', () => {
    assert.equal(ALLOWED_TRACK_IDS.length, 7);
    assert.equal(ALLOWED_NATIVE_SKIN_TYPES.length, 4);

    const validSnap = makeSampleSnapshot();
    const res = validateSharedProfileSnapshot(validSnap);
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal(res.summary.track_groups_count, 7);
    assert.equal(res.summary.account_profiles_count, 2);

    // Reject broken 3+3=6 inheritance
    const badKeywords = makeSampleSnapshot();
    badKeywords.account_profiles[0].effective_keywords = ['油痘肌护肤', '去闭口', '刷酸', '水杨酸湿敷', '壬二酸'];
    const badKwRes = validateSharedProfileSnapshot(badKeywords);
    assert.equal(badKwRes.ok, false);
    assert.ok(badKwRes.errors.some((e) => e.includes('effective_keywords')));

    // Allow legitimate overlap between group_public_keywords and account_unique_keywords when effective_keywords === dedup(group ∪ account)
    const overlapKeywords = makeSampleSnapshot();
    overlapKeywords.account_profiles[0].account_unique_keywords = ['刷酸', '壬二酸', '黑头毛孔'];
    overlapKeywords.account_profiles[0].effective_keywords = ['油痘肌护肤', '去闭口', '刷酸', '壬二酸', '黑头毛孔'];
    const overlapRes = validateSharedProfileSnapshot(overlapKeywords);
    assert.equal(overlapRes.ok, true, overlapRes.errors.join('; '));

    // Reject tampered effective_keywords even if count looks right
    const tamperedKeywords = makeSampleSnapshot();
    tamperedKeywords.account_profiles[0].effective_keywords = ['油痘肌护肤', '去闭口', '刷酸', '水杨酸湿敷', '壬二酸', '篡改词'];
    const tamperedRes = validateSharedProfileSnapshot(tamperedKeywords);
    assert.equal(tamperedRes.ok, false);
    assert.ok(tamperedRes.errors.some((e) => e.includes('effective_keywords')));

    // Allow empty benchmark_accounts (0-3) and reject >3 benchmark_accounts
    const emptyBm = makeSampleSnapshot();
    emptyBm.account_profiles[0].benchmark_accounts = [];
    const emptyBmRes = validateSharedProfileSnapshot(emptyBm);
    assert.equal(emptyBmRes.ok, true, emptyBmRes.errors.join('; '));

    const tooManyBm = makeSampleSnapshot();
    tooManyBm.account_profiles[0].benchmark_accounts = [
      { id: 'bm_1', nickname: 'A', weight: 1 },
      { id: 'bm_2', nickname: 'B', weight: 1 },
      { id: 'bm_3', nickname: 'C', weight: 1 },
      { id: 'bm_4', nickname: 'D', weight: 1 },
    ];
    const tooManyBmRes = validateSharedProfileSnapshot(tooManyBm);
    assert.equal(tooManyBmRes.ok, false);
    assert.ok(tooManyBmRes.errors.some((e) => e.includes('0-3 benchmark accounts')));

    // Reject dangling track_id
    const badTrack = makeSampleSnapshot();
    badTrack.account_profiles[0].track_id = 'nonexistent_track';
    const badTrackRes = validateSharedProfileSnapshot(badTrack);
    assert.equal(badTrackRes.ok, false);
    assert.ok(badTrackRes.errors.some((e) => e.includes('does not exist in track_groups')));

    // Reject deprecated dark skin enum
    const badSkin = makeSampleSnapshot();
    badSkin.account_profiles[0].locked_skins[0].native_skin_type = 'obsidian_alert';
    const badSkinRes = validateSharedProfileSnapshot(badSkin);
    assert.equal(badSkinRes.ok, false);
    assert.ok(badSkinRes.errors.some((e) => e.includes('obsidian_alert')));
  });

  it('resolves snapshot path priority (cli > env > default) and syncs profiles non-destructively', () => {
    const tmp = makeTempDir('fuxi-shared-sync-');
    const envSnapPath = path.join(tmp, 'env-snapshot.json');
    const cliSnapPath = path.join(tmp, 'cli-snapshot.json');
    const snap = makeSampleSnapshot();
    writeJson(envSnapPath, snap);
    writeJson(cliSnapPath, snap);

    const prevEnv = process.env.ACCOUNT_PROFILES_SNAPSHOT_PATH;
    try {
      process.env.ACCOUNT_PROFILES_SNAPSHOT_PATH = envSnapPath;
      assert.equal(resolveSharedSnapshotPath({ fuxiRoot: tmp }).source, 'env');
      assert.equal(resolveSharedSnapshotPath({ fuxiRoot: tmp }).path, envSnapPath);
      assert.equal(resolveSharedSnapshotPath({ fuxiRoot: tmp, snapshotPath: cliSnapPath }).source, 'cli_arg');

      const loaded = loadSharedProfiles({ fuxiRoot: tmp, required: true });
      assert.equal(loaded.ok, true);
      assert.equal(loaded.index.trackGroupsById.size, 7);

      const syncRes = syncSharedProfiles({ fuxiRoot: tmp, snapshotPath: cliSnapPath, writeProfiles: true });
      assert.equal(syncRes.ok, true);
      assert.equal(syncRes.syncedAccountsCount, 2);

      const syncedProfile = JSON.parse(
        fs.readFileSync(path.join(tmp, 'data/bloggers/c-ob-1797862535617-00ebfd6a/profile.json'), 'utf8')
      );
      assert.equal(syncedProfile.track_id, 'oily_acne');
      assert.equal(syncedProfile.effective_keywords.length, 6);
      assert.equal(syncedProfile.locked_skins[0].native_skin_type, 'light_bottle_hero');
    } finally {
      if (prevEnv === undefined) delete process.env.ACCOUNT_PROFILES_SNAPSHOT_PATH;
      else process.env.ACCOUNT_PROFILES_SNAPSHOT_PATH = prevEnv;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Stage 0: 4-dimensional ad & fraud pre-labeler', () => {
  it('accurately separates clean, gray_zone, and hard_ad_rejected across all 4 rules', () => {
    // 1. Clean organic viral post
    const clean = evaluateAdAndFraudRisk({
      title: '这种闭口到底该怎么办呀',
      likes: 13106,
      saves: 9224,
      comments: 1801,
      slr: 0.704,
      is_paid_promo: false,
      sku_anchor: '',
    });
    assert.equal(clean.ad_risk_level, 'clean');
    assert.ok(clean.ad_risk_score < 25);

    // 2. Hard single-item promo with CTA + paid flag
    const hardPromo = evaluateAdAndFraudRisk({
      title: '闭眼入！直接冲这款面霜，戳链接评论区领券立减到手价',
      sku_anchor: '某牌修护面霜',
      likes: 1200,
      saves: 500,
      comments: 80,
      slr: 0.417,
      is_paid_promo: true,
    });
    assert.equal(hardPromo.ad_risk_level, 'hard_ad_rejected');
    assert.ok(hardPromo.ad_risk_score >= 60);
    assert.ok(hardPromo.ad_risk_reasons.some((r) => r.dimension === 'single_item_promo'));

    // 3. Gray-zone paid post (worth flagging for ShowMe manual keep/drop)
    const grayPaid = evaluateAdAndFraudRisk({
      title: '30+干皮抗老面霜搭配实测分享',
      sku_anchor: '娇韵诗, 兰蔻',
      likes: 1849,
      saves: 1234,
      comments: 80,
      slr: 0.667,
      is_paid_promo: true,
    });
    assert.equal(grayPaid.ad_risk_level, 'gray_zone');
    assert.equal(grayPaid.requires_manual_review, true);

    // 4. Brushed / click-farm likes (high likes, ultra-low SLR & ultra-low CLR)
    const brushed = evaluateAdAndFraudRisk({
      title: '很好用的面霜',
      likes: 2800,
      saves: 45,
      comments: 3,
      slr: 0.016,
      is_paid_promo: false,
    });
    assert.equal(brushed.ad_risk_level, 'hard_ad_rejected');
    assert.ok(brushed.ad_risk_reasons.some((r) => r.dimension === 'engagement_anomaly'));

    // 5. Weekly cross-account cluster (4 accounts pushing same SKU in 7 days) + brand search divergence
    const clusterSignals = annotateSignalsWithAdRisk({
      skus: [{ sku_id: 'brand_x_mask', brand: 'X牌', product_name: '泥膜', local_asset_status: 'missing' }],
      searchProbes: [
        {
          ev_id: 'EV-01-SEARCH-X',
          keyword: 'X牌泥膜',
          search_note_count_30d: 45,
          paid_rate_top5: 0.88,
          mismatchQuarantined: false,
        },
      ],
      benchmarks: [
        { ev_id: 'EV-B1', publish_date: '2026-12-21', author_name: '账号A', title: 'X牌泥膜太好用了闭眼入', sku_anchor: 'X牌泥膜', likes: 2400, saves: 1000, comments: 50, slr: 0.417, is_paid_promo: true },
        { ev_id: 'EV-B2', publish_date: '2026-12-22', author_name: '账号B', title: 'X牌泥膜去黑头直接冲', sku_anchor: 'X牌泥膜', likes: 2100, saves: 900, comments: 40, slr: 0.428, is_paid_promo: false },
        { ev_id: 'EV-B3', publish_date: '2026-12-24', author_name: '账号C', title: 'X牌泥膜无限回购', sku_anchor: 'X牌泥膜', likes: 1900, saves: 800, comments: 35, slr: 0.421, is_paid_promo: false },
        { ev_id: 'EV-B4', publish_date: '2026-12-25', author_name: '账号D', title: 'X牌泥膜按头安利', sku_anchor: 'X牌泥膜', likes: 2200, saves: 950, comments: 45, slr: 0.432, is_paid_promo: false },
      ],
      competitors: [],
    });

    assert.equal(clusterSignals.adRiskSummary.benchmarks.hard_ad_rejected, 4);
    assert.ok(clusterSignals.benchmarks[0].ad_risk_reasons.some((r) => r.dimension === 'weekly_cross_account_cluster'));
    assert.ok(clusterSignals.benchmarks[0].ad_risk_reasons.some((r) => r.dimension === 'brand_search_divergence'));

    // 6. Direct call to evaluateAdAndFraudRisk without context.searchBaseline hits AD-4A via item.search_note_count_30d / search_signal
    const directDivergence = evaluateAdAndFraudRisk({
      title: '新锐小蓝瓶精华实测',
      keyword: '新锐小蓝瓶',
      search_note_count_30d: 40,
      paid_rate_top5: 0.9,
      likes: 1800,
      saves: 900,
      comments: 60,
    });
    assert.equal(directDivergence.ad_risk_level, 'hard_ad_rejected');
    assert.ok(directDivergence.ad_risk_reasons.some((r) => r.rule_id === 'AD-4A'));
    assert.ok(directDivergence.ad_risk_reasons.some((r) => r.rule_id === 'AD-1E'));

    // 7. Unlisted brand/SKU via sku_anchor (not in static skus table) triggers AD-2A across 3 accounts in 7 days,
    //    while generic category sku_anchor ('面霜') does not trigger false clustering
    const unlistedCluster = annotateSignalsWithAdRisk({
      skus: [],
      searchProbes: [],
      benchmarks: [
        { ev_id: 'EV-U1', publish_date: '2026-12-21', author_name: '号1', title: '空瓶安利闭眼入', sku_anchor: '新锐品牌Z胶原棒', likes: 1200, saves: 600, comments: 40, slr: 0.5 },
        { ev_id: 'EV-U2', publish_date: '2026-12-23', author_name: '号2', title: '太好用了直接冲', sku_anchor: '新锐品牌Z胶原棒', likes: 1400, saves: 700, comments: 50, slr: 0.5 },
        { ev_id: 'EV-U3', publish_date: '2026-12-25', author_name: '号3', title: '无限回购推荐', sku_anchor: '新锐品牌Z胶原棒', likes: 1300, saves: 650, comments: 45, slr: 0.5 },
        { ev_id: 'EV-G1', publish_date: '2026-12-21', author_name: '纯1', title: '干皮面霜怎么选避雷', sku_anchor: '面霜', likes: 1200, saves: 800, comments: 120, slr: 0.667 },
        { ev_id: 'EV-G2', publish_date: '2026-12-22', author_name: '纯2', title: '油皮面霜实测对比', sku_anchor: '面霜', likes: 1400, saves: 900, comments: 140, slr: 0.643 },
        { ev_id: 'EV-G3', publish_date: '2026-12-23', author_name: '纯3', title: '敏感肌面霜成分拆解', sku_anchor: '面霜', likes: 1300, saves: 850, comments: 130, slr: 0.654 },
      ],
      competitors: [],
    });
    assert.ok(unlistedCluster.benchmarks[0].ad_risk_reasons.some((r) => r.rule_id === 'AD-2A'));
    assert.equal(unlistedCluster.benchmarks[3].ad_risk_level, 'clean');
  });

  it('integrates into inbox-auditor and filters hard_ad_rejected while preserving gray_zone in opportunity-matcher', () => {
    const tmp = makeTempDir('fuxi-ad-pipe-');
    const dir = path.join(tmp, 'data/inbox/2026-12-26');
    fs.mkdirSync(dir, { recursive: true });
    writeCsv(
      path.join(dir, '01_hotwords_and_sweetspot.csv'),
      ['date','operator_id','source_board','supply_role','keyword','heat_value','heat_delta_pct','skincare_share_pct','board_note_count','search_note_count_30d','total_likes_30d','total_saves_30d','top1_likes','top1_slr','top5_median_slr','lowfan_hit_500','paid_rate_top5','header_list_mismatch','noise_flag','notes'],
      [
        { date: '2026-12-26', operator_id: 'M1', source_board: '笔记搜索实测_D01', supply_role: 'candidate_probe', keyword: '水杨酸湿敷', skincare_share_pct: '100', search_note_count_30d: '420', total_likes_30d: '25000', total_saves_30d: '13000', top1_likes: '2400', top1_slr: '0.52', top5_median_slr: '0.49', lowfan_hit_500: 'yes', paid_rate_top5: '0.2', header_list_mismatch: 'no', noise_flag: 'no' },
      ]
    );
    writeCsv(
      path.join(dir, '02_lowfan_high_slr_bench.csv'),
      ['date','operator_id','source_board','note_id','note_url','title','author_name','follower_count','likes','saves','comments','shares','slr','is_paid_promo','inferred_template','sku_anchor','cover_hook_pattern','comment_source','hot_comment_question'],
      [
        { date: '2026-12-26', operator_id: 'M1', source_board: '灰豚爆款榜_高SLR自然护肤', note_id: 'n_clean', note_url: 'https://www.xiaohongshu.com/explore/6b17ffbe000000001b028f74', title: '油痘肌水杨酸湿敷去闭口实测翻车避雷', author_name: '博主甲', follower_count: '800', likes: '2800', saves: '1900', comments: '210', shares: '80', slr: '0.679', is_paid_promo: 'no', sku_anchor: '水杨酸', comment_source: 'huitun_comment_tab', hot_comment_question: '湿敷几分钟？' },
        { date: '2026-12-26', operator_id: 'M1', source_board: '灰豚爆款榜_高SLR商单护肤', note_id: 'n_gray', note_url: 'https://www.xiaohongshu.com/explore/6b17ffbe000000001b028f75', title: '干皮秋冬面霜怎么选？两款对比分析', author_name: '博主乙', follower_count: '2800', likes: '2100', saves: '1300', comments: '90', shares: '40', slr: '0.619', is_paid_promo: 'yes', sku_anchor: '面霜', comment_source: 'huitun_comment_tab', hot_comment_question: '干皮选哪款？' },
        { date: '2026-12-26', operator_id: 'M1', source_board: '灰豚爆款榜_高SLR商单护肤', note_id: 'n_hard_ad', note_url: 'https://www.xiaohongshu.com/explore/6b17ffbe000000001b028f76', title: '宝拉水杨酸闭眼入直接冲！戳链接领券立减到手价', author_name: '博主丙', follower_count: '5000', likes: '3200', saves: '1500', comments: '40', shares: '20', slr: '0.469', is_paid_promo: 'yes', sku_anchor: '宝拉水杨酸', comment_source: 'pending', hot_comment_question: '' },
      ]
    );
    writeCsv(path.join(dir, '03_competitor_matrix_radar.csv'), ['date','operator_id','blogger_nickname','archetype','fans','post_polarity','recent_breakout_title','recent_breakout_likes','author_median_likes','wcm','slr','pcqi','dominant_template','sequel_fatigue_warning','replicable_angle'], []);
    writeCsv(path.join(dir, '04_sku_heat_and_painpoints.csv'), ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'], []);
    writeCsv(path.join(dir, '05_post_publish_feedback_qa.csv'), ['publish_date','operator_id','topic_id','blogger_id','blogger_name','fans','template_code','search_core_query','primary_sku_id','team_lead_verdict','blogger_status','blogger_feedback_type','blogger_feedback_note','reads_24h','likes_24h','saves_24h','slr_24h','likes_7d','saves_7d','comments_7d','shares_7d','slr_7d','shr_7d','author_med_likes','wcm_7d','pcqi_7d','verdict','next_action'], []);

    const { summary, cleanedSignals } = auditInbox({ fuxiRoot: tmp, date: '2026-12-26', verticalConfig: VERTICAL_CONFIG });
    assert.equal(summary.adRiskSummary.benchmarks.clean, 1);
    assert.equal(summary.adRiskSummary.benchmarks.gray_zone, 1);
    assert.equal(summary.adRiskSummary.benchmarks.hard_ad_rejected, 1);

    const snap = makeSampleSnapshot();
    const memories = loadBloggerMemories({ fuxiRoot: tmp, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: snap });
    const oppPack = buildOpportunityPack({
      cleanedSignals,
      bloggerMemories: memories,
      b50: null,
      weights: VERTICAL_CONFIG.defaultWeightsV2_1,
      weightsV3: VERTICAL_CONFIG.defaultWeightsV3_0,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      sharedSnapshot: snap,
    });

    assert.equal(oppPack.filteredHardAdCount, 1);
    assert.ok(oppPack.rejectedHardAdSeeds[0].evidence_refs.includes('EV-02-003') || oppPack.rejectedHardAdSeeds[0].seed_id.includes('EV-02'));
    assert.ok(oppPack.adRiskStats.grayZoneSeeds >= 1);
    assert.ok(oppPack.perTrackPool.oily_acne);
    const manmanziOpps = oppPack.perBlogger['c-ob-1797862535617-00ebfd6a'].top_opportunities;
    assert.ok(manmanziOpps.every((o) => o.ad_risk_level !== 'hard_ad_rejected'));
    assert.ok(manmanziOpps[0].matched_effective_keywords.includes('水杨酸湿敷'));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('Stage 0: track pooling, automatic synthesis & 12-gate QA self-repair', () => {
  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-25/cleaned-signals.json'), 'utf8'));
  const b50 = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/bloggers-50.json'), 'utf8'));
  const snap = makeSampleSnapshot();

  it('pools by track_id + 6 keywords and deterministically synthesizes 12/12 QA-passing Stage 0 briefs', async () => {
    const tmp = makeTempDir('fuxi-synth-det-');
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: snap })
      .filter((m) => snap.account_profiles.some((a) => a.blogger_id === m.blogger_id));

    const oppPack = buildOpportunityPack({
      cleanedSignals: sig,
      bloggerMemories: mems,
      b50,
      weights: loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      weightsV3: loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      sharedSnapshot: snap,
    });

    assert.ok(oppPack.perTrackPool.oily_acne.total_seeds > 0);
    assert.ok(oppPack.perTrackPool.antiaging.total_seeds > 0);
    assert.equal(oppPack.perBlogger['c-ob-1797862535617-00ebfd6a'].effective_keywords.length, 6);

    const synth = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      mode: 'deterministic',
      minPerBlogger: 3,
      requireStage0Fields: true,
    });

    assert.equal(synth.report.allPassed, true, JSON.stringify(synth.report.gates.filter((g) => !g.pass)));
    assert.equal(synth.briefs.length, 6);
    for (const brief of synth.briefs) {
      const shape = validateTopicBriefShape(brief, { requireStage0Fields: true });
      assert.equal(shape.ok, true, shape.errors.join('; '));
      assert.equal(brief.schema_version, '3.0');
      assert.ok(['P0', 'P1', 'P2'].includes(brief.production.priority));
      assert.equal(brief.production.effective_keywords.length, 6);
      assert.notEqual(brief.audit_meta.ad_risk.level, 'hard_ad_rejected');
      assert.equal('asset_completeness' in brief, false);
      assert.equal('recommended_skin_id' in brief, false);
      assert.equal('recommended_template' in brief, false);
    }

    // Verify outbox rendering outputs pure v3.0 5-block fields cleanly
    const rendered = await renderOutbox({
      fuxiRoot: tmp,
      date: '2026-12-26',
      briefs: synth.briefs,
      qaReport: synth.report,
      bloggerMemories: mems,
      inboxQaReport: null,
      tpsValidation: null,
      verticalConfig: VERTICAL_CONFIG,
    });
    const outJson = JSON.parse(fs.readFileSync(path.join(rendered.outDir, 'topics-briefs.json'), 'utf8'));
    assert.equal(outJson.schema_version, '3.0');
    assert.equal(outJson.briefs[0].production.track_id, 'oily_acne');
    assert.ok(outJson.briefs[0].production.priority);
    const outCsv = parseCSV(fs.readFileSync(path.join(rendered.outDir, 'topics-briefs.csv'), 'utf8'));
    assert.ok(outCsv.headers.includes('track_id'));
    assert.ok(outCsv.headers.includes('content_archetype'));
    assert.ok(outCsv.headers.includes('interaction_goal'));
    assert.ok(outCsv.headers.includes('must_show_entities'));
    assert.ok(outCsv.headers.includes('ad_risk_level'));
    assert.equal(outCsv.headers.includes('asset_completeness'), false);
    assert.equal(outCsv.headers.includes('recommended_skin_id'), false);
    assert.equal(outCsv.headers.includes('recommended_template'), false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('retries LLM synthesis on 12-gate QA failure and auto-repairs defective output on exhaustion', async () => {
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: snap })
      .filter((m) => snap.account_profiles.some((a) => a.blogger_id === m.blogger_id));
    const oppPack = buildOpportunityPack({
      cleanedSignals: sig,
      bloggerMemories: mems,
      b50,
      weights: loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      weightsV3: loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      sharedSnapshot: snap,
    });

    const cleanSynth = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      mode: 'deterministic',
    });

    // Case A: LLM fails attempt 0 (layout leak + medical ban word + slide script) and fixes on attempt 1
    let seenFeedbackOnRetry = false;
    const retryRes = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      mode: 'llm',
      maxRetries: 2,
      llmFetcher: async (reqBody, attempt) => {
        if (attempt === 0) {
          const broken = JSON.parse(JSON.stringify(cleanSynth.briefs));
          broken[0].topic_and_hook.ctr_hook.core_hook = '芝士黑底横幅';
          broken[0].topic_and_hook.core_thesis = 'P1→P2先写痛点再三天祛斑彻底根治';
          return { choices: [{ message: { content: JSON.stringify({ briefs: broken }) } }] };
        }
        const userPayload = JSON.parse(reqBody.messages[1].content);
        seenFeedbackOnRetry = Boolean(userPayload.previousValidationErrors);
        return { choices: [{ message: { content: JSON.stringify({ briefs: cleanSynth.briefs }) } }] };
      },
    });
    assert.equal(retryRes.attempts, 2);
    assert.equal(seenFeedbackOnRetry, true);
    assert.equal(retryRes.report.allPassed, true);

    // Case B: LLM stays broken across retries -> autoRepairFallback repairs all 12 gates cleanly
    const repairedRes = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      mode: 'llm',
      maxRetries: 1,
      autoRepairFallback: true,
      llmFetcher: async () => {
        const broken = JSON.parse(JSON.stringify(cleanSynth.briefs));
        broken[0].topic_and_hook.ctr_hook.core_hook = '芝士黑底横幅';
        broken[0].audit_meta.ad_risk.level = 'hard_ad_rejected';
        broken[1].product_and_ammo.primary_sku.sku_id = broken[2].product_and_ammo.primary_sku.sku_id;
        broken[1].topic_and_hook.core_thesis = 'P1→P2写死文案且彻底根治';
        broken[1].product_and_ammo.ammo_pack.verified_pain_points = ['【品类通用·待SKU巡检】无效'];
        return { choices: [{ message: { content: JSON.stringify({ briefs: broken }) } }] };
      },
    });
    assert.equal(repairedRes.autoRepaired, true);
    assert.equal(repairedRes.report.allPassed, true, JSON.stringify(repairedRes.report.gates.filter((g) => !g.pass)));
  });

  it('keeps full backward compatibility with 2026-12-25 baseline briefs in validateBriefs', () => {
    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
    const liveBriefs = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-25/topics-briefs.json'), 'utf8')).briefs;
    const report = validateBriefs({
      briefs: liveBriefs,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-25',
      allowLegacyV2: true,
    });
    assert.equal(report.allPassed, true);
    assert.equal(report.passedGates, 12);
  });

  it('supports empty keywords ([]) for ingredient_nerd accounts (馒馒子 & 静静) end-to-end with 12/12 QA pass', async () => {
    const emptySnap = makeSampleSnapshot();
    const ingGroup = emptySnap.track_groups.find((g) => g.track_id === 'ingredient_nerd');
    ingGroup.group_public_keywords = [];
    emptySnap.account_profiles = [
      {
        account_id: 'c-ob-1797862535617-00ebfd6a',
        blogger_id: 'c-ob-1797862535617-00ebfd6a',
        name: '成分党馒馒子',
        xhs_handle: '@成分党馒馒子',
        org_id: 'org_yayou',
        operator_id: 'op_manmanzi',
        account_tier: 'L1_REAL_OLD_ACCOUNT',
        track_id: 'ingredient_nerd',
        group_public_keywords: [],
        account_unique_keywords: [],
        effective_keywords: [],
        benchmark_accounts: [
          { id: 'bm-mmz-1', nickname: '钮祜禄芝士（护肤成分版', handle: '@钮祜禄芝士（护肤成分版', xhs_user_id: '', weight: 0.6, style_note: '纯实拍大瓶' },
          { id: 'bm-mmz-2', nickname: '懂成分的甄嬛（活人版）', handle: '@懂成分的甄嬛（活人版）', xhs_user_id: '', weight: 0.4, style_note: '白底参数表' },
        ],
        locked_skins: [
          { skin_id: 'skin_1', native_skin_type: 'real_photo_minimal' },
          { skin_id: 'skin_2', native_skin_type: 'minimal_white_table' },
        ],
        hard_boundaries: ['不露脸拍摄/出镜', '仅居家/桌面场景，不拍门店或外部场地'],
        monthly_review_due: '2027-01-26',
      },
      {
        account_id: 'c-ob-1798027708489-98417ec6',
        blogger_id: 'c-ob-1798027708489-98417ec6',
        name: '静静',
        xhs_handle: '@静静',
        org_id: 'org_yayou',
        operator_id: 'op_manmanzi',
        account_tier: 'L1_REAL_OLD_ACCOUNT',
        track_id: 'ingredient_nerd',
        group_public_keywords: [],
        account_unique_keywords: [],
        effective_keywords: [],
        benchmark_accounts: [
          { id: 'bm-jj-1', nickname: '比格是个成分党（护肤版）', handle: '@比格是个成分党（护肤版）', xhs_user_id: '', weight: 0.4, style_note: '成分拆解' },
          { id: 'bm-jj-2', nickname: '懂成分的甄嬛（活人版）', handle: '@懂成分的甄嬛（活人版）', xhs_user_id: '', weight: 0.35, style_note: '白底参数表' },
          { id: 'bm-jj-3', nickname: '摸鱼的Ep', handle: '@摸鱼的Ep', xhs_user_id: '', weight: 0.25, style_note: '活人感日常' },
        ],
        locked_skins: [
          { skin_id: 'skin_1', native_skin_type: 'real_photo_minimal' },
          { skin_id: 'skin_2', native_skin_type: 'light_bottle_hero' },
        ],
        hard_boundaries: ['不露脸拍摄/出镜', '仅居家/桌面场景，不拍门店或外部场地'],
        monthly_review_due: '2027-01-26',
      },
    ];

    const snapCheck = validateSharedProfileSnapshot(emptySnap);
    assert.equal(snapCheck.ok, true, snapCheck.errors.join('; '));

    const mems = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG, sharedSnapshot: emptySnap })
      .filter((m) => emptySnap.account_profiles.some((a) => a.blogger_id === m.blogger_id));
    assert.equal(mems.length, 2);
    for (const m of mems) {
      assert.equal(m.track_id, 'ingredient_nerd');
      assert.deepEqual(m.group_public_keywords, []);
      assert.deepEqual(m.account_unique_keywords, []);
      assert.deepEqual(m.effective_keywords, []);
    }

    const oppPack = buildOpportunityPack({
      cleanedSignals: sig,
      bloggerMemories: mems,
      b50,
      weights: loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      weightsV3: loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG }),
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      sharedSnapshot: emptySnap,
    });
    assert.ok(oppPack.perTrackPool.ingredient_nerd.total_seeds > 0);
    assert.deepEqual(oppPack.perBlogger['c-ob-1797862535617-00ebfd6a'].effective_keywords, []);
    assert.deepEqual(oppPack.perBlogger['c-ob-1798027708489-98417ec6'].effective_keywords, []);

    const synth = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-26',
      mode: 'deterministic',
      minPerBlogger: 3,
      requireStage0Fields: true,
    });
    assert.equal(synth.report.allPassed, true, JSON.stringify(synth.report.gates.filter((g) => !g.pass)));
    assert.equal(synth.briefs.length, 6);
    for (const brief of synth.briefs) {
      assert.equal(brief.production.track_id, 'ingredient_nerd');
      assert.deepEqual(brief.production.effective_keywords, []);
      assert.equal(validateTopicBriefShape(brief, { requireStage0Fields: true }).ok, true);
    }
  });
});
