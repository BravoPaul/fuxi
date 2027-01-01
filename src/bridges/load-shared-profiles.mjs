import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/csv.mjs';
import { sanitizeIdSegment } from '../lib/text-similarity.mjs';
import {
  dedupKeywords,
  validateSharedProfileSnapshot,
} from '../schemas/shared-profile-snapshot.schema.mjs';
import { validateBloggerProfile } from '../schemas/blogger-profile.schema.mjs';

export function resolveSharedSnapshotPath({ fuxiRoot, snapshotPath = null } = {}) {
  if (snapshotPath && String(snapshotPath).trim()) {
    return {
      path: path.resolve(String(snapshotPath).trim()),
      source: 'cli_arg',
    };
  }
  const envPath = process.env.ACCOUNT_PROFILES_SNAPSHOT_PATH;
  if (envPath && String(envPath).trim()) {
    return {
      path: path.resolve(String(envPath).trim()),
      source: 'env',
    };
  }
  return {
    path: path.resolve(fuxiRoot, '../showme/server/data/shared/account-profiles.json'),
    source: 'default_showme_shared',
  };
}

export function indexSharedSnapshot(snapshot) {
  const trackGroupsById = new Map();
  for (const g of snapshot.track_groups || []) {
    trackGroupsById.set(g.track_id, g);
  }
  const accountsByBloggerId = new Map();
  const accountsByAccountId = new Map();
  const accountsByName = new Map();
  for (const a of snapshot.account_profiles || []) {
    if (a.blogger_id) accountsByBloggerId.set(a.blogger_id, a);
    if (a.account_id) accountsByAccountId.set(a.account_id, a);
    if (a.name) accountsByName.set(String(a.name).trim(), a);
  }
  return {
    trackGroupsById,
    accountsByBloggerId,
    accountsByAccountId,
    accountsByName,
  };
}

export function loadSharedProfiles({
  fuxiRoot,
  snapshotPath = null,
  required = false,
} = {}) {
  const resolved = resolveSharedSnapshotPath({ fuxiRoot, snapshotPath });
  if (!fs.existsSync(resolved.path)) {
    if (required) {
      throw new Error(`Shared account-profiles snapshot not found at ${resolved.path} (source=${resolved.source})`);
    }
    return {
      found: false,
      ok: false,
      path: resolved.path,
      source: resolved.source,
      snapshot: null,
      validation: null,
      index: null,
    };
  }

  let snapshot;
  try {
    snapshot = JSON.parse(fs.readFileSync(resolved.path, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse shared snapshot JSON at ${resolved.path}: ${err.message}`);
  }

  const validation = validateSharedProfileSnapshot(snapshot);
  if (!validation.ok) {
    throw new Error(
      `Invalid shared account-profiles snapshot at ${resolved.path}: ${validation.errors.join('; ')}`
    );
  }

  return {
    found: true,
    ok: true,
    path: resolved.path,
    source: resolved.source,
    snapshot,
    validation,
    index: indexSharedSnapshot(snapshot),
  };
}

function inferDefaultArchetypeFromTrack(trackId) {
  const map = {
    general_image_text: 'B1',
    general_face_shot: 'B3',
    oily_acne: 'B4',
    rosacea: 'B3',
    dry_skin: 'B3',
  };
  return map[trackId] || 'B3';
}

function inferDefaultTemplatesFromTrack(trackId) {
  const map = {
    general_image_text: ['T1', 'T2', 'T5', 'T6'],
    general_face_shot: ['T1', 'T4', 'T5', 'T6'],
    oily_acne: ['T9', 'T6', 'T2', 'T5'],
    rosacea: ['T2', 'T1', 'T6', 'T5'],
    dry_skin: ['T1', 'T4', 'T5', 'T6'],
  };
  return map[trackId] || ['T1', 'T2', 'T5', 'T6'];
}

export function syncSharedProfiles({
  fuxiRoot,
  snapshotPath = null,
  writeProfiles = true,
} = {}) {
  const loaded = loadSharedProfiles({ fuxiRoot, snapshotPath, required: true });
  const { snapshot, index } = loaded;
  const bloggersDir = path.join(fuxiRoot, 'data/bloggers');
  const rosterPath = path.join(bloggersDir, 'roster.json');
  const existingRoster = readJson(rosterPath, { updatedAt: null, source: 'shared_snapshot', totalActive: 0, bloggers: [] });
  const rosterById = new Map((existingRoster.bloggers || []).map((b) => [b.blogger_id, b]));

  const syncedAccounts = [];
  for (const acc of snapshot.account_profiles) {
    const safeId = sanitizeIdSegment(acc.blogger_id || acc.account_id, acc.account_id);
    const trackGroup = index.trackGroupsById.get(acc.track_id) || null;
    const bDir = path.join(bloggersDir, safeId);
    const profilePath = path.join(bDir, 'profile.json');
    const existingProfile = readJson(profilePath, null);

    const effKeywords = dedupKeywords([...(acc.group_public_keywords || []), ...(acc.account_unique_keywords || [])]);
    const benchmarkNames = (acc.benchmark_accounts || [])
      .map((b) => String(b.nickname || b.handle || b.id || '').trim())
      .filter(Boolean);
    const mergedHardBoundaries = [...new Set([...(existingProfile?.hard_boundaries || []), ...(acc.hard_boundaries || [])])];

    const updatedProfile = existingProfile
      ? {
          ...existingProfile,
          account_id: acc.account_id,
          name: acc.name || existingProfile.name,
          xhs_handle: acc.xhs_handle || existingProfile.xhs_handle,
          org_id: acc.org_id || existingProfile.org_id,
          operator_id: acc.operator_id,
          account_tier: acc.account_tier,
          track_id: acc.track_id,
          track_name: trackGroup?.name || acc.track_id,
          group_kind: trackGroup?.group_kind || (acc.track_id.startsWith('general_') ? 'general' : 'specific'),
          face_mode: trackGroup?.face_mode || (acc.track_id === 'general_face_shot' ? 'face' : acc.track_id === 'general_image_text' ? 'no_face' : 'any'),
          group_public_keywords: [...acc.group_public_keywords],
          account_unique_keywords: [...acc.account_unique_keywords],
          effective_keywords: effKeywords,
          benchmark_accounts: acc.benchmark_accounts,
          locked_skins: acc.locked_skins,
          monthly_review_due: acc.monthly_review_due,
          hard_boundaries: mergedHardBoundaries,
          source_meta: {
            ...(existingProfile.source_meta || {}),
            monitor_keywords: effKeywords,
            benchmark_accounts: benchmarkNames,
            shared_snapshot_synced_at: new Date().toISOString(),
            shared_snapshot_version: snapshot.schema_version,
            shared_snapshot_exported_at: snapshot.exported_at,
          },
        }
      : {
          blogger_id: safeId,
          account_id: acc.account_id,
          name: acc.name,
          xhs_handle: acc.xhs_handle,
          org_id: acc.org_id,
          org_name: acc.org_id,
          operator_id: acc.operator_id,
          account_tier: acc.account_tier,
          track_id: acc.track_id,
          track_name: trackGroup?.name || acc.track_id,
          group_kind: trackGroup?.group_kind || (acc.track_id.startsWith('general_') ? 'general' : 'specific'),
          face_mode: trackGroup?.face_mode || (acc.track_id === 'general_face_shot' ? 'face' : acc.track_id === 'general_image_text' ? 'no_face' : 'any'),
          group_public_keywords: [...acc.group_public_keywords],
          account_unique_keywords: [...acc.account_unique_keywords],
          effective_keywords: effKeywords,
          benchmark_accounts: acc.benchmark_accounts,
          locked_skins: acc.locked_skins,
          monthly_review_due: acc.monthly_review_due,
          vertical: 'skincare',
          format: 'image_text',
          archetype: inferDefaultArchetypeFromTrack(acc.track_id),
          positioning: `${trackGroup?.name || acc.track_id}账号（${acc.account_tier}）`,
          content_pillars: effKeywords.slice(0, 3),
          preferred_templates: inferDefaultTemplatesFromTrack(acc.track_id),
          hard_boundaries: mergedHardBoundaries,
          organic_only: true,
          metrics_baseline: {
            fans: null,
            author_median_likes: null,
            baseline_slr: null,
            total_archived_notes: 0,
          },
          source_meta: {
            imported_at: new Date().toISOString(),
            import_mode: 'shared_snapshot',
            monitor_keywords: effKeywords,
            benchmark_accounts: benchmarkNames,
            shared_snapshot_synced_at: new Date().toISOString(),
            shared_snapshot_version: snapshot.schema_version,
            shared_snapshot_exported_at: snapshot.exported_at,
          },
        };

    const val = validateBloggerProfile(updatedProfile);
    if (!val.ok) {
      throw new Error(`Profile validation failed for ${safeId}: ${val.errors.join('; ')}`);
    }

    if (writeProfiles) {
      fs.mkdirSync(bDir, { recursive: true });
      writeJson(profilePath, updatedProfile);
      const historyPath = path.join(bDir, 'history-notes.json');
      if (!fs.existsSync(historyPath)) {
        writeJson(historyPath, { blogger_id: safeId, name: updatedProfile.name, synced_at: new Date().toISOString(), source: 'shared_snapshot', total_notes: 0, notes: [] });
      }
      const ledgerPath = path.join(bDir, 'feedback-ledger.jsonl');
      if (!fs.existsSync(ledgerPath)) {
        fs.writeFileSync(ledgerPath, '', 'utf8');
      }

      const prevRosterEntry = rosterById.get(safeId) || {};
      rosterById.set(safeId, {
        ...prevRosterEntry,
        blogger_id: safeId,
        account_id: acc.account_id,
        name: updatedProfile.name,
        xhs_handle: updatedProfile.xhs_handle,
        org_name: updatedProfile.org_name || acc.org_id,
        track_id: acc.track_id,
        operator_id: acc.operator_id,
        account_tier: acc.account_tier,
        effective_keywords: effKeywords,
        archetype: updatedProfile.archetype,
        vertical: updatedProfile.vertical,
        format: updatedProfile.format,
        organic_only: updatedProfile.organic_only,
        active: prevRosterEntry.active !== false,
      });
    }

    syncedAccounts.push({
      blogger_id: safeId,
      account_id: acc.account_id,
      name: updatedProfile.name,
      track_id: acc.track_id,
      effective_keywords: effKeywords,
      locked_skins_count: acc.locked_skins.length,
    });
  }

  if (writeProfiles) {
    fs.mkdirSync(bloggersDir, { recursive: true });
    const bloggersList = [...rosterById.values()];
    writeJson(rosterPath, {
      ...existingRoster,
      updatedAt: new Date().toISOString(),
      sharedSnapshotPath: loaded.path,
      sharedSnapshotExportedAt: snapshot.exported_at,
      totalActive: bloggersList.filter((b) => b.active !== false).length,
      bloggers: bloggersList,
    });
    writeJson(path.join(fuxiRoot, 'data/shared/account-profiles.cached.json'), snapshot);
  }

  return {
    ok: true,
    snapshotPath: loaded.path,
    snapshotSource: loaded.source,
    schemaVersion: snapshot.schema_version,
    exportedAt: snapshot.exported_at,
    trackGroupsCount: snapshot.track_groups.length,
    syncedAccountsCount: syncedAccounts.length,
    syncedAccounts,
  };
}
