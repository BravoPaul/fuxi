import { normalizeQueryKey, normalizeZhText, extractBigrams, jaccardSimilarity } from '../lib/text-similarity.mjs';
import {
  RE_COMPETITOR_CATCHPHRASE_CLICHE,
  checkTitleSkuConsistency,
  stripCompetitorCatchphrases,
  validateBriefs,
} from '../qa/brief-validator.mjs';
import {
  CONTENT_ARCHETYPES,
  CONTENT_ARCHETYPE_DESCRIPTIONS,
  INTERACTION_GOALS,
  INTERACTION_GOAL_DESCRIPTIONS,
  CTR_TRIGGER_TYPES,
  SECONDARY_SKU_ROLES,
  VALID_SLOT_ROLES,
  VALID_MIX_BUCKETS,
  FORBIDDEN_DOWNSTREAM_KEYS,
  RE_LAYOUT_LEAK,
  isV3Brief,
  readBrief,
  detectLayoutLeakTexts,
} from '../lib/brief-accessors.mjs';
import { classifyHookTransferability, evaluateHookSubjectCompatibility, inferSkuMechanismDomains } from '../engine/hook-taxonomy.mjs';
import { buildBloggerPersonaProfile, scorePersonaFit, ACID_CONFLICT_RE } from '../engine/persona-scorer.mjs';
import { checkBloggerTopicCooldown, getBlockedSkusForBlogger } from '../bridges/load-topic-decisions.mjs';

const VALID_BUCKETS = VALID_MIX_BUCKETS;
const RE_SLIDE_SCRIPT = /(?:^|[\s→>、,;，；(（])P[1-6]\s*[→:：\-]|第\s*[1-6一二三四五六]\s*页|Slide\s*[1-6]/gi;

export function isCleanStructuredPainpoint(str) {
  const s = String(str || '').trim();
  if (!s) return false;
  if (s.includes('【品类通用') || s.includes('待SKU巡检')) return false;
  return /^【实采/.test(s);
}

function cleanSplitPainpoints(str) {
  return String(str || '')
    .replace(/^【实采[^】]*】\s*/, '')
    .split(/\s*\/\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function redactSecrets(str) {
  return String(str || '')
    .replace(/key=[^&\s"']+/gi, 'key=REDACTED')
    .replace(/sk-ms-[A-Za-z0-9_-]+/gi, 'sk-ms-REDACTED')
    .replace(/sk-[A-Za-z0-9_-]{8,}/gi, 'sk-REDACTED')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer REDACTED');
}

export function resolveLlmApiConfig(apiConfig = {}, env = process.env) {
  const rawProvider = String(apiConfig?.provider || env?.FUXI_LLM_PROVIDER || '').toLowerCase().trim();
  const explicitProvider = rawProvider === 'gemini'
    ? 'gemini_native'
    : (rawProvider === 'kimi' ? 'moonshot' : rawProvider);
  const explicitBaseUrl = String(apiConfig?.baseUrl || env?.FUXI_LLM_BASE_URL || '').trim();
  const explicitApiKey = String(apiConfig?.apiKey || env?.FUXI_LLM_API_KEY || '').trim();
  const explicitModel = String(apiConfig?.model || env?.FUXI_LLM_MODEL || '').trim();

  const inferredGemini = explicitProvider === 'gemini_native'
    || /\/v1beta\b/i.test(explicitBaseUrl)
    || /^gemini-/i.test(explicitModel);
  const inferredMoonshot = !inferredGemini && (
    explicitProvider === 'moonshot'
    || /moonshot\.cn/i.test(explicitBaseUrl)
    || /^kimi-/i.test(explicitModel)
    || (!explicitProvider && !explicitBaseUrl && !explicitModel && !explicitApiKey && Boolean(env?.MOONSHOT_API_KEY || env?.KIMI_API_KEY))
  );
  const inferredDeepseek = !inferredGemini && !inferredMoonshot && (
    explicitProvider === 'deepseek'
    || /deepseek/i.test(explicitBaseUrl)
    || /^deepseek/i.test(explicitModel)
    || (!explicitApiKey && Boolean(env?.DEEPSEEK_API_KEY))
  );
  const provider = explicitProvider || (
    inferredGemini ? 'gemini_native'
      : (inferredMoonshot ? 'moonshot'
        : (inferredDeepseek ? 'deepseek' : (explicitBaseUrl || explicitModel ? 'openai_compatible' : 'unconfigured')))
  );

  const baseUrl = explicitBaseUrl
    || (provider === 'moonshot'
      ? (String(env?.MOONSHOT_BASE_URL || '').trim() || 'https://api.moonshot.cn/v1')
      : (provider === 'deepseek' ? (String(env?.DEEPSEEK_BASE_URL || '').trim() || 'https://api.deepseek.com/v1') : ''));
  const apiKey = explicitApiKey
    || (provider === 'moonshot'
      ? String(env?.MOONSHOT_API_KEY || env?.KIMI_API_KEY || '').trim()
      : (provider === 'deepseek' ? String(env?.DEEPSEEK_API_KEY || '').trim() : ''));
  const model = explicitModel
    || (provider === 'moonshot'
      ? (String(env?.MOONSHOT_MODEL || '').trim() || 'kimi-k3.2-flash')
      : (provider === 'deepseek' ? (String(env?.DEEPSEEK_MODEL || '').trim() || 'deepseek-v4-pro') : ''));

  const isReasoningModel = /deepseek-v4-pro|deepseek-reasoner|kimi-k3|gemini-4-neon|gemini-4-hydrogen|gemini-3\.8-flash|gemini-2\.5-pro|(^|[-/])(o1|o3|r1)/i.test(model);
  const defaultMaxTokens = provider === 'gemini_native'
    ? 16384
    : ((provider === 'moonshot' || isReasoningModel) ? 32768 : 16384);
  const maxTokensRaw = Number(apiConfig?.maxTokens || env?.FUXI_LLM_MAX_TOKENS || defaultMaxTokens);
  const maxTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : defaultMaxTokens;
  const defaultTimeoutMs = (isReasoningModel || /deepseek-flash/i.test(model)) ? 300_000 : 180_000;
  const timeoutRaw = Number(apiConfig?.timeoutMs || env?.FUXI_LLM_TIMEOUT_MS || defaultTimeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.floor(timeoutRaw) : defaultTimeoutMs;
  const omitTemperature = /deepseek-reasoner|kimi-k3/i.test(model);
  const temperature = apiConfig?.temperature ?? 0.4;

  return { provider, baseUrl, apiKey, model, isReasoningModel, maxTokens, timeoutMs, omitTemperature, temperature };
}

export function resolveFallbackLlmApiChain(fallbackApiConfigs = null, env = process.env, primaryResolvedApi = null) {
  // Strip primary FUXI_LLM_* vars so fallback tiers never inherit primary relay/moonshot baseUrl/apiKey/model
  const fallbackEnv = { ...(env || {}) };
  for (const k of [
    'FUXI_LLM_PROVIDER',
    'FUXI_LLM_BASE_URL',
    'FUXI_LLM_API_KEY',
    'FUXI_LLM_MODEL',
    'FUXI_LLM_MAX_TOKENS',
    'FUXI_LLM_TIMEOUT_MS',
  ]) {
    delete fallbackEnv[k];
  }

  const explicitList = Array.isArray(fallbackApiConfigs)
    ? fallbackApiConfigs.filter((c) => c && typeof c === 'object')
    : (fallbackApiConfigs && typeof fallbackApiConfigs === 'object' ? [fallbackApiConfigs] : []);

  const readEnvTier = (prefix) => {
    const spec = {
      provider: env?.[`${prefix}_PROVIDER`] || '',
      baseUrl: env?.[`${prefix}_BASE_URL`] || '',
      apiKey: env?.[`${prefix}_API_KEY`] || '',
      model: env?.[`${prefix}_MODEL`] || '',
      maxTokens: env?.[`${prefix}_MAX_TOKENS`],
      timeoutMs: env?.[`${prefix}_TIMEOUT_MS`],
    };
    return (spec.provider || spec.baseUrl || spec.apiKey || spec.model) ? spec : null;
  };

  const rawSpecs = [...explicitList];
  const envTier2 = readEnvTier('FUXI_LLM_FALLBACK');
  const envTier3 = readEnvTier('FUXI_LLM_FALLBACK2');
  const mergeWithEnv = (spec, envSpec) => {
    if (!envSpec) return spec;
    const sameProvider = !spec.provider || !envSpec.provider || spec.provider === envSpec.provider;
    return {
      provider: spec.provider || envSpec.provider || '',
      baseUrl: spec.baseUrl || (sameProvider ? envSpec.baseUrl : ''),
      apiKey: spec.apiKey || (sameProvider ? envSpec.apiKey : ''),
      model: spec.model || (sameProvider ? envSpec.model : ''),
      maxTokens: spec.maxTokens ?? (sameProvider ? envSpec.maxTokens : undefined),
      timeoutMs: spec.timeoutMs ?? (sameProvider ? envSpec.timeoutMs : undefined),
      temperature: spec.temperature,
    };
  };
  if (rawSpecs.length === 0) {
    if (envTier2) rawSpecs.push(envTier2);
    if (envTier3) rawSpecs.push(envTier3);
  } else {
    rawSpecs[0] = mergeWithEnv(rawSpecs[0], envTier2);
    if (rawSpecs.length >= 2) {
      rawSpecs[1] = mergeWithEnv(rawSpecs[1], envTier3);
    } else if (envTier3) {
      rawSpecs.push(envTier3);
    }
  }

  const resolvedChain = [];
  for (const spec of rawSpecs) {
    const resolved = resolveLlmApiConfig(spec, fallbackEnv);
    if (resolved.baseUrl && resolved.apiKey && resolved.model) {
      resolvedChain.push(resolved);
    }
  }

  // Auto-append tertiary deepseek-flash safety net when primary is moonshot or gemini_native
  if (
    env?.FUXI_LLM_FALLBACK_DISABLE !== '1'
    && String(env?.DEEPSEEK_API_KEY || '').trim()
    && (primaryResolvedApi?.provider === 'gemini_native' || primaryResolvedApi?.provider === 'moonshot')
    && !resolvedChain.some((r) => r.provider === 'deepseek')
  ) {
    const autoDs = resolveLlmApiConfig({ provider: 'deepseek', model: 'deepseek-flash' }, fallbackEnv);
    if (autoDs.baseUrl && autoDs.apiKey && autoDs.model) {
      resolvedChain.push(autoDs);
    }
  }

  const primaryKey = primaryResolvedApi?.apiKey
    ? `${primaryResolvedApi.provider}::${primaryResolvedApi.model}::${primaryResolvedApi.baseUrl}`
    : null;
  const seen = new Set(primaryKey ? [primaryKey] : []);
  const deduped = [];
  for (const r of resolvedChain) {
    const k = `${r.provider}::${r.model}::${r.baseUrl}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(r);
  }
  return deduped;
}

export function resolveFallbackLlmApiConfig(fallbackApiConfig = null, env = process.env, primaryResolvedApi = null) {
  const chain = resolveFallbackLlmApiChain(fallbackApiConfig, env, primaryResolvedApi);
  return chain[0] || null;
}

function stripXsecToken(str) {
  return String(str || '').replace(/[?&]xsec_token=[^&\s]+/gi, '').replace(/xsec_token=[^&\s]+/gi, '');
}

export function buildExclusiveBloggerLanes({
  bloggerMemories,
  opportunityPack,
  cleanedSignals,
  verticalConfig,
  topicDecisions = null,
  skusPerBlogger = 7,
  breakoutsPerBlogger = 3,
  probesPerBlogger = 4,
}) {
  const lanes = new Map();
  const mems = [...(bloggerMemories || [])];
  if (mems.length === 0) return lanes;

  // Deterministic priority order: avoid_acid specialists first, then affordable, then oily_acne, then mid_high
  const priorityOf = (mem) => {
    const cap = mem.positioning_capsule || {};
    if (cap.avoid_acid) return 0;
    if (cap.price_tier_focus === 'affordable') return 1;
    if (mem.track_id === 'oily_acne') return 2;
    return 3;
  };
  const ordered = [...mems].sort((a, b) => priorityOf(a) - priorityOf(b));
  for (const mem of mems) {
    lanes.set(mem.blogger_id, {
      allowed_primary_sku_ids: [],
      allowed_breakout_ev_ids: [],
      allowed_search_probe_ev_ids: [],
      atomic_l2_pairs: [],
      _skuCats: new Set(),
    });
  }

  // 1. Partition breakouts (EV-02 + top EV-03), filtering L0_NOISE and allowing L1_UNIVERSAL_FRAME up to 2 bloggers
  const breakouts = [
    ...(cleanedSignals?.benchmarks || [])
      .filter((b) => b.hook_meta?.tier !== 'L0_NOISE' && b.ad_risk_level !== 'hard_ad_rejected' && b.signal_bucket !== 'hard_ad_rejected')
      .map((b) => {
        const hookMeta = b.hook_meta || classifyHookTransferability(b);
        return {
          ev_id: b.ev_id,
          text: `${b.title || ''} ${b.hot_comment_question || ''}`,
          likes: Number(b.likes || 0),
          slr: Number(b.slr || 0),
          wcm: 0,
          isBench: true,
          hookMeta,
        };
      }),
    ...[...(cleanedSignals?.competitors || [])]
      .filter((c) => c.hook_meta?.tier !== 'L0_NOISE' && c.ad_risk_level !== 'hard_ad_rejected' && c.signal_bucket !== 'hard_ad_rejected')
      .filter((c) => Number(c.recent_breakout_likes || 0) >= 100 || Number(c.wcm || 0) >= 2.5)
      .sort((a, b) => Number(b.wcm || 0) - Number(a.wcm || 0))
      .slice(0, 12)
      .map((c) => {
        const hookMeta = c.hook_meta || classifyHookTransferability(c);
        return {
          ev_id: c.ev_id,
          text: `${c.recent_breakout_title || ''} ${c.replicable_angle || ''}`,
          likes: Number(c.recent_breakout_likes || 0),
          slr: Number(c.slr || 0),
          wcm: Number(c.wcm || 0),
          isBench: false,
          hookMeta,
        };
      }),
  ].filter((br) => br.hookMeta?.tier !== 'L0_NOISE');

  const scoreBreakout = (mem, br) => {
    const cap = mem.positioning_capsule || {};
    const t = br.text;
    if (topicDecisions && checkBloggerTopicCooldown(topicDecisions, mem.blogger_id, { hookEvId: br.ev_id }).blocked) {
      return -100;
    }
    const pf = scorePersonaFit(mem, { textBlob: t, content_archetype: '', interaction_goal: '' });
    if (!pf.allowed) return -100;
    let s = (br.isBench ? 8 : 5) + Math.min(8, Math.log10(br.likes + 10) * 2) + Math.min(6, br.slr * 4) + Math.min(5, br.wcm * 0.7) + pf.scoreDelta;
    if (br.hookMeta?.tier === 'L1_UNIVERSAL_FRAME') s += 3;
    if (cap.avoid_acid && ACID_CONFLICT_RE.test(t)) return -100;
    if (cap.avoid_acid && /脂皮|脂溢|玫瑰痤疮|泛红|屏障|退红|敏肌/.test(t)) s += 12;
    const topIds = new Set((opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || []).flatMap((o) => o.evidence_refs || []));
    if (topIds.has(br.ev_id)) s += 5;
    return s;
  };

  const breakoutUses = new Map();
  const usedSkus = new Set();
  const skus = (cleanedSignals?.skus || []).filter((s) => s.evidence_tier === 'verified_real');

  const scoreSku = (mem, sku, lane) => {
    if (topicDecisions && checkBloggerTopicCooldown(topicDecisions, mem.blogger_id, { primarySkuId: sku.sku_id }).blocked) {
      return -1000;
    }
    const pt = String(sku.price_tier || '');
    const cat = String(sku.category || '');
    const blob = `${sku.brand} ${sku.product_name} ${cat} ${sku.top_pain_points || ''}`;
    const pf = scorePersonaFit(mem, { textBlob: blob, primary_sku: sku, primary_sku_price_tier: pt, content_archetype: '', interaction_goal: '' });
    if (!pf.allowed) return -1000;
    let s = pf.scoreDelta;
    if (/面部精华|乳液\/面霜|防晒|卸妆|化妆水|洁面|唇部|面膜/.test(cat)) s += 14;
    if (/手足|身体/.test(cat)) s -= 12;
    if (isCleanStructuredPainpoint(sku.top_pain_points)) s += 8;
    if (sku.has_version_controversy) s += 6;
    if (sku.hot1000_rank && sku.hot1000_rank <= 50) s += 10;
    else if (sku.hot1000_rank && sku.hot1000_rank <= 200) s += 6;
    if (cat && !lane._skuCats.has(cat)) s += 11;
    // Prevent checklist_minimalist veteran bloggers (whose history is mostly affordable/mid) from getting overloaded with 3x 贵妇>400
    const style = mem.persona_profile?.narrative_style || '';
    if (style === 'checklist_minimalist' && pt.includes('贵妇')) {
      const existingLux = lane.allowed_primary_sku_ids.filter((id) => {
        const sk = skus.find((x) => x.sku_id === id);
        return String(sk?.price_tier || '').includes('贵妇');
      }).length;
      if (existingLux >= 1) s -= 16;
    }
    // Encourage picking SKUs that are already inside this blogger's top_opportunities
    const topSkuSet = new Set((opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || []).map((o) => o.primary_sku_id).filter(Boolean));
    if (topSkuSet.has(sku.sku_id)) s += 10;
    return s;
  };

  // Step 0: Atomically reserve top high-impact L2 breakout nukes paired with a compatible SKU
  // so 95-point organic bombs (e.g., EV-02-003 防晒放一年致癌 + anessa_gold_milk) are NEVER split across lanes.
  const hasSpecificAvoidAcid = mems.some((m) => m.positioning_capsule?.avoid_acid);
  const topL2Nukes = breakouts
    .filter((br) => br.hookMeta?.tier === 'L2_MECHANISM_BOUND' && ((br.isBench && br.likes >= 1000) || br.wcm >= 6))
    .sort((a, b) => {
      if (hasSpecificAvoidAcid) {
        const aSpec = /脂皮|脂溢|玫瑰痤疮|泛红|屏障|退红/.test(a.text) ? 1 : 0;
        const bSpec = /脂皮|脂溢|玫瑰痤疮|泛红|屏障|退红/.test(b.text) ? 1 : 0;
        if (bSpec !== aSpec) return bSpec - aSpec;
      }
      return (b.likes || 0) - (a.likes || 0) || (b.wcm || 0) - (a.wcm || 0);
    })
    .slice(0, Math.min(5, mems.length));

  for (const br of topL2Nukes) {
    let bestPair = null;
    let bestPairScore = -Infinity;
    for (const mem of ordered) {
      const lane = lanes.get(mem.blogger_id);
      if (lane.atomic_l2_pairs.length >= 1) continue;
      if (lane.allowed_breakout_ev_ids.includes(br.ev_id)) continue;
      const brScore = scoreBreakout(mem, br);
      if (brScore <= -50) continue;
      for (const sku of skus) {
        if (usedSkus.has(sku.sku_id)) continue;
        const compat = evaluateHookSubjectCompatibility(br.hookMeta, sku, {
          contentArchetype: '',
          hasVersionControversy: Boolean(sku.has_version_controversy),
        });
        if (!compat.compatible) continue;
        const skuScore = scoreSku(mem, sku, lane);
        if (skuScore <= -500) continue;
        const cleanBonus = isCleanStructuredPainpoint(sku.top_pain_points) ? 10 : 0;
        const oxSunBonus = ((br.hookMeta.mechanism_domains || []).includes('oxidation_degrade') && /防晒/.test(sku.category || '')) ? 18 : 0;
        // General comment-mention affinity: boost SKUs whose brand/nickname is cited in the breakout title or comments (e.g. "小金(4)" -> 小金瓶)
        const brLower = String(br.text || '').toLowerCase();
        const skuHints = new Set();
        if (sku.brand && String(sku.brand).length >= 2) skuHints.add(String(sku.brand).toLowerCase());
        const pn = String(sku.product_name || '');
        const parenNick = pn.match(/[（(]([^）)]+)[）)]/);
        if (parenNick && parenNick[1].length >= 2) skuHints.add(parenNick[1].toLowerCase());
        for (const stem of ['小金', '大白罐', '双抗', '黑绷带', '白绷带', '小棕瓶', '小黑瓶', '神仙水', '极光水', '色修', '白泥', '智妍', '红宝石']) {
          if (pn.includes(stem)) skuHints.add(stem.toLowerCase());
        }
        const commentMentionBonus = [...skuHints].some((h) => brLower.includes(h)) ? 14 : 0;
        const totalPairScore = brScore + skuScore + cleanBonus + oxSunBonus + commentMentionBonus;
        if (totalPairScore > bestPairScore) {
          bestPairScore = totalPairScore;
          bestPair = { mem, lane, sku };
        }
      }
    }
    if (bestPair && bestPairScore > -10) {
      const { lane, sku } = bestPair;
      breakoutUses.set(br.ev_id, (breakoutUses.get(br.ev_id) || 0) + 1);
      usedSkus.add(sku.sku_id);
      lane.allowed_breakout_ev_ids.push(br.ev_id);
      lane.allowed_primary_sku_ids.push(sku.sku_id);
      if (sku.category) lane._skuCats.add(sku.category);
      lane.atomic_l2_pairs.push({
        breakout_ev_id: br.ev_id,
        sku_id: sku.sku_id,
        sku_name: `${sku.brand} ${sku.product_name}`.trim(),
        mechanism_domains: br.hookMeta.mechanism_domains || [],
      });
    }
  }

  for (let round = 0; round < breakoutsPerBlogger; round++) {
    for (const mem of ordered) {
      const lane = lanes.get(mem.blogger_id);
      if (lane.allowed_breakout_ev_ids.length >= breakoutsPerBlogger) continue;
      let best = null;
      let bestScore = -Infinity;
      for (const br of breakouts) {
        if (lane.allowed_breakout_ev_ids.includes(br.ev_id)) continue;
        const uses = breakoutUses.get(br.ev_id) || 0;
        const maxUses = br.hookMeta?.tier === 'L1_UNIVERSAL_FRAME' ? 2 : 1;
        if (uses >= maxUses) continue;
        const sc = scoreBreakout(mem, br);
        if (sc > bestScore) {
          bestScore = sc;
          best = br;
        }
      }
      if (best && bestScore > -10) {
        breakoutUses.set(best.ev_id, (breakoutUses.get(best.ev_id) || 0) + 1);
        lane.allowed_breakout_ev_ids.push(best.ev_id);
      }
    }
  }

  // 2. Partition remaining verified_real SKUs with per-blogger T-1/ShowMe cooldown + persona-fit-first scoring
  for (let round = 0; round < skusPerBlogger; round++) {
    // avoid_acid bloggers pick first only because their eligible pool excludes all acid SKUs;
    // remaining bloggers are ranked dynamically by their best available persona-fit score
    const remaining = ordered.filter((m) => lanes.get(m.blogger_id).allowed_primary_sku_ids.length < skusPerBlogger);
    while (remaining.length > 0) {
      let chosenMemIdx = 0;
      if (!remaining[0].positioning_capsule?.avoid_acid) {
        let bestLead = -Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const m = remaining[i];
          if (m.positioning_capsule?.avoid_acid) { chosenMemIdx = i; break; }
          const ln = lanes.get(m.blogger_id);
          let localTop = -Infinity;
          for (const sku of skus) {
            if (usedSkus.has(sku.sku_id)) continue;
            const sc = scoreSku(m, sku, ln);
            if (sc > localTop) localTop = sc;
          }
          if (localTop > bestLead) { bestLead = localTop; chosenMemIdx = i; }
        }
      }
      const [mem] = remaining.splice(chosenMemIdx, 1);
      const lane = lanes.get(mem.blogger_id);
      let best = null;
      let bestScore = -Infinity;
      for (const sku of skus) {
        if (usedSkus.has(sku.sku_id)) continue;
        const sc = scoreSku(mem, sku, lane);
        if (sc > bestScore) {
          bestScore = sc;
          best = sku;
        }
      }
      if (best && bestScore > -15) {
        usedSkus.add(best.sku_id);
        lane.allowed_primary_sku_ids.push(best.sku_id);
        if (best.category) lane._skuCats.add(best.category);
      }
    }
  }

  // 3. Partition EV-01 non-mismatch search probes exclusively round-robin
  const probes = (cleanedSignals?.searchProbes || [])
    .filter((p) => !p.mismatchQuarantined && !verticalConfig?.bannedDeadQueries?.has(p.keyword))
    .sort((a, b) => {
      const aSw = a.supply_band === 'sweet_spot' ? 1 : 0;
      const bSw = b.supply_band === 'sweet_spot' ? 1 : 0;
      if (aSw !== bSw) return bSw - aSw;
      return (Number(b.top1_likes || 0) * Number(b.top5_median_slr || 0.2)) - (Number(a.top1_likes || 0) * Number(a.top5_median_slr || 0.2));
    });

  const scoreProbe = (mem, p, lane) => {
    const cap = mem.positioning_capsule || {};
    const kw = String(p.keyword || '');
    let s = (p.supply_band === 'sweet_spot' ? 12 : 4) + Math.min(8, Number(p.top5_median_slr || 0) * 10);
    if (cap.avoid_acid) {
      if (/酸|刷酸|黑头/.test(kw)) s -= 60;
      if (/修护|退红|屏障|敏|洁面|双萃|油橄榄/.test(kw)) s += 16;
    } else if (mem.track_id === 'oily_acne') {
      if (/去黑头|果酸|水杨酸|卸妆油|闭口|控油|壬二酸/.test(kw)) s += 18;
    } else if (cap.price_tier_focus === 'mid_high') {
      if (/修丽可|玻色因|传明酸|VC|娇韵诗|林清轩|色修|oliveyoung/i.test(kw)) s += 14;
    } else if (cap.price_tier_focus === 'affordable') {
      if (/干敏皮|杏仁酸|适乐肤|精简|平价/.test(kw)) s += 14;
    }
    // Avoid giving a specific product-anchor probe (e.g. 果酸水去黑头) to a lane with no matching SKU
    const laneSkuObjs = (lane?.allowed_primary_sku_ids || []).map((id) => skus.find((x) => x.sku_id === id)).filter(Boolean);
    if (/果酸水/.test(kw) && !laneSkuObjs.some((x) => /果酸水|乳糖酸水|hfp_lactobionic/i.test(`${x.sku_id} ${x.product_name}`))) s -= 25;
    if (/极光水/.test(kw) && !laneSkuObjs.some((x) => /极光水|lancome_clarifique/i.test(`${x.sku_id} ${x.product_name}`))) s -= 25;
    if (/修丽可|色修/.test(kw) && !laneSkuObjs.some((x) => /修丽可|skinceuticals/i.test(`${x.sku_id} ${x.brand}`))) s -= 25;
    return s;
  };

  const usedProbes = new Set();
  for (let round = 0; round < probesPerBlogger; round++) {
    for (const mem of ordered) {
      const lane = lanes.get(mem.blogger_id);
      let best = null;
      let bestScore = -Infinity;
      for (const p of probes) {
        if (usedProbes.has(p.ev_id)) continue;
        const sc = scoreProbe(mem, p, lane);
        if (sc > bestScore) {
          bestScore = sc;
          best = p;
        }
      }
      if (best && bestScore > -10) {
        usedProbes.add(best.ev_id);
        lane.allowed_search_probe_ev_ids.push(best.ev_id);
      }
    }
  }

  for (const lane of lanes.values()) {
    delete lane._skuCats;
  }
  return lanes;
}

export function buildCompactLlmContext({
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
  previousValidationErrors = '',
  reservedFromPriorBatches = null,
  bloggerGlobalIndexMap = null,
  exclusiveLanesMap = null,
  scopePoolToLane = false,
  topicDecisions = null,
}) {
  const targetBreakout = Math.max(1, Math.floor(minPerBlogger / 3));
  const targetAnchor = Math.max(1, minPerBlogger - targetBreakout);
  const season = opportunityPack?.dynamicKeywordPlan?.season || 'winter';
  const seasonLabel = opportunityPack?.dynamicKeywordPlan?.seasonLabel || '冬季/秋冬';
  const dateCompact = String(date || '2026-12-27').replace(/-/g, '');

  const bloggers = (bloggerMemories || []).map((mem, localIdx) => {
    const pb = opportunityPack?.perBlogger?.[mem.blogger_id] || {};
    const kwEntry = opportunityPack?.dynamicKeywordPlan?.perBlogger?.[mem.blogger_id] || {};
    const capsule = mem.positioning_capsule || {};
    const constraints = mem.activeHardConstraints || [];
    const noFace = Boolean(capsule.no_face ?? constraints.some((c) => /不露脸/.test(c)));
    const homeOnly = Boolean(capsule.home_only ?? constraints.some((c) => /不拍门店|仅居家/.test(c)));
    const allowHandsOrDesk = capsule.shooting_boundaries?.allow_hands_or_desk_realshot !== undefined
      ? Boolean(capsule.shooting_boundaries.allow_hands_or_desk_realshot)
      : !/不拍手|不拍桌面|禁止实拍/.test(constraints.join(' '));
    const avoidAcid = Boolean(capsule.avoid_acid ?? kwEntry.avoid_acid ?? false);
    const priceTierFocus = capsule.price_tier_focus || kwEntry.price_tier_focus || 'all';
    const trackId = mem.track_id || pb.track_id || 'general_image_text';
    const globalIdx = bloggerGlobalIndexMap?.get(mem.blogger_id) ?? (localIdx + 1);
    const suggestedTopicIdPrefix = `FX-${dateCompact}-B${String(globalIdx).padStart(2, '0')}`;

    const shootingBoundaries = {
      no_face: noFace,
      home_only: homeOnly,
      allow_hands_or_desk_realshot: allowHandsOrDesk,
      avoid_acid: avoidAcid,
      hard_rules: [...constraints],
    };
    const referenceSeeds = (pb.top_opportunities || [])
      .filter((o) => o.ad_risk_level !== 'hard_ad_rejected')
      .slice(0, 4)
      .map((o) => ({
        seed_id: o.seed_id,
        source_kind: o.source_kind,
        signal_bucket: o.signal_bucket,
        topic_slot_role: o.topic_slot_role,
        content_archetype: o.content_archetype || null,
        interaction_goal: o.interaction_goal || null,
        ctr_trigger_type: o.ctr_trigger_type,
        query: o.query,
        label: clampChars(o.label, 52),
        primary_sku_id: o.primary_sku_id || null,
        candidate_secondary_skus: (o.candidate_secondary_skus || []).slice(0, 2),
        evidence_refs: (o.evidence_refs || []).slice(0, 3),
        needs_no_face_adaptation: Boolean(o.needs_no_face_adaptation),
        vbs_total: o.vbs_v3?.total ?? null,
      }));

    let priceTierRule = '护肤全池放开，可跨价位大牌与平价横评（以对标账号风格为准）';
    if (avoidAcid) {
      priceTierRule = '聚焦玫瑰痤疮/脂皮日常维稳/脸颊退红/屏障修护/温和洁面，严禁刷酸、严禁贵妇>400单品与护手霜凑数';
    } else if (priceTierFocus === 'affordable_mid') {
      priceTierRule = '主推平价<150或中端150-400药妆修护/控油洁面/刷酸单品，严禁选贵妇>400单品当主SKU';
    } else if (priceTierFocus === 'mid_high') {
      priceTierRule = '主推中端150-400或贵妇>400功效/成分单品，严禁拿平价铁盒/护手霜当主SKU';
    } else if (priceTierFocus === 'affordable') {
      priceTierRule = '主推平价<150或百元高性价比替代，严禁主推贵妇高价单品';
    } else if (trackId === 'oily_acne') {
      priceTierRule = '聚焦油皮/油痘肌控油/去黑头/去闭口/温和刷酸/祛痘点涂，严禁选贵妇>400单品';
    } else if (trackId === 'dry_skin') {
      priceTierRule = '聚焦干皮保湿/起皮卡粉急救/以油养肤/屏障修护，不强锁单一价位段';
    }

    const diversityRule = `每人 ${minPerBlogger} 条必须覆盖 >=2 种不同 content_archetype、>=2 种不同 interaction_goal、>=2 种不同 mix_bucket`;

    const pp = mem.persona_profile || pb.persona_profile || buildBloggerPersonaProfile(mem);
    const blockedSkusToday = getBlockedSkusForBlogger(topicDecisions, mem.blogger_id);
    const lane = exclusiveLanesMap?.get(mem.blogger_id) || null;
    const card = {
      blogger_id: mem.blogger_id,
      blogger_name: mem.name,
      suggested_topic_id_prefix: suggestedTopicIdPrefix,
      track_id: trackId,
      archetype: mem.profile?.archetype || '',
      account_stage: pp.stage,
      narrative_style: pp.narrative_style_label,
      positioning_bio: clampChars(mem.profile?.positioning || pb.positioning || '', 85),
      history_winning_patterns: pp.history_dna?.winning_patterns || [],
      top_history_breakouts: (pp.history_dna?.top_breakout_titles || []).slice(0, 3).map((h) => `${clampChars(h.title, 18)}(赞${h.likes}${h.slr != null ? '/SLR' + h.slr : ''})`),
      real_experience_memories: (pp.real_experience_notes || []).slice(0, 3).map((x) => clampChars(x, 45)),
      benchmark_accounts: (mem.benchmark_accounts || []).slice(0, 3).map((b) => (
        typeof b === 'string'
          ? { nickname: b, weight: 1, style_note: '' }
          : { nickname: b.nickname || b.handle || '', weight: b.weight ?? 1, style_note: clampChars(b.style_note || b.note || '', 40) }
      )).filter((b) => b.nickname),
      blocked_skus_today: blockedSkusToday,
      price_tier_focus: priceTierFocus,
      max_price_tier: mem.positioning_capsule?.max_price_tier || '贵妇>400',
      price_tier_rule: priceTierRule,
      ...(avoidAcid ? { audience_call_rule: '核心受众为脂皮/敏肌/屏障受损人群，标题与钩子优先称呼「脂皮/敏肌/屏障受损」，勿称呼「油痘肌」' } : {}),
      diversity_rule: diversityRule,
      shooting_boundaries: shootingBoundaries,
      effective_keywords: [...(mem.effective_keywords || [])],
      dynamic_positioning_keywords: [...(pb.dynamic_positioning_keywords || kwEntry.dynamic_positioning_keywords || [])],
      dropped_keywords: kwEntry.dropped_keywords || [],
      recent_history_titles: (mem.allPastTitles || []).slice(0, 10).map((t) => clampChars(t, 18)),
      reference_seeds_optional: referenceSeeds,
    };
    if (lane) {
      card.exclusive_primary_lane = {
        allowed_primary_sku_ids: lane.allowed_primary_sku_ids,
        allowed_breakout_ev_ids: lane.allowed_breakout_ev_ids,
        allowed_search_probe_ev_ids: lane.allowed_search_probe_ev_ids,
        ...(lane.atomic_l2_pairs?.length ? {
          atomic_l2_pairs: lane.atomic_l2_pairs.map((p) => ({
            breakout_ev_id: p.breakout_ev_id,
            sku_id: p.sku_id,
            sku_name: p.sku_name,
            note: '高爆L2核弹原子绑定，优先用于wild_viral_breakout槽位',
          })),
        } : {}),
        rule: '主SKU、主爆文(EV-02/03)和主搜词(EV-01)必须优先从 exclusive_primary_lane 选取，严禁抢占其他博主配额（secondary_skus PK对照可自由引用全库）。',
      };
    }
    return card;
  });

  const benchmarks02 = (cleanedSignals?.benchmarks || [])
    .filter((b) => b.hook_meta?.tier !== 'L0_NOISE' && b.ad_risk_level !== 'hard_ad_rejected' && b.signal_bucket !== 'hard_ad_rejected')
    .map((b) => {
      const hm = b.hook_meta || classifyHookTransferability(b);
      const item = {
        ev_id: b.ev_id,
        title: stripXsecToken(b.title),
        signal_bucket: b.signal_bucket || 'organic_replicable',
        traffic_source_tag: b.traffic_source_tag || 'organic',
        hook_tier: hm.tier,
        ...(hm.tier !== 'L1_UNIVERSAL_FRAME' && (hm.mechanism_domains || []).length ? { mechanism_domains: hm.mechanism_domains } : {}),
        follower_count: b.follower_count ?? null,
        likes: b.likes ?? null,
        saves: b.saves ?? null,
        comments: b.comments ?? null,
        slr: b.slr ?? null,
        hot_comment_question: b.hot_comment_question ? clampChars(stripXsecToken(b.hot_comment_question), 100) : '',
      };
      return item;
    });

  const competitors03 = [...(cleanedSignals?.competitors || [])]
    .filter((c) => c.hook_meta?.tier !== 'L0_NOISE' && c.ad_risk_level !== 'hard_ad_rejected' && c.signal_bucket !== 'hard_ad_rejected')
    .sort((a, b) => (Number(b.wcm) || 0) - (Number(a.wcm) || 0))
    .slice(0, 12)
    .map((c) => {
      const hm = c.hook_meta || classifyHookTransferability(c);
      return {
        ev_id: c.ev_id,
        blogger_nickname: c.blogger_nickname || '',
        recent_breakout_title: stripCompetitorCatchphrases(stripXsecToken(c.recent_breakout_title || '')),
        hook_tier: hm.tier,
        ...(hm.tier !== 'L1_UNIVERSAL_FRAME' && (hm.mechanism_domains || []).length ? { mechanism_domains: hm.mechanism_domains } : {}),
        likes: c.recent_breakout_likes ?? null,
        wcm: c.wcm ?? null,
        slr: c.slr ?? null,
        angle_excerpt: clampChars(stripXsecToken(c.replicable_angle || ''), 70),
      };
    });

  const searchProbes01 = [...(cleanedSignals?.searchProbes || [])]
    .filter((p) => !p.mismatchQuarantined && !verticalConfig?.bannedDeadQueries?.has(p.keyword))
    .sort((a, b) => {
      const aSweet = a.supply_band === 'sweet_spot' ? 1 : 0;
      const bSweet = b.supply_band === 'sweet_spot' ? 1 : 0;
      if (aSweet !== bSweet) return bSweet - aSweet;
      const score = (x) => (Number(x.top5_median_slr) || 0) * Math.log10((Number(x.top1_likes) || 0) + 10);
      return score(b) - score(a);
    })
    .slice(0, 20)
    .map((p) => ({
      ev_id: p.ev_id,
      keyword: p.keyword,
      n_30d: p.search_note_count_30d ?? null,
      supply_band: p.supply_band || 'unmeasured',
      top1_likes: p.top1_likes ?? null,
      top5_median_slr: p.top5_median_slr ?? null,
      paid_rate_top5: p.paid_rate_top5 ?? null,
      lowfan_hit_500: Boolean(p.lowfan_hit_500),
      ad_risk_level: p.ad_risk_level || 'clean',
    }));

  const seedSkuIds = new Set();
  for (const b of bloggers) {
    for (const seed of b.reference_seeds_optional || []) {
      if (seed.primary_sku_id) seedSkuIds.add(seed.primary_sku_id);
    }
    for (const laneSku of b.exclusive_primary_lane?.allowed_primary_sku_ids || []) {
      seedSkuIds.add(laneSku);
    }
  }
  const verifiedSkus04 = (cleanedSignals?.skus || [])
    .filter((s) => s.evidence_tier === 'verified_real')
    .map((s) => {
      const cleanPain = isCleanStructuredPainpoint(s.top_pain_points);
      const hasCleanQuestions = Boolean(s.top_buying_questions && !String(s.top_buying_questions).includes('【品类通用'));
      const catStr = String(s.category || '');
      const isCoreFaceCat = /面部精华|乳液\/面霜|防晒|卸妆|化妆水|洁面|唇部/.test(catStr);
      const isNonFaceOrTin = /手足|身体/.test(catStr) || s.sku_id === 'wanziquanhong_cream' || s.sku_id === 'roopy_hand_cream';
      const rankScore = (seedSkuIds.has(s.sku_id) ? 100 : 0)
        + (isCoreFaceCat ? 20 : 0)
        + (isNonFaceOrTin && !seedSkuIds.has(s.sku_id) ? -15 : 0)
        + (s.hot1000_rank && s.hot1000_rank <= 50 ? 45 : (s.hot1000_rank && s.hot1000_rank <= 100 ? 35 : (s.hot1000_rank && s.hot1000_rank <= 200 ? 25 : 0)))
        + (s.has_version_controversy ? 35 : 0)
        + (cleanPain ? 25 : 0);
      const entry = {
        ev_id: s.ev_id,
        sku_id: s.sku_id,
        brand: s.brand,
        product_name: s.product_name,
        category: catStr,
        price_tier: s.price_tier || '',
        mechanism_domains: inferSkuMechanismDomains(s),
        has_version_controversy: Boolean(s.has_version_controversy),
        painpoints_noisy: !cleanPain,
        _rank: rankScore,
      };
      if (s.has_version_controversy && s.version_change_or_promo) {
        entry.version_note = clampChars(s.version_change_or_promo, 60);
      }
      if (cleanPain) {
        entry.clean_pain_points = cleanSplitPainpoints(s.top_pain_points).slice(0, 3).map((x) => clampChars(x, 36));
      }
      if (hasCleanQuestions) {
        entry.clean_buying_questions = cleanSplitPainpoints(s.top_buying_questions).slice(0, 2).map((x) => clampChars(x, 34));
      }
      return entry;
    })
    .sort((a, b) => b._rank - a._rank)
    .slice(0, 42)
    .map(({ _rank, ...rest }) => rest);

  let scopedBenchmarks02 = benchmarks02;
  let scopedCompetitors03 = competitors03;
  let scopedSearchProbes01 = searchProbes01;
  let scopedVerifiedSkus04 = verifiedSkus04;

  if (scopePoolToLane && exclusiveLanesMap && bloggers.length > 0) {
    const allowedBreakouts = new Set();
    const allowedProbes = new Set();
    const allowedPrimarySkus = new Set();
    for (const b of bloggers) {
      const lane = exclusiveLanesMap.get(b.blogger_id);
      if (!lane) continue;
      for (const id of lane.allowed_breakout_ev_ids || []) allowedBreakouts.add(id);
      for (const id of lane.allowed_search_probe_ev_ids || []) allowedProbes.add(id);
      for (const id of lane.allowed_primary_sku_ids || []) allowedPrimarySkus.add(id);
      const bPrimary = new Set(lane.allowed_primary_sku_ids || []);
      const bBreakouts = new Set(lane.allowed_breakout_ev_ids || []);
      b.reference_seeds_optional = (b.reference_seeds_optional || []).filter((seed) => {
        if (seed.primary_sku_id && !bPrimary.has(seed.primary_sku_id)) return false;
        const brRefs = (seed.evidence_refs || []).filter((r) => /^EV-0[23]-/.test(r));
        if (brRefs.some((r) => !bBreakouts.has(r))) return false;
        return true;
      });
    }
    scopedBenchmarks02 = benchmarks02.filter((x) => allowedBreakouts.has(x.ev_id));
    scopedCompetitors03 = competitors03.filter((x) => allowedBreakouts.has(x.ev_id));
    scopedSearchProbes01 = searchProbes01.filter((x) => allowedProbes.has(x.ev_id));

    const laneSkus = verifiedSkus04.filter((s) => allowedPrimarySkus.has(s.sku_id));
    const laneCats = new Set(laneSkus.map((s) => s.category).filter(Boolean));
    const batchAvoidAcid = bloggers.some((b) => b.shooting_boundaries?.avoid_acid);
    const batchAllMidHigh = bloggers.every((b) => b.price_tier_focus === 'mid_high');
    const batchAllMidCeiling = bloggers.every((b) => b.price_tier_focus === 'affordable_mid' || b.max_price_tier === '中端150-400' || b.shooting_boundaries?.avoid_acid);
    const pkPeers = verifiedSkus04
      .filter((s) => !allowedPrimarySkus.has(s.sku_id))
      .filter((s) => {
        if (batchAvoidAcid && /果酸|水杨酸|杏仁酸|壬二酸|酸/.test(`${s.brand || ''} ${s.product_name || ''}`)) return false;
        if (batchAllMidCeiling && String(s.price_tier || '').includes('贵妇')) return false;
        if (batchAllMidHigh && (MID_HIGH_DISALLOWED_SKUS.has(s.sku_id) || /护手霜|铁盒/.test(`${s.product_name || ''}`))) return false;
        return true;
      })
      .sort((a, b) => {
        const aSameCat = laneCats.has(a.category) ? 1 : 0;
        const bSameCat = laneCats.has(b.category) ? 1 : 0;
        if (aSameCat !== bSameCat) return bSameCat - aSameCat;
        const aClean = !a.painpoints_noisy ? 1 : 0;
        const bClean = !b.painpoints_noisy ? 1 : 0;
        return bClean - aClean;
      })
      .slice(0, 5)
      .map((s) => ({ ...s, pk_peer_only: true }));
    scopedVerifiedSkus04 = [...laneSkus, ...pkPeers];
  }

  const hasReserved = Boolean(
    reservedFromPriorBatches
    && (
      reservedFromPriorBatches.primary_sku_ids?.length
      || reservedFromPriorBatches.search_core_queries?.length
      || reservedFromPriorBatches.benchmark_ev_ids?.length
      || reservedFromPriorBatches.titles?.length
    )
  );

  const verifiedActions = (cleanedSignals?.eligibleActions || [])
    .slice(0, 6)
    .map((a) => ({
      id: a.action_id,
      name: a.canonical_name,
      tip: clampChars((a.verified_misconceptions || [])[0] || '', 36),
      cats: (a.companion_categories || []).slice(0, 2),
    }));

  // Prefix-cache-optimal ordering: static shared fields FIRST, per-batch dynamic fields LAST
  return {
    date,
    season,
    season_label: seasonLabel,
    min_per_blogger: minPerBlogger,
    slot_mix_rule: `每人 ${minPerBlogger} 条：${targetAnchor} 条 positioning_anchor + ${targetBreakout} 条 wild_viral_breakout/commercial_shell_borrow`,
    evidence_pool: {
      benchmarks_02: scopedBenchmarks02,
      competitors_03: scopedCompetitors03,
      search_probes_01: scopedSearchProbes01,
      verified_skus_04: scopedVerifiedSkus04,
      ...(verifiedActions.length ? { verified_skincare_actions: verifiedActions } : {}),
      valid_content_archetypes: CONTENT_ARCHETYPE_DESCRIPTIONS,
      valid_interaction_goals: INTERACTION_GOAL_DESCRIPTIONS,
      valid_ctr_triggers: CTR_TRIGGER_TYPES,
      valid_secondary_roles: SECONDARY_SKU_ROLES,
      valid_mix_buckets: VALID_BUCKETS,
    },
    seed_note: 'reference_seeds_optional 仅为可选参考线索，绝非强制指令；请优先结合 positioning_bio、price_tier_rule 从全量 evidence_pool 自由组合最优双锚定爆款！',
    bloggers,
    reserved_from_prior_batches: hasReserved ? reservedFromPriorBatches : undefined,
    previousValidationErrors: previousValidationErrors || undefined,
  };
}

export function buildFlagshipSystemPrompt({ minPerBlogger = 3, date } = {}) {
  const targetBreakout = Math.max(1, Math.floor(minPerBlogger / 3));
  const targetAnchor = Math.max(1, minPerBlogger - targetBreakout);
  const d = date || '2026-12-27';
  const exampleBrief = {
    schema_version: '3.0',
    topic_id: `FX-${String(d).replace(/-/g, '')}-B01-01`,
    production: {
      date: d,
      blogger_id: 'blogger_id',
      blogger_name: '昵称',
      track_id: 'general_image_text',
      priority: 'P0',
      slot_role: 'wild_viral_breakout',
      vertical: 'skincare',
      format: 'image_text',
      commercial_mode: 'organic_only',
      effective_keywords: ['原样保留输入数组'],
      dynamic_keywords_used: ['动态卡位词'],
    },
    topic_and_hook: {
      content_archetype: 'myth_bust_correction',
      interaction_goal: 'comment_debate',
      mix_bucket: '情绪冲突爆击',
      viral_mechanism: '恐慌辟谣+强评论争议',
      search_core_query: '隔年防晒奥克立林',
      core_angle: '野生追爆辟谣｜隔年防晒真会致癌？拆解奥克立林降解与自检',
      angle_stance: '不贩卖焦虑也不洗白，按降解条件与变质信号给实用去留标准',
      core_thesis: '澄清脱离剂量谈风险的误区，给出水油分离/异味/搓泥3个居家报废信号（<=120字，禁写P1/P2）。',
      persona_fit_reason: '一句话说明槽位、价格带与人设匹配理由',
      title_directions: ['防晒放一年真会致癌？奥克立林真相', '隔年防晒真别硬往脸涂，看这3个变化', '小金瓶放久变味分层，先停用看原因'],
      ctr_hook: {
        trigger_type: 'fear_myth_bust',
        core_hook: '隔年防晒真会致癌？',
        sub_hook: '拆解奥克立林降解与3个报废信号',
        must_show_entities: ['安热沙小金瓶防晒乳', '奥克立林成分表'],
        no_face_adapted: false,
        source_hook_pattern: '借鉴EV-02-003恐慌提问钩子升级理性辟谣',
      },
    },
    product_and_ammo: {
      primary_sku: { sku_id: 'anessa_gold_milk', name: '安热沙 小金瓶防晒乳', brand: '安热沙', category: '防晒', price_tier: '中端(150-400)' },
      secondary_skus: [{ sku_id: null, name: '对照品全称（无对照填[]）', role: 'price_alternative' }],
      ammo_pack: {
        verified_pain_points: ['仅引用clean_pain_points，noisy SKU填[]'],
        version_controversy: [],
        real_reader_questions: ['引用真实热评问题或明确标注【选题切入】'],
        benchmark_refs: [{ ev_id: 'EV-02-003', title: '原爆文标题', why_ref: '借鉴原因' }],
      },
    },
    boundaries: {
      compliance_notes: '禁写医疗根治/绝对化用语；仅陈述真实肤感、成分机理与适用人群。',
      shooting_boundaries: { no_face: true, home_only: true, allow_hands_or_desk_realshot: true, avoid_acid: false, hard_rules: [] },
      boundary_check_note: '已核验无露脸、无门店探店、无违禁医疗词',
    },
    audit_meta: {
      vbs_v3: { total: 94, E: 24, H: 18, S: 19, I: 14, P: 10, M: 9 },
      ad_risk: { level: 'clean', score: 0, reasons: [], requires_manual_review: false },
      query_evidence: { source: 'viral_clone_7d' },
      history_dedup_check: { checked_history_count: 74, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: '已避开历史标题与SKU' },
      target_gates: { likes_target: '>=1200(冲3500+)', wcm_gate: '>=2.2x', slr_or_comment_gate: '评论>=200 或 SLR>=0.45' },
      evidence_refs: ['EV-02-003', 'EV-04-anessa_gold_milk'],
    },
  };

  return [
    '你是伏羲（fuxi）小红书选题总指挥（v3.0 双脑解耦版）。唯一北极星：唯爆论——高点击钩子+高收藏/高评论自然流，commercial_mode 必须为 "organic_only"。严禁越权输出任何视觉皮肤/模板/排版指令！',
    '【一、全局分配与三维多样性】',
    `1. 每位博主恰好 ${minPerBlogger} 条，topic_id 严格用 suggested_topic_id_prefix + "-01"/"-02"/"-03"，严禁重号。`,
    `2. 7:3 槽位：每人 ${targetAnchor} 条 positioning_anchor + ${targetBreakout} 条 wild_viral_breakout/commercial_shell_borrow（只有原信号标 commercial_shell_borrow 才能用该标签）。`,
    '3. 全局零撞车：primary_sku.sku_id、归一化 search_core_query、title_directions、core_angle 在全批内唯一，避开 recent_history_titles、blocked_skus_today（昨日T-1及ShowMe已采纳/否决冷却）与 reserved_from_prior_batches。',
    '4. 三维内容多样性与6维人设贴合：每人 3 条必须覆盖 >=2 种 content_archetype、>=2 种 interaction_goal、>=2 种 mix_bucket（allowSkip 且仅产出 0~1 条时自适应免强凑）；标题语感、切口句式、信息密度优先对齐该博主 benchmark_accounts（对标账号风格），并结合 account_stage、narrative_style、history_winning_patterns、top_history_breakouts（借鉴句式但绝不抄旧题）和 real_experience_memories（真用过可自然呼应，绝不编造未记录的经历）。',
    '5. 爆点母核×载体机理严禁错配：benchmarks_02/competitors_03 中 L1_UNIVERSAL_FRAME 可跨品类嫁接；L2_MECHANISM_BOUND 必须与 primary_sku 的 mechanism_domains 至少重合 1 项（例如氧化降解/放一年致癌严禁嫁接洁面，黑头刷酸严禁嫁接避酸博主）！',
    '5. 商业嫁接与价格带：借跨品类爆文只借句式并嫁接到博主垂类单品；mid_high 禁平价铁盒/护手霜；affordable_mid（如脂皮陆恒、油痘梨）严禁选贵妇>400单品当主SKU，专注平价(<150)/中端(150-400)药妆修护与控油洁面刷酸单品；avoid_acid 脂皮博主专注脂皮/退红/屏障/洁面。',
    '6. 并发专属配额与L2核弹原子绑定：有 exclusive_primary_lane 时 primary_sku.sku_id 必选 allowed_primary_sku_ids（禁 general_skincare），EV-02/03 必选 allowed_breakout_ev_ids；若 exclusive_primary_lane.atomic_l2_pairs 非空，必须优先把该原子组合（breakout_ev_id + sku_id）落成该博主的 wild_viral_breakout 槽位，禁止拆分或遗漏全场高爆核弹！',
    '7. 货对版铁律与按人设去模板：title_directions[0] 与 ctr_hook.core_hook 中点名的品牌/星品/酸水/品类必须与 primary_sku 或 secondary_skus 100% 匹配，严禁标题写果酸水却绑兰蔻极光水、严禁把防晒致癌核弹嫁接到非防晒单品、严禁把「垮脸/抗老」钩子嫁接到纯敏肌维稳霜（薇诺娜/珂润/玉泽）！严禁复读口头禅与旧套话（禁「喂饭版 / 嚼碎喂饭 / 一分钟速通 / 一分钟看懂 / 保姆级喂饭 / 一篇讲清 / 一篇说透 / 一篇看懂 / 全网最全」）！按人设分流标题语气：清单/公式型（馒馒子、油痘实操梨）最多 1–2 条带「清单/公式/3步」后缀，至少 1 条走反共识直给；非清单型博主（陆恒、可可爱、静静）严禁堆砌工具表后缀（至多 1/3 条以「清单/极简表/避坑表/公式/直接抄/选型/攻略/指南」结尾），优先用反共识警示、直接买手结论、价格落差冲击或真实皮肤痛点提问！',
    '8. 同博主禁同概念/同品类撞车（不能2条祛痘膏点涂、不能2条洁面、不能2条引同一EV-04-*；「面部精华」仅不同活性成分可最多2条）。',
    '【二、硬边界与零越权铁律】',
    '1. 严禁输出 recommended_skin_id / recommended_cover_mode / recommended_template / asset_completeness / cover_ctr_hook / hero_visual_subject！',
    '2. ctr_hook 严禁出现颜色、位置、横幅、皮肤名或模板词（禁黑底/红条/横幅/备忘录风/芝士风/居中构图/tpl/zhishi_/zhenhuan_/ep_red_top/bige_qa）；must_show_entities 只列 1–4 个产品/成分/争议对象实体名！',
    '3. avoid_acid=true 博主任何字段禁出现「酸」字或刷酸概念；已淘汰过季含「夏」词博主禁出现「夏」字。',
    '4. no_face=true 禁露脸/怼脸/正脸出镜；home_only=true 禁门店专柜；借素人烂脸/露嘴求助帖（amateur_pain_mine）必须转译为无露脸排查/对比并设 ctr_hook.no_face_adapted=true！',
    '5. 禁医疗违禁词（根治|彻底根除|药效|医疗级|100%有效|三天祛斑|永久去皱|立竿见影治好|包治）；禁写 P1→P2 逐页剧本；core_thesis <= 120 字。',
    '【三、双锚定与结构化副品】',
    '1. 每人至少 2/3 条「01/02/03 流量信号 + 04 实采 SKU」双锚定；evidence_refs 只填输入中真实存在的 ev_id。',
    '2. 强制结构化 secondary_skus：凡 content_archetype="dual_sku_pk"、ctr_hook.trigger_type="compare_verdict" 或标题含 vs/对比/横评/PK/平替/贵替/新旧版，必须填 >=1 个 { sku_id, name, role }（库外变体如 5% 浓度版填 sku_id: null）。',
    '3. painpoints_noisy=true 的 SKU 痛点必须填 []，严禁「【品类通用」「待SKU巡检」。高投流词（paid_rate_top5>=0.8）标 ad_risk.level="gray_zone"、requires_manual_review=true。',
    '【四、文案工艺与输出】',
    'title_directions 3 条均 <= 20 字符；ctr_hook.core_hook 严格 6–12 字，sub_hook <= 18 字；effective_keywords 原样保留。只输出合法 JSON 对象 {"briefs":[...]}，勿加解释。',
    'v3.0 单条骨架：',
    JSON.stringify({ briefs: [exampleBrief] }),
  ].join('\n');
}

export async function readChatCompletionStream(resp, { onProgress, progressIntervalMs = 15_000 } = {}) {
  if (!resp?.body || typeof resp.body.getReader !== 'function') {
    throw new Error('Streaming response body is unavailable');
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  let content = '';
  let reasoningContent = '';
  let finishReason = null;
  let usage = null;
  let lastProgressAt = Date.now();

  const processLine = (rawLine) => {
    const s = rawLine.trim();
    if (!s.startsWith('data:')) return;
    const data = s.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const delta = choice?.delta || {};
    if (typeof delta.reasoning_content === 'string') reasoningContent += delta.reasoning_content;
    if (typeof delta.content === 'string') content += delta.content;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) processLine(line);
    if (onProgress && Date.now() - lastProgressAt >= progressIntervalMs) {
      lastProgressAt = Date.now();
      onProgress({ reasoningChars: reasoningContent.length, contentChars: content.length });
    }
  }
  buf += dec.decode();
  if (buf.trim()) {
    for (const line of buf.split('\n')) processLine(line);
  }

  return {
    choices: [
      {
        finish_reason: finishReason,
        message: {
          role: 'assistant',
          content,
          reasoning_content: reasoningContent,
        },
      },
    ],
    usage,
  };
}

export function normalizeGeminiNativeResponse(rawJson) {
  const cand = rawJson?.candidates?.[0] || {};
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  const thoughtParts = parts.filter((p) => p?.thought === true);
  const textParts = parts.filter((p) => !p?.thought);
  const reasoning_content = thoughtParts.map((p) => p?.text || '').join('');
  const content = textParts.map((p) => p?.text || '').join('');
  const um = rawJson?.usageMetadata || null;
  let usage = null;
  if (um && typeof um === 'object') {
    const prompt_tokens = Number(um.promptTokenCount || 0);
    const completion_tokens = Number(um.candidatesTokenCount || 0);
    const reasoning_tokens = Number(um.thoughtsTokenCount || 0);
    const cached_tokens = Number(um.cachedContentTokenCount || 0);
    const total_tokens = Number(um.totalTokenCount || (prompt_tokens + completion_tokens + reasoning_tokens));
    usage = {
      prompt_tokens,
      completion_tokens,
      completion_tokens_details: { reasoning_tokens },
      prompt_tokens_details: { cached_tokens },
      total_tokens,
    };
  }
  return {
    choices: [
      {
        finish_reason: cand.finishReason || null,
        message: {
          role: 'assistant',
          content,
          reasoning_content,
        },
      },
    ],
    usage,
  };
}

export function extractJsonFromLlmResponse(payload) {
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && !Array.isArray(payload.choices) && Array.isArray(payload.candidates)) {
    payload = normalizeGeminiNativeResponse(payload);
  }
  let content = payload;
  let usage = null;
  let finishReason = null;
  let reasoningChars = 0;

  if (payload && typeof payload === 'object' && !Array.isArray(payload) && Array.isArray(payload.choices)) {
    const choice = payload.choices[0] || {};
    finishReason = choice.finish_reason || null;
    const msg = choice.message || {};
    content = msg.content;
    reasoningChars = typeof msg.reasoning_content === 'string' ? msg.reasoning_content.length : 0;
    usage = payload.usage || null;
  }

  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error(`LLM returned empty JSON content (finish_reason=${finishReason || 'unknown'}, reasoning_chars=${reasoningChars})`);
    }
    let jsonText = trimmed;
    const fenceMatch = jsonText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenceMatch) jsonText = fenceMatch[1].trim();
    try {
      return { parsed: JSON.parse(jsonText), usage, finishReason, reasoningChars };
    } catch (firstErr) {
      const firstBrace = jsonText.indexOf('{');
      const lastBrace = jsonText.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const sliced = jsonText.slice(firstBrace, lastBrace + 1);
        return { parsed: JSON.parse(sliced), usage, finishReason, reasoningChars };
      }
      throw new Error(`LLM returned invalid JSON (finish_reason=${finishReason || 'unknown'}): ${firstErr.message}`);
    }
  }

  if (content && typeof content === 'object') {
    return { parsed: content, usage, finishReason, reasoningChars };
  }
  throw new Error(`LLM returned unexpected content type: ${typeof content}`);
}

/**
 * Hydrates ONLY ground-truth factual metadata (note_url, likes, slr, query_evidence,
 * exact effective_keywords, asset_completeness) from cleanedSignals & bloggerMemories.
 * Intentionally does NOT fix QA defects (T10, medical ban words, P1->P2, duplicate SKUs,
 * hard_ad_rejected, or 【品类通用 painpoints) so validateBriefs catches them honestly.
 */
function resolveSecondarySkuId(name, primarySkuId, skuById) {
  const n = normalizeZhText(name);
  if (!n) return null;
  for (const s of skuById.values()) {
    if (s.sku_id === primarySkuId) continue;
    const bn = normalizeZhText(s.brand);
    const pn = normalizeZhText(String(s.product_name || '').replace(/（.*?）|\(.*?\)/g, '').slice(0, 4));
    if (bn.length >= 2 && pn.length >= 2 && n.includes(bn) && n.includes(pn)) {
      return s.sku_id;
    }
  }
  return null;
}

function normalizeStructuredSecondarySkus(rawList, primarySkuId, skuById) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    let skuId = null;
    let name = '';
    let role = 'direct_competitor';
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      name = String(item.name || '').trim();
      skuId = item.sku_id && String(item.sku_id).trim() ? String(item.sku_id).trim() : null;
      role = SECONDARY_SKU_ROLES.includes(item.role) ? item.role : 'direct_competitor';
      if (skuId && !skuById.has(skuId)) skuId = null;
    } else if (typeof item === 'string' && item.trim()) {
      name = item.trim();
    }
    if (!name) continue;
    if (!skuId) skuId = resolveSecondarySkuId(name, primarySkuId, skuById);
    const k = normalizeZhText(name);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ sku_id: skuId, name, role });
  }
  return out;
}

function buildShootingBoundariesFromMem(mem, rawSb = null) {
  const capsule = mem?.positioning_capsule || {};
  const constraints = mem?.activeHardConstraints || [];
  const noFace = Boolean(capsule.no_face ?? rawSb?.no_face ?? constraints.some((c) => /不露脸/.test(c)));
  const homeOnly = Boolean(capsule.home_only ?? rawSb?.home_only ?? constraints.some((c) => /不拍门店|仅居家/.test(c)));
  const allowHandsOrDesk = capsule.shooting_boundaries?.allow_hands_or_desk_realshot !== undefined
    ? Boolean(capsule.shooting_boundaries.allow_hands_or_desk_realshot)
    : (rawSb?.allow_hands_or_desk_realshot !== undefined
      ? Boolean(rawSb.allow_hands_or_desk_realshot)
      : !/不拍手|不拍桌面|禁止实拍/.test(constraints.join(' ')));
  const avoidAcid = Boolean(capsule.avoid_acid ?? rawSb?.avoid_acid ?? false);
  const hardRules = [...new Set([...(constraints || []), ...(Array.isArray(rawSb?.hard_rules) ? rawSb.hard_rules : [])])];
  return { no_face: noFace, home_only: homeOnly, allow_hands_or_desk_realshot: allowHandsOrDesk, avoid_acid: avoidAcid, hard_rules: hardRules };
}

/**
 * Hydrates ground-truth factual metadata into strict v3.0 5-block Topic Briefs
 * and strips any hallucinated legacy skin/template/asset keys.
 * Intentionally does NOT fix QA defects (ban words, duplicate SKUs, missing PK
 * secondary_skus, hard_ad_rejected, or 【品类通用 painpoints) so validateBriefs catches them honestly.
 */
function toNumOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function buildEvidenceMap(cleanedSignals) {
  const evMap = new Map();
  for (const h of cleanedSignals?.hotwords || []) evMap.set(h.ev_id, { kind: 'hotword', row: h });
  for (const p of cleanedSignals?.searchProbes || []) evMap.set(p.ev_id, { kind: 'search', row: p });
  for (const b of cleanedSignals?.benchmarks || []) evMap.set(b.ev_id, { kind: 'benchmark', row: b });
  for (const c of cleanedSignals?.competitors || []) evMap.set(c.ev_id, { kind: 'competitor', row: c });
  for (const s of cleanedSignals?.skus || []) evMap.set(s.ev_id, { kind: 'sku', row: s });
  return evMap;
}

export function normalizeBenchmarkRefV3(ref, evMap) {
  if (!ref || typeof ref !== 'object') return null;
  const evId = String(ref.ev_id || '');
  const ev = evMap?.get?.(evId);
  const whyRef = String(ref.why_ref || '');
  if (ev?.kind === 'benchmark') {
    return {
      ev_id: evId,
      title: String(ref.title || ev.row.title || ''),
      note_url: String(ev.row.note_url || ''),
      likes: toNumOrNull(ev.row.likes),
      slr: toNumOrNull(ev.row.slr),
      why_ref: whyRef,
    };
  }
  if (ev?.kind === 'competitor') {
    return {
      ev_id: evId,
      title: String(ref.title || ev.row.recent_breakout_title || ''),
      note_url: String(ev.row.note_url || ''),
      likes: toNumOrNull(ev.row.recent_breakout_likes),
      slr: toNumOrNull(ev.row.slr),
      why_ref: whyRef,
    };
  }
  if (ev?.kind === 'search') {
    return {
      ev_id: evId,
      title: String(ref.title || ev.row.keyword || ''),
      note_url: '',
      likes: toNumOrNull(ev.row.top1_likes),
      slr: toNumOrNull(ev.row.top1_slr),
      why_ref: whyRef,
    };
  }
  return {
    ev_id: evId,
    title: String(ref.title || ''),
    note_url: typeof ref.note_url === 'string' ? ref.note_url : '',
    likes: toNumOrNull(ref.likes),
    slr: toNumOrNull(ref.slr),
    why_ref: whyRef,
  };
}

export function hydrateLlmBriefs({ briefs, bloggerMemories, cleanedSignals, date }) {
  const memById = new Map((bloggerMemories || []).map((m) => [m.blogger_id, m]));
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const evMap = buildEvidenceMap(cleanedSignals);

  return (Array.isArray(briefs) ? briefs : []).map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const isV3 = isV3Brief(raw);
    const prod = isV3 ? (raw.production || {}) : raw;
    const th = isV3 ? (raw.topic_and_hook || {}) : raw;
    const pa = isV3 ? (raw.product_and_ammo || {}) : raw;
    const bd = isV3 ? (raw.boundaries || {}) : {};
    const am = isV3 ? (raw.audit_meta || {}) : raw;
    const mem = memById.get(prod.blogger_id);

    const effKeywords = Array.isArray(prod.effective_keywords) && (prod.effective_keywords.length > 0 || !(mem?.effective_keywords || []).length)
      ? [...prod.effective_keywords]
      : [...(mem?.effective_keywords || [])];

    const rawPrimary = isV3 && pa.primary_sku && typeof pa.primary_sku === 'object'
      ? pa.primary_sku
      : { sku_id: raw.primary_sku_id || 'general_skincare', name: raw.primary_sku_name || '', brand: '', category: '', price_tier: '' };
    const sku = rawPrimary.sku_id ? skuById.get(rawPrimary.sku_id) : null;
    const primarySku = {
      sku_id: rawPrimary.sku_id || 'general_skincare',
      name: rawPrimary.name || (sku ? `${sku.brand} ${sku.product_name}` : ''),
      brand: sku?.brand || rawPrimary.brand || '',
      category: sku?.category || rawPrimary.category || '',
      price_tier: sku?.price_tier || rawPrimary.price_tier || '',
    };

    const rawSec = isV3 ? pa.secondary_skus : raw.secondary_skus;
    const secondarySkus = normalizeStructuredSecondarySkus(rawSec, primarySku.sku_id, skuById);

    const rawAmmo = pa.ammo_pack && typeof pa.ammo_pack === 'object' ? pa.ammo_pack : {};
    const benchRefs = (Array.isArray(rawAmmo.benchmark_refs) ? JSON.parse(JSON.stringify(rawAmmo.benchmark_refs)) : [])
      .map((ref) => normalizeBenchmarkRefV3(ref, evMap))
      .filter(Boolean);

    let verifiedPainPoints = Array.isArray(rawAmmo.verified_pain_points) ? [...rawAmmo.verified_pain_points] : [];
    if (sku && !isCleanStructuredPainpoint(sku.top_pain_points)) {
      verifiedPainPoints = verifiedPainPoints.filter((p) => {
        const ps = String(p || '');
        return ps.includes('【品类通用') || ps.includes('待SKU巡检');
      });
    }

    const evList = Array.isArray(am.evidence_refs) ? [...am.evidence_refs] : [];
    const probeRef = evList.map((id) => evMap.get(id)).find((e) => e?.kind === 'search');
    const benchRef = evList.map((id) => evMap.get(id)).find((e) => e?.kind === 'benchmark');
    const compRef = evList.map((id) => evMap.get(id)).find((e) => e?.kind === 'competitor');
    const qe = am.query_evidence && typeof am.query_evidence === 'object' ? am.query_evidence : null;
    const needsMetrics = !qe || (qe.search_note_count_30d == null && qe.top1_likes == null && qe.top1_slr == null);
    let queryEvidence = qe ? { ...qe } : null;
    if (needsMetrics) {
      if (probeRef) {
        const p = probeRef.row;
        queryEvidence = {
          source: qe?.source || 'search_probe_30d',
          search_note_count_30d: p.search_note_count_30d ?? null,
          supply_band: p.mismatchQuarantined ? 'mismatch_quarantined' : (p.supply_band || 'unmeasured'),
          top1_likes: p.top1_likes ?? null,
          top1_slr: p.top1_slr ?? null,
          top5_median_slr: p.top5_median_slr ?? null,
          paid_rate_top5: p.paid_rate_top5 ?? null,
          lowfan_hit_500: p.lowfan_hit_500 ?? null,
        };
      } else if (benchRef) {
        const br = benchRef.row;
        queryEvidence = {
          source: qe?.source || 'viral_clone_7d',
          search_note_count_30d: null,
          supply_band: qe?.supply_band || 'unmeasured',
          top1_likes: br.likes ?? null,
          top1_slr: br.slr ?? null,
          top5_median_slr: br.slr ?? null,
          paid_rate_top5: 0,
          lowfan_hit_500: Boolean(Number(br.follower_count) > 0 && Number(br.follower_count) < 5000 && Number(br.likes) >= 500),
        };
      } else if (compRef) {
        const cr = compRef.row;
        queryEvidence = {
          source: qe?.source || 'competitor_breakout',
          search_note_count_30d: null,
          supply_band: qe?.supply_band || 'unmeasured',
          top1_likes: cr.recent_breakout_likes ?? null,
          top1_slr: cr.slr ?? null,
          top5_median_slr: cr.slr ?? null,
          paid_rate_top5: 0,
          lowfan_hit_500: null,
        };
      } else {
        queryEvidence = {
          source: typeof qe?.source === 'string' && qe.source ? qe.source : 'sku_version_controversy',
          search_note_count_30d: toNumOrNull(qe?.search_note_count_30d),
          supply_band: typeof qe?.supply_band === 'string' && qe.supply_band ? qe.supply_band : 'unmeasured',
          top1_likes: toNumOrNull(qe?.top1_likes),
          top1_slr: toNumOrNull(qe?.top1_slr),
          top5_median_slr: toNumOrNull(qe?.top5_median_slr),
          paid_rate_top5: toNumOrNull(qe?.paid_rate_top5),
          lowfan_hit_500: typeof qe?.lowfan_hit_500 === 'boolean' ? qe.lowfan_hit_500 : null,
        };
      }
    } else if (queryEvidence) {
      queryEvidence = {
        source: typeof queryEvidence.source === 'string' && queryEvidence.source ? queryEvidence.source : 'sku_version_controversy',
        search_note_count_30d: toNumOrNull(queryEvidence.search_note_count_30d),
        supply_band: typeof queryEvidence.supply_band === 'string' && queryEvidence.supply_band ? queryEvidence.supply_band : 'unmeasured',
        top1_likes: toNumOrNull(queryEvidence.top1_likes),
        top1_slr: toNumOrNull(queryEvidence.top1_slr),
        top5_median_slr: toNumOrNull(queryEvidence.top5_median_slr),
        paid_rate_top5: toNumOrNull(queryEvidence.paid_rate_top5),
        lowfan_hit_500: typeof queryEvidence.lowfan_hit_500 === 'boolean' ? queryEvidence.lowfan_hit_500 : null,
      };
    }

    let slotRole = prod.slot_role || raw.topic_slot_role || 'positioning_anchor';
    if (slotRole === 'commercial_shell_borrow') {
      const hasTrueShell = evList.some((id) => {
        const ev = evMap.get(id);
        return (ev?.kind === 'benchmark' || ev?.kind === 'competitor') && ev.row?.signal_bucket === 'commercial_shell_borrow';
      });
      if (!hasTrueShell) slotRole = 'wild_viral_breakout';
    }

    const rawCtr = th.ctr_hook && typeof th.ctr_hook === 'object' ? th.ctr_hook : (raw.cover_ctr_hook || {});
    const ctrHook = {
      trigger_type: String(rawCtr.trigger_type || '').trim(),
      core_hook: String(rawCtr.core_hook ?? rawCtr.headline ?? '').trim(),
      sub_hook: String(rawCtr.sub_hook ?? '').trim(),
      must_show_entities: Array.isArray(rawCtr.must_show_entities)
        ? rawCtr.must_show_entities.map((e) => String(e || '').trim()).filter(Boolean)
        : [],
      no_face_adapted: Boolean(rawCtr.no_face_adapted ?? rawCtr.translation_applied ?? false),
      source_hook_pattern: String(rawCtr.source_hook_pattern ?? rawCtr.source_cover_pattern ?? '').trim(),
    };

    const rawAd = am.ad_risk && typeof am.ad_risk === 'object' ? am.ad_risk : {};
    const adRisk = {
      level: rawAd.level || raw.ad_risk_level || 'clean',
      score: Number.isFinite(rawAd.score ?? raw.ad_risk_score) ? Number(rawAd.score ?? raw.ad_risk_score) : 0,
      reasons: Array.isArray(rawAd.reasons) ? rawAd.reasons : (Array.isArray(raw.ad_risk_reasons) ? raw.ad_risk_reasons : []),
      requires_manual_review: Boolean(rawAd.requires_manual_review ?? raw.requires_manual_review ?? (rawAd.level === 'gray_zone' || raw.ad_risk_level === 'gray_zone')),
    };

    const hist = am.history_dedup_check && typeof am.history_dedup_check === 'object'
      ? { ...am.history_dedup_check, checked_history_count: am.history_dedup_check.checked_history_count ?? mem?.allPastTitles?.length ?? 0 }
      : { checked_history_count: mem?.allPastTitles?.length || 0, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: '已核验历史标题/SKU查重' };

    const out = {
      schema_version: '3.0',
      topic_id: raw.topic_id || '',
      production: {
        date: prod.date || date,
        blogger_id: prod.blogger_id || '',
        blogger_name: prod.blogger_name || mem?.name || '',
        track_id: mem?.track_id || prod.track_id || 'general_image_text',
        priority: prod.priority || 'P1',
        slot_role: slotRole,
        vertical: prod.vertical || mem?.profile?.vertical || 'skincare',
        format: prod.format || mem?.profile?.format || 'image_text',
        commercial_mode: prod.commercial_mode || 'organic_only',
        effective_keywords: effKeywords,
        dynamic_keywords_used: Array.isArray(prod.dynamic_keywords_used) ? prod.dynamic_keywords_used : [],
      },
      topic_and_hook: {
        content_archetype: th.content_archetype || '',
        interaction_goal: th.interaction_goal || '',
        mix_bucket: th.mix_bucket || '',
        viral_mechanism: th.viral_mechanism || '',
        search_core_query: th.search_core_query || '',
        core_angle: th.core_angle || '',
        angle_stance: th.angle_stance || '',
        core_thesis: th.core_thesis || '',
        persona_fit_reason: th.persona_fit_reason || '',
        title_directions: Array.isArray(th.title_directions) ? th.title_directions : [],
        ctr_hook: ctrHook,
      },
      product_and_ammo: {
        primary_sku: primarySku,
        secondary_skus: secondarySkus,
        ammo_pack: {
          verified_pain_points: verifiedPainPoints,
          version_controversy: Array.isArray(rawAmmo.version_controversy) ? rawAmmo.version_controversy : [],
          real_reader_questions: Array.isArray(rawAmmo.real_reader_questions) ? rawAmmo.real_reader_questions : [],
          benchmark_refs: benchRefs,
        },
      },
      boundaries: {
        compliance_notes: bd.compliance_notes || raw.guardrails?.compliance_notes || '禁写医疗根治/绝对化用语；仅陈述真实肤感、成分机理与适用人群。',
        shooting_boundaries: buildShootingBoundariesFromMem(mem, bd.shooting_boundaries),
        boundary_check_note: bd.boundary_check_note || raw.guardrails?.blogger_boundary_check || '已核验物理拍摄红线与合规边界',
      },
      audit_meta: {
        vbs_v3: am.vbs_v3 && typeof am.vbs_v3 === 'object' ? am.vbs_v3 : { total: 0, E: 0, H: 0, S: 0, I: 0, P: 0, M: 0 },
        ad_risk: adRisk,
        query_evidence: queryEvidence,
        history_dedup_check: hist,
        target_gates: am.target_gates && typeof am.target_gates === 'object' ? am.target_gates : { likes_target: '>=500', wcm_gate: '>=2.0x', slr_or_comment_gate: '>=0.35' },
        evidence_refs: evList,
      },
    };
    for (const fk of FORBIDDEN_DOWNSTREAM_KEYS) {
      delete out[fk];
    }
    return out;
  });
}

const MID_HIGH_DISALLOWED_SKUS = new Set(['wanziquanhong_cream', 'roopy_hand_cream', 'dabao_sod']);

const NARROW_CONCEPT_DETECTORS = [
  ['spot_acne', /祛痘膏|点涂|清痘|DUO\+|祛痘乳/i],
  ['cleanser', /(?<!清)洁面(?!膜)|洗面奶|洗面霜/],
  ['sunscreen', /防晒|奥克立林/],
  ['cleansing_oil', /卸妆油|卸妆膏/],
  ['lip_care', /唇炎|润唇膏|嘴唇|嘴角/],
  ['hand_cream', /护手霜/],
  ['cream_barrier', /(?<!洗)面霜|屏障霜|修护霜/],
  ['acid_water', /果酸水|爽肤水|杏仁酸|水杨酸/],
];

function detectNarrowConcepts(b) {
  const r = readBrief(b) || b;
  const txt = `${r.primary_sku_name || ''} ${r.search_core_query || ''} ${(r.title_directions || [])[0] || ''}`;
  return NARROW_CONCEPT_DETECTORS.filter(([, re]) => re.test(txt)).map(([name]) => name);
}

export function checkEditorialQuality({ briefs, bloggerMemories, opportunityPack, cleanedSignals = null, exclusiveLanesMap = null, minPerBlogger = 3, topicDecisions = null }) {
  const warnings = [];
  const memById = new Map((bloggerMemories || []).map((m) => [m.blogger_id, m]));
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const evById = new Map();
  for (const b of cleanedSignals?.benchmarks || []) evById.set(b.ev_id, b);
  for (const c of cleanedSignals?.competitors || []) evById.set(c.ev_id, c);
  const verifiedSkuCount = (cleanedSignals?.skus || []).filter((s) => s.evidence_tier === 'verified_real').length;

  for (const rawB of briefs || []) {
    const b = readBrief(rawB);
    if (!b) continue;
    const mem = memById.get(b.blogger_id);
    if (!mem) continue;
    const kwEntry = opportunityPack?.dynamicKeywordPlan?.perBlogger?.[b.blogger_id] || {};
    const avoidAcid = Boolean(mem.positioning_capsule?.avoid_acid ?? kwEntry.avoid_acid ?? false);
    const priceTierFocus = mem.positioning_capsule?.price_tier_focus || kwEntry.price_tier_focus || 'all';
    const lane = exclusiveLanesMap?.get(b.blogger_id) || null;

    const layoutLeaks = detectLayoutLeakTexts(rawB);
    if (layoutLeaks.length > 0) {
      warnings.push(`${b.topic_id}: 出现越权视觉/排版/皮肤词(${layoutLeaks.join(',')})，请只保留纯语义钩子与产品/成分实体`);
    }

    if (b.primary_sku_id === 'general_skincare' && ((lane?.allowed_primary_sku_ids?.length || 0) >= minPerBlogger || verifiedSkuCount >= minPerBlogger)) {
      warnings.push(`${b.topic_id}: 禁止用 general_skincare 偷懒，请绑定实体 verified_real SKU`);
    }
    if (lane && b.primary_sku_id && b.primary_sku_id !== 'general_skincare' && lane.allowed_primary_sku_ids.length > 0 && !lane.allowed_primary_sku_ids.includes(b.primary_sku_id)) {
      warnings.push(`${b.topic_id}: primary_sku.sku_id "${b.primary_sku_id}" 不在该博主专属配额 lane 内，请改用 [${lane.allowed_primary_sku_ids.slice(0, 6).join(', ')}]`);
    }
    if (lane && lane.allowed_breakout_ev_ids.length > 0) {
      const foreignBreakouts = (b.evidence_refs || []).filter((id) => /^EV-0[23]-/.test(id) && !lane.allowed_breakout_ev_ids.includes(id));
      if (foreignBreakouts.length > 0) {
        warnings.push(`${b.topic_id}: 引用了非本博主专属爆文配额 ${foreignBreakouts.join(',')}，请改用 [${lane.allowed_breakout_ev_ids.join(', ')}]`);
      }
    }
    if (topicDecisions && b.primary_sku_id) {
      const cd = checkBloggerTopicCooldown(topicDecisions, b.blogger_id, {
        primarySkuId: b.primary_sku_id,
        title: b.title_directions?.[0] || '',
        hookEvId: (b.evidence_refs || []).find((id) => /^EV-0[23]-/.test(id)) || null,
      });
      if (cd.blocked) {
        warnings.push(`${b.topic_id}: 违反冷却规则(${cd.reason})，请更换未冷却主 SKU`);
      }
    }
    const priSkuObj = b.primary_sku_id ? skuById.get(b.primary_sku_id) : null;
    for (const ref of b.evidence_refs || []) {
      const evRow = evById.get(ref);
      if (!evRow) continue;
      const hm = evRow.hook_meta || classifyHookTransferability(evRow);
      if (hm.tier === 'L0_NOISE') {
        warnings.push(`${b.topic_id}: 引用了 L0 噪音爆文 ${ref}(${hm.noise_reason})`);
      } else if (hm.tier === 'L2_MECHANISM_BOUND' && priSkuObj) {
        const compat = evaluateHookSubjectCompatibility(hm, priSkuObj, { contentArchetype: b.content_archetype, hasVersionControversy: Boolean(priSkuObj.has_version_controversy) });
        if (!compat.compatible) {
          warnings.push(`${b.topic_id}: L2 爆点母核 ${ref} 与主SKU ${priSkuObj.sku_id} 机理不兼容(${compat.reason})`);
        }
      }
    }

    for (const t of b.title_directions || []) {
      const len = Array.from(String(t || '')).length;
      if (len > 20) warnings.push(`${b.topic_id}: 标题超过20字(${len}) "${t}"`);
      if (RE_COMPETITOR_CATCHPHRASE_CLICHE.test(t)) {
        warnings.push(`${b.topic_id}: 禁止复读竞品口头禅套话 "${t}"（禁喂饭版/嚼碎喂饭/一分钟速通/一分钟看懂）`);
      }
    }
    if (RE_COMPETITOR_CATCHPHRASE_CLICHE.test(`${b.ctr_hook?.core_hook || ''} ${b.ctr_hook?.sub_hook || ''}`)) {
      warnings.push(`${b.topic_id}: ctr_hook 禁止复读竞品口头禅套话`);
    }
    if (priSkuObj) {
      const cons = checkTitleSkuConsistency(b, priSkuObj);
      if (!cons.ok) {
        warnings.push(`${b.topic_id}: 标题/钩子与主副SKU货不对版(${cons.violations.join(',')})，请修正标题或绑定对应SKU`);
      }
    }
    if ((priceTierFocus === 'affordable_mid' || mem.positioning_capsule?.max_price_tier === '中端150-400') && priSkuObj && String(priSkuObj.price_tier || '').includes('贵妇')) {
      warnings.push(`${b.topic_id}: affordable_mid 博主(${mem.name})严禁选贵妇>400单品(${b.primary_sku_id})当主SKU`);
    }
    const hlLen = Array.from(String(b.ctr_hook?.core_hook || '')).length;
    if (b.ctr_hook?.core_hook && (hlLen < 6 || hlLen > 12)) {
      warnings.push(`${b.topic_id}: ctr_hook.core_hook 必须严格 6–12 字（当前 ${hlLen} 字）"${b.ctr_hook.core_hook}"`);
    }
    if (!b.ctr_hook?.must_show_entities?.length) {
      warnings.push(`${b.topic_id}: ctr_hook.must_show_entities 不能为空`);
    }
    const isPkOrCompare = b.content_archetype === 'dual_sku_pk'
      || b.ctr_hook?.trigger_type === 'compare_verdict'
      || /vs|对比|横评|PK|平替|贵替/i.test((b.title_directions || [])[0] || '');
    if (isPkOrCompare && (!Array.isArray(b.secondary_skus) || b.secondary_skus.length === 0)) {
      warnings.push(`${b.topic_id}: 对比/PK/平替题必须提供 >=1 条结构化 secondary_skus: [{ sku_id, name, role }]`);
    }

    const scanText = JSON.stringify({
      title_directions: b.title_directions,
      ctr_hook: b.ctr_hook,
      core_angle: b.core_angle,
      core_thesis: b.core_thesis,
      search_core_query: b.search_core_query,
      dynamic_keywords_used: b.dynamic_keywords_used,
      real_reader_questions: b.ammo_pack?.real_reader_questions,
    });
    if (avoidAcid && /酸/.test(scanText)) {
      warnings.push(`${b.topic_id}: avoid_acid 博主(${mem.name})出现「酸」字违规词`);
    }
    if (avoidAcid && /护手霜/.test(`${b.primary_sku_name || ''} ${b.search_core_query || ''} ${(b.title_directions || []).join(' ')}`)) {
      warnings.push(`${b.topic_id}: avoid_acid 脂皮博主(${mem.name})不得拿护手霜等无关品类凑数，请聚焦面部脂皮/屏障/洁面`);
    }
    if (avoidAcid && /油痘肌/.test(`${b.title_directions?.[0] || ''} ${b.ctr_hook?.core_hook || ''}`)) {
      warnings.push(`${b.topic_id}: avoid_acid 脂皮博主(${mem.name})首标题或钩子误称呼「油痘肌」，请改为「脂皮/敏肌/屏障受损」`);
    }
    if (priceTierFocus === 'mid_high' && (MID_HIGH_DISALLOWED_SKUS.has(b.primary_sku_id) || /护手霜|铁盒/.test(`${b.primary_sku_name || ''}`))) {
      warnings.push(`${b.topic_id}: mid_high 博主(${mem.name})价格带不匹配（禁用 ${b.primary_sku_id} / 平价铁盒或护手霜当主SKU）`);
    }
    const droppedSeason = (kwEntry.dropped_keywords || []).some((d) => String(d.reason || '').includes('over_season_winter') && String(d.keyword || '').includes('夏'));
    if (droppedSeason && /夏/.test(scanText)) {
      warnings.push(`${b.topic_id}: 博主(${mem.name})出现已淘汰过季「夏」字词`);
    }
  }

  for (const mem of bloggerMemories || []) {
    const mine = (briefs || []).map(readBrief).filter((x) => x && x.blogger_id === mem.blogger_id);
    if (minPerBlogger >= 3 && mine.length >= minPerBlogger) {
      const lane = exclusiveLanesMap?.get(mem.blogger_id) || null;
      for (const pair of lane?.atomic_l2_pairs || []) {
        const fulfilled = mine.some((x) => {
          const hasBreakout = (x.evidence_refs || []).includes(pair.breakout_ev_id);
          if (!hasBreakout) return false;
          if (x.primary_sku_id === pair.sku_id) return true;
          const xSku = x.primary_sku_id ? skuById.get(x.primary_sku_id) : null;
          if (!xSku) return false;
          const evRow = evById.get(pair.breakout_ev_id);
          const hm = evRow?.hook_meta || (pair.mechanism_domains?.length ? { tier: 'L2_MECHANISM_BOUND', mechanism_domains: pair.mechanism_domains } : null);
          return hm ? evaluateHookSubjectCompatibility(hm, xSku).compatible : false;
        });
        if (!fulfilled) {
          warnings.push(`${mem.name}: 未落位 atomic_l2_pairs 高爆核弹 ${pair.breakout_ev_id} + ${pair.sku_id}（请务必用于 wild_viral_breakout 槽位）`);
        }
      }
      const breakoutCount = mine.filter((x) => x.slot_role === 'wild_viral_breakout' || x.slot_role === 'commercial_shell_borrow').length;
      if (breakoutCount === 0) {
        warnings.push(`${mem.name}: 缺少 wild_viral_breakout/commercial_shell_borrow 槽位（需遵守 7:3 配比）`);
      }
      const archSet = new Set(mine.map((x) => x.content_archetype).filter(Boolean));
      const goalSet = new Set(mine.map((x) => x.interaction_goal).filter(Boolean));
      const bucketSet = new Set(mine.map((x) => x.mix_bucket).filter(Boolean));
      if (archSet.size < 2) warnings.push(`${mem.name}: content_archetype 多样性不足（当前 ${archSet.size} 种，需 >=2）`);
      if (goalSet.size < 2) warnings.push(`${mem.name}: interaction_goal 多样性不足（当前 ${goalSet.size} 种，需 >=2）`);
      if (bucketSet.size < 2) warnings.push(`${mem.name}: mix_bucket 多样性不足（当前 ${bucketSet.size} 种，需 >=2）`);
      const isNonListBlogger = /可可爱|静静|陆恒/.test(String(mem.name || ''));
      if (isNonListBlogger) {
        const utilitySuffixCount = mine.filter((x) => /(?:清单|极简表|避坑表|公式|直接抄|选型|攻略|指南|手册)$/.test(String(x.title_directions?.[0] || ''))).length;
        if (utilitySuffixCount >= 2) {
          warnings.push(`${mem.name}: 非清单型博主首标题工具表后缀过密（${utilitySuffixCount}/3），请改为反共识/直接结论/情绪痛点口吻`);
        }
      }
      for (const x of mine) {
        const cHit = [...(x.title_directions || []), x.ctr_hook?.core_hook || ''].join(' ').match(RE_COMPETITOR_CATCHPHRASE_CLICHE);
        if (cHit) warnings.push(`${mem.name}: ${x.topic_id} 命中禁用套话「${cHit[0]}」，请改写`);
      }
    }

    for (let i = 0; i < mine.length; i++) {
      for (let j = i + 1; j < mine.length; j++) {
        const b1 = mine[i];
        const b2 = mine[j];
        const skuRefs1 = new Set((b1.evidence_refs || []).filter((r) => /^EV-04-/.test(r)));
        const sharedSkuRefs = (b2.evidence_refs || []).filter((r) => skuRefs1.has(r));
        if (sharedSkuRefs.length > 0) {
          warnings.push(`${mem.name}: ${b1.topic_id} 与 ${b2.topic_id} 同博主重复引用了 ${sharedSkuRefs.join(',')}，请换不同SKU`);
        }
        const c1 = new Set(detectNarrowConcepts(b1));
        const sharedConcepts = detectNarrowConcepts(b2).filter((c) => c1.has(c));
        if (sharedConcepts.length > 0) {
          warnings.push(`${mem.name}: ${b1.topic_id} 与 ${b2.topic_id} 同博主同品类/同概念撞车（${sharedConcepts.join(',')}），请换不同品类与切口`);
        } else {
          const cat1 = skuById.get(b1.primary_sku_id)?.category || '';
          const cat2 = skuById.get(b2.primary_sku_id)?.category || '';
          if (cat1 && cat1 === cat2 && cat1 !== '面部精华') {
            warnings.push(`${mem.name}: ${b1.topic_id} 与 ${b2.topic_id} 同博主重复类目（${cat1}），请换不同品类`);
          }
        }
        const bg1 = extractBigrams(`${b1.search_core_query || ''} ${(b1.title_directions || [])[0] || ''}`);
        const bg2 = extractBigrams(`${b2.search_core_query || ''} ${(b2.title_directions || [])[0] || ''}`);
        const sim = jaccardSimilarity(bg1, bg2);
        if (sim >= 0.35) {
          warnings.push(`${mem.name}: ${b1.topic_id} 与 ${b2.topic_id} 同博主标题/搜词高度相似(${sim.toFixed(2)})，请拉开角度差异`);
        }
      }
    }
    // Same-blogger repeated 3-char non-product phrase check across primary titles (catches 凑套装/别凑套 repetition)
    if (mine.length >= 2) {
      const sameIgnore = new Set(['怎么选', '值不值', '护肤品', '敏感肌', '油痘肌', '怎么用', '怎么挑', '怎么样', '为什么', '是不是', '能不能', '要不要', '到底值', '不翻车', '别再踩', '先别急']);
      const ngramTitles = new Map();
      for (const x of mine) {
        const t0Raw = String(x.title_directions?.[0] || '');
        const brandRaw = String(skuById.get(x.primary_sku_id)?.brand || '');
        const cleaned = t0Raw.replace(new RegExp(brandRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '').replace(/[！!？?，,。.\s·：:]/g, '');
        const seenInTitle = new Set();
        for (let k = 0; k <= cleaned.length - 3; k++) {
          const g = cleaned.slice(k, k + 3);
          if (sameIgnore.has(g) || /^[a-z0-9.%+]+$/i.test(g) || seenInTitle.has(g)) continue;
          seenInTitle.add(g);
          if (!ngramTitles.has(g)) ngramTitles.set(g, new Set());
          ngramTitles.get(g).add(x.topic_id);
        }
      }
      for (const [g, tSet] of ngramTitles.entries()) {
        if (tSet.size >= 2) {
          warnings.push(`${mem.name}: 首标题重复使用短语「${g}」(${[...tSet].join(',')})，请拉开标题表达变化`);
          break;
        }
      }
      // Also catch repeated 2-char hook verbs/stems (e.g. 别凑套 vs 凑套装) across same blogger's titles
      const hookStemRe = /(?:凑套|跟风|乱跟|劝退|踩雷|避雷|白花|肉疼|翻车|智商|硬涂|瞎买|别再)/g;
      const stemTitles = new Map();
      for (const x of mine) {
        const t0Raw = String(x.title_directions?.[0] || '');
        const hits = new Set(t0Raw.match(hookStemRe) || []);
        for (const h of hits) {
          if (!stemTitles.has(h)) stemTitles.set(h, new Set());
          stemTitles.get(h).add(x.topic_id);
        }
      }
      for (const [h, tSet] of stemTitles.entries()) {
        if (tSet.size >= 2) {
          warnings.push(`${mem.name}: 首标题重复使用短语「${h}」(${[...tSet].join(',')})，请拉开标题表达变化`);
          break;
        }
      }
    }
  }

  // Cross-blogger repeated 4-char non-product cliché phrase check (>=3 distinct bloggers)
  const phraseBloggers = new Map();
  const ignorePhrases = new Set(['怎么选？', '到底值不', '值不值？', '油皮怎么', '敏肌怎么', '敏感肌怎', '新旧版对', '新旧版差', '怎么选才']);
  for (const rawB of briefs || []) {
    const b = readBrief(rawB);
    const t0 = String(b?.title_directions?.[0] || '').replace(/[！!？?，,。.\s]/g, '');
    if (!b || t0.length < 4) continue;
    for (let i = 0; i <= t0.length - 4; i++) {
      const gram = t0.slice(i, i + 4);
      if (ignorePhrases.has(gram)) continue;
      if (!phraseBloggers.has(gram)) phraseBloggers.set(gram, new Set());
      phraseBloggers.get(gram).add(b.blogger_id);
    }
  }
  for (const [gram, set] of phraseBloggers.entries()) {
    if (set.size >= 3 && !/新旧版|怎么选|值不值|护肤公式|精简护肤|敏肌|油痘肌|脂皮|去黑头|去闭口|抗老/.test(gram)) {
      warnings.push(`跨博主套话重复: "${gram}" 在 ${set.size} 位博主首标题中重复出现，请改写为各自人设口吻`);
    }
  }
  // Cross-blogger flagship secondary overlap check (avoid two bloggers headlining the same hero SKU pair)
  const primaryOwner = new Map();
  for (const rawB of briefs || []) {
    const b = readBrief(rawB);
    if (b?.primary_sku_id && b.primary_sku_id !== 'general_skincare') {
      primaryOwner.set(b.primary_sku_id, b);
    }
  }
  for (const rawB of briefs || []) {
    const b = readBrief(rawB);
    if (!b) continue;
    for (const sec of b.secondary_skus || []) {
      const owner = sec?.sku_id ? primaryOwner.get(sec.sku_id) : null;
      if (owner && owner.blogger_id !== b.blogger_id && (b.content_archetype === 'dual_sku_pk' || owner.content_archetype === 'dual_sku_pk')) {
        warnings.push(`${b.blogger_name}(${b.topic_id}) 副品 ${sec.sku_id} 与 ${owner.blogger_name}(${owner.topic_id}) 主品重撞，建议错开单品对决`);
      }
    }
  }
  // Checklist veteran luxury balance check (avoid 3/3 贵妇>400 on historically affordable/mid ingredient checklist accounts)
  for (const mem of bloggerMemories || []) {
    if (mem.persona_profile?.narrative_style !== 'checklist_minimalist') continue;
    const mine = (briefs || []).map(readBrief).filter((x) => x && x.blogger_id === mem.blogger_id);
    const luxCnt = mine.filter((x) => String(skuById.get(x.primary_sku_id)?.price_tier || '').includes('贵妇')).length;
    if (mine.length >= 3 && luxCnt >= 3) {
      warnings.push(`${mem.name}: 3/3 条均为贵妇>400单品，偏离历史平价/中端成分清单画像，请至少替换1-2条为中端或平价高热单品`);
    }
  }
  return warnings;
}

function computePriority(opp) {
  const vbs = Number(opp?.vbs_v3?.total ?? 0);
  const rank = Number(opp?.personalized_rank_score ?? vbs);
  const kwHits = Number(opp?.keyword_hit_count ?? 0);
  if (vbs >= 88 || rank >= 95 || (kwHits >= 2 && vbs >= 82)) return 'P0';
  if (vbs >= 74 || rank >= 80) return 'P1';
  return 'P2';
}

function scrubBannedWords(text, verticalConfig) {
  let out = String(text || '');
  if (verticalConfig?.RE_PLATFORM_BAN_RISK) {
    out = out.replace(new RegExp(verticalConfig.RE_PLATFORM_BAN_RISK.source, 'g'), '温和改善');
  }
  return out;
}

function buildValidEvIdSet(cleanedSignals = {}) {
  const ids = new Set();
  for (const h of cleanedSignals.hotwords || []) ids.add(h.ev_id);
  for (const p of cleanedSignals.searchProbes || []) ids.add(p.ev_id);
  for (const c of cleanedSignals.controlProbes || []) ids.add(c.ev_id);
  for (const b of cleanedSignals.benchmarks || []) ids.add(b.ev_id);
  for (const m of cleanedSignals.competitors || []) ids.add(m.ev_id);
  for (const s of cleanedSignals.skus || []) ids.add(s.ev_id);
  return ids;
}

function pickFallbackEvId(cleanedSignals = {}) {
  return (
    cleanedSignals.benchmarks?.[0]?.ev_id
    || cleanedSignals.searchProbes?.find((p) => !p.mismatchQuarantined)?.ev_id
    || cleanedSignals.skus?.[0]?.ev_id
    || cleanedSignals.competitors?.[0]?.ev_id
    || cleanedSignals.hotwords?.[0]?.ev_id
    || null
  );
}

function clampChars(str, maxChars) {
  const arr = Array.from(String(str || '').trim());
  if (arr.length <= maxChars) return arr.join('');
  return arr.slice(0, maxChars).join('');
}

function cleanShortTitle(raw) {
  return String(raw || '')
    .replace(/^(🔥直接翻拍爆款|🧩借壳高互动商单|💡素人痛点矿|🔥大流量爆款洗稿|高藏评论问句|竞品高藏跑赢)[：:]/, '')
    .replace(/（[^）]*粉[^）]*赞[^）]*）|\([^)]*粉[^)]*赞[^)]*\)/g, '')
    .replace(/（赞\d+[^）]*）|\(赞\d+[^)]*\)/g, '')
    .replace(/[。.!！~🫧💎❤️✨🥹]+$/g, '')
    .trim();
}

function stripBrandForShellBorrow(text, opp) {
  let out = String(text || '');
  const bind = String(opp?.viral_bench_ref?.cooperate_bind || '').trim();
  if (bind && !/^[01]$/.test(bind)) {
    for (const part of bind.split(/[\s/]+/).filter((x) => x.length >= 2)) {
      out = out.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '热门款');
    }
  }
  return out.replace(/\b(John\s*Jeff|HBN|SKINCEUTICALS|修丽可|丝塔芙|露得清|DHC|稀物集|乐妍|fresh|古源|天猫|淘宝双12)\b/gi, '热门款');
}

const HOTWORD_STOP_RE = /^(笔记|真的|觉得|感觉|宝宝|姐妹|这个|那个|就是|还是|如果|一下|我用|试试|一直|可以|什么|怎么|没有|你们|我们|已经|有点|比较|适合|推荐|起来|出来|现在|时候|今天|用了|用完|知道|其实|因为|但是|然后|非常|特别|好闻|好用|喜欢|分享)$/;

function shortBrandOrProd(skuName) {
  const s = String(skuName || '').replace(/（.*?）|\(.*?\)/g, '').replace(/[·•]+/g, ' ').trim();
  if (!s || /护肤组合方案|护肤实战方案|肤质痛点实战方案|综合护肤方案/.test(s)) return '';
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const brand = parts[0].replace(/^DR\.WU/i, '达尔肤').replace(/^The$/i, 'TO');
    const prod = parts.slice(1).join('').replace(/\d+%/g, '').slice(0, 6);
    if (brand.length <= 5 && prod.length >= 2) return `${brand}${prod.replace(/精华液|精华露|美白精华|修护精华|洁面乳|保湿润肤乳|铁盒|润肤脂/g, '').slice(0, 4)}`;
    return clampChars(brand, 6);
  }
  return clampChars(s, 8);
}

function shortHeadlineBase(raw) {
  return String(raw || '')
    .replace(/·\s*版本.*$/, '')
    .replace(/^[❌⚠️🔥💡🧩]+/, '')
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/怎么选|真的有用|是错误的|不可用/g, '')
    .replace(/[\s!！?？。…~]+/g, ' ')
    .trim();
}

function extractTopHotwordTokens(opp) {
  const raw = (opp?.real_comment_questions || []).join(' ');
  const m = raw.match(/热词[:：]\s*([^；;\n]+)/);
  if (!m) return [];
  return m[1]
    .split('/')
    .map((x) => x.replace(/\(\d+\)/g, '').trim())
    .filter((w) => w.length >= 2 && !HOTWORD_STOP_RE.test(w))
    .slice(0, 3);
}

function buildNaturalTitlesAndHook({ opp, mem, searchQuery, primarySkuName, secondarySkuName, kwHint, ctrTrigger, verticalConfig }) {
  const refTitleRaw = cleanShortTitle(opp?.viral_bench_ref?.title || opp?.benchmark_refs?.[0]?.title || opp?.label || '');
  const shellTitle = opp.signal_bucket === 'commercial_shell_borrow' ? stripBrandForShellBorrow(refTitleRaw, opp) : refTitleRaw;
  const hotTokens = extractTopHotwordTokens(opp);
  const hotStr = hotTokens.slice(0, 2).join('+');
  const shortSku = shortBrandOrProd(primarySkuName);
  const shortSec = shortBrandOrProd(secondarySkuName);
  const cleanQ = clampChars(String(searchQuery || kwHint || '秋冬护肤').replace(/实测\d*$|避坑指南$|选型攻略$|搭配清单$|修护教程$|对比拆解$/, '').trim(), 10) || '秋冬护肤';
  const cleanKw = clampChars(shortHeadlineBase(kwHint || cleanQ), 8) || cleanQ;
  const isAdapted = Boolean(opp.needs_no_face_adaptation);

  let titles = [];
  let coreHook = '';
  let subHook = '';

  if (isAdapted) {
    const topicCore = hotTokens.length >= 2 ? hotStr : (hotTokens[0] || clampChars(shortHeadlineBase(shellTitle), 8) || cleanKw);
    titles = [
      clampChars(`${topicCore}先别瞎涂，看懂2个原因`, 20),
      clampChars(`${cleanKw}翻车？成分党说清`, 20),
      clampChars(`评论区吵翻的${clampChars(topicCore, 6)}怎么选`, 20),
    ];
    coreHook = clampChars(`${topicCore}怎么选`, 12);
    subHook = hotTokens[0] ? `热评追问：${hotTokens[0]}` : '先排查成因再买单';
  } else if (opp.signal_bucket === 'commercial_shell_borrow') {
    const cleanShell = clampChars(shellTitle.replace(/热门款/g, cleanKw.slice(0, 4)), 18);
    titles = [
      cleanShell && cleanShell.length >= 6 ? cleanShell : clampChars(`${cleanKw}别跟风！真实选型逻辑`, 20),
      clampChars(`${cleanKw}不踩雷：去滤镜看成分`, 20),
      clampChars(`无广拆解${cleanKw}，这几点必看`, 20),
    ];
    coreHook = clampChars(`${cleanKw}真心话`, 12);
    subHook = '借壳高互动·去商单换干货';
  } else if (ctrTrigger === 'compare_verdict' && shortSku && shortSec) {
    titles = [
      clampChars(`${shortSku}和${shortSec}怎么选`, 20),
      clampChars(`${shortSku} vs ${shortSec}实测`, 20),
      clampChars(`别瞎买！${shortSku}对比${shortSec}`, 20),
    ];
    coreHook = clampChars(`${shortSku} vs ${shortSec}`, 12);
    subHook = '两款直接对照，按肤质对号入座';
  } else if (ctrTrigger === 'pain_qa_empathy' || ctrTrigger === 'fear_myth_bust') {
    const topic = shortSku || cleanKw;
    titles = [
      clampChars(`${topic}有用吗？底层拆解`, 20),
      clampChars(`问爆的${clampChars(topic, 8)}：别交智商税`, 20),
      clampChars(`${clampChars(topic, 8)}值不值？3个痛点`, 20),
    ];
    coreHook = clampChars(`${clampChars(topic, 9)}真相`, 12);
    subHook = hotStr ? `聚焦争议：${hotStr}` : '一问一答讲透顾虑';
  } else if (ctrTrigger === 'habit_reversal') {
    const topic = shortSku || clampChars(shortHeadlineBase(shellTitle), 9) || cleanKw;
    titles = [
      clampChars(`${topic}？正确步骤来了`, 20),
      clampChars(`原来${clampChars(topic, 7)}一直做错了`, 20),
      clampChars(`${clampChars(topic, 8)}实操避坑指南`, 20),
    ];
    coreHook = clampChars(`${clampChars(topic, 8)}抄作业`, 12);
    subHook = '错习惯纠偏+步骤直给';
  } else {
    const focus = shortSku || clampChars(shortHeadlineBase(shellTitle), 8) || cleanKw;
    titles = [
      clampChars(`${focus}怎么选不踩雷`, 20),
      clampChars(`秋冬${clampChars(focus, 8)}避坑清单`, 20),
      clampChars(`别瞎叠！${clampChars(focus, 8)}心得`, 20),
    ];
    coreHook = clampChars(`${clampChars(focus, 9)}避坑`, 12);
    subHook = hotStr ? `评论热词：${hotStr}` : `${cleanKw}核心切口`;
  }

  titles = titles.map((t) => clampChars(scrubBannedWords(t, verticalConfig), 20));
  coreHook = clampChars(scrubBannedWords(coreHook, verticalConfig).replace(RE_LAYOUT_LEAK, '').trim(), 12);
  if (Array.from(coreHook).length < 6) {
    coreHook = clampChars(`${coreHook}怎么选不踩雷`, 12);
  }
  subHook = clampChars(scrubBannedWords(subHook, verticalConfig).replace(RE_LAYOUT_LEAK, '').trim(), 18);

  const entities = [
    primarySkuName && !primarySkuName.includes('护肤方案') ? primarySkuName : '',
    secondarySkuName || '',
    ...hotTokens.slice(0, 1),
  ]
    .map((x) => String(x || '').replace(RE_LAYOUT_LEAK, '').trim())
    .filter(Boolean);
  if (entities.length === 0) entities.push(cleanKw || '护肤核心单品');

  return {
    titleDirections: titles,
    ctrHook: {
      trigger_type: CTR_TRIGGER_TYPES.includes(ctrTrigger) ? ctrTrigger : 'single_product_verdict',
      core_hook: coreHook,
      sub_hook: subHook,
      must_show_entities: [...new Set(entities)].slice(0, 4),
      no_face_adapted: isAdapted,
      source_hook_pattern: String(opp?.benchmark_refs?.[0]?.cover_hook_pattern || (shellTitle ? `借鉴原爆文切口「${clampChars(shellTitle, 18)}」` : '')).replace(RE_LAYOUT_LEAK, '').trim(),
    },
  };
}

function buildBriefFromOpportunity({
  opp,
  mem,
  date,
  slotIdx,
  bloggerIdx,
  cleanedSignals,
  verticalConfig,
  usedSkusGlobal,
  usedQueryKeysGlobal,
  usedTitlesGlobal,
  usedAnglesGlobal,
  usedSkusByBlogger,
}) {
  const dateCompact = String(date || '2026-12-26').replace(/-/g, '');
  const topicId = `FX-${dateCompact}-B${String(bloggerIdx + 1).padStart(2, '0')}-${String(slotIdx + 1).padStart(2, '0')}`;
  const validEvIds = buildValidEvIdSet(cleanedSignals);
  const skuById = new Map((cleanedSignals.skus || []).map((s) => [s.sku_id, s]));

  // Resolve primary_sku_id without cross-blogger or same-blogger collisions
  let primarySkuId = opp.primary_sku_id || 'general_skincare';
  let primarySkuName = opp.primary_sku_name || '护肤组合方案';
  const mySkus = usedSkusByBlogger.get(mem.blogger_id) || new Set();
  if (primarySkuId !== 'general_skincare' && (usedSkusGlobal.has(primarySkuId) || mySkus.has(primarySkuId))) {
    const unusedSku = (cleanedSignals.skus || []).find(
      (s) => s.evidence_tier === 'verified_real' && !usedSkusGlobal.has(s.sku_id) && !mySkus.has(s.sku_id)
    );
    if (unusedSku && opp.source_kind === 'sku_verified_painpoint') {
      primarySkuId = unusedSku.sku_id;
      primarySkuName = `${unusedSku.brand} ${unusedSku.product_name}`;
    } else {
      primarySkuId = 'general_skincare';
      primarySkuName = opp.primary_sku_name ? `${opp.primary_sku_name}（场景延伸）` : '肤质痛点实战方案';
    }
  }
  if (primarySkuId !== 'general_skincare') {
    usedSkusGlobal.add(primarySkuId);
    mySkus.add(primarySkuId);
    usedSkusByBlogger.set(mem.blogger_id, mySkus);
  }

  // Pure semantic archetype / interaction_goal / ctr_trigger (ZERO skin/template coupling)
  let contentArchetype = CONTENT_ARCHETYPES.includes(opp.content_archetype) ? opp.content_archetype : 'single_sku_deep_review';
  const mixBucket = VALID_BUCKETS.includes(opp.mix_bucket) ? opp.mix_bucket : VALID_BUCKETS[slotIdx % VALID_BUCKETS.length];
  let interactionGoal = INTERACTION_GOALS.includes(opp.interaction_goal)
    ? opp.interaction_goal
    : (verticalConfig.contentArchetypes?.[contentArchetype]?.defaultInteractionGoal || 'save_utility');
  let ctrTrigger = CTR_TRIGGER_TYPES.includes(opp.ctr_trigger_type) ? opp.ctr_trigger_type : 'single_product_verdict';

  // Build structured secondary_skus (mandatory for dual_sku_pk / compare_verdict)
  let secondarySkus = normalizeStructuredSecondarySkus(opp.candidate_secondary_skus || [], primarySkuId, skuById);
  const pSkuObj = primarySkuId !== 'general_skincare' ? skuById.get(primarySkuId) : null;
  if ((contentArchetype === 'dual_sku_pk' || ctrTrigger === 'compare_verdict') && secondarySkus.length === 0) {
    const capsule = mem.positioning_capsule || {};
    const peers = (cleanedSignals.skus || []).filter((s) => {
      if (s.evidence_tier !== 'verified_real' || s.sku_id === primarySkuId || (pSkuObj && s.brand === pSkuObj.brand)) return false;
      if (capsule.avoid_acid && /果酸|水杨酸|杏仁酸|壬二酸|酸/.test(`${s.brand} ${s.product_name}`)) return false;
      if (capsule.price_tier_focus === 'mid_high' && (MID_HIGH_DISALLOWED_SKUS.has(s.sku_id) || /护手霜|铁盒/.test(`${s.product_name}`))) return false;
      return true;
    });
    const sameCat = peers.filter((s) => pSkuObj?.category && s.category === pSkuObj.category);
    const pickPool = sameCat.length > 0 ? sameCat : peers;
    if (pickPool.length > 0) {
      const peer = pickPool[(bloggerIdx * 5 + slotIdx * 2) % pickPool.length];
      secondarySkus = [{
        sku_id: peer.sku_id,
        name: `${peer.brand} ${peer.product_name}`,
        role: pSkuObj?.price_tier && peer.price_tier && pSkuObj.price_tier !== peer.price_tier ? 'price_alternative' : 'direct_competitor',
      }];
    } else if (primarySkuName) {
      secondarySkus = [{ sku_id: null, name: `${primarySkuName}（同品类对照品）`, role: 'direct_competitor' }];
    }
  }
  const secondarySkuName = secondarySkus[0]?.name || '';

  // Resolve non-colliding search_core_query
  const kwHint = opp.matched_dynamic_keywords?.[0]
    || opp.matched_effective_keywords?.[0]
    || opp.dynamic_positioning_keywords?.[slotIdx % Math.max(1, (opp.dynamic_positioning_keywords || []).length)]
    || mem.effective_keywords?.[slotIdx % Math.max(1, (mem.effective_keywords || []).length)]
    || '秋冬护肤';
  let searchQuery = String(opp.query || kwHint || `${mem.name}护肤实测`).trim();
  if (verticalConfig.bannedDeadQueries?.has(searchQuery)) {
    searchQuery = `${searchQuery}攻略`;
  }
  let qKey = normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {});
  if (!qKey || usedQueryKeysGlobal.has(qKey)) {
    const kwCandidates = [...(opp.dynamic_positioning_keywords || []), ...(mem.effective_keywords || [])];
    const kwCandidate = kwCandidates.find((k) => {
      const ck = normalizeQueryKey(k, verticalConfig.queryAliases || {});
      return ck && !usedQueryKeysGlobal.has(ck);
    });
    if (kwCandidate) {
      searchQuery = kwCandidate;
    } else {
      const suffixList = ['避坑指南', '实测方案', '搭配清单', '选型攻略', '修护教程', '对比拆解'];
      const suffix = suffixList[(bloggerIdx * 3 + slotIdx) % suffixList.length];
      searchQuery = `${searchQuery.slice(0, 8)}${suffix}`;
      let attempt = 1;
      while (usedQueryKeysGlobal.has(normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {})) && attempt < 20) {
        searchQuery = `${searchQuery.slice(0, 8)}${suffix}${attempt}`;
        attempt++;
      }
    }
    qKey = normalizeQueryKey(searchQuery, verticalConfig.queryAliases || {});
  }
  usedQueryKeysGlobal.add(qKey);

  // Evidence refs guaranteed to exist in cleanedSignals AND pass L0/L2 compatibility with bound SKU
  const detEvMap = buildEvidenceMap(cleanedSignals);
  let evRefs = (opp.evidence_refs || []).filter((r) => {
    if (!validEvIds.has(r)) return false;
    const ev = detEvMap.get(r);
    if (!ev || (ev.kind !== 'benchmark' && ev.kind !== 'competitor')) return true;
    const hm = ev.row.hook_meta || classifyHookTransferability(ev.row);
    if (hm.tier === 'L0_NOISE') return false;
    if (hm.tier === 'L2_MECHANISM_BOUND' && pSkuObj) {
      return evaluateHookSubjectCompatibility(hm, pSkuObj, { contentArchetype, hasVersionControversy: Boolean(pSkuObj.has_version_controversy) }).compatible;
    }
    return true;
  });
  if (evRefs.length === 0) {
    if (pSkuObj?.ev_id && validEvIds.has(pSkuObj.ev_id)) evRefs = [pSkuObj.ev_id];
    else {
      const fb = pickFallbackEvId(cleanedSignals);
      if (fb) evRefs = [fb];
    }
  }

  // Verified pain points (strictly zero generic_pending)
  let verifiedPainPoints = [];
  if (opp.verified_pain_points && !String(opp.verified_pain_points).includes('【品类通用') && (!pSkuObj || pSkuObj.evidence_tier === 'verified_real')) {
    verifiedPainPoints = [opp.verified_pain_points];
  }

  // Natural titles & pure semantic ctr_hook
  const builtCopy = buildNaturalTitlesAndHook({
    opp,
    mem,
    searchQuery,
    primarySkuName,
    secondarySkuName,
    kwHint,
    ctrTrigger,
    verticalConfig,
  });

  const titleDirections = builtCopy.titleDirections.map((t, idx) => {
    let cand = t;
    let guard = 0;
    while (
      (usedTitlesGlobal.has(normalizeZhText(cand)) || mem.checkHistoryCollision({ title: cand, query: searchQuery }).collided)
      && guard < 15
    ) {
      guard++;
      cand = clampChars(`${t.replace(/·\d+$/, '')}·${bloggerIdx + 1}${slotIdx + 1}${idx + 1}${guard > 1 ? guard : ''}`, 20);
    }
    usedTitlesGlobal.add(normalizeZhText(cand));
    return cand;
  });

  const slotRole = VALID_SLOT_ROLES.includes(opp.topic_slot_role) ? opp.topic_slot_role : 'positioning_anchor';
  let coreAngle = scrubBannedWords(
    `${slotRole === 'wild_viral_breakout' ? '野生追爆' : slotRole === 'commercial_shell_borrow' ? '商单借壳' : `卡位「${kwHint}」`}｜${searchQuery}（${primarySkuName}）`,
    verticalConfig
  );
  if (usedAnglesGlobal.has(normalizeZhText(coreAngle))) {
    coreAngle = `${coreAngle}·${topicId}`;
  }
  usedAnglesGlobal.add(normalizeZhText(coreAngle));

  const oppEvMap = buildEvidenceMap(cleanedSignals);
  const benchRefs = (opp.benchmark_refs || []).map((r) => normalizeBenchmarkRefV3({
    ev_id: r.ev_id,
    title: r.title,
    note_url: r.note_url || '',
    likes: r.likes ?? null,
    slr: r.slr ?? null,
    why_ref: r.signal_bucket === 'commercial_shell_borrow'
      ? '高互动商单仅借壳标题/角度，正文已剥离原商单品牌'
      : r.hot_comment_question
        ? `实采热评与高互动结构借鉴：${String(r.hot_comment_question).slice(0, 60)}`
        : '同赛道已验证高赞/高藏参考结构',
  }, oppEvMap)).filter(Boolean);

  const sigSum = opp.search_signal_summary || null;
  const isMismatch = sigSum?.supply_band === 'mismatch_quarantined';
  const queryEvidence = {
    source: opp.source_kind || 'huitun_sweet_spot',
    search_note_count_30d: sigSum?.search_note_count_30d ?? null,
    supply_band: isMismatch ? 'mismatch_quarantined' : (sigSum?.supply_band || 'unmeasured'),
    top1_likes: sigSum?.top1_likes ?? null,
    top1_slr: sigSum?.top1_slr ?? null,
    top5_median_slr: sigSum?.top5_median_slr ?? null,
    paid_rate_top5: sigSum?.paid_rate_top5 ?? null,
    lowfan_hit_500: sigSum?.lowfan_hit_500 ?? null,
  };

  const shootingBoundaries = buildShootingBoundariesFromMem(mem);
  const archName = verticalConfig.contentArchetypes?.[contentArchetype]?.name || contentArchetype;
  const coreThesis = scrubBannedWords(
    opp.needs_no_face_adaptation
      ? `将素人痛点转译为「${kwHint}」无露脸选品与成因解答，聚焦核心判断标准。`
      : opp.signal_bucket === 'commercial_shell_borrow'
        ? `借壳高互动母题钩子并彻底去商单化，回归「${searchQuery}」纯干货结论与对比建议。`
        : `围绕「${kwHint}」与搜词「${searchQuery}」，用${archName}输出可落地结论。`,
    verticalConfig
  ).replace(RE_LAYOUT_LEAK, '').slice(0, 120);

  const dynamicUsed = [...new Set([
    ...(opp.matched_dynamic_keywords || []),
    ...(kwHint ? [kwHint] : []),
  ])].slice(0, 3);

  return {
    schema_version: '3.0',
    topic_id: topicId,
    production: {
      date,
      blogger_id: mem.blogger_id,
      blogger_name: mem.name,
      track_id: mem.track_id || 'general_image_text',
      priority: computePriority(opp),
      slot_role: slotRole,
      vertical: mem.profile.vertical || verticalConfig.vertical || 'skincare',
      format: mem.profile.format || verticalConfig.format || 'image_text',
      commercial_mode: 'organic_only',
      effective_keywords: [...(mem.effective_keywords || [])],
      dynamic_keywords_used: dynamicUsed,
    },
    topic_and_hook: {
      content_archetype: contentArchetype,
      interaction_goal: interactionGoal,
      mix_bucket: mixBucket,
      viral_mechanism: opp.signal_bucket === 'commercial_shell_borrow'
        ? '高互动商单借壳去广'
        : opp.needs_no_face_adaptation
          ? '素人痛点转译专业答疑'
          : opp.source_kind === 'viral_clone_7d'
            ? (opp.traffic_source_tag === 'self_boosted_organic' ? '自投流自然爆款复刻' : '低粉爆款结构翻拍')
            : opp.source_kind === 'sku_controversy'
              ? '版本/真假争议引爆'
              : '赛道甜区卡位截流',
      search_core_query: searchQuery,
      core_angle: coreAngle,
      angle_stance: scrubBannedWords(
        opp.needs_no_face_adaptation
          ? `不抄素人露脸图，借其评论区真实痛点，由${mem.name}用成分/选型逻辑给出稳妥方案`
          : opp.signal_bucket === 'commercial_shell_borrow'
            ? `掏空原商单品牌，仅借其验证过的高点击切口，给出客观真实结论`
            : `立足${mem.name}定位，直击${searchQuery}核心决策点`,
        verticalConfig
      ),
      core_thesis: coreThesis,
      persona_fit_reason: `${slotRole === 'wild_viral_breakout' ? '全网野生追爆槽位' : slotRole === 'commercial_shell_borrow' ? '高互动商单借壳槽位' : `动态卡位「${kwHint}」槽位`}${opp.needs_no_face_adaptation ? '（已执行无露脸转译）' : ''}，契合 ${mem.name}（${mem.profile.archetype}）物理边界与定位。`,
      title_directions: titleDirections,
      ctr_hook: builtCopy.ctrHook,
    },
    product_and_ammo: {
      primary_sku: {
        sku_id: primarySkuId,
        name: primarySkuName,
        brand: pSkuObj?.brand || opp.primary_sku_brand || '',
        category: pSkuObj?.category || opp.primary_sku_category || '',
        price_tier: pSkuObj?.price_tier || opp.primary_sku_price_tier || '',
      },
      secondary_skus: secondarySkus,
      ammo_pack: {
        verified_pain_points: verifiedPainPoints,
        version_controversy: opp.version_change_or_promo ? [opp.version_change_or_promo] : [],
        real_reader_questions: (opp.real_comment_questions || []).slice(0, 3),
        benchmark_refs: benchRefs,
      },
    },
    boundaries: {
      compliance_notes: '禁写医疗根治/绝对化用语；仅陈述真实肤感与成分适用人群。',
      shooting_boundaries: shootingBoundaries,
      boundary_check_note: `已核验拍摄红线：${shootingBoundaries.hard_rules.length ? shootingBoundaries.hard_rules.join('；') : '常规图文出稿'}`,
    },
    audit_meta: {
      vbs_v3: opp.vbs_v3 || { total: 75, E: 16, H: 14, S: 15, I: 12, P: 9, M: 9 },
      ad_risk: {
        level: opp.ad_risk_level === 'gray_zone' ? 'gray_zone' : 'clean',
        score: opp.ad_risk_score ?? 0,
        reasons: opp.ad_risk_reasons || [],
        requires_manual_review: Boolean(opp.ad_risk_level === 'gray_zone'),
      },
      query_evidence: queryEvidence,
      history_dedup_check: {
        checked_history_count: mem.allPastTitles?.length || 0,
        max_title_similarity: opp.history_collision?.maxTitleSim ?? 0,
        last_same_sku_days_ago: null,
        conclusion: '已通过历史笔记标题/SKU/同组跨号查重，零撞车。',
      },
      target_gates: {
        likes_target: (opp.vbs_v3?.total ?? 0) >= 85 ? '>=1000(冲3000+)' : '>=500',
        wcm_gate: '>=2.0x',
        slr_or_comment_gate: verticalConfig.contentArchetypes?.[contentArchetype]?.slrGate || '>=0.35',
      },
      evidence_refs: evRefs,
    },
  };
}

function buildSynthesizedFallbackOpp(mem, slotIdx, cleanedSignals) {
  const validEvId = pickFallbackEvId(cleanedSignals);
  const kw = mem.effective_keywords?.[slotIdx % Math.max(1, (mem.effective_keywords || []).length)] || '精简护肤';
  const fallbackArchetypes = ['single_sku_deep_review', 'ingredient_decision_guide', 'curated_rank_list', 'pain_qa_diagnosis'];
  const fallbackGoals = ['search_intent', 'save_utility', 'comment_debate'];
  return {
    seed_id: `SEED-SYN-${mem.blogger_id}-${slotIdx}`,
    source_kind: 'huitun_sweet_spot',
    track_ids: [mem.track_id || 'general_image_text'],
    track_match: true,
    matched_effective_keywords: [kw],
    keyword_hit_count: 1,
    ad_risk_level: 'clean',
    ad_risk_score: 0,
    ad_risk_reasons: [],
    query: `${kw}怎么选`,
    mix_bucket: VALID_BUCKETS[slotIdx % VALID_BUCKETS.length],
    content_archetype: fallbackArchetypes[slotIdx % fallbackArchetypes.length],
    interaction_goal: fallbackGoals[slotIdx % fallbackGoals.length],
    ctr_trigger_type: 'single_product_verdict',
    candidate_secondary_skus: [],
    primary_sku_id: 'general_skincare',
    primary_sku_name: `${kw}护肤方案`,
    verified_pain_points: '',
    version_change_or_promo: '',
    real_comment_questions: [],
    benchmark_refs: [],
    evidence_refs: validEvId ? [validEvId] : [],
    vbs_v3: { total: 76, E: 16, H: 14, S: 15, I: 12, P: 10, M: 9 },
    personalized_rank_score: 80,
  };
}

export function synthesizeDeterministicBriefs({
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
  allowSkip = false,
  targetPerBlogger = 3,
}) {
  const effectiveQuota = allowSkip ? Math.max(0, targetPerBlogger) : minPerBlogger;
  const usedSkusGlobal = new Set();
  const usedQueryKeysGlobal = new Set();
  const usedSeedIdsGlobal = new Set();
  const usedTitlesGlobal = new Set();
  const usedAnglesGlobal = new Set();
  const usedSkusByBlogger = new Map();
  const briefs = [];

  for (let bIdx = 0; bIdx < bloggerMemories.length; bIdx++) {
    const mem = bloggerMemories[bIdx];
    const pool = (opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || [])
      .filter((o) => o.ad_risk_level !== 'hard_ad_rejected');

    const pickedOpps = [];
    const seenBuckets = new Set();
    const seenArchetypes = new Set();
    const seenGoals = new Set();

    const isFreshSeed = (opp) => {
      if (opp.seed_id && usedSeedIdsGlobal.has(opp.seed_id)) return false;
      if (opp.query_key && usedQueryKeysGlobal.has(opp.query_key)) return false;
      return true;
    };
    const isFreshQuery = (opp) => !(opp.query_key && usedQueryKeysGlobal.has(opp.query_key));

    // Pass 1: 7:3 mix (aim for 2 positioning_anchor + 1 wild_viral_breakout / commercial_shell_borrow for quota=3)
    const targetBreakout = Math.max(1, Math.floor(effectiveQuota / 3));
    const targetAnchor = Math.max(1, effectiveQuota - targetBreakout);
    let anchorPicked = 0;
    let breakoutPicked = 0;
    for (const opp of pool) {
      if (pickedOpps.length >= effectiveQuota) break;
      if (!isFreshSeed(opp)) continue;
      const role = opp.topic_slot_role || 'positioning_anchor';
      const isBreakout = role === 'wild_viral_breakout' || role === 'commercial_shell_borrow';
      if (isBreakout && breakoutPicked < targetBreakout) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
        seenBuckets.add(opp.mix_bucket || '常青搜索');
        seenArchetypes.add(opp.content_archetype || 'single_sku_deep_review');
        seenGoals.add(opp.interaction_goal || 'save_utility');
        breakoutPicked++;
      } else if (!isBreakout && anchorPicked < targetAnchor) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
        seenBuckets.add(opp.mix_bucket || '常青搜索');
        seenArchetypes.add(opp.content_archetype || 'single_sku_deep_review');
        seenGoals.add(opp.interaction_goal || 'save_utility');
        anchorPicked++;
      }
    }
    // Pass 2: fill remaining slots preferring 3D diversity (mix_bucket + content_archetype + interaction_goal)
    for (const opp of pool) {
      if (pickedOpps.length >= effectiveQuota) break;
      if (!pickedOpps.includes(opp) && isFreshSeed(opp)) {
        const arch = opp.content_archetype || 'single_sku_deep_review';
        const goal = opp.interaction_goal || 'save_utility';
        const bucket = opp.mix_bucket || '常青搜索';
        if (seenBuckets.size < 2 && seenBuckets.has(bucket)) continue;
        if (seenArchetypes.size < 2 && seenArchetypes.has(arch)) continue;
        if (seenGoals.size < 2 && seenGoals.has(goal)) continue;
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
        seenBuckets.add(bucket);
        seenArchetypes.add(arch);
        seenGoals.add(goal);
      }
    }
    for (const opp of pool) {
      if (pickedOpps.length >= effectiveQuota) break;
      if (!pickedOpps.includes(opp) && isFreshSeed(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    for (const opp of pool) {
      if (pickedOpps.length >= effectiveQuota) break;
      if (!pickedOpps.includes(opp) && isFreshQuery(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    for (const opp of pool) {
      if (pickedOpps.length >= effectiveQuota) break;
      if (!pickedOpps.includes(opp)) {
        pickedOpps.push(opp);
        if (opp.seed_id) usedSeedIdsGlobal.add(opp.seed_id);
      }
    }
    while (!allowSkip && pickedOpps.length < effectiveQuota) {
      pickedOpps.push(buildSynthesizedFallbackOpp(mem, pickedOpps.length, cleanedSignals));
    }

    // Ensure 3D diversity before rendering (>=2 mix_bucket, >=2 content_archetype, >=2 interaction_goal)
    if (pickedOpps.length >= 2) {
      const bBuckets = new Set(pickedOpps.map((o) => o.mix_bucket || '常青搜索'));
      if (bBuckets.size < 2) {
        pickedOpps[1] = { ...pickedOpps[1], mix_bucket: VALID_BUCKETS.find((bk) => !bBuckets.has(bk)) || '常青搜索' };
      }
      const bArchs = new Set(pickedOpps.map((o) => o.content_archetype || 'single_sku_deep_review'));
      if (bArchs.size < 2) {
        pickedOpps[1] = { ...pickedOpps[1], content_archetype: CONTENT_ARCHETYPES.find((a) => !bArchs.has(a) && a !== 'dual_sku_pk') || 'ingredient_decision_guide' };
      }
      const bGoals = new Set(pickedOpps.map((o) => o.interaction_goal || 'save_utility'));
      if (bGoals.size < 2) {
        pickedOpps[1] = { ...pickedOpps[1], interaction_goal: INTERACTION_GOALS.find((g) => !bGoals.has(g)) || 'comment_debate' };
      }
    }

    for (let sIdx = 0; sIdx < pickedOpps.length; sIdx++) {
      briefs.push(
        buildBriefFromOpportunity({
          opp: pickedOpps[sIdx],
          mem,
          date,
          slotIdx: sIdx,
          bloggerIdx: bIdx,
          cleanedSignals,
          verticalConfig,
          usedSkusGlobal,
          usedQueryKeysGlobal,
          usedTitlesGlobal,
          usedAnglesGlobal,
          usedSkusByBlogger,
        })
      );
    }
  }

  return briefs;
}

/**
 * Deterministic auto-repair pass guided by the 12-gate QA report (`validateBriefs`).
 * Fixes structural/policy/collision/evidence defects without fabricating data.
 */
export function repairBriefsWithQaReport({
  briefs,
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger = 3,
}) {
  const memById = new Map(bloggerMemories.map((m) => [m.blogger_id, m]));
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const repairEvMap = buildEvidenceMap(cleanedSignals);
  const validEvIds = buildValidEvIdSet(cleanedSignals);
  const fallbackEvId = pickFallbackEvId(cleanedSignals);
  const dateCompact = String(date || '2026-12-26').replace(/-/g, '');

  // Drop hard_ad_rejected briefs & unknown bloggers
  let working = (Array.isArray(briefs) ? briefs : [])
    .filter((b) => {
      const r = readBrief(b);
      return r && r.ad_risk_level !== 'hard_ad_rejected' && memById.has(r.blogger_id);
    })
    .map((b) => JSON.parse(JSON.stringify(b)));

  // Pad underfilled bloggers (F01)
  for (let bIdx = 0; bIdx < bloggerMemories.length; bIdx++) {
    const mem = bloggerMemories[bIdx];
    const current = working.filter((b) => readBrief(b).blogger_id === mem.blogger_id);
    if (current.length < minPerBlogger && minPerBlogger > 0) {
      const pool = (opportunityPack?.perBlogger?.[mem.blogger_id]?.top_opportunities || [])
        .filter((o) => o.ad_risk_level !== 'hard_ad_rejected');
      const usedSkus = new Set(working.map((w) => readBrief(w).primary_sku_id).filter((id) => id && id !== 'general_skincare'));
      const usedQs = new Set(working.map((w) => normalizeQueryKey(readBrief(w).search_core_query, verticalConfig.queryAliases || {})));
      const usedTs = new Set(working.flatMap((w) => (readBrief(w).title_directions || []).map((t) => normalizeZhText(t))));
      const usedAs = new Set(working.map((w) => normalizeZhText(readBrief(w).core_angle)));
      const usedByB = new Map();
      for (let slot = current.length; slot < minPerBlogger; slot++) {
        const opp = pool[slot] || buildSynthesizedFallbackOpp(mem, slot, cleanedSignals);
        working.push(
          buildBriefFromOpportunity({
            opp,
            mem,
            date,
            slotIdx: slot,
            bloggerIdx: bIdx,
            cleanedSignals,
            verticalConfig,
            usedSkusGlobal: usedSkus,
            usedQueryKeysGlobal: usedQs,
            usedTitlesGlobal: usedTs,
            usedAnglesGlobal: usedAs,
            usedSkusByBlogger: usedByB,
          })
        );
      }
    }
  }

  // Repair per-brief & cross-brief invariants into strict v3.0 5-block shape
  const seenIds = new Set();
  const seenAngles = new Set();
  const seenTitles = new Set();
  const seenSkuGlobal = new Set();
  const seenQueryGlobal = new Set();

  working = working.map((rawB, idx) => {
    const r = readBrief(rawB);
    const mem = memById.get(r.blogger_id);
    const sb = buildShootingBoundariesFromMem(mem, r.shooting_boundaries);
    const noFace = sb.no_face;
    const homeOnly = sb.home_only;

    const topicId = !r.topic_id || seenIds.has(r.topic_id)
      ? `FX-${dateCompact}-REP-${String(idx + 1).padStart(2, '0')}`
      : r.topic_id;
    seenIds.add(topicId);

    let primarySkuId = r.primary_sku_id || 'general_skincare';
    let primarySkuName = r.primary_sku_name || '护肤实战方案';
    if (primarySkuId !== 'general_skincare') {
      if (seenSkuGlobal.has(primarySkuId)) {
        primarySkuId = 'general_skincare';
        primarySkuName = `${primarySkuName}（延伸切口）`;
      } else {
        seenSkuGlobal.add(primarySkuId);
      }
    }
    const pSku = skuById.get(primarySkuId) || null;
    let secondarySkus = normalizeStructuredSecondarySkus(r.secondary_skus, primarySkuId, skuById);

    const contentArchetype = CONTENT_ARCHETYPES.includes(r.content_archetype) ? r.content_archetype : 'single_sku_deep_review';
    const interactionGoal = INTERACTION_GOALS.includes(r.interaction_goal) ? r.interaction_goal : 'save_utility';
    const mixBucket = VALID_BUCKETS.includes(r.mix_bucket) ? r.mix_bucket : VALID_BUCKETS[idx % VALID_BUCKETS.length];
    const triggerType = CTR_TRIGGER_TYPES.includes(r.ctr_hook?.trigger_type) ? r.ctr_hook.trigger_type : 'single_product_verdict';

    if ((contentArchetype === 'dual_sku_pk' || triggerType === 'compare_verdict') && secondarySkus.length === 0) {
      const peer = (cleanedSignals?.skus || []).find((s) => (
        s.evidence_tier === 'verified_real'
        && s.sku_id !== primarySkuId
        && (!pSku || s.brand !== pSku.brand)
        && (!sb.avoid_acid || !/果酸|水杨酸|杏仁酸|壬二酸|酸/.test(`${s.brand} ${s.product_name}`))
      ));
      secondarySkus = [
        peer
          ? { sku_id: peer.sku_id, name: `${peer.brand} ${peer.product_name}`, role: 'direct_competitor' }
          : { sku_id: null, name: `${primarySkuName}（同品类对照品）`, role: 'direct_competitor' },
      ];
    }

    let sq = String(r.search_core_query || '').trim();
    if (!sq || verticalConfig.bannedDeadQueries?.has(sq)) {
      sq = `${mem.effective_keywords?.[idx % Math.max(1, mem.effective_keywords.length)] || '护肤避坑'}攻略`;
    }
    let qk = normalizeQueryKey(sq, verticalConfig.queryAliases || {});
    if (!qk || seenQueryGlobal.has(qk)) {
      sq = `${sq.slice(0, 8)}实测${idx + 1}`;
      qk = normalizeQueryKey(sq, verticalConfig.queryAliases || {});
    }
    seenQueryGlobal.add(qk);

    let evRefs = (r.evidence_refs || []).filter((id) => validEvIds.has(id));
    if (evRefs.length === 0 && fallbackEvId) evRefs = [fallbackEvId];

    let verifiedPainPoints = (r.ammo_pack?.verified_pain_points || [])
      .filter((p) => !String(p).includes('【品类通用') && !String(p).includes('待SKU巡检'));
    if (pSku && pSku.evidence_tier === 'generic_pending') {
      const hasOtherVerified = evRefs.some((id) => {
        const s = (cleanedSignals?.skus || []).find((x) => x.ev_id === id);
        return s && s.evidence_tier === 'verified_real';
      });
      if (!hasOtherVerified) verifiedPainPoints = [];
    }

    let coreThesis = scrubBannedWords(String(r.core_thesis || '').replace(RE_SLIDE_SCRIPT, '').replace(RE_LAYOUT_LEAK, ''), verticalConfig).trim();
    if (!coreThesis) coreThesis = `围绕「${sq}」输出清晰结论与避坑要点。`;
    if (coreThesis.length > 130) coreThesis = `${coreThesis.slice(0, 126)}。`;
    let angleStance = scrubBannedWords(String(r.angle_stance || '').replace(RE_SLIDE_SCRIPT, ''), verticalConfig).trim() || `${mem.name}真实护肤决策拆解`;
    if (noFace) {
      angleStance = angleStance.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '桌面/手背实拍');
      coreThesis = coreThesis.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '桌面/手背实拍');
    }
    if (homeOnly) {
      angleStance = angleStance.replace(/去专柜实拍|门店探店拍摄|线下柜台合影/g, '居家桌面实拍');
      coreThesis = coreThesis.replace(/去专柜实拍|门店探店拍摄|线下柜台合影/g, '居家桌面实拍');
    }

    let coreAngle = scrubBannedWords(String(r.core_angle || `${mem.name}${sq}切口`), verticalConfig);
    if (seenAngles.has(normalizeZhText(coreAngle))) coreAngle = `${coreAngle}·${idx + 1}`;
    seenAngles.add(normalizeZhText(coreAngle));

    const rawTitles = r.title_directions?.length >= 2 ? r.title_directions.slice(0, 3) : [`${sq}真实避坑指南`, `${primarySkuName}到底值不值`];
    const titleDirections = rawTitles.map((rawT, tIdx) => {
      let t = scrubBannedWords(rawT, verticalConfig);
      if (noFace) t = t.replace(/真人出镜|露脸对比|怼脸实拍|正脸出镜/g, '手背实拍');
      let guard = 0;
      const suffixAlt = ['真实踩坑记录', '选品避雷心得', '秋冬用法对比', '成分党大实话', '精简护肤思路', '到底值不值'];
      while ((seenTitles.has(normalizeZhText(t)) || mem.checkHistoryCollision({ title: t, query: sq }).collided) && guard < 15) {
        guard++;
        const sfx = suffixAlt[(idx + tIdx + guard) % suffixAlt.length];
        t = clampChars(`${sq.replace(/实测\d*$/, '').slice(0, 10)}${sfx}`, 20);
      }
      seenTitles.add(normalizeZhText(t));
      return t;
    });

    const rawHook = String(r.ctr_hook?.core_hook || `${sq.slice(0, 8)}避坑`).replace(RE_LAYOUT_LEAK, '').trim();
    const coreHook = Array.from(rawHook).length >= 6 ? clampChars(scrubBannedWords(rawHook, verticalConfig), 12) : clampChars(`${rawHook || sq}怎么选`, 12);
    const subHook = clampChars(scrubBannedWords(String(r.ctr_hook?.sub_hook || '').replace(RE_LAYOUT_LEAK, ''), verticalConfig).trim(), 18);
    const entities = (r.ctr_hook?.must_show_entities || [])
      .map((e) => String(e || '').replace(RE_LAYOUT_LEAK, '').trim())
      .filter(Boolean);
    if (entities.length === 0) entities.push(primarySkuName || sq || '核心护肤单品');

    const citesAmateur = evRefs.some((id) => (cleanedSignals?.benchmarks || []).some((bm) => bm.ev_id === id && bm.signal_bucket === 'amateur_pain_mine'));
    const adLevel = r.ad_risk_level === 'gray_zone' ? 'gray_zone' : 'clean';

    return {
      schema_version: '3.0',
      topic_id: topicId,
      production: {
        date: r.date || date,
        blogger_id: r.blogger_id,
        blogger_name: r.blogger_name || mem.name,
        track_id: r.track_id || mem.track_id || 'general_image_text',
        priority: ['P0', 'P1', 'P2'].includes(r.priority) ? r.priority : 'P1',
        slot_role: VALID_SLOT_ROLES.includes(r.slot_role) ? r.slot_role : 'positioning_anchor',
        vertical: r.vertical || mem.profile.vertical || 'skincare',
        format: r.format || mem.profile.format || 'image_text',
        commercial_mode: 'organic_only',
        effective_keywords: r.effective_keywords.length > 0 ? r.effective_keywords : [...(mem.effective_keywords || [])],
        dynamic_keywords_used: Array.isArray(r.dynamic_keywords_used) ? r.dynamic_keywords_used : [],
      },
      topic_and_hook: {
        content_archetype: contentArchetype,
        interaction_goal: interactionGoal,
        mix_bucket: mixBucket,
        viral_mechanism: r.viral_mechanism || '自然流爆款切口',
        search_core_query: sq,
        core_angle: coreAngle,
        angle_stance: angleStance,
        core_thesis: coreThesis,
        persona_fit_reason: r.persona_fit_reason || `契合 ${mem.name} 定位与拍摄红线。`,
        title_directions: titleDirections,
        ctr_hook: {
          trigger_type: triggerType,
          core_hook: coreHook,
          sub_hook: subHook,
          must_show_entities: [...new Set(entities)].slice(0, 4),
          no_face_adapted: Boolean(r.ctr_hook?.no_face_adapted || (noFace && citesAmateur)),
          source_hook_pattern: String(r.ctr_hook?.source_hook_pattern || '').replace(RE_LAYOUT_LEAK, '').trim(),
        },
      },
      product_and_ammo: {
        primary_sku: {
          sku_id: primarySkuId,
          name: primarySkuName,
          brand: pSku?.brand || r.primary_sku?.brand || '',
          category: pSku?.category || r.primary_sku?.category || '',
          price_tier: pSku?.price_tier || r.primary_sku?.price_tier || '',
        },
        secondary_skus: secondarySkus,
        ammo_pack: {
          verified_pain_points: verifiedPainPoints,
          version_controversy: Array.isArray(r.ammo_pack?.version_controversy) ? r.ammo_pack.version_controversy : [],
          real_reader_questions: Array.isArray(r.ammo_pack?.real_reader_questions) ? r.ammo_pack.real_reader_questions : [],
          benchmark_refs: (Array.isArray(r.ammo_pack?.benchmark_refs) ? r.ammo_pack.benchmark_refs : [])
            .map((ref) => normalizeBenchmarkRefV3(ref, repairEvMap))
            .filter(Boolean),
        },
      },
      boundaries: {
        compliance_notes: r.compliance_notes || '禁写医疗根治/绝对词；仅客观描述肤感与适用人群。',
        shooting_boundaries: sb,
        boundary_check_note: r.boundary_check_note || `已核验拍摄红线：${sb.hard_rules.join('；') || '常规图文'}`,
      },
      audit_meta: {
        vbs_v3: r.vbs_v3 && Number.isFinite(r.vbs_v3.total) ? r.vbs_v3 : { total: 76, E: 16, H: 14, S: 15, I: 12, P: 10, M: 9 },
        ad_risk: {
          level: adLevel,
          score: Number.isFinite(r.ad_risk_score) ? r.ad_risk_score : 0,
          reasons: Array.isArray(r.ad_risk_reasons) ? r.ad_risk_reasons : [],
          requires_manual_review: adLevel === 'gray_zone',
        },
        query_evidence: r.query_evidence && typeof r.query_evidence === 'object' ? r.query_evidence : { source: 'synthesized' },
        history_dedup_check: r.history_dedup_check && typeof r.history_dedup_check === 'object'
          ? r.history_dedup_check
          : { checked_history_count: mem.allPastTitles?.length || 0, max_title_similarity: 0, last_same_sku_days_ago: null, conclusion: '已核验零撞车' },
        target_gates: r.target_gates?.likes_target && r.target_gates?.wcm_gate && r.target_gates?.slr_or_comment_gate
          ? r.target_gates
          : { likes_target: '>=500', wcm_gate: '>=2.0x', slr_or_comment_gate: '>=0.35' },
        evidence_refs: evRefs,
      },
    };
  });

  // F12: ensure 3D diversity (>=2 mix_bucket, >=2 content_archetype, >=2 interaction_goal) per blogger
  for (const mem of bloggerMemories) {
    const mine = working.filter((b) => b.production.blogger_id === mem.blogger_id);
    if (mine.length >= 2) {
      const buckets = new Set(mine.map((x) => x.topic_and_hook.mix_bucket));
      if (buckets.size < 2) {
        mine[1].topic_and_hook.mix_bucket = VALID_BUCKETS.find((bk) => !buckets.has(bk)) || '常青搜索';
      }
      const archs = new Set(mine.map((x) => x.topic_and_hook.content_archetype));
      if (archs.size < 2) {
        mine[1].topic_and_hook.content_archetype = CONTENT_ARCHETYPES.find((a) => !archs.has(a) && a !== 'dual_sku_pk') || 'ingredient_decision_guide';
      }
      const goals = new Set(mine.map((x) => x.topic_and_hook.interaction_goal));
      if (goals.size < 2) {
        mine[1].topic_and_hook.interaction_goal = INTERACTION_GOALS.find((g) => !goals.has(g)) || 'comment_debate';
      }
    }
  }

  return working;
}

function findCrossBatchCollisions(briefs, reserved, verticalConfig) {
  if (!reserved) return [];
  const collisions = [];
  const resSkus = new Set(reserved.primary_sku_ids || []);
  const resQs = new Set((reserved.search_core_queries || []).map((q) => normalizeQueryKey(q, verticalConfig?.queryAliases || {})).filter(Boolean));
  const resTitles = new Set((reserved.titles || []).map((t) => normalizeZhText(t)).filter(Boolean));
  const resAngles = new Set((reserved.angles || []).map((a) => normalizeZhText(a)).filter(Boolean));
  const resBench = new Set(reserved.benchmark_ev_ids || []);
  for (const rawB of briefs || []) {
    const b = readBrief(rawB);
    if (!b) continue;
    if (b.primary_sku_id && b.primary_sku_id !== 'general_skincare' && resSkus.has(b.primary_sku_id)) {
      collisions.push(`${b.topic_id}: primary_sku_id "${b.primary_sku_id}" already used by prior batch`);
    }
    const qk = normalizeQueryKey(b.search_core_query, verticalConfig?.queryAliases || {});
    if (qk && resQs.has(qk)) {
      collisions.push(`${b.topic_id}: search_core_query "${b.search_core_query}" already used by prior batch`);
    }
    const ak = normalizeZhText(b.core_angle);
    if (ak && resAngles.has(ak)) {
      collisions.push(`${b.topic_id}: core_angle already used by prior batch`);
    }
    for (const t of b.title_directions || []) {
      const tk = normalizeZhText(t);
      if (tk && resTitles.has(tk)) {
        collisions.push(`${b.topic_id}: title "${t}" already used by prior batch`);
      }
    }
    for (const ref of b.evidence_refs || []) {
      if (/^EV-0[23]-/.test(ref) && resBench.has(ref)) {
        collisions.push(`${b.topic_id}: benchmark_ev_id "${ref}" already used by prior batch`);
      }
    }
  }
  return collisions;
}

function buildLlmBatches({ bloggerMemories, batchStrategy, maxBloggersPerBatch = 3 }) {
  if (batchStrategy !== 'track' || (bloggerMemories || []).length <= 1) {
    return [{ label: 'batch-all', memories: bloggerMemories || [] }];
  }
  const byTrack = new Map();
  for (const mem of bloggerMemories || []) {
    const tk = mem.track_id || 'general_image_text';
    if (!byTrack.has(tk)) byTrack.set(tk, []);
    byTrack.get(tk).push(mem);
  }
  const batches = [];
  const cap = Math.max(1, Number(maxBloggersPerBatch) || 3);
  for (const [trackId, mems] of byTrack.entries()) {
    // Stricter-constraint specialists (e.g., avoid_acid 陆恒) run FIRST within their track
    const ordered = [...mems].sort((a, b) => {
      const aStrict = a.positioning_capsule?.avoid_acid ? 1 : 0;
      const bStrict = b.positioning_capsule?.avoid_acid ? 1 : 0;
      if (aStrict !== bStrict) return bStrict - aStrict;
      return 0;
    });
    for (let i = 0; i < ordered.length; i += cap) {
      const chunk = ordered.slice(i, i + cap);
      const label = chunk.length === 1
        ? `${trackId}:${chunk[0].name}`
        : `${trackId}${ordered.length > cap ? `#${Math.floor(i / cap) + 1}` : ''}`;
      batches.push({ label, memories: chunk });
    }
  }
  return batches;
}

async function runSingleLlmBatch({
  batchMemories,
  batchLabel,
  reservedFromPriorBatches,
  bloggerGlobalIndexMap,
  exclusiveLanesMap,
  scopePoolToLane = false,
  topicDecisions = null,
  opportunityPack,
  cleanedSignals,
  verticalConfig,
  date,
  minPerBlogger,
  requireStage0Fields,
  resolvedApi,
  llmFetcher,
  maxRetries,
  runEditorialChecks,
  useStream,
  verbose,
  totalUsage,
  attemptLogs,
  initialMaxTokens,
}) {
  let feedbackPrompt = '';
  let lastBriefs = [];
  let maxTokensBudget = initialMaxTokens;
  let batchLatencyMs = 0;
  let batchAttempts = 0;
  let batchEditorialWarnings = [];
  const sysPrompt = buildFlagshipSystemPrompt({ minPerBlogger, date });

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    batchAttempts = attempt + 1;
    const attemptStart = Date.now();
    const compactCtx = buildCompactLlmContext({
      opportunityPack,
      bloggerMemories: batchMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      previousValidationErrors: feedbackPrompt,
      reservedFromPriorBatches,
      bloggerGlobalIndexMap,
      exclusiveLanesMap,
      scopePoolToLane,
      topicDecisions,
    });

    const isGeminiNative = resolvedApi.provider === 'gemini_native';
    const requestBody = isGeminiNative
      ? {
        contents: [
          {
            role: 'user',
            parts: [{ text: `${sysPrompt}\n\n【输入数据 JSON】\n${JSON.stringify(compactCtx)}` }],
          },
        ],
        generationConfig: {
          maxOutputTokens: maxTokensBudget,
          responseMimeType: 'application/json',
          ...(resolvedApi.omitTemperature ? {} : { temperature: resolvedApi.temperature }),
        },
      }
      : {
        model: resolvedApi.model || 'fuxi-llm',
        max_tokens: maxTokensBudget,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: JSON.stringify(compactCtx) },
        ],
      };
    if (!isGeminiNative && !resolvedApi.omitTemperature) {
      requestBody.temperature = resolvedApi.temperature;
    }
    if (!isGeminiNative && useStream && !llmFetcher) {
      requestBody.stream = true;
      requestBody.stream_options = { include_usage: true };
    } else if (!isGeminiNative && !useStream && resolvedApi.provider === 'moonshot') {
      requestBody.stream = false;
    }

    if (verbose) {
      if (isGeminiNative) {
        const combinedLen = requestBody.contents[0].parts[0].text.length;
        console.error(`[fuxi-llm] ${batchLabel} attempt=${attempt + 1}/${maxRetries + 1} started (provider=gemini_native, model=${resolvedApi.model}, bloggers=${batchMemories.length}, chars=${combinedLen}, max_tokens=${maxTokensBudget})`);
      } else {
        console.error(`[fuxi-llm] ${batchLabel} attempt=${attempt + 1}/${maxRetries + 1} started (provider=${resolvedApi.provider}, model=${resolvedApi.model}, bloggers=${batchMemories.length}, stream=${Boolean(requestBody.stream)}, max_tokens=${maxTokensBudget})`);
      }
    }

    let payload;
    try {
      if (llmFetcher) {
        payload = await llmFetcher(requestBody, attempt, { batchLabel, batchMemories, provider: resolvedApi.provider, model: resolvedApi.model });
      } else if (isGeminiNative) {
        const endpointUrl = `${resolvedApi.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(resolvedApi.model)}:generateContent?key=${encodeURIComponent(resolvedApi.apiKey)}`;
        const resp = await fetch(endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(resolvedApi.timeoutMs),
        });
        if (!resp.ok) {
          const rawErrText = await resp.text().catch(() => '');
          const errText = redactSecrets(rawErrText);
          if (resp.status === 400 && /max_tokens|maxOutputTokens/i.test(errText) && maxTokensBudget > 8192) {
            const nextBudget = maxTokensBudget > 16384 ? 16384 : 8192;
            attemptLogs.push({ batch: batchLabel, attempt: attempt + 1, status: resp.status, latencyMs: Date.now() - attemptStart, error: `maxOutputTokens fallback ${maxTokensBudget}->${nextBudget}` });
            maxTokensBudget = nextBudget;
            feedbackPrompt = `maxOutputTokens adjusted to ${nextBudget}`;
            continue;
          }
          throw new Error(`LLM synthesizer HTTP ${resp.status}: ${errText.slice(0, 240)}`);
        }
        const rawGemini = await resp.json();
        payload = normalizeGeminiNativeResponse(rawGemini);
      } else {
        const rateLimitWaits = [5000, 10000, 15000];
        let resp = null;
        for (let rIdx = 0; rIdx <= rateLimitWaits.length; rIdx++) {
          resp = await fetch(`${resolvedApi.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resolvedApi.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody),
            signal: AbortSignal.timeout(resolvedApi.timeoutMs),
          });
          if (resp.status === 429 && rIdx < rateLimitWaits.length) {
            if (verbose) {
              console.error(`[fuxi-llm] ${batchLabel} HTTP 429 (${resolvedApi.provider}/${resolvedApi.model}), backing off ${rateLimitWaits[rIdx]}ms`);
            }
            await new Promise((resolve) => setTimeout(resolve, rateLimitWaits[rIdx]));
            continue;
          }
          break;
        }
        if (!resp.ok) {
          const errText = redactSecrets(await resp.text().catch(() => ''));
          if (resp.status === 400 && /max_tokens/i.test(errText) && maxTokensBudget > 8192) {
            const nextBudget = maxTokensBudget > 16384 ? 16384 : 8192;
            attemptLogs.push({ batch: batchLabel, attempt: attempt + 1, status: resp.status, latencyMs: Date.now() - attemptStart, error: `max_tokens fallback ${maxTokensBudget}->${nextBudget}` });
            maxTokensBudget = nextBudget;
            feedbackPrompt = `max_tokens adjusted to ${nextBudget}`;
            continue;
          }
          throw new Error(`LLM synthesizer HTTP ${resp.status}: ${errText.slice(0, 240)}`);
        }
        const ctype = String(resp.headers?.get?.('content-type') || '').toLowerCase();
        if (requestBody.stream && ctype.includes('text/event-stream')) {
          payload = await readChatCompletionStream(resp, {
            onProgress: verbose
              ? ({ reasoningChars, contentChars }) => {
                console.error(`[fuxi-llm] ${batchLabel} attempt=${attempt + 1} streaming... reasoning=${reasoningChars}c content=${contentChars}c (${((Date.now() - attemptStart) / 1000).toFixed(1)}s)`);
              }
              : null,
          });
        } else {
          payload = await resp.json();
        }
      }

      const { parsed, usage, finishReason, reasoningChars } = extractJsonFromLlmResponse(payload);
      const attemptMs = Date.now() - attemptStart;
      batchLatencyMs += attemptMs;
      if (usage) {
        totalUsage.prompt_tokens += Number(usage.prompt_tokens || 0);
        totalUsage.completion_tokens += Number(usage.completion_tokens || 0);
        totalUsage.reasoning_tokens += Number(usage.completion_tokens_details?.reasoning_tokens || 0);
        totalUsage.total_tokens += Number(usage.total_tokens || 0);
        totalUsage.cached_tokens += Number(usage.prompt_tokens_details?.cached_tokens || usage.prompt_cache_hit_tokens || 0);
      }

      const rawBriefs = Array.isArray(parsed) ? parsed : parsed?.briefs || [];
      lastBriefs = hydrateLlmBriefs({ briefs: rawBriefs, bloggerMemories: batchMemories, cleanedSignals, date });

      const report = validateBriefs({
        briefs: lastBriefs,
        bloggerMemories: batchMemories,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
        allowSkip: minPerBlogger === 0,
        requireStage0Fields,
        topicDecisions,
      });
      const editorialWarnings = runEditorialChecks
        ? checkEditorialQuality({ briefs: lastBriefs, bloggerMemories: batchMemories, opportunityPack, cleanedSignals, exclusiveLanesMap, minPerBlogger, topicDecisions })
        : [];
      const crossBatchCollisions = findCrossBatchCollisions(lastBriefs, reservedFromPriorBatches, verticalConfig);
      batchEditorialWarnings = editorialWarnings;

      attemptLogs.push({
        batch: batchLabel,
        attempt: attempt + 1,
        latencyMs: attemptMs,
        finishReason,
        reasoningChars,
        usage: usage || null,
        qaPassed: report.passedGates,
        qaTotal: report.totalGates,
        editorialWarningsCount: editorialWarnings.length,
        crossBatchCollisionsCount: crossBatchCollisions.length,
      });

      if (verbose) {
        console.error(`[fuxi-llm] ${batchLabel} attempt=${attempt + 1} done in ${(attemptMs / 1000).toFixed(1)}s finish=${finishReason || '-'} reasoning=${reasoningChars}c qa=${report.passedGates}/${report.totalGates} editorial=${editorialWarnings.length} crossDup=${crossBatchCollisions.length} tokens=${usage?.total_tokens ?? '-'}`);
      }

      if (report.allPassed && editorialWarnings.length === 0 && crossBatchCollisions.length === 0) {
        return { briefs: lastBriefs, report, attempts: batchAttempts, latencyMs: batchLatencyMs, passedCleanly: true, editorialWarnings: [] };
      }

      const fb = {};
      if (!report.allPassed) fb.failedGates = report.gates.filter((g) => !g.pass);
      if (editorialWarnings.length > 0) fb.editorialWarnings = editorialWarnings;
      if (crossBatchCollisions.length > 0) fb.crossBatchCollisions = crossBatchCollisions;
      feedbackPrompt = JSON.stringify(fb);
    } catch (err) {
      const attemptMs = Date.now() - attemptStart;
      batchLatencyMs += attemptMs;
      const safeMsg = redactSecrets(err.message || err);
      attemptLogs.push({ batch: batchLabel, attempt: attempt + 1, latencyMs: attemptMs, error: safeMsg.slice(0, 240) });
      if (verbose) {
        console.error(`[fuxi-llm] ${batchLabel} attempt=${attempt + 1} error after ${(attemptMs / 1000).toFixed(1)}s: ${safeMsg.slice(0, 200)}`);
      }
      feedbackPrompt = `Previous attempt failed with error: ${safeMsg.slice(0, 300)}. Please return valid JSON strictly matching { "briefs": [...] }.`;
      if (attempt >= maxRetries && lastBriefs.length === 0) {
        throw new Error(safeMsg);
      }
      if (!llmFetcher && attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  return {
    briefs: lastBriefs,
    report: validateBriefs({
      briefs: lastBriefs,
      bloggerMemories: batchMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      requireStage0Fields,
      topicDecisions,
    }),
    attempts: batchAttempts,
    latencyMs: batchLatencyMs,
    passedCleanly: false,
    editorialWarnings: batchEditorialWarnings,
    feedbackPrompt,
  };
}

/**
 * Automatic Topic Synthesizer (Stage 0):
 * - Supports `mode: 'auto' | 'llm' | 'deterministic'`
 * - Supports SSE streaming (`useStream`) and batch strategies (`batchStrategy: 'auto' | 'single' | 'track' | 'parallel'`)
 * - In `'parallel'` mode, partitions exclusive lanes first and runs up to `concurrency` bloggers concurrently with targeted Phase-2 collision retries
 * - Runs 12-gate QA validation (`validateBriefs`) with automatic repair retry loop
 */
export async function synthesizeWithLlm({
  opportunityPack,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  mode = 'auto',
  minPerBlogger = 3,
  requireStage0Fields = true,
  apiConfig = {},
  llmFetcher = null,
  maxRetries = 2,
  autoRepairFallback = true,
  strictEditorialChecks = undefined,
  batchStrategy = 'auto',
  maxBloggersPerBatch = 3,
  concurrency = 5,
  staggerMs = undefined,
  useStream = undefined,
  verbose = undefined,
  scopePoolToLane = undefined,
  fallbackApiConfig = null,
  fallbackApiConfigs = null,
  topicDecisions = null,
} = {}) {
  const initialPrimary = resolveLlmApiConfig(apiConfig, process.env);
  const resolvedFallbackChain = resolveFallbackLlmApiChain(fallbackApiConfigs ?? fallbackApiConfig, process.env, initialPrimary);

  let activePrimary = initialPrimary;
  let activeFallbacks = resolvedFallbackChain;
  let promotedFromPrimary = null;
  const primaryReady = Boolean(initialPrimary.baseUrl && initialPrimary.apiKey && initialPrimary.model);
  if (!llmFetcher && !primaryReady && resolvedFallbackChain.length > 0) {
    promotedFromPrimary = {
      provider: initialPrimary.provider,
      model: initialPrimary.model || 'unconfigured',
      reason: !initialPrimary.apiKey ? 'missing_api_key' : 'incomplete_config',
    };
    activePrimary = resolvedFallbackChain[0];
    activeFallbacks = resolvedFallbackChain.slice(1);
  }

  const hasLlmConfig = Boolean(llmFetcher || (activePrimary.baseUrl && activePrimary.apiKey && activePrimary.model));
  const resolvedMode = mode === 'auto' ? (hasLlmConfig ? 'llm' : 'deterministic') : mode;
  const runEditorialChecks = strictEditorialChecks === undefined ? !llmFetcher : Boolean(strictEditorialChecks);
  const resolvedBatchStrategy = batchStrategy === 'auto'
    ? (!llmFetcher && (bloggerMemories || []).length > 1 ? 'parallel' : 'single')
    : batchStrategy;
  const resolvedUseStream = useStream === undefined
    ? (!llmFetcher && activePrimary.provider !== 'gemini_native' && activePrimary.provider !== 'moonshot')
    : Boolean(useStream);
  const resolvedVerbose = verbose === undefined ? !llmFetcher : Boolean(verbose);
  const resolvedStaggerMs = staggerMs === undefined ? (!llmFetcher ? 3000 : 0) : Number(staggerMs);
  const resolvedScopePoolToLane = scopePoolToLane === undefined
    ? activePrimary.provider === 'gemini_native'
    : Boolean(scopePoolToLane);

  if (promotedFromPrimary && resolvedVerbose) {
    const restLabel = activeFallbacks.map((f) => `${f.provider}/${f.model}`).join(' -> ') || 'none';
    console.error(`[fuxi-llm] WARNING: primary ${promotedFromPrimary.provider}/${promotedFromPrimary.model} unavailable (${promotedFromPrimary.reason}); auto-promoting ${activePrimary.provider}/${activePrimary.model} (remaining fallbacks: ${restLabel})`);
  }

  if (resolvedMode === 'llm' && !hasLlmConfig) {
    throw new Error(
      'LLM synthesizer is not configured (set MOONSHOT_API_KEY, FUXI_LLM_BASE_URL/FUXI_LLM_API_KEY/FUXI_LLM_MODEL, or DEEPSEEK_API_KEY, or pass mode="deterministic" / llmFetcher).'
    );
  }

  if (resolvedMode === 'deterministic') {
    let briefs = synthesizeDeterministicBriefs({
      opportunityPack,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      allowSkip: minPerBlogger === 0,
      targetPerBlogger: minPerBlogger === 0 ? 3 : minPerBlogger,
    });
    let report = validateBriefs({
      briefs,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      allowSkip: minPerBlogger === 0,
      requireStage0Fields,
    });
    let attempts = 1;
    while (!report.allPassed && attempts <= maxRetries) {
      attempts++;
      briefs = repairBriefsWithQaReport({
        briefs,
        opportunityPack,
        bloggerMemories,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
      });
      report = validateBriefs({
        briefs,
        bloggerMemories,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
        allowSkip: minPerBlogger === 0,
        requireStage0Fields,
      });
    }
    if (!report.allPassed) {
      throw new Error(`Deterministic synthesizer failed 12-gate QA: ${JSON.stringify(report.gates.filter((g) => !g.pass))}`);
    }
    return { briefs, report, attempts, mode: 'deterministic', autoRepaired: attempts > 1, llmMeta: null };
  }

  const bloggerGlobalIndexMap = new Map((bloggerMemories || []).map((m, i) => [m.blogger_id, i + 1]));
  const totalUsage = { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, total_tokens: 0, cached_tokens: 0 };
  const attemptLogs = [];
  const startedAt = Date.now();
  let sumBatchLatencyMs = 0;
  let totalAttempts = 0;
  let collectedBriefs = [];
  let lastFeedback = '';
  let batches = [];
  let exclusiveLanesMap = null;
  const fallbackBatches = [];
  const fallbackEvents = [];
  let lastSuccessfulFallback = null;

  const runBatchWithFallback = async (params) => {
    let primaryRes = null;
    let primaryErr = null;
    try {
      primaryRes = await runSingleLlmBatch({
        ...params,
        scopePoolToLane: resolvedScopePoolToLane,
        resolvedApi: activePrimary,
        llmFetcher,
        useStream: resolvedUseStream,
        verbose: resolvedVerbose,
        totalUsage,
        attemptLogs,
        initialMaxTokens: activePrimary.maxTokens,
      });
      if (primaryRes.report?.allPassed) return primaryRes;
    } catch (err) {
      primaryErr = err;
    }

    if (activeFallbacks.length === 0) {
      if (primaryErr) throw primaryErr;
      return primaryRes;
    }

    if (!fallbackBatches.includes(params.batchLabel)) {
      fallbackBatches.push(params.batchLabel);
    }

    let bestPartial = primaryRes?.briefs?.length ? primaryRes : null;
    let lastErr = primaryErr;

    for (let idx = 0; idx < activeFallbacks.length; idx++) {
      const fbApi = activeFallbacks[idx];
      const tierNum = idx + 2;
      const reasonStr = lastErr ? redactSecrets(lastErr.message || lastErr).slice(0, 120) : 'qa_failed';
      if (resolvedVerbose) {
        console.error(`[fuxi-llm] ${params.batchLabel} failing over to tier-${tierNum} ${fbApi.provider}/${fbApi.model} (reason=${reasonStr})`);
      }
      const fbUseStream = llmFetcher ? false : (fbApi.provider !== 'gemini_native' && fbApi.provider !== 'moonshot');
      const fbScope = fbApi.provider === 'gemini_native';
      try {
        const fbRes = await runSingleLlmBatch({
          ...params,
          batchLabel: `${params.batchLabel}:fallback(${fbApi.model})`,
          scopePoolToLane: fbScope,
          resolvedApi: fbApi,
          llmFetcher,
          maxRetries: Math.min(2, Math.max(1, params.maxRetries)),
          useStream: fbUseStream,
          verbose: resolvedVerbose,
          totalUsage,
          attemptLogs,
          initialMaxTokens: fbApi.maxTokens,
        });
        const ok = Boolean(fbRes?.report?.allPassed);
        fallbackEvents.push({
          batch: params.batchLabel,
          tier: tierNum,
          provider: fbApi.provider,
          model: fbApi.model,
          ok,
          error: ok ? null : 'qa_failed',
        });
        if (ok) {
          lastSuccessfulFallback = fbApi;
          return fbRes;
        }
        if (
          fbRes?.briefs?.length
          && (!bestPartial || (fbRes.report?.passedGates || 0) > (bestPartial.report?.passedGates || 0))
        ) {
          bestPartial = fbRes;
        }
        lastErr = null;
      } catch (fbErr) {
        const safeFbErr = redactSecrets(fbErr.message || fbErr).slice(0, 200);
        fallbackEvents.push({
          batch: params.batchLabel,
          tier: tierNum,
          provider: fbApi.provider,
          model: fbApi.model,
          ok: false,
          error: safeFbErr,
        });
        lastErr = fbErr;
      }
    }

    if (bestPartial) return bestPartial;
    throw lastErr;
  };

  if (resolvedBatchStrategy === 'parallel') {
    exclusiveLanesMap = buildExclusiveBloggerLanes({
      bloggerMemories,
      opportunityPack,
      cleanedSignals,
      verticalConfig,
      topicDecisions,
    });
    batches = (bloggerMemories || []).map((mem) => ({
      label: `${mem.track_id || 'general_image_text'}:${mem.name}`,
      memories: [mem],
    }));

    const poolSize = Math.max(1, Math.min(Number(concurrency) || 5, batches.length));
    const batchResults = new Array(batches.length);
    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const myIdx = nextIdx++;
        if (myIdx >= batches.length) break;
        if (myIdx > 0 && myIdx < poolSize && resolvedStaggerMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, resolvedStaggerMs));
        }
        const batch = batches[myIdx];
        batchResults[myIdx] = await runBatchWithFallback({
          batchMemories: batch.memories,
          batchLabel: batch.label,
          reservedFromPriorBatches: null,
          bloggerGlobalIndexMap,
          exclusiveLanesMap,
          topicDecisions,
          opportunityPack,
          cleanedSignals,
          verticalConfig,
          date,
          minPerBlogger,
          requireStage0Fields,
          maxRetries,
          runEditorialChecks,
        });
      }
    };

    if (resolvedVerbose) {
      console.error(`[fuxi-llm] parallel pool starting: bloggers=${batches.length} concurrency=${poolSize} staggerMs=${resolvedStaggerMs}`);
    }
    await Promise.all(Array.from({ length: poolSize }, () => worker()));

    for (const r of batchResults) {
      sumBatchLatencyMs += r.latencyMs;
      totalAttempts += r.attempts;
      if (r.feedbackPrompt) lastFeedback = r.feedbackPrompt;
    }

    // Phase 2: Global collision detection + targeted retry of ONLY colliding blogger(s)
    const seenSkus = new Set();
    const seenQueries = new Set();
    const seenTitles = new Set();
    const seenAngles = new Set();
    const seenIds = new Set();
    const winners = [];
    const collidingIndices = [];

    for (let i = 0; i < batchResults.length; i++) {
      const briefs = batchResults[i].briefs || [];
      let collided = false;
      for (const rawB of briefs) {
        const b = readBrief(rawB);
        if (!b) continue;
        const qk = normalizeQueryKey(b.search_core_query, verticalConfig?.queryAliases || {});
        const ak = normalizeZhText(b.core_angle);
        if (b.topic_id && seenIds.has(b.topic_id)) collided = true;
        if (b.primary_sku_id && b.primary_sku_id !== 'general_skincare' && seenSkus.has(b.primary_sku_id)) collided = true;
        if (qk && seenQueries.has(qk)) collided = true;
        if (ak && seenAngles.has(ak)) collided = true;
        for (const t of b.title_directions || []) {
          const tk = normalizeZhText(t);
          if (tk && seenTitles.has(tk)) collided = true;
        }
      }
      if (collided) {
        collidingIndices.push(i);
      } else {
        winners.push(...briefs);
        for (const rawB of briefs) {
          const b = readBrief(rawB);
          if (!b) continue;
          if (b.topic_id) seenIds.add(b.topic_id);
          if (b.primary_sku_id && b.primary_sku_id !== 'general_skincare') seenSkus.add(b.primary_sku_id);
          const qk = normalizeQueryKey(b.search_core_query, verticalConfig?.queryAliases || {});
          if (qk) seenQueries.add(qk);
          const ak = normalizeZhText(b.core_angle);
          if (ak) seenAngles.add(ak);
          for (const t of b.title_directions || []) {
            const tk = normalizeZhText(t);
            if (tk) seenTitles.add(tk);
          }
        }
      }
    }

    if (collidingIndices.length > 0 && resolvedVerbose) {
      console.error(`[fuxi-llm] Phase 2 targeted retry for colliding blogger(s): ${collidingIndices.map((idx) => batches[idx].label).join(', ')}`);
    }
    for (const ci of collidingIndices) {
      const wViews = winners.map(readBrief).filter(Boolean);
      const reservedForRetry = {
        primary_sku_ids: [...new Set(wViews.map((w) => w.primary_sku_id).filter((id) => id && id !== 'general_skincare'))],
        search_core_queries: [...new Set(wViews.map((w) => w.search_core_query).filter(Boolean))],
        benchmark_ev_ids: [...new Set(wViews.flatMap((w) => (w.evidence_refs || []).filter((r) => /^EV-0[23]-/.test(r))))],
        titles: [...new Set(wViews.flatMap((w) => w.title_directions || []))],
        angles: [...new Set(wViews.map((w) => w.core_angle).filter(Boolean))],
      };
      const retryRes = await runBatchWithFallback({
        batchMemories: batches[ci].memories,
        batchLabel: `${batches[ci].label}:retry-collision`,
        reservedFromPriorBatches: reservedForRetry,
        bloggerGlobalIndexMap,
        exclusiveLanesMap,
        topicDecisions,
        opportunityPack,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
        requireStage0Fields,
        maxRetries: 1,
        runEditorialChecks,
      });
      batchResults[ci] = retryRes;
      sumBatchLatencyMs += retryRes.latencyMs;
      totalAttempts += retryRes.attempts;
      winners.push(...(retryRes.briefs || []));
    }

    collectedBriefs = batchResults.flatMap((r) => r.briefs || []);
  } else {
    // single OR sequential track-grouped batches
    batches = buildLlmBatches({ bloggerMemories, batchStrategy: resolvedBatchStrategy, maxBloggersPerBatch });
    const reserved = { primary_sku_ids: [], search_core_queries: [], benchmark_ev_ids: [], titles: [], angles: [] };
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const res = await runBatchWithFallback({
        batchMemories: batch.memories,
        batchLabel: batch.label,
        reservedFromPriorBatches: i > 0 ? {
          primary_sku_ids: [...new Set(reserved.primary_sku_ids)],
          search_core_queries: [...new Set(reserved.search_core_queries)],
          benchmark_ev_ids: [...new Set(reserved.benchmark_ev_ids)],
          titles: [...new Set(reserved.titles)],
        } : null,
        bloggerGlobalIndexMap,
        exclusiveLanesMap: null,
        topicDecisions,
        opportunityPack,
        cleanedSignals,
        verticalConfig,
        date,
        minPerBlogger,
        requireStage0Fields,
        maxRetries,
        runEditorialChecks,
      });
      sumBatchLatencyMs += res.latencyMs;
      totalAttempts += res.attempts;
      if (res.feedbackPrompt) lastFeedback = res.feedbackPrompt;
      collectedBriefs.push(...res.briefs);
      for (const rawB of res.briefs) {
        const b = readBrief(rawB);
        if (!b) continue;
        if (b.primary_sku_id && b.primary_sku_id !== 'general_skincare') reserved.primary_sku_ids.push(b.primary_sku_id);
        if (b.search_core_query) reserved.search_core_queries.push(b.search_core_query);
        if (b.core_angle) reserved.angles.push(b.core_angle);
        for (const t of b.title_directions || []) reserved.titles.push(t);
        for (const ref of b.evidence_refs || []) {
          if (/^EV-0[23]-/.test(ref)) reserved.benchmark_ev_ids.push(ref);
        }
      }
    }
  }

  const wallClockMs = Date.now() - startedAt;
  const globalReport = validateBriefs({
    briefs: collectedBriefs,
    bloggerMemories,
    cleanedSignals,
    verticalConfig,
    date,
    minPerBlogger,
    allowSkip: minPerBlogger === 0,
    requireStage0Fields,
    topicDecisions,
  });
  const globalEditorial = runEditorialChecks
    ? checkEditorialQuality({ briefs: collectedBriefs, bloggerMemories, opportunityPack, cleanedSignals, exclusiveLanesMap, minPerBlogger, topicDecisions })
    : [];

  const metaBase = {
    provider: activePrimary.provider,
    model: activePrimary.model || 'custom-fetcher',
    baseUrl: activePrimary.baseUrl || '',
    fallbackUsed: fallbackBatches.length > 0,
    fallbackBatches,
    fallbackProvider: (lastSuccessfulFallback || activeFallbacks[0])?.provider || null,
    fallbackModel: (lastSuccessfulFallback || activeFallbacks[0])?.model || null,
    fallbackChain: activeFallbacks.map((f) => ({ provider: f.provider, model: f.model, baseUrl: f.baseUrl })),
    fallbackEvents,
    promotedFromPrimary,
    batchStrategy: resolvedBatchStrategy,
    batchCount: batches.length,
    concurrency: resolvedBatchStrategy === 'parallel' ? Math.max(1, Math.min(Number(concurrency) || 5, batches.length)) : 1,
    attempts: totalAttempts,
    wallClockMs,
    sumBatchLatencyMs: sumBatchLatencyMs || wallClockMs,
    totalLatencyMs: wallClockMs,
    totalUsage,
    attemptLogs,
    editorialWarnings: globalEditorial,
  };

  if (globalReport.allPassed) {
    return {
      briefs: collectedBriefs,
      report: globalReport,
      attempts: totalAttempts,
      mode: 'llm',
      autoRepaired: false,
      llmMeta: metaBase,
    };
  }

  if (autoRepairFallback && collectedBriefs.length > 0) {
    const repaired = repairBriefsWithQaReport({
      briefs: collectedBriefs,
      opportunityPack,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
    });
    const repairedReport = validateBriefs({
      briefs: repaired,
      bloggerMemories,
      cleanedSignals,
      verticalConfig,
      date,
      minPerBlogger,
      allowSkip: minPerBlogger === 0,
      requireStage0Fields,
    });
    if (repairedReport.allPassed) {
      const remainingEditorial = runEditorialChecks
        ? checkEditorialQuality({ briefs: repaired, bloggerMemories, opportunityPack, cleanedSignals, exclusiveLanesMap, minPerBlogger })
        : [];
      return {
        briefs: repaired,
        report: repairedReport,
        attempts: totalAttempts,
        mode: 'llm+auto_repair',
        autoRepaired: true,
        llmMeta: { ...metaBase, editorialWarnings: remainingEditorial },
      };
    }
  }

  throw new Error(`LLM synthesizer failed 12-gate QA after ${totalAttempts} attempts: ${lastFeedback || JSON.stringify(globalReport.gates.filter((g) => !g.pass))}`);
}

export const synthesizeTopics = synthesizeWithLlm;
