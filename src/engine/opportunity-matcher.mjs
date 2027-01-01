import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { annotateSignalsWithAdRisk, evaluateAdAndFraudRisk } from '../qa/ad-fraud-detector.mjs';
import { buildSearchIndex, findHotwordSignal, lookupSearchSignal, scoreTopicTPSv21, scoreTopicVBSv3 } from './tps-scorer.mjs';
import { buildDynamicKeywordPlan } from './dynamic-keyword-engine.mjs';
import { classifyHookTransferability, evaluateHookSubjectCompatibility, inferSkuMechanismDomains } from './hook-taxonomy.mjs';
import { buildBloggerPersonaProfile, scorePersonaFit } from './persona-scorer.mjs';
import { checkBloggerTopicCooldown, checkConceptCooldown, getBlockedSkusForBlogger } from '../bridges/load-topic-decisions.mjs';
import { inferMechanismDomains } from '../catalog/skincare-taxonomy.mjs';
import { buildHotwordClusters } from './hotword-cluster.mjs';
import { buildBrandPulse, extractCanonicalBrandsFromText, normalizeBrandAlias } from './brand-pulse.mjs';
import { buildTopicSignalHub } from './topic-signal-hub.mjs';
import { buildSelectionTracePayload } from './selection-trace.mjs';
import { loadAngleBank, matchAnglesForSeed } from '../catalog/angle-bank.mjs';
import { buildInciFactCheckCard, loadInciIndex } from '../catalog/inci-lookup.mjs';
import { round } from '../lib/stats.mjs';

const ACID_CONFLICT_RE = /刷酸|水杨酸|果酸|杏仁酸|甘醇酸|高浓度酸|早C晚A/;

export function inferCtrTriggerType(seed) {
  const blob = `${seed.label || ''} ${seed.query || ''} ${seed.angle_hint || ''} ${seed.viral_bench_ref?.title || ''}`;
  if (/vs|VS|对比|横评|PK|贵替|平替|哪个好|选哪个|3%|5%|红罐|白罐|一代|二代|3\.0|4代|新版|旧版/i.test(blob)) {
    return 'compare_verdict';
  }
  if (/原来自己|习惯.*错|一直.*错|错误.*习惯|千万别再|正确步骤|跟练|涂法|用法/.test(blob)) {
    return 'habit_reversal';
  }
  if (/致癌|辟谣|真相|智商税|恐怖|邪门|发癫|劝退|交学费|最严厉/.test(blob)) {
    return 'fear_myth_bust';
  }
  if (seed.signal_bucket === 'amateur_pain_mine' || /为什么|为啥|怎么消|怎么办|求推荐|求提名|Q&A|问答|嘴唇|唇炎|起皮|脱皮|过敏|爆红|烂脸/i.test(blob)) {
    return 'pain_qa_empathy';
  }
  if (/红黑榜|夯到拉|全线|盘点|合集|清单|梯队|Top\.?\d|top\.?\d/i.test(blob)) {
    return 'list_shortcut';
  }
  return 'single_product_verdict';
}

export function inferContentArchetype(seed, archetype = 'B3') {
  const blob = `${seed.label || ''} ${seed.query || ''} ${seed.angle_hint || ''} ${seed.viral_bench_ref?.title || ''}`;
  if (/新版|旧版|改版|升级版|真假|批次|换版|停产|一代|二代|3\.0|4代/i.test(blob)) {
    return 'version_upgrade_audit';
  }
  if (/vs|VS|对比|横评|PK|贵替|平替|哪个好|选哪个/i.test(blob)) {
    return 'dual_sku_pk';
  }
  if (/红黑榜|夯到拉|全线|盘点|合集|清单|梯队/i.test(blob)) {
    return 'curated_rank_list';
  }
  if (/搭配|公式|叠涂|组合|教程|步骤|跟练|耐受|急救|sop|怎么用/i.test(blob)) {
    return 'routine_step_tutorial';
  }
  if (/浓度|3%|5%|6%|8%|18%|成分|配方|机理|表|肤质|分型/.test(blob)) {
    return 'ingredient_decision_guide';
  }
  if (seed.signal_bucket === 'amateur_pain_mine' || /怎么办|已经.*没长|为啥|为什么|求提名|求推荐|qa|问答|唇炎|起皮/i.test(blob)) {
    return 'pain_qa_diagnosis';
  }
  if (seed.source_kind === 'viral_clone_7d' || /致癌|辟谣|真相|智商税|原来.*错|习惯.*错|别再|交学费|发癫|邪门|恐怖/.test(blob)) {
    return 'myth_bust_correction';
  }
  if (/值不值|留删|空瓶|回购|实测|祛魅/.test(blob)) {
    return 'single_sku_deep_review';
  }
  const byArch = {
    B1: 'ingredient_decision_guide',
    B2: 'myth_bust_correction',
    B3: 'routine_step_tutorial',
    B4: 'pain_qa_diagnosis',
    B5: 'curated_rank_list',
    B6: 'single_sku_deep_review',
  };
  return byArch[archetype] || 'single_sku_deep_review';
}

export function inferInteractionGoal(seed, contentArchetype, mixBucket = '') {
  if (contentArchetype === 'myth_bust_correction' || contentArchetype === 'pain_qa_diagnosis' || /情绪|争议/.test(mixBucket)) {
    return 'comment_debate';
  }
  if (contentArchetype === 'version_upgrade_audit' || mixBucket === '常青搜索' || seed?.source_kind === 'huitun_sweet_spot') {
    return 'search_intent';
  }
  return 'save_utility';
}

/**
 * Pure physical shooting-boundary check — ZERO skin ID / visual template coupling.
 * Never penalizes viral amateur pain mines just because they need no-face adaptation.
 */
export function scoreShootingBoundaryFit(mem, seed) {
  const capsule = mem.positioning_capsule || {};
  const sb = capsule.shooting_boundaries || {
    no_face: Boolean(capsule.no_face),
    home_only: Boolean(capsule.home_only),
    avoid_acid: Boolean(capsule.avoid_acid),
  };
  const blob = `${seed.label || ''} ${seed.query || ''} ${seed.angle_hint || ''} ${seed.viral_bench_ref?.title || ''}`;
  const needsNoFaceAdaptation = Boolean(
    sb.no_face && (
      seed.signal_bucket === 'amateur_pain_mine'
      || /露脸|怼脸|素颜实拍|烂嘴|嘴唇起皮|烂脸实拍|正脸出镜/.test(blob)
    )
  );
  const needsHomeAdaptation = Boolean(
    sb.home_only && /专柜实拍|门店探店|线下柜台|柜台合影/.test(blob)
  );
  const score = needsHomeAdaptation ? -8 : 0;
  return { score, needsNoFaceAdaptation, needsHomeAdaptation };
}

function isSkuAllowedForCapsule(sku, capsule = {}) {
  const blob = `${sku.brand || ''} ${sku.product_name || ''}`;
  if (capsule.avoid_acid && /果酸|水杨酸|杏仁酸|壬二酸|酸/.test(blob)) return false;
  if ((capsule.price_tier_focus === 'affordable_mid' || capsule.max_price_tier === '中端150-400') && String(sku.price_tier || '').includes('贵妇')) {
    return false;
  }
  if (capsule.price_tier_focus === 'mid_high' && (['wanziquanhong_cream', 'roopy_hand_cream', 'dabao_sod'].includes(sku.sku_id) || /护手霜|铁盒/.test(blob))) {
    return false;
  }
  if (capsule.avoid_acid && /护手霜|手足|润培|万紫千红/.test(blob)) return false;
  return true;
}

export function extractStructuredSecondarySkus(seed, primarySku, skus = [], capsule = {}, contentArchetype = '', ctrTrigger = '') {
  const blob = [
    seed.label || '',
    seed.query || '',
    seed.angle_hint || '',
    ...(seed.benchmark_refs || []).map((r) => r.title || ''),
    ...(seed.competitor_refs || []).map((r) => r.title || ''),
  ].join(' ');
  const nt = normalizeZhText(blob);
  const out = [];
  const seenNames = new Set();
  const pushUnique = (item) => {
    const key = normalizeZhText(item.name);
    if (!key || seenNames.has(key)) return;
    seenNames.add(key);
    out.push(item);
  };

  // 1. Explicit version / concentration contrast in text (out-of-catalog variant -> sku_id: null)
  if (primarySku) {
    const variantChecks = [
      [/3%.*5%|5%.*3%/, '5%进阶/3%入门对照版'],
      [/红罐.*白罐|白罐.*红罐/, '白罐/红罐对照版本'],
      [/旧版.*新版|新版.*旧版|新旧版|改版/, '旧版/新版对照版本'],
      [/清爽版.*滋润版|滋润版.*清爽版/, '清爽版/滋润版对照版本'],
      [/轻盈版.*经典版|经典版.*轻盈版|第九代.*轻盈/, '轻盈版/经典版对照版本'],
      [/一代.*二代|二代.*一代/, '一代/二代对照版本'],
      [/泰版.*国版|国版.*泰版/, '泰版/国版对照版本'],
    ];
    for (const [re, label] of variantChecks) {
      if (re.test(blob)) {
        const cleanProd = String(primarySku.product_name || '').replace(/（.*?）|\(.*?\)/g, '').slice(0, 8);
        pushUnique({ sku_id: null, name: `${primarySku.brand} ${cleanProd}（${label}）`, role: 'version_variant' });
        break;
      }
    }
  }

  // 2. Scan for a second distinct real SKU mentioned in text
  const pId = primarySku?.sku_id || null;
  for (const s of skus || []) {
    if (s.sku_id === pId) continue;
    if (primarySku && s.brand === primarySku.brand) continue;
    if (!isSkuAllowedForCapsule(s, capsule)) continue;
    const brandNorm = normalizeZhText(s.brand);
    const prodNorm = normalizeZhText(String(s.product_name || '').replace(/（.*?）|\(.*?\)/g, '').slice(0, 4));
    if ((brandNorm.length >= 2 && nt.includes(brandNorm)) && (prodNorm.length >= 2 && nt.includes(prodNorm))) {
      let role = 'direct_competitor';
      if (/平替|贵替|替代/.test(blob) || (primarySku?.price_tier && s.price_tier && primarySku.price_tier !== s.price_tier)) {
        role = 'price_alternative';
      } else if (contentArchetype === 'routine_step_tutorial' || /搭配|叠涂/.test(blob)) {
        role = 'routine_partner';
      } else if (/踩雷|劝退|避雷/.test(blob)) {
        role = 'negative_control';
      }
      pushUnique({ sku_id: s.sku_id, name: `${s.brand} ${s.product_name}`, role });
      if (out.length >= 2) break;
    }
  }

  // 3. Fallback same-category peer recommendation for comparison/PK topics
  if (out.length === 0 && (contentArchetype === 'dual_sku_pk' || ctrTrigger === 'compare_verdict')) {
    const candidates = (skus || [])
      .filter((s) => s.evidence_tier === 'verified_real' && s.sku_id !== pId && s.brand !== primarySku?.brand)
      .filter((s) => isSkuAllowedForCapsule(s, capsule))
      .sort((a, b) => {
        const aCat = primarySku?.category && a.category === primarySku.category ? 1 : 0;
        const bCat = primarySku?.category && b.category === primarySku.category ? 1 : 0;
        if (aCat !== bCat) return bCat - aCat;
        return (Number(a.hot1000_rank || 9999) - Number(b.hot1000_rank || 9999));
      });
    if (candidates.length > 0) {
      const peer = candidates[0];
      const role = primarySku?.price_tier && peer.price_tier && primarySku.price_tier !== peer.price_tier
        ? 'price_alternative'
        : 'direct_competitor';
      pushUnique({ sku_id: peer.sku_id, name: `${peer.brand} ${peer.product_name}`, role });
    }
  }

  return out.slice(0, 2);
}

const TRACK_TAXONOMY_RULES = {
  oily_acne: /油皮|油痘|痘肌|痘印|闭口|黑头|毛孔|控油|刷酸|水杨酸|杏仁酸|壬二酸|祛痘|b5|博乐达|宝拉/i,
  rosacea: /脂皮|脂溢|玫瑰痤疮|屏障|泛红|敏肌|敏感|修护|特护霜|玉泽|薇诺娜|珂润|绽妍|可复美|舒缓|湿疹|红血丝/i,
  dry_skin: /干皮|起皮|卡粉|保湿|滋润|精华油|以油养肤|秋冬保湿|面霜|沙漠干皮/i,
};

export function inferSeedTrackIds(textBlob, trackGroups = []) {
  const nt = normalizeZhText(textBlob);
  // General groups open the entire skincare pool regardless of niche keywords
  const matched = new Set(['general_image_text', 'general_face_shot']);

  for (const [trackId, re] of Object.entries(TRACK_TAXONOMY_RULES)) {
    if (re.test(textBlob)) matched.add(trackId);
  }

  for (const tg of trackGroups || []) {
    if (tg.group_kind === 'general') {
      matched.add(tg.track_id);
      continue;
    }
    const kws = tg.group_public_keywords || [];
    if (kws.some((k) => {
      const nk = normalizeZhText(k);
      return nk.length >= 2 && nt.includes(nk);
    })) {
      matched.add(tg.track_id);
    }
  }

  return [...matched];
}

function matchKeywordList(textNorm, keywords = []) {
  const exact = [];
  const partial = [];
  for (const rawKw of keywords) {
    const kw = String(rawKw || '').trim();
    const nk = normalizeZhText(kw);
    if (nk.length < 2) continue;
    if (textNorm.includes(nk)) {
      exact.push(kw);
      continue;
    }
    // Check 2-3 char sub-tokens for compound keywords (e.g. "水杨酸湿敷" -> "水杨酸", "油痘肌护肤" -> "油痘肌")
    if (nk.length >= 4) {
      const head = nk.slice(0, 3);
      const tail = nk.slice(-2);
      if (textNorm.includes(head) || (tail.length >= 2 && !['护肤', '面霜', '精华', '推荐', '避雷'].includes(tail) && textNorm.includes(tail))) {
        partial.push(kw);
      }
    }
  }
  return { exact, partial };
}

function inferMixBucket(seed, verticalConfig) {
  if (seed.source_kind === 'viral_clone_7d') return '爆款翻拍洗稿';
  const text = `${seed.label} ${seed.query} ${seed.angle_hint || ''}`;
  if (/恐怖|邪门|发癫|烂脸|灼伤|智商税|贵妇.*真心话|变稀|变差/.test(text)) return '情绪冲突爆击';
  if (seed.source_kind === 'sku_controversy' || /vs|横评|避雷|改版|真假|值不值|闷痘|搓泥|劝退|代际/.test(text)) return '爆品横评避雷';
  if (/到底|真的吗|能不能|是不是|误区|争议/.test(text)) return '争议问诊讨论';
  if (verticalConfig.RE_SEASONAL.test(text) && !/油痘肌精简护肤|修丽可搭配|适乐肤怎么选/.test(seed.query)) return '季节热词飙升';
  return '常青搜索';
}

function matchSkuForText(text, skus) {
  const nt = normalizeZhText(text);
  let best = null;
  let bestLen = 0;
  for (const s of skus) {
    const candidates = [
      s.brand,
      s.product_name,
      `${s.brand}${s.product_name}`,
      s.brand.replace(/[\s()（）]/g, ''),
    ]
      .map((x) => normalizeZhText(x))
      .filter((x) => x.length >= 2);
    for (const c of candidates) {
      if (nt.includes(c) && c.length > bestLen) {
        best = s;
        bestLen = c.length;
      }
    }
  }
  return best;
}

function pickHigherRisk(riskA, riskB) {
  if (!riskA && !riskB) {
    return { ad_risk_level: 'clean', ad_risk_score: 0, ad_risk_reasons: [], requires_manual_review: false };
  }
  if (!riskA) return riskB;
  if (!riskB) return riskA;
  return (riskA.ad_risk_score || 0) >= (riskB.ad_risk_score || 0) ? riskA : riskB;
}

function tagBenchmarkRelation(bench, seedLabel = '', primarySku = null) {
  const hay = normalizeZhText(`${bench?.title || ''} ${bench?.sku_anchor || ''}`);
  const tokens = [];
  if (primarySku?.brand) tokens.push(normalizeBrandAlias(primarySku.brand));
  if (primarySku?.product_name) tokens.push(String(primarySku.product_name).replace(/[（(].*?[）)]/g, '').slice(0, 4));
  const cleanLabel = String(seedLabel || '').replace(/^(🔥|🧩|💡).*?：/, '').replace(/[？?！!。、,，\s]/g, '');
  if (cleanLabel.length >= 2) {
    for (const kw of ['黑头', '闭口', '毛孔', '水杨酸', '果酸', '壬二酸', '杏仁酸', '油养', '护手', '防晒', '白泥', '唇膏', '小白瓶', '安白瓶', '小棕瓶', '小黑瓶', '白绷带', '黑绷带', '源力', '双抗', '红宝石', '脂皮', 'B5', '色修', '美白', '暗沉', '冷白皮', '漫画手', '沉浸式']) {
      if (cleanLabel.includes(kw)) tokens.push(kw);
    }
  }
  const matched = tokens.some((t) => {
    const nt = normalizeZhText(t);
    return nt.length >= 2 && hay.includes(nt);
  });
  return matched ? 'same_topic_or_sku' : 'format_hook_only';
}

function assembleMultiSkus({
  skus = [],
  brandPulse = null,
  categories = [],
  brandHint = '',
  mechanismDomains = [],
  strictMechanism = false,
  requiresOilTexture = false,
  sameBrandMode = false,
  excludeSkuIds = new Set(),
  capsule = {},
  maxCount = 4,
} = {}) {
  const normBrandHint = brandHint ? normalizeBrandAlias(brandHint) : '';
  const buildPool = (enforceMech) => {
    const out = [];
    for (const s of skus || []) {
      if (s.evidence_tier !== 'verified_real') continue;
      if (excludeSkuIds.has(s.sku_id)) continue;
      // Skip dirty scout-extracted product names (e.g., "扒一扒特护霜", "消耗面膜")
      if (/扒一扒|消耗面膜|到底怎么|值不值|避雷|踩雷|测评|真假/.test(String(s.product_name || ''))) continue;
      if (!isSkuAllowedForCapsule(s, capsule)) continue;
      const cb = normalizeBrandAlias(s.brand);
      if (sameBrandMode && normBrandHint && cb !== normBrandHint) continue;
      if (!sameBrandMode && normBrandHint && cb === normBrandHint && maxCount > 1 && out.some((x) => x.canonicalBrand === cb)) continue;
      const skuText = `${s.brand || ''} ${s.product_name || ''} ${s.category || ''}`;
      if (requiresOilTexture && !/油|角鲨烷|山茶花|双萃/i.test(skuText)) continue;
      const catOk = !categories.length || categories.includes(s.category);
      if (!sameBrandMode && categories.length && !catOk) continue;
      // Unified skincare-taxonomy enum namespace (matches hotword-cluster.mjs!)
      const skuMechs = [...new Set([...inferMechanismDomains(skuText), ...(Array.isArray(s.mechanism_domains) ? s.mechanism_domains : [])])];
      const mechOverlap = mechanismDomains.length
        ? mechanismDomains.filter((m) => skuMechs.includes(m)).length
        : 0;
      if (enforceMech && mechanismDomains.length && mechOverlap === 0) continue;
      const bp = brandPulse?.byBrand?.[cb] || null;
      const heat = (bp?.brand_heat_score || 0)
        + mechOverlap * 32
        + (s.hot1000_rank ? Math.max(0, 30 - Math.floor(Number(s.hot1000_rank) / 10)) : 0)
        + (s.has_version_controversy ? 6 : 0)
        + (bp?.tier_label === 'big_evergreen' ? 12 : 0)
        - (bp?.pulse_state === 'cold_no_signal' ? 15 : 0);
      out.push({ sku: s, canonicalBrand: cb, heat });
    }
    return out;
  };
  let scored = buildPool(Boolean(strictMechanism && mechanismDomains.length));
  // Fallback only if strict efficacy filter leaves fewer than 2 SKUs
  if (scored.length < 2 && strictMechanism && mechanismDomains.length) {
    scored = buildPool(false);
  }
  scored.sort((a, b) => b.heat - a.heat);
  const out = [];
  const usedBrands = new Set();
  for (const row of scored) {
    if (!sameBrandMode && usedBrands.has(row.canonicalBrand)) continue;
    out.push(row.sku);
    usedBrands.add(row.canonicalBrand);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function scoreTopicV45({
  seed,
  hwCluster,
  brandPulse,
  crossSource,
  skuCount,
  contentArchetype,
  interactionGoal,
  personaFit,
  boundaryFit,
  verticalConfig,
}) {
  const bNames = [
    ...(seed.primary_sku?.brand ? [normalizeBrandAlias(seed.primary_sku.brand)] : []),
    ...extractCanonicalBrandsFromText(`${seed.label || ''} ${seed.query || ''}`),
  ];
  const primaryBp = bNames.map((b) => brandPulse?.byBrand?.[b]).filter(Boolean).sort((a, b) => b.brand_heat_score - a.brand_heat_score)[0] || null;
  const cat = seed.primary_sku?.category || hwCluster?.category || '';
  const catPulse = cat ? brandPulse?.byCategory?.[cat] || null : null;

  // 1) Hot search demand (0-20) — v5.0 B7 tiers external_signal by proven metric & search verification
  let hotSearch = 4;
  if (hwCluster) {
    hotSearch = Math.min(20, Math.round(hwCluster.cluster_score * 0.22) + (hwCluster.distinct_member_count >= 3 ? 2 : 0));
  } else if (seed.source_kind === 'angle_evergreen_blue_ocean' && seed.search_signal && !seed.search_signal.mismatchQuarantined) {
    const n = Number(seed.search_signal.search_note_count_30d || 0);
    hotSearch = n >= 100 ? 17 : n >= 20 ? 15 : 13;
  } else if (seed.search_signal && !seed.search_signal.mismatchQuarantined) {
    const n = Number(seed.search_signal.search_note_count_30d || 0);
    hotSearch = n >= 100 ? 15 : n >= 20 ? 13 : 8;
    if (primaryBp?.hotword_heat >= 10000) hotSearch = Math.min(20, hotSearch + 4);
  } else if (primaryBp?.hotword_heat >= 10000) {
    hotSearch = primaryBp.hotword_heat >= 30000 ? 18 : 14;
  } else if (seed.source_kind === 'viral_clone_7d') {
    hotSearch = 12;
  } else if (seed.source_kind === 'external_signal') {
    const ext = seed.external_signal_ref || {};
    const views = Number(ext.raw_meta?.views || 0);
    const likes = Number(ext.raw_meta?.likes || ext.heat_raw || 0);
    if (views >= 1_000_000 || likes >= 50_000) hotSearch = 18;
    else if (views >= 300_000 || likes >= 10_000) hotSearch = 15;
    else if (views >= 100_000 || likes >= 2_500) hotSearch = 13;
    else if (ext.signal_type === 'evergreen_proven_hit') hotSearch = 11;
    else hotSearch = 8;
    if (seed.search_signal && !seed.search_signal.mismatchQuarantined) hotSearch = Math.min(20, hotSearch + 2);
  }
  if (verticalConfig?.RE_SEASONAL?.test(`${seed.label || ''} ${seed.query || ''}`)) {
    hotSearch = Math.min(20, hotSearch + 1);
  }

  // 2) Brand heat + Category resonance + Boost window (0-20)
  let brandCatPulse = 6;
  if (primaryBp) {
    brandCatPulse = Math.round(primaryBp.brand_heat_score * 0.16);
    if (primaryBp.boost_window) brandCatPulse += 4;
  } else if (seed.source_kind === 'hotword_trend_cluster' || seed.source_kind === 'action_method' || seed.source_kind === 'angle_evergreen_blue_ocean') {
    brandCatPulse = catPulse?.category_resonance_active ? 14 : 9;
  }
  if (catPulse?.category_resonance_active) brandCatPulse += 3;
  brandCatPulse = Math.max(0, Math.min(20, brandCatPulse));

  // 3) SKU richness / multi-SKU leverage (0-15)
  let skuLeverage = 6;
  if (skuCount >= 3 || seed.source_kind === 'category_roundup' || seed.source_kind === 'brand_full_line') {
    skuLeverage = 15;
  } else if (skuCount === 2 || contentArchetype === 'dual_sku_pk') {
    skuLeverage = 12;
  } else if (seed.source_kind === 'hotword_trend_cluster' || seed.source_kind === 'action_method' || seed.source_kind === 'external_signal' || seed.source_kind === 'angle_evergreen_blue_ocean') {
    skuLeverage = 10;
  } else if (skuCount === 1) {
    if (primaryBp?.pulse_state === 'cold_no_signal' && !seed.primary_sku?.hot1000_rank && !hwCluster && !seed.search_signal) {
      skuLeverage = 2; // Soft demotion: cold unverified single SKU sinks naturally (NO hard ban!)
    } else if (seed.primary_sku?.has_version_controversy && (primaryBp?.brand_heat_score || 0) >= 40) {
      skuLeverage = 10;
    } else {
      skuLeverage = 8;
    }
  }

  // 4) Supply sweet spot & breakout efficiency (0-15) — v5.0 B3 paid_rate_top5 discount
  let supply = 9;
  let paidRatePenalty = 0;
  const searchProbeVerified = Boolean(seed.search_signal && !seed.search_signal.mismatchQuarantined && !seed.search_signal.header_list_mismatch);
  if (seed.search_signal) {
    if (seed.search_signal.mismatchQuarantined || seed.search_signal.header_list_mismatch) supply = 3;
    else if (seed.search_signal.supply_band === 'sweet_spot') {
      supply = 15;
      const pr = seed.search_signal.paid_rate_top5 !== undefined && seed.search_signal.paid_rate_top5 !== null
        ? Number(seed.search_signal.paid_rate_top5)
        : null;
      if (pr !== null && Number.isFinite(pr)) {
        if (pr >= 0.85) paidRatePenalty = 6;
        else if (pr >= 0.70) paidRatePenalty = 3;
        else if (pr >= 0.55) paidRatePenalty = 1;
        supply = Math.max(4, supply - paidRatePenalty);
      }
    } else if (seed.search_signal.supply_band === 'red_ocean_mid') supply = 10;
    else if (seed.search_signal.supply_band === 'red_ocean_high') supply = 6;
    else supply = 4;
  } else if (seed.source_kind === 'hotword_trend_cluster') {
    supply = (hwCluster?.max_board_note_count || 0) <= 600 ? 13 : 10;
  } else if (seed.source_kind === 'viral_clone_7d' && (seed.viral_bench_ref?.follower_count ?? 999999) <= 5000) {
    supply = 14;
  } else if (seed.source_kind === 'brand_full_line' || seed.source_kind === 'category_roundup') {
    supply = 12;
  }

  // 5) Hook strength & cross-source resonance & dry-goods angle bonus (0-15)
  let hook = 8;
  if (['myth_bust_correction', 'pain_qa_diagnosis', 'curated_rank_list', 'dual_sku_pk'].includes(contentArchetype)) hook += 2;
  if (verticalConfig?.RE_VIRAL_HOOK?.test(`${seed.label || ''} ${seed.query || ''}`)) hook += 2;
  if ((seed.real_comment_questions || []).length > 0) hook += 1;
  if (interactionGoal === 'comment_debate' || interactionGoal === 'save_utility') hook += 1;
  if (seed.source_kind === 'viral_clone_7d' && (seed.viral_bench_ref?.likes || 0) >= 2000) hook += 2;
  if ((seed.matched_angles || []).length > 0) hook += Math.min(3, (seed.matched_angles || []).length * 2);
  hook += Math.min(3, Math.round((crossSource?.resonance_bonus || 0) * 0.5));
  hook = Math.max(0, Math.min(15, hook));

  // 6) Persona fit & organic purity (0-15)
  let purity = 11;
  if (seed.ad_risk_level === 'clean') purity += 3;
  else if (seed.ad_risk_level === 'gray_zone') purity -= 5;
  if (hwCluster?.suspected_ad_wave) purity -= 3;
  if (personaFit?.scoreDelta > 0) purity += Math.min(2, Math.round(personaFit.scoreDelta * 0.25));
  else if (personaFit?.scoreDelta < 0) purity += Math.max(-4, Math.round(personaFit.scoreDelta * 0.5));
  if (boundaryFit?.needsHomeAdaptation) purity -= 3;
  purity = Math.max(0, Math.min(15, purity));

  // Soft cold-single-SKU penalty (keeps it recoverable if it spikes!)
  const isColdUnverifiedSingle = skuCount === 1
    && !hwCluster
    && !seed.search_signal
    && !(seed.source_kind === 'viral_clone_7d')
    && !primaryBp?.boost_window
    && primaryBp?.pulse_state === 'cold_no_signal'
    && !seed.primary_sku?.hot1000_rank;
  const coldPenalty = isColdUnverifiedSingle ? 14 : 0;

  const total = round(Math.max(0, Math.min(100, hotSearch + brandCatPulse + skuLeverage + supply + hook + purity - coldPenalty)), 1);
  return {
    total,
    hot_search: hotSearch,
    brand_category_pulse: brandCatPulse,
    sku_leverage: skuLeverage,
    supply_sweet_spot: supply,
    paid_rate_adjusted_score: supply,
    paid_rate_penalty: paidRatePenalty,
    search_probe_verified: searchProbeVerified,
    hook_interaction: hook,
    persona_purity: purity,
    cold_single_sku_penalty: coldPenalty,
    primary_brand_pulse: primaryBp ? {
      brand: primaryBp.brand,
      tier_label: primaryBp.tier_label,
      pulse_state: primaryBp.pulse_state,
      brand_heat_score: primaryBp.brand_heat_score,
      boost_window: primaryBp.boost_window,
      boost_reasons: primaryBp.boost_reasons,
    } : null,
    category_resonance: catPulse ? {
      category: catPulse.category,
      active: catPulse.category_resonance_active,
      resonance_score: catPulse.resonance_score,
    } : null,
  };
}

/**
 * Dynamic Opportunity Pool Builder + Track-Pooled (5+1+1 & 3+3=6 Keywords) + Anti-Ad/Fraud Pre-Filtered Matcher.
 */
export function buildOpportunityPack({
  cleanedSignals,
  bloggerMemories,
  b50,
  weights,
  weightsV3,
  verticalConfig,
  date,
  sharedSnapshot = null,
  strictTrackPool = false,
  dynamicKeywordPlan = null,
  rollingBenchmarks = [],
  conceptCooldown = null,
  externalSignals = null,
  fuxiRoot = null,
  topicDecisions = null,
  angleBank = null,
  inciIndex = null,
  allowSkip = false,
  minQualityScore = 60,
}) {
  // v5.0: Load read-only Evergreen Dry-Goods Angle Bank & INCI Index when fuxiRoot available
  const resolvedAngleBank = angleBank || (fuxiRoot ? loadAngleBank(fuxiRoot, { onlyVerified: true }) : { records: [] });
  const angleRecords = Array.isArray(resolvedAngleBank?.records) ? resolvedAngleBank.records : [];
  const resolvedInciIndex = inciIndex !== null ? inciIndex : (fuxiRoot ? loadInciIndex(fuxiRoot) : null);
  // Ensure signals are annotated by the 4-dimensional ad/fraud detector + 3-bucket router
  const annotatedSignals = cleanedSignals?.adRiskSummary?.bucketSummary
    ? cleanedSignals
    : annotateSignalsWithAdRisk(cleanedSignals || {});

  const resolvedDynamicPlan = dynamicKeywordPlan || buildDynamicKeywordPlan({
    date,
    bloggerMemories,
    cleanedSignals: annotatedSignals,
    verticalConfig,
    sharedSnapshot,
  });
  const sponsorBudgetRadar = annotatedSignals.sponsorBudgetRadar || [];

  const searchIndex = buildSearchIndex(annotatedSignals.searchProbes || [], verticalConfig);
  const skus = annotatedSignals.skus || [];
  const benchmarks = annotatedSignals.benchmarks || [];
  const competitors = annotatedSignals.competitors || [];
  const hotwords = annotatedSignals.hotwords || [];
  const trackGroups = sharedSnapshot?.track_groups || [];

  // v4.5: Hotword clustering (non-additive), Brand/Category Pulse & Boost Radar, Unified TopicSignal Hub
  const hotwordReport = buildHotwordClusters(hotwords);
  const brandPulse = buildBrandPulse({
    date,
    hotwordClusters: hotwordReport.clusters,
    skus,
    benchmarks,
    rollingBenchmarks,
    competitors,
    sponsorBudgetRadar,
  });
  const signalHub = buildTopicSignalHub({
    date,
    hotwordClusters: hotwordReport.clusters,
    brandPulse,
    benchmarks,
    searchProbes: annotatedSignals.searchProbes || [],
    eligibleActions: annotatedSignals.eligibleActions || [],
    externalSignals,
    fuxiRoot,
  });
  const rollingBenchMeta = {
    today_benchmarks: benchmarks.length,
    rolling_prior_benchmarks: rollingBenchmarks.length,
    used_rolling_fallback: benchmarks.length === 0 && rollingBenchmarks.length > 0,
  };

  const findRelatedBenchmarks = (keywords = [], primarySku = null, seedLabel = '') => {
    const tokens = keywords.map((k) => normalizeZhText(k)).filter((k) => k.length >= 2);
    if (!tokens.length) return [];
    const pool = benchmarks.length > 0 ? benchmarks : rollingBenchmarks;
    return pool
      .filter((b) => b.ad_risk_level !== 'hard_ad_rejected')
      .filter((b) => {
        const hay = normalizeZhText(`${b.title} ${b.sku_anchor} ${b.hot_comment_question}`);
        return tokens.some((t) => hay.includes(t));
      })
      .slice(0, 3)
      .map((b) => ({
        ev_id: b.ev_id,
        title: b.title,
        note_url: b.note_url,
        likes: b.likes,
        slr: b.slr,
        has_real_comments: b.has_real_comments,
        hot_comment_question: b.hot_comment_question,
        inferred_template: b.inferred_template,
        ad_risk_level: b.ad_risk_level || 'clean',
        ref_relation: tagBenchmarkRelation(b, seedLabel || keywords.join(' '), primarySku),
        from_rolling_history: benchmarks.length === 0,
      }));
  };

  const findRelatedCompetitors = (keywords = []) => {
    const tokens = keywords.map((k) => normalizeZhText(k)).filter((k) => k.length >= 2);
    return competitors
      .filter((c) => c.ad_risk_level !== 'hard_ad_rejected')
      .filter((c) => {
        const hay = normalizeZhText(`${c.recent_breakout_title} ${c.replicable_angle}`);
        return tokens.some((t) => hay.includes(t));
      })
      .sort((a, b) => (b.pcqi ?? 0) - (a.pcqi ?? 0) || (b.slr ?? 0) - (a.slr ?? 0))
      .slice(0, 2);
  };

  const rawSeeds = [];

  // Pool V: Direct 7-day proven viral explosions
  const repeatCounts = {};
  for (const b of benchmarks) {
    if (b.ad_risk_level === 'hard_ad_rejected') continue;
    for (const token of ['鬼面膜', 'olive', '黑头', '闭口', '痘印', '护手霜', '身体乳', '素颜霜']) {
      if (b.title.toLowerCase().includes(token)) repeatCounts[token] = (repeatCounts[token] || 0) + 1;
    }
  }
  for (const b of benchmarks.filter((x) => x.traffic_track === 'viral_explosion' || x.likes >= 1800 || x.comments >= 300).slice(0, 28)) {
    const sku = matchSkuForText(`${b.title} ${b.sku_anchor}`, skus);
    const multiHitCount = Math.max(
      1,
      ...Object.entries(repeatCounts).filter(([tok]) => b.title.toLowerCase().includes(tok)).map(([, cnt]) => cnt)
    );
    const shortQ = b.title.replace(/[!！?？。…~🥹🫧💎]/g, '').slice(0, 12);
    const relSearch = (/闭口|毛孔/.test(b.title) ? lookupSearchSignal('收毛孔去闭口', searchIndex, verticalConfig) : null)
      || (sku ? lookupSearchSignal(sku.brand, searchIndex, verticalConfig) : null);
    const risk = pickHigherRisk(
      { ad_risk_level: b.ad_risk_level, ad_risk_score: b.ad_risk_score, ad_risk_reasons: b.ad_risk_reasons, requires_manual_review: b.requires_manual_review, signal_bucket: b.signal_bucket, traffic_source_tag: b.traffic_source_tag },
      relSearch ? { ad_risk_level: relSearch.ad_risk_level, ad_risk_score: relSearch.ad_risk_score, ad_risk_reasons: relSearch.ad_risk_reasons, requires_manual_review: relSearch.requires_manual_review } : null
    );
    rawSeeds.push({
      seed_id: `SEED-V-${b.ev_id}`,
      source_kind: 'viral_clone_7d',
      signal_bucket: b.signal_bucket || (risk.ad_risk_level === 'hard_ad_rejected' ? 'hard_ad_rejected' : 'organic_replicable'),
      traffic_source_tag: b.traffic_source_tag || 'organic',
      query: sku ? `${sku.brand}怎么选` : shortQ,
      label: `${b.signal_bucket === 'commercial_shell_borrow' ? '🧩借壳高互动商单：' : b.signal_bucket === 'amateur_pain_mine' ? '💡素人痛点矿：' : '🔥直接翻拍爆款：'}${b.title.slice(0, 28)}（${b.follower_count ?? '?'}粉/${b.likes}赞/${b.comments}评）`,
      primary_sku: sku,
      search_signal: relSearch,
      viral_bench_ref: { ...b, multiHitCount },
      angle_hint: `已验证爆款结构（${b.traffic_source_tag === 'self_boosted_organic' ? '自投流自然爆款' : b.is_paid_promo ? '含商业推广' : '纯自然'}，SLR=${b.slr}，多号重复命中=${multiHitCount}）${b.has_real_comments ? '｜' + b.hot_comment_question.slice(0, 60) : ''}`,
      real_comment_questions: b.has_real_comments ? [b.hot_comment_question] : [],
      benchmark_refs: [{
        ev_id: b.ev_id, title: b.title, note_url: b.note_url, likes: b.likes, slr: b.slr,
        has_real_comments: b.has_real_comments, hot_comment_question: b.hot_comment_question, inferred_template: b.inferred_template,
        cover_hook_pattern: b.cover_hook_pattern || '',
        signal_bucket: b.signal_bucket || 'organic_replicable',
      }],
      competitor_refs: [],
      evidence_refs: [...new Set([b.ev_id, ...(sku ? [sku.ev_id] : []), ...(relSearch ? [relSearch.ev_id] : [])])],
      ...risk,
    });
  }

  // Mega-traffic competitor winners
  for (const c of competitors.filter((x) => (x.recent_breakout_likes ?? 0) >= 3000 || (x.wcm ?? 0) >= 5).slice(0, 12)) {
    const sku = matchSkuForText(`${c.recent_breakout_title} ${c.replicable_angle}`, skus);
    const relSearch = sku ? lookupSearchSignal(sku.brand, searchIndex, verticalConfig) : null;
    const risk = pickHigherRisk(
      { ad_risk_level: c.ad_risk_level, ad_risk_score: c.ad_risk_score, ad_risk_reasons: c.ad_risk_reasons, requires_manual_review: c.requires_manual_review },
      relSearch ? { ad_risk_level: relSearch.ad_risk_level, ad_risk_score: relSearch.ad_risk_score, ad_risk_reasons: relSearch.ad_risk_reasons, requires_manual_review: relSearch.requires_manual_review } : null
    );
    rawSeeds.push({
      seed_id: `SEED-VC-${c.ev_id}`,
      source_kind: 'viral_clone_7d',
      query: sku ? `${sku.brand}真相` : c.recent_breakout_title.slice(0, 12),
      label: `🔥大流量爆款洗稿：${c.blogger_nickname}「${c.recent_breakout_title.slice(0, 22)}」（赞${c.recent_breakout_likes}/WCM ${c.wcm}）`,
      primary_sku: sku,
      search_signal: relSearch,
      competitor_ref_obj: c,
      angle_hint: `${c.traffic_track}｜${c.replicable_angle}`,
      real_comment_questions: sku?.top_buying_questions ? [sku.top_buying_questions] : [],
      benchmark_refs: [],
      competitor_refs: [{ ev_id: c.ev_id, blogger: c.blogger_nickname, title: c.recent_breakout_title, angle: c.replicable_angle, wcm: c.wcm, slr: c.slr }],
      evidence_refs: [...new Set([c.ev_id, ...(sku ? [sku.ev_id] : [])])],
      ...risk,
    });
  }

  // Pool A: Clean sweet-spot & clean high-value search probes
  for (const p of annotatedSignals.searchProbes || []) {
    if (p.mismatchQuarantined || p.group === 'control') continue;
    if (verticalConfig.bannedDeadQueries.has(p.keyword)) continue;
    if (p.supply_band === 'narrow') continue;
    if (p.supply_band === 'red_ocean_high' && p.search_note_count_30d > 5000) continue;

    const sku = matchSkuForText(p.keyword, skus);
    const relBench = findRelatedBenchmarks([p.keyword, sku?.brand, sku?.category].filter(Boolean));
    const relComp = findRelatedCompetitors([p.keyword, sku?.brand].filter(Boolean));
    const evRefs = [p.ev_id, ...(sku ? [sku.ev_id] : []), ...relBench.map((b) => b.ev_id), ...relComp.map((c) => c.ev_id)];
    rawSeeds.push({
      seed_id: `SEED-A-${p.ev_id}`,
      source_kind: p.supply_band === 'sweet_spot' ? 'huitun_sweet_spot' : 'huitun_red_ocean_sku_slice',
      query: p.keyword,
      label: p.keyword,
      primary_sku: sku,
      search_signal: p,
      angle_hint: p.supply_band === 'sweet_spot'
        ? `实测黄金甜区（n=${p.search_note_count_30d}，Top5中位SLR=${p.top5_median_slr ?? '—'}，投流率=${p.paid_rate_top5 ?? '—'}）`
        : `中红海需叠具体SKU/肤质切口（n=${p.search_note_count_30d}）`,
      real_comment_questions: relBench.filter((b) => b.has_real_comments).map((b) => b.hot_comment_question),
      benchmark_refs: relBench,
      competitor_refs: relComp.map((c) => ({ ev_id: c.ev_id, blogger: c.blogger_nickname, title: c.recent_breakout_title, angle: c.replicable_angle, wcm: c.wcm, slr: c.slr })),
      evidence_refs: [...new Set(evRefs)],
      ad_risk_level: p.ad_risk_level || 'clean',
      ad_risk_score: p.ad_risk_score || 0,
      ad_risk_reasons: p.ad_risk_reasons || [],
      requires_manual_review: Boolean(p.requires_manual_review),
    });
  }

  // Pool B: Verified SKU painpoints & version/authenticity controversies
  for (const s of skus) {
    if (s.evidence_tier !== 'verified_real') continue;
    const baseQuery = `${s.brand}${s.product_name.replace(/（.*?）|\(.*?\)/g, '').slice(0, 6)}`;
    const searchSig = lookupSearchSignal(baseQuery, searchIndex, verticalConfig)
      || lookupSearchSignal(s.brand, searchIndex, verticalConfig)
      || null;
    const relBench = findRelatedBenchmarks([s.brand, s.product_name.slice(0, 4), s.category]);
    const relComp = findRelatedCompetitors([s.brand, s.category]);
    const evRefs = [s.ev_id, ...(searchSig ? [searchSig.ev_id] : []), ...relBench.map((b) => b.ev_id), ...relComp.map((c) => c.ev_id)];
    const risk = searchSig
      ? { ad_risk_level: searchSig.ad_risk_level || 'clean', ad_risk_score: searchSig.ad_risk_score || 0, ad_risk_reasons: searchSig.ad_risk_reasons || [], requires_manual_review: Boolean(searchSig.requires_manual_review) }
      : { ad_risk_level: 'clean', ad_risk_score: 0, ad_risk_reasons: [], requires_manual_review: false };
    rawSeeds.push({
      seed_id: `SEED-B-${s.sku_id}`,
      source_kind: s.has_version_controversy ? 'sku_controversy' : 'sku_verified_painpoint',
      query: s.has_version_controversy ? `${s.brand}新旧版对比` : `${s.brand}${s.category}实测`,
      label: `${s.brand} ${s.product_name}${s.has_version_controversy ? ' · 版本/真假争议' : ' · 实采痛点'}`,
      primary_sku: s,
      search_signal: searchSig,
      angle_hint: s.has_version_controversy ? s.version_change_or_promo : s.top_pain_points.slice(0, 120),
      real_comment_questions: [
        ...(s.top_buying_questions ? [s.top_buying_questions] : []),
        ...relBench.filter((b) => b.has_real_comments).map((b) => b.hot_comment_question),
      ],
      benchmark_refs: relBench,
      competitor_refs: relComp.map((c) => ({ ev_id: c.ev_id, blogger: c.blogger_nickname, title: c.recent_breakout_title, angle: c.replicable_angle, wcm: c.wcm, slr: c.slr })),
      evidence_refs: [...new Set(evRefs)],
      ...risk,
    });
  }

  // Pool C: High-SLR real Huitun comment question clusters
  for (const b of benchmarks.filter((x) => x.has_real_comments).slice(0, 20)) {
    const sku = matchSkuForText(`${b.title} ${b.sku_anchor}`, skus);
    const shortQ = b.title.replace(/[!！?？。…~]/g, '').slice(0, 12);
    const relSearch = lookupSearchSignal(shortQ, searchIndex, verticalConfig)
      || (sku ? lookupSearchSignal(sku.brand, searchIndex, verticalConfig) : null)
      || (/闭口|毛孔/.test(b.title) ? lookupSearchSignal('收毛孔去闭口', searchIndex, verticalConfig) : null)
      || (/黑头/.test(b.title) ? lookupSearchSignal('去黑头闭口', searchIndex, verticalConfig) : null);
    const evRefs = [b.ev_id, ...(sku ? [sku.ev_id] : []), ...(relSearch ? [relSearch.ev_id] : [])];
    const risk = {
      ad_risk_level: b.ad_risk_level || 'clean',
      ad_risk_score: b.ad_risk_score || 0,
      ad_risk_reasons: b.ad_risk_reasons || [],
      requires_manual_review: Boolean(b.requires_manual_review),
    };
    rawSeeds.push({
      seed_id: `SEED-C-${b.ev_id}`,
      source_kind: 'benchmark_real_comment',
      query: sku ? `${sku.brand}怎么选` : shortQ.slice(0, 10),
      label: `高藏评论问句：${b.title.slice(0, 24)}（赞${b.likes}/SLR ${b.slr}）`,
      primary_sku: sku,
      search_signal: relSearch,
      angle_hint: b.hot_comment_question,
      real_comment_questions: [b.hot_comment_question],
      benchmark_refs: [{
        ev_id: b.ev_id, title: b.title, note_url: b.note_url, likes: b.likes, slr: b.slr,
        has_real_comments: true, hot_comment_question: b.hot_comment_question, inferred_template: b.inferred_template,
      }],
      competitor_refs: [],
      evidence_refs: [...new Set(evRefs)],
      ...risk,
    });
  }

  // Pool D: Clean high-WCM + high-SLR competitor breakout angles
  for (const c of competitors.filter((x) => (x.wcm ?? 0) >= 2.0 && (x.slr ?? 0) >= 0.55).slice(0, 16)) {
    const sku = matchSkuForText(`${c.recent_breakout_title} ${c.replicable_angle}`, skus);
    const evRefs = [c.ev_id, ...(sku ? [sku.ev_id] : [])];
    rawSeeds.push({
      seed_id: `SEED-D-${c.ev_id}`,
      source_kind: 'competitor_breakout',
      query: sku ? `${sku.brand}搭配怎么选` : c.recent_breakout_title.slice(0, 10),
      label: `竞品高藏跑赢：${c.blogger_nickname}「${c.recent_breakout_title.slice(0, 20)}」`,
      primary_sku: sku,
      search_signal: sku ? lookupSearchSignal(sku.brand, searchIndex, verticalConfig) : null,
      angle_hint: c.replicable_angle,
      real_comment_questions: sku?.top_buying_questions ? [sku.top_buying_questions] : [],
      benchmark_refs: [],
      competitor_refs: [{ ev_id: c.ev_id, blogger: c.blogger_nickname, title: c.recent_breakout_title, angle: c.replicable_angle, wcm: c.wcm, slr: c.slr }],
      evidence_refs: [...new Set(evRefs)],
      ad_risk_level: c.ad_risk_level || 'clean',
      ad_risk_score: c.ad_risk_score || 0,
      ad_risk_reasons: c.ad_risk_reasons || [],
      requires_manual_review: Boolean(c.requires_manual_review),
    });
  }

  // Pool E: Verified skincare actions/methods/habits (only when projected from Library 1B)
  const eligibleActions = annotatedSignals.eligibleActions || [];
  for (const act of eligibleActions) {
    if (act.compliance_risk === 'high_medical_block') continue;
    let companionSku = null;
    if (act.sku_binding_mode !== 'standalone_only' && Array.isArray(act.companion_categories) && act.companion_categories.length > 0) {
      companionSku = skus.find((s) =>
        s.evidence_tier === 'verified_real' &&
        act.companion_categories.includes(s.category) &&
        !(act.involves_acid_or_exfoliation === false && /酸/.test(`${s.brand}${s.product_name}`))
      ) || null;
    }
    const relBench = findRelatedBenchmarks([act.canonical_name, ...(act.aliases || []).slice(0, 2)]);
    rawSeeds.push({
      seed_id: `SEED-ACT-${act.action_id}`,
      source_kind: 'action_method',
      query: (act.search_queries && act.search_queries[0]) || act.canonical_name,
      label: `动作/方法题：${act.canonical_name}${act.recommended_stance_bias === 'myth_bust_preferred' ? '（避坑纠错）' : ''}`,
      primary_sku: companionSku,
      search_signal: lookupSearchSignal((act.search_queries && act.search_queries[0]) || act.canonical_name, searchIndex, verticalConfig),
      angle_hint: (act.verified_misconceptions || []).join(' / ') || act.compliance_guardrail || '',
      real_comment_questions: [
        ...(act.real_reader_questions || []),
        ...relBench.filter((b) => b.has_real_comments).map((b) => b.hot_comment_question),
      ],
      benchmark_refs: relBench.length ? relBench : (act.top_benchmark_refs || []).slice(0, 2),
      competitor_refs: [],
      evidence_refs: [...new Set([`EV-ACT-${act.action_id}`, ...(companionSku ? [companionSku.ev_id] : []), ...relBench.map((b) => b.ev_id)])],
      visual_demo_mode: act.visual_demo_mode || 'pure_chart_text_ok',
      involves_acid_or_exfoliation: Boolean(act.involves_acid_or_exfoliation),
      ad_risk_level: 'clean',
      ad_risk_score: 0,
      ad_risk_reasons: [],
      requires_manual_review: false,
    });
  }

  // Pool H (v4.5): Cleaned, non-additive Huitun hotword concept clusters (directly emits trend/method/multi-SKU seeds!)
  for (const hc of hotwordReport.clusters.slice(0, 18)) {
    const assembled = assembleMultiSkus({
      skus,
      brandPulse,
      categories: hc.companion_categories || [],
      brandHint: hc.brand_hint || '',
      mechanismDomains: hc.mechanism_domains || [],
      strictMechanism: Boolean(hc.strict_mechanism),
      requiresOilTexture: Boolean(hc.requires_oil_texture),
      sameBrandMode: false,
      maxCount: 4,
    });
    // If a hotword cluster names a specific brand not in catalog (e.g. YSL), never substitute an unrelated brand!
    const primarySku = hc.brand_hint
      ? (assembled.find((s) => normalizeBrandAlias(s.brand) === normalizeBrandAlias(hc.brand_hint)) || null)
      : (assembled[0] || null);
    const secondaryPrebound = (hc.brand_hint && !primarySku)
      ? []
      : assembled
          .filter((s) => !primarySku || s.sku_id !== primarySku.sku_id)
          .slice(0, 3)
          .map((s) => ({
            sku_id: s.sku_id,
            name: `${s.brand} ${s.product_name}`,
            role: primarySku?.price_tier && s.price_tier && primarySku.price_tier !== s.price_tier ? 'price_alternative' : 'direct_competitor',
          }));
    const relBench = findRelatedBenchmarks(
      [hc.canonical_keyword, hc.brand_hint, ...(hc.members || []).slice(0, 2).map((m) => m.repaired_keyword)].filter(Boolean),
      primarySku,
      hc.canonical_keyword
    );
    const relSearch = lookupSearchSignal(hc.query_hint, searchIndex, verticalConfig)
      || lookupSearchSignal(hc.canonical_keyword, searchIndex, verticalConfig);
    const softWarnings = [];
    if (hc.suspected_ad_wave) softWarnings.push('HOTWORD_AD_WAVE_SUSPECTED:热词涨幅高且护肤占比极高，疑似品牌集中推词');
    if (primarySku && brandPulse.byBrand?.[normalizeBrandAlias(primarySku.brand)]?.soft_ad_caution) {
      softWarnings.push(...(brandPulse.byBrand[normalizeBrandAlias(primarySku.brand)].soft_warnings || []));
    }
    rawSeeds.push({
      seed_id: `SEED-H-${hc.cluster_id}`,
      source_kind: 'hotword_trend_cluster',
      query: hc.query_hint || `${hc.canonical_keyword}怎么选`,
      label: `热词簇：${hc.canonical_keyword}（最高热=${hc.max_heat}/涨幅=${hc.max_delta_pct}%/子词=${hc.distinct_member_count}）`,
      primary_sku: primarySku,
      prebound_secondary_skus: secondaryPrebound,
      hotword_cluster_ref: hc,
      search_signal: relSearch,
      angle_hint: `${hc.image_text_note ? `${hc.image_text_note}｜` : ''}非求和热词簇评分=${hc.cluster_score}（主词=${hc.canonical_keyword}，成员=${hc.members.map((m) => m.raw_keyword).slice(0, 4).join('/')}）`,
      real_comment_questions: relBench.filter((b) => b.has_real_comments).map((b) => b.hot_comment_question),
      benchmark_refs: relBench,
      competitor_refs: [],
      evidence_refs: [...new Set([...(hc.evidence_refs || []), ...(primarySku ? [primarySku.ev_id] : []), ...relBench.filter((b) => !b.from_rolling_history).map((b) => b.ev_id)])],
      ad_risk_level: hc.suspected_ad_wave ? 'gray_zone' : 'clean',
      ad_risk_score: hc.suspected_ad_wave ? 55 : 0,
      ad_risk_reasons: hc.suspected_ad_wave ? [{ rule_id: 'HW-AD-WAVE', detail: '品牌单推热词涨幅>=80%且护肤占比>=90%' }] : [],
      requires_manual_review: Boolean(hc.suspected_ad_wave),
      soft_warnings: softWarnings,
    });
  }

  // Pool M1 (v4.5): Big evergreen / rising brand full-line guides ("适乐肤全线一篇讲清")
  for (const bp of brandPulse.brands.filter((b) => (b.tier_label === 'big_evergreen' || b.boost_window || b.pulse_state === 'rising') && b.verified_sku_count >= 2).slice(0, 12)) {
    const brandSkus = assembleMultiSkus({
      skus,
      brandPulse,
      brandHint: bp.brand,
      sameBrandMode: true,
      maxCount: 5,
    });
    if (brandSkus.length < 2) continue;
    const primarySku = brandSkus[0];
    const secSkus = brandSkus.slice(1, 4).map((s) => ({ sku_id: s.sku_id, name: `${s.brand} ${s.product_name}`, role: 'direct_competitor' }));
    const relBench = findRelatedBenchmarks([bp.brand, primarySku.category], primarySku, `${bp.brand}全线盘点`);
    const relSearch = lookupSearchSignal(`${bp.brand}怎么选`, searchIndex, verticalConfig) || lookupSearchSignal(bp.brand, searchIndex, verticalConfig);
    rawSeeds.push({
      seed_id: `SEED-M-BRAND-${normalizeZhText(bp.brand)}`,
      source_kind: 'brand_full_line',
      query: `${bp.brand}全线怎么选`,
      label: `大牌全线盘点：${bp.brand}${brandSkus.length}款热门单品对比选型`,
      primary_sku: primarySku,
      prebound_secondary_skus: secSkus,
      search_signal: relSearch,
      angle_hint: `品牌势能=${bp.brand_heat_score}（${bp.tier_label}/${bp.pulse_state}），${brandSkus.length}款多SKU对比降低广告感并通吃品牌搜索`,
      real_comment_questions: brandSkus.map((s) => s.top_buying_questions).filter(Boolean).slice(0, 2),
      benchmark_refs: relBench,
      competitor_refs: [],
      evidence_refs: [...new Set([...brandSkus.slice(0, 3).map((s) => s.ev_id), ...(bp.evidence_refs || []).slice(0, 3)])],
      ad_risk_level: null, // B2: force unified evaluateAdAndFraudRisk
      ad_risk_score: 0,
      ad_risk_reasons: [],
      requires_manual_review: false,
      soft_warnings: bp.soft_warnings || [],
      _brand_ad_wave: Boolean(bp.hotword_ad_wave),
    });
  }

  // Pool M2 (v4.5): Category resonance multi-SKU roundups (3-4 distinct hot brands)
  for (const cat of brandPulse.categories.filter((c) => c.category_resonance_active && c.category !== '其他护肤').slice(0, 8)) {
    const catSkus = assembleMultiSkus({
      skus,
      brandPulse,
      categories: [cat.category],
      sameBrandMode: false,
      maxCount: 4,
    });
    if (catSkus.length < 3) continue;
    const primarySku = catSkus[0];
    const secSkus = catSkus.slice(1, 4).map((s) => ({
      sku_id: s.sku_id,
      name: `${s.brand} ${s.product_name}`,
      role: primarySku.price_tier !== s.price_tier ? 'price_alternative' : 'direct_competitor',
    }));
    const relBench = findRelatedBenchmarks([cat.category, ...cat.hotword_clusters.map((h) => h.canonical_keyword).slice(0, 2)], primarySku, `${cat.category}横评`);
    rawSeeds.push({
      seed_id: `SEED-M-CAT-${normalizeZhText(cat.category)}`,
      source_kind: 'category_roundup',
      query: `秋冬${cat.category.replace('/', '')}横评怎么选`,
      label: `品类共震横评：${cat.category}（${catSkus.map((s) => s.brand).join('/')}）`,
      primary_sku: primarySku,
      prebound_secondary_skus: secSkus,
      search_signal: null,
      angle_hint: `品类共震分=${cat.resonance_score}，上升品牌=${cat.rising_or_boost_brands.map((b) => b.brand).join('/') || '—'}，热词簇=${cat.hotword_clusters.map((h) => h.canonical_keyword).join('/') || '—'}`,
      real_comment_questions: catSkus.map((s) => s.top_buying_questions).filter(Boolean).slice(0, 2),
      benchmark_refs: relBench,
      competitor_refs: [],
      evidence_refs: [...new Set(catSkus.slice(0, 3).map((s) => s.ev_id))],
      ad_risk_level: null, // B2: force unified evaluateAdAndFraudRisk
      ad_risk_score: 0,
      ad_risk_reasons: [],
      requires_manual_review: false,
      soft_warnings: [],
    });
  }

  // Pool W (v4.5): Brand Boost-Window detector (proxy for short-term organic/paid lift — non-blocking!)
  for (const bp of brandPulse.brands.filter((b) => b.boost_window).slice(0, 8)) {
    const brandSkus = assembleMultiSkus({
      skus,
      brandPulse,
      brandHint: bp.brand,
      sameBrandMode: true,
      maxCount: 3,
    });
    const primarySku = brandSkus[0] || null;
    const cat = primarySku?.category || bp.categories?.[0] || '';
    // Only attach peer comparison SKUs when the boosted brand itself has a verified primary SKU in catalog;
    // NEVER bind unrelated brands under the boosted brand's name!
    const peerSkus = (primarySku && cat)
      ? assembleMultiSkus({ skus, brandPulse, categories: [cat], brandHint: bp.brand, excludeSkuIds: new Set([primarySku.sku_id]), maxCount: 2 })
      : [];
    const relBench = findRelatedBenchmarks([bp.brand, ...bp.categories], primarySku, bp.brand);
    const evRefs = [...new Set([...(bp.evidence_refs || []).slice(0, 3), ...(primarySku ? [primarySku.ev_id] : []), ...relBench.filter((b) => !b.from_rolling_history).map((b) => b.ev_id)])];
    if (!evRefs.length) continue;
    rawSeeds.push({
      seed_id: `SEED-W-${normalizeZhText(bp.brand)}`,
      source_kind: 'brand_boost_window',
      query: `${bp.brand}${cat ? cat.replace('/', '') : '热门品'}值不值`,
      label: `推流窗口探测：${bp.brand}（boost=${bp.boost_score}分｜${bp.boost_reasons[0] || '近期多号起量'}）`,
      primary_sku: primarySku,
      prebound_secondary_skus: peerSkus.map((s) => ({ sku_id: s.sku_id, name: `${s.brand} ${s.product_name}`, role: 'direct_competitor' })),
      search_signal: lookupSearchSignal(bp.brand, searchIndex, verticalConfig),
      angle_hint: `阶段性推流/热度窗口：${bp.boost_reasons.join('；')}（建议用对比/祛魅角度切入，发布后验证曝光跃迁）`,
      real_comment_questions: relBench.filter((b) => b.has_real_comments).map((b) => b.hot_comment_question),
      benchmark_refs: relBench,
      competitor_refs: [],
      evidence_refs: evRefs,
      ad_risk_level: null, // B2: force unified evaluateAdAndFraudRisk
      ad_risk_score: 0,
      ad_risk_reasons: [],
      requires_manual_review: false,
      soft_warnings: [...(bp.soft_warnings || []), 'BOOST_WINDOW_PROXY:基于灰豚外部突变探测，非100%确认品牌自投，建议运营复核'],
      _brand_ad_wave: Boolean(bp.hotword_ad_wave),
    });
  }

  // Pool X (v5.0 B4): External signals (YT/XHS evergreen, TrendRadar breaking) — no 16-char clip & no forced unrelated SKU
  for (const ext of signalHub.externalSignals || []) {
    const rawQueryCandidate = String(ext.raw_meta?.keyword_or_title || ext.raw_meta?.query || ext.keyword_or_title || '')
      .replace(/（[^）]*赞[^）]*）|\([^)]*赞[^)]*\)/g, '')
      .trim();
    const cleanExtQuery = rawQueryCandidate.slice(0, 28).trim() || ext.keyword_or_title.slice(0, 28).trim();
    const hasExplicitBrand = Array.isArray(ext.brands) && ext.brands.length > 0;
    const extBrandSkus = hasExplicitBrand
      ? skus.filter((s) => ext.brands.includes(normalizeBrandAlias(s.brand)) && s.evidence_tier === 'verified_real')
      : [];
    const primarySku = hasExplicitBrand ? (extBrandSkus[0] || null) : null;
    const peerSkus = primarySku
      ? assembleMultiSkus({
          skus,
          brandPulse,
          categories: primarySku.category && primarySku.category !== '其他护肤' ? [primarySku.category] : [],
          excludeSkuIds: new Set([primarySku.sku_id]),
          maxCount: 2,
        })
      : [];
    const extSearchSig = lookupSearchSignal(cleanExtQuery, searchIndex, verticalConfig)
      || (hasExplicitBrand ? lookupSearchSignal(ext.brands[0], searchIndex, verticalConfig) : null);
    rawSeeds.push({
      seed_id: `SEED-X-${ext.signal_id}`,
      source_kind: 'external_signal',
      external_signal_ref: ext,
      query: cleanExtQuery,
      label: `[${ext.source_layer}] ${ext.keyword_or_title.slice(0, 40)}`,
      primary_sku: primarySku,
      prebound_secondary_skus: peerSkus.slice(0, 2).map((s) => ({ sku_id: s.sku_id, name: `${s.brand} ${s.product_name}`, role: 'direct_competitor' })),
      search_signal: extSearchSig,
      angle_hint: ext.summary || ext.keyword_or_title,
      real_comment_questions: ext.raw_meta?.comment_insight ? [ext.raw_meta.comment_insight] : [],
      benchmark_refs: ext.url ? [{ ev_id: ext.signal_id, title: ext.keyword_or_title, note_url: ext.url, likes: ext.heat_raw, slr: null, has_real_comments: false, hot_comment_question: '', inferred_template: '', ad_risk_level: ext.ad_risk_level || 'clean', ref_relation: 'same_topic_or_sku' }] : [],
      competitor_refs: [],
      evidence_refs: [...new Set([ext.signal_id, ...(ext.evidence_refs || []), ...(primarySku ? [primarySku.ev_id] : [])])],
      ad_risk_level: ext.ad_risk_level === 'hard_ad_rejected' || ext.ad_risk_level === 'gray_zone' ? ext.ad_risk_level : null, // B2: unify risk evaluation
      ad_risk_score: ext.ad_risk_level === 'gray_zone' ? 50 : 0,
      ad_risk_reasons: [],
      requires_manual_review: ext.ad_risk_level === 'gray_zone',
      soft_warnings: ext.compliance_notes ? [ext.compliance_notes] : [],
    });
  }

  // Pool A (v5.0): Independent evergreen dry-goods × verified blue-ocean search probes not covered by hotword clusters
  const existingHwNorms = new Set(hotwordReport.clusters.map((h) => normalizeZhText(h.canonical_keyword)));
  for (const brick of angleRecords) {
    if (brick.status !== 'verified') continue;
    const originNorm = normalizeZhText(brick.source_ref?.title_origin || '');
    const brickTerms = [
      ...(brick.concept_keys || []),
      ...(brick.logic_pillars || []),
      brick.source_ref?.title_origin || '',
    ].join(' ');
    const matchedProbe = (annotatedSignals.searchProbes || []).find((p) => {
      if (p.mismatchQuarantined || p.header_list_mismatch || p.group === 'control') return false;
      if (p.supply_band !== 'sweet_spot') return false;
      if (existingHwNorms.has(normalizeZhText(p.keyword))) return false;
      const hit = matchAnglesForSeed({ text: p.keyword, angleRecords: [brick], maxMatches: 1, minScore: 2.5 });
      return hit.length > 0 || (originNorm.length >= 4 && normalizeZhText(p.keyword).includes(originNorm.slice(0, 4)));
    });
    if (!matchedProbe) continue;
    const matchedSku = matchSkuForText(`${matchedProbe.keyword} ${brickTerms}`, skus);
    rawSeeds.push({
      seed_id: `SEED-A-DRY-${brick.angle_id}`,
      source_kind: 'angle_evergreen_blue_ocean',
      query: matchedProbe.keyword,
      label: `常青干货×蓝海：${matchedProbe.keyword}（${brick.source_ref?.title_origin?.slice(0, 22) || brick.angle_id}）`,
      primary_sku: matchedSku || null,
      prebound_secondary_skus: [],
      search_signal: matchedProbe,
      angle_hint: `${brick.core_thesis}｜支柱：${(brick.logic_pillars || []).slice(0, 3).join('/')}`,
      real_comment_questions: (brick.reader_questions || []).slice(0, 2),
      benchmark_refs: brick.source_ref?.url ? [{ ev_id: brick.angle_id, title: brick.source_ref.title_origin, note_url: brick.source_ref.url, likes: null, slr: null, has_real_comments: false, hot_comment_question: '', inferred_template: '', ad_risk_level: 'clean', ref_relation: 'same_topic_or_sku' }] : [],
      competitor_refs: [],
      evidence_refs: [...new Set([brick.angle_id, matchedProbe.ev_id, ...(matchedSku ? [matchedSku.ev_id] : [])])],
      ad_risk_level: null,
      ad_risk_score: 0,
      ad_risk_reasons: [],
      requires_manual_review: false,
      soft_warnings: brick.fact_check_required ? ['FACT_CHECK_REQUIRED:含新版配方/浓度/法规断言，发布前须INCI/最新实测复核'] : [],
      _prematched_angles: [{
        angle_id: brick.angle_id,
        source_layer: brick.source_layer,
        source_title: brick.source_ref?.title_origin || '',
        author: brick.source_ref?.author || '',
        proven_metric: brick.proven_metric || '',
        core_thesis: brick.core_thesis,
        logic_pillars: brick.logic_pillars || [],
        reader_questions: brick.reader_questions || [],
        fact_check_required: Boolean(brick.fact_check_required),
        match_score: 10,
      }],
    });
  }

  // Enrich every seed with matching angle-bank bricks + run unified ad/fraud risk (v5.0 B2)
  const seeds = [];
  const rejectedSeeds = [];
  for (const rawSeed of rawSeeds) {
    // Attach matched evergreen dry-goods bricks (enhancement-first, avoids duplicate slot takeover)
    const matchedAngles = rawSeed._prematched_angles?.length
      ? rawSeed._prematched_angles
      : matchAnglesForSeed({
          text: `${rawSeed.label || ''} ${rawSeed.query || ''} ${rawSeed.angle_hint || ''} ${rawSeed.primary_sku?.category || ''} ${rawSeed.primary_sku?.product_name || ''}`,
          mechanismDomains: rawSeed.hotword_cluster_ref?.mechanism_domains || inferMechanismDomains(`${rawSeed.label || ''} ${rawSeed.query || ''}`),
          angleRecords,
          maxMatches: 2,
        });
    rawSeed.matched_angles = matchedAngles;
    if (matchedAngles.length > 0) {
      rawSeed.evidence_refs = [...new Set([...(rawSeed.evidence_refs || []), ...matchedAngles.map((a) => a.angle_id)])];
      if (!rawSeed.real_comment_questions?.length) {
        rawSeed.real_comment_questions = matchedAngles.flatMap((a) => a.reader_questions || []).slice(0, 2);
      }
    }

    // B2: Unified ad/fraud risk evaluation across ALL pools — never trust hardcoded 'clean'
    const evalItem = {
      ...rawSeed,
      title: rawSeed.label || '',
      keyword: rawSeed.query || '',
      brand_names: rawSeed.primary_sku?.brand || '',
    };
    const evaluated = evaluateAdAndFraudRisk(evalItem, { skus });
    const brandName = rawSeed.primary_sku?.brand ? normalizeBrandAlias(rawSeed.primary_sku.brand) : '';
    const brandAdWave = Boolean(rawSeed._brand_ad_wave || (brandName && brandPulse.byBrand?.[brandName]?.hotword_ad_wave));
    const explicitRisk = rawSeed.ad_risk_level
      ? {
          ad_risk_level: rawSeed.ad_risk_level,
          ad_risk_score: rawSeed.ad_risk_score || 0,
          ad_risk_reasons: rawSeed.ad_risk_reasons || [],
          requires_manual_review: Boolean(rawSeed.requires_manual_review),
        }
      : null;
    let seedRisk = explicitRisk ? pickHigherRisk(explicitRisk, evaluated) : evaluated;
    if (brandAdWave && seedRisk.ad_risk_level === 'clean') {
      seedRisk = {
        ad_risk_level: 'gray_zone',
        ad_risk_score: Math.max(seedRisk.ad_risk_score || 0, 52),
        ad_risk_reasons: [...(seedRisk.ad_risk_reasons || []), { rule_id: 'HW-BRAND-AD-WAVE', detail: `关联品牌(${brandName})命中热词榜集中推词疑似标记` }],
        requires_manual_review: true,
      };
    }

    if (seedRisk.ad_risk_level === 'hard_ad_rejected') {
      rejectedSeeds.push({
        seed_id: rawSeed.seed_id,
        label: rawSeed.label,
        query: rawSeed.query,
        evidence_refs: rawSeed.evidence_refs || [],
        ...seedRisk,
      });
      continue;
    }

    const seedText = `${rawSeed.label} ${rawSeed.query} ${rawSeed.angle_hint || ''} ${rawSeed.primary_sku?.brand || ''} ${rawSeed.primary_sku?.product_name || ''} ${rawSeed.primary_sku?.category || ''}`;
    const hookMeta = rawSeed.viral_bench_ref?.hook_meta
      || rawSeed.competitor_ref_obj?.hook_meta
      || rawSeed.benchmark_refs?.[0]?.hook_meta
      || classifyHookTransferability({
        title: rawSeed.viral_bench_ref?.title || rawSeed.competitor_ref_obj?.recent_breakout_title || rawSeed.label,
        hot_comment_question: rawSeed.real_comment_questions?.[0] || '',
        replicable_angle: rawSeed.angle_hint || '',
      });

    // Strict L0 noise quarantine (4 = A)
    if (hookMeta?.tier === 'L0_NOISE' || hookMeta?.is_noise) {
      rejectedSeeds.push({
        seed_id: rawSeed.seed_id,
        label: rawSeed.label,
        query: rawSeed.query,
        evidence_refs: rawSeed.evidence_refs || [],
        ad_risk_level: 'hard_ad_rejected',
        ad_risk_score: 100,
        ad_risk_reasons: [hookMeta.noise_reason || 'L0_NOISE'],
        requires_manual_review: false,
      });
      continue;
    }

    // Strict L2 mechanism compatibility between viral/competitor hook and auto-bound SKU (4 = A)
    let boundSku = rawSeed.primary_sku;
    let boundEvRefs = [...(rawSeed.evidence_refs || [])];
    if (boundSku && (rawSeed.source_kind === 'viral_clone_7d' || rawSeed.source_kind === 'benchmark_real_comment' || rawSeed.source_kind === 'competitor_breakout')) {
      const compat = evaluateHookSubjectCompatibility(hookMeta, boundSku, {
        contentArchetype: '',
        hasVersionControversy: Boolean(boundSku.has_version_controversy),
      });
      if (!compat.compatible && hookMeta.tier === 'L2_MECHANISM_BOUND') {
        boundEvRefs = boundEvRefs.filter((r) => r !== boundSku.ev_id);
        boundSku = null;
      }
    }

    const trackIds = inferSeedTrackIds(seedText, trackGroups);
    const signalBucket = rawSeed.signal_bucket
      || rawSeed.viral_bench_ref?.signal_bucket
      || (seedRisk.ad_risk_level === 'hard_ad_rejected' ? 'hard_ad_rejected' : 'organic_replicable');
    const ctrTriggerType = inferCtrTriggerType({ ...rawSeed, signal_bucket: signalBucket });
    seeds.push({
      ...rawSeed,
      primary_sku: boundSku,
      evidence_refs: boundEvRefs,
      hook_meta: hookMeta,
      ...seedRisk,
      signal_bucket: signalBucket,
      traffic_source_tag: rawSeed.traffic_source_tag || rawSeed.viral_bench_ref?.traffic_source_tag || 'organic',
      ctr_trigger_type: ctrTriggerType,
      track_ids: trackIds,
    });
  }

  // Build track pool summary (`perTrackPool`)
  const perTrackPool = {};
  const knownTrackIds = new Set([
    ...trackGroups.map((g) => g.track_id),
    ...bloggerMemories.map((m) => m.track_id).filter(Boolean),
    ...seeds.flatMap((s) => s.track_ids),
  ]);
  for (const tid of knownTrackIds) {
    const tg = trackGroups.find((g) => g.track_id === tid) || null;
    const trackSeeds = seeds.filter((s) => s.track_ids.includes(tid));
    perTrackPool[tid] = {
      track_id: tid,
      name: tg?.name || tid,
      group_public_keywords: tg?.group_public_keywords || [],
      total_seeds: trackSeeds.length,
      clean_seeds: trackSeeds.filter((s) => s.ad_risk_level === 'clean').length,
      gray_zone_seeds: trackSeeds.filter((s) => s.ad_risk_level === 'gray_zone').length,
      bloggers: bloggerMemories.filter((m) => m.track_id === tid).map((m) => m.blogger_id),
      top_seed_ids: trackSeeds.slice(0, 10).map((s) => s.seed_id),
    };
  }

  // Personalize & rank Top 14 opportunities per active blogger using v4.5 traffic-momentum scoring,
  // pre-ranking gray_zone QA gate, 3-slot diversity quotas, cross-blogger concept dedupe, and full provenance trace.
  const perBlogger = {};
  const perBloggerDecisions = {};
  const grayZoneQueue = [];
  const seenGraySeedIds = new Set();
  const usedGlobalTopSeeds = new Set();
  const usedGlobalTopConcepts = new Set();
  const usedGlobalTopPrimarySkus = new Set();
  const seedLedgerMap = new Map();
  const dryGoodsGapsMap = new Map();

  for (const s of seeds) {
    seedLedgerMap.set(s.seed_id, {
      seed_id: s.seed_id,
      source_kind: s.source_kind,
      query: s.query,
      label: s.label,
      primary_sku: s.primary_sku ? `${s.primary_sku.brand} ${s.primary_sku.product_name}` : null,
      ad_risk_level: s.ad_risk_level || 'clean',
      ad_risk_score: s.ad_risk_score || 0,
      soft_warnings: s.soft_warnings || [],
      evidence_refs: s.evidence_refs || [],
      decisions_by_blogger: {},
    });
  }

  for (const mem of bloggerMemories) {
    const p = mem.profile;
    const pubKws = Array.isArray(mem.group_public_keywords)
      ? mem.group_public_keywords
      : (Array.isArray(p.group_public_keywords) ? p.group_public_keywords : []);
    const uniqKws = Array.isArray(mem.account_unique_keywords)
      ? mem.account_unique_keywords
      : (Array.isArray(p.account_unique_keywords) ? p.account_unique_keywords : []);
    const effKws = Array.isArray(mem.effective_keywords)
      ? mem.effective_keywords
      : (Array.isArray(p.effective_keywords) ? p.effective_keywords : (p.source_meta?.monitor_keywords || []));
    const dynKws = resolvedDynamicPlan?.perBlogger?.[mem.blogger_id]?.dynamic_positioning_keywords || [];
    const capsule = mem.positioning_capsule || { avoid_acid: false, price_tier_focus: 'all', no_face: false, skin_capabilities: [] };
    const bBenchNames = (mem.benchmark_accounts || [])
      .map((b) => normalizeZhText(typeof b === 'string' ? b : (b.nickname || b.handle || '')))
      .filter(Boolean);

    const scoredForBlogger = [];
    const cooledFallback = [];
    const bloggerGrayReview = [];
    const skippedLowQuality = [];
    const skuById = new Map(skus.map((x) => [x.sku_id, x]));

    for (const seed of seeds) {
      const ledger = seedLedgerMap.get(seed.seed_id);
      const textBlob = `${seed.label} ${seed.query} ${seed.angle_hint} ${seed.primary_sku?.brand || ''} ${seed.primary_sku?.product_name || ''} ${seed.primary_sku?.category || ''} ${(seed.real_comment_questions || []).join(' ')}`;
      const nt = normalizeZhText(textBlob);

      // v5.0 B1: Primary SKU must pass blogger capsule (price ceiling & avoid_acid) — not just secondary SKUs!
      if (seed.primary_sku && !isSkuAllowedForCapsule(seed.primary_sku, capsule)) {
        if (ledger) {
          ledger.decisions_by_blogger[mem.blogger_id] = {
            decision: 'rejected_primary_sku_capsule',
            reasons: [`primary_sku(${seed.primary_sku.sku_id}/${seed.primary_sku.price_tier || '?'}) disallowed by blogger capsule`],
          };
        }
        continue;
      }

      // Optional strict track pool gate
      const trackMatch = Boolean(mem.track_id && seed.track_ids.includes(mem.track_id));
      const pubHit = matchKeywordList(nt, pubKws);
      const uniqHit = matchKeywordList(nt, uniqKws);
      const effHit = matchKeywordList(nt, effKws);
      const dynHit = matchKeywordList(nt, dynKws);
      const matchedEffectiveKeywords = [...new Set([...effHit.exact, ...effHit.partial])];
      const matchedDynamicKeywords = [...new Set([...dynHit.exact, ...dynHit.partial])];

      const isGeneralGroup = mem.group_kind === 'general'
        || mem.track_group?.group_kind === 'general'
        || String(mem.track_id || '').startsWith('general_');
      if (strictTrackPool && !isGeneralGroup && mem.track_id && !trackMatch && matchedEffectiveKeywords.length === 0 && matchedDynamicKeywords.length === 0) {
        if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_strict_track_gate', reasons: ['track_and_keywords_missed'] };
        continue;
      }

      const coll = mem.checkHistoryCollision({ title: seed.label, query: seed.query });
      const isSelfPost = seed.competitor_refs.some((cr) => normalizeZhText(cr.blogger) === normalizeZhText(p.name));
      if (isSelfPost) {
        if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_self_post', reasons: ['is_self_post'] };
        continue;
      }

      // Per-blogger T-1 / ShowMe cooldown check
      if (topicDecisions) {
        const hookEvId = seed.viral_bench_ref?.ev_id || seed.competitor_ref_obj?.ev_id || null;
        const cd = checkBloggerTopicCooldown(topicDecisions, mem.blogger_id, {
          primarySkuId: seed.primary_sku?.sku_id || null,
          title: seed.label,
          hookEvId,
        });
        if (cd.blocked) {
          if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_cooldown', reasons: [cd.reason || 't1_or_showme_cooldown'] };
          continue;
        }
      }

      const contentArchetype = inferContentArchetype(seed, p.archetype);
      const mixBucket = inferMixBucket(seed, verticalConfig);
      const interactionGoal = inferInteractionGoal(seed, contentArchetype, mixBucket);
      // Strict version_upgrade_audit ammo gate
      if (contentArchetype === 'version_upgrade_audit' && seed.primary_sku) {
        const verCompat = evaluateHookSubjectCompatibility(seed.hook_meta, seed.primary_sku, {
          contentArchetype,
          hasVersionControversy: Boolean(seed.primary_sku.has_version_controversy),
        });
        if (!verCompat.compatible) {
          if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_version_compat', reasons: [verCompat.reason] };
          continue;
        }
      }
      const personaFit = scorePersonaFit(mem, {
        textBlob,
        primary_sku: seed.primary_sku,
        primary_sku_price_tier: seed.primary_sku?.price_tier || '',
        content_archetype: contentArchetype,
        interaction_goal: interactionGoal,
      });
      if (!personaFit.allowed) {
        if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_persona_disallowed', reasons: personaFit.blockedReasons || personaFit.matchedReasons || ['persona_disallowed'] };
        continue;
      }
      const hwSig = findHotwordSignal(textBlob, hotwords);
      const tps = scoreTopicTPSv21({
        title: seed.label,
        query: seed.query,
        templateCode: 'T1',
        archetype: p.archetype,
        mixBucket: ['爆款翻拍洗稿', '情绪冲突爆击'].includes(mixBucket) ? '爆品横评避雷' : mixBucket,
        sku: seed.primary_sku,
        searchSignal: seed.search_signal,
        hotwordSignal: hwSig,
        skuEvidence: seed.primary_sku,
        hasRealCommentAmmo: seed.real_comment_questions.length > 0,
        hasCleanCompetitorRef: seed.competitor_refs.length > 0,
        b50,
        weights,
        verticalConfig,
      });

      const vbs = scoreTopicVBSv3({
        title: seed.label,
        query: seed.query,
        contentArchetype,
        interactionGoal,
        archetype: p.archetype,
        sourceKind: seed.source_kind,
        sku: seed.primary_sku,
        searchSignal: seed.search_signal,
        hotwordSignal: hwSig,
        skuEvidence: seed.primary_sku,
        viralBenchRef: seed.viral_bench_ref || null,
        competitorRef: seed.competitor_ref_obj || null,
        hasRealCommentAmmo: seed.real_comment_questions.length > 0,
        weightsV3: weightsV3 || verticalConfig.defaultWeightsV3_0,
        verticalConfig,
      });

      const boundaryFit = scoreShootingBoundaryFit(mem, seed);
      const preboundSec = (seed.prebound_secondary_skus || []).filter((ps) => {
        if (!ps.sku_id) return true;
        const obj = skuById.get(ps.sku_id);
        return obj ? isSkuAllowedForCapsule(obj, capsule) : true;
      });
      // For brand_full_line / category_roundup / prebound multi-SKU seeds, never leak unrelated fallback peers!
      const skipFallbackPeer = seed.source_kind === 'brand_full_line'
        || seed.source_kind === 'category_roundup'
        || (seed.source_kind === 'brand_boost_window' && !seed.primary_sku)
        || preboundSec.length >= 2;
      const extractedSec = skipFallbackPeer
        ? []
        : extractStructuredSecondarySkus(
            seed,
            seed.primary_sku,
            skus,
            capsule,
            contentArchetype,
            seed.ctr_trigger_type
          );
      const secSeen = new Set();
      const candidateSecondarySkus = [];
      for (const item of [...preboundSec, ...extractedSec]) {
        const k = item.sku_id || normalizeZhText(item.name);
        if (!k || secSeen.has(k)) continue;
        if (seed.primary_sku && item.sku_id === seed.primary_sku.sku_id) continue;
        secSeen.add(k);
        candidateSecondarySkus.push(item);
        if (candidateSecondarySkus.length >= 3) break;
      }
      const skuCount = (seed.primary_sku ? 1 : 0) + candidateSecondarySkus.length;

      // Cross-source resonance & v4.5 traffic-momentum scoring
      const seedBrands = [
        ...(seed.primary_sku?.brand ? [normalizeBrandAlias(seed.primary_sku.brand)] : []),
        ...extractCanonicalBrandsFromText(`${seed.label || ''} ${seed.query || ''}`),
      ];
      const crossSource = signalHub.getCrossSourceInfo(textBlob, seedBrands);
      const v45 = scoreTopicV45({
        seed,
        hwCluster: seed.hotword_cluster_ref || null,
        brandPulse,
        crossSource,
        skuCount,
        contentArchetype,
        interactionGoal,
        personaFit,
        boundaryFit,
        verticalConfig,
      });

      // Soft warnings (non-blocking — NO hardcoded bd_protect ban!)
      const matchedAngles = seed.matched_angles || [];
      let inciFactCard = null;
      let dryGoodsTier = 'full_dry_goods';
      if (matchedAngles.length === 0) {
        inciFactCard = resolvedInciIndex ? buildInciFactCheckCard(textBlob, resolvedInciIndex) : null;
        if ((seed.real_comment_questions || []).length > 0 || inciFactCard || skuCount >= 2) {
          dryGoodsTier = 'light_bridge';
        } else {
          dryGoodsTier = 'empty_dry_goods';
        }
      }
      if (dryGoodsTier !== 'full_dry_goods' && (v45.total >= 55 || (seed.hotword_cluster_ref?.cluster_score || 0) >= 55)) {
        const gapQuery = String(seed.hotword_cluster_ref?.canonical_keyword || seed.query || '').trim();
        const gapKey = normalizeZhText(gapQuery);
        if (gapKey.length >= 2) {
          const prevGap = dryGoodsGapsMap.get(gapKey);
          const candidateScore = Math.max(v45.total, seed.hotword_cluster_ref?.cluster_score || 0);
          if (!prevGap || candidateScore > prevGap.heat_or_score) {
            dryGoodsGapsMap.set(gapKey, {
              query: gapQuery,
              source_seed_id: seed.seed_id,
              source_kind: seed.source_kind,
              dry_goods_tier: dryGoodsTier,
              heat_or_score: round(candidateScore, 1),
              hotword_heat: seed.hotword_cluster_ref?.max_heat || 0,
              search_note_count_30d: seed.search_signal?.search_note_count_30d ?? null,
              paid_rate_top5: seed.search_signal?.paid_rate_top5 ?? null,
              has_inci_card: Boolean(inciFactCard),
              has_real_comments: (seed.real_comment_questions || []).length > 0,
              category: seed.primary_sku?.category || seed.hotword_cluster_ref?.category || '',
              suggested_action: seed.search_signal?.search_note_count_30d !== null && seed.search_signal?.search_note_count_30d <= 10
                ? 'vacuum_new_word_use_parent_angle_and_inci'
                : 'reverse_harvest_xhs_evergreen_or_youtube',
            });
          }
        }
      }
      const softWarnings = [...new Set([
        ...(seed.soft_warnings || []),
        ...(v45.primary_brand_pulse?.brand && brandPulse.byBrand?.[v45.primary_brand_pulse.brand]?.soft_warnings || []),
        ...((seed.benchmark_refs || []).some((br) => br.ref_relation === 'format_hook_only') ? ['BENCH_FORMAT_ONLY_REF:部分对标链接仅作标题句式参考，非同品'] : []),
        ...(v45.cold_single_sku_penalty > 0 ? ['SOFT_DEMOTED_COLD_SINGLE_SKU:无热词/搜量/榜单/推流信号的单品，已自动软降权'] : []),
        ...(v45.paid_rate_penalty > 0 ? [`SOFT_PAID_RATE_DISCOUNT:前5投流率较高，甜区分已折减(-${v45.paid_rate_penalty})`] : []),
        ...(dryGoodsTier === 'light_bridge' ? ['DRY_GOODS_LIGHT_BRIDGE:干货池暂空，已走评论/INCI/多品对照过渡档并入缺口单'] : []),
        ...(dryGoodsTier === 'empty_dry_goods' ? ['DRY_GOODS_EMPTY:无干货积木且缺客观对比证据'] : []),
      ])];

      // Determine topic slot role
      let topicSlotRole = 'positioning_anchor';
      if (seed.signal_bucket === 'commercial_shell_borrow') {
        topicSlotRole = 'commercial_shell_borrow';
      } else if (['hotword_trend_cluster', 'brand_boost_window', 'external_signal'].includes(seed.source_kind)) {
        topicSlotRole = 'wild_viral_breakout';
      } else if (seed.source_kind === 'viral_clone_7d' && matchedEffectiveKeywords.length === 0 && matchedDynamicKeywords.length === 0) {
        topicSlotRole = 'wild_viral_breakout';
      } else if (matchedDynamicKeywords.length === 0 && matchedEffectiveKeywords.length === 0 && !trackMatch) {
        topicSlotRole = 'wild_viral_breakout';
      }

      // Track & 3+3=6 + AI dynamic keyword affinity scoring
      let affinity = 0;
      if (trackMatch) affinity += 6;
      const uniqBonus = Math.min(10, uniqHit.exact.length * 4 + uniqHit.partial.length * 1.5);
      const pubBonus = Math.min(7, pubHit.exact.length * 3 + pubHit.partial.length * 1.5);
      const fallbackEffBonus = (pubKws.length === 0 && uniqKws.length === 0)
        ? Math.min(9, effHit.exact.length * 3 + effHit.partial.length * 1.5)
        : 0;
      const dynBonus = Math.min(10, dynHit.exact.length * 3.5 + dynHit.partial.length * 1.5);
      affinity += uniqBonus + pubBonus + fallbackEffBonus + (effKws.length === 0 ? dynBonus : Math.min(6, dynBonus * 0.6));

      affinity += boundaryFit.score + personaFit.scoreDelta;
      if (seed.competitor_refs.some((cr) => bBenchNames.some((bn) => bn && normalizeZhText(cr.blogger).includes(bn)))) {
        affinity += 3;
      }
      if (seed.source_kind === 'viral_clone_7d') {
        affinity += (seed.viral_bench_ref?.likes || 0) >= 1000 ? 6 : 4;
      }
      if (seed.source_kind === 'huitun_sweet_spot') {
        affinity += seed.search_signal?.supply_band === 'sweet_spot' ? 6 : 2;
      }
      if (seed.source_kind === 'sku_controversy') {
        affinity += seed.search_signal ? 2 : -2;
      }
      if (seed.source_kind === 'hotword_trend_cluster' && seed.hotword_cluster_ref && !seed.hotword_cluster_ref.suspected_ad_wave) {
        if (seed.hotword_cluster_ref.signal_class === 'pain_method_trend' && seed.hotword_cluster_ref.cluster_score >= 60) {
          affinity += 6;
        } else if (seed.hotword_cluster_ref.cluster_score >= 55) {
          affinity += 3;
        }
      }
      if (seed.ad_risk_level === 'gray_zone' && seed.signal_bucket !== 'commercial_shell_borrow') affinity -= 8;
      if (coll.collided) affinity -= 25;

      const whyParts = [`来源=${seed.source_kind}`];
      if (seed.hotword_cluster_ref) {
        whyParts.push(`热词簇「${seed.hotword_cluster_ref.canonical_keyword}」(最高热${seed.hotword_cluster_ref.max_heat},+${seed.hotword_cluster_ref.max_delta_pct}%,成员${seed.hotword_cluster_ref.distinct_member_count})`);
      }
      if (v45.primary_brand_pulse) {
        whyParts.push(`品牌「${v45.primary_brand_pulse.brand}」(${v45.primary_brand_pulse.tier_label}/${v45.primary_brand_pulse.pulse_state}/热${v45.primary_brand_pulse.brand_heat_score}${v45.primary_brand_pulse.boost_window ? '/推流窗口' : ''})`);
      }
      if (v45.category_resonance?.active) {
        whyParts.push(`品类共震「${v45.category_resonance.category}」(${v45.category_resonance.resonance_score}分)`);
      }
      if (skuCount >= 2) whyParts.push(`多SKU杠杆(${skuCount}款)`);
      if (crossSource.cross_source_count >= 2) whyParts.push(`跨源共振(${crossSource.matched_sources.join('+')})`);
      if (seed.search_signal?.supply_band === 'sweet_spot') whyParts.push(`甜区(n=${seed.search_signal.search_note_count_30d})`);
      if (matchedEffectiveKeywords.length) whyParts.push(`命中定位词(${matchedEffectiveKeywords.join('/')})`);
      if (v45.cold_single_sku_penalty > 0) whyParts.push(`冷门单品软降权(-${v45.cold_single_sku_penalty})`);
      if (v45.paid_rate_penalty > 0) whyParts.push(`投流折价(-${v45.paid_rate_penalty})`);
      if (matchedAngles.length > 0) whyParts.push(`命中干货积木(${matchedAngles.map((a) => a.angle_id).join('+')})`);
      else if (dryGoodsTier === 'light_bridge') whyParts.push(`轻干货过渡档(${inciFactCard ? 'INCI核查+' : ''}评论/多品对照)`);

      const emptyDryPenalty = dryGoodsTier === 'empty_dry_goods' ? 12 : 0;
      const personalizedRankScore = round(v45.total * 0.72 + vbs.total * 0.28 + affinity + crossSource.resonance_bonus * 0.6 + matchedAngles.length * 2.5 - emptyDryPenalty, 1);

      const oppObj = {
        seed_id: seed.seed_id,
        source_kind: seed.source_kind,
        signal_bucket: seed.signal_bucket,
        traffic_source_tag: seed.traffic_source_tag,
        topic_slot_role: topicSlotRole,
        content_archetype: contentArchetype,
        interaction_goal: interactionGoal,
        ctr_trigger_type: seed.ctr_trigger_type,
        hook_tier: seed.hook_meta?.tier || 'L1_UNIVERSAL_FRAME',
        hook_pattern_family: seed.hook_meta?.pattern_family || 'general_experience_frame',
        mechanism_domains: seed.hook_meta?.mechanism_domains || inferSkuMechanismDomains(seed.primary_sku),
        persona_fit_reasons: personaFit.matchedReasons,
        needs_no_face_adaptation: boundaryFit.needsNoFaceAdaptation,
        needs_home_adaptation: boundaryFit.needsHomeAdaptation,
        candidate_secondary_skus: candidateSecondarySkus,
        sku_count: skuCount,
        track_ids: seed.track_ids,
        track_match: trackMatch,
        matched_public_keywords: [...pubHit.exact, ...pubHit.partial],
        matched_unique_keywords: [...uniqHit.exact, ...uniqHit.partial],
        matched_effective_keywords: matchedEffectiveKeywords,
        matched_dynamic_keywords: matchedDynamicKeywords,
        dynamic_positioning_keywords: dynKws,
        keyword_hit_count: matchedEffectiveKeywords.length + matchedDynamicKeywords.length,
        ad_risk_level: seed.ad_risk_level || 'clean',
        ad_risk_score: seed.ad_risk_score || 0,
        ad_risk_reasons: seed.ad_risk_reasons || [],
        requires_manual_review: Boolean(seed.requires_manual_review),
        soft_warnings: softWarnings,
        why_selected: whyParts.join(' × '),
        selection_signals: {
          hotword_cluster_id: seed.hotword_cluster_ref?.cluster_id || null,
          hotword_canonical: seed.hotword_cluster_ref?.canonical_keyword || null,
          brand_pulse: v45.primary_brand_pulse,
          category_resonance: v45.category_resonance,
          cross_source: crossSource,
          external_source_layer: seed.external_signal_ref?.source_layer || null,
          dry_goods_tier: dryGoodsTier,
          angle_ids_used: matchedAngles.map((a) => a.angle_id),
          paid_rate_adjusted_score: v45.paid_rate_adjusted_score,
          paid_rate_penalty: v45.paid_rate_penalty,
          search_probe_verified: v45.search_probe_verified,
        },
        matched_angles: matchedAngles,
        inci_fact_card: inciFactCard,
        dry_goods_tier: dryGoodsTier,
        query: seed.query,
        query_key: normalizeQueryKey(seed.query, verticalConfig.queryAliases),
        label: seed.label,
        mix_bucket: mixBucket,
        primary_sku_id: seed.primary_sku?.sku_id || null,
        primary_sku_name: seed.primary_sku ? `${seed.primary_sku.brand} ${seed.primary_sku.product_name}` : null,
        primary_sku_brand: seed.primary_sku?.brand || '',
        primary_sku_category: seed.primary_sku?.category || '',
        primary_sku_price_tier: seed.primary_sku?.price_tier || '',
        sku_evidence_tier: seed.primary_sku?.evidence_tier || null,
        has_version_controversy: Boolean(seed.primary_sku?.has_version_controversy),
        verified_pain_points: seed.primary_sku?.top_pain_points || '',
        version_change_or_promo: seed.primary_sku?.has_version_controversy ? seed.primary_sku.version_change_or_promo : '',
        real_comment_questions: seed.real_comment_questions.slice(0, 3),
        search_signal_summary: seed.search_signal ? {
          ev_id: seed.search_signal.ev_id,
          keyword: seed.search_signal.keyword,
          search_note_count_30d: seed.search_signal.search_note_count_30d,
          supply_band: seed.search_signal.supply_band,
          top1_likes: seed.search_signal.top1_likes,
          top1_slr: seed.search_signal.top1_slr,
          top5_median_slr: seed.search_signal.top5_median_slr,
          paid_rate_top5: seed.search_signal.paid_rate_top5,
          lowfan_hit_500: seed.search_signal.lowfan_hit_500,
        } : null,
        benchmark_refs: seed.benchmark_refs,
        competitor_refs: seed.competitor_refs,
        evidence_refs: seed.evidence_refs,
        history_collision: coll,
        topic_score_v45: v45,
        vbs_v3: vbs,
        tps_v2_1: tps,
        personalized_rank_score: personalizedRankScore,
      };

      if (coll.collided) {
        if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'rejected_history_collision', score_v45: v45.total, rank_score: personalizedRankScore, reasons: ['history_collision'] };
        continue;
      }

      // Pre-ranking QA gate: gray_zone NEVER enters Slot 1/2/3 — routed to separate review queue!
      if (oppObj.ad_risk_level === 'gray_zone') {
        bloggerGrayReview.push(oppObj);
        if (!seenGraySeedIds.has(oppObj.seed_id)) {
          seenGraySeedIds.add(oppObj.seed_id);
          grayZoneQueue.push({
            seed_id: oppObj.seed_id,
            source_kind: oppObj.source_kind,
            label: oppObj.label,
            query: oppObj.query,
            ad_risk_score: oppObj.ad_risk_score,
            ad_risk_reasons: oppObj.ad_risk_reasons,
            score_v45: oppObj.topic_score_v45.total,
            reason: 'blocked_from_top3_slots_requires_manual_review',
          });
        }
        if (ledger) ledger.decisions_by_blogger[mem.blogger_id] = { decision: 'blocked_gray_zone_top_slot', score_v45: v45.total, rank_score: personalizedRankScore, reasons: ['gray_zone_routed_to_review_queue'] };
        continue;
      }

      // 3-day soft concept / query_key / hotword_cluster_id cooldown (keeps daily rotation fresh without starving small pools)
      if (conceptCooldown) {
        const cd3 = checkConceptCooldown(conceptCooldown, mem.blogger_id, {
          seedId: oppObj.seed_id,
          queryKey: oppObj.query_key,
          clusterId: oppObj.selection_signals?.hotword_cluster_id || null,
        });
        if (cd3.cooled) {
          cooledFallback.push(oppObj);
          if (ledger) {
            ledger.decisions_by_blogger[mem.blogger_id] = {
              decision: 'cooldown_3d_concept',
              score_v45: v45.total,
              rank_score: personalizedRankScore,
              reasons: [cd3.reason],
            };
          }
          continue;
        }
      }

      scoredForBlogger.push(oppObj);
    }

    scoredForBlogger.sort((a, b) => b.personalized_rank_score - a.personalized_rank_score);
    cooledFallback.sort((a, b) => b.personalized_rank_score - a.personalized_rank_score);
    bloggerGrayReview.sort((a, b) => b.personalized_rank_score - a.personalized_rank_score);
    // Only backfill from 3-day cooled pool if fewer than 3 fresh clean candidates exist
    const rawActivePool = scoredForBlogger.length >= 3
      ? scoredForBlogger
      : [...scoredForBlogger, ...cooledFallback];

    // v5.0 SKIP gate: drop candidates below minQualityScore when allowSkip=true (and never force empty_dry_goods)
    const activeCleanPool = allowSkip
      ? rawActivePool.filter((o) => {
          if (o.dry_goods_tier === 'empty_dry_goods') {
            skippedLowQuality.push({ seed_id: o.seed_id, query: o.query, score_v45: o.topic_score_v45.total, reason: 'empty_dry_goods_tier' });
            return false;
          }
          if (o.topic_score_v45.total < minQualityScore) {
            skippedLowQuality.push({ seed_id: o.seed_id, query: o.query, score_v45: o.topic_score_v45.total, reason: `below_min_quality_score(${o.topic_score_v45.total}<${minQualityScore})` });
            return false;
          }
          return true;
        })
      : rawActivePool;

    // 3-Slot Quota Picker with cross-blogger seed/concept/SKU deduplication
    const picked = [];
    const seenSkuLocal = new Set();
    const seenSeedLocal = new Set();
    const seenConceptLocal = new Set();

    const conceptKeyOf = (o) => o.selection_signals?.hotword_cluster_id || o.query_key || o.seed_id;
    const canPickStrict = (o, ignoreGlobal = false) => {
      if (seenSeedLocal.has(o.seed_id)) return false;
      if (o.primary_sku_id && seenSkuLocal.has(o.primary_sku_id)) return false;
      const ck = conceptKeyOf(o);
      if (seenConceptLocal.has(ck)) return false;
      if (!ignoreGlobal) {
        if (usedGlobalTopSeeds.has(o.seed_id)) return false;
        if (usedGlobalTopConcepts.has(ck)) return false;
        if (o.primary_sku_id && usedGlobalTopPrimarySkus.has(o.primary_sku_id)) return false;
      }
      return true;
    };
    const commitPick = (o, slotLabel = null, reserveGlobal = false) => {
      const enriched = slotLabel ? { ...o, assigned_slot: slotLabel } : o;
      picked.push(enriched);
      seenSeedLocal.add(o.seed_id);
      if (o.primary_sku_id) seenSkuLocal.add(o.primary_sku_id);
      const ck = conceptKeyOf(o);
      seenConceptLocal.add(ck);
      if (reserveGlobal) {
        usedGlobalTopSeeds.add(o.seed_id);
        usedGlobalTopConcepts.add(ck);
        if (o.primary_sku_id) usedGlobalTopPrimarySkus.add(o.primary_sku_id);
      }
    };

    const pickByPred = (slotLabel, pred) => {
      const first = activeCleanPool.find((o) => canPickStrict(o, false) && pred(o))
        || activeCleanPool.find((o) => canPickStrict(o, true) && pred(o))
        || activeCleanPool.find((o) => canPickStrict(o, false))
        || activeCleanPool.find((o) => canPickStrict(o, true));
      if (first) commitPick(first, slotLabel, true);
    };

    // Slot 1: Main evergreen / effective-keyword match / multi-SKU roundup / sweet spot
    pickByPred('slot1_main_evergreen_or_roundup', (o) => (
      (o.matched_effective_keywords || []).length > 0
      || ['brand_full_line', 'category_roundup', 'huitun_sweet_spot', 'dual_sku_pk'].includes(o.source_kind)
    ));
    // Slot 2: Prioritize strong organic hotword trend clusters / boost windows (v45 >= 65) before action_method
    const slot2Picked = activeCleanPool.find((o) => canPickStrict(o, false) && ['hotword_trend_cluster', 'brand_boost_window'].includes(o.source_kind) && o.topic_score_v45.total >= 65)
      || activeCleanPool.find((o) => canPickStrict(o, false) && ['hotword_trend_cluster', 'brand_boost_window', 'action_method', 'category_roundup'].includes(o.source_kind))
      || activeCleanPool.find((o) => canPickStrict(o, true) && ['hotword_trend_cluster', 'brand_boost_window', 'action_method', 'category_roundup'].includes(o.source_kind))
      || activeCleanPool.find((o) => canPickStrict(o, false))
      || activeCleanPool.find((o) => canPickStrict(o, true));
    if (slot2Picked) commitPick(slot2Picked, 'slot2_hotword_or_boost_window', true);
    // Slot 3: Viral breakout / cross-source external / comment painpoint / full-line fallback
    pickByPred('slot3_viral_or_cross_source', (o) => (
      ['external_signal', 'viral_clone_7d', 'benchmark_real_comment', 'competitor_breakout', 'brand_full_line', 'hotword_trend_cluster'].includes(o.source_kind)
    ));

    // Fill slots 4..14 cleanly
    for (const item of activeCleanPool) {
      if (picked.length >= 14) break;
      if (seenSeedLocal.has(item.seed_id)) continue;
      if (item.primary_sku_id && seenSkuLocal.has(item.primary_sku_id) && picked.length < 10) continue;
      commitPick(item, null, false);
    }

    // Record exact per-blogger selection ledger
    for (let i = 0; i < picked.length; i++) {
      const o = picked[i];
      const ledger = seedLedgerMap.get(o.seed_id);
      if (ledger) {
        ledger.decisions_by_blogger[mem.blogger_id] = {
          decision: i < 3 ? `selected_slot_${i + 1}` : `ranked_backup_${i + 1}`,
          assigned_slot: o.assigned_slot || null,
          score_v45: o.topic_score_v45.total,
          vbs_v3: o.vbs_v3.total,
          rank_score: o.personalized_rank_score,
          why_selected: o.why_selected,
          soft_warnings: o.soft_warnings,
        };
      }
    }
    for (const o of activeCleanPool) {
      if (seenSeedLocal.has(o.seed_id)) continue;
      const ledger = seedLedgerMap.get(o.seed_id);
      if (ledger && !ledger.decisions_by_blogger[mem.blogger_id]) {
        ledger.decisions_by_blogger[mem.blogger_id] = {
          decision: 'candidate_not_top14',
          score_v45: o.topic_score_v45.total,
          rank_score: o.personalized_rank_score,
          reasons: [o.topic_score_v45.cold_single_sku_penalty > 0 ? 'outscored_cold_single_sku' : 'outscored_by_slot_quota_or_higher_rank'],
        };
      }
    }

    const fmtSummary = (o) => ({
      seed_id: o.seed_id,
      assigned_slot: o.assigned_slot || null,
      source_kind: o.source_kind,
      query: o.query,
      label: o.label,
      primary_sku_name: o.primary_sku_name,
      secondary_skus: (o.candidate_secondary_skus || []).map((s) => s.name),
      sku_count: o.sku_count,
      score_v45: o.topic_score_v45,
      vbs_v3: o.vbs_v3.total,
      rank_score: o.personalized_rank_score,
      dry_goods_tier: o.dry_goods_tier || 'empty_dry_goods',
      angle_ids_used: o.selection_signals?.angle_ids_used || [],
      paid_rate_adjusted_score: o.topic_score_v45?.paid_rate_adjusted_score ?? null,
      search_probe_verified: Boolean(o.topic_score_v45?.search_probe_verified),
      why_selected: o.why_selected,
      soft_warnings: o.soft_warnings,
      evidence_refs: o.evidence_refs,
      benchmark_refs: (o.benchmark_refs || []).map((br) => ({ ev_id: br.ev_id, title: br.title, ref_relation: br.ref_relation, likes: br.likes, slr: br.slr })),
    });

    const selectedTop3 = picked.slice(0, 3);
    const skipReason = allowSkip && selectedTop3.length < 3
      ? (activeCleanPool.length === 0
          ? `all_candidates_skipped_below_${minQualityScore}_or_empty_dry_goods`
          : `only_${selectedTop3.length}_slot(s)_passed_quality_and_dedup`)
      : null;

    perBloggerDecisions[mem.blogger_id] = {
      blogger_name: mem.name,
      group_id: mem.track_id || null,
      track_id: mem.track_id || null,
      group_kind: mem.group_kind || mem.positioning_capsule?.group_kind || null,
      total_clean_candidates: scoredForBlogger.length,
      total_after_quality_gate: activeCleanPool.length,
      total_cooled_3d_skipped: cooledFallback.length,
      total_gray_zone_blocked: bloggerGrayReview.length,
      total_skipped_low_quality: skippedLowQuality.length,
      skip_reason: skipReason,
      skipped_samples: skippedLowQuality.slice(0, 8),
      selected_top3: selectedTop3.map(fmtSummary),
      runner_ups_4_to_6: picked.slice(3, 6).map(fmtSummary),
      gray_zone_blocked_samples: bloggerGrayReview.slice(0, 5).map(fmtSummary),
    };

    perBlogger[mem.blogger_id] = {
      blogger_id: mem.blogger_id,
      account_id: mem.account_id || mem.blogger_id,
      name: mem.name,
      track_id: mem.track_id || null,
      group_public_keywords: pubKws,
      account_unique_keywords: uniqKws,
      effective_keywords: effKws,
      dynamic_positioning_keywords: dynKws,
      positioning_capsule: capsule,
      persona_profile: mem.persona_profile || buildBloggerPersonaProfile(mem),
      blocked_skus_today: getBlockedSkusForBlogger(topicDecisions, mem.blogger_id),
      shooting_boundaries: capsule.shooting_boundaries || {
        no_face: Boolean(capsule.no_face),
        home_only: Boolean(capsule.home_only),
        allow_hands_or_desk_realshot: true,
        avoid_acid: Boolean(capsule.avoid_acid),
        hard_rules: [...(mem.activeHardConstraints || [])],
      },
      benchmark_accounts: mem.benchmark_accounts || [],
      archetype: p.archetype,
      positioning: p.positioning,
      hard_boundaries: mem.activeHardConstraints,
      archived_notes: mem.notes.length,
      ad_risk_summary: {
        clean: picked.filter((o) => o.ad_risk_level === 'clean').length,
        gray_zone_blocked_from_top3: bloggerGrayReview.length,
      },
      slot_role_summary: {
        positioning_anchor: picked.filter((o) => o.topic_slot_role === 'positioning_anchor').length,
        wild_viral_breakout: picked.filter((o) => o.topic_slot_role === 'wild_viral_breakout').length,
        commercial_shell_borrow: picked.filter((o) => o.topic_slot_role === 'commercial_shell_borrow').length,
      },
      gray_zone_review: bloggerGrayReview.slice(0, 10),
      top_opportunities: picked,
    };
  }

  // Group-level assignment overview (`perTrackAssignmentPlan`)
  const perTrackAssignmentPlan = {};
  for (const [tid, poolInfo] of Object.entries(perTrackPool)) {
    const members = poolInfo.bloggers.map((bid) => {
      const b = perBlogger[bid];
      return {
        blogger_id: bid,
        name: b?.name || bid,
        price_tier_focus: b?.positioning_capsule?.price_tier_focus || 'all',
        avoid_acid: Boolean(b?.positioning_capsule?.avoid_acid),
        dynamic_positioning_keywords: b?.dynamic_positioning_keywords || [],
        shooting_boundaries: b?.shooting_boundaries || null,
        top_slot_roles: (b?.top_opportunities || []).slice(0, 3).map((o) => o.topic_slot_role),
      };
    });
    perTrackAssignmentPlan[tid] = {
      track_id: tid,
      name: poolInfo.name,
      total_pool_seeds: poolInfo.total_seeds,
      recommended_public_keywords: (resolvedDynamicPlan?.perTrackRecommendedKeywords?.[tid] || []).map((x) => x.keyword),
      members,
    };
  }

  // Export Top 5 Dry-Goods Gaps for T+1 local collectors/reverse-harvest.mjs
  const dryGoodsGaps = {
    schema_version: '1.0',
    date,
    generatedAt: new Date().toISOString(),
    max_items: 5,
    total_detected: dryGoodsGapsMap.size,
    gaps: [...dryGoodsGapsMap.values()]
      .sort((a, b) => b.heat_or_score - a.heat_or_score || b.hotword_heat - a.hotword_heat)
      .slice(0, 5),
  };

  const selectionTrace = buildSelectionTracePayload({
    date,
    engineVersion: 'fuxi-v5.0',
    hotwordReport,
    brandPulse,
    signalHub,
    rawSeedCount: rawSeeds.length,
    rejectedSeeds,
    grayZoneQueue,
    perBloggerDecisions,
    seedLedger: [...seedLedgerMap.values()],
    rollingBenchMeta,
    dryGoodsGaps,
  });

  return {
    generatedAt: new Date().toISOString(),
    engineVersion: 'fuxi-v5.0',
    allowSkip: Boolean(allowSkip),
    minQualityScore,
    angleBankLoadedCount: angleRecords.length,
    inciIndexLoaded: Boolean(resolvedInciIndex),
    dryGoodsGaps,
    date,
    totalSeedsGenerated: seeds.length,
    filteredHardAdCount: rejectedSeeds.length,
    rejectedHardAdSeeds: rejectedSeeds,
    grayZoneReviewQueue: grayZoneQueue,
    adRiskStats: {
      cleanSeeds: seeds.filter((s) => s.ad_risk_level === 'clean').length,
      grayZoneSeeds: seeds.filter((s) => s.ad_risk_level === 'gray_zone').length,
      grayZoneBlockedFromTop3: grayZoneQueue.length,
      hardAdRejectedSeeds: rejectedSeeds.length,
    },
    bucketStats: {
      organic_replicable: seeds.filter((s) => s.signal_bucket === 'organic_replicable').length,
      amateur_pain_mine: seeds.filter((s) => s.signal_bucket === 'amateur_pain_mine').length,
      commercial_shell_borrow: seeds.filter((s) => s.signal_bucket === 'commercial_shell_borrow').length,
      hard_ad_rejected: rejectedSeeds.length,
    },
    seedsByKind: seeds.reduce((acc, s) => {
      acc[s.source_kind] = (acc[s.source_kind] || 0) + 1;
      return acc;
    }, {}),
    hotwordClusters: {
      totalRaw: hotwordReport.totalRaw,
      totalDropped: hotwordReport.totalDropped,
      clusters: hotwordReport.clusters,
      droppedNoise: hotwordReport.droppedNoise,
    },
    brandPulse,
    signalHub: {
      date: signalHub.date,
      loadedExternalSources: signalHub.loadedExternalSources,
      layerCounts: signalHub.layerCounts,
      totalSignals: signalHub.totalSignals,
      crossSourceConcepts: signalHub.crossSourceConcepts,
      crossSourceBrands: signalHub.crossSourceBrands,
    },
    selectionTrace,
    perTrackPool,
    perTrackAssignmentPlan,
    dynamicKeywordPlan: resolvedDynamicPlan,
    sponsorBudgetRadar,
    perBlogger,
  };
}
