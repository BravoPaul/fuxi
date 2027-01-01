import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { validateTopicBriefShape } from '../schemas/topic-brief.schema.mjs';
import {
  isV3Brief,
  readBrief,
  findForbiddenKeysInBrief,
  detectLayoutLeakTexts,
} from '../lib/brief-accessors.mjs';
import { classifyHookTransferability, evaluateHookSubjectCompatibility } from '../engine/hook-taxonomy.mjs';
import { checkBloggerTopicCooldown } from '../bridges/load-topic-decisions.mjs';

function buildEvidenceIndex(cleanedSignals) {
  const index = new Map();
  for (const h of cleanedSignals.hotwords || []) index.set(h.ev_id, { kind: 'hotword', row: h });
  for (const p of cleanedSignals.searchProbes || []) index.set(p.ev_id, { kind: p.mismatchQuarantined ? 'mismatch' : 'search', row: p });
  for (const c of cleanedSignals.controlProbes || []) index.set(c.ev_id, { kind: 'control', row: c });
  for (const b of cleanedSignals.benchmarks || []) index.set(b.ev_id, { kind: 'benchmark', row: b });
  for (const m of cleanedSignals.competitors || []) index.set(m.ev_id, { kind: 'competitor', row: m });
  for (const s of cleanedSignals.skus || []) index.set(s.ev_id, { kind: 'sku', row: s });
  // v5.0 F08: Index verified eligible actions, loaded external signals, and evergreen angle-bank bricks
  for (const a of cleanedSignals.eligibleActions || []) {
    if (a?.action_id) index.set(`EV-ACT-${a.action_id}`, { kind: 'action', row: a });
  }
  for (const ext of cleanedSignals.externalSignals || []) {
    if (ext?.signal_id) index.set(ext.signal_id, { kind: 'external_signal', row: ext });
  }
  for (const ang of cleanedSignals.angleRecords || []) {
    if (ang?.angle_id) index.set(ang.angle_id, { kind: 'angle_brick', row: ang });
  }
  return index;
}

const RE_SLIDE_SCRIPT = /(?:^|[\s→>、,;，；(（])P[1-6]\s*[→:：\-]|第\s*[1-6一二三四五六]\s*页|Slide\s*[1-6]/i;

export const RE_COMPETITOR_CATCHPHRASE_CLICHE = /嚼碎喂饭|喂饭版|一分钟速通|一分钟看懂|保姆级喂饭|手把手喂饭|喂饭攻略|喂饭教程|一篇讲清|一篇说透|一篇看懂|全网最全/;

export function stripCompetitorCatchphrases(text = '') {
  return String(text || '')
    .replace(/[（(]\s*(?:嚼碎喂饭|喂饭版|保姆级喂饭|手把手喂饭|喂饭攻略|喂饭教程)\s*[）)]/g, '')
    .replace(/(?:嚼碎喂饭|喂饭版|一分钟速通|一分钟看懂|保姆级喂饭|手把手喂饭|喂饭攻略|喂饭教程|一篇讲清|一篇说透|一篇看懂|全网最全)[!！:：·\s]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const BARRIER_ONLY_NO_ANTIAGING_SKUS = new Set([
  'winona_cream',
  'curel_moisture_cream',
  'dr_yu_barrier_cream',
  'cetaphil_cream_tub',
  'lrp_b5_plus',
  'cerave_pm',
  'cerave_hydrating',
]);

const HEADLINE_PRODUCT_ANCHORS = [
  ['果酸水', /果酸水|乳糖酸水|hfp_lactobionic/i],
  ['极光水', /极光水|lancome_clarifique/i],
  ['神仙水', /神仙水|skii_fte/i],
  ['大白罐', /大白罐|cetaphil_cream_tub|丝塔芙/i],
  ['黑绷带', /黑绷带|hr_black_bandage/i],
  ['白绷带', /白绷带|hr_white_bandage/i],
  ['小棕瓶', /小棕瓶|el_anr_serum/i],
  ['小黑瓶', /小黑瓶|lancome_genifique/i],
  ['小灯泡', /小灯泡|skii_genoptics/i],
  ['智妍', /智妍|el_revitalizing_cream/i],
  ['特护霜', /特护霜|winona_tolerance/i],
  ['双抗', /双抗|proya_double_antiox/i],
  ['红宝石', /红宝石|proya_ruby/i],
  ['色修', /色修|skinceuticals_phyto/i],
  ['小金瓶', /小金瓶|anessa|安热沙/i],
  ['紫熨斗', /紫熨斗|loreal_eye_cream/i],
  ['小蜜罐', /小蜜罐|loreal_honey_cream/i],
  ['超红瓶', /超红瓶|olay_super_red/i],
  ['小白瓶', /小白瓶|olay_prox/i],
  ['白泥', /白泥|科颜氏/i],
  ['DUO+', /duo\+|lrp_duo_plus/i],
  ['B5', /\bb5\b|lrp_b5/i],
  ['HFP', /\bhfp\b/i],
  ['修丽可', /修丽可|skinceuticals/i],
  ['理肤泉', /理肤泉|lrp_/i],
  ['玉泽', /玉泽|dr_yu/i],
  ['薇诺娜', /薇诺娜|winona/i],
  ['珂润', /珂润|curel/i],
  ['至本', /至本|zhiben/i],
  ['逐本', /逐本|zhuben/i],
  ['芙丽芳丝', /芙丽芳丝|freeplus/i],
  ['溪木源', /溪木源|ximuyuan/i],
  ['珀莱雅', /珀莱雅|proya/i],
  ['欧莱雅', /欧莱雅|loreal/i],
  ['雅诗兰黛', /雅诗兰黛|el_/i],
  ['兰蔻', /兰蔻|lancome/i],
  ['赫莲娜', /赫莲娜|\bhr\b|hr_/i],
  ['海蓝之谜', /海蓝之谜|lamer/i],
  ['大宝', /大宝|dabao/i],
  ['优斐斯', /优斐斯|uface/i],
  ['科兰黎', /科兰黎|galenic/i],
  ['安热沙', /安热沙|anessa/i],
  ['林清轩', /林清轩|linqingxuan/i],
  ['适乐肤', /适乐肤|cerave/i],
  ['丝塔芙', /丝塔芙|cetaphil/i],
  ['博乐达', /博乐达|broda/i],
  ['宝拉珍选', /宝拉珍选|paula/i],
  ['达尔肤', /达尔肤|dr_?wu/i],
  ['敷尔佳', /敷尔佳|fujia|fuerjia/i],
  ['绽妍', /绽妍|zhanyan/i],
  ['可复美', /可复美|comfy/i],
];

const HEADLINE_CATEGORY_CHECKS = [
  ['洁面', /洁面|洗面奶|洗面霜/, /洁面|洗面|洁肤/],
  ['卸妆', /卸妆油|卸妆膏|卸妆水/, /卸妆|洁肤液|粉水/],
  ['防晒', /防晒霜|防晒乳|防晒/, /防晒|小金瓶|anessa|mistine/i],
  ['眼霜', /眼霜/, /眼部|眼霜|眼精华|紫熨斗/],
  ['护手霜', /护手霜/, /护手|手足|润肤脂/],
  ['润唇膏', /润唇膏|唇膏/, /唇部|润唇|唇膏|晶冻/],
  ['身体乳', /身体乳/, /身体|润肤|大白罐/],
  ['面膜', /泥膜|面膜/, /面膜|泥膜|敷料|白泥/],
];

export function checkTitleSkuConsistency(brief, skuObj) {
  const b = readBrief(brief) || brief;
  if (!skuObj || !b || b.primary_sku_id === 'general_skincare') return { ok: true, violations: [] };
  const secondaryNames = (b.secondary_skus || []).map((s) => `${s?.sku_id || ''} ${s?.name || ''}`).join(' ');
  const allowedBlob = [
    skuObj.sku_id || '',
    skuObj.brand || '',
    skuObj.product_name || skuObj.name || '',
    skuObj.category || '',
    skuObj.version_change_or_promo || '',
    b.primary_sku_name || '',
    secondaryNames,
  ].join(' ');
  const headlineText = `${b.title_directions?.[0] || ''} ${b.ctr_hook?.core_hook || ''}`;
  const violations = [];

  for (const [token, matchRe] of HEADLINE_PRODUCT_ANCHORS) {
    const tokenRe = /^[A-Za-z+]+$/.test(token)
      ? new RegExp(`(?<![A-Za-z])${token.replace(/[+]/g, '\\+')}(?![A-Za-z])`, 'i')
      : new RegExp(token, 'i');
    if (tokenRe.test(headlineText) && !matchRe.test(allowedBlob)) {
      violations.push(`TITLE_ANCHOR_MISMATCH:${token}!=${skuObj.sku_id}`);
    }
  }
  for (const [label, headRe, skuRe] of HEADLINE_CATEGORY_CHECKS) {
    if (headRe.test(headlineText) && !skuRe.test(allowedBlob)) {
      violations.push(`TITLE_CATEGORY_MISMATCH:${label}!=${skuObj.category || skuObj.sku_id}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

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
  allowSkip = false,
  requireStage0Fields = false,
  allowLegacyV2 = false,
  topicDecisions = null,
}) {
  const effectiveMinPerBlogger = allowSkip ? 0 : minPerBlogger;
  const gates = [];
  const addGate = (id, name, pass, detail) => gates.push({ id, name, pass: Boolean(pass), detail });
  const evIndex = buildEvidenceIndex(cleanedSignals);
  const skuById = new Map((cleanedSignals.skus || []).map((s) => [s.sku_id, s]));
  const memById = new Map(bloggerMemories.map((m) => [m.blogger_id, m]));
  const rawList = Array.isArray(briefs) ? briefs : [];
  const views = rawList.map((raw) => ({ raw, b: readBrief(raw) })).filter((x) => x.b);
  const enforceV3 = !allowLegacyV2 || views.every((x) => x.b.isV3);

  // F01: >= effectiveMinPerBlogger topics per active blogger (allowSkip permits 0..3)
  const countByBlogger = {};
  for (const m of bloggerMemories) countByBlogger[m.blogger_id] = 0;
  for (const { b } of views) {
    if (countByBlogger[b.blogger_id] !== undefined) countByBlogger[b.blogger_id]++;
  }
  const underfilled = Object.entries(countByBlogger).filter(([, c]) => c < effectiveMinPerBlogger);
  addGate(
    'F01',
    allowSkip ? 'Per-blogger topic count valid (allowSkip mode: 0..3)' : `Every active blogger has >= ${effectiveMinPerBlogger} topic briefs`,
    underfilled.length === 0 && rawList.length >= bloggerMemories.length * effectiveMinPerBlogger,
    { totalBriefs: rawList.length, allowSkip, allSkipped: allowSkip && rawList.length === 0, countByBlogger, underfilled }
  );

  // F02: Zero duplicate topic_id, title_directions, or core_angle
  const idSet = new Set();
  const titleSet = new Set();
  const angleSet = new Set();
  const dupIds = [], dupTitles = [], dupAngles = [];
  for (const { b } of views) {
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
  for (const { b } of views) {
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
  for (const { b } of views) {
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
    if (topicDecisions) {
      const hookRef = (b.evidence_refs || []).find((r) => /^EV-0[23]-/.test(r)) || null;
      const cd = checkBloggerTopicCooldown(topicDecisions, b.blogger_id, {
        primarySkuId: b.primary_sku_id,
        title: b.title_directions?.[0] || '',
        hookEvId: hookRef,
      });
      if (cd.blocked) {
        sameSkuViolations.push({ blogger: b.blogger_name, sku: b.primary_sku_id, cooldownType: cd.cooldownType, reason: cd.reason, curr: b.topic_id });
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
  for (const { b } of views) {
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

  // F06: Zero XHS medical ban words + zero layout/skin leaks in v3 ctr_hook/core_thesis (or zero T10 on legacy v2)
  const t10Hits = views.filter(({ raw, b }) => !b.isV3 && raw.recommended_template === 'T10').map(({ b }) => b.topic_id);
  const layoutLeakHits = enforceV3
    ? views.flatMap(({ raw, b }) => (b.isV3 ? detectLayoutLeakTexts(raw).map((h) => `${b.topic_id}:${h}`) : []))
    : [];
  const banWordHits = views
    .filter(({ b }) => verticalConfig.RE_PLATFORM_BAN_RISK.test([b.core_thesis, b.angle_stance, ...(b.title_directions || []), b.ctr_hook.core_hook, b.ctr_hook.sub_hook].join(' ')))
    .map(({ b }) => b.topic_id);
  const clicheHits = [];
  const titleSkuHits = [];
  const hookCompatHits = [];
  if (enforceV3) {
    for (const { b } of views) {
      const copyTexts = [...(b.title_directions || []), b.ctr_hook?.core_hook || '', b.ctr_hook?.sub_hook || ''].join(' ');
      if (RE_COMPETITOR_CATCHPHRASE_CLICHE.test(copyTexts)) {
        const m = copyTexts.match(RE_COMPETITOR_CATCHPHRASE_CLICHE);
        clicheHits.push(`${b.topic_id}:${m?.[0] || 'cliche'}`);
      }
      const sku = b.primary_sku_id && b.primary_sku_id !== 'general_skincare' ? skuById.get(b.primary_sku_id) : null;
      if (sku) {
        const cons = checkTitleSkuConsistency(b, sku);
        if (!cons.ok) titleSkuHits.push(`${b.topic_id}:${cons.violations.join('|')}`);
        const headlineHook = `${b.title_directions?.[0] || ''} ${b.ctr_hook?.core_hook || ''}`;
        if (/垮脸|抗老|紧致|松弛|法令纹/.test(headlineHook) && BARRIER_ONLY_NO_ANTIAGING_SKUS.has(b.primary_sku_id)) {
          hookCompatHits.push(`${b.topic_id}:ANTIAGING_HOOK_ON_BARRIER_ONLY(${b.primary_sku_id})`);
        }
      }
      for (const ref of b.evidence_refs || []) {
        const ev = evIndex.get(ref);
        if (!ev || (ev.kind !== 'benchmark' && ev.kind !== 'competitor')) continue;
        if (ev.row.ad_risk_level === 'hard_ad_rejected' || ev.row.signal_bucket === 'hard_ad_rejected') {
          hookCompatHits.push(`${b.topic_id}:${ref}:HARD_AD_REJECTED`);
          continue;
        }
        const hookMeta = ev.row.hook_meta || classifyHookTransferability(ev.row);
        if (hookMeta.tier === 'L0_NOISE') {
          hookCompatHits.push(`${b.topic_id}:${ref}:L0_NOISE`);
          continue;
        }
        if (hookMeta.tier === 'L2_MECHANISM_BOUND' && sku) {
          const compat = evaluateHookSubjectCompatibility(hookMeta, sku, {
            contentArchetype: b.content_archetype,
            hasVersionControversy: Boolean(sku.has_version_controversy),
          });
          if (!compat.compatible) {
            hookCompatHits.push(`${b.topic_id}:${ref}:${compat.reason}`);
          }
        }
      }
    }
  }
  addGate(
    'F06',
    enforceV3
      ? 'Zero XHS platform-ban medical words, zero layout/skin leaks, zero catchphrase cliches, and 100% title-SKU consistency'
      : 'Zero T10 untagged filler and zero XHS platform-ban medical words (viral hooks allowed)',
    t10Hits.length === 0 && layoutLeakHits.length === 0 && banWordHits.length === 0 && hookCompatHits.length === 0 && clicheHits.length === 0 && titleSkuHits.length === 0,
    { t10Hits, layoutLeakHits, banWordHits, hookCompatHits, clicheHits, titleSkuHits }
  );

  // F07: Zero banned dead queries & zero header_list_mismatch=yes tagged as sweet spot
  const bannedHits = [];
  const mismatchAbuse = [];
  for (const { b } of views) {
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

  // F08: Anti-hallucination evidence check
  const missingRefs = [];
  const fakePainpoints = [];
  for (const { b } of views) {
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

  // F09: Strict Topic Brief Contract boundary check (no slide scripts, no >140c thesis, no downstream visual/asset keys on v3)
  const boundaryViolations = [];
  for (const { raw, b } of views) {
    const checkText = `${b.core_thesis || ''} ${b.angle_stance || ''}`;
    if (RE_SLIDE_SCRIPT.test(checkText)) {
      boundaryViolations.push(`${b.topic_id}:SLIDE_BY_SLIDE_OUTLINE_DETECTED`);
    }
    if (String(b.core_thesis || '').length > 140) {
      boundaryViolations.push(`${b.topic_id}:CORE_THESIS_TOO_LONG(${b.core_thesis.length})`);
    }
    if (enforceV3) {
      for (const fk of findForbiddenKeysInBrief(raw)) {
        boundaryViolations.push(`${b.topic_id}:FORBIDDEN_DOWNSTREAM_FIELD(${fk})`);
      }
    } else if ('slide_blueprint_4to6p' in raw || 'full_copy' in raw || 'page_scripts' in raw) {
      boundaryViolations.push(`${b.topic_id}:FORBIDDEN_DOWNSTREAM_FIELD`);
    }
  }
  addGate(
    'F09',
    'Strict Topic Brief Contract boundary (no P1..P6 slide scripts or downstream skin/template/asset fields)',
    boundaryViolations.length === 0,
    { boundaryViolations }
  );

  // F10: Pure organic MVP mode & physical shooting boundaries (NO locked_skins validation!)
  const policyViolations = [];
  for (const { raw, b } of views) {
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
    const noFace = Boolean(mem.positioning_capsule?.no_face ?? mem.activeHardConstraints.some((c) => /不露脸/.test(c)));
    if (noFace && /真人出镜|露脸对比|怼脸实拍|正脸出镜/.test(`${b.angle_stance} ${b.core_thesis} ${(b.title_directions || []).join(' ')}`)) {
      policyViolations.push(`${b.topic_id}:VIOLATES_NO_FACE_BOUNDARY`);
    }
    if (enforceV3 && b.isV3 && noFace) {
      const citesAmateur = (b.evidence_refs || []).some((ref) => evIndex.get(ref)?.kind === 'benchmark' && evIndex.get(ref)?.row?.signal_bucket === 'amateur_pain_mine');
      if (citesAmateur && b.ctr_hook.no_face_adapted !== true) {
        policyViolations.push(`${b.topic_id}:UNADAPTED_AMATEUR_PAIN_ON_NO_FACE_BLOGGER`);
      }
    }
    const homeOnly = Boolean(mem.positioning_capsule?.home_only ?? mem.activeHardConstraints.some((c) => /不拍门店|仅居家/.test(c)));
    if (homeOnly && /去专柜实拍|门店探店拍摄|线下柜台合影/.test(`${b.angle_stance} ${b.core_thesis}`)) {
      policyViolations.push(`${b.topic_id}:VIOLATES_HOME_ONLY_BOUNDARY`);
    }
    if (enforceV3 && b.isV3) {
      const cap = mem.positioning_capsule || {};
      const sku = b.primary_sku_id && b.primary_sku_id !== 'general_skincare' ? skuById.get(b.primary_sku_id) : null;
      if (sku && (cap.max_price_tier === '中端150-400' || cap.price_tier_focus === 'affordable_mid') && String(sku.price_tier || '').includes('贵妇')) {
        policyViolations.push(`${b.topic_id}:PRICE_TIER_CEILING_EXCEEDED(${b.primary_sku_id}:${sku.price_tier})`);
      }
    }
    if (!enforceV3 && !b.isV3 && raw.recommended_skin_id && Array.isArray(mem.locked_skins) && mem.locked_skins.length > 0) {
      const validSkinIds = new Set(mem.locked_skins.map((s) => s.skin_id));
      if (!validSkinIds.has(raw.recommended_skin_id)) {
        policyViolations.push(`${b.topic_id}:INVALID_SKIN_ID(${raw.recommended_skin_id})`);
      }
    }
  }
  addGate(
    'F10',
    '100% pure organic MVP mode & zero blogger physical shooting-boundary violations',
    policyViolations.length === 0,
    { policyViolations }
  );

  // F11: Schema completeness & zero NaN (enforces v3.0 5-block + structured PK secondary_skus when !allowLegacyV2)
  const schemaErrors = [];
  for (const raw of rawList) {
    const res = validateTopicBriefShape(raw, { requireStage0Fields, allowLegacyV2 });
    if (!res.ok) schemaErrors.push({ topic_id: raw.topic_id || 'UNKNOWN', errors: res.errors });
  }
  const hasNaN = /\bNaN\b/.test(JSON.stringify(rawList));
  addGate(
    'F11',
    enforceV3 ? 'Strict v3.0 5-block schema valid (incl. structured PK secondary_skus) and zero NaN' : 'Strict TopicBrief schema valid and zero NaN',
    schemaErrors.length === 0 && !hasNaN,
    { schemaErrors, hasNaN }
  );

  // F12: Per-blogger 3D content diversity (>=2 mix_bucket, >=2 content_archetype, >=2 interaction_goal on v3; adaptive when <=1 brief in allowSkip)
  const lowDiversity = [];
  for (const m of bloggerMemories) {
    const list = views.filter(({ b }) => b.blogger_id === m.blogger_id).map(({ b }) => b);
    if (list.length <= 1 && (allowSkip || effectiveMinPerBlogger <= 1)) {
      continue;
    }
    const buckets = new Set(list.map((x) => x.mix_bucket).filter(Boolean));
    if (enforceV3) {
      const archs = new Set(list.map((x) => x.content_archetype).filter(Boolean));
      const goals = new Set(list.map((x) => x.interaction_goal).filter(Boolean));
      if (buckets.size < 2 || archs.size < 2 || goals.size < 2) {
        lowDiversity.push({ blogger: m.name, buckets: [...buckets], content_archetypes: [...archs], interaction_goals: [...goals] });
      }
    } else {
      const tpls = new Set(list.map((x) => x.recommended_template).filter(Boolean));
      if (buckets.size < 2 || tpls.size < 2) {
        lowDiversity.push({ blogger: m.name, buckets: [...buckets], templates: [...tpls] });
      }
    }
  }
  addGate(
    'F12',
    enforceV3
      ? 'Per-blogger 3D diversity (>=2 mix_bucket, >=2 content_archetype, >=2 interaction_goal)'
      : 'Per-blogger daily diversity (>=2 mix buckets and >=2 templates)',
    lowDiversity.length === 0,
    { lowDiversity }
  );

  const passedGates = gates.filter((g) => g.pass).length;
  return {
    auditedAt: new Date().toISOString(),
    date,
    schemaVersion: enforceV3 ? '3.0' : '2.0',
    passedGates,
    totalGates: gates.length,
    allPassed: passedGates === gates.length,
    gates,
  };
}
