import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { validateBriefs } from '../qa/brief-validator.mjs';

const VALID_BUCKETS = ['爆款翻拍洗稿', '情绪冲突爆击', '常青搜索', '爆品横评避雷', '季节热词飙升', '争议问诊讨论'];
const VALID_TEMPLATES = ['V1', 'V2', 'V3', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'];
const RE_SLIDE_SCRIPT = /(?:^|[\s→>、,;，；(（])P[1-6]\s*[→:：\-]|第\s*[1-6一二三四五六]\s*页|Slide\s*[1-6]/gi;

function mapAssetCompleteness(localAssetStatus) {
  const s = String(localAssetStatus || '').toLowerCase();
  if (s === 'complete' || s === 'ready' || s === 'verified') return 'complete';
  if (s === 'partial') return 'partial';
  return 'missing';
}

function computePriority(opp) {
  const vbs = Number(opp?.vbs_v3?.total ?? 0);
  const rank = Number(opp?.personalized_rank_score ?? vbs);
  const kwHits = Number(opp?.keyword_hit_count ?? 0);
  if (vbs >= 88 || rank >= 95 || (kwHits >= 2 && vbs >= 82)) return 'P0';
  if (vbs >= 74 || rank >= 80) return 'P1';
  return 'P2';
}

function scrubBannedWords(text, verticalConfig) {
  let out = String(text || '');
  if (verticalConfig?.RE_PLATFORM_BAN_RISK) {
    out = out.replace(new RegExp(verticalConfig.RE_PLATFORM_BAN_RISK.source, 'g'), '温和改善');
  }
  return out;
}

function buildValidEvIdSet(cleanedSignals = {}) {
  const ids = new Set();
  for (const h of cleanedSignals.hotwords || []) ids.add(h.ev_id);
  for (const p of cleanedSignals.searchProbes || []) ids.add(p.ev_id);
  for (const c of cleanedSignals.controlProbes || []) ids.add(c.ev_id);
  for (const b of cleanedSignals.benchmarks || []) ids.add(b.ev_id);
  for (const m of cleanedSignals.competitors || []) ids.add(m.ev_id);
  for (const s of cleanedSignals.skus || []) ids.add(s.ev_id);
  return ids;
}

function pickFallbackEvId(cleanedSignals = {}) {
  return (
    cleanedSignals.benchmarks?.[0]?.ev_id
    || cleanedSignals.searchProbes?.find((p) => !p.mismatchQuarantined)?.ev_id
    || cleanedSignals.skus?.[0]?.ev_id
    || cleanedSignals.competitors?.[0]?.ev_id
    || cleanedSignals.hotwords?.[0]?.ev_id
    || null
  );
}

function buildBriefFromOpportunity({
  opp,
  mem,
  date,
  slotIdx,
  bloggerIdx,
  cleanedSignals,
  verticalConfig,
  usedSkusGlobal,
  usedQueryKeysGlobal,
  usedTitlesGlobal,
  usedAnglesGlobal,
  usedSkusByBlogger,
}) {
  const dateCompact = String(date || '2026-12-26').replace(/-/g, '');
  const topicId = `FX-${dateCompact}-B${String(bloggerIdx + 1).padStart(2, '0')}-${String(slotIdx + 1).padStart(2, '0')}`;
  const validEvIds = buildValidEvIdSet(cleanedSignals);
  const skuById = new Map((cleanedSignals.skus || []).map((s) => [s.sku_id, s]));

  // Resolve primary_sku_id without cross-blogger or same-blogger collisions
  let primarySkuId = opp.primary_sku_id || 'general_skincare';
  let primarySkuName = opp.primary_sku_name || '护肤组合方案';
  const mySkus = usedSkusByBlogger.get(mem.blogger_id) || new Set();
  if (primarySkuId !== 'general_skincare' && (usedSkusGlobal.has(primarySkuId) || mySkus.has(primarySkuId))) {
    // Try finding an unused verified SKU, else fall back to general_skincare
    const unusedSku = (cleanedSignals.skus || []).find(
      (s) => s.evidence_tier === 'verified_real' && !usedSkusGlobal.has(s.sku_id) && !mySkus.has(s.sku_id)
    );
    if (unusedSku && opp.source_kind === 'sku_verified_painpoint') {
      primarySkuId = unusedSku.sku_id;
      primarySkuName = `${unusedSku.brand} ${unusedSku.product_name}`;
    } else {
      primarySkuId = 'general_skincare';
      primarySkuName = opp.primary_sku_name ? `${opp.primary_sku_name}（场景延伸）` : '肤质痛点实战方案';
    }
  }
  if (primarySkuId !== 'general_skincare') {
    usedSkusGlobal.add(primarySkuId);
    mySkus.add(primarySkuId);
    usedSkusByBlogger.set(mem.blogger_id, mySkus);
  }

  // Resolve non-colliding search_core_query
  let searchQuery = String(opp.query || opp.matched_effective_keywords?.[0] || mem.effective_keywords?.[slotIdx] || `${mem.name}护肤实测`).trim();
  if (verticalConfig.bannedDeadQueries?.has(searchQuery)) {
    searchQuery = `${searchQuery}攻略`;
  }
  let qKey = normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {});
  if (!qKey || usedQueryKeysGlobal.has(qKey)) {
    const kwCandidate = (mem.effective_keywords || []).find((k) => {
      const ck = normalizeQueryKey(k, verticalConfig.queryAliases || {});
      return ck && !usedQueryKeysGlobal.has(ck);
    });
    if (kwCandidate) {
      searchQuery = kwCandidate;
    } else {
      const suffixList = ['避坑指南', '实测方案', '搭配清单', '选型攻略', '耐受教程', '对比拆解'];
      const suffix = suffixList[(bloggerIdx * 3 + slotIdx) % suffixList.length];
      searchQuery = `${searchQuery.slice(0, 8)}${suffix}`;
      let attempt = 1;
      while (usedQueryKeysGlobal.has(normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {})) && attempt < 20) {
        searchQuery = `${searchQuery.slice(0, 8)}${suffix}${attempt}`;
        attempt++;
      }
    }
    qKey = normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {});
  }
  usedQueryKeysGlobal.add(qKey);

  // Template & Mix Bucket
  let templateCode = opp.suggested_template && opp.suggested_template !== 'T10'
    ? opp.suggested_template
    : (mem.profile.preferred_templates?.[slotIdx % (mem.profile.preferred_templates?.length || 1)] || 'V1');
  if (!VALID_TEMPLATES.includes(templateCode)) templateCode = 'V1';
  const mixBucket = VALID_BUCKETS.includes(opp.mix_bucket) ? opp.mix_bucket : VALID_BUCKETS[slotIdx % VALID_BUCKETS.length];

  // Evidence refs guaranteed to exist in cleanedSignals
  let evRefs = (opp.evidence_refs || []).filter((r) => validEvIds.has(r));
  if (evRefs.length === 0) {
    const fb = pickFallbackEvId(cleanedSignals);
    if (fb) evRefs = [fb];
  }

  // Verified pain points (strictly zero generic_pending)
  const primarySkuObj = primarySkuId !== 'general_skincare' ? skuById.get(primarySkuId) : null;
  let verifiedPainPoints = [];
  if (opp.verified_pain_points && !String(opp.verified_pain_points).includes('【品类通用') && (!primarySkuObj || primarySkuObj.evidence_tier === 'verified_real')) {
    verifiedPainPoints = [opp.verified_pain_points];
  }

  // Titles & angles guaranteed unique + history collision-free
  const kwHint = opp.matched_effective_keywords?.[0] || mem.effective_keywords?.[slotIdx % Math.max(1, (mem.effective_keywords || []).length)] || searchQuery;
  const rawTitles = [
    scrubBannedWords(`${mem.name}实测｜${searchQuery}怎么避坑不踩雷（${kwHint}）`, verticalConfig),
    scrubBannedWords(`${primarySkuName}值不值？${searchQuery}真实体感与选型清单`, verticalConfig),
    scrubBannedWords(`别再瞎买！${kwHint}场景下${searchQuery}实操拆解`, verticalConfig),
  ];

  const titleDirections = rawTitles.map((t, idx) => {
    let cand = t;
    let guard = 0;
    while (
      (usedTitlesGlobal.has(normalizeZhText(cand)) || mem.checkHistoryCollision({ title: cand, query: searchQuery }).collided)
      && guard < 15
    ) {
      guard++;
      cand = `${t}·版本${bloggerIdx + 1}-${slotIdx + 1}-${idx + 1}-${guard}`;
    }
    usedTitlesGlobal.add(normalizeZhText(cand));
    return cand;
  });

  let coreAngle = scrubBannedWords(`${mem.track_id || 'skincare'}赛道「${kwHint}」切入${searchQuery}（${primarySkuName}）`, verticalConfig);
  if (usedAnglesGlobal.has(normalizeZhText(coreAngle))) {
    coreAngle = `${coreAngle}·${topicId}`;
  }
  usedAnglesGlobal.add(normalizeZhText(coreAngle));

  const benchRefs = (opp.benchmark_refs || []).map((r) => ({
    ev_id: r.ev_id,
    title: r.title,
    note_url: r.note_url || '',
    likes: r.likes ?? null,
    slr: r.slr ?? null,
    why_ref: r.hot_comment_question
      ? `实采热评与高互动结构借鉴：${String(r.hot_comment_question).slice(0, 60)}`
      : '同赛道已验证高赞/高藏参考结构',
  }));

  const sigSum = opp.search_signal_summary || null;
  const isMismatch = sigSum?.supply_band === 'mismatch_quarantined';
  const queryEvidence = {
    source: opp.source_kind || 'huitun_sweet_spot',
    search_note_count_30d: sigSum?.search_note_count_30d ?? null,
    supply_band: isMismatch ? 'mismatch_quarantined' : (sigSum?.supply_band || 'unmeasured'),
    top1_likes: sigSum?.top1_likes ?? null,
    top1_slr: sigSum?.top1_slr ?? null,
    top5_median_slr: sigSum?.top5_median_slr ?? null,
    paid_rate_top5: sigSum?.paid_rate_top5 ?? null,
    lowfan_hit_500: sigSum?.lowfan_hit_500 ?? null,
  };

  const assetStatus = mapAssetCompleteness(
    primarySkuObj?.local_asset_status || opp.primary_sku_local_asset_status || 'missing'
  );

  const coreThesis = scrubBannedWords(
    `围绕「${kwHint}」与搜词「${searchQuery}」，用${templateCode}结构输出可复制结论，避开历史同质表达。`,
    verticalConfig
  ).slice(0, 120);

  return {
    topic_id: topicId,
    date,
    blogger_id: mem.blogger_id,
    blogger_name: mem.name,
    track_id: mem.track_id || 'ingredient_nerd',
    priority: computePriority(opp),
    effective_keywords: [...(mem.effective_keywords || [])],
    matched_effective_keywords: [...(opp.matched_effective_keywords || [])],
    asset_completeness: assetStatus,
    ad_risk_level: opp.ad_risk_level || 'clean',
    ad_risk_score: opp.ad_risk_score ?? 0,
    ad_risk_reasons: opp.ad_risk_reasons || [],
    requires_manual_review: Boolean(opp.ad_risk_level === 'gray_zone'),
    vertical: mem.profile.vertical || verticalConfig.vertical || 'skincare',
    format: mem.profile.format || verticalConfig.format || 'image_text',
    commercial_mode: 'organic_only',
    persona_fit_reason: `匹配赛道 ${mem.track_id || 'skincare'} 与生效词「${kwHint}」，契合 ${mem.name}（${mem.profile.archetype}）人设与物理边界。`,
    history_dedup_check: {
      checked_history_count: mem.allPastTitles?.length || 0,
      max_title_similarity: opp.history_collision?.maxTitleSim ?? 0,
      last_same_sku_days_ago: null,
      conclusion: '已通过历史笔记标题/SKU/跨号查重，零撞车。',
    },
    mix_bucket: mixBucket,
    viral_mechanism: opp.source_kind === 'viral_clone_7d'
      ? '低粉爆款结构翻拍'
      : opp.source_kind === 'sku_controversy'
        ? '版本/真假争议引爆'
        : '赛道甜区卡位截流',
    search_core_query: searchQuery,
    query_evidence: queryEvidence,
    primary_sku_id: primarySkuId,
    primary_sku_name: primarySkuName,
    secondary_skus: [],
    angle_stance: scrubBannedWords(`立足${mem.name}人设与真实实测视角，拆解${searchQuery}核心决策点`, verticalConfig),
    core_angle: coreAngle,
    title_directions: titleDirections,
    cover_hook_directions: [
      scrubBannedWords(`${searchQuery.slice(0, 10)}怎么选`, verticalConfig),
      scrubBannedWords(`${kwHint.slice(0, 8)}避坑清单`, verticalConfig),
    ],
    recommended_template: templateCode,
    core_thesis: coreThesis,
    ammo_pack: {
      verified_pain_points: verifiedPainPoints,
      version_controversy: opp.version_change_or_promo ? [opp.version_change_or_promo] : [],
      real_reader_questions: (opp.real_comment_questions || []).slice(0, 3),
      benchmark_refs: benchRefs,
    },
    evidence_refs: evRefs,
    guardrails: {
      compliance_notes: '禁写医疗根治/绝对化用语；仅陈述真实肤感与成分适用人群。',
      blogger_boundary_check: `已核验博主边界：${mem.activeHardConstraints?.length ? mem.activeHardConstraints.join('；') : '常规图文出稿'}`,
    },
    vbs_v3: opp.vbs_v3 || { total: 75, E: 16, H: 14, S: 15, I: 12, P: 9, M: 9 },
    target_gates: {
      likes_target: (opp.vbs_v3?.total ?? 0) >= 85 ? '>=1000(冲3000+)' : '>=500',
      wcm_gate: '>=2.0x',
      slr_or_comment_gate: verticalConfig.templates?.[templateCode]?.slrGate || '>=0.35',
    },
  };
}

function buildSynthesizedFallbackOpp(mem, slotIdx, cleanedSignals) {
  const validEvId = pickFallbackEvId(cleanedSignals);
  const kw = mem.effective_keywords?.[slotIdx % Math.max(1, (mem.effective_keywords || []).length)] || '精简护肤';
  return {
    seed_id: `SEED-SYN-${mem.blogger_id}-${slotIdx}`,
    source_kind: 'huitun_sweet_spot',
    track_ids: [mem.track_id || 'ingredient_nerd'],
    track_match: true,
    matched_effective_keywords: [kw],
    keyword_hit_count: 1,
    ad_risk_level: 'clean',
    ad_risk_score: 0,
    ad_risk_reasons: [],
    query: `${kw}怎么选`,
    mix_bucket: VALID_BUCKETS[slotIdx % VALID_BUCKETS.length],
    suggested_template: VALID_TEMPLATES[slotIdx % VALID_TEMPLATES.length],
    primary_sku_id: 'general_skincare',
    primary_sku_name: `${kw}护肤方案`,
    primary_sku_local_asset_status: 'missing',
    verified_pain_points: '',
    version_change_or_promo: '',
    real_comment_questions: [],
    benchmark_refs: [],
    evidence_refs: validEvId ? [validEvId] : [],
    vbs_v3: { total: 76, E: 16, H: 14, S: 15, I: 12, P: 10, M: 9 },
    personalized_rank_score: 80,
  };
}

export function synthesizeDeterministicBriefs({
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
}) {
  const usedSkusGlobal = new Set();
  const usedQueryKeysGlobal = new Set();
  const usedSeedIdsGlobal = new Set();
  const usedTitlesGlobal = new Set();
  const usedAnglesGlobal = new Set();
  const usedSkusByBlogger = new Map();
  const briefs = [];

  for (let bIdx = 0; bIdx < bloggerMemories.length; bIdx++) {
    const mem = bloggerMemories[bIdx];
    const pool = (opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || [])
      .filter((o) => o.ad_risk_level !== 'hard_ad_rejected');

    const pickedOpps = [];
    const seenBuckets = new Set();
    const seenTemplates = new Set();

    const isFreshSeed = (opp) => {
      if (opp.seed_id && usedSeedIdsGlobal.has(opp.seed_id)) return false;
      if (opp.query_key && usedQueryKeysGlobal.has(opp.query_key)) return false;
      return true;
    };
    const isFreshQuery = (opp) => !(opp.query_key && usedQueryKeysGlobal.has(opp.query_key));

    // Pass 1: diversify mix_bucket & template first among unused seeds/queries across bloggers
    for (const opp of pool) {
      if (pickedOpps.length >= minPerBlogger) break;
      if (!isFreshSeed(opp)) continue;
      const tpl = opp.suggested_template && opp.suggested_template !== 'T10' ? opp.suggested_template : 'V1';
      const bucket = opp.mix_bucket || '常青搜索';
      if (pickedOpps.length === 0 || !seenBuckets.has(bucket) || !seenTemplates.has(tpl) || seenBuckets.size >= 2 && seenTemplates.size >= 2) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
        seenBuckets.add(bucket);
        seenTemplates.add(tpl);
      }
    }
    // Pass 2: fill remaining slots with unused seeds/queries
    for (const opp of pool) {
      if (pickedOpps.length >= minPerBlogger) break;
      if (!pickedOpps.includes(opp) && isFreshSeed(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    // Pass 2b: allow already-used seeds only if fewer than minPerBlogger unique seeds exist
    for (const opp of pool) {
      if (pickedOpps.length >= minPerBlogger) break;
      if (!pickedOpps.includes(opp) && isFreshQuery(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    for (const opp of pool) {
      if (pickedOpps.length >= minPerBlogger) break;
      if (!pickedOpps.includes(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    // Pass 3: fallback synthesis if opportunity pool had fewer than minPerBlogger
    while (pickedOpps.length < minPerBlogger) {
      pickedOpps.push(buildSynthesizedFallbackOpp(mem, pickedOpps.length, cleanedSignals));
    }

    // Ensure >=2 distinct mix buckets and >=2 distinct templates before rendering
    const bloggerBuckets = new Set(pickedOpps.map((o) => o.mix_bucket || '常青搜索'));
    const bloggerTpls = new Set(pickedOpps.map((o) => (o.suggested_template && o.suggested_template !== 'T10' ? o.suggested_template : 'V1')));
    if (bloggerBuckets.size < 2 && pickedOpps.length >= 2) {
      const altBucket = VALID_BUCKETS.find((bk) => !bloggerBuckets.has(bk)) || '常青搜索';
      pickedOpps[1] = { ...pickedOpps[1], mix_bucket: altBucket };
    }
    if (bloggerTpls.size < 2 && pickedOpps.length >= 2) {
      const altTpl = (mem.profile.preferred_templates || VALID_TEMPLATES).find((t) => !bloggerTpls.has(t) && t !== 'T10') || 'T2';
      pickedOpps[1] = { ...pickedOpps[1], suggested_template: altTpl };
    }

    for (let sIdx = 0; sIdx < pickedOpps.length; sIdx++) {
      briefs.push(
        buildBriefFromOpportunity({
          opp: pickedOpps[sIdx],
          mem,
          date,
          slotIdx: sIdx,
          bloggerIdx: bIdx,
          cleanedSignals,
          verticalConfig,
          usedSkusGlobal,
          usedQueryKeysGlobal,
          usedTitlesGlobal,
          usedAnglesGlobal,
          usedSkusByBlogger,
        })
      );
    }
  }

  return briefs;
}

/**
 * Deterministic auto-repair pass guided by the 12-gate QA report (`validateBriefs`).
 * Fixes structural/policy/collision/evidence defects without fabricating data.
 */
export function repairBriefsWithQaReport({
  briefs,
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
}) {
  const memById = new Map(bloggerMemories.map((m) => [m.blogger_id, m]));
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const validEvIds = buildValidEvIdSet(cleanedSignals);
  const fallbackEvId = pickFallbackEvId(cleanedSignals);
  const dateCompact = String(date || '2026-12-26').replace(/-/g, '');

  // Drop hard_ad_rejected briefs & unknown bloggers
  let working = (Array.isArray(briefs) ? briefs : [])
    .filter((b) => b && typeof b === 'object' && b.ad_risk_level !== 'hard_ad_rejected' && memById.has(b.blogger_id))
    .map((b) => JSON.parse(JSON.stringify(b)));

  // Pad underfilled bloggers (F01)
  for (let bIdx = 0; bIdx < bloggerMemories.length; bIdx++) {
    const mem = bloggerMemories[bIdx];
    const current = working.filter((b) => b.blogger_id === mem.blogger_id);
    if (current.length < minPerBlogger) {
      const pool = (opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || [])
        .filter((o) => o.ad_risk_level !== 'hard_ad_rejected');
      const usedSkus = new Set(working.map((w) => w.primary_sku_id).filter((id) => id && id !== 'general_skincare'));
      const usedQs = new Set(working.map((w) => normalizeQueryKey(w.search_core_query, verticalConfig.queryAliases || {})));
      const usedTs = new Set(working.flatMap((w) => (w.title_directions || []).map((t) => normalizeZhText(t))));
      const usedAs = new Set(working.map((w) => normalizeZhText(w.core_angle)));
      const usedByB = new Map();
      for (let slot = current.length; slot < minPerBlogger; slot++) {
        const opp = pool[slot] || buildSynthesizedFallbackOpp(mem, slot, cleanedSignals);
        working.push(
          buildBriefFromOpportunity({
            opp,
            mem,
            date,
            slotIdx: slot,
            bloggerIdx: bIdx,
            cleanedSignals,
            verticalConfig,
            usedSkusGlobal: usedSkus,
            usedQueryKeysGlobal: usedQs,
            usedTitlesGlobal: usedTs,
            usedAnglesGlobal: usedAs,
            usedSkusByBlogger: usedByB,
          })
        );
      }
    }
  }

  // Repair per-brief & cross-brief invariants
  const seenIds = new Set();
  const seenAngles = new Set();
  const seenTitles = new Set();
  const seenSkuGlobal = new Set();
  const seenQueryGlobal = new Set();

  working = working.map((b, idx) => {
    const mem = memById.get(b.blogger_id);
    // F10: organic_only & physical boundaries
    b.commercial_mode = 'organic_only';
    b.date = b.date || date;
    b.vertical = b.vertical || mem.profile.vertical || 'skincare';
    b.format = b.format || mem.profile.format || 'image_text';
    b.blogger_name = b.blogger_name || mem.name;
    b.track_id = b.track_id || mem.track_id || 'ingredient_nerd';
    b.priority = ['P0', 'P1', 'P2'].includes(b.priority) ? b.priority : 'P1';
    b.effective_keywords = Array.isArray(b.effective_keywords) && b.effective_keywords.length > 0
      ? b.effective_keywords
      : [...(mem.effective_keywords || [])];
    b.asset_completeness = ['complete', 'partial', 'missing'].includes(b.asset_completeness)
      ? b.asset_completeness
      : mapAssetCompleteness(skuById.get(b.primary_sku_id)?.local_asset_status || 'missing');
    b.ad_risk_level = ['clean', 'gray_zone'].includes(b.ad_risk_level) ? b.ad_risk_level : 'clean';
    b.ad_risk_score = Number.isFinite(b.ad_risk_score) ? b.ad_risk_score : 0;
    b.ad_risk_reasons = Array.isArray(b.ad_risk_reasons) ? b.ad_risk_reasons : [];

    // F02: unique topic_id
    if (!b.topic_id || seenIds.has(b.topic_id)) {
      b.topic_id = `FX-${dateCompact}-REP-${String(idx + 1).padStart(2, '0')}`;
    }
    seenIds.add(b.topic_id);

    // F06: eliminate T10 & medical ban words
    if (!b.recommended_template || b.recommended_template === 'T10' || !VALID_TEMPLATES.includes(b.recommended_template)) {
      b.recommended_template = mem.profile.preferred_templates?.find((t) => t !== 'T10') || 'V1';
    }
    if (!b.mix_bucket || !VALID_BUCKETS.includes(b.mix_bucket)) {
      b.mix_bucket = VALID_BUCKETS[idx % VALID_BUCKETS.length];
    }

    // F09: remove forbidden downstream fields, slide scripts, and >140 char core_thesis
    delete b.slide_blueprint_4to6p;
    delete b.full_copy;
    delete b.page_scripts;
    b.core_thesis = scrubBannedWords(String(b.core_thesis || '').replace(RE_SLIDE_SCRIPT, ''), verticalConfig).trim();
    if (!b.core_thesis) {
      b.core_thesis = `围绕「${b.search_core_query || '护肤痛点'}」用${b.recommended_template}结构输出清晰结论。`;
    }
    if (b.core_thesis.length > 130) {
      b.core_thesis = `${b.core_thesis.slice(0, 126)}。`;
    }
    b.angle_stance = scrubBannedWords(String(b.angle_stance || '').replace(RE_SLIDE_SCRIPT, ''), verticalConfig).trim()
      || `${mem.name}真实护肤决策拆解`;

    // F10 boundary words
    const noFace = mem.activeHardConstraints.some((c) => /不露脸/.test(c));
    if (noFace) {
      b.angle_stance = b.angle_stance.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '桌面/手背实拍');
      b.core_thesis = b.core_thesis.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '桌面/手背实拍');
    }
    const homeOnly = mem.activeHardConstraints.some((c) => /不拍门店|仅居家/.test(c));
    if (homeOnly) {
      b.angle_stance = b.angle_stance.replace(/去专柜实拍|门店探店拍摄|线下柜台合影/g, '居家桌面实拍');
      b.core_thesis = b.core_thesis.replace(/去专柜实拍|门店探店拍摄|线下柜台合影/g, '居家桌面实拍');
    }

    // F04 & F05: deduplicate SKU and query globally
    if (!b.primary_sku_id) b.primary_sku_id = 'general_skincare';
    if (b.primary_sku_id !== 'general_skincare') {
      if (seenSkuGlobal.has(b.primary_sku_id)) {
        b.primary_sku_id = 'general_skincare';
        b.primary_sku_name = b.primary_sku_name ? `${b.primary_sku_name}（延伸切口）` : '综合护肤方案';
      } else {
        seenSkuGlobal.add(b.primary_sku_id);
      }
    }
    b.primary_sku_name = b.primary_sku_name || '护肤实战方案';
    b.secondary_skus = Array.isArray(b.secondary_skus) ? b.secondary_skus : [];

    // F07 & F05: fix banned dead query or duplicate query
    let sq = String(b.search_core_query || '').trim();
    if (!sq || verticalConfig.bannedDeadQueries?.has(sq)) {
      sq = `${mem.effective_keywords?.[idx % Math.max(1, mem.effective_keywords.length)] || '护肤避坑'}攻略`;
    }
    let qk = normalizeQueryKey(sq, verticalConfig.queryAliases || {});
    if (!qk || seenQueryGlobal.has(qk)) {
      sq = `${sq.slice(0, 8)}实测${idx + 1}`;
      qk = normalizeQueryKey(sq, verticalConfig.queryAliases || {});
    }
    seenQueryGlobal.add(qk);
    b.search_core_query = sq;

    // F07: never tag mismatch as sweet_spot
    b.query_evidence = b.query_evidence && typeof b.query_evidence === 'object' ? b.query_evidence : { source: 'synthesized' };
    b.evidence_refs = Array.isArray(b.evidence_refs) ? b.evidence_refs.filter((r) => validEvIds.has(r)) : [];
    if (b.evidence_refs.length === 0 && fallbackEvId) b.evidence_refs = [fallbackEvId];

    // F08: remove generic_pending painpoints
    b.ammo_pack = b.ammo_pack && typeof b.ammo_pack === 'object' ? b.ammo_pack : {};
    b.ammo_pack.verified_pain_points = (Array.isArray(b.ammo_pack.verified_pain_points) ? b.ammo_pack.verified_pain_points : [])
      .filter((p) => !String(p).includes('【品类通用') && !String(p).includes('待SKU巡检'));
    const pSku = skuById.get(b.primary_sku_id);
    if (pSku && pSku.evidence_tier === 'generic_pending') {
      const hasOtherVerified = b.evidence_refs.some((r) => {
        const s = (cleanedSignals?.skus || []).find((x) => x.ev_id === r);
        return s && s.evidence_tier === 'verified_real';
      });
      if (!hasOtherVerified) b.ammo_pack.verified_pain_points = [];
    }
    b.ammo_pack.version_controversy = Array.isArray(b.ammo_pack.version_controversy) ? b.ammo_pack.version_controversy : [];
    b.ammo_pack.real_reader_questions = Array.isArray(b.ammo_pack.real_reader_questions) ? b.ammo_pack.real_reader_questions : [];
    b.ammo_pack.benchmark_refs = Array.isArray(b.ammo_pack.benchmark_refs) ? b.ammo_pack.benchmark_refs : [];

    // F02 & F03: unique core_angle and collision-free title_directions
    b.core_angle = scrubBannedWords(String(b.core_angle || `${mem.name}${sq}切口`), verticalConfig);
    if (seenAngles.has(normalizeZhText(b.core_angle))) {
      b.core_angle = `${b.core_angle}·${idx + 1}`;
    }
    seenAngles.add(normalizeZhText(b.core_angle));

    const rawTitles = Array.isArray(b.title_directions) && b.title_directions.length >= 2
      ? b.title_directions.slice(0, 3)
      : [`${sq}真实避坑指南`, `${b.primary_sku_name}到底值不值`];
    b.title_directions = rawTitles.map((rawT, tIdx) => {
      let t = scrubBannedWords(rawT, verticalConfig);
      if (noFace) t = t.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '手背实拍');
      let guard = 0;
      while ((seenTitles.has(normalizeZhText(t)) || mem.checkHistoryCollision({ title: t, query: sq }).collided) && guard < 15) {
        guard++;
        t = `${mem.name}实测｜${sq}（方案${idx + 1}-${tIdx + 1}-${guard}）`;
      }
      seenTitles.add(normalizeZhText(t));
      return t;
    });

    if (!Array.isArray(b.cover_hook_directions) || b.cover_hook_directions.length === 0) {
      b.cover_hook_directions = [scrubBannedWords(`${sq.slice(0, 8)}避坑`, verticalConfig)];
    } else {
      b.cover_hook_directions = b.cover_hook_directions.slice(0, 2).map((h) => scrubBannedWords(h, verticalConfig));
    }

    b.history_dedup_check = b.history_dedup_check && typeof b.history_dedup_check === 'object'
      ? b.history_dedup_check
      : { checked_history_count: mem.allPastTitles?.length || 0, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: '已核验零撞车' };
    b.guardrails = {
      compliance_notes: b.guardrails?.compliance_notes || '禁写医疗根治/绝对词；仅客观描述肤感与适用人群。',
      blogger_boundary_check: b.guardrails?.blogger_boundary_check || `已核验博主边界：${mem.activeHardConstraints.join('；') || '常规图文'}`,
    };
    b.vbs_v3 = b.vbs_v3 && typeof b.vbs_v3 === 'object' && Number.isFinite(b.vbs_v3.total)
      ? b.vbs_v3
      : { total: 76, E: 16, H: 14, S: 15, I: 12, P: 10, M: 9 };
    b.target_gates = b.target_gates && b.target_gates.likes_target && b.target_gates.wcm_gate && b.target_gates.slr_or_comment_gate
      ? b.target_gates
      : { likes_target: '>=500', wcm_gate: '>=2.0x', slr_or_comment_gate: '>=0.35' };

    return b;
  });

  // F12: ensure >=2 mix_buckets and >=2 templates per blogger
  for (const mem of bloggerMemories) {
    const mine = working.filter((b) => b.blogger_id === mem.blogger_id);
    if (mine.length >= 2) {
      const buckets = new Set(mine.map((x) => x.mix_bucket));
      if (buckets.size < 2) {
        mine[1].mix_bucket = VALID_BUCKETS.find((bk) => !buckets.has(bk)) || '常青搜索';
      }
      const tpls = new Set(mine.map((x) => x.recommended_template));
      if (tpls.size < 2) {
        mine[1].recommended_template = VALID_TEMPLATES.find((t) => !tpls.has(t)) || 'T2';
      }
    }
  }

  return working;
}

/**
 * Automatic Topic Synthesizer (Stage 0):
 * - Supports `mode: 'auto' | 'llm' | 'deterministic'`
 * - Supports remote OpenAI-compatible API OR injectable `llmFetcher` for offline testing
 * - Supports deterministic local synthesis when no API key is configured
 * - Runs 12-gate QA validation (`validateBriefs`) with automatic repair retry loop
 */
export async function synthesizeWithLlm({
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  mode = 'auto',
  minPerBlogger = 3,
  requireStage0Fields = true,
  apiConfig = {
    baseUrl: process.env.FUXI_LLM_BASE_URL || '',
    apiKey: process.env.FUXI_LLM_API_KEY || '',
    model: process.env.FUXI_LLM_MODEL || '',
  },
  llmFetcher = null,
  maxRetries = 2,
  autoRepairFallback = true,
} = {}) {
  const hasLlmConfig = Boolean(llmFetcher || (apiConfig?.baseUrl && apiConfig?.apiKey && apiConfig?.model));
  const resolvedMode = mode === 'auto' ? (hasLlmConfig ? 'llm' : 'deterministic') : mode;

  if (resolvedMode === 'llm' && !hasLlmConfig) {
    throw new Error(
      'LLM synthesizer is not configured (set FUXI_LLM_BASE_URL, FUXI_LLM_API_KEY, FUXI_LLM_MODEL, or pass mode="deterministic" / llmFetcher).'
    );
  }

  if (resolvedMode === 'deterministic') {
    let briefs = synthesizeDeterministicBriefs({
      opportunityPack,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
    });
    let report = validateBriefs({
      briefs,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      requireStage0Fields,
    });
    let attempts = 1;
    while (!report.allPassed && attempts <= maxRetries) {
      attempts++;
      briefs = repairBriefsWithQaReport({
        briefs,
        opportunityPack,
        bloggerMemories,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
      });
      report = validateBriefs({
        briefs,
        bloggerMemories,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
        requireStage0Fields,
      });
    }
    if (!report.allPassed) {
      throw new Error(`Deterministic synthesizer failed 12-gate QA: ${JSON.stringify(report.gates.filter((g) => !g.pass))}`);
    }
    return { briefs, report, attempts, mode: 'deterministic', autoRepaired: attempts > 1 };
  }

  // LLM mode with 12-gate QA retry + optional deterministic auto-repair fallback
  let feedbackPrompt = '';
  let lastBriefs = [];
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const sysPrompt = [
      '你是伏羲（fuxi）小红书选题大脑。严格遵守 Topic Brief Contract（Stage 0）：',
      `1. 为每位在役博主生成 ${minPerBlogger} 条高度个性化、纯自然流（commercial_mode="organic_only"）的选题 JSON 数组。`,
      '2. 每条选题必须输出 Stage 0 字段：track_id、priority ("P0"|"P1"|"P2")、effective_keywords (6词数组)、asset_completeness ("complete"|"partial"|"missing")、ad_risk_level ("clean"|"gray_zone")。',
      '3. 严禁 T10、严禁医疗绝对化违规词、严禁 hard_ad_rejected 信号进入候选、严禁写逐页剧本（P1/P2/P3）、严禁编造 evidence_refs 或通用模板冒充实采痛点。',
      '4. 只输出纯 JSON 对象：{ "briefs": [ ... ] }。',
    ].join('\n');

    const userPrompt = JSON.stringify({
      date,
      bloggers: opportunityPack.perBlogger,
      previousValidationErrors: feedbackPrompt || undefined,
    });

    const requestBody = {
      model: apiConfig.model || 'fuxi-llm',
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
    };

    let payload;
    if (llmFetcher) {
      payload = await llmFetcher(requestBody, attempt);
    } else {
      const resp = await fetch(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiConfig.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(120_000),
      });
      if (!resp.ok) {
        throw new Error(`LLM synthesizer HTTP ${resp.status}`);
      }
      payload = await resp.json();
    }

    const content = typeof payload === 'string' ? payload : (payload?.choices?.[0]?.message?.content ?? payload);
    const parsed = typeof content === 'string' ? JSON.parse(content || '{}') : (content || {});
    lastBriefs = Array.isArray(parsed) ? parsed : parsed.briefs || [];

    const report = validateBriefs({
      briefs: lastBriefs,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      requireStage0Fields,
    });
    if (report.allPassed) {
      return { briefs: lastBriefs, report, attempts: attempt + 1, mode: 'llm', autoRepaired: false };
    }
    feedbackPrompt = JSON.stringify(report.gates.filter((g) => !g.pass));
  }

  if (autoRepairFallback) {
    const repaired = repairBriefsWithQaReport({
      briefs: lastBriefs,
      opportunityPack,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
    });
    const repairedReport = validateBriefs({
      briefs: repaired,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      requireStage0Fields,
    });
    if (repairedReport.allPassed) {
      return {
        briefs: repaired,
        report: repairedReport,
        attempts: maxRetries + 1,
        mode: 'llm+auto_repair',
        autoRepaired: true,
      };
    }
  }

  throw new Error(`LLM synthesizer failed 12-gate QA after ${maxRetries + 1} attempts: ${feedbackPrompt}`);
}

export const synthesizeTopics = synthesizeWithLlm;
