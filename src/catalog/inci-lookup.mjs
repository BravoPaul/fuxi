/**
 * Offline INCI Lens lookup helper (`src/catalog/inci-lookup.mjs`).
 *
 * Reads compact read-only `data/reference/inci-index.json` (zero network, zero login)
 * so the v5.0 "light dry-goods bridge tier" can attach objective comedogenic ratings,
 * pregnancy cautions, irritancy flags, and active-stacking compatibility checks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/csv.mjs';

export const INCI_INDEX_RELATIVE_PATH = 'data/reference/inci-index.json';

let cachedByPath = new Map();

export function loadInciIndex(fuxiRoot, { indexPath = null, useCache = true } = {}) {
  const target = indexPath || path.join(fuxiRoot, INCI_INDEX_RELATIVE_PATH);
  if (!target || !fs.existsSync(target)) {
    return null;
  }
  const mtime = fs.statSync(target).mtimeMs;
  const cached = cachedByPath.get(target);
  if (useCache && cached && cached.mtime === mtime) {
    return cached.index;
  }
  const doc = readJson(target, null);
  if (!doc || !Array.isArray(doc.items)) return null;

  const byId = new Map();
  const byName = new Map();
  const zhTerms = [];

  for (const it of doc.items) {
    if (!it?.id) continue;
    byId.set(it.id, it);
    byName.set(String(it.inci_name || '').toLowerCase(), it);
    for (const ak of it.also_known_as || []) {
      const k = String(ak || '').toLowerCase().trim();
      if (k.length >= 2) byName.set(k, it);
    }
    for (const zh of it.zh_names || []) {
      const z = String(zh || '').toLowerCase().trim();
      if (z.length >= 2) zhTerms.push({ term: z, item: it });
    }
  }

  for (const [zhKey, targets] of Object.entries(doc.zh_aliases || {})) {
    const z = String(zhKey || '').toLowerCase().trim();
    if (z.length < 2) continue;
    for (const t of Array.isArray(targets) ? targets : []) {
      const found = byName.get(String(t || '').toLowerCase().trim());
      if (found) {
        zhTerms.push({ term: z, item: found });
        break;
      }
    }
  }

  zhTerms.sort((a, b) => b.term.length - a.term.length);

  const index = {
    schema_version: doc.schema_version || '1.0',
    exported_at: doc.exported_at || null,
    snapshot_disclaimer: doc.snapshot_disclaimer || 'CosIng 2016 snapshot; verify latest NMPA/CosIng before publishing regulatory claims.',
    compat_disclaimer: doc.compat_disclaimer || '',
    compat_groups: doc.compat_groups || {},
    compat_rules: Array.isArray(doc.compat_rules) ? doc.compat_rules : [],
    items: doc.items,
    byId,
    byName,
    zhTerms,
  };

  if (useCache) {
    cachedByPath.set(target, { mtime, index });
  }
  return index;
}

export function clearInciCache() {
  cachedByPath = new Map();
}

/**
 * Finds matching INCI entries mentioned in Chinese or English skincare text.
 */
export function lookupInciInText(text = '', index = null, { maxHits = 6 } = {}) {
  if (!index || !text) return [];
  const lower = String(text).toLowerCase();
  const seen = new Set();
  const hits = [];

  for (const { term, item } of index.zhTerms || []) {
    if (seen.has(item.id)) continue;
    if (lower.includes(term)) {
      seen.add(item.id);
      hits.push({
        id: item.id,
        inci_name: item.inci_name,
        matched_term: term,
        zh_names: item.zh_names || [],
        comedogenic_rating: item.comedogenic_rating ?? null,
        irritancy: item.irritancy || null,
        pregnancy_safe: item.pregnancy_safe || null,
        typical_concentration: item.typical_concentration || null,
        time_of_use: item.time_of_use || null,
        flags_zh: item.flags_zh || [],
        pairs_well_with: item.pairs_well_with || [],
        avoid_with: item.avoid_with || [],
        cosing_snapshot_warning: Array.isArray(item.cosing_regulatory) && item.cosing_regulatory.length > 0,
      });
      if (hits.length >= maxHits) break;
    }
  }

  return hits;
}

/**
 * Checks pairing/stacking compatibility across matched ingredient IDs/names.
 */
export function checkInciPairingConflicts(hits = [], index = null) {
  if (!index || !Array.isArray(hits) || hits.length < 2) return [];
  const groupMembers = index.compat_groups || {};
  const matchedGroups = new Map();

  for (const h of hits) {
    const tokens = [
      String(h.id || '').toLowerCase(),
      String(h.inci_name || '').toLowerCase(),
      String(h.matched_term || '').toLowerCase(),
    ];
    for (const [groupKey, members] of Object.entries(groupMembers)) {
      const mList = Array.isArray(members) ? members.map((m) => String(m).toLowerCase()) : [];
      if (tokens.some((tok) => mList.some((m) => tok === m || tok.replace(/-/g, ' ') === m))) {
        if (!matchedGroups.has(groupKey)) matchedGroups.set(groupKey, new Set());
        matchedGroups.get(groupKey).add(h.inci_name);
      }
    }
  }

  const conflicts = [];
  for (const rule of index.compat_rules || []) {
    if (matchedGroups.has(rule.a) && matchedGroups.has(rule.b)) {
      conflicts.push({
        a_group: rule.a,
        b_group: rule.b,
        a_items: [...matchedGroups.get(rule.a)],
        b_items: [...matchedGroups.get(rule.b)],
        severity: rule.severity || 'caution',
        reason: rule.reason || '',
        recommendation: rule.recommendation || '',
      });
    }
  }
  return conflicts;
}

/**
 * Produces a structured objective INCI fact-check card suitable for the v5.0
 * light dry-goods bridge tier and selection-trace provenance.
 */
export function buildInciFactCheckCard(text = '', index = null) {
  const ingredients = lookupInciInText(text, index, { maxHits: 6 });
  if (ingredients.length === 0) return null;
  const conflicts = checkInciPairingConflicts(ingredients, index);
  const cautions = [];
  for (const it of ingredients) {
    if (it.pregnancy_safe === 'avoid' || it.pregnancy_safe === 'caution') {
      cautions.push(`${it.zh_names?.[0] || it.inci_name}：孕期${it.pregnancy_safe === 'avoid' ? '避免' : '慎用'}`);
    }
    if (it.irritancy === 'high') {
      cautions.push(`${it.zh_names?.[0] || it.inci_name}：高刺激性需建立耐受`);
    }
    if (it.comedogenic_rating !== null && it.comedogenic_rating >= 3) {
      cautions.push(`${it.zh_names?.[0] || it.inci_name}：致痘评级=${it.comedogenic_rating}`);
    }
    if (it.cosing_snapshot_warning) {
      cautions.push(`${it.zh_names?.[0] || it.inci_name}：触及2016 CosIng附录提示，发文前复核现行法规`);
    }
  }
  return {
    source: 'inci-lens',
    ingredients,
    pairing_conflicts: conflicts,
    cautions: [...new Set(cautions)],
    disclaimer: index.snapshot_disclaimer,
  };
}
