import {
  ALLOWED_TRACK_IDS,
  LEGACY_TRACK_IDS,
} from './shared-profile-snapshot.schema.mjs';
import {
  CONTENT_ARCHETYPES,
  INTERACTION_GOALS,
  CTR_TRIGGER_TYPES,
  SECONDARY_SKU_ROLES,
  VALID_SLOT_ROLES,
  VALID_MIX_BUCKETS,
  RE_LAYOUT_LEAK,
  isV3Brief,
  findForbiddenKeysInBrief,
} from '../lib/brief-accessors.mjs';

const LEGACY_REQUIRED_KEYS = [
  'topic_id',
  'date',
  'blogger_id',
  'blogger_name',
  'vertical',
  'format',
  'commercial_mode',
  'persona_fit_reason',
  'history_dedup_check',
  'mix_bucket',
  'viral_mechanism',
  'search_core_query',
  'query_evidence',
  'primary_sku_id',
  'primary_sku_name',
  'secondary_skus',
  'angle_stance',
  'core_angle',
  'title_directions',
  'cover_hook_directions',
  'recommended_template',
  'core_thesis',
  'ammo_pack',
  'evidence_refs',
  'guardrails',
  'vbs_v3',
  'target_gates',
];

const LEGACY_STAGE0_REQUIRED_KEYS = [
  'track_id',
  'priority',
  'effective_keywords',
  'asset_completeness',
  'ad_risk_level',
];

const VALID_BUCKETS = new Set(VALID_MIX_BUCKETS);
const VALID_TEMPLATES = new Set(['V1', 'V2', 'V3', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
const VALID_TRACKS = new Set(ALLOWED_TRACK_IDS);
const VALID_TRACKS_WITH_LEGACY = new Set([...ALLOWED_TRACK_IDS, ...LEGACY_TRACK_IDS]);
const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2']);
const VALID_ASSET_STATUS = new Set(['complete', 'partial', 'missing']);
const VALID_AD_RISK_LEVELS = new Set(['clean', 'gray_zone', 'hard_ad_rejected']);
const VALID_SLOT_ROLE_SET = new Set(VALID_SLOT_ROLES);
const VALID_LEGACY_CTR_TRIGGERS = new Set(['bottle_single_hero', 'bottle_pk_or_grid', 'qa_or_myth_bust', 'real_step_or_pain_demo', 'pure_text_debate']);
const VALID_ARCHETYPE_SET = new Set(CONTENT_ARCHETYPES);
const VALID_GOAL_SET = new Set(INTERACTION_GOALS);
const VALID_V3_CTR_TRIGGERS = new Set(CTR_TRIGGER_TYPES);
const VALID_SECONDARY_ROLE_SET = new Set(SECONDARY_SKU_ROLES);

function isNonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function validateV3BriefShape(brief, { allowLegacyTracks = false } = {}) {
  const trackSet = allowLegacyTracks ? VALID_TRACKS_WITH_LEGACY : VALID_TRACKS;
  const errors = [];
  if (brief.schema_version !== '3.0') {
    errors.push(`schema_version must be "3.0", got ${JSON.stringify(brief.schema_version)}`);
  }
  if (!isNonEmptyStr(brief.topic_id)) {
    errors.push('missing required field: topic_id');
  }

  // Strictly reject any downstream skin / template / asset / copy leakage
  const forbidden = findForbiddenKeysInBrief(brief);
  for (const fk of forbidden) {
    errors.push(`forbidden cross-boundary field present: ${fk}`);
  }

  // ① production
  const prod = brief.production;
  if (!prod || typeof prod !== 'object' || Array.isArray(prod)) {
    errors.push('missing required block: production');
  } else {
    for (const k of ['date', 'blogger_id', 'blogger_name', 'vertical', 'format', 'commercial_mode']) {
      if (!isNonEmptyStr(prod[k])) errors.push(`production.${k} must be a non-empty string`);
    }
    if (!trackSet.has(prod.track_id)) errors.push(`invalid production.track_id: ${prod.track_id}`);
    if (!VALID_PRIORITIES.has(prod.priority)) errors.push(`invalid production.priority: ${prod.priority}`);
    if (!VALID_SLOT_ROLE_SET.has(prod.slot_role)) errors.push(`invalid production.slot_role: ${prod.slot_role}`);
    if (!Array.isArray(prod.effective_keywords) || !prod.effective_keywords.every(isNonEmptyStr)) {
      errors.push('production.effective_keywords must be an array of non-empty strings');
    } else if (prod.effective_keywords.length > 6) {
      errors.push(`production.effective_keywords must contain 0-6 items, got ${prod.effective_keywords.length}`);
    }
    if (!Array.isArray(prod.dynamic_keywords_used) || !prod.dynamic_keywords_used.every((k) => typeof k === 'string')) {
      errors.push('production.dynamic_keywords_used must be an array of strings');
    }
  }

  // ② topic_and_hook
  const th = brief.topic_and_hook;
  if (!th || typeof th !== 'object' || Array.isArray(th)) {
    errors.push('missing required block: topic_and_hook');
  } else {
    if (!VALID_ARCHETYPE_SET.has(th.content_archetype)) errors.push(`invalid topic_and_hook.content_archetype: ${th.content_archetype}`);
    if (!VALID_GOAL_SET.has(th.interaction_goal)) errors.push(`invalid topic_and_hook.interaction_goal: ${th.interaction_goal}`);
    if (!VALID_BUCKETS.has(th.mix_bucket)) errors.push(`invalid topic_and_hook.mix_bucket: ${th.mix_bucket}`);
    for (const k of ['viral_mechanism', 'search_core_query', 'core_angle', 'angle_stance', 'core_thesis', 'persona_fit_reason']) {
      if (!isNonEmptyStr(th[k])) errors.push(`topic_and_hook.${k} must be a non-empty string`);
    }
    if (!Array.isArray(th.title_directions) || th.title_directions.length < 2 || th.title_directions.length > 3 || !th.title_directions.every(isNonEmptyStr)) {
      errors.push('topic_and_hook.title_directions must have 2-3 non-empty strings');
    }
    const ch = th.ctr_hook;
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) {
      errors.push('missing required object: topic_and_hook.ctr_hook');
    } else {
      if (!VALID_V3_CTR_TRIGGERS.has(ch.trigger_type)) errors.push(`invalid ctr_hook.trigger_type: ${ch.trigger_type}`);
      if (!isNonEmptyStr(ch.core_hook)) errors.push('ctr_hook.core_hook must be a non-empty string');
      if (typeof ch.sub_hook !== 'string') errors.push('ctr_hook.sub_hook must be a string');
      if (typeof ch.source_hook_pattern !== 'string') errors.push('ctr_hook.source_hook_pattern must be a string');
      if (typeof ch.no_face_adapted !== 'boolean') errors.push('ctr_hook.no_face_adapted must be a boolean');
      if (!Array.isArray(ch.must_show_entities) || ch.must_show_entities.length < 1 || ch.must_show_entities.length > 5 || !ch.must_show_entities.every(isNonEmptyStr)) {
        errors.push('ctr_hook.must_show_entities must have 1-5 non-empty strings');
      } else {
        for (const ent of ch.must_show_entities) {
          if (RE_LAYOUT_LEAK.test(ent)) {
            errors.push(`ctr_hook.must_show_entities contains layout/skin term: ${ent}`);
          }
        }
      }
      if (ch.core_hook && RE_LAYOUT_LEAK.test(ch.core_hook)) {
        errors.push(`ctr_hook.core_hook contains layout/skin term: ${ch.core_hook}`);
      }
      if (ch.sub_hook && RE_LAYOUT_LEAK.test(ch.sub_hook)) {
        errors.push(`ctr_hook.sub_hook contains layout/skin term: ${ch.sub_hook}`);
      }
      if (ch.source_hook_pattern && RE_LAYOUT_LEAK.test(ch.source_hook_pattern)) {
        errors.push(`ctr_hook.source_hook_pattern contains layout/skin term: ${ch.source_hook_pattern}`);
      }
    }
  }

  // ③ product_and_ammo
  const pa = brief.product_and_ammo;
  if (!pa || typeof pa !== 'object' || Array.isArray(pa)) {
    errors.push('missing required block: product_and_ammo');
  } else {
    const ps = pa.primary_sku;
    if (!ps || typeof ps !== 'object' || Array.isArray(ps)) {
      errors.push('missing required object: product_and_ammo.primary_sku');
    } else {
      if (!isNonEmptyStr(ps.sku_id)) errors.push('product_and_ammo.primary_sku.sku_id must be a non-empty string');
      if (!isNonEmptyStr(ps.name)) errors.push('product_and_ammo.primary_sku.name must be a non-empty string');
      for (const k of ['brand', 'category', 'price_tier']) {
        if (typeof ps[k] !== 'string') errors.push(`product_and_ammo.primary_sku.${k} must be a string`);
      }
    }
    if (!Array.isArray(pa.secondary_skus)) {
      errors.push('product_and_ammo.secondary_skus must be an array');
    } else {
      pa.secondary_skus.forEach((sec, i) => {
        if (!sec || typeof sec !== 'object' || Array.isArray(sec)) {
          errors.push(`product_and_ammo.secondary_skus[${i}] must be an object { sku_id, name, role }`);
          return;
        }
        if (sec.sku_id !== null && sec.sku_id !== undefined && typeof sec.sku_id !== 'string') {
          errors.push(`product_and_ammo.secondary_skus[${i}].sku_id must be a string or null`);
        }
        if (!isNonEmptyStr(sec.name)) {
          errors.push(`product_and_ammo.secondary_skus[${i}].name must be a non-empty string`);
        }
        if (!VALID_SECONDARY_ROLE_SET.has(sec.role)) {
          errors.push(`invalid product_and_ammo.secondary_skus[${i}].role: ${sec.role}`);
        }
      });
      const isPk = th?.content_archetype === 'dual_sku_pk' || th?.ctr_hook?.trigger_type === 'compare_verdict';
      if (isPk && pa.secondary_skus.length < 1) {
        errors.push('dual_sku_pk / compare_verdict topic must include >=1 structured secondary_skus item');
      }
    }
    if (!pa.ammo_pack || typeof pa.ammo_pack !== 'object' || Array.isArray(pa.ammo_pack)) {
      errors.push('product_and_ammo.ammo_pack must be an object');
    } else {
      for (const k of ['verified_pain_points', 'version_controversy', 'real_reader_questions', 'benchmark_refs']) {
        if (!Array.isArray(pa.ammo_pack[k])) errors.push(`product_and_ammo.ammo_pack.${k} must be an array`);
      }
      if (Array.isArray(pa.ammo_pack.benchmark_refs)) {
        pa.ammo_pack.benchmark_refs.forEach((ref, i) => {
          if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
            errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}] must be an object`);
            return;
          }
          if (typeof ref.ev_id !== 'string') errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].ev_id must be a string`);
          if (typeof ref.title !== 'string') errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].title must be a string`);
          if (typeof ref.note_url !== 'string') errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].note_url must be a string`);
          if (ref.likes !== null && (typeof ref.likes !== 'number' || !Number.isFinite(ref.likes))) {
            errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].likes must be number or null`);
          }
          if (ref.slr !== null && (typeof ref.slr !== 'number' || !Number.isFinite(ref.slr))) {
            errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].slr must be number or null`);
          }
          if (typeof ref.why_ref !== 'string') errors.push(`product_and_ammo.ammo_pack.benchmark_refs[${i}].why_ref must be a string`);
        });
      }
    }
  }

  // ④ boundaries
  const bd = brief.boundaries;
  if (!bd || typeof bd !== 'object' || Array.isArray(bd)) {
    errors.push('missing required block: boundaries');
  } else {
    if (!isNonEmptyStr(bd.compliance_notes)) errors.push('boundaries.compliance_notes must be a non-empty string');
    if (!isNonEmptyStr(bd.boundary_check_note)) errors.push('boundaries.boundary_check_note must be a non-empty string');
    const sb = bd.shooting_boundaries;
    if (!sb || typeof sb !== 'object' || Array.isArray(sb)) {
      errors.push('missing required object: boundaries.shooting_boundaries');
    } else {
      for (const k of ['no_face', 'home_only', 'allow_hands_or_desk_realshot', 'avoid_acid']) {
        if (typeof sb[k] !== 'boolean') errors.push(`boundaries.shooting_boundaries.${k} must be a boolean`);
      }
      if (!Array.isArray(sb.hard_rules) || !sb.hard_rules.every((r) => typeof r === 'string')) {
        errors.push('boundaries.shooting_boundaries.hard_rules must be an array of strings');
      }
    }
  }

  // ⑤ audit_meta
  const am = brief.audit_meta;
  if (!am || typeof am !== 'object' || Array.isArray(am)) {
    errors.push('missing required block: audit_meta');
  } else {
    if (!am.vbs_v3 || typeof am.vbs_v3 !== 'object') {
      errors.push('audit_meta.vbs_v3 must be an object');
    } else {
      for (const k of ['total', 'E', 'H', 'S', 'I', 'P', 'M']) {
        if (typeof am.vbs_v3[k] !== 'number' || !Number.isFinite(am.vbs_v3[k])) {
          errors.push(`audit_meta.vbs_v3.${k} must be a finite number`);
        }
      }
    }
    if (!am.ad_risk || typeof am.ad_risk !== 'object') {
      errors.push('audit_meta.ad_risk must be an object');
    } else {
      if (!VALID_AD_RISK_LEVELS.has(am.ad_risk.level)) errors.push(`invalid audit_meta.ad_risk.level: ${am.ad_risk.level}`);
      if (typeof am.ad_risk.score !== 'number' || !Number.isFinite(am.ad_risk.score)) {
        errors.push('audit_meta.ad_risk.score must be a finite number');
      }
      if (!Array.isArray(am.ad_risk.reasons)) errors.push('audit_meta.ad_risk.reasons must be an array');
      if (typeof am.ad_risk.requires_manual_review !== 'boolean') {
        errors.push('audit_meta.ad_risk.requires_manual_review must be a boolean');
      }
    }
    if (!am.query_evidence || typeof am.query_evidence !== 'object' || Array.isArray(am.query_evidence)) {
      errors.push('audit_meta.query_evidence must be an object');
    } else {
      const qe = am.query_evidence;
      if (typeof qe.source !== 'string') errors.push('audit_meta.query_evidence.source must be a string');
      if (typeof qe.supply_band !== 'string') errors.push('audit_meta.query_evidence.supply_band must be a string');
      for (const k of ['search_note_count_30d', 'top1_likes', 'top1_slr', 'top5_median_slr', 'paid_rate_top5']) {
        if (qe[k] !== null && (typeof qe[k] !== 'number' || !Number.isFinite(qe[k]))) {
          errors.push(`audit_meta.query_evidence.${k} must be number or null`);
        }
      }
      if (qe.lowfan_hit_500 !== null && typeof qe.lowfan_hit_500 !== 'boolean') {
        errors.push('audit_meta.query_evidence.lowfan_hit_500 must be boolean or null');
      }
    }
    if (!am.history_dedup_check || typeof am.history_dedup_check !== 'object') {
      errors.push('audit_meta.history_dedup_check must be an object');
    }
    if (!am.target_gates || !am.target_gates.likes_target || !am.target_gates.wcm_gate || !am.target_gates.slr_or_comment_gate) {
      errors.push('audit_meta.target_gates requires likes_target, wcm_gate, and slr_or_comment_gate');
    }
    if (!Array.isArray(am.evidence_refs) || am.evidence_refs.length === 0) {
      errors.push('audit_meta.evidence_refs must be a non-empty array');
    }
  }

  return { ok: errors.length === 0, errors };
}

function validateLegacyV2BriefShape(brief, { requireStage0Fields = false } = {}) {
  const errors = [];
  for (const key of LEGACY_REQUIRED_KEYS) {
    if (brief[key] === undefined || brief[key] === null) {
      errors.push(`missing required field: ${key}`);
    }
  }
  if (requireStage0Fields) {
    for (const key of LEGACY_STAGE0_REQUIRED_KEYS) {
      if (brief[key] === undefined || brief[key] === null) {
        errors.push(`missing Stage 0 required field: ${key}`);
      }
    }
  }
  if (brief.mix_bucket && !VALID_BUCKETS.has(brief.mix_bucket)) {
    errors.push(`invalid mix_bucket: ${brief.mix_bucket}`);
  }
  if (brief.recommended_template && !VALID_TEMPLATES.has(brief.recommended_template)) {
    errors.push(`invalid recommended_template: ${brief.recommended_template}`);
  }
  if (!Array.isArray(brief.title_directions) || brief.title_directions.length < 2 || brief.title_directions.length > 3) {
    errors.push('title_directions must have 2-3 items');
  }
  if (!Array.isArray(brief.cover_hook_directions) || brief.cover_hook_directions.length < 1 || brief.cover_hook_directions.length > 2) {
    errors.push('cover_hook_directions must have 1-2 items');
  }
  if (!Array.isArray(brief.secondary_skus)) {
    errors.push('secondary_skus must be an array');
  }
  if (!Array.isArray(brief.evidence_refs) || brief.evidence_refs.length === 0) {
    errors.push('evidence_refs must be a non-empty array');
  }
  if (!brief.history_dedup_check || typeof brief.history_dedup_check !== 'object') {
    errors.push('history_dedup_check must be an object');
  }
  if (!brief.ammo_pack || typeof brief.ammo_pack !== 'object') {
    errors.push('ammo_pack must be an object');
  } else {
    for (const k of ['verified_pain_points', 'version_controversy', 'real_reader_questions', 'benchmark_refs']) {
      if (!Array.isArray(brief.ammo_pack[k])) errors.push(`ammo_pack.${k} must be an array`);
    }
  }
  if (!brief.guardrails || typeof brief.guardrails !== 'object') {
    errors.push('guardrails must be an object');
  } else if (!brief.guardrails.compliance_notes || !brief.guardrails.blogger_boundary_check) {
    errors.push('guardrails requires compliance_notes and blogger_boundary_check');
  }
  if (!brief.vbs_v3 || typeof brief.vbs_v3 !== 'object') {
    errors.push('vbs_v3 must be an object');
  } else {
    for (const k of ['total', 'E', 'H', 'S', 'I', 'P', 'M']) {
      if (typeof brief.vbs_v3[k] !== 'number' || !Number.isFinite(brief.vbs_v3[k])) {
        errors.push(`vbs_v3.${k} must be a finite number`);
      }
    }
  }
  if (!brief.target_gates || !brief.target_gates.likes_target || !brief.target_gates.wcm_gate || !brief.target_gates.slr_or_comment_gate) {
    errors.push('target_gates requires likes_target, wcm_gate, and slr_or_comment_gate');
  }
  if (brief.track_id !== undefined && brief.track_id !== null && !VALID_TRACKS.has(brief.track_id)) {
    errors.push(`invalid track_id: ${brief.track_id}`);
  }
  if (brief.priority !== undefined && brief.priority !== null && !VALID_PRIORITIES.has(brief.priority)) {
    errors.push(`invalid priority: ${brief.priority}`);
  }
  if (brief.effective_keywords !== undefined && brief.effective_keywords !== null) {
    if (!Array.isArray(brief.effective_keywords) || !brief.effective_keywords.every((k) => typeof k === 'string' && k.trim().length > 0)) {
      errors.push('effective_keywords must be an array of non-empty strings');
    } else if (requireStage0Fields && brief.effective_keywords.length > 6) {
      errors.push(`Stage 0 effective_keywords must contain 0-6 deduped keywords, got ${brief.effective_keywords.length}`);
    }
  }
  if (brief.asset_completeness !== undefined && brief.asset_completeness !== null && !VALID_ASSET_STATUS.has(brief.asset_completeness)) {
    errors.push(`invalid asset_completeness: ${brief.asset_completeness}`);
  }
  if (brief.ad_risk_level !== undefined && brief.ad_risk_level !== null && !VALID_AD_RISK_LEVELS.has(brief.ad_risk_level)) {
    errors.push(`invalid ad_risk_level: ${brief.ad_risk_level}`);
  }
  if (brief.ad_risk_score !== undefined && brief.ad_risk_score !== null && (typeof brief.ad_risk_score !== 'number' || !Number.isFinite(brief.ad_risk_score))) {
    errors.push('ad_risk_score must be a finite number');
  }
  if (brief.ad_risk_reasons !== undefined && brief.ad_risk_reasons !== null && !Array.isArray(brief.ad_risk_reasons)) {
    errors.push('ad_risk_reasons must be an array');
  }
  if (brief.topic_slot_role !== undefined && brief.topic_slot_role !== null && !VALID_SLOT_ROLE_SET.has(brief.topic_slot_role)) {
    errors.push(`invalid topic_slot_role: ${brief.topic_slot_role}`);
  }
  if (brief.ctr_trigger_type !== undefined && brief.ctr_trigger_type !== null && !VALID_LEGACY_CTR_TRIGGERS.has(brief.ctr_trigger_type)) {
    errors.push(`invalid ctr_trigger_type: ${brief.ctr_trigger_type}`);
  }
  if (brief.cover_ctr_hook !== undefined && brief.cover_ctr_hook !== null) {
    if (typeof brief.cover_ctr_hook !== 'object' || Array.isArray(brief.cover_ctr_hook)) {
      errors.push('cover_ctr_hook must be an object');
    } else {
      if (typeof brief.cover_ctr_hook.headline !== 'string' || !brief.cover_ctr_hook.headline.trim()) {
        errors.push('cover_ctr_hook.headline must be a non-empty string');
      }
      if (typeof brief.cover_ctr_hook.translation_applied !== 'boolean') {
        errors.push('cover_ctr_hook.translation_applied must be a boolean');
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateTopicBriefShape(brief, { requireStage0Fields = false, allowLegacyV2 = false, allowLegacyTracks = false } = {}) {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) {
    return { ok: false, errors: ['brief must be an object'] };
  }
  if (isV3Brief(brief)) {
    return validateV3BriefShape(brief, { allowLegacyTracks });
  }
  if (allowLegacyV2) {
    return validateLegacyV2BriefShape(brief, { requireStage0Fields });
  }
  return validateV3BriefShape(brief, { allowLegacyTracks });
}
