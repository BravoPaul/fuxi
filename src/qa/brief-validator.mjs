import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { validateTopicBriefShape } from '../schemas/topic-brief.schema.mjs';

function buildEvidenceIndex(cleanedSignals) {
  const index = new Map();
  for (const h of cleanedSignals.hotwords || []) index.set(h.ev_id, { kind: 'hotword', row: h });
  for (const p of cleanedSignals.searchProbes || []) index.set(p.ev_id, { kind: p.mismatchQuarantined ? 'mismatch' : 'search', row: p });
  for (const c of cleanedSignals.controlProbes || []) index.set(c.ev_id, { kind: 'control', row: c });
  for (const b of cleanedSignals.benchmarks || []) index.set(b.ev_id, { kind: 'benchmark', row: b });
  for (const m of cleanedSignals.competitors || []) index.set(m.ev_id, { kind: 'competitor', row: m });
  for (const s of cleanedSignals.skus || []) index.set(s.ev_id, { kind: 'sku', row: s });
  return index;
}

const RE_SLIDE_SCRIPT = /(?:^|[\s→>、,;，；(（])P[1-6]\s*[→:：\-]|第\s*[1-6一二三四五六]\s*页|Slide\s*[1-6]/i;

/**
 * Independent 12-gate QA validator (`F01`–`F12`) for Topic Brief outputs.
 * Runs identically regardless of whether briefs were authored by Commander or LLM synthesizer.
 */
export function validateBriefs({
  briefs,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
  requireStage0Fields = false,
}) {
  const gates = [];
  const addGate = (id, name, pass, detail) => gates.push({ id, name, pass: Boolean(pass), detail });
  const evIndex = buildEvidenceIndex(cleanedSignals);
  const skuById = new Map((cleanedSignals.skus || []).map((s) => [s.sku_id, s]));
  const memById = new Map(bloggerMemories.map((m) => [m.blogger_id, m]));
  const rawList = Array.isArray(briefs) ? briefs : [];

  // F01: >= minPerBlogger topics per active blogger
  const countByBlogger = {};
  for (const m of bloggerMemories) countByBlogger[m.blogger_id] = 0;
  for (const b of rawList) {
    if (countByBlogger[b.blogger_id] !== undefined) countByBlogger[b.blogger_id]++;
  }
  const underfilled = Object.entries(countByBlogger).filter(([, c]) => c < minPerBlogger);
  addGate(
    'F01',
    `Every active blogger has >= ${minPerBlogger} topic briefs`,
    underfilled.length === 0 && rawList.length >= bloggerMemories.length * minPerBlogger,
    { totalBriefs: rawList.length, countByBlogger, underfilled }
  );

  // F02: Zero duplicate topic_id, title_directions, or core_angle
  const idSet = new Set();
  const titleSet = new Set();
  const angleSet = new Set();
  const dupIds = [], dupTitles = [], dupAngles = [];
  for (const b of rawList) {
    if (idSet.has(b.topic_id)) dupIds.push(b.topic_id);
    idSet.add(b.topic_id);
    const normAngle = normalizeZhText(b.core_angle);
    if (normAngle && angleSet.has(normAngle)) dupAngles.push(`${b.topic_id}:${b.core_angle}`);
    angleSet.add(normAngle);
    for (const t of b.title_directions || []) {
      const nt = normalizeZhText(t);
      if (nt && titleSet.has(nt)) dupTitles.push(`${b.topic_id}:${t}`);
      titleSet.add(nt);
    }
  }
  addGate(
    'F02',
    'Zero duplicate topic_id, title_directions, or core_angle across batch',
    dupIds.length === 0 && dupTitles.length === 0 && dupAngles.length === 0,
    { dupIds, dupTitles, dupAngles }
  );

  // F03: Zero collision against blogger's historical notes
  const histCollisions = [];
  for (const b of rawList) {
    const mem = memById.get(b.blogger_id);
    if (!mem) continue;
    for (const t of b.title_directions || []) {
      const res = mem.checkHistoryCollision({ title: t, query: b.search_core_query, threshold: 0.45 });
      if (res.collided) {
        histCollisions.push({ topic_id: b.topic_id, blogger: b.blogger_name, title: t, matchedHistory: res.matchedTitle, sim: res.maxTitleSim });
      }
    }
  }
  addGate(
    'F03',
    'Zero historical note title/bigram collision per blogger',
    histCollisions.length === 0,
    { collisions: histCollisions.length, samples: histCollisions.slice(0, 5) }
  );

  // F04: Zero same-blogger primary_sku_id repeats within 14 days (batch + ledger)
  const sameSkuViolations = [];
  const seenSkuByBlogger = new Map();
  for (const b of rawList) {
    if (!b.primary_sku_id || b.primary_sku_id === 'general_skincare') continue;
    const key = `${b.blogger_id}::${b.primary_sku_id}`;
    if (seenSkuByBlogger.has(key)) {
      sameSkuViolations.push({ blogger: b.blogger_name, sku: b.primary_sku_id, prev: seenSkuByBlogger.get(key), curr: b.topic_id });
    }
    seenSkuByBlogger.set(key, b.topic_id);
    const mem = memById.get(b.blogger_id);
    if (mem) {
      for (const prev of mem.recentPublishedTopics) {
        if (prev.primary_sku_id === b.primary_sku_id && prev.date && b.date) {
          const diffDays = Math.abs((Date.parse(b.date) - Date.parse(prev.date)) / 86400000);
          if (Number.isFinite(diffDays) && diffDays < 14) {
            sameSkuViolations.push({ blogger: b.blogger_name, sku: b.primary_sku_id, prevDate: prev.date, curr: b.topic_id });
          }
        }
      }
    }
  }
  addGate(
    'F04',
    'Zero same-blogger primary_sku_id repeats within 14 days',
    sameSkuViolations.length === 0,
    { violations: sameSkuViolations.length, samples: sameSkuViolations.slice(0, 5) }
  );

  // F05: Zero cross-blogger primary_sku_id OR normalized search_core_query collision within 5 days
  const crossViolations = [];
  const skuOwner = new Map();
  const queryOwner = new Map();
  for (const b of rawList) {
    if (b.primary_sku_id && b.primary_sku_id !== 'general_skincare') {
      if (skuOwner.has(b.primary_sku_id) && skuOwner.get(b.primary_sku_id).blogger_id !== b.blogger_id) {
        crossViolations.push({ kind: 'sku', sku: b.primary_sku_id, first: skuOwner.get(b.primary_sku_id), second: { blogger_id: b.blogger_id, topic_id: b.topic_id } });
      } else if (!skuOwner.has(b.primary_sku_id)) {
        skuOwner.set(b.primary_sku_id, { blogger_id: b.blogger_id, topic_id: b.topic_id });
      }
    }
    const qk = normalizeQueryKey(b.search_core_query, verticalConfig.queryAliases);
    if (qk) {
      if (queryOwner.has(qk) && queryOwner.get(qk).blogger_id !== b.blogger_id) {
        crossViolations.push({ kind: 'query', query: b.search_core_query, first: queryOwner.get(qk), second: { blogger_id: b.blogger_id, topic_id: b.topic_id } });
      } else if (!queryOwner.has(qk)) {
        queryOwner.set(qk, { blogger_id: b.blogger_id, topic_id: b.topic_id });
      }
    }
  }
  addGate(
    'F05',
    'Zero cross-blogger primary_sku_id or core query collisions within 5 days',
    crossViolations.length === 0,
    { violations: crossViolations.length, samples: crossViolations.slice(0, 5) }
  );

  // F06: Zero T10 untagged filler & zero XHS platform-ban illegal medical words (无广/毒舌/邪门/发癫 UNBANNED!)
  const t10Hits = rawList.filter((b) => b.recommended_template === 'T10').map((b) => b.topic_id);
  const banWordHits = rawList
    .filter((b) => verticalConfig.RE_PLATFORM_BAN_RISK.test([b.core_thesis, b.angle_stance, ...(b.title_directions || []), ...(b.cover_hook_directions || [])].join(' ')))
    .map((b) => b.topic_id);
  addGate(
    'F06',
    'Zero T10 untagged filler and zero XHS platform-ban medical words (viral hooks allowed)',
    t10Hits.length === 0 && banWordHits.length === 0,
    { t10Hits, banWordHits }
  );

  // F07: Zero banned dead queries & zero header_list_mismatch=yes tagged as sweet spot
  const bannedHits = [];
  const mismatchAbuse = [];
  for (const b of rawList) {
    if (verticalConfig.bannedDeadQueries.has(b.search_core_query)) {
      bannedHits.push(`${b.topic_id}:${b.search_core_query}`);
    }
    for (const ref of b.evidence_refs || []) {
      const ev = evIndex.get(ref);
      if (ev?.kind === 'mismatch' && b.query_evidence?.supply_band === 'sweet_spot') {
        mismatchAbuse.push(`${b.topic_id}:${ref}`);
      }
    }
  }
  addGate(
    'F07',
    'Zero banned dead queries and zero header_list_mismatch false sweet-spot usage',
    bannedHits.length === 0 && mismatchAbuse.length === 0,
    { bannedHits, mismatchAbuse }
  );

  // F08: Anti-hallucination evidence check (all EV-* exist, no generic_pending cited as verified painpoint)
  const missingRefs = [];
  const fakePainpoints = [];
  for (const b of rawList) {
    if (!Array.isArray(b.evidence_refs) || b.evidence_refs.length === 0) {
      missingRefs.push(`${b.topic_id}:EMPTY_REFS`);
      continue;
    }
    for (const ref of b.evidence_refs) {
      if (!evIndex.has(ref)) missingRefs.push(`${b.topic_id}:${ref}`);
    }
    const verifiedPains = b.ammo_pack?.verified_pain_points || [];
    for (const p of verifiedPains) {
      if (String(p).includes('【品类通用') || String(p).includes('待SKU巡检')) {
        fakePainpoints.push(`${b.topic_id}:GENERIC_PREFIX_IN_VERIFIED`);
      }
    }
    if (verifiedPains.length > 0 && b.primary_sku_id) {
      const primarySku = skuById.get(b.primary_sku_id);
      if (primarySku && primarySku.evidence_tier === 'generic_pending') {
        const hasOtherVerifiedSkuRef = (b.evidence_refs || []).some((r) => evIndex.get(r)?.kind === 'sku' && evIndex.get(r)?.row?.evidence_tier === 'verified_real');
        if (!hasOtherVerifiedSkuRef) {
          fakePainpoints.push(`${b.topic_id}:PRIMARY_SKU_GENERIC_PENDING(${b.primary_sku_id})`);
        }
      }
    }
  }
  addGate(
    'F08',
    '100% evidence_refs trace to cleaned-signals.json; zero generic templates disguised as verified painpoints',
    missingRefs.length === 0 && fakePainpoints.length === 0,
    { missingRefs, fakePainpoints }
  );

  // F09: Strict Topic Brief Contract boundary check (no slide-by-slide outlines or multi-paragraph copy)
  const boundaryViolations = [];
  for (const b of rawList) {
    const checkText = `${b.core_thesis || ''} ${b.angle_stance || ''}`;
    if (RE_SLIDE_SCRIPT.test(checkText)) {
      boundaryViolations.push(`${b.topic_id}:SLIDE_BY_SLIDE_OUTLINE_DETECTED`);
    }
    if (String(b.core_thesis || '').length > 140) {
      boundaryViolations.push(`${b.topic_id}:CORE_THESIS_TOO_LONG(${b.core_thesis.length})`);
    }
    if ('slide_blueprint_4to6p' in b || 'full_copy' in b || 'page_scripts' in b) {
      boundaryViolations.push(`${b.topic_id}:FORBIDDEN_DOWNSTREAM_FIELD`);
    }
  }
  addGate(
    'F09',
    'Strict Topic Brief Contract boundary (no P1..P6 slide scripts or verbatim prose)',
    boundaryViolations.length === 0,
    { boundaryViolations }
  );

  // F10: Blogger hard boundaries, zero hard_ad_rejected leakage, & MVP 100% pure organic mode
  const policyViolations = [];
  for (const b of rawList) {
    if (b.commercial_mode !== 'organic_only') {
      policyViolations.push(`${b.topic_id}:NON_ORGANIC_MODE(${b.commercial_mode})`);
    }
    if (b.ad_risk_level === 'hard_ad_rejected') {
      policyViolations.push(`${b.topic_id}:HARD_AD_REJECTED_LEAKAGE`);
    }
    const mem = memById.get(b.blogger_id);
    if (!mem) {
      policyViolations.push(`${b.topic_id}:UNKNOWN_BLOGGER(${b.blogger_id})`);
      continue;
    }
    const noFace = mem.activeHardConstraints.some((c) => /不露脸/.test(c));
    if (noFace && /真人出镜|露脸对比|怼脸实拍|正脸出镜/.test(`${b.angle_stance} ${b.core_thesis} ${(b.title_directions || []).join(' ')}`)) {
      policyViolations.push(`${b.topic_id}:VIOLATES_NO_FACE_BOUNDARY`);
    }
    const homeOnly = mem.activeHardConstraints.some((c) => /不拍门店|仅居家/.test(c));
    if (homeOnly && /去专柜实拍|门店探店拍摄|线下柜台合影/.test(`${b.angle_stance} ${b.core_thesis}`)) {
      policyViolations.push(`${b.topic_id}:VIOLATES_HOME_ONLY_BOUNDARY`);
    }
  }
  addGate(
    'F10',
    '100% pure organic MVP mode & zero blogger hard-boundary violations',
    policyViolations.length === 0,
    { policyViolations }
  );

  // F11: Schema completeness & zero NaN
  const schemaErrors = [];
  for (const b of rawList) {
    const res = validateTopicBriefShape(b, { requireStage0Fields });
    if (!res.ok) schemaErrors.push({ topic_id: b.topic_id || 'UNKNOWN', errors: res.errors });
  }
  const hasNaN = /\bNaN\b/.test(JSON.stringify(rawList));
  addGate(
    'F11',
    'Strict TopicBrief schema valid and zero NaN',
    schemaErrors.length === 0 && !hasNaN,
    { schemaErrors, hasNaN }
  );

  // F12: Per-blogger daily diversity (>=2 mix buckets AND >=2 templates per blogger)
  const lowDiversity = [];
  for (const m of bloggerMemories) {
    const list = rawList.filter((b) => b.blogger_id === m.blogger_id);
    const buckets = new Set(list.map((x) => x.mix_bucket));
    const tpls = new Set(list.map((x) => x.recommended_template));
    if (buckets.size < 2 || tpls.size < 2) {
      lowDiversity.push({ blogger: m.name, buckets: [...buckets], templates: [...tpls] });
    }
  }
  addGate(
    'F12',
    'Per-blogger daily diversity (>=2 mix buckets and >=2 templates)',
    lowDiversity.length === 0,
    { lowDiversity }
  );

  const passedGates = gates.filter((g) => g.pass).length;
  return {
    auditedAt: new Date().toISOString(),
    date,
    passedGates,
    totalGates: gates.length,
    allPassed: passedGates === gates.length,
    gates,
  };
}
