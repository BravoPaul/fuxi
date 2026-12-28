import fs from 'node:fs';
import path from 'node:path';
import { parseCSV, parseNum, readJson, writeJson } from '../lib/csv.mjs';
import { computeSLR, computeWCM, round } from '../lib/stats.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';
import { annotateSignalsWithAdRisk } from './ad-fraud-detector.mjs';
import { classifyHookTransferability } from '../engine/hook-taxonomy.mjs';

function classifySupplyBand(noteCount, cfg) {
  if (noteCount === null || !Number.isFinite(noteCount)) return 'unknown';
  if (noteCount >= cfg.supplySweetSpot.min && noteCount <= cfg.supplySweetSpot.max) return 'sweet_spot';
  if (noteCount < cfg.supplySweetSpot.min) return 'narrow';
  if (noteCount <= cfg.supplySweetSpot.redOceanMidMax) return 'red_ocean_mid';
  return 'red_ocean_high';
}

function isNoiseKeyword(keyword, skincareShare, originalFlag, cfg) {
  const kw = String(keyword || '').trim();
  if (originalFlag === 'control_ref') return { isNoise: false, isControl: true, isBroadRoot: false, reason: '' };
  if (cfg.broadCategoryRoots.has(kw)) {
    return { isNoise: false, isControl: false, isBroadRoot: true, reason: 'broad_category_root' };
  }
  if (kw === '变白') {
    return { isNoise: false, isControl: false, isBroadRoot: false, reason: originalFlag === 'yes' ? 'corrected_false_positive' : '' };
  }
  if (originalFlag === 'yes') {
    return { isNoise: true, isControl: false, isBroadRoot: false, reason: 'flagged_yes' };
  }
  if (cfg.RE_NOISE_HOTWORD.test(kw) || cfg.RE_NOISE_CONTAINS.test(kw)) {
    return { isNoise: true, isControl: false, isBroadRoot: false, reason: 'missed_noise_semantic_rule' };
  }
  if (skincareShare !== null && skincareShare < 20) {
    return { isNoise: true, isControl: false, isBroadRoot: false, reason: 'low_skincare_share_lt20' };
  }
  return { isNoise: false, isControl: false, isBroadRoot: false, reason: '' };
}

/**
 * Audits all 5 daily inbox CSVs (01..05), separates verified signals from dirty rows,
 * supports both legacy 18-col `01` CSV (sim30-run2) and new 20-col v2.1 `01` template.
 */
export function auditInbox({ fuxiRoot, date, verticalConfig, inboxDirOverride = null }) {
  const inboxDir = inboxDirOverride || path.join(fuxiRoot, 'data/inbox', date);
  const readCsv = (fn) => parseCSV(fs.readFileSync(path.join(inboxDir, fn), 'utf8'));

  const quarantine = {
    '01_hotwords_and_sweetspot': [],
    '02_lowfan_high_slr_bench': [],
    '03_competitor_matrix_radar': [],
    '04_sku_heat_and_painpoints': [],
    '05_post_publish_feedback_qa': [],
  };

  // ---------- 01 Hotwords & Sweet Spot ----------
  const t01 = readCsv('01_hotwords_and_sweetspot.csv');
  const isV21Schema01 = t01.headers.includes('search_note_count_30d') || t01.headers.includes('board_note_count');
  const hotwords = [];
  const searchProbes = [];
  const controlProbes = [];
  const mismatchWarnings = [];
  let missedNoiseCount = 0;
  let correctedFalsePositiveCount = 0;
  let sIdx = 0;
  let hIdx = 0;

  for (const r of t01.rows) {
    const sb = r.source_board || '';
    const isSearchProbe =
      sb.startsWith('笔记搜索实测') ||
      sb === 'search_probe' ||
      r.supply_role === 'candidate_probe' ||
      r.supply_role === 'control_ref';
    const kw = (r.keyword || '').trim();
    const skShare = parseNum(r.skincare_share_pct);
    const mismatch = String(r.header_list_mismatch || '').toLowerCase() === 'yes';

    if (!isSearchProbe) {
      const boardNoteCount = parseNum(isV21Schema01 ? r.board_note_count : r.note_count_30d);
      const nc = isNoiseKeyword(kw, skShare, r.noise_flag, verticalConfig);
      if (nc.reason === 'missed_noise_semantic_rule') missedNoiseCount++;
      if (nc.reason === 'corrected_false_positive') correctedFalsePositiveCount++;
      if (nc.isNoise) {
        quarantine['01_hotwords_and_sweetspot'].push({
          keyword: kw,
          source_board: sb,
          reason: nc.reason,
          original_noise_flag: r.noise_flag,
        });
        continue;
      }
      hIdx++;
      hotwords.push({
        ev_id: `EV-01-HW-${String(hIdx).padStart(3, '0')}`,
        keyword: kw,
        source_board: sb,
        heat_value: parseNum(r.heat_value),
        heat_delta_pct: parseNum(r.heat_delta_pct),
        skincare_share_pct: skShare,
        board_note_count: boardNoteCount, // Strictly board metric, NEVER search supply!
        broad_category_root: nc.isBroadRoot,
        notes: r.notes || '',
      });
    } else {
      const searchNoteCount = parseNum(isV21Schema01 ? r.search_note_count_30d : r.note_count_30d);
      const totalLikes = parseNum(r.total_likes_30d);
      const totalSaves = parseNum(r.total_saves_30d);
      const top1Likes = parseNum(r.top1_likes);
      const top1SLR = parseNum(r.top1_slr);
      const top5MedSLR = parseNum(r.top5_median_slr);
      const paidRate = parseNum(r.paid_rate_top5);
      const isControl = r.noise_flag === 'control_ref' || r.supply_role === 'control_ref';
      const supplyBand = mismatch ? 'mismatch_quarantined' : classifySupplyBand(searchNoteCount, verticalConfig);
      // Outcome metrics are stored strictly for offline backtest reporting (NEVER passed into TPS scorer)
      const avgLikesPerPost = !mismatch && searchNoteCount && totalLikes !== null ? round(totalLikes / searchNoteCount, 1) : null;
      const avgSavesPerPost = !mismatch && searchNoteCount && totalSaves !== null ? round(totalSaves / searchNoteCount, 1) : null;
      const lowFanRaw = String(r.lowfan_hit_500 || '').trim().toLowerCase();
      const lowFanHit500 = lowFanRaw === 'yes' || lowFanRaw === 'true' || (lowFanRaw !== '' && Number(lowFanRaw) > 0);
      const probeIdMatch = sb.match(/笔记搜索实测_(.+)$/);
      const probeTag = probeIdMatch ? probeIdMatch[1] : 'probe';

      sIdx++;
      const rec = {
        ev_id: mismatch ? `EV-01-MISMATCH-${String(sIdx).padStart(3, '0')}` : `EV-01-SEARCH-${String(sIdx).padStart(3, '0')}`,
        probe_tag: probeTag,
        source_board: sb,
        keyword: kw,
        group: isControl ? 'control' : 'treatment',
        search_note_count_30d: searchNoteCount,
        supply_band: supplyBand,
        header_list_mismatch: mismatch,
        mismatchQuarantined: mismatch,
        top1_likes: top1Likes,
        top1_slr: top1SLR,
        top5_median_slr: top5MedSLR,
        lowfan_hit_500: lowFanHit500,
        paid_rate_top5: paidRate,
        heat_value: parseNum(r.heat_value),
        heat_delta_pct: parseNum(r.heat_delta_pct),
        skincare_share_pct: skShare,
        outcome_only: {
          total_likes_30d: mismatch ? null : totalLikes,
          total_saves_30d: mismatch ? null : totalSaves,
          avgLikesPerPost,
          avgSavesPerPost,
        },
        notes: r.notes || '',
      };

      if (mismatch) {
        mismatchWarnings.push(rec);
        quarantine['01_hotwords_and_sweetspot'].push({
          keyword: kw,
          source_board: sb,
          reason: 'header_list_mismatch_quarantined',
          note: r.notes || '',
        });
      }
      if (isControl) {
        controlProbes.push(rec);
      } else {
        searchProbes.push(rec);
      }
    }
  }

  // ---------- 02 Low-Fan High-SLR Benchmarks ----------
  const t02 = readCsv('02_lowfan_high_slr_bench.csv');
  const rawValidBench = [];
  for (const r of t02.rows) {
    const title = String(r.title || '').trim();
    const author = String(r.author_name || '').trim();
    const likes = parseNum(r.likes) ?? 0;
    const saves = parseNum(r.saves) ?? 0;
    const comments = parseNum(r.comments) ?? 0;
    const shares = parseNum(r.shares) ?? 0;
    const slr = computeSLR(saves, likes) ?? parseNum(r.slr);
    const fans = parseNum(r.follower_count);
    let url = String(r.note_url || '').trim();
    let fakeNumericUrlStripped = false;
    if (/^https?:\/\/(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/\d+(?:[?#].*)?$/i.test(url)) {
      url = '';
      fakeNumericUrlStripped = true;
    }
    const skuAnchor = String(r.sku_anchor || '').trim();
    const reasons = [];

    if (!title || /^\d+$/.test(title) || title === '该笔记暂未设置标题') {
      reasons.push('numeric_or_shifted_title');
    }
    if (verticalConfig.RE_CELEB_OR_PROMO.test(`${title} ${author}`)) {
      reasons.push('celeb_or_promo_impurity');
    }
    if (!verticalConfig.RE_SKINCARE_DOMAIN.test(`${title} ${skuAnchor}`)) {
      reasons.push('non_skincare_domain');
    }
    if (String(r.source_board || '').includes('实时-低粉爆文榜') && (!url || fans === null)) {
      reasons.push('unverified_lowfan_missing_meta');
    }
    // Two-track viral rule: keep genuine high-like / high-comment skincare explosions even when SLR < 0.35!
    const isStrongExplosion = likes >= 1000 || comments >= 200;
    if ((slr === null || slr < 0.35) && !isStrongExplosion) {
      reasons.push('low_traction_low_slr');
    }

    const qText = String(r.hot_comment_question || '').trim();
    const hookMeta = classifyHookTransferability({ title, hot_comment_question: qText });
    if (hookMeta.is_noise) {
      reasons.push(hookMeta.noise_reason || 'L0_NOISE');
    }

    if (reasons.length > 0) {
      quarantine['02_lowfan_high_slr_bench'].push({
        note_id: r.note_id,
        source_board: r.source_board,
        title,
        author_name: author,
        slr,
        reasons,
      });
      continue;
    }

    const trafficTrack =
      likes >= 2000 || (fans !== null && fans <= 1000 && likes >= 1000) || comments >= 300
        ? 'viral_explosion'
        : 'high_save_evergreen';

    const hasRealComments =
      Boolean(qText) &&
      (
        /实采|灰豚评论分析|xhs_detail_verified/.test(qText) ||
        r.comment_source === 'huitun_comment_tab' ||
        r.comment_source === 'xhs_detail_verified' ||
        r.comment_source === 'huitun_api_hotwords'
      ) &&
      !/待补抓|待小二/.test(qText);
    const commentSource = r.comment_source || (hasRealComments ? 'huitun_comment_tab' : 'pending');

    rawValidBench.push({
      note_id: r.note_id,
      note_url: url,
      ...(fakeNumericUrlStripped ? { fake_numeric_url_stripped: true } : {}),
      source_board: r.source_board,
      traffic_track: trafficTrack,
      hook_meta: {
        tier: hookMeta.tier,
        pattern_family: hookMeta.pattern_family,
        mechanism_domains: hookMeta.mechanism_domains,
        mentioned_brands: hookMeta.mentioned_brands,
      },
      title,
      author_name: author,
      follower_count: fans,
      likes,
      saves,
      comments,
      shares,
      slr,
      is_paid_promo: String(r.is_paid_promo || '').toLowerCase() === 'yes',
      ...(r.business_note !== undefined && String(r.business_note).trim() !== ''
        ? { business_note: ['true', 'yes', '1'].includes(String(r.business_note).trim().toLowerCase()) }
        : {}),
      ...(r.cooperate_bind ? { cooperate_bind: String(r.cooperate_bind).trim() } : {}),
      ...(r.user_type !== undefined && String(r.user_type).trim() !== ''
        ? { user_type: parseNum(r.user_type) }
        : {}),
      ...(r.author_biz_rate !== undefined && String(r.author_biz_rate).trim() !== ''
        ? { author_biz_rate: parseNum(r.author_biz_rate) }
        : {}),
      ...(r.note_desc || r.desc ? { note_desc: String(r.note_desc || r.desc).trim() } : {}),
      ...(r.cover_image_url ? { cover_image_url: String(r.cover_image_url).trim() } : {}),
      ...(r.brand_names ? { brand_names: String(r.brand_names).trim() } : {}),
      inferred_template: r.inferred_template || 'T10',
      sku_anchor: skuAnchor,
      cover_hook_pattern: r.cover_hook_pattern || '',
      comment_source: commentSource,
      has_real_comments: hasRealComments,
      hot_comment_question: hasRealComments ? qText : '',
    });
  }

  // Deduplicate cross-board entries (prefer rows with URL & follower count & real comments)
  const benchMap = new Map();
  for (const item of rawValidBench) {
    const dedupKey = `${normalizeZhText(item.title)}::${item.likes}::${item.saves}`;
    const existing = benchMap.get(dedupKey);
    if (!existing) {
      benchMap.set(dedupKey, item);
    } else {
      const score = (x) => (x.note_url ? 2 : 0) + (x.follower_count ? 2 : 0) + (x.has_real_comments ? 3 : 0);
      if (score(item) > score(existing)) {
        quarantine['02_lowfan_high_slr_bench'].push({
          note_id: existing.note_id,
          source_board: existing.source_board,
          title: existing.title,
          reasons: ['cross_board_duplicate'],
        });
        benchMap.set(dedupKey, item);
      } else {
        quarantine['02_lowfan_high_slr_bench'].push({
          note_id: item.note_id,
          source_board: item.source_board,
          title: item.title,
          reasons: ['cross_board_duplicate'],
        });
      }
    }
  }
  const benchmarks = [...benchMap.values()]
    .sort((a, b) => (b.traffic_track === 'viral_explosion' ? 1 : 0) - (a.traffic_track === 'viral_explosion' ? 1 : 0) || b.likes - a.likes || b.slr - a.slr)
    .map((item, idx) => ({ ev_id: `EV-02-${String(idx + 1).padStart(3, '0')}`, ...item }));

  // ---------- 03 Competitor Matrix Radar ----------
  const t03 = readCsv('03_competitor_matrix_radar.csv');
  const competitors = [];
  let derivedWcmCount = 0;
  let negativeControlsCount = 0;
  for (let i = 0; i < t03.rows.length; i++) {
    const r = t03.rows[i];
    const title = String(r.recent_breakout_title || '').trim();
    const likes = parseNum(r.recent_breakout_likes);
    const medLikes = parseNum(r.author_median_likes);
    const slr = parseNum(r.slr);
    const pcqi = parseNum(r.pcqi);
    let wcm = parseNum(r.wcm);
    let wcmDerived = false;
    if (wcm === null && likes !== null && medLikes !== null && medLikes > 0) {
      wcm = computeWCM(likes, medLikes);
      wcmDerived = true;
      derivedWcmCount++;
    }
    if (wcm !== null && wcm <= 0.7) negativeControlsCount++;

    const reasons = [];
    if (!title) reasons.push('missing_breakout_title');
    if (verticalConfig.RE_CELEB_OR_PROMO.test(title)) reasons.push('lottery_or_promo_post');
    // Under 唯爆论, DO NOT drop high-traffic low-SLR explosions like 金三米 (57,000 likes, SLR 0.0909)!
    // Also exempt legitimate negative_control rows (WCM <= 0.7) so anti-survivorship baselines stay intact.
    const isNegControl = r.post_polarity === 'negative_control' || (wcm !== null && wcm <= 0.7);
    if (slr !== null && slr < 0.25 && (likes ?? 0) < 1000 && !isNegControl) reasons.push('hollow_low_traffic_slr_lt_0_25');

    const compHookMeta = classifyHookTransferability({
      title,
      hot_comment_question: r.hot_comment_question || '',
      replicable_angle: r.replicable_angle || '',
    });
    if (compHookMeta.is_noise && !isNegControl) {
      reasons.push(compHookMeta.noise_reason || 'L0_NOISE');
    }

    if (reasons.length > 0) {
      quarantine['03_competitor_matrix_radar'].push({
        blogger_nickname: r.blogger_nickname,
        title,
        wcm,
        slr,
        reasons,
      });
      continue;
    }

    const trafficTrack =
      slr !== null && slr < 0.25 && (likes ?? 0) >= 1000
        ? 'pure_traffic_explosion'
        : 'high_save_or_balanced';

    competitors.push({
      ev_id: `EV-03-${String(competitors.length + 1).padStart(3, '0')}`,
      blogger_nickname: r.blogger_nickname,
      archetype: r.archetype,
      fans: parseNum(r.fans),
      traffic_track: trafficTrack,
      hook_meta: {
        tier: compHookMeta.tier,
        pattern_family: compHookMeta.pattern_family,
        mechanism_domains: compHookMeta.mechanism_domains,
        mentioned_brands: compHookMeta.mentioned_brands,
      },
      post_polarity: r.post_polarity || (wcm !== null ? (wcm >= 2 ? 'breakout' : wcm <= 0.7 ? 'negative_control' : 'baseline') : 'unknown'),
      recent_breakout_title: title,
      recent_breakout_likes: likes,
      author_median_likes: medLikes,
      wcm,
      wcm_derived: wcmDerived,
      slr,
      pcqi,
      dominant_template: r.dominant_template || 'T10',
      sequel_fatigue_warning: r.sequel_fatigue_warning || 'low',
      replicable_angle: r.replicable_angle || '',
      ...(r.is_paid_promo ? { is_paid_promo: String(r.is_paid_promo).toLowerCase() === 'yes' } : {}),
      ...(r.business_note !== undefined && String(r.business_note).trim() !== ''
        ? { business_note: ['true', 'yes', '1'].includes(String(r.business_note).trim().toLowerCase()) }
        : {}),
      ...(r.cooperate_bind ? { cooperate_bind: String(r.cooperate_bind).trim() } : {}),
      ...(r.brand_names ? { brand_names: String(r.brand_names).trim() } : {}),
      ...(r.user_type !== undefined && String(r.user_type).trim() !== ''
        ? { user_type: parseNum(r.user_type) }
        : {}),
      ...(r.author_biz_rate !== undefined && String(r.author_biz_rate).trim() !== ''
        ? { author_biz_rate: parseNum(r.author_biz_rate) }
        : {}),
      ...(r.cover_image_url ? { cover_image_url: String(r.cover_image_url).trim() } : {}),
      ...(r.hot_comment_question ? { hot_comment_question: String(r.hot_comment_question).trim() } : {}),
      ...(r.note_desc || r.desc ? { note_desc: String(r.note_desc || r.desc).trim() } : {}),
    });
  }

  // ---------- 04 SKU Heat & Pain Points ----------
  const t04 = readCsv('04_sku_heat_and_painpoints.csv');
  const skus = [];
  for (const r of t04.rows) {
    const pains = String(r.top_pain_points || '').trim();
    const qs = String(r.top_buying_questions || '').trim();
    const ver = String(r.version_change_or_promo || '').trim();
    let evidenceTier = r.painpoint_evidence_tier || '';
    if (!evidenceTier) {
      if (pains.startsWith('【品类通用')) evidenceTier = 'generic_pending';
      else if (/^【实采/.test(pains) || /实采/.test(pains)) evidenceTier = 'verified_real';
      else evidenceTier = 'unverified';
    }
    const hasVersionControversy = Boolean(
      ver &&
      !/常规核价\/版本待运营确认/.test(ver) &&
      ver !== '版本迭代对比点' &&
      /实采|对比|改版|变稀|泰版|新版|旧版|一代|二代|3\.0|4代|DUO\+M|Soft|五星|香型混杂|换版|停产/i.test(ver)
    );
    if (evidenceTier === 'generic_pending') {
      quarantine['04_sku_heat_and_painpoints'].push({
        sku_id: r.sku_id,
        brand: r.brand,
        product_name: r.product_name,
        reason: 'generic_pending_template_not_verified_painpoint',
      });
    }
    skus.push({
      ev_id: `EV-04-${r.sku_id}`,
      sku_id: r.sku_id,
      priority_tier: r.priority_tier,
      brand: r.brand,
      product_name: r.product_name,
      category: r.category,
      price_tier: r.price_tier,
      hot1000_rank: parseNum(r.hot1000_rank),
      hot1000_heat: parseNum(r.hot1000_heat),
      evidence_tier: evidenceTier,
      has_version_controversy: hasVersionControversy,
      version_change_or_promo: ver,
      top_pain_points: evidenceTier === 'verified_real' ? pains : '',
      top_buying_questions: evidenceTier === 'verified_real' ? qs : '',
      generic_checklist_only: evidenceTier !== 'verified_real' ? pains : '',
      local_asset_status: r.local_asset_status || 'missing',
    });
  }

  // ---------- 04b Eligible Skincare Actions (projected from Library 1B) ----------
  const actions04bPath = path.join(inboxDir, '04b_eligible_actions.json');
  const eligibleActions = fs.existsSync(actions04bPath) ? readJson(actions04bPath, []) : [];

  // ---------- 05 Post-Publish Feedback ----------
  const t05 = readCsv('05_post_publish_feedback_qa.csv');
  const liveFeedback = [];
  for (const r of t05.rows) {
    const acct = String(r.blogger_account || r.blogger_name || '');
    const tid = String(r.topic_id || '');
    if (acct.includes('[EXAMPLE_ROW_NOT_LIVE]') || /EXAMPLE/i.test(tid)) {
      quarantine['05_post_publish_feedback_qa'].push({
        topic_id: tid,
        blogger: acct,
        reason: 'example_row_not_live',
      });
      continue;
    }
    liveFeedback.push({
      ev_id: `EV-05-${tid || liveFeedback.length + 1}`,
      ...r,
    });
  }

  // ---------- Summary & Lights ----------
  const validTreatmentProbes = searchProbes.filter((p) => !p.mismatchQuarantined);
  const sweetSpotProbes = validTreatmentProbes.filter((p) => p.supply_band === 'sweet_spot');
  const realCommentBenchCount = benchmarks.filter((b) => b.has_real_comments).length;
  const verifiedSkuCount = skus.filter((s) => s.evidence_tier === 'verified_real').length;
  const versionControversyCount = skus.filter((s) => s.has_version_controversy).length;

  const summary = {
    auditedAt: new Date().toISOString(),
    date,
    schema01Detected: isV21Schema01 ? 'v2.1_split_counts' : 'legacy_18col_compat',
    tables: {
      '01_hotwords_and_sweetspot': {
        light: mismatchWarnings.length > 0 || missedNoiseCount > 0 ? 'YELLOW' : 'GREEN',
        rawRows: t01.rows.length,
        cleanHotwords: hotwords.length,
        treatmentProbes: searchProbes.length,
        controlProbes: controlProbes.length,
        sweetSpotValidCount: sweetSpotProbes.length,
        sweetSpotRateOnValidTreatment: validTreatmentProbes.length
          ? round(sweetSpotProbes.length / validTreatmentProbes.length, 3)
          : 0,
        mismatchQuarantinedCount: mismatchWarnings.length,
        missedNoiseAutoFlagged: missedNoiseCount,
        correctedFalsePositives: correctedFalsePositiveCount,
        quarantinedTotal: quarantine['01_hotwords_and_sweetspot'].length,
      },
      '02_lowfan_high_slr_bench': {
        light: quarantine['02_lowfan_high_slr_bench'].length > 0 ? 'YELLOW' : 'GREEN',
        rawRows: t02.rows.length,
        cleanVerifiedBenchmarks: benchmarks.length,
        viralExplosionTrackCount: benchmarks.filter((b) => b.traffic_track === 'viral_explosion').length,
        highSaveEvergreenTrackCount: benchmarks.filter((b) => b.traffic_track === 'high_save_evergreen').length,
        realHuitunCommentCount: realCommentBenchCount,
        pendingCommentCount: benchmarks.length - realCommentBenchCount,
        quarantinedTotal: quarantine['02_lowfan_high_slr_bench'].length,
      },
      '03_competitor_matrix_radar': {
        light: negativeControlsCount === 0 ? 'YELLOW' : 'GREEN',
        rawRows: t03.rows.length,
        cleanCompetitors: competitors.length,
        pureTrafficExplosionCount: competitors.filter((c) => c.traffic_track === 'pure_traffic_explosion').length,
        wcmDerivedCount: derivedWcmCount,
        negativeControlsCount,
        survivorshipBiasWarning: negativeControlsCount === 0,
        quarantinedTotal: quarantine['03_competitor_matrix_radar'].length,
      },
      '04_sku_heat_and_painpoints': {
        light: verifiedSkuCount < skus.length ? 'YELLOW' : 'GREEN',
        rawRows: t04.rows.length,
        verifiedRealSkuCount: verifiedSkuCount,
        versionControversyCount,
        genericPendingSkuCount: skus.filter((s) => s.evidence_tier === 'generic_pending').length,
        eligibleActionsCount: Array.isArray(eligibleActions) ? eligibleActions.length : 0,
      },
      '05_post_publish_feedback_qa': {
        light: liveFeedback.length === 0 ? 'GREEN_EXAMPLE_ONLY' : 'GREEN',
        rawRows: t05.rows.length,
        liveFeedbackRows: liveFeedback.length,
        exampleRowsQuarantined: quarantine['05_post_publish_feedback_qa'].length,
      },
    },
  };

  const rawCleanedSignals = {
    generatedAt: summary.auditedAt,
    date,
    hotwords,
    searchProbes,
    controlProbes,
    mismatchWarnings,
    benchmarks,
    competitors,
    skus,
    ...(Array.isArray(eligibleActions) && eligibleActions.length > 0 ? { eligibleActions } : {}),
    liveFeedback,
  };

  const cleanedSignals = annotateSignalsWithAdRisk(rawCleanedSignals);
  summary.adRiskSummary = cleanedSignals.adRiskSummary;

  writeJson(path.join(inboxDir, 'cleaned-signals.json'), cleanedSignals);
  writeJson(path.join(inboxDir, 'quarantine.json'), quarantine);
  writeJson(path.join(inboxDir, 'inbox-qa-report.json'), summary);

  const md = [
    `# 收件箱硬验收报告（${date}）`,
    '',
    `- \`01\` Schema 识别：\`${summary.schema01Detected}\`（已自动隔离口径漂移与噪词）`,
    `- 脏数据原则：**绝不默默删除、绝不允许污染评分/选题引擎**，全量明细见 \`quarantine.json\``,
    `- 反广告/反刷量预标（标杆 \`02\`）：纯净 **${cleanedSignals.adRiskSummary.benchmarks.clean}** ｜ 灰区标黄 **${cleanedSignals.adRiskSummary.benchmarks.gray_zone}** ｜ 硬广/刷量拦截 **${cleanedSignals.adRiskSummary.benchmarks.hard_ad_rejected}**`,
    '',
    '| 表 | 状态灯 | 原始行数 | 可用净行数 | 隔离/待补数 | 关键质检发现 |',
    '| :--- | :---: | ---: | ---: | ---: | :--- |',
    `| \`01\` 热词与甜区 | ${summary.tables['01_hotwords_and_sweetspot'].light} | ${t01.rows.length} | 榜单${hotwords.length} + 深核${searchProbes.length} + 对照${controlProbes.length} | 隔离${quarantine['01_hotwords_and_sweetspot'].length} | 可用甜区 ${sweetSpotProbes.length}/${validTreatmentProbes.length}；口径异常隔离 ${mismatchWarnings.length} 条；自动补标噪词 ${missedNoiseCount} 条；纠偏 \`变白\` 等 ${correctedFalsePositiveCount} 条 |`,
    `| \`02\` 低粉高藏标杆 | ${summary.tables['02_lowfan_high_slr_bench'].light} | ${t02.rows.length} | ${benchmarks.length} | 隔离${quarantine['02_lowfan_high_slr_bench'].length} | 真实灰豚评论 ${realCommentBenchCount} 篇；待补抓 ${benchmarks.length - realCommentBenchCount} 篇；\`lowfan36\` 脏行/低 SLR/跨榜重复已全隔离 |`,
    `| \`03\` 竞品矩阵雷达 | ${summary.tables['03_competitor_matrix_radar'].light} | ${t03.rows.length} | ${competitors.length} | 隔离${quarantine['03_competitor_matrix_radar'].length} | 自动补算 WCM ${derivedWcmCount} 行；差帖对照 (\`WCM<=0.7\`) = **${negativeControlsCount}**${negativeControlsCount === 0 ? ' ⚠️ 幸存者偏差预警，已自动派补采任务' : ''} |`,
    `| \`04\` SKU 热度痛点 | ${summary.tables['04_sku_heat_and_painpoints'].light} | ${t04.rows.length} | 实采${verifiedSkuCount} | 通用待巡检${summary.tables['04_sku_heat_and_painpoints'].genericPendingSkuCount} | 实采版本/真假争议 **${versionControversyCount}** 款（高价值切口）；其余 ${summary.tables['04_sku_heat_and_painpoints'].genericPendingSkuCount} 款禁冒充实测 |`,
    `| \`05\` 发布闭环回收 | ${summary.tables['05_post_publish_feedback_qa'].light} | ${t05.rows.length} | 真实${liveFeedback.length} | 示例隔离${quarantine['05_post_publish_feedback_qa'].length} | 示例行已硬隔离，不污染统计 |`,
    '',
  ];
  fs.writeFileSync(path.join(inboxDir, 'inbox-qa-report.md'), md.join('\n'), 'utf8');

  return { summary, cleanedSignals, quarantine };
}
