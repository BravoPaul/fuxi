/**
 * 6-Dimensional Blogger Persona & Historical Viral DNA Scorer
 *
 * Unlocks rich metadata already stored in each blogger's profile.json and history-notes.json:
 *   1. Account stage (`cold_start` / `high_save_veteran` / `high_comment_companion`)
 *   2. Narrative persona style (`checklist_minimalist` / `daily_companion` / `pro_breakdown` / `pitfall_buyer` / `fast_qa_consultant`)
 *   3. Historical viral DNA (mined from top breakout posts & SLR/comment ratios)
 *   4. Real usage experience memories (`source_meta.memories` where category === '真实经历')
 *   5. Skin/acid hard禁忌 (`avoid_acid` hard block) + smart price-tier credibility
 *   6. Physical shooting boundaries (`no_face` / `home_only`)
 *
 * Equal base account weight (`1.0`) across all bloggers (no favoritism toward bigger accounts).
 */
import { normalizeZhText } from '../lib/text-similarity.mjs';
import { median } from '../lib/stats.mjs';

export const ACID_CONFLICT_RE =
  /刷酸|果酸|水杨酸|杏仁酸|壬二酸|乳糖酸|A醇|视黄醇|宝拉.*酸|博乐达|HFP果酸|达尔肤.*酸|阿达帕林|烟酰胺酸/;

const VIRAL_PATTERN_RULES = Object.freeze([
  ['family_guide', /一篇说清|一篇讲清|家族.*怎么买|哪些值得买|全系列|合集/, ['ingredient_decision_guide', 'curated_rank_list']],
  ['usage_reversal', /别再这样用|打开方式|到底怎么用|手把手|教程|用错|习惯.*错/, ['myth_bust_correction', 'routine_step_tutorial']],
  ['honest_hot_review', /谈谈风很大|点评.*网红|无广|真能|别瞎买|实话|到底值不值/, ['single_sku_deep_review', 'curated_rank_list']],
  ['affordable_surprise', /随手买|十几块|百元|居然这么好用|平价|性价比/, ['dual_sku_pk', 'single_sku_deep_review']],
  ['crisis_solution', /如何在一个月内|改善垮脸|烂脸|急救|退红|干裂|起皮/, ['pain_qa_diagnosis', 'routine_step_tutorial']],
]);

const DNA_DOMAIN_KEYWORDS = [
  '水杨酸', '果酸', '壬二酸', '乳糖酸', 'A醇', '视黄醇', '刷酸', '抛光水',
  '理肤泉', '达尔肤', '露得清', '智妍', '雅诗兰黛', '全能乳', '红茶面膜', 'AHC',
  '沐浴油', '卸妆油', '洁面', '面霜', '面膜', '防晒', '精华', '眼霜', '美容仪',
  '垮脸', '闭口', '黑头', '控油', '去屑', '屏障', '退红', '保湿', '美白', '抗老',
  '护发', '无广', '脂皮', '修护',
];

const NARRATIVE_STYLE_CONFIG = Object.freeze({
  checklist_minimalist: {
    label: '极简干货清单派',
    preferred_archetypes: ['ingredient_decision_guide', 'curated_rank_list', 'routine_step_tutorial'],
    preferred_goals: ['save_utility', 'search_intent'],
  },
  daily_companion: {
    label: '生活场景种草陪伴号',
    preferred_archetypes: ['myth_bust_correction', 'single_sku_deep_review', 'pain_qa_diagnosis'],
    preferred_goals: ['comment_debate', 'save_utility'],
  },
  pro_breakdown: {
    label: '一线专业拆解主理人',
    preferred_archetypes: ['ingredient_decision_guide', 'routine_step_tutorial', 'curated_rank_list', 'single_sku_deep_review'],
    preferred_goals: ['save_utility', 'search_intent'],
  },
  pitfall_buyer: {
    label: '真实案例与避坑买手',
    preferred_archetypes: ['dual_sku_pk', 'myth_bust_correction', 'version_upgrade_audit', 'curated_rank_list'],
    preferred_goals: ['comment_debate', 'save_utility'],
  },
  fast_qa_consultant: {
    label: '高频痛点快问快答号',
    preferred_archetypes: ['pain_qa_diagnosis', 'myth_bust_correction', 'version_upgrade_audit'],
    preferred_goals: ['comment_debate', 'search_intent'],
  },
});

const STAGE_CONFIG = Object.freeze({
  cold_start: {
    label: '冷启动新号（优先强反差/高评论/PK破冰）',
    preferred_archetypes: ['myth_bust_correction', 'dual_sku_pk', 'pain_qa_diagnosis', 'version_upgrade_audit'],
    preferred_goals: ['comment_debate', 'save_utility'],
  },
  high_save_veteran: {
    label: '成熟高藏老号（延续清单/拆解/搜索高收藏优势）',
    preferred_archetypes: ['ingredient_decision_guide', 'curated_rank_list', 'routine_step_tutorial', 'single_sku_deep_review'],
    preferred_goals: ['save_utility', 'search_intent'],
  },
  high_comment_companion: {
    label: '高互动讨论老号（延续争议/反转/痛点高评论优势）',
    preferred_archetypes: ['myth_bust_correction', 'single_sku_deep_review', 'pain_qa_diagnosis', 'dual_sku_pk'],
    preferred_goals: ['comment_debate'],
  },
});

function inferNarrativeStyle(positioning = '', archetype = 'B3') {
  const p = String(positioning || '');
  if (/极简干货清单派|干货清单/.test(p) || archetype === 'B1') return 'checklist_minimalist';
  if (/生活场景种草陪伴|陪伴号/.test(p)) return 'daily_companion';
  if (/一线专业拆解|拆解主理人/.test(p)) return 'pro_breakdown';
  if (/高频痛点快问快答|快问快答/.test(p)) return 'fast_qa_consultant';
  if (/真实案例与避坑买手|避坑买手/.test(p)) return 'pitfall_buyer';
  if (archetype === 'B4') return 'daily_companion';
  return 'pitfall_buyer';
}

function inferAccountStage(metricsBaseline = {}, notes = []) {
  const totalNotes = Number(metricsBaseline?.total_archived_notes ?? notes.length ?? 0);
  const fans = metricsBaseline?.fans == null ? null : Number(metricsBaseline.fans);
  const slr = metricsBaseline?.baseline_slr == null ? null : Number(metricsBaseline.baseline_slr);
  if (totalNotes === 0 || fans === null) return 'cold_start';
  if (totalNotes >= 20 && slr !== null && slr >= 0.6) return 'high_save_veteran';
  if (totalNotes >= 20) return 'high_comment_companion';
  return 'cold_start';
}

function mineHistoricalViralDna(notes = [], metricsBaseline = {}) {
  const valid = (Array.isArray(notes) ? notes : [])
    .filter((n) => n && n.title && Number.isFinite(Number(n.likes)))
    .map((n) => ({
      title: String(n.title).trim(),
      likes: Number(n.likes || 0),
      saves: n.saves == null ? null : Number(n.saves),
      comments: n.comments == null ? null : Number(n.comments),
    }))
    .sort((a, b) => b.likes - a.likes);

  if (valid.length === 0) {
    return {
      author_median_likes: metricsBaseline?.author_median_likes ?? null,
      breakout_count: 0,
      winning_patterns: [],
      preferred_archetypes: [],
      proven_keywords: [],
      top_breakout_titles: [],
    };
  }

  const likesArr = valid.map((n) => n.likes);
  const medLikes = Number(metricsBaseline?.author_median_likes ?? median(likesArr) ?? 0);
  const threshold = Math.max(100, medLikes * 3);
  let breakouts = valid.filter((n) => n.likes >= threshold).slice(0, 8);
  if (breakouts.length < 3) breakouts = valid.slice(0, Math.min(5, valid.length));

  const patternCounts = new Map();
  const archetypeSet = new Set();
  const kwCounts = new Map();

  for (const n of breakouts) {
    for (const [pat, re, archs] of VIRAL_PATTERN_RULES) {
      if (re.test(n.title)) {
        patternCounts.set(pat, (patternCounts.get(pat) || 0) + 1);
        for (const a of archs) archetypeSet.add(a);
      }
    }
    for (const kw of DNA_DOMAIN_KEYWORDS) {
      if (n.title.toLowerCase().includes(kw.toLowerCase())) {
        kwCounts.set(kw, (kwCounts.get(kw) || 0) + 1);
      }
    }
  }

  const winningPatterns = [...patternCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([pat]) => pat);
  const provenKeywords = [...kwCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([kw]) => kw);

  return {
    author_median_likes: medLikes,
    breakout_count: breakouts.length,
    winning_patterns: winningPatterns,
    preferred_archetypes: [...archetypeSet],
    proven_keywords: provenKeywords,
    top_breakout_titles: breakouts.slice(0, 5).map((n) => ({
      title: n.title,
      likes: n.likes,
      saves: n.saves,
      comments: n.comments,
      slr: n.likes > 0 && n.saves != null ? Number((n.saves / n.likes).toFixed(2)) : null,
    })),
  };
}

function extractRealExperienceMemories(memories = []) {
  const realEntries = (Array.isArray(memories) ? memories : [])
    .filter((m) => m && String(m.category || '').includes('真实经历') && String(m.content || '').trim());
  const notes = realEntries.map((m) => String(m.content).replace(/\s+/g, ' ').trim().slice(0, 80));
  const joined = notes.join(' ');
  const tokenCandidates = [
    '壬二酸', '水杨酸', '果酸', '乳糖酸', 'A醇', '山姆卸妆油', '卸妆油', '酸类',
    '洁面', '防晒', '面膜', '面霜', '精华油', '润唇膏', '理肤泉', '达尔肤',
    '玉泽', '薇诺娜', '珂润', '芙丽芳丝', '至本', '科兰黎', '优斐斯', '赫莲娜',
  ];
  const tokens = tokenCandidates.filter((t) => joined.includes(t));
  return {
    real_experience_notes: notes.slice(0, 6),
    real_experience_tokens: [...new Set(tokens)],
  };
}

export function buildBloggerPersonaProfile(mem = {}) {
  const profile = mem.profile || {};
  const capsule = mem.positioning_capsule || {};
  const metrics = mem.metrics_baseline || profile.metrics_baseline || {};
  const notes = Array.isArray(mem.historyNotes) ? mem.historyNotes : (Array.isArray(mem.notes) ? mem.notes : []);
  const positioning = String(mem.positioning || profile.positioning || '');
  const archetype = String(mem.archetype || profile.archetype || 'B3');
  const rawMemories = Array.isArray(mem.memories) ? mem.memories : (profile.source_meta?.memories || []);

  const stage = inferAccountStage(metrics, notes);
  const narrativeStyle = inferNarrativeStyle(positioning, archetype);
  const historyDna = mineHistoricalViralDna(notes, metrics);
  const realExp = extractRealExperienceMemories(rawMemories);

  return {
    account_weight: 1.0, // Equal base weight for all bloggers (no big-account favoritism)
    stage,
    stage_label: STAGE_CONFIG[stage]?.label || stage,
    narrative_style: narrativeStyle,
    narrative_style_label: NARRATIVE_STYLE_CONFIG[narrativeStyle]?.label || narrativeStyle,
    positioning_summary: positioning.slice(0, 120),
    group_kind: capsule.group_kind || mem.group_kind || (String(mem.track_id || '').startsWith('general_') ? 'general' : 'specific'),
    face_mode: capsule.face_mode || mem.face_mode || (mem.track_id === 'general_face_shot' ? 'face' : mem.track_id === 'general_image_text' ? 'no_face' : 'any'),
    content_pillars: Array.isArray(mem.content_pillars) ? mem.content_pillars : (profile.content_pillars || []),
    price_tier_focus: capsule.price_tier_focus || 'all',
    max_price_tier: capsule.max_price_tier || '贵妇>400',
    avoid_acid: Boolean(capsule.avoid_acid),
    no_face: Boolean(capsule.no_face),
    home_only: Boolean(capsule.home_only),
    fans: metrics.fans ?? null,
    baseline_slr: metrics.baseline_slr ?? null,
    history_dna: historyDna,
    real_experience_notes: realExp.real_experience_notes,
    real_experience_tokens: realExp.real_experience_tokens,
    stage_preferred_archetypes: STAGE_CONFIG[stage]?.preferred_archetypes || [],
    stage_preferred_goals: STAGE_CONFIG[stage]?.preferred_goals || [],
    style_preferred_archetypes: NARRATIVE_STYLE_CONFIG[narrativeStyle]?.preferred_archetypes || [],
    style_preferred_goals: NARRATIVE_STYLE_CONFIG[narrativeStyle]?.preferred_goals || [],
  };
}

export function scorePersonaFit(mem = {}, candidate = {}) {
  const persona = mem.persona_profile || buildBloggerPersonaProfile(mem);
  const textBlob = String(
    candidate.textBlob
    || `${candidate.label || ''} ${candidate.query || ''} ${candidate.primary_sku_name || ''} ${candidate.primary_sku?.product_name || ''} ${candidate.primary_sku?.brand || ''} ${candidate.primary_sku?.category || ''} ${(candidate.real_comment_questions || []).join(' ')}`
  );
  const skuPriceTier = String(candidate.primary_sku_price_tier || candidate.primary_sku?.price_tier || '');
  const contentArchetype = String(candidate.content_archetype || '');
  const interactionGoal = String(candidate.interaction_goal || '');
  const reasons = [];
  let delta = 0;

  // 1. Strict hard block: avoid_acid blogger must NEVER receive acid products/hooks
  if (persona.avoid_acid && ACID_CONFLICT_RE.test(textBlob)) {
    return {
      allowed: false,
      scoreDelta: -100,
      multiplier: 0,
      matchedReasons: [],
      blockedReason: 'avoid_acid_hard_block',
    };
  }

  // 1b. Hard price-tier ceiling for affordable_mid bloggers (blocks 贵妇>400 drift onto 陆恒 & 梨)
  const isMidCeiling = persona.price_tier_focus === 'affordable_mid' || persona.max_price_tier === '中端150-400';
  if (isMidCeiling && skuPriceTier.includes('贵妇')) {
    return {
      allowed: false,
      scoreDelta: -100,
      multiplier: 0,
      matchedReasons: [],
      blockedReason: 'price_tier_ceiling_exceeded',
    };
  }
  if (isMidCeiling && persona.avoid_acid && !candidate.primary_sku && /赫莲娜|海蓝之谜|白绷带|黑绷带|精萃水|兰蔻|雅诗兰黛|神仙水|小灯泡|修丽可|林清轩|科兰黎|古源|莱珀妮/i.test(textBlob)) {
    return {
      allowed: false,
      scoreDelta: -100,
      multiplier: 0,
      matchedReasons: [],
      blockedReason: 'price_tier_ceiling_exceeded',
    };
  }

  // 2. Account stage × content archetype / interaction goal fit (equal base weight!)
  if (persona.stage_preferred_archetypes.includes(contentArchetype)) {
    delta += 4;
    reasons.push(`stage_arch:${persona.stage}→${contentArchetype}`);
  }
  if (persona.stage_preferred_goals.includes(interactionGoal)) {
    delta += 3;
    reasons.push(`stage_goal:${persona.stage}→${interactionGoal}`);
  }

  // 3. Narrative persona style × archetype / goal fit
  if (persona.style_preferred_archetypes.includes(contentArchetype)) {
    delta += 4;
    reasons.push(`style_arch:${persona.narrative_style}→${contentArchetype}`);
  }
  if (persona.style_preferred_goals.includes(interactionGoal)) {
    delta += 2;
    reasons.push(`style_goal:${persona.narrative_style}→${interactionGoal}`);
  }

  // 4. Historical viral DNA (proven winning patterns + domain keywords from real past hits)
  const dna = persona.history_dna || {};
  if (Array.isArray(dna.preferred_archetypes) && dna.preferred_archetypes.includes(contentArchetype)) {
    delta += 4;
    reasons.push(`dna_pattern:${dna.winning_patterns.slice(0, 2).join(',')}`);
  }
  if (Array.isArray(dna.proven_keywords) && dna.proven_keywords.length > 0) {
    const textNorm = normalizeZhText(textBlob);
    const dnaHits = dna.proven_keywords.filter((kw) => textNorm.includes(normalizeZhText(kw)));
    if (dnaHits.length > 0) {
      delta += Math.min(5, dnaHits.length * 2.5);
      reasons.push(`dna_kw:${dnaHits.slice(0, 3).join('、')}`);
    }
  }

  // 5. Real usage experience memories (credibility boost)
  if (Array.isArray(persona.real_experience_tokens) && persona.real_experience_tokens.length > 0) {
    const expHits = persona.real_experience_tokens.filter((tok) => textBlob.includes(tok));
    if (expHits.length > 0) {
      delta += Math.min(6, expHits.length * 3);
      reasons.push(`real_memory:${expHits.slice(0, 3).join('、')}`);
    }
  }

  // 6. Track-specific skin/concern affinity + smart price-tier credibility
  if (persona.avoid_acid) {
    if (/脂皮|脂溢|退红|屏障|玫瑰痤疮|修护霜|修护精华/.test(textBlob)) {
      delta += 8;
      reasons.push('avoid_acid_core_domain');
    }
    if (/护手霜|手足|脚裂/.test(textBlob)) delta -= 14;
  } else if (mem.track_id === 'oily_acne') {
    if (/脂皮|脂溢性皮炎|玫瑰痤疮/.test(textBlob)) delta -= 12;
    if (/黑头|闭口|去油|控油|刷酸|卸妆油|乳化|祛痘|粉刺/.test(textBlob)) {
      delta += 6;
      reasons.push('oily_acne_core_domain');
    }
  }

  if (persona.price_tier_focus === 'affordable_mid') {
    if (skuPriceTier.includes('平价') || skuPriceTier.includes('中端') || /平价|药妆|修护|温和|百元|控油|洁面/.test(textBlob)) {
      delta += 6;
      reasons.push('price_tier:affordable_mid');
    }
  } else if (persona.price_tier_focus === 'affordable') {
    if (/平价|百元|替代|学生党|过日子|护手霜|身体乳/.test(textBlob) || skuPriceTier.includes('平价')) {
      delta += 8;
      reasons.push('price_tier:affordable');
    } else if (/贵妇|千元|专柜|奢护/.test(textBlob) || skuPriceTier.includes('贵妇')) {
      const hasUsageReversalDna = dna.winning_patterns?.includes('usage_reversal') || dna.winning_patterns?.includes('honest_hot_review');
      const isCritiqueOrUsage = /用错|别再|避雷|避坑|值不值|实话|对比|平替/.test(textBlob);
      // Allow usage-reversal critiques of mainstream/prestige hits (e.g., 可可爱's 714-like 智妍面霜 post)
      delta += (hasUsageReversalDna && isCritiqueOrUsage) ? -2 : -8;
    }
  } else if (persona.price_tier_focus === 'mid_high') {
    if (/成分|配方|浓度|修丽可|奥克立林|改版|真假|阿达帕林/.test(textBlob)) delta += 4;
    if (/中端|贵妇/.test(skuPriceTier)) {
      delta += 6;
      reasons.push('price_tier:mid_high');
    }
    // Differentiate B3 pitfall_buyer (buying-decision focus) from B1 ingredient checklist & oily_acne clay masks
    if (persona.narrative_style === 'pitfall_buyer') {
      if (/贵妇|抗老|美白|版本|新旧版|值不值|对比|PK/i.test(textBlob) && /中端|贵妇/.test(skuPriceTier)) {
        delta += 8;
        reasons.push('buyer_decision_affinity');
      }
      if (/白泥|泥膜/.test(textBlob)) delta -= 8;
      if (/薇诺娜特护霜|珂润面霜|玉泽/.test(textBlob)) delta -= 6;
    }
    const isMultiSkuBrandGuide = /适乐肤|全线|怎么选/.test(textBlob);
    if (skuPriceTier.includes('平价') || /万紫千红|铁盒|大宝|护手霜|身体乳/.test(textBlob)) {
      delta -= isMultiSkuBrandGuide ? 2 : 12;
    }
  }

  const clampedMultiplier = Number(Math.max(0.5, Math.min(1.3, 1 + delta / 100)).toFixed(3));
  return {
    allowed: true,
    scoreDelta: Number(delta.toFixed(1)),
    multiplier: clampedMultiplier,
    matchedReasons: reasons,
    blockedReason: null,
  };
}
