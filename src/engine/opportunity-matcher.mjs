import { normalizeQueryKey, normalizeZhText } from '../lib/text-similarity.mjs';
import { annotateSignalsWithAdRisk, evaluateAdAndFraudRisk } from '../qa/ad-fraud-detector.mjs';
import { buildSearchIndex, findHotwordSignal, lookupSearchSignal, scoreTopicTPSv21, scoreTopicVBSv3 } from './tps-scorer.mjs';
import { buildDynamicKeywordPlan } from './dynamic-keyword-engine.mjs';
import { classifyHookTransferability, evaluateHookSubjectCompatibility, inferSkuMechanismDomains } from './hook-taxonomy.mjs';
import { buildBloggerPersonaProfile, scorePersonaFit } from './persona-scorer.mjs';
import { checkBloggerTopicCooldown, getBlockedSkusForBlogger } from '../bridges/load-topic-decisions.mjs';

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
  ingredient_nerd: /成分|配方|浓度|备案|烟酰胺|水杨酸|果酸|a醇|早c|玻色因|二裂酵母|胜肽|vc|传明酸|the\s*ordinary|\bto\b|hfp|珀莱雅|修丽可|原料/i,
  oily_acne: /油皮|油痘|痘肌|痘印|闭口|黑头|毛孔|控油|刷酸|水杨酸|杏仁酸|壬二酸|祛痘|b5|博乐达|宝拉|olay|小白瓶|脂皮|脂溢|玫瑰痤疮|屏障|泛红|敏肌|敏感|修护|特护霜|玉泽|薇诺娜|珂润|绽妍|可复美|舒缓|湿疹|红血丝/i,
  dry_skin: /干皮|起皮|卡粉|保湿|滋润|精华油|以油养肤|秋冬保湿|面霜|沙漠干皮/i,
  antiaging: /抗老|抗衰|淡纹|紧致|垮脸|颈纹|a醇|视黄醇|玻色因|胜肽|紫熨斗|胶原|初老|抗皱/i,
  luxury_skincare: /贵妇|赫莲娜|黑绷带|白绷带|海蓝之谜|lamer|sk-?ii|神仙水|小灯泡|雅诗兰黛|小棕瓶|兰蔻|小黑瓶|极光水|娇韵诗|双萃|科兰黎|cpb|千元|专柜|奢护/i,
  fat_loss: /减脂|减肥|掉秤|热量|碳水|轻断食|代谢|体脂|瘦身|大基数|控糖/i,
  wellness_internal: /内调|鱼油|补剂|益生菌|护肝|胶原蛋白|叶黄素|辅酶|维d|养生|气血|抗炎饮食|口服/i,
};

export function inferSeedTrackIds(textBlob, trackGroups = []) {
  const nt = normalizeZhText(textBlob);
  const matched = new Set();

  for (const [trackId, re] of Object.entries(TRACK_TAXONOMY_RULES)) {
    if (re.test(textBlob)) matched.add(trackId);
  }

  for (const tg of trackGroups || []) {
    const kws = tg.group_public_keywords || [];
    if (kws.some((k) => {
      const nk = normalizeZhText(k);
      return nk.length >= 2 && nt.includes(nk);
    })) {
      matched.add(tg.track_id);
    }
  }

  if (matched.size === 0) matched.add('ingredient_nerd');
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
  topicDecisions = null,
}) {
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

  const findRelatedBenchmarks = (keywords = []) => {
    const tokens = keywords.map((k) => normalizeZhText(k)).filter((k) => k.length >= 2);
    if (!tokens.length) return [];
    return benchmarks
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

  // Filter out hard_ad_rejected candidates & assign track_ids
  const seeds = [];
  const rejectedSeeds = [];
  for (const rawSeed of rawSeeds) {
    // Also evaluate seed-level risk if not already assessed
    const seedRisk = rawSeed.ad_risk_level
      ? {
          ad_risk_level: rawSeed.ad_risk_level,
          ad_risk_score: rawSeed.ad_risk_score || 0,
          ad_risk_reasons: rawSeed.ad_risk_reasons || [],
          requires_manual_review: Boolean(rawSeed.requires_manual_review),
        }
      : evaluateAdAndFraudRisk(rawSeed, { skus });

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

  // Personalize & rank Top 14 opportunities per active blogger using track_id + 6 effective_keywords
  const perBlogger = {};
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

    for (const seed of seeds) {
      const textBlob = `${seed.label} ${seed.query} ${seed.angle_hint} ${seed.primary_sku?.brand || ''} ${seed.primary_sku?.product_name || ''} ${seed.primary_sku?.category || ''} ${(seed.real_comment_questions || []).join(' ')}`;
      const nt = normalizeZhText(textBlob);

      // Optional strict track pool gate
      const trackMatch = Boolean(mem.track_id && seed.track_ids.includes(mem.track_id));
      const pubHit = matchKeywordList(nt, pubKws);
      const uniqHit = matchKeywordList(nt, uniqKws);
      const effHit = matchKeywordList(nt, effKws);
      const dynHit = matchKeywordList(nt, dynKws);
      const matchedEffectiveKeywords = [...new Set([...effHit.exact, ...effHit.partial])];
      const matchedDynamicKeywords = [...new Set([...dynHit.exact, ...dynHit.partial])];

      if (strictTrackPool && mem.track_id && !trackMatch && matchedEffectiveKeywords.length === 0 && matchedDynamicKeywords.length === 0) {
        continue;
      }

      const coll = mem.checkHistoryCollision({ title: seed.label, query: seed.query });
      const isSelfPost = seed.competitor_refs.some((cr) => normalizeZhText(cr.blogger) === normalizeZhText(p.name));
      if (isSelfPost) continue;

      // Per-blogger T-1 / ShowMe cooldown check
      if (topicDecisions) {
        const hookEvId = seed.viral_bench_ref?.ev_id || seed.competitor_ref_obj?.ev_id || null;
        const cd = checkBloggerTopicCooldown(topicDecisions, mem.blogger_id, {
          primarySkuId: seed.primary_sku?.sku_id || null,
          title: seed.label,
          hookEvId,
        });
        if (cd.blocked) continue;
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
        if (!verCompat.compatible) continue;
      }
      const personaFit = scorePersonaFit(mem, {
        textBlob,
        primary_sku: seed.primary_sku,
        primary_sku_price_tier: seed.primary_sku?.price_tier || '',
        content_archetype: contentArchetype,
        interaction_goal: interactionGoal,
      });
      if (!personaFit.allowed) continue;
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
      const candidateSecondarySkus = extractStructuredSecondarySkus(
        seed,
        seed.primary_sku,
        skus,
        capsule,
        contentArchetype,
        seed.ctr_trigger_type
      );

      // Determine topic slot role (70% positioning_anchor vs 30% wild_viral_breakout / commercial_shell_borrow)
      let topicSlotRole = 'positioning_anchor';
      if (seed.signal_bucket === 'commercial_shell_borrow') {
        topicSlotRole = 'commercial_shell_borrow';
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

      // Pure physical shooting-boundary fit (ZERO skin-name bias) + full 6-dim persona / stage / history DNA fit
      affinity += boundaryFit.score + personaFit.scoreDelta;

      if (seed.competitor_refs.some((cr) => bBenchNames.some((bn) => bn && normalizeZhText(cr.blogger).includes(bn)))) {
        affinity += 3;
      }
      if (seed.source_kind === 'viral_clone_7d') {
        affinity += (seed.viral_bench_ref?.likes || 0) >= 1000 ? 7 : 5;
      }
      if (seed.source_kind === 'huitun_sweet_spot') {
        affinity += seed.search_signal?.supply_band === 'sweet_spot' ? 5 : 2;
      }
      if (seed.source_kind === 'sku_controversy') {
        affinity += seed.search_signal ? 2 : -2;
      }
      if (seed.ad_risk_level === 'gray_zone' && seed.signal_bucket !== 'commercial_shell_borrow') affinity -= 4;
      if (coll.collided) affinity -= 25;

      scoredForBlogger.push({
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
        vbs_v3: vbs,
        tps_v2_1: tps,
        personalized_rank_score: Number((vbs.total + affinity).toFixed(1)),
      });
    }

    scoredForBlogger.sort((a, b) => b.personalized_rank_score - a.personalized_rank_score);

    const picked = [];
    const seenSku = new Set();
    const seenSeed = new Set();
    for (const item of scoredForBlogger) {
      if (item.history_collision.collided) continue;
      if (item.primary_sku_id && seenSku.has(item.primary_sku_id) && picked.length < 10) continue;
      if (seenSeed.has(item.seed_id)) continue;
      picked.push(item);
      if (item.primary_sku_id) seenSku.add(item.primary_sku_id);
      seenSeed.add(item.seed_id);
      if (picked.length >= 14) break;
    }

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
        gray_zone: picked.filter((o) => o.ad_risk_level === 'gray_zone').length,
      },
      slot_role_summary: {
        positioning_anchor: picked.filter((o) => o.topic_slot_role === 'positioning_anchor').length,
        wild_viral_breakout: picked.filter((o) => o.topic_slot_role === 'wild_viral_breakout').length,
        commercial_shell_borrow: picked.filter((o) => o.topic_slot_role === 'commercial_shell_borrow').length,
      },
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

  return {
    generatedAt: new Date().toISOString(),
    date,
    totalSeedsGenerated: seeds.length,
    filteredHardAdCount: rejectedSeeds.length,
    rejectedHardAdSeeds: rejectedSeeds,
    adRiskStats: {
      cleanSeeds: seeds.filter((s) => s.ad_risk_level === 'clean').length,
      grayZoneSeeds: seeds.filter((s) => s.ad_risk_level === 'gray_zone').length,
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
    perTrackPool,
    perTrackAssignmentPlan,
    dynamicKeywordPlan: resolvedDynamicPlan,
    sponsorBudgetRadar,
    perBlogger,
  };
}
