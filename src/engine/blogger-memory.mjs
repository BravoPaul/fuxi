import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/csv.mjs';
import { extractBigrams, normalizeQueryKey, normalizeZhText, titleOverlapScore } from '../lib/text-similarity.mjs';
import { dedupKeywords } from '../schemas/shared-profile-snapshot.schema.mjs';
import { buildBloggerPersonaProfile } from './persona-scorer.mjs';

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    })
    .filter(Boolean);
}

function buildCollisionChecker(allPastTitles, verticalConfig) {
  const historyBigrams = allPastTitles.map((t) => ({ title: t, bigrams: extractBigrams(t) }));
  return ({ title, query = '', primarySkuName = '', threshold = 0.45 }) => {
    let maxSim = 0;
    let matchedTitle = null;
    const normCand = normalizeZhText(title);
    for (const h of historyBigrams) {
      const sim = titleOverlapScore(title, h.title);
      if (sim > maxSim) {
        maxSim = sim;
        matchedTitle = h.title;
      }
      if (normCand && normalizeZhText(h.title) === normCand) {
        return { collided: true, reason: 'exact_history_title_match', matchedTitle: h.title, maxTitleSim: 1 };
      }
    }
    const collided = maxSim >= threshold;
    return {
      collided,
      reason: collided ? 'high_title_bigram_similarity' : null,
      matchedTitle,
      maxTitleSim: Number(maxSim.toFixed(3)),
      queryKey: normalizeQueryKey(query, verticalConfig?.queryAliases || {}),
      primarySkuName,
    };
  };
}

function normalizeBenchmarkAccounts(rawBenchmarks = []) {
  return (rawBenchmarks || [])
    .map((b) => {
      if (typeof b === 'string') {
        const name = b.trim();
        return name ? { id: null, nickname: name, handle: name, weight: 1 } : null;
      }
      if (b && typeof b === 'object') {
        return {
          id: b.id || null,
          nickname: b.nickname || b.name || b.handle || '',
          handle: b.handle || b.nickname || '',
          xhs_user_id: b.xhs_user_id || null,
          weight: typeof b.weight === 'number' ? b.weight : 1,
          style_note: b.style_note || '',
        };
      }
      return null;
    })
    .filter((b) => b && (b.nickname || b.handle || b.id));
}

function inferTrackFallback(profile, activeHardConstraints = []) {
  if (profile.track_id) return profile.track_id;
  const hardNoFace = [...(profile.hard_boundaries || []), ...(activeHardConstraints || [])]
    .some((b) => /不露脸/.test(String(b || '')));
  return hardNoFace ? 'general_image_text' : 'general_face_shot';
}

function inferGroupKind(trackId, trackGroup = null) {
  if (trackGroup?.group_kind === 'general' || trackGroup?.group_kind === 'specific') {
    return trackGroup.group_kind;
  }
  return String(trackId || '').startsWith('general_') ? 'general' : 'specific';
}

function inferFaceMode(trackId, trackGroup = null) {
  if (trackGroup?.face_mode === 'face' || trackGroup?.face_mode === 'no_face' || trackGroup?.face_mode === 'any') {
    return trackGroup.face_mode;
  }
  if (trackId === 'general_face_shot') return 'face';
  if (trackId === 'general_image_text') return 'no_face';
  return 'any';
}

/**
 * Loads all active bloggers' long-term memory profiles, historical notes,
 * collision indexes, active hard constraints, open subjective hypotheses,
 * and Stage 0 shared account-group / 3+3=6 effective_keywords / benchmark / locked_skins context.
 */
export function buildPositioningCapsule({
  trackId,
  trackGroup = null,
  activeHardConstraints = [],
  profile = {},
  accountUniqueKeywords = [],
}) {
  const groupKind = inferGroupKind(trackId, trackGroup);
  const faceMode = inferFaceMode(trackId, trackGroup);
  const constraintBlob = activeHardConstraints.join(' ');
  const kwBlob = [
    profile.positioning || '',
    ...accountUniqueKeywords,
    ...(profile.source_meta?.monitor_keywords || []),
  ].join(' ');
  const noFace = faceMode === 'no_face' || /不露脸/.test(constraintBlob);
  const homeOnly = /不拍门店|仅居家/.test(constraintBlob);
  const allowHandsOrDesk = !/不拍手|不拍桌面|禁止实拍/.test(constraintBlob);
  const avoidAcid = trackId === 'rosacea'
    || /脂溢性皮炎|脂皮|玫瑰痤疮|退红|屏障修护|屏障受损/.test(
      groupKind === 'general' ? constraintBlob : `${kwBlob} ${constraintBlob}`
    );

  // General groups open the full skincare price spectrum (no accidental <=400 ceiling).
  // Specific groups preserve explicit price signals or avoid_acid mid-ceiling safety.
  let priceTierFocus = 'all';
  let maxPriceTier = '贵妇>400';
  if (profile.max_price_tier) {
    maxPriceTier = profile.max_price_tier;
    if (String(maxPriceTier).includes('中端')) priceTierFocus = 'affordable_mid';
    else if (String(maxPriceTier).includes('平价')) priceTierFocus = 'affordable';
  } else if (groupKind === 'specific') {
    if (/百元|平价|替代|学生党/.test(kwBlob)) {
      priceTierFocus = 'affordable';
      maxPriceTier = '中端150-400';
    } else if (/贵妇|高端|千元|专柜/.test(kwBlob)) {
      priceTierFocus = 'luxury';
      maxPriceTier = '贵妇>400';
    } else if (avoidAcid || trackId === 'oily_acne') {
      priceTierFocus = 'affordable_mid';
      maxPriceTier = '中端150-400';
    }
  }

  const shootingBoundaries = {
    no_face: noFace,
    home_only: homeOnly,
    allow_hands_or_desk_realshot: allowHandsOrDesk,
    avoid_acid: avoidAcid,
    hard_rules: [...activeHardConstraints],
  };

  return {
    track_id: trackId,
    group_kind: groupKind,
    face_mode: faceMode,
    style_source: 'benchmark_accounts',
    no_face: noFace,
    home_only: homeOnly,
    avoid_acid: avoidAcid,
    price_tier_focus: priceTierFocus,
    max_price_tier: maxPriceTier,
    shooting_boundaries: shootingBoundaries,
  };
}

export function loadBloggerMemories({
  fuxiRoot,
  verticalConfig,
  sharedSnapshot = null,
  includeSnapshotOnlyAccounts = true,
  includeInactive = false,
  orgIdFilter = null,
}) {
  const bloggersDir = path.join(fuxiRoot, 'data/bloggers');
  const roster = readJson(path.join(bloggersDir, 'roster.json'), { bloggers: [] });
  const memories = [];

  const trackGroupsById = new Map();
  const snapByBloggerId = new Map();
  const snapByName = new Map();
  if (sharedSnapshot) {
    for (const g of sharedSnapshot.track_groups || []) {
      trackGroupsById.set(g.track_id, g);
    }
    for (const a of sharedSnapshot.account_profiles || []) {
      if (a.blogger_id) snapByBloggerId.set(a.blogger_id, a);
      if (a.name) snapByName.set(String(a.name).trim(), a);
    }
  }

  const seenBloggerIds = new Set();

  for (const r of roster.bloggers || []) {
    if (r.active === false && !includeInactive) continue;
    const bDir = path.join(bloggersDir, r.blogger_id);
    const profile = readJson(path.join(bDir, 'profile.json'));
    if (!profile) continue;
    seenBloggerIds.add(profile.blogger_id);

    const history = readJson(path.join(bDir, 'history-notes.json'), { notes: [] });
    const ledger = readJsonl(path.join(bDir, 'feedback-ledger.jsonl'));
    const notes = Array.isArray(history.notes) ? history.notes : [];

    const historyTitles = notes.map((n) => String(n.title || '')).filter(Boolean);
    const pastTopicTitles = Array.isArray(profile.source_meta?.past_topic_titles)
      ? profile.source_meta.past_topic_titles
      : [];
    const allPastTitles = [...new Set([...historyTitles, ...pastTopicTitles])];

    const snapAcc = snapByBloggerId.get(profile.blogger_id)
      || (profile.account_id ? (sharedSnapshot?.account_profiles || []).find((a) => a.account_id === profile.account_id) : null)
      || snapByName.get(String(profile.name || '').trim())
      || null;

    const hardConstraintsFromLedger = ledger
      .filter((e) => e.feedback_type === 'hard_constraint')
      .map((e) => String(e.constraint || e.summary || '').trim())
      .filter(Boolean);
    const activeHardConstraints = [...new Set([
      ...(profile.hard_boundaries || []),
      ...(snapAcc?.hard_boundaries || []),
      ...hardConstraintsFromLedger,
    ])];

    const openHypotheses = ledger
      .filter((e) => e.feedback_type === 'subjective_opinion')
      .map((e) => ({ recorded_at: e.recorded_at, summary: e.summary, source_role: e.source_role }));

    const recentPublishedTopics = ledger
      .filter((e) => e.feedback_type === 'performance_metric' || e.blogger_status === 'adopted' || e.blogger_status === 'published')
      .map((e) => ({
        date: e.publish_date || String(e.recorded_at || '').slice(0, 10),
        primary_sku_id: e.primary_sku_id || null,
        search_core_query: e.search_core_query || null,
        topic_id: e.topic_id || null,
      }));

    const topWinningNotes = [...notes]
      .filter((n) => n.likes > 0)
      .sort((a, b) => (b.wcm ?? 0) - (a.wcm ?? 0) || b.likes - a.likes)
      .slice(0, 8);

    const trackId = snapAcc?.track_id || inferTrackFallback(profile, activeHardConstraints);
    const trackGroup = trackGroupsById.get(trackId) || null;
    const groupKind = inferGroupKind(trackId, trackGroup);
    const faceMode = inferFaceMode(trackId, trackGroup);
    const groupPublicKeywords = Array.isArray(snapAcc?.group_public_keywords)
      ? snapAcc.group_public_keywords
      : (Array.isArray(profile.group_public_keywords)
        ? profile.group_public_keywords
        : (Array.isArray(trackGroup?.group_public_keywords) ? trackGroup.group_public_keywords : []));
    const accountUniqueKeywords = Array.isArray(snapAcc?.account_unique_keywords)
      ? snapAcc.account_unique_keywords
      : (Array.isArray(profile.account_unique_keywords)
        ? profile.account_unique_keywords
        : (profile.source_meta?.monitor_keywords || []));
    const effectiveKeywords = Array.isArray(snapAcc?.effective_keywords)
      ? snapAcc.effective_keywords
      : (Array.isArray(profile.effective_keywords)
        ? profile.effective_keywords
        : ((groupPublicKeywords.length || accountUniqueKeywords.length)
          ? dedupKeywords([...groupPublicKeywords, ...accountUniqueKeywords])
          : (profile.source_meta?.monitor_keywords || [])));

    const benchmarkAccounts = normalizeBenchmarkAccounts(
      snapAcc?.benchmark_accounts || profile.benchmark_accounts || profile.source_meta?.benchmark_accounts || []
    );

    const enrichedProfile = {
      ...profile,
      account_id: snapAcc?.account_id || profile.account_id || profile.blogger_id,
      operator_id: snapAcc?.operator_id || profile.operator_id || null,
      account_tier: snapAcc?.account_tier || profile.account_tier || 'L1_REAL_OLD_ACCOUNT',
      track_id: trackId,
      group_kind: groupKind,
      face_mode: faceMode,
      group_public_keywords: [...groupPublicKeywords],
      account_unique_keywords: [...accountUniqueKeywords],
      effective_keywords: [...effectiveKeywords],
      benchmark_accounts: benchmarkAccounts,
      locked_skins: snapAcc?.locked_skins || profile.locked_skins || [],
      monthly_review_due: snapAcc?.monthly_review_due || profile.monthly_review_due || null,
    };

    if (orgIdFilter && enrichedProfile.org_id && enrichedProfile.org_id !== orgIdFilter) {
      continue;
    }

    const positioningCapsule = buildPositioningCapsule({
      trackId,
      trackGroup,
      activeHardConstraints,
      profile: enrichedProfile,
      accountUniqueKeywords,
      lockedSkins: enrichedProfile.locked_skins,
    });

    const baseMem = {
      blogger_id: profile.blogger_id,
      account_id: enrichedProfile.account_id,
      name: snapAcc?.name || profile.name,
      track_id: trackId,
      group_kind: groupKind,
      face_mode: faceMode,
      track_group: trackGroup,
      group_public_keywords: [...groupPublicKeywords],
      account_unique_keywords: [...accountUniqueKeywords],
      effective_keywords: [...effectiveKeywords],
      benchmark_accounts: benchmarkAccounts,
      locked_skins: enrichedProfile.locked_skins,
      positioning_capsule: positioningCapsule,
      account_tier: enrichedProfile.account_tier,
      operator_id: enrichedProfile.operator_id,
      positioning: enrichedProfile.positioning || '',
      archetype: enrichedProfile.archetype || 'B3',
      metrics_baseline: enrichedProfile.metrics_baseline || {},
      content_pillars: enrichedProfile.content_pillars || [],
      memories: enrichedProfile.source_meta?.memories || [],
      monitor_keywords: enrichedProfile.source_meta?.monitor_keywords || [],
      profile: enrichedProfile,
      notes,
      historyNotes: notes,
      allPastTitles,
      topWinningNotes,
      activeHardConstraints,
      openHypotheses,
      recentPublishedTopics,
      ledger,
      checkHistoryCollision: buildCollisionChecker(allPastTitles, verticalConfig),
    };
    baseMem.persona_profile = buildBloggerPersonaProfile(baseMem);
    memories.push(baseMem);
  }

  // Materialize snapshot-only accounts if sharedSnapshot contains accounts not yet in roster.json
  if (sharedSnapshot && includeSnapshotOnlyAccounts) {
    for (const acc of sharedSnapshot.account_profiles || []) {
      if (seenBloggerIds.has(acc.blogger_id) || seenBloggerIds.has(acc.account_id)) continue;
      const trackGroup = trackGroupsById.get(acc.track_id) || null;
      const groupKind = inferGroupKind(acc.track_id, trackGroup);
      const faceMode = inferFaceMode(acc.track_id, trackGroup);
      const effectiveKeywords = dedupKeywords([
        ...(acc.group_public_keywords || []),
        ...(acc.account_unique_keywords || []),
      ]);
      const benchmarkAccounts = normalizeBenchmarkAccounts(acc.benchmark_accounts || []);
      const syntheticProfile = {
        blogger_id: acc.blogger_id,
        account_id: acc.account_id,
        name: acc.name,
        xhs_handle: acc.xhs_handle,
        org_id: acc.org_id,
        org_name: acc.org_id,
        operator_id: acc.operator_id,
        account_tier: acc.account_tier,
        track_id: acc.track_id,
        group_kind: groupKind,
        face_mode: faceMode,
        group_public_keywords: [...(acc.group_public_keywords || [])],
        account_unique_keywords: [...(acc.account_unique_keywords || [])],
        effective_keywords: effectiveKeywords,
        benchmark_accounts: benchmarkAccounts,
        locked_skins: acc.locked_skins || [],
        monthly_review_due: acc.monthly_review_due,
        vertical: 'skincare',
        format: 'image_text',
        archetype: acc.track_id === 'general_image_text' ? 'B1' : acc.track_id === 'oily_acne' ? 'B4' : 'B3',
        positioning: `${trackGroup?.name || acc.track_id}账号（${acc.account_tier}）`,
        content_pillars: effectiveKeywords.slice(0, 3),
        preferred_templates: ['T1', 'T2', 'T5', 'T6'],
        hard_boundaries: [...(acc.hard_boundaries || [])],
        organic_only: true,
        metrics_baseline: { fans: null, author_median_likes: null, baseline_slr: null, total_archived_notes: 0 },
        source_meta: {
          import_mode: 'shared_snapshot',
          monitor_keywords: effectiveKeywords,
          benchmark_accounts: benchmarkAccounts.map((b) => b.nickname || b.handle),
        },
      };

      if (orgIdFilter && acc.org_id && acc.org_id !== orgIdFilter) {
        continue;
      }
      const positioningCapsule = buildPositioningCapsule({
        trackId: acc.track_id,
        trackGroup,
        activeHardConstraints: [...(acc.hard_boundaries || [])],
        profile: syntheticProfile,
        accountUniqueKeywords: acc.account_unique_keywords || [],
        lockedSkins: acc.locked_skins || [],
      });
      const synMem = {
        blogger_id: acc.blogger_id,
        account_id: acc.account_id,
        name: acc.name,
        track_id: acc.track_id,
        group_kind: groupKind,
        face_mode: faceMode,
        track_group: trackGroup,
        group_public_keywords: [...(acc.group_public_keywords || [])],
        account_unique_keywords: [...(acc.account_unique_keywords || [])],
        effective_keywords: effectiveKeywords,
        benchmark_accounts: benchmarkAccounts,
        locked_skins: acc.locked_skins || [],
        positioning_capsule: positioningCapsule,
        account_tier: acc.account_tier,
        operator_id: acc.operator_id,
        positioning: syntheticProfile.positioning || '',
        archetype: syntheticProfile.archetype || 'B4',
        metrics_baseline: syntheticProfile.metrics_baseline || {},
        content_pillars: syntheticProfile.content_pillars || [],
        memories: [],
        monitor_keywords: effectiveKeywords,
        profile: syntheticProfile,
        notes: [],
        historyNotes: [],
        allPastTitles: [],
        topWinningNotes: [],
        activeHardConstraints: [...(acc.hard_boundaries || [])],
        openHypotheses: [],
        recentPublishedTopics: [],
        ledger: [],
        checkHistoryCollision: buildCollisionChecker([], verticalConfig),
      };
      synMem.persona_profile = buildBloggerPersonaProfile(synMem);
      memories.push(synMem);
    }
  }

  return memories;
}
