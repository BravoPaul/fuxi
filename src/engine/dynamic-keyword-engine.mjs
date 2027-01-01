import { normalizeZhText } from '../lib/text-similarity.mjs';
import { inferSeedTrackIds } from './opportunity-matcher.mjs';

const SEASON_RULES = {
  winter: {
    label: '冬季/秋冬',
    outdatedRe: /夏季|夏日|三伏|盛夏|暑期|夏末/,
    preferRe: /秋冬|冬季|冬天|换季|起皮|卡粉|干敏|保湿|修护|厚敷|唇炎|护手霜|身体乳/,
  },
  spring: {
    label: '春季/换季',
    outdatedRe: /严冬|深冬|寒冬|三九/,
    preferRe: /春季|开春|换季|敏肌|泛红|防晒|美白|提亮|清爽/,
  },
  summer: {
    label: '夏季',
    outdatedRe: /深冬|严冬|冬季|秋冬厚涂/,
    preferRe: /夏季|夏日|控油|出油|防晒|清爽|闭口|黑头|晒后/,
  },
  autumn: {
    label: '秋季/换季',
    outdatedRe: /盛夏|三伏|暑期/,
    preferRe: /秋季|入秋|换季|维稳|修护|保湿|泛红|起皮/,
  },
};

const ACID_CONFLICT_RE = /刷酸|水杨酸|果酸|杏仁酸|甘醇酸|壬二酸|高浓度酸|A醇进阶|早C晚A/;
const AVOID_ACID_PROFILE_RE = /脂溢性皮炎|脂皮|玫瑰痤疮|退红|屏障修护|屏障受损/;
const BROAD_STOP_WORDS = new Set([
  '护肤', '护肤品', '面霜', '精华', '洗面奶', '洁面', '爽肤水', '水乳', '防晒', '面膜',
  '变美', '种草', '推荐', '好用', '平价', '大牌', '成分分析', '真实测评', '红榜', '护肤分享',
  '修护面',
]);

const TRACK_DEFAULT_FALLBACK_KEYWORDS = {
  general_image_text: ['精华成分拆解', '防晒成分避雷', '烟酰胺传明酸搭配', '面霜成分红黑榜', '温和刷酸浓度', '敏感肌成分避坑'],
  general_face_shot: ['上脸肤感实测', '换季修护对比', '早C晚A跟练', '面霜秋冬保湿', '正确洗脸误区', '护肤精简流程'],
  oily_acne: ['油皮秋冬去黑头', '红黑痘印淡化', '油敏肌秋冬水乳', '闭口粉刺精简护理', '控油洁面横评', '温和刷酸建立耐受'],
  rosacea: ['玫瑰痤疮修护', '脂皮泛红维稳', '屏障舒缓面霜', '秋冬温和洁面', '敏肌精简护肤', '泛红避坑清单'],
  dry_skin: ['干皮秋冬面霜', '起皮卡粉急救', '以油养肤实测', '修护屏障精华油', '秋冬保湿不闷痘', '水油霜封层法'],
};

const PAINPOINT_PHRASES = [
  '脂皮修护', '脂溢性皮炎', '玫瑰痤疮', '退红维稳', '去黑头', '去闭口', '痘印淡化',
  '秋冬唇炎', '嘴唇起皮', '护手霜选购', '身体乳成分', '防晒成分', '美白提亮',
  '屏障修护', '温和刷酸', '以油养肤', '卡粉起皮', '阿达帕林耐受', '次抛精华',
  '抗老面霜', '眼霜脂肪粒', '洗面奶避雷', '毛孔粗大', '敏感肌修护', '精简护肤',
];

export function detectSeason(dateStr) {
  const m = Number(String(dateStr || '').match(/^\d{4}-(\d{2})/)?.[1] || new Date().getMonth() + 1);
  if (m === 11 || m === 12 || m === 1 || m === 2) return 'winter';
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  return 'autumn';
}

function getSearchMetaMap(cleanedSignals) {
  const map = new Map();
  for (const p of cleanedSignals?.searchProbes || []) {
    if (p.mismatchQuarantined) continue;
    const kw = String(p.keyword || '').trim();
    if (!kw) continue;
    map.set(normalizeZhText(kw), p);
  }
  return map;
}

function scoreCandidateForTrack(cand, trackId, seasonRule, avoidAcid, priceFocus) {
  let score = Number(cand.baseScore || 0);
  if (cand.trackIds?.includes(trackId)) score += 22;
  if (seasonRule.preferRe.test(cand.keyword)) score += 10;
  if (seasonRule.outdatedRe.test(cand.keyword)) score -= 40;
  if (avoidAcid && ACID_CONFLICT_RE.test(cand.keyword)) score -= 50;
  if (priceFocus === 'affordable' && /百元|平价|替代|性价比|学生党|红黑榜/.test(cand.keyword)) score += 14;
  if (priceFocus === 'mid_high' && /成分|浓度|配方|大牌|修丽可|赫莲娜|海蓝之谜|兰蔻|雅诗兰黛|改版|真假|对比|拆解|辟谣|奥克立林/.test(cand.keyword)) score += 10;
  if (priceFocus === 'affordable' && /贵妇|千元|专柜|奢护|黑绷带/.test(cand.keyword)) score -= 12;
  return Number(score.toFixed(1));
}

function isCleanCandidateKeyword(kw, verticalConfig) {
  const s = String(kw || '').trim();
  if (s.length < 2 || s.length > 14) return false;
  if (BROAD_STOP_WORDS.has(s)) return false;
  if (/^\d+$/.test(s)) return false;
  if (verticalConfig?.bannedDeadQueries?.has(s)) return false;
  if (verticalConfig?.RE_NOISE_HOTWORD?.test(s)) return false;
  return true;
}

function extractCandidates({ cleanedSignals, verticalConfig, trackGroups, seasonRule }) {
  const byNorm = new Map();
  const upsert = (cand) => {
    const kw = String(cand.keyword || '').trim();
    if (!isCleanCandidateKeyword(kw, verticalConfig)) return;
    const nk = normalizeZhText(kw);
    if (!nk) return;
    const prev = byNorm.get(nk);
    if (!prev || cand.baseScore > prev.baseScore) {
      byNorm.set(nk, {
        ...cand,
        keyword: kw,
        norm: nk,
        trackIds: cand.trackIds?.length ? cand.trackIds : inferSeedTrackIds(kw, trackGroups),
      });
    }
  };

  // Source 1: 01 Search Probes (real Huitun sweet spot + commercial budget signal)
  for (const p of cleanedSignals?.searchProbes || []) {
    if (p.mismatchQuarantined || p.group === 'control') continue;
    if (p.supply_band === 'narrow') continue;
    let base = 20;
    if (p.supply_band === 'sweet_spot') base += 28;
    else if (p.supply_band === 'red_ocean_mid') base += 10;
    if (p.lowfan_hit_500) base += 12;
    const slr = Number(p.top5_median_slr ?? p.top1_slr ?? 0);
    if (Number.isFinite(slr)) base += Math.min(14, slr * 18);
    const paid = Number(p.paid_rate_top5 ?? 0);
    if (Number.isFinite(paid) && paid >= 0.2 && paid <= 0.75) base += 8; // Healthy sponsor demand without 100% paid wall
    upsert({
      keyword: p.keyword,
      source: 'huitun_search_probe',
      baseScore: base,
      search_note_count_30d: p.search_note_count_30d ?? null,
      supply_band: p.supply_band || 'unknown',
      paid_rate_top5: p.paid_rate_top5 ?? null,
      reason: p.supply_band === 'sweet_spot'
        ? `灰豚实测甜区词(n=${p.search_note_count_30d}，中位SLR=${p.top5_median_slr ?? '—'}，投流率=${p.paid_rate_top5 ?? '—'})`
        : `灰豚实测有搜量词(n=${p.search_note_count_30d ?? '—'})`,
    });
  }

  // Source 2: 01 Hotwords Board (exclude broad roots)
  for (const hw of cleanedSignals?.hotwords || []) {
    if (hw.broad_category_root) continue;
    const heat = Number(hw.heat_value || 0);
    const delta = Number(hw.heat_delta_pct || 0);
    let base = 18;
    if (heat >= 10000) base += 10;
    if (delta >= 20) base += 10;
    else if (delta > 0) base += 5;
    if (seasonRule.preferRe.test(hw.keyword)) base += 6;
    upsert({
      keyword: hw.keyword,
      source: 'huitun_hotword_surge',
      baseScore: base,
      search_note_count_30d: null,
      supply_band: 'hotword_board',
      paid_rate_top5: null,
      reason: `灰豚护肤热词榜(热度=${hw.heat_value ?? '—'}，涨幅=${hw.heat_delta_pct ?? '—'}%)`,
    });
  }

  // Source 3: 02 Viral Benchmarks & Real Comment Hotwords
  const phraseCounts = new Map();
  for (const b of cleanedSignals?.benchmarks || []) {
    if (b.ad_risk_level === 'hard_ad_rejected') continue;
    const blob = `${b.title || ''} ${b.sku_anchor || ''} ${b.hot_comment_question || ''}`;
    for (const ph of PAINPOINT_PHRASES) {
      if (blob.includes(ph)) {
        const entry = phraseCounts.get(ph) || { count: 0, likes: 0 };
        entry.count++;
        entry.likes += Number(b.likes || 0);
        phraseCounts.set(ph, entry);
      }
    }
  }
  for (const [ph, st] of phraseCounts.entries()) {
    upsert({
      keyword: ph,
      source: 'viral_benchmark_painpoint',
      baseScore: Math.min(48, 22 + st.count * 7 + (st.likes >= 3000 ? 6 : 0)),
      search_note_count_30d: null,
      supply_band: 'viral_cluster',
      paid_rate_top5: null,
      reason: `近7天爆文高频痛点(命中${st.count}篇，累计赞=${st.likes})`,
    });
  }

  // Source 4: 04 Verified SKUs (prefer version controversy / high heat)
  for (const s of cleanedSignals?.skus || []) {
    if (s.evidence_tier !== 'verified_real') continue;
    const shortName = String(s.product_name || '').replace(/[（(][^）)]*[）)]/g, '').trim();
    const candKw = s.has_version_controversy
      ? `${s.brand}${s.category}改版`.slice(0, 12)
      : `${s.brand}${shortName.slice(0, 6)}`.slice(0, 12);
    upsert({
      keyword: candKw,
      source: s.has_version_controversy ? 'sku_version_controversy' : 'sku_verified',
      baseScore: s.has_version_controversy ? 36 : 24,
      search_note_count_30d: null,
      supply_band: 'sku_backed',
      paid_rate_top5: null,
      reason: s.has_version_controversy
        ? `实采SKU版本/真假争议(${s.brand} ${s.product_name})`
        : `实采高热SKU(${s.brand} ${s.product_name})`,
    });
  }

  return [...byNorm.values()];
}

function inferPriceFocus(mem) {
  if (mem.positioning_capsule?.price_tier_focus) {
    return mem.positioning_capsule.price_tier_focus;
  }
  const groupKind = mem.group_kind || (String(mem.track_id || '').startsWith('general_') ? 'general' : 'specific');
  if (groupKind === 'general') return 'all';
  const blob = [
    mem.profile?.positioning || '',
    ...(mem.account_unique_keywords || []),
    ...(mem.profile?.source_meta?.monitor_keywords || []),
  ].join(' ');
  if (/百元|平价|替代|学生党/.test(blob)) return 'affordable';
  if (/贵妇|高端|千元|专柜/.test(blob)) return 'luxury';
  return 'all';
}

function inferAvoidAcid(mem) {
  const blob = [
    mem.profile?.positioning || '',
    ...(mem.account_unique_keywords || []),
    ...(mem.activeHardConstraints || []),
    ...(mem.profile?.source_meta?.monitor_keywords || []),
  ].join(' ');
  return AVOID_ACID_PROFILE_RE.test(blob);
}

/**
 * Generates monthly AI + Huitun dynamic positioning keywords (`4-6` per blogger)
 * without mutating ShowMe's original `effective_keywords` field.
 */
export function buildDynamicKeywordPlan({
  date = '2026-12-27',
  bloggerMemories = [],
  cleanedSignals = {},
  verticalConfig = null,
  sharedSnapshot = null,
  minPerBlogger = 4,
  maxPerBlogger = 6,
} = {}) {
  const season = detectSeason(date);
  const seasonRule = SEASON_RULES[season];
  const trackGroups = sharedSnapshot?.track_groups || [];
  const searchMetaMap = getSearchMetaMap(cleanedSignals);
  const candidates = extractCandidates({ cleanedSignals, verticalConfig, trackGroups, seasonRule });

  // 1. Track-level recommended public keywords (supports empty general_* groups too)
  const trackIds = [...new Set([
    ...bloggerMemories.map((m) => m.track_id).filter(Boolean),
    ...trackGroups.map((g) => g.track_id).filter(Boolean),
  ])];
  const perTrackRecommendedKeywords = {};
  for (const tid of trackIds) {
    const scored = candidates
      .map((c) => ({ ...c, _score: scoreCandidateForTrack(c, tid, seasonRule, false, 'all') }))
      .filter((c) => c.trackIds.includes(tid) && !seasonRule.outdatedRe.test(c.keyword))
      .sort((a, b) => b._score - a._score);
    const picked = [];
    const seen = new Set();
    for (const c of scored) {
      if (seen.has(c.norm)) continue;
      seen.add(c.norm);
      picked.push({
        keyword: c.keyword,
        source: c.source,
        reason: c.reason,
        search_note_count_30d: c.search_note_count_30d,
        supply_band: c.supply_band,
        paid_rate_top5: c.paid_rate_top5,
      });
      if (picked.length >= 6) break;
    }
    for (const fb of TRACK_DEFAULT_FALLBACK_KEYWORDS[tid] || []) {
      if (picked.length >= 4) break;
      const nk = normalizeZhText(fb);
      if (!seen.has(nk) && !seasonRule.outdatedRe.test(fb)) {
        seen.add(nk);
        picked.push({
          keyword: fb,
          source: 'season_track_seed',
          reason: `${seasonRule.label}赛道兜底卡位词`,
          search_note_count_30d: null,
          supply_band: 'fallback_seed',
          paid_rate_top5: null,
        });
      }
    }
    perTrackRecommendedKeywords[tid] = picked;
  }

  // 2. Per-blogger dynamic positioning keywords (4-6 per blogger, with automatic drop of outdated/conflicting terms)
  const perBlogger = {};
  const globalUsedCount = new Map();

  for (const mem of bloggerMemories) {
    const tid = mem.track_id || 'general_image_text';
    const avoidAcid = inferAvoidAcid(mem);
    const priceFocus = inferPriceFocus(mem);
    const rawOriginalKws = [...new Set([
      ...(mem.account_unique_keywords || []),
      ...(mem.group_public_keywords || []),
      ...(mem.effective_keywords || []),
    ].map((k) => String(k || '').trim()).filter(Boolean))];

    const droppedKeywords = [];
    const kept = [];
    const seenNorm = new Set();

    for (const kw of rawOriginalKws) {
      const nk = normalizeZhText(kw);
      if (!nk || seenNorm.has(nk)) continue;
      if (seasonRule.outdatedRe.test(kw)) {
        droppedKeywords.push({
          keyword: kw,
          reason: `over_season_${season}（当前${seasonRule.label}，自动淘汰过季词）`,
        });
        continue;
      }
      if (avoidAcid && ACID_CONFLICT_RE.test(kw)) {
        droppedKeywords.push({
          keyword: kw,
          reason: 'persona_conflict_avoid_acid（脂皮/玫瑰痤疮/退红修护定位，自动剔除刷酸干扰词）',
        });
        continue;
      }
      if (BROAD_STOP_WORDS.has(kw)) {
        droppedKeywords.push({
          keyword: kw,
          reason: 'too_broad_generic_root（过泛大词，建议替换为可抢甜区词）',
        });
        continue;
      }
      const meta = searchMetaMap.get(nk);
      kept.push({
        keyword: kw,
        source: 'profile_existing',
        status: 'kept_from_profile',
        reason: `保留原有效定位词${meta ? `（实测n=${meta.search_note_count_30d}，${meta.supply_band}）` : ''}`,
        search_note_count_30d: meta?.search_note_count_30d ?? null,
        supply_band: meta?.supply_band ?? null,
        paid_rate_top5: meta?.paid_rate_top5 ?? null,
      });
      seenNorm.add(nk);
    }

    const hadOutdated = droppedKeywords.some((d) => d.reason.startsWith('over_season_'));
    const finalItems = kept.slice(0, maxPerBlogger);

    // Score & fill up to maxPerBlogger (or at least minPerBlogger) with fresh Huitun data-backed keywords
    const scoredCands = candidates
      .map((c) => {
        const dupPenalty = (globalUsedCount.get(c.norm) || 0) * 14;
        return {
          ...c,
          _score: scoreCandidateForTrack(c, tid, seasonRule, avoidAcid, priceFocus) - dupPenalty,
        };
      })
      .filter((c) => !seenNorm.has(c.norm) && !seasonRule.outdatedRe.test(c.keyword) && !(avoidAcid && ACID_CONFLICT_RE.test(c.keyword)))
      .sort((a, b) => b._score - a._score);

    for (const c of scoredCands) {
      if (finalItems.length >= maxPerBlogger) break;
      finalItems.push({
        keyword: c.keyword,
        source: c.source,
        status: hadOutdated ? 'season_replaced' : 'auto_added',
        reason: c.reason,
        search_note_count_30d: c.search_note_count_30d,
        supply_band: c.supply_band,
        paid_rate_top5: c.paid_rate_top5,
      });
      seenNorm.add(c.norm);
      globalUsedCount.set(c.norm, (globalUsedCount.get(c.norm) || 0) + 1);
    }

    // Fallback seeds so every blogger always has >= minPerBlogger keywords even on empty inbox
    const fallbackPool = [
      ...(TRACK_DEFAULT_FALLBACK_KEYWORDS[tid] || []),
      ...(perTrackRecommendedKeywords[tid] || []).map((x) => x.keyword),
    ];
    for (const fb of fallbackPool) {
      if (finalItems.length >= minPerBlogger) break;
      const nk = normalizeZhText(fb);
      if (seenNorm.has(nk) || seasonRule.outdatedRe.test(fb) || (avoidAcid && ACID_CONFLICT_RE.test(fb))) continue;
      finalItems.push({
        keyword: fb,
        source: 'season_track_seed',
        status: hadOutdated ? 'season_replaced' : 'auto_added',
        reason: `${seasonRule.label}定位兜底卡位词`,
        search_note_count_30d: null,
        supply_band: 'fallback_seed',
        paid_rate_top5: null,
      });
      seenNorm.add(nk);
    }

    perBlogger[mem.blogger_id] = {
      blogger_id: mem.blogger_id,
      name: mem.name,
      track_id: tid,
      price_tier_focus: priceFocus,
      avoid_acid: avoidAcid,
      season,
      original_effective_keywords: rawOriginalKws,
      dynamic_positioning_keywords: finalItems.map((x) => x.keyword),
      keyword_details: finalItems,
      dropped_keywords: droppedKeywords,
      auto_filled_count: finalItems.filter((x) => x.status !== 'kept_from_profile').length,
      needs_operator_confirm: finalItems.some((x) => x.status !== 'kept_from_profile') || droppedKeywords.length > 0,
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    date,
    season,
    seasonLabel: seasonRule.label,
    ruleNote: '动态卡位词每月自动按灰豚甜区/热词/爆文痛点更新；运营只需点留/删，不修改 ShowMe 原始 effective_keywords。',
    perTrackRecommendedKeywords,
    perBlogger,
  };
}
