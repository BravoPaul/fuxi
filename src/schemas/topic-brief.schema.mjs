import { ALLOWED_TRACK_IDS } from './shared-profile-snapshot.schema.mjs';

const REQUIRED_KEYS = [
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

const STAGE0_REQUIRED_KEYS = [
  'track_id',
  'priority',
  'effective_keywords',
  'asset_completeness',
  'ad_risk_level',
];

const VALID_BUCKETS = new Set(['爆款翻拍洗稿', '情绪冲突爆击', '常青搜索', '爆品横评避雷', '季节热词飙升', '争议问诊讨论']);
const VALID_TEMPLATES = new Set(['V1', 'V2', 'V3', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
const VALID_TRACKS = new Set(ALLOWED_TRACK_IDS);
const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2']);
const VALID_ASSET_STATUS = new Set(['complete', 'partial', 'missing']);
const VALID_AD_RISK_LEVELS = new Set(['clean', 'gray_zone', 'hard_ad_rejected']);

export function validateTopicBriefShape(brief, { requireStage0Fields = false } = {}) {
  const errors = [];
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) {
    return { ok: false, errors: ['brief must be an object'] };
  }
  for (const key of REQUIRED_KEYS) {
    if (brief[key] === undefined || brief[key] === null) {
      errors.push(`missing required field: ${key}`);
    }
  }
  if (requireStage0Fields) {
    for (const key of STAGE0_REQUIRED_KEYS) {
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
      if (!Array.isArray(brief.ammo_pack[k])) {
        errors.push(`ammo_pack.${k} must be an array`);
      }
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

  // Stage 0 field validations (enforced whenever present or when requireStage0Fields=true)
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

  return { ok: errors.length === 0, errors };
}
