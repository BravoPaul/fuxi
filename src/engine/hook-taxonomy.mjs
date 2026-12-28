/**
 * Hook Transferability Taxonomy & Strict Mechanism Compatibility Engine
 *
 * Classifies 02/03 benchmark hooks into 4 tiers:
 *   - L0_NOISE: Non-skincare emotional/dream-girl/family memes or celebrity/fandom drama -> quarantine
 *   - L1_UNIVERSAL_FRAME: Cross-category structural frames (habit reversal, pitfall list, dupe/PK, simplify)
 *   - L2_MECHANISM_BOUND: Efficacy/mechanism-bound hooks requiring non-empty mechanism domain overlap with SKU
 *   - L3_ENTITY_LOCKED: Brand/version/batch-specific hooks locked to the original product/brand
 */

const SKINCARE_EFFICACY_RE =
  /成分|配方|浓度|防晒|刷酸|果酸|水杨酸|壬二酸|乳糖酸|杏仁酸|维A|A醇|视黄醇|玻色因|传明酸|烟酰胺|神经酰胺|闭口|黑头|粉刺|痘|泛红|退红|敏肌|敏感肌|敏皮|脂皮|脂溢|玫瑰痤疮|屏障|抗老|抗衰|垮脸|紧致|美白|去黄|提亮|祛斑|避雷|避坑|测评|实测|改版|真假|搓泥|拔干|刺激|刺痛|辣脸|闷痘|洗感|润唇|唇炎|保湿|修护|洁面|洗面/i;

const MEME_FAMILY_EMOTION_RE =
  /梦女梗|梦女|让哥帮忙|女儿长大|男朋友|老公|婆婆|搞笑日常|恋爱日常|小情侣|兄弟|姐妹情/;

const CELEBRITY_DRAMA_TITLE_RE =
  /三问|塌房|道歉|声明|解约|抵制|翻车公关|公关声明/;

const CELEBRITY_FANDOM_COMMENT_RE =
  /代言人|粉丝|艺人|站姐|明星|爱豆|周边|应援|控评|唯粉|CP粉/;

export const MECHANISM_DOMAINS = Object.freeze([
  'oxidation_degrade',
  'pore_keratin_acid',
  'barrier_redness',
  'hydration_lip',
  'brightening_spot',
  'cleansing_mild',
  'antiaging_firm',
]);

export const MECHANISM_DOMAIN_REGEX = Object.freeze({
  oxidation_degrade:
    /奥克立林|防晒.*(?:放一年|隔年|致癌|过期)|(?:放一年|隔年).*(?:防晒|致癌)|氧化|发黄|变质|光降解|失效|失活|原型VC|维C精华|抗氧\d*号|A醇|视黄醇|防晒/i,
  pore_keratin_acid:
    /黑头|闭口|粉刺|毛孔|刷酸|果酸|水杨酸|壬二酸|杏仁酸|乳糖酸|溶解|去角质|泥膜|白泥|油痘|控油|祛痘|DUO\+|博乐达|宝拉/i,
  barrier_redness:
    /脂皮|脂溢|玫瑰痤疮|屏障|退红|泛红|敏感肌|敏皮|敏肌|修护霜|修护贴|修护|维稳|神经酰胺|油橄榄|积雪草|泛醇|B5|刺痛|辣脸|色修|白膜|白绷带|特护霜|玉泽|珂润|薇诺娜|敷尔佳/i,
  hydration_lip:
    /嘴唇|唇炎|润唇|干裂|起皮|脱皮|拔干|保湿|干皮|以油养肤|精华油|大白罐|润肤乳|保湿霜|面霜|山茶花油|C乳|玻尿酸|补水|润/i,
  brightening_spot:
    /美白|去黄|提亮|暗沉|色沉|淡斑|痘印|传明酸|烟酰胺|377|熊果苷|原型VC|VC|抗氧|CE|发光|匀亮|淡印/i,
  cleansing_mild:
    /洁面|洗面奶|洗面霜|洗面泡泡|洗颜|卸妆|氨基酸|皂基|假滑|变涩|洗感|至本|芙丽芳丝|溪木源洁面/i,
  antiaging_firm:
    /抗老|抗衰|垮脸|松弛|法令纹|淡纹|紧致|玻色因|胜肽|胶原|贵妇霜|双萃|黑绷带|白绷带|智妍|AGE|古源|小蜜罐|红宝石|塑颜|紫熨斗|面雕/i,
});

// High-precision SKU domain rules (prioritized so cleansers never falsely get oxidation_degrade
// and pure barrier creams never falsely get antiaging_firm)
const SKU_DOMAIN_RULES = Object.freeze({
  oxidation_degrade: /奥克立林|防晒|原型VC|VC精华|抗氧|A醇|视黄醇|CE精华|CEF|杜克CE|修丽可CE|科兰黎.*VC|安热沙|小金瓶/i,
  pore_keratin_acid: /果酸|水杨酸|壬二酸|杏仁酸|乳糖酸|黑头|闭口|粉刺|祛痘|白泥|泥膜|DUO\+|博乐达|宝拉|HFP.*酸|清痘|角质|刷酸/i,
  barrier_redness: /脂皮|脂溢|玫瑰|屏障|退红|泛红|敏感|敏皮|敏肌|修护|维稳|神经酰胺|油橄榄|积雪草|泛醇|B5|色修|白膜|敷尔佳|玉泽|珂润|薇诺娜|特护|白绷带|理肤泉B5|适乐肤|丝塔芙/i,
  hydration_lip: /唇膏|唇炎|润唇|干裂|起皮|保湿霜|保湿乳|大白罐|C乳|面霜|精华油|山茶花油|玻尿酸|Torriden|保湿/i,
  brightening_spot: /美白|去黄|提亮|传明酸|优斐斯|烟酰胺|377|熊果苷|VC|抗氧|淡斑|痘印|色沉|CE精华|修丽可CE/i,
  cleansing_mild: /洁面|洗面奶|洗面霜|洗面泡泡|洗颜|卸妆|芙丽芳丝|至本.*洁面|溪木源.*洁面/i,
  antiaging_firm: /抗老|抗衰|紧致|淡纹|垮脸|松弛|胶原|玻色因|胜肽|A醇|视黄醇|粉胶|金胶|超A|黑绷带|白绷带|智妍|AGE|双萃|贵妇|赫莲娜|雅诗兰黛|娇韵诗|修丽可AGE|欧莱雅.*小蜜罐|古源|红宝石|塑颜|紫熨斗|面雕/i,
});

const L1_PATTERNS = Object.freeze([
  ['habit_reversal', /习惯.*错|一直.*错|别再这样用|用错了|打开方式|正确用法|步骤.*错/],
  ['pitfall_list', /避雷|避坑|红黑榜|值得买|一篇说清|一篇讲清|智商税|踩雷|大实话|速通|最全/],
  ['dupe_or_pk', /\bvs\b|对比|平替|贵替|怎么选|退坑大牌|选谁|区别/i],
  ['simplify_routine', /精简护肤|纯过日子|极简|抛弃.*大牌/],
]);

const L3_VERSION_RE = /改版|新版|旧版|第[一二三四五六七八九十\d]代|真假|批次|换版|升级版/;

const KNOWN_BRAND_TOKENS = [
  '赫莲娜', '雅诗兰黛', '修丽可', '娇韵诗', '理肤泉', '芙丽芳丝', '至本', '溪木源',
  '玉泽', '薇诺娜', '珂润', '丝塔芙', '适乐肤', '敷尔佳', '科颜氏', '林清轩',
  '安热沙', '优斐斯', '科兰黎', '欧莱雅', '瑷尔博士', '古源', 'fresh', 'HFP',
  'Torriden', 'Haa', '博乐达', '宝拉珍选', '达尔肤', 'The Ordinary',
];

function extractHookTextFields(item = {}) {
  const title = String(item.title || item.recent_breakout_title || item.label || '').trim();
  const commentText = String(item.hot_comment_question || item.comment_hotwords || item.top_comment || '').trim();
  const angle = String(item.replicable_angle || item.angle_hint || '').trim();
  const fullText = `${title} ${commentText} ${angle}`.trim();
  return { title, commentText, angle, fullText };
}

export function detectNonSkincareNoise(item = {}) {
  const { title, commentText, fullText } = extractHookTextFields(item);
  if (!title && !commentText) return { is_noise: false, noise_reason: '' };

  const hasSkincareCore = SKINCARE_EFFICACY_RE.test(title) || SKINCARE_EFFICACY_RE.test(fullText);

  // 1. Dream-girl / brother / family / relationship meme without real skincare efficacy substance
  if (MEME_FAMILY_EMOTION_RE.test(fullText)) {
    const titleHasEfficacy = SKINCARE_EFFICACY_RE.test(title);
    const commentHasStrongEfficacy = /成分|配方|浓度|闭口|黑头|痘|泛红|敏肌|脂皮|屏障|抗老|美白|搓泥|拔干|刺激|测评|避雷|避坑|改版/.test(commentText);
    if (!titleHasEfficacy && !commentHasStrongEfficacy) {
      return {
        is_noise: true,
        noise_reason: 'L0_NOISE: 泛情感/梦女梗/家庭日常非护肤干货帖',
      };
    }
  }

  // 2. Celebrity / fandom / PR brand drama without skincare efficacy substance
  const isDramaTitle = CELEBRITY_DRAMA_TITLE_RE.test(title);
  const isFandomComment = CELEBRITY_FANDOM_COMMENT_RE.test(commentText) || CELEBRITY_FANDOM_COMMENT_RE.test(title);
  if (isDramaTitle || isFandomComment) {
    const strongPainpoint = /成分|配方|浓度|闭口|黑头|痘|泛红|退红|敏肌|脂皮|屏障|抗老|美白|搓泥|拔干|刺痛|辣脸|闷痘|改版|变涩|过敏|氧化|致癌|防晒/.test(
      `${title} ${commentText.replace(/代言人|粉丝|艺人|站姐|明星|爱豆|周边|应援/g, '')}`
    );
    if (!strongPainpoint || (!hasSkincareCore && isFandomComment)) {
      return {
        is_noise: true,
        noise_reason: 'L0_NOISE: 明星代言人/饭圈公关争议（无真实护肤痛点）',
      };
    }
  }

  return { is_noise: false, noise_reason: '' };
}

export function matchMechanismDomains(text = '', ruleMap = MECHANISM_DOMAIN_REGEX) {
  const s = String(text || '');
  if (!s) return [];
  const hits = [];
  for (const domain of MECHANISM_DOMAINS) {
    const re = ruleMap[domain];
    if (re && re.test(s)) hits.push(domain);
  }
  return hits;
}

export function extractMentionedBrands(text = '') {
  const s = String(text || '');
  const found = [];
  for (const b of KNOWN_BRAND_TOKENS) {
    if (b.length <= 3 && /^[a-z]+$/i.test(b)) {
      const re = new RegExp(`\\b${b}\\b`, 'i');
      if (re.test(s)) found.push(b);
    } else if (s.toLowerCase().includes(b.toLowerCase())) {
      found.push(b);
    }
  }
  return [...new Set(found)];
}

export function classifyHookTransferability(item = {}) {
  const noise = detectNonSkincareNoise(item);
  if (noise.is_noise) {
    return {
      tier: 'L0_NOISE',
      pattern_family: 'noise_quarantined',
      mechanism_domains: [],
      mentioned_brands: [],
      is_noise: true,
      noise_reason: noise.noise_reason,
    };
  }

  const { title, commentText } = extractHookTextFields(item);
  const titleDomains = matchMechanismDomains(title);
  const allDomains = [...new Set([...titleDomains, ...matchMechanismDomains(`${title} ${commentText}`)])];
  const mentionedBrands = extractMentionedBrands(title);

  // Check L2 strict-mechanism triggers first (these CANNOT be loosely repurposed onto unrelated categories)
  const isStrictSunscreenSafety = /防晒.*(?:放一年|隔年|致癌|过期)|(?:放一年|隔年).*(?:防晒|致癌)|奥克立林/.test(title);
  const isStrictOxidation = /奥克立林|放一年|隔年|致癌|氧化|发黄|变质|光降解/.test(title);
  const isStrictPoreAcid = /黑头|闭口|溶解剂|溶解|刷酸|果酸|水杨酸|壬二酸|粉刺|毛孔/.test(title);
  const isStrictBarrier = /脂皮|脂溢|玫瑰痤疮|烂脸|激素脸/.test(title);
  const isStrictAntiaging = /越累脸越垮|垮脸|松弛|法令纹/.test(title);
  if (isStrictSunscreenSafety || isStrictOxidation || isStrictPoreAcid || isStrictBarrier || isStrictAntiaging) {
    const narrowDomains = matchMechanismDomains(title);
    return {
      tier: 'L2_MECHANISM_BOUND',
      pattern_family: isStrictSunscreenSafety
        ? 'sunscreen_safety_warning'
        : (isStrictOxidation ? 'oxidation_warning' : (isStrictPoreAcid ? 'pore_acid_breakthrough' : (isStrictAntiaging ? 'antiaging_crisis' : 'barrier_crisis'))),
      mechanism_domains: (isStrictAntiaging && !isStrictSunscreenSafety && !isStrictOxidation && !isStrictPoreAcid && !isStrictBarrier)
        ? ['antiaging_firm']
        : (narrowDomains.length
            ? narrowDomains
            : (isStrictOxidation ? ['oxidation_degrade'] : isStrictPoreAcid ? ['pore_keratin_acid'] : ['barrier_redness'])),
      mentioned_brands: mentionedBrands,
      is_noise: false,
      noise_reason: '',
    };
  }

  // Check L1 universal frames (e.g., 原来自己涂护手霜的习惯是错误的, 十年美白心得? -> wait check brightening below)
  for (const [family, re] of L1_PATTERNS) {
    if (re.test(title)) {
      return {
        tier: 'L1_UNIVERSAL_FRAME',
        pattern_family: family,
        mechanism_domains: titleDomains,
        mentioned_brands: mentionedBrands,
        is_noise: false,
        noise_reason: '',
      };
    }
  }

  // Check L3 entity/version locked claims
  if (L3_VERSION_RE.test(title)) {
    return {
      tier: 'L3_ENTITY_LOCKED',
      pattern_family: 'version_or_batch_audit',
      mechanism_domains: allDomains,
      mentioned_brands: mentionedBrands,
      is_noise: false,
      noise_reason: '',
    };
  }

  // Remaining mechanism-specific titles (e.g., brightening/cleansing/antiaging/lip) -> L2_MECHANISM_BOUND
  if (titleDomains.length > 0) {
    return {
      tier: 'L2_MECHANISM_BOUND',
      pattern_family: `domain_${titleDomains[0]}`,
      mechanism_domains: titleDomains,
      mentioned_brands: mentionedBrands,
      is_noise: false,
      noise_reason: '',
    };
  }

  return {
    tier: 'L1_UNIVERSAL_FRAME',
    pattern_family: 'general_experience_frame',
    mechanism_domains: allDomains,
    mentioned_brands: mentionedBrands,
    is_noise: false,
    noise_reason: '',
  };
}

export function inferSkuMechanismDomains(sku = null) {
  if (!sku || typeof sku !== 'object') return [];
  const primaryText = `${sku.brand || ''} ${sku.product_name || sku.name || ''} ${sku.category || ''}`;
  const fullText = `${primaryText} ${sku.top_pain_points || ''} ${sku.version_change_or_promo || ''}`;
  const coreHits = matchMechanismDomains(primaryText, SKU_DOMAIN_RULES);
  const fullHits = matchMechanismDomains(fullText, SKU_DOMAIN_RULES);
  const merged = new Set([...coreHits, ...fullHits]);

  // Guard: pure cleansers/wash-off items should NOT inherit oxidation_degrade or pore_keratin_acid
  const isPureCleanser = /洁面|洗面奶|洗面霜|洗面泡泡|洗颜/.test(primaryText)
    && !/防晒|VC|A醇|水杨酸|果酸|泥膜|去角质/i.test(primaryText);
  if (isPureCleanser) {
    merged.delete('oxidation_degrade');
    merged.delete('antiaging_firm');
    merged.delete('pore_keratin_acid');
  }
  // Guard: pure barrier cream / moisturizer without acids or anti-aging actives should NOT inherit pore_keratin_acid or antiaging_firm
  const isPureBarrierCream = /修护霜|特护霜|润唇膏|大白罐|C乳|珂润|薇诺娜|玉泽|丝塔芙|适乐肤|理肤泉B5/.test(primaryText)
    && !/酸|白泥|泥膜|洁面|DUO\+|祛痘|黑绷带|白绷带|智妍|AGE|小蜜罐|红宝石/i.test(primaryText);
  if (isPureBarrierCream) {
    merged.delete('pore_keratin_acid');
    if (!/A醇|视黄醇|玻色因|胜肽|胶原|抗老|抗衰/i.test(primaryText)) {
      merged.delete('antiaging_firm');
    }
  }
  return [...merged];
}

export function evaluateHookSubjectCompatibility(
  hookMeta,
  sku,
  { contentArchetype = '', hasVersionControversy = false } = {}
) {
  if (!hookMeta || typeof hookMeta !== 'object') {
    return { compatible: true, multiplier: 1.0, reason: 'no_hook_meta' };
  }
  if (hookMeta.tier === 'L0_NOISE' || hookMeta.is_noise) {
    return { compatible: false, multiplier: 0, reason: hookMeta.noise_reason || 'L0_noise_blocked' };
  }

  // Ammo check: version_upgrade_audit requires real version controversy / variant ammo
  if (contentArchetype === 'version_upgrade_audit' && sku) {
    const skuText = `${sku.version_change_or_promo || ''} ${sku.top_pain_points || ''}`;
    const hasVerAmmo = Boolean(hasVersionControversy || sku.has_version_controversy || L3_VERSION_RE.test(skuText));
    if (!hasVerAmmo) {
      return { compatible: false, multiplier: 0, reason: 'missing_real_version_controversy' };
    }
  }

  // L1 frames can legally graft onto any valid skincare SKU
  if (hookMeta.tier === 'L1_UNIVERSAL_FRAME') {
    return { compatible: true, multiplier: 1.0, reason: 'L1_universal_frame_compatible' };
  }

  // Strict L2 mechanism compatibility (hard block when no domain intersection)
  // Extra guard: sunscreen-expiry/carcinogen hooks MUST ONLY bind actual sunscreen SKUs (never serums/capsules!)
  if (hookMeta.tier === 'L2_MECHANISM_BOUND' && sku && Array.isArray(hookMeta.mechanism_domains) && hookMeta.mechanism_domains.length > 0) {
    if (hookMeta.pattern_family === 'sunscreen_safety_warning') {
      const skuCatText = `${sku.sku_id || ''} ${sku.category || ''} ${sku.product_name || sku.name || ''}`;
      if (!/防晒|小金瓶|anessa|mistine|cpb_uv/i.test(skuCatText)) {
        return {
          compatible: false,
          multiplier: 0,
          reason: `L2_sunscreen_safety_mismatch: sku=${sku.sku_id || sku.name || 'unknown'}`,
        };
      }
    }
    const skuDomains = inferSkuMechanismDomains(sku);
    const overlap = hookMeta.mechanism_domains.filter((d) => skuDomains.includes(d));
    if (overlap.length === 0) {
      return {
        compatible: false,
        multiplier: 0,
        reason: `L2_mechanism_mismatch: hook=[${hookMeta.mechanism_domains.join(',')}] vs sku=[${skuDomains.join(',')}]`,
      };
    }
    return {
      compatible: true,
      multiplier: 1.0,
      reason: `L2_mechanism_match:[${overlap.join(',')}]`,
    };
  }

  // L3 entity-locked check: if hook explicitly names a different brand and is not a comparison PK, block mismatch
  if (hookMeta.tier === 'L3_ENTITY_LOCKED' && sku && contentArchetype !== 'dual_sku_pk') {
    const mentioned = Array.isArray(hookMeta.mentioned_brands) ? hookMeta.mentioned_brands : [];
    const skuBrand = String(sku.brand || '').toLowerCase();
    const skuName = String(sku.product_name || sku.name || '').toLowerCase();
    if (mentioned.length > 0) {
      const brandMatches = mentioned.some((b) => skuBrand.includes(b.toLowerCase()) || skuName.includes(b.toLowerCase()));
      if (!brandMatches) {
        return {
          compatible: false,
          multiplier: 0,
          reason: `L3_brand_locked_mismatch: hook_brands=[${mentioned.join(',')}] vs sku_brand=${sku.brand || 'unknown'}`,
        };
      }
    }
  }

  return { compatible: true, multiplier: 1.0, reason: 'compatible' };
}
