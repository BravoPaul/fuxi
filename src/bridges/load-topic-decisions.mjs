/**
 * Read-only Topic Decisions & Per-Blogger Cooldown Bridge
 *
 * Combines two independent, read-only cooldown sources:
 *   1. Fuxi yesterday outbox (`outbox/<T-1>/topics-briefs.json`):
 *      ONLY exact T-1 (yesterday). Unadopted topics from T-2 and earlier are intentionally
 *      NOT blocked so still-viral topics can re-compete on merit.
 *   2. Optional ShowMe shared snapshot (`server/data/shared/topic-decisions.json`):
 *      - `selected` / `approved` / `published` within 14 days -> hard cooldown (per blogger)
 *      - `archived` / `fail` / `excluded` within 7 days -> silent cooldown (per blogger)
 *      Gracefully no-ops when the snapshot file does not exist.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/csv.mjs';
import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { readBrief } from '../lib/brief-accessors.mjs';

function shiftDate(dateStr, deltaDays) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function diffDays(dateStr, otherDateStr) {
  const a = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const b = String(otherDateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!a || !b) return null;
  const ta = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const tb = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((ta - tb) / 86400000);
}

function ensureBucket(map, bloggerId) {
  if (!map.has(bloggerId)) {
    map.set(bloggerId, { skus: new Set(), titles: new Set(), hookEvIds: new Set() });
  }
  return map.get(bloggerId);
}

export function resolveTopicDecisionsPath({ fuxiRoot, decisionsPath = null } = {}) {
  if (decisionsPath && String(decisionsPath).trim()) {
    return { path: path.resolve(String(decisionsPath).trim()), source: 'cli' };
  }
  const envPath = process.env.FUXI_TOPIC_DECISIONS_PATH;
  if (envPath && String(envPath).trim()) {
    return { path: path.resolve(String(envPath).trim()), source: 'env' };
  }
  return {
    path: path.resolve(fuxiRoot, '../showme/server/data/shared/topic-decisions.json'),
    source: 'default_showme_shared',
  };
}

export function loadTopicDecisions({
  fuxiRoot,
  date,
  decisionsPath = null,
  includeYesterdayOutbox = true,
  yesterdayOutboxPath = null,
} = {}) {
  const yesterdayDate = shiftDate(date, -1);
  const yesterdayByBlogger = new Map();
  const adoptedByBlogger = new Map();
  const rejectedByBlogger = new Map();

  let yesterdaySourcePath = null;
  let yesterdayBriefCount = 0;

  // 1. Load optional ShowMe topic-decisions.json (graceful no-op if absent)
  const resolved = resolveTopicDecisionsPath({ fuxiRoot, decisionsPath });
  let showmeLoaded = false;
  let showmeDecisionCount = 0;
  if (resolved.path && fs.existsSync(resolved.path)) {
    const snap = readJson(resolved.path, null);
    const items = Array.isArray(snap?.decisions) ? snap.decisions : (Array.isArray(snap) ? snap : []);
    showmeLoaded = true;
    for (const d of items) {
      if (!d || typeof d !== 'object') continue;
      const bid = String(d.blogger_id || d.creator_id || '').trim();
      const itemDate = String(d.date || d.topic_date || '').slice(0, 10);
      const status = String(d.status || '').toLowerCase().trim();
      if (!bid || !itemDate) continue;
      const age = diffDays(date, itemDate);
      if (age === null || age <= 0) continue; // Only prior days (don't self-block current date)
      showmeDecisionCount++;

      const skuId = String(d.primary_sku_id || '').trim();
      const titleNorm = normalizeZhText(d.title || '');
      const hookEvId = String(d.hook_ev_id || '').trim();

      if (['selected', 'approved', 'published'].includes(status) && age <= 14) {
        const b = ensureBucket(adoptedByBlogger, bid);
        if (skuId && skuId !== 'general_skincare') b.skus.add(skuId);
        if (titleNorm) b.titles.add(titleNorm);
      } else if (['archived', 'rejected', 'fail', 'excluded'].includes(status) && age <= 7) {
        const b = ensureBucket(rejectedByBlogger, bid);
        if (skuId && skuId !== 'general_skincare') b.skus.add(skuId);
        if (titleNorm) b.titles.add(titleNorm);
        if (hookEvId) b.hookEvIds.add(hookEvId);
      }
    }
  }

  // 2. Load ONLY exact T-1 (yesterday) outbox/<T-1>/topics-briefs.json
  if (includeYesterdayOutbox && (yesterdayOutboxPath || yesterdayDate)) {
    const yPath = yesterdayOutboxPath
      ? path.resolve(yesterdayOutboxPath)
      : path.join(fuxiRoot, 'outbox', yesterdayDate, 'topics-briefs.json');
    if (fs.existsSync(yPath)) {
      const yDoc = readJson(yPath, null);
      const yBriefs = Array.isArray(yDoc) ? yDoc : (Array.isArray(yDoc?.briefs) ? yDoc.briefs : []);
      yesterdaySourcePath = yPath;
      for (const raw of yBriefs) {
        const v = readBrief(raw);
        if (!v || !v.blogger_id) continue;
        yesterdayBriefCount++;
        const b = ensureBucket(yesterdayByBlogger, v.blogger_id);
        if (v.primary_sku_id && v.primary_sku_id !== 'general_skincare') {
          b.skus.add(v.primary_sku_id);
        }
        for (const t of v.title_directions || []) {
          const tn = normalizeZhText(t);
          if (tn) b.titles.add(tn);
        }
      }
    }
  }

  return {
    date,
    yesterdayDate,
    yesterdaySourcePath,
    yesterdayBriefCount,
    showmePath: resolved.path,
    showmeLoaded,
    showmeDecisionCount,
    yesterdayByBlogger,
    adoptedByBlogger,
    rejectedByBlogger,
  };
}

export function getBlockedSkusForBlogger(decisions, bloggerId) {
  if (!decisions || !bloggerId) return [];
  const out = new Set();
  for (const map of [decisions.adoptedByBlogger, decisions.rejectedByBlogger, decisions.yesterdayByBlogger]) {
    const bucket = map?.get?.(bloggerId);
    if (bucket?.skus) {
      for (const s of bucket.skus) out.add(s);
    }
  }
  return [...out];
}

export function checkBloggerTopicCooldown(decisions, bloggerId, { primarySkuId = null, title = '', hookEvId = null } = {}) {
  if (!decisions || !bloggerId) {
    return { blocked: false, reason: null, cooldownType: null };
  }
  const skuId = primarySkuId && primarySkuId !== 'general_skincare' ? String(primarySkuId) : '';
  const titleNorm = normalizeZhText(title || '');
  const hEv = hookEvId ? String(hookEvId) : '';

  const adopted = decisions.adoptedByBlogger?.get?.(bloggerId);
  if (adopted) {
    if (skuId && adopted.skus.has(skuId)) {
      return { blocked: true, reason: `ShowMe已采纳14天冷却: sku=${skuId}`, cooldownType: 'adopted_14d' };
    }
    if (titleNorm && adopted.titles.has(titleNorm)) {
      return { blocked: true, reason: `ShowMe已采纳14天冷却: title=${title}`, cooldownType: 'adopted_14d' };
    }
  }

  const rejected = decisions.rejectedByBlogger?.get?.(bloggerId);
  if (rejected) {
    if (skuId && rejected.skus.has(skuId)) {
      return { blocked: true, reason: `ShowMe已否决7天静默: sku=${skuId}`, cooldownType: 'rejected_7d' };
    }
    if (hEv && rejected.hookEvIds.has(hEv)) {
      return { blocked: true, reason: `ShowMe已否决7天静默: hook=${hEv}`, cooldownType: 'rejected_7d' };
    }
  }

  const yesterday = decisions.yesterdayByBlogger?.get?.(bloggerId);
  if (yesterday) {
    if (skuId && yesterday.skus.has(skuId)) {
      return { blocked: true, reason: `昨日(${decisions.yesterdayDate || 'T-1'})已推同博主T-1冷却: sku=${skuId}`, cooldownType: 'yesterday_t1' };
    }
    if (titleNorm && yesterday.titles.has(titleNorm)) {
      return { blocked: true, reason: `昨日(${decisions.yesterdayDate || 'T-1'})已推同博主T-1冷却: title=${title}`, cooldownType: 'yesterday_t1' };
    }
  }

  return { blocked: false, reason: null, cooldownType: null };
}

/**
 * 3-day per-blogger concept / query_key / hotword_cluster_id / seed_id cooldown.
 * Reads prior `data/runs/<prior>/selection-trace.json` first, falling back to
 * `outbox/<prior>/topics-briefs.json` when selection-trace is absent.
 */
export function loadConceptCooldown({
  fuxiRoot,
  date,
  windowDays = 3,
  queryAliases = {},
} = {}) {
  const byBlogger = new Map();
  const scannedDates = [];
  const ensure = (bid) => {
    if (!byBlogger.has(bid)) {
      byBlogger.set(bid, { seedIds: new Set(), queryKeys: new Set(), clusterIds: new Set() });
    }
    return byBlogger.get(bid);
  };

  for (let delta = 1; delta <= windowDays; delta++) {
    const priorDate = shiftDate(date, -delta);
    if (!priorDate) continue;
    const tracePath = path.join(fuxiRoot, 'data/runs', priorDate, 'selection-trace.json');
    if (fs.existsSync(tracePath)) {
      const trace = readJson(tracePath, null);
      const decs = trace?.per_blogger_decisions || {};
      if (Object.keys(decs).length > 0) {
        scannedDates.push(priorDate);
        for (const [bid, info] of Object.entries(decs)) {
          const b = ensure(bid);
          for (const t of info.selected_top3 || []) {
            if (t.seed_id) b.seedIds.add(String(t.seed_id));
            if (t.query) b.queryKeys.add(normalizeQueryKey(t.query, queryAliases));
            const cid = t.selection_signals?.hotword_cluster_id
              || (String(t.seed_id || '').startsWith('SEED-H-') ? String(t.seed_id).slice(7) : null);
            if (cid) b.clusterIds.add(String(cid));
          }
        }
        continue;
      }
    }
    const outboxPath = path.join(fuxiRoot, 'outbox', priorDate, 'topics-briefs.json');
    if (fs.existsSync(outboxPath)) {
      const doc = readJson(outboxPath, null);
      const briefs = Array.isArray(doc) ? doc : (Array.isArray(doc?.briefs) ? doc.briefs : []);
      if (briefs.length > 0) {
        scannedDates.push(priorDate);
        for (const raw of briefs) {
          const v = readBrief(raw);
          if (!v || !v.blogger_id) continue;
          const b = ensure(v.blogger_id);
          if (v.search_core_query) b.queryKeys.add(normalizeQueryKey(v.search_core_query, queryAliases));
        }
      }
    }
  }

  return { windowDays, scannedDates, byBlogger };
}

export function checkConceptCooldown(cooldown, bloggerId, { seedId = null, queryKey = '', clusterId = null } = {}) {
  if (!cooldown || !bloggerId) return { cooled: false, reason: null };
  const b = cooldown.byBlogger?.get?.(bloggerId);
  if (!b) return { cooled: false, reason: null };
  if (seedId && b.seedIds.has(String(seedId))) {
    return { cooled: true, reason: `cooldown_${cooldown.windowDays}d_seed:${seedId}` };
  }
  if (clusterId && b.clusterIds.has(String(clusterId))) {
    return { cooled: true, reason: `cooldown_${cooldown.windowDays}d_cluster:${clusterId}` };
  }
  if (queryKey && b.queryKeys.has(String(queryKey))) {
    return { cooled: true, reason: `cooldown_${cooldown.windowDays}d_query:${queryKey}` };
  }
  return { cooled: false, reason: null };
}
