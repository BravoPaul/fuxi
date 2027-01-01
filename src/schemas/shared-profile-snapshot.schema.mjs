export const SHARED_SNAPSHOT_SCHEMA_VERSION = '2.2.0';

export const ALLOWED_GROUP_KINDS = ['general', 'specific'];
export const ALLOWED_FACE_MODES = ['face', 'no_face', 'any'];

export const ALLOWED_TRACK_IDS = [
  'general_image_text',
  'general_face_shot',
  'oily_acne',
  'rosacea',
  'dry_skin',
];

export const LEGACY_TRACK_IDS = [
  'ingredient_nerd',
  'antiaging',
  'luxury_skincare',
  'fat_loss',
  'wellness_internal',
];

export const ALLOWED_TRACK_STATUSES = ['active', 'reserved'];

export const ALLOWED_ACCOUNT_TIERS = ['L1_REAL_OLD_ACCOUNT', 'L2_TEST_POOL'];

export const ALLOWED_NATIVE_SKIN_TYPES = [
  'real_photo_minimal',
  'light_bottle_hero',
  'minimal_white_table',
  'single_image_short',
];

const GROUP_KIND_SET = new Set(ALLOWED_GROUP_KINDS);
const FACE_MODE_SET = new Set(ALLOWED_FACE_MODES);
const TRACK_ID_SET = new Set(ALLOWED_TRACK_IDS);
const TRACK_STATUS_SET = new Set(ALLOWED_TRACK_STATUSES);
const ACCOUNT_TIER_SET = new Set(ALLOWED_ACCOUNT_TIERS);
const NATIVE_SKIN_SET = new Set(ALLOWED_NATIVE_SKIN_TYPES);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function dedupKeywords(list = []) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const k = String(raw ?? '').trim();
    if (!k) continue;
    const norm = k.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(k);
  }
  return out;
}

function isValidIsoTimestamp(v) {
  if (typeof v !== 'string' || !v.trim()) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms);
}

function isNonEmptyStringArray(arr) {
  return Array.isArray(arr) && arr.every((x) => typeof x === 'string' && x.trim().length > 0);
}

export function validateSharedProfileSnapshot(snapshot) {
  const errors = [];
  const warnings = [];

  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { ok: false, errors: ['snapshot must be a non-null JSON object'], warnings, summary: null };
  }

  if (snapshot.schema_version !== SHARED_SNAPSHOT_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${SHARED_SNAPSHOT_SCHEMA_VERSION}", got "${snapshot.schema_version}"`);
  }
  if (!isValidIsoTimestamp(snapshot.exported_at)) {
    errors.push(`exported_at must be a valid ISO-8601 timestamp, got "${snapshot.exported_at}"`);
  }
  if (snapshot.source !== 'showme') {
    errors.push(`source must be "showme", got "${snapshot.source}"`);
  }
  if (typeof snapshot.org_id !== 'string' || !snapshot.org_id.trim()) {
    errors.push('org_id must be a non-empty string');
  }

  // Validate track_groups
  const trackMap = new Map();
  if (!Array.isArray(snapshot.track_groups) || snapshot.track_groups.length === 0) {
    errors.push('track_groups must be a non-empty array');
  } else {
    for (let i = 0; i < snapshot.track_groups.length; i++) {
      const g = snapshot.track_groups[i];
      const prefix = `track_groups[${i}]`;
      if (!g || typeof g !== 'object' || Array.isArray(g)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }
      if (typeof g.track_id !== 'string' || !g.track_id.trim()) {
        errors.push(`${prefix}.track_id must be a non-empty string`);
      } else {
        if (!TRACK_ID_SET.has(g.track_id)) {
          errors.push(`${prefix}.track_id "${g.track_id}" is not in allowed account groups: ${ALLOWED_TRACK_IDS.join(', ')}`);
        }
        if (trackMap.has(g.track_id)) {
          errors.push(`${prefix}.track_id "${g.track_id}" is duplicated`);
        } else {
          trackMap.set(g.track_id, g);
        }
      }
      if (!GROUP_KIND_SET.has(g.group_kind)) {
        errors.push(`${prefix}.group_kind must be one of ${ALLOWED_GROUP_KINDS.join(' | ')}, got "${g.group_kind}"`);
      }
      if (!FACE_MODE_SET.has(g.face_mode)) {
        errors.push(`${prefix}.face_mode must be one of ${ALLOWED_FACE_MODES.join(' | ')}, got "${g.face_mode}"`);
      }
      if (typeof g.name !== 'string' || !g.name.trim()) {
        errors.push(`${prefix}.name must be a non-empty string`);
      }
      if (!isNonEmptyStringArray(g.group_public_keywords) || g.group_public_keywords.length > 3 || dedupKeywords(g.group_public_keywords).length !== g.group_public_keywords.length) {
        errors.push(`${prefix}.group_public_keywords must contain 0-3 unique non-empty keywords`);
      }
      if (typeof g.compliance_profile !== 'string' || !g.compliance_profile.trim()) {
        errors.push(`${prefix}.compliance_profile must be a non-empty string`);
      }
      if (!TRACK_STATUS_SET.has(g.status)) {
        errors.push(`${prefix}.status must be "active" or "reserved", got "${g.status}"`);
      }
    }
  }

  // Validate account_profiles
  const accountIds = new Set();
  const bloggerIds = new Set();
  if (!Array.isArray(snapshot.account_profiles)) {
    errors.push('account_profiles must be an array');
  } else {
    for (let i = 0; i < snapshot.account_profiles.length; i++) {
      const a = snapshot.account_profiles[i];
      const prefix = `account_profiles[${i}]`;
      if (!a || typeof a !== 'object' || Array.isArray(a)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }

      for (const reqStr of ['account_id', 'blogger_id', 'name', 'xhs_handle', 'org_id', 'operator_id']) {
        if (typeof a[reqStr] !== 'string' || !a[reqStr].trim()) {
          errors.push(`${prefix}.${reqStr} must be a non-empty string`);
        }
      }
      if (a.account_id) {
        if (accountIds.has(a.account_id)) errors.push(`${prefix}.account_id "${a.account_id}" is duplicated`);
        accountIds.add(a.account_id);
      }
      if (a.blogger_id) {
        if (bloggerIds.has(a.blogger_id)) errors.push(`${prefix}.blogger_id "${a.blogger_id}" is duplicated`);
        bloggerIds.add(a.blogger_id);
      }
      if (!ACCOUNT_TIER_SET.has(a.account_tier)) {
        errors.push(`${prefix}.account_tier must be one of ${ALLOWED_ACCOUNT_TIERS.join(' | ')}, got "${a.account_tier}"`);
      }

      // Track referential integrity
      const trackGroup = typeof a.track_id === 'string' ? trackMap.get(a.track_id) : null;
      if (!a.track_id || typeof a.track_id !== 'string') {
        errors.push(`${prefix}.track_id must be a non-empty string`);
      } else if (!trackGroup) {
        errors.push(`${prefix}.track_id "${a.track_id}" does not exist in track_groups`);
      }

      // 3 + 3 = 6 keyword inheritance check
      const pubKws = a.group_public_keywords;
      const uniqKws = a.account_unique_keywords;
      const effKws = a.effective_keywords;

      if (!isNonEmptyStringArray(pubKws) || pubKws.length > 3 || dedupKeywords(pubKws).length !== pubKws.length) {
        errors.push(`${prefix}.group_public_keywords must contain 0-3 unique non-empty keywords`);
      } else if (trackGroup && Array.isArray(trackGroup.group_public_keywords)) {
        const expectedPub = dedupKeywords(trackGroup.group_public_keywords).map((k) => k.toLowerCase());
        const actualPub = dedupKeywords(pubKws).map((k) => k.toLowerCase());
        if (expectedPub.length !== actualPub.length || expectedPub.some((k, idx) => k !== actualPub[idx])) {
          errors.push(`${prefix}.group_public_keywords does not match track_groups["${a.track_id}"].group_public_keywords`);
        }
      }

      if (!isNonEmptyStringArray(uniqKws) || uniqKws.length > 3 || dedupKeywords(uniqKws).length !== uniqKws.length) {
        errors.push(`${prefix}.account_unique_keywords must contain 0-3 unique non-empty keywords`);
      }

      if (!isNonEmptyStringArray(effKws)) {
        errors.push(`${prefix}.effective_keywords must be an array of non-empty strings`);
      } else if (Array.isArray(pubKws) && Array.isArray(uniqKws)) {
        const expectedEff = dedupKeywords([...pubKws, ...uniqKws]);
        const actualEff = dedupKeywords(effKws);
        const exactOrderOrSetMatch =
          actualEff.length === effKws.length &&
          actualEff.length === expectedEff.length &&
          expectedEff.every((k, idx) => k.toLowerCase() === actualEff[idx].toLowerCase());

        if (!exactOrderOrSetMatch) {
          errors.push(
            `${prefix}.effective_keywords must equal dedup(group_public_keywords ∪ account_unique_keywords): expected [${expectedEff.join(', ')}], got [${effKws.join(', ')}]`
          );
        } else if (expectedEff.length > 6) {
          errors.push(
            `${prefix}.effective_keywords dedup length must be between 0 and 6, got ${expectedEff.length}`
          );
        }
      }

      // benchmark_accounts: 0-3 items
      if (!Array.isArray(a.benchmark_accounts) || a.benchmark_accounts.length > 3) {
        errors.push(`${prefix}.benchmark_accounts must contain 0-3 benchmark accounts`);
      } else {
        for (let j = 0; j < a.benchmark_accounts.length; j++) {
          const bm = a.benchmark_accounts[j];
          if (!bm || typeof bm !== 'object' || Array.isArray(bm)) {
            errors.push(`${prefix}.benchmark_accounts[${j}] must be an object`);
            continue;
          }
          if (!bm.nickname && !bm.handle && !bm.id) {
            errors.push(`${prefix}.benchmark_accounts[${j}] requires at least one of nickname, handle, or id`);
          }
          if (bm.weight !== undefined && (typeof bm.weight !== 'number' || !Number.isFinite(bm.weight) || bm.weight <= 0)) {
            errors.push(`${prefix}.benchmark_accounts[${j}].weight must be a positive number`);
          }
        }
      }

      // locked_skins: 1-3 items, native_skin_type strictly in 4 allowed light skins
      if (!Array.isArray(a.locked_skins) || a.locked_skins.length < 1 || a.locked_skins.length > 3) {
        errors.push(`${prefix}.locked_skins must contain 1-3 locked skins`);
      } else {
        for (let j = 0; j < a.locked_skins.length; j++) {
          const sk = a.locked_skins[j];
          if (!sk || typeof sk !== 'object' || Array.isArray(sk)) {
            errors.push(`${prefix}.locked_skins[${j}] must be an object`);
            continue;
          }
          if (typeof sk.skin_id !== 'string' || !sk.skin_id.trim()) {
            errors.push(`${prefix}.locked_skins[${j}].skin_id must be a non-empty string`);
          }
          if (!NATIVE_SKIN_SET.has(sk.native_skin_type)) {
            errors.push(
              `${prefix}.locked_skins[${j}].native_skin_type "${sk.native_skin_type}" is forbidden; allowed Stage 0 light skins: ${ALLOWED_NATIVE_SKIN_TYPES.join(', ')}`
            );
          }
        }
      }

      if (!Array.isArray(a.hard_boundaries) || !a.hard_boundaries.every((x) => typeof x === 'string')) {
        errors.push(`${prefix}.hard_boundaries must be a string array`);
      }
      if (typeof a.monthly_review_due !== 'string' || !ISO_DATE_RE.test(a.monthly_review_due)) {
        errors.push(`${prefix}.monthly_review_due must be YYYY-MM-DD, got "${a.monthly_review_due}"`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      schema_version: snapshot?.schema_version || null,
      org_id: snapshot?.org_id || null,
      track_groups_count: Array.isArray(snapshot?.track_groups) ? snapshot.track_groups.length : 0,
      account_profiles_count: Array.isArray(snapshot?.account_profiles) ? snapshot.account_profiles.length : 0,
    },
  };
}
