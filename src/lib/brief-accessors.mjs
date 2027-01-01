/**
 * Pure semantic constants, validators, cross-boundary leak detectors,
 * and unified read accessors for Topic Brief Contract `v3.0` (and legacy `v2` compatibility).
 */

export const CONTENT_ARCHETYPES = [
  'myth_bust_correction',
  'dual_sku_pk',
  'single_sku_deep_review',
  'ingredient_decision_guide',
  'routine_step_tutorial',
  'curated_rank_list',
  'pain_qa_diagnosis',
  'version_upgrade_audit',
];

export const CONTENT_ARCHETYPE_DESCRIPTIONS = {
  myth_bust_correction: '反常识辟谣 / 错误习惯纠错',
  dual_sku_pk: '双品 / 多品 / 贵替平替横评 PK（强制带 >=1 结构化 secondary_skus）',
  single_sku_deep_review: '单品深度祛魅 / 值不值实测',
  ingredient_decision_guide: '成分 / 浓度 / 肤质选型决策',
  routine_step_tutorial: '步骤跟练 / 搭配防搓泥公式',
  curated_rank_list: '红黑榜 / 避雷合集 / 精简清单',
  pain_qa_diagnosis: '痛点问诊 / 高频 Q&A / 素人求助共鸣',
  version_upgrade_audit: '新旧版改版 / 真假差异核查',
};

export const INTERACTION_GOALS = [
  'comment_debate',
  'save_utility',
  'search_intent',
];

export const INTERACTION_GOAL_DESCRIPTIONS = {
  comment_debate: '冲评论争议 / 问诊站队',
  save_utility: '冲收藏工具 / 清单 / 选型表',
  search_intent: '吃精准品牌 / 版本 / 搭配搜索词',
};

export const CTR_TRIGGER_TYPES = [
  'fear_myth_bust',
  'habit_reversal',
  'compare_verdict',
  'pain_qa_empathy',
  'single_product_verdict',
  'list_shortcut',
];

export const SECONDARY_SKU_ROLES = [
  'direct_competitor',
  'price_alternative',
  'version_variant',
  'routine_partner',
  'negative_control',
];

export const VALID_SLOT_ROLES = [
  'positioning_anchor',
  'wild_viral_breakout',
  'commercial_shell_borrow',
];

export const VALID_MIX_BUCKETS = [
  '爆款翻拍洗稿',
  '情绪冲突爆击',
  '常青搜索',
  '爆品横评避雷',
  '季节热词飙升',
  '争议问诊讨论',
];

export const FORBIDDEN_DOWNSTREAM_KEYS = [
  'recommended_skin_id',
  'recommended_cover_mode',
  'recommended_template',
  'asset_completeness',
  'cover_ctr_hook',
  'cover_hook_directions',
  'hero_visual_subject',
  'slide_blueprint_4to6p',
  'full_copy',
  'page_scripts',
];

export const RE_LAYOUT_LEAK = /黑底|红条|红标|横幅|大字报|备忘录风|芝士风|甄嬛风|比格风|居中构图|左图右文|拼贴排版|双列网格|卡片模板|视觉模板|皮肤ID|tpl\d|zhishi_|zhenhuan_|ep_red_top|bige_qa|real_photo_zero_text|light_solid_large_bottles|minimal_white_table/i;

export function isV3Brief(b) {
  return Boolean(
    b
    && typeof b === 'object'
    && !Array.isArray(b)
    && (b.schema_version === '3.0' || (b.production && b.topic_and_hook && b.product_and_ammo))
  );
}

/**
 * Returns a unified flat read-only view across BOTH v3.0 5-block briefs and legacy v2 flat briefs.
 * Consumers (validator, evaluator, renderers) can read consistently without duplicating branching.
 */
export function readBrief(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) {
    return null;
  }
  if (b.schema_version === '3.0' && !b.production && !b.topic_and_hook && b.primary_sku && b.ctr_hook) {
    return b;
  }
  if (isV3Brief(b)) {
    const prod = b.production || {};
    const th = b.topic_and_hook || {};
    const pa = b.product_and_ammo || {};
    const bd = b.boundaries || {};
    const am = b.audit_meta || {};
    const ps = pa.primary_sku || {};
    const ch = th.ctr_hook || {};
    const sb = bd.shooting_boundaries || {};
    const ar = am.ad_risk || {};
    const secRaw = Array.isArray(pa.secondary_skus) ? pa.secondary_skus : [];
    const secondarySkus = secRaw.map((s) => (
      s && typeof s === 'object'
        ? { sku_id: s.sku_id ?? null, name: String(s.name || ''), role: String(s.role || 'direct_competitor') }
        : { sku_id: null, name: String(s || ''), role: 'direct_competitor' }
    ));

    return {
      isV3: true,
      schema_version: '3.0',
      topic_id: b.topic_id || '',
      date: prod.date || '',
      blogger_id: prod.blogger_id || '',
      blogger_name: prod.blogger_name || '',
      track_id: prod.track_id || '',
      priority: prod.priority || '',
      slot_role: prod.slot_role || 'positioning_anchor',
      vertical: prod.vertical || 'skincare',
      format: prod.format || 'image_text',
      commercial_mode: prod.commercial_mode || 'organic_only',
      effective_keywords: Array.isArray(prod.effective_keywords) ? prod.effective_keywords : [],
      dynamic_keywords_used: Array.isArray(prod.dynamic_keywords_used) ? prod.dynamic_keywords_used : [],
      content_archetype: th.content_archetype || '',
      interaction_goal: th.interaction_goal || '',
      recommended_template: null,
      mix_bucket: th.mix_bucket || '',
      viral_mechanism: th.viral_mechanism || '',
      search_core_query: th.search_core_query || '',
      core_angle: th.core_angle || '',
      angle_stance: th.angle_stance || '',
      core_thesis: th.core_thesis || '',
      persona_fit_reason: th.persona_fit_reason || '',
      title_directions: Array.isArray(th.title_directions) ? th.title_directions : [],
      ctr_hook: {
        trigger_type: ch.trigger_type || '',
        core_hook: ch.core_hook || '',
        sub_hook: ch.sub_hook || '',
        must_show_entities: Array.isArray(ch.must_show_entities) ? ch.must_show_entities : [],
        no_face_adapted: Boolean(ch.no_face_adapted),
        source_hook_pattern: ch.source_hook_pattern || '',
      },
      primary_sku: {
        sku_id: ps.sku_id || 'general_skincare',
        name: ps.name || '',
        brand: ps.brand || '',
        category: ps.category || '',
        price_tier: ps.price_tier || '',
      },
      primary_sku_id: ps.sku_id || 'general_skincare',
      primary_sku_name: ps.name || '',
      secondary_skus: secondarySkus,
      secondary_sku_names: secondarySkus.map((s) => s.name).filter(Boolean),
      ammo_pack: pa.ammo_pack || { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [] },
      compliance_notes: bd.compliance_notes || '',
      shooting_boundaries: {
        no_face: Boolean(sb.no_face),
        home_only: Boolean(sb.home_only),
        allow_hands_or_desk_realshot: sb.allow_hands_or_desk_realshot !== false,
        avoid_acid: Boolean(sb.avoid_acid),
        hard_rules: Array.isArray(sb.hard_rules) ? sb.hard_rules : [],
      },
      boundary_check_note: bd.boundary_check_note || '',
      vbs_v3: am.vbs_v3 || { total: 0, E: 0, H: 0, S: 0, I: 0, P: 0, M: 0 },
      ad_risk: {
        level: ar.level || 'clean',
        score: Number.isFinite(ar.score) ? ar.score : 0,
        reasons: Array.isArray(ar.reasons) ? ar.reasons : [],
        requires_manual_review: Boolean(ar.requires_manual_review),
      },
      ad_risk_level: ar.level || 'clean',
      ad_risk_score: Number.isFinite(ar.score) ? ar.score : 0,
      ad_risk_reasons: Array.isArray(ar.reasons) ? ar.reasons : [],
      query_evidence: am.query_evidence || {},
      history_dedup_check: am.history_dedup_check || {},
      target_gates: am.target_gates || {},
      evidence_refs: Array.isArray(am.evidence_refs) ? am.evidence_refs : [],
    };
  }

  // Legacy v2 flat brief adapter (read-only)
  const legacySec = Array.isArray(b.secondary_skus) ? b.secondary_skus : [];
  const legacyCtr = b.cover_ctr_hook || {};
  const mappedArchetype = mapLegacyTemplateToArchetype(b.recommended_template, b);
  const mappedGoal = mapLegacyArchetypeToGoal(mappedArchetype, b.mix_bucket);
  return {
    isV3: false,
    schema_version: '2.0',
    topic_id: b.topic_id || '',
    date: b.date || '',
    blogger_id: b.blogger_id || '',
    blogger_name: b.blogger_name || '',
    track_id: b.track_id || '',
    priority: b.priority || '',
    slot_role: b.topic_slot_role || 'positioning_anchor',
    vertical: b.vertical || 'skincare',
    format: b.format || 'image_text',
    commercial_mode: b.commercial_mode || 'organic_only',
    effective_keywords: Array.isArray(b.effective_keywords) ? b.effective_keywords : [],
    dynamic_keywords_used: Array.isArray(b.dynamic_keywords_used) ? b.dynamic_keywords_used : [],
    content_archetype: mappedArchetype,
    interaction_goal: mappedGoal,
    recommended_template: b.recommended_template || null,
    mix_bucket: b.mix_bucket || '',
    viral_mechanism: b.viral_mechanism || '',
    search_core_query: b.search_core_query || '',
    core_angle: b.core_angle || '',
    angle_stance: b.angle_stance || '',
    core_thesis: b.core_thesis || '',
    persona_fit_reason: b.persona_fit_reason || '',
    title_directions: Array.isArray(b.title_directions) ? b.title_directions : [],
    ctr_hook: {
      trigger_type: mapLegacyTriggerToV3(b.ctr_trigger_type, mappedArchetype),
      core_hook: legacyCtr.headline || (Array.isArray(b.cover_hook_directions) ? b.cover_hook_directions[0] : '') || '',
      sub_hook: legacyCtr.sub_hook || (Array.isArray(b.cover_hook_directions) ? b.cover_hook_directions[1] : '') || '',
      must_show_entities: [b.primary_sku_name || '', ...legacySec.map((x) => (typeof x === 'string' ? x : x?.name || ''))].filter(Boolean).slice(0, 4),
      no_face_adapted: Boolean(legacyCtr.translation_applied),
      source_hook_pattern: legacyCtr.source_cover_pattern || '',
    },
    primary_sku: {
      sku_id: b.primary_sku_id || 'general_skincare',
      name: b.primary_sku_name || '',
      brand: '',
      category: '',
      price_tier: '',
    },
    primary_sku_id: b.primary_sku_id || 'general_skincare',
    primary_sku_name: b.primary_sku_name || '',
    secondary_skus: legacySec.map((s) => (
      s && typeof s === 'object'
        ? { sku_id: s.sku_id ?? null, name: String(s.name || ''), role: String(s.role || 'direct_competitor') }
        : { sku_id: null, name: String(s || ''), role: 'direct_competitor' }
    )),
    secondary_sku_names: legacySec.map((s) => (s && typeof s === 'object' ? String(s.name || '') : String(s || ''))).filter(Boolean),
    ammo_pack: b.ammo_pack || { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [] },
    compliance_notes: b.guardrails?.compliance_notes || '',
    shooting_boundaries: {
      no_face: false,
      home_only: false,
      allow_hands_or_desk_realshot: true,
      avoid_acid: false,
      hard_rules: [],
    },
    boundary_check_note: b.guardrails?.blogger_boundary_check || '',
    vbs_v3: b.vbs_v3 || { total: 0, E: 0, H: 0, S: 0, I: 0, P: 0, M: 0 },
    ad_risk: {
      level: b.ad_risk_level || 'clean',
      score: Number.isFinite(b.ad_risk_score) ? b.ad_risk_score : 0,
      reasons: Array.isArray(b.ad_risk_reasons) ? b.ad_risk_reasons : [],
      requires_manual_review: Boolean(b.requires_manual_review),
    },
    ad_risk_level: b.ad_risk_level || 'clean',
    ad_risk_score: Number.isFinite(b.ad_risk_score) ? b.ad_risk_score : 0,
    ad_risk_reasons: Array.isArray(b.ad_risk_reasons) ? b.ad_risk_reasons : [],
    query_evidence: b.query_evidence || {},
    history_dedup_check: b.history_dedup_check || {},
    target_gates: b.target_gates || {},
    evidence_refs: Array.isArray(b.evidence_refs) ? b.evidence_refs : [],
  };
}

export function mapLegacyTemplateToArchetype(tpl, b = {}) {
  const code = String(tpl || '').toUpperCase().trim();
  const title0 = `${b.search_core_query || ''} ${(b.title_directions || [])[0] || ''}`;
  if (code === 'T7') return 'dual_sku_pk';
  if (code === 'T5' || code === 'T2') return 'ingredient_decision_guide';
  if (code === 'T8' || code === 'V3') return 'pain_qa_diagnosis';
  if (code === 'T3') return 'curated_rank_list';
  if (code === 'T4' || code === 'T9') return 'routine_step_tutorial';
  if (code === 'V1' || code === 'V2') return 'myth_bust_correction';
  if (/新版|旧版|改版|真假|批次|停产/.test(title0)) return 'version_upgrade_audit';
  if (/vs|对比|横评|pk/i.test(title0)) return 'dual_sku_pk';
  if (code === 'T6' || code === 'T1') return 'single_sku_deep_review';
  return 'single_sku_deep_review';
}

export function mapLegacyArchetypeToGoal(archetype, mixBucket = '') {
  if (archetype === 'myth_bust_correction' || archetype === 'pain_qa_diagnosis' || /情绪|争议/.test(mixBucket)) {
    return 'comment_debate';
  }
  if (archetype === 'version_upgrade_audit' || mixBucket === '常青搜索') {
    return 'search_intent';
  }
  return 'save_utility';
}

export function mapLegacyTriggerToV3(oldTrigger, contentArchetype = 'single_sku_deep_review') {
  switch (oldTrigger) {
    case 'bottle_pk_or_grid':
      return 'compare_verdict';
    case 'qa_or_myth_bust':
      return contentArchetype === 'myth_bust_correction' ? 'fear_myth_bust' : 'pain_qa_empathy';
    case 'real_step_or_pain_demo':
      return 'habit_reversal';
    case 'pure_text_debate':
      return 'fear_myth_bust';
    case 'bottle_single_hero':
      return contentArchetype === 'curated_rank_list' ? 'list_shortcut' : 'single_product_verdict';
    default:
      return contentArchetype === 'dual_sku_pk'
        ? 'compare_verdict'
        : contentArchetype === 'myth_bust_correction'
          ? 'fear_myth_bust'
          : contentArchetype === 'pain_qa_diagnosis'
            ? 'pain_qa_empathy'
            : contentArchetype === 'curated_rank_list'
              ? 'list_shortcut'
              : 'single_product_verdict';
  }
}

export function findForbiddenKeysInBrief(b) {
  const found = [];
  if (!b || typeof b !== 'object' || Array.isArray(b)) return found;
  for (const k of FORBIDDEN_DOWNSTREAM_KEYS) {
    if (k in b) found.push(k);
  }
  if (b.topic_and_hook && typeof b.topic_and_hook === 'object') {
    for (const k of FORBIDDEN_DOWNSTREAM_KEYS) {
      if (k in b.topic_and_hook) found.push(`topic_and_hook.${k}`);
    }
    if (b.topic_and_hook.ctr_hook && typeof b.topic_and_hook.ctr_hook === 'object') {
      for (const k of FORBIDDEN_DOWNSTREAM_KEYS) {
        if (k in b.topic_and_hook.ctr_hook) found.push(`topic_and_hook.ctr_hook.${k}`);
      }
    }
  }
  if (b.product_and_ammo && typeof b.product_and_ammo === 'object') {
    for (const k of FORBIDDEN_DOWNSTREAM_KEYS) {
      if (k in b.product_and_ammo) found.push(`product_and_ammo.${k}`);
    }
  }
  return found;
}

export function detectLayoutLeakTexts(b) {
  const r = readBrief(b);
  if (!r) return [];
  const fields = [
    ['ctr_hook.core_hook', r.ctr_hook.core_hook],
    ['ctr_hook.sub_hook', r.ctr_hook.sub_hook],
    ['ctr_hook.source_hook_pattern', r.ctr_hook.source_hook_pattern],
    ['core_thesis', r.core_thesis],
    ...(r.ctr_hook.must_show_entities || []).map((e, i) => [`ctr_hook.must_show_entities[${i}]`, e]),
  ];
  const hits = [];
  for (const [label, val] of fields) {
    const m = String(val || '').match(RE_LAYOUT_LEAK);
    if (m) hits.push(`${label}:${m[0]}`);
  }
  return hits;
}

/**
 * Pure helper to convert a legacy v2 flat brief into a strict v3.0 5-block brief
 * (useful for unit tests and migration scripts; never fabricates downstream skin/template fields).
 */
export function convertLegacyV2BriefToV3(v2Brief, { bloggerMemories = [], cleanedSignals = null } = {}) {
  if (isV3Brief(v2Brief)) return v2Brief;
  const r = readBrief(v2Brief);
  const mem = (bloggerMemories || []).find((m) => m.blogger_id === r.blogger_id);
  const skus = cleanedSignals?.skus || [];
  const pSku = skus.find((s) => s.sku_id === r.primary_sku_id) || null;
  const constraints = mem?.activeHardConstraints || [];
  const noFace = Boolean(mem?.positioning_capsule?.no_face ?? constraints.some((c) => /不露脸/.test(c)));
  const homeOnly = Boolean(mem?.positioning_capsule?.home_only ?? constraints.some((c) => /不拍门店|仅居家/.test(c)));
  const avoidAcid = Boolean(mem?.positioning_capsule?.avoid_acid ?? false);
  const allowHandsOrDesk = !/不拍手|不拍桌面|禁止实拍/.test(constraints.join(' '));

  const secondarySkus = r.secondary_skus.map((sec) => {
    let skuId = sec.sku_id || null;
    if (!skuId && sec.name) {
      const hit = skus.find((s) => sec.name.includes(s.brand) && sec.name.includes(s.product_name.slice(0, 3)));
      if (hit && hit.sku_id !== r.primary_sku_id) skuId = hit.sku_id;
    }
    return {
      sku_id: skuId,
      name: sec.name,
      role: SECONDARY_SKU_ROLES.includes(sec.role) ? sec.role : 'direct_competitor',
    };
  });

  const stripLayoutAll = (s) => String(s || '').replace(new RegExp(RE_LAYOUT_LEAK.source, 'gi'), '').trim();
  const cleanSubHook = stripLayoutAll(r.ctr_hook.sub_hook);
  const cleanPattern = stripLayoutAll(r.ctr_hook.source_hook_pattern);
  const cleanThesis = stripLayoutAll(r.core_thesis);
  const entities = r.ctr_hook.must_show_entities
    .map(stripLayoutAll)
    .filter(Boolean);
  if (entities.length === 0 && r.primary_sku_name) entities.push(r.primary_sku_name);

  if ((r.content_archetype === 'dual_sku_pk' || r.ctr_hook.trigger_type === 'compare_verdict') && secondarySkus.length === 0) {
    const titleBlob = `${r.search_core_query} ${(r.title_directions || [])[0] || ''}`;
    secondarySkus.push({
      sku_id: null,
      name: /3%.*5%|5%.*3%/.test(titleBlob)
        ? `${r.primary_sku_name || '同品'}（5%进阶浓度版）`
        : `${r.primary_sku_name || r.search_core_query}（对照版）`,
      role: /3%.*5%|5%.*3%|新旧版|版本/.test(titleBlob) ? 'version_variant' : 'direct_competitor',
    });
  }

  return {
    schema_version: '3.0',
    topic_id: r.topic_id,
    production: {
      date: r.date,
      blogger_id: r.blogger_id,
      blogger_name: r.blogger_name,
      track_id: r.track_id || mem?.track_id || 'general_image_text',
      priority: ['P0', 'P1', 'P2'].includes(r.priority) ? r.priority : 'P1',
      slot_role: VALID_SLOT_ROLES.includes(r.slot_role) ? r.slot_role : 'positioning_anchor',
      vertical: r.vertical || 'skincare',
      format: r.format || 'image_text',
      commercial_mode: 'organic_only',
      effective_keywords: r.effective_keywords,
      dynamic_keywords_used: r.dynamic_keywords_used,
    },
    topic_and_hook: {
      content_archetype: r.content_archetype,
      interaction_goal: r.interaction_goal,
      mix_bucket: r.mix_bucket,
      viral_mechanism: r.viral_mechanism,
      search_core_query: r.search_core_query,
      core_angle: r.core_angle,
      angle_stance: r.angle_stance,
      core_thesis: cleanThesis,
      persona_fit_reason: r.persona_fit_reason,
      title_directions: r.title_directions,
      ctr_hook: {
        trigger_type: r.ctr_hook.trigger_type,
        core_hook: stripLayoutAll(r.ctr_hook.core_hook),
        sub_hook: cleanSubHook,
        must_show_entities: entities.slice(0, 4),
        no_face_adapted: Boolean(r.ctr_hook.no_face_adapted),
        source_hook_pattern: cleanPattern,
      },
    },
    product_and_ammo: {
      primary_sku: {
        sku_id: r.primary_sku_id || 'general_skincare',
        name: pSku ? `${pSku.brand} ${pSku.product_name}` : (r.primary_sku_name || '综合护肤话题'),
        brand: pSku?.brand || '',
        category: pSku?.category || '',
        price_tier: pSku?.price_tier || '',
      },
      secondary_skus: secondarySkus,
      ammo_pack: {
        verified_pain_points: Array.isArray(r.ammo_pack?.verified_pain_points) ? r.ammo_pack.verified_pain_points : [],
        version_controversy: Array.isArray(r.ammo_pack?.version_controversy) ? r.ammo_pack.version_controversy : [],
        real_reader_questions: Array.isArray(r.ammo_pack?.real_reader_questions) ? r.ammo_pack.real_reader_questions : [],
        benchmark_refs: (Array.isArray(r.ammo_pack?.benchmark_refs) ? r.ammo_pack.benchmark_refs : [])
          .filter((ref) => ref && typeof ref === 'object')
          .map((ref) => ({
            ev_id: String(ref.ev_id || ''),
            title: String(ref.title || ''),
            note_url: typeof ref.note_url === 'string' ? ref.note_url : '',
            likes: typeof ref.likes === 'number' && Number.isFinite(ref.likes) ? ref.likes : null,
            slr: typeof ref.slr === 'number' && Number.isFinite(ref.slr) ? ref.slr : null,
            why_ref: String(ref.why_ref || ''),
          })),
      },
    },
    boundaries: {
      compliance_notes: r.compliance_notes || '禁写医疗根治/绝对化用语；仅陈述真实肤感、成分机理与适用人群。',
      shooting_boundaries: {
        no_face: noFace,
        home_only: homeOnly,
        allow_hands_or_desk_realshot: allowHandsOrDesk,
        avoid_acid: avoidAcid,
        hard_rules: [...constraints],
      },
      boundary_check_note: r.boundary_check_note || '已核验物理拍摄红线与合规边界',
    },
    audit_meta: {
      vbs_v3: r.vbs_v3,
      ad_risk: r.ad_risk,
      query_evidence: r.query_evidence,
      history_dedup_check: r.history_dedup_check,
      target_gates: r.target_gates,
      evidence_refs: r.evidence_refs,
    },
  };
}
