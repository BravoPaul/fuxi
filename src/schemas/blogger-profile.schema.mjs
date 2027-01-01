import {
  ALLOWED_ACCOUNT_TIERS,
  ALLOWED_FACE_MODES,
  ALLOWED_GROUP_KINDS,
  ALLOWED_NATIVE_SKIN_TYPES,
  ALLOWED_TRACK_IDS,
  dedupKeywords,
} from './shared-profile-snapshot.schema.mjs';

const REQUIRED_KEYS = [
  'blogger_id',
  'name',
  'org_name',
  'vertical',
  'format',
  'archetype',
  'positioning',
  'content_pillars',
  'preferred_templates',
  'hard_boundaries',
  'organic_only',
  'metrics_baseline',
  'source_meta',
];

const VALID_ARCHETYPES = new Set(['B1', 'B2', 'B3', 'B4', 'B5', 'B6']);
const VALID_TEMPLATES = new Set(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
const VALID_TRACKS = new Set(ALLOWED_TRACK_IDS);
const VALID_GROUP_KINDS = new Set(ALLOWED_GROUP_KINDS);
const VALID_FACE_MODES = new Set(ALLOWED_FACE_MODES);
const VALID_TIERS = new Set(ALLOWED_ACCOUNT_TIERS);
const VALID_SKINS = new Set(ALLOWED_NATIVE_SKIN_TYPES);

export function validateBloggerProfile(profile) {
  const errors = [];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return { ok: false, errors: ['profile must be a non-null object'] };
  }
  for (const key of REQUIRED_KEYS) {
    if (profile[key] === undefined || profile[key] === null) {
      errors.push(`missing required field: ${key}`);
    }
  }
  if (profile.blogger_id && typeof profile.blogger_id !== 'string') {
    errors.push('blogger_id must be a string');
  }
  if (profile.archetype && !VALID_ARCHETYPES.has(profile.archetype)) {
    errors.push(`invalid archetype: ${profile.archetype}`);
  }
  if (!Array.isArray(profile.content_pillars)) {
    errors.push('content_pillars must be an array');
  }
  if (!Array.isArray(profile.preferred_templates)) {
    errors.push('preferred_templates must be an array');
  } else {
    for (const t of profile.preferred_templates) {
      if (!VALID_TEMPLATES.has(t)) errors.push(`invalid preferred_template: ${t}`);
    }
  }
  if (!Array.isArray(profile.hard_boundaries)) {
    errors.push('hard_boundaries must be an array');
  }
  if (typeof profile.organic_only !== 'boolean') {
    errors.push('organic_only must be a boolean');
  }
  if (!profile.metrics_baseline || typeof profile.metrics_baseline !== 'object') {
    errors.push('metrics_baseline must be an object');
  }

  // Optional Stage 0 shared profile fields validation
  if (profile.track_id !== undefined && !VALID_TRACKS.has(profile.track_id)) {
    errors.push(`invalid track_id: ${profile.track_id}`);
  }
  if (profile.group_kind !== undefined && !VALID_GROUP_KINDS.has(profile.group_kind)) {
    errors.push(`invalid group_kind: ${profile.group_kind}`);
  }
  if (profile.face_mode !== undefined && !VALID_FACE_MODES.has(profile.face_mode)) {
    errors.push(`invalid face_mode: ${profile.face_mode}`);
  }
  if (profile.account_tier !== undefined && !VALID_TIERS.has(profile.account_tier)) {
    errors.push(`invalid account_tier: ${profile.account_tier}`);
  }
  if (profile.group_public_keywords !== undefined && profile.account_unique_keywords !== undefined && profile.effective_keywords !== undefined) {
    const expected = dedupKeywords([...(profile.group_public_keywords || []), ...(profile.account_unique_keywords || [])]);
    const actual = dedupKeywords(profile.effective_keywords || []);
    if (expected.length !== actual.length || expected.some((k, i) => k.toLowerCase() !== actual[i].toLowerCase())) {
      errors.push('effective_keywords does not match dedup(group_public_keywords ∪ account_unique_keywords)');
    }
  }
  if (profile.locked_skins !== undefined) {
    if (!Array.isArray(profile.locked_skins)) {
      errors.push('locked_skins must be an array');
    } else {
      for (const sk of profile.locked_skins) {
        if (!sk || typeof sk !== 'object' || !VALID_SKINS.has(sk.native_skin_type)) {
          errors.push(`invalid locked_skins.native_skin_type: ${sk?.native_skin_type}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
