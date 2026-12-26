import { round } from '../lib/stats.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';

const RE_HARD_PROMO_CTA = /戳链接|评论区领|进群领|领券|立减|到手价|买一送一|买1送1|机制价|旗舰店|官旗|橱窗|下单备注|恰饭|硬广|合作推广|体验礼|抽奖送|宠粉抽/;
const RE_PROMO_HYPE = /闭眼入|直接冲|都去买|一定要买|快冲|给我买|囤货|焊在脸上|无限回购|空瓶安利|绝对真爱|必须拥有|赶紧冲|按头安利/;
const RE_CRITIQUE_OR_COMPARE = /避雷|踩雷|对比|vs|VS|横评|缺点|搓泥|闷痘|翻车|智商税|慎入|劝退|改版|真假|区别|到底值不值|实测无效|辟谣|吐槽/;
const RE_EXPLICIT_ORGANIC = /无广|纯自用|自费|非广/;

function parseDayMs(dateStr) {
  if (!dateStr) return null;
  const ms = Date.parse(String(dateStr).slice(0, 10));
  return Number.isFinite(ms) ? ms : null;
}

const GENERIC_CATEGORY_RE = /护肤品|洗面奶|身体乳|护手霜|爽肤水|素颜霜|面霜|精华|洁面|防晒|面膜|眼霜|水乳|乳液|护肤|唇膏|次抛|精油/g;

function matchBrandOrSkuKey(text, skus = [], item = null) {
  const nt = normalizeZhText(text);
  if (nt) {
    let best = null;
    let bestLen = 0;
    for (const s of skus) {
      const candidates = [
        s.product_name ? `${s.brand}${s.product_name}` : '',
        s.product_name || '',
        s.brand || '',
      ]
        .map((x) => normalizeZhText(x))
        .filter((x) => x.length >= 2);
      for (const c of candidates) {
        if (nt.includes(c) && c.length > bestLen) {
          best = s.sku_id || normalizeZhText(s.brand);
          bestLen = c.length;
        }
      }
    }
    if (best) return best;

    // Fallback distinctive product/brand tokens for clustering when SKU table lacks an exact row
    for (const tok of ['鬼面膜', 'oliveyoung', 'isoi', 'cosrx', '素颜霜', '毛孔填平剂', '蜂窝毛孔闭合剂']) {
      if (nt.includes(normalizeZhText(tok))) return `tok:${normalizeZhText(tok)}`;
    }
  }

  // Fallback to explicit primary_sku_id or non-generic sku_anchor for unlisted brands/SKUs
  if (item?.primary_sku_id && item.primary_sku_id !== 'general_skincare') {
    return item.primary_sku_id;
  }
  const anchor = String(item?.sku_anchor || '').trim();
  if (anchor && !/[,，、/|]/.test(anchor)) {
    const stripped = normalizeZhText(anchor.replace(GENERIC_CATEGORY_RE, ''));
    if (stripped.length >= 2) {
      return `anchor:${stripped}`;
    }
  }
  return null;
}

/**
 * Builds a 7-day cross-account brand/SKU cluster index across notes/benchmarks/competitors.
 */
export function buildWeeklyBrandClusterIndex(items = [], skus = [], windowDays = 7) {
  const groups = new Map();
  for (const item of items) {
    const text = `${item.sku_anchor || ''} ${item.title || item.recent_breakout_title || ''} ${item.primary_sku_name || ''} ${item.keyword || ''}`;
    const key = matchBrandOrSkuKey(text, skus, item);
    if (!key) continue;
    const author = normalizeZhText(item.author_name || item.blogger_nickname || item.account_id || '');
    if (!author) continue;
    const dayMs = parseDayMs(item.publish_date || item.date);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ author, dayMs, item });
  }

  const clusterByItem = new Map();
  for (const [key, entries] of groups.entries()) {
    for (const entry of entries) {
      const nearbyAuthors = new Set();
      for (const other of entries) {
        if (entry.dayMs !== null && other.dayMs !== null) {
          const diffDays = Math.abs(entry.dayMs - other.dayMs) / 86_400_000;
          if (diffDays <= windowDays) nearbyAuthors.add(other.author);
        } else {
          // Same batch without individual timestamps -> treat as co-occurring within window
          nearbyAuthors.add(other.author);
        }
      }
      const prev = clusterByItem.get(entry.item);
      if (!prev || nearbyAuthors.size > prev.distinctAccounts) {
        clusterByItem.set(entry.item, {
          clusterKey: key,
          distinctAccounts: nearbyAuthors.size,
          authors: [...nearbyAuthors],
          windowDays,
        });
      }
    }
  }
  return clusterByItem;
}

function buildSearchBaselineMap(searchProbes = [], skus = []) {
  const byKey = new Map();
  for (const p of searchProbes) {
    if (p.mismatchQuarantined) continue;
    const normKw = normalizeZhText(p.keyword);
    if (normKw) byKey.set(normKw, p);
    const skuKey = matchBrandOrSkuKey(p.keyword, skus);
    if (skuKey && !byKey.has(skuKey)) byKey.set(skuKey, p);
  }
  return byKey;
}

function lookupSearchBaseline(item, searchBaselineMap, skus = []) {
  if (item.search_note_count_30d !== undefined && item.search_note_count_30d !== null) {
    return item;
  }
  const text = `${item.sku_anchor || ''} ${item.title || item.recent_breakout_title || ''} ${item.keyword || ''}`;
  const skuKey = item.primary_sku_id || matchBrandOrSkuKey(text, skus);
  if (skuKey && searchBaselineMap.has(skuKey)) return searchBaselineMap.get(skuKey);
  const nt = normalizeZhText(text);
  for (const [k, p] of searchBaselineMap.entries()) {
    if (k.length >= 2 && nt.includes(k)) return p;
  }
  return null;
}

/**
 * Evaluates a single signal / candidate across 4 objective ad & fraud dimensions:
 * 1) single_item_promo: Single-SKU promotional CTA/hype density & paid promo flags
 * 2) weekly_cross_account_cluster: Same brand/SKU pushed across >=3 accounts in 7 days
 * 3) engagement_anomaly: SLR (saves/likes) & CLR (comments/likes) anomalies indicating fake traffic/brushing
 * 4) brand_search_divergence: High burst/paid push against thin organic search supply (`search_note_count_30d`)
 */
export function evaluateAdAndFraudRisk(item, context = {}) {
  const {
    clusterInfo = null,
    searchBaseline = null,
    skus = [],
  } = context;

  const reasons = [];
  let score = 0;

  const title = String(item.title || item.recent_breakout_title || item.label || item.keyword || '').trim();
  const skuAnchor = String(item.sku_anchor || item.primary_sku_name || '').trim();
  const fullText = `${title} ${skuAnchor} ${item.angle_hint || ''} ${item.replicable_angle || ''}`.trim();
  const hasCritiqueOrCompare = RE_CRITIQUE_OR_COMPARE.test(fullText);
  const hasExplicitOrganic = RE_EXPLICIT_ORGANIC.test(fullText);

  // --- Dimension 1: Single-item promo rules ---
  const isPaidPromo = item.is_paid_promo === true || String(item.is_paid_promo || '').toLowerCase() === 'yes';
  if (isPaidPromo) {
    score += 35;
    reasons.push({
      rule_id: 'AD-1A',
      dimension: 'single_item_promo',
      severity: 'medium',
      score: 35,
      detail: '笔记带有商业推广/报备标记 (is_paid_promo=true)',
    });
  }

  const hardCtaMatches = fullText.match(new RegExp(RE_HARD_PROMO_CTA.source, 'g')) || [];
  if (hardCtaMatches.length > 0) {
    const pts = Math.min(40, 25 + (hardCtaMatches.length - 1) * 8);
    score += pts;
    reasons.push({
      rule_id: 'AD-1B',
      dimension: 'single_item_promo',
      severity: 'high',
      score: pts,
      detail: `含强转化/导流营销词 (${[...new Set(hardCtaMatches)].join('、')})`,
    });
  }

  const hypeMatches = fullText.match(new RegExp(RE_PROMO_HYPE.source, 'g')) || [];
  const isSingleSkuStructure = Boolean(skuAnchor) && !/[,，、/|]|\bvs\b|多款|全线|合集|红黑榜/i.test(`${title} ${skuAnchor}`);
  if (hypeMatches.length > 0 && !hasCritiqueOrCompare && !hasExplicitOrganic) {
    const pts = isSingleSkuStructure ? Math.min(35, 20 + hypeMatches.length * 6) : 14;
    score += pts;
    reasons.push({
      rule_id: 'AD-1C',
      dimension: 'single_item_promo',
      severity: pts >= 25 ? 'medium' : 'low',
      score: pts,
      detail: `单品直推软广结构特征（强种草词 ${[...new Set(hypeMatches)].join('、')} 且无对比/缺点拆解）`,
    });
  } else if (isPaidPromo && isSingleSkuStructure && !hasCritiqueOrCompare && /买|冲|必入|安利|好用到|牛/.test(title)) {
    score += 18;
    reasons.push({
      rule_id: 'AD-1D',
      dimension: 'single_item_promo',
      severity: 'medium',
      score: 18,
      detail: '报备单品软广结构（单品强推且缺失客观缺点/对比维度）',
    });
  }

  const rawPaidRate = item.paid_rate_top5 !== undefined && item.paid_rate_top5 !== null
    ? item.paid_rate_top5
    : item.search_signal?.paid_rate_top5;
  const paidRate = rawPaidRate !== undefined && rawPaidRate !== null ? Number(rawPaidRate) : null;
  if (paidRate !== null && Number.isFinite(paidRate)) {
    if (paidRate >= 0.85) {
      score += 30;
      reasons.push({
        rule_id: 'AD-1E',
        dimension: 'single_item_promo',
        severity: 'high',
        score: 30,
        detail: `搜索前5投流率极高 (paid_rate_top5=${paidRate})`,
      });
    } else if (paidRate >= 0.70) {
      score += 18;
      reasons.push({
        rule_id: 'AD-1E',
        dimension: 'single_item_promo',
        severity: 'medium',
        score: 18,
        detail: `搜索前5投流占比较高 (paid_rate_top5=${paidRate})`,
      });
    }
  }

  // --- Dimension 2: Weekly cross-account clustering ---
  if (clusterInfo && clusterInfo.distinctAccounts >= 3) {
    const n = clusterInfo.distinctAccounts;
    const pts = n >= 4 ? 36 : (isPaidPromo || hypeMatches.length > 0 ? 30 : 25);
    score += pts;
    reasons.push({
      rule_id: 'AD-2A',
      dimension: 'weekly_cross_account_cluster',
      severity: n >= 4 ? 'high' : 'medium',
      score: pts,
      detail: `7天内同一品牌/SKU (${clusterInfo.clusterKey}) 在 ${n} 个不同账号集中齐发 (${clusterInfo.authors.slice(0, 4).join(', ')})`,
    });
  }

  // --- Dimension 3: SLR / comment-to-like anomaly (anti-brushing) ---
  const likes = item.likes !== undefined && item.likes !== null
    ? Number(item.likes)
    : (item.recent_breakout_likes !== undefined && item.recent_breakout_likes !== null ? Number(item.recent_breakout_likes) : null);
  const saves = item.saves !== undefined && item.saves !== null ? Number(item.saves) : null;
  const comments = item.comments !== undefined && item.comments !== null ? Number(item.comments) : null;
  const slr = item.slr !== undefined && item.slr !== null
    ? Number(item.slr)
    : (likes > 0 && saves !== null ? round(saves / likes, 3) : null);
  const clr = likes > 0 && comments !== null ? round(comments / likes, 4) : null;

  if (likes !== null && likes >= 300) {
    if (slr !== null && slr < 0.12) {
      if (clr !== null && clr < 0.008) {
        const pts = likes >= 1000 && slr < 0.08 ? 65 : 48;
        score += pts;
        reasons.push({
          rule_id: 'AD-3A',
          dimension: 'engagement_anomaly',
          severity: 'high',
          score: pts,
          detail: `高赞双低刷量特征（赞=${likes}, SLR=${slr}, 评赞比=${clr}）`,
        });
      } else if (comments !== null && comments >= 100) {
        // High-comment discussion post with low saves (pure traffic viral debate): soft warning only
        score += 22;
        reasons.push({
          rule_id: 'AD-3B',
          dimension: 'engagement_anomaly',
          severity: 'low',
          score: 22,
          detail: `极低收藏高讨论流量贴（赞=${likes}, SLR=${slr}, 评论=${comments}）`,
        });
      } else {
        score += 28;
        reasons.push({
          rule_id: 'AD-3C',
          dimension: 'engagement_anomaly',
          severity: 'medium',
          score: 28,
          detail: `高赞极低收藏异常（赞=${likes}, SLR=${slr}）`,
        });
      }
    } else if (clr !== null && likes >= 500 && (comments === 0 || clr < 0.005)) {
      const pts = slr !== null && slr < 0.25 ? 45 : 30;
      score += pts;
      reasons.push({
        rule_id: 'AD-3D',
        dimension: 'engagement_anomaly',
        severity: pts >= 40 ? 'high' : 'medium',
        score: pts,
        detail: `高赞极低评论/零评论异常（赞=${likes}, 评论=${comments}, 评赞比=${clr}）`,
      });
    }
  }

  // --- Dimension 4: Brand organic search baseline divergence ---
  const baseline = searchBaseline
    || (item.search_signal && typeof item.search_signal === 'object' ? item.search_signal : null)
    || ((item.search_note_count_30d !== undefined && item.search_note_count_30d !== null) || item.supply_band !== undefined ? item : null);
  const searchCount30d = baseline?.search_note_count_30d !== undefined && baseline?.search_note_count_30d !== null
    ? Number(baseline.search_note_count_30d)
    : null;
  const baselinePaidRate = baseline?.paid_rate_top5 !== undefined && baseline?.paid_rate_top5 !== null
    ? Number(baseline.paid_rate_top5)
    : paidRate;

  if (searchCount30d !== null && Number.isFinite(searchCount30d)) {
    if (searchCount30d <= 120 && baselinePaidRate !== null && baselinePaidRate >= 0.75) {
      const pts = searchCount30d <= 60 && baselinePaidRate >= 0.85 ? 36 : 28;
      score += pts;
      reasons.push({
        rule_id: 'AD-4A',
        dimension: 'brand_search_divergence',
        severity: pts >= 35 ? 'high' : 'medium',
        score: pts,
        detail: `自然搜索供给极低 (30d=${searchCount30d}) 但商业投流率异常高 (${baselinePaidRate})`,
      });
    } else if (
      searchCount30d < 100 &&
      ((clusterInfo && clusterInfo.distinctAccounts >= 3) || (likes !== null && likes >= 2000 && !hasCritiqueOrCompare))
    ) {
      score += 28;
      reasons.push({
        rule_id: 'AD-4B',
        dimension: 'brand_search_divergence',
        severity: 'medium',
        score: 28,
        detail: `品牌自然搜量基准背离（30d自然供给仅 ${searchCount30d} 篇，却出现密集爆推赞=${likes ?? 'cluster'}）`,
      });
    }
  } else if (baseline?.supply_band === 'narrow' && baselinePaidRate !== null && baselinePaidRate >= 0.75) {
    score += 28;
    reasons.push({
      rule_id: 'AD-4A',
      dimension: 'brand_search_divergence',
      severity: 'medium',
      score: 28,
      detail: `自然搜索供给极窄 (supply_band=narrow) 但商业投流率异常高 (${baselinePaidRate})`,
    });
  }

  if (hasExplicitOrganic && score > 0 && !isPaidPromo && hardCtaMatches.length === 0 && !(clr !== null && clr < 0.005 && slr !== null && slr < 0.12)) {
    score = Math.max(0, score - 15);
  }

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));
  let level = 'clean';
  if (finalScore >= 60) {
    level = 'hard_ad_rejected';
  } else if (finalScore >= 25) {
    level = 'gray_zone';
  }

  return {
    ad_risk_level: level,
    ad_risk_score: finalScore,
    ad_risk_reasons: reasons,
    requires_manual_review: level === 'gray_zone',
  };
}

/**
 * Batch annotates cleanedSignals (`benchmarks`, `competitors`, `searchProbes`) with
 * `ad_risk_level`, `ad_risk_score`, `ad_risk_reasons`, and returns summary metrics.
 */
export function annotateSignalsWithAdRisk(cleanedSignals = {}) {
  const skus = cleanedSignals.skus || [];
  const benchmarks = cleanedSignals.benchmarks || [];
  const competitors = cleanedSignals.competitors || [];
  const searchProbes = cleanedSignals.searchProbes || [];

  const clusterIndex = buildWeeklyBrandClusterIndex([...benchmarks, ...competitors], skus, 7);
  const searchBaselineMap = buildSearchBaselineMap(searchProbes, skus);

  const annotateList = (list) =>
    list.map((item) => {
      const clusterInfo = clusterIndex.get(item) || null;
      const searchBaseline = lookupSearchBaseline(item, searchBaselineMap, skus);
      const risk = evaluateAdAndFraudRisk(item, { clusterInfo, searchBaseline, skus });
      return {
        ...item,
        ...risk,
      };
    });

  const annotatedBenchmarks = annotateList(benchmarks);
  const annotatedCompetitors = annotateList(competitors);
  const annotatedSearchProbes = annotateList(searchProbes);

  const summarize = (list) => ({
    total: list.length,
    clean: list.filter((x) => x.ad_risk_level === 'clean').length,
    gray_zone: list.filter((x) => x.ad_risk_level === 'gray_zone').length,
    hard_ad_rejected: list.filter((x) => x.ad_risk_level === 'hard_ad_rejected').length,
  });

  const adRiskSummary = {
    evaluatedAt: new Date().toISOString(),
    benchmarks: summarize(annotatedBenchmarks),
    competitors: summarize(annotatedCompetitors),
    searchProbes: summarize(annotatedSearchProbes),
  };

  return {
    ...cleanedSignals,
    benchmarks: annotatedBenchmarks,
    competitors: annotatedCompetitors,
    searchProbes: annotatedSearchProbes,
    adRiskSummary,
  };
}
