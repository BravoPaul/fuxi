/**
 * Huitun skincare hotword cleaner, tokenizer-truncation repairer,
 * format-fit filter, and non-additive concept clusterer.
 *
 * Key invariants:
 *   - NEVER sum raw heats across overlapping substrings (double-counts shared notes).
 *     Score clusters strictly as `max_heat` + `resonance_bonus` from distinct members.
 *   - Every raw hotword has an explicit provenance decision (`kept` / `merged` / `dropped`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizeZhText } from '../lib/text-similarity.mjs';
import {
  canonicalizeBrand,
  inferCategoryFromText,
  inferMechanismDomains,
} from '../catalog/skincare-taxonomy.mjs';

const DICT_PATH = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../verticals/skincare-image-text/dictionaries/hotword-rules.json'
);

function loadHotwordRulesDict() {
  try {
    if (fs.existsSync(DICT_PATH)) {
      return JSON.parse(fs.readFileSync(DICT_PATH, 'utf8'));
    }
  } catch {
    // fallback to defaults below
  }
  return null;
}

const _HOTWORD_DICT = loadHotwordRulesDict();

const TRUNCATION_REPAIR_MAP = (_HOTWORD_DICT?.truncation_repair_map || []).map((r) => ({
  match: new RegExp(r.pattern, r.flags || ''),
  canonical: r.canonical,
  note: r.note || '截断词修复',
}));

const _escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RE_FRAGMENT_OR_NOISE = _HOTWORD_DICT?.fragment_noise_terms?.length
  ? new RegExp(`^(${_HOTWORD_DICT.fragment_noise_terms.map(_escapeRe).join('|')})$`, 'i')
  : /^(双11|双十一|双12|618)$/i;

const RE_PROMO_OR_SPOKESPERSON = new RegExp(_HOTWORD_DICT?.promo_spokesperson_pattern || '代言人|礼盒|套盒|直播间|抽奖|宠粉|免单');
const RE_VIDEO_ONLY_FORMAT = new RegExp(_HOTWORD_DICT?.video_only_pattern || '\\basmr\\b|开箱视频|助眠声|bgm|转场', 'i');
const RE_GENERIC_SINGLE_ROOT = new RegExp(_HOTWORD_DICT?.generic_single_root_pattern || '^(护肤|精华|面霜)$', 'i');

// Ordered concept cluster rules (specific before general)
const CLUSTER_RULES = [
  {
    cluster_id: 'hc_oil_skincare',
    canonical_keyword: '以油养肤',
    category: '精华油/精油',
    signal_class: 'pain_method_trend',
    match: /以油养肤|油养肤|以油养|油养/,
    query_hint: '以油养肤面油怎么选',
    companion_categories: ['精华油/精油', '乳液/面霜', '面部精华'],
    strict_mechanism: true,
    requires_oil_texture: true,
  },
  {
    cluster_id: 'hc_yellow_to_fair',
    canonical_keyword: '黑黄皮逆袭冷白皮',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /黑黄皮逆袭冷白皮|从黑黄皮逆袭冷白皮|黄皮逆袭冷白皮|黑黄皮逆袭|黄皮逆袭|逆袭冷白皮|黑黄皮|如何白到发光|白到发光|变美变白|变白变漂亮/,
    query_hint: '黑黄皮去黄提亮美白怎么选',
    companion_categories: ['面部精华', '化妆水/爽肤水', '身体/手足护理'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_body_brightening',
    canonical_keyword: '全身美白身体护理',
    category: '身体/手足护理',
    signal_class: 'pain_method_trend',
    match: /美白身体护理|美白身体|身体美白|全身美白|手部美白/,
    query_hint: '身体美白提亮护理怎么选',
    companion_categories: ['身体/手足护理'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_rough_dull_skin',
    canonical_keyword: '皮肤粗糙暗沉',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /皮肤粗糙暗沉|粗糙暗沉|皮肤粗糙|暗沉蜡黄|皮肤暗沉蜡黄/,
    query_hint: '皮肤粗糙暗沉怎么护理',
    companion_categories: ['面部精华', '化妆水/爽肤水'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_immersive_routine',
    canonical_keyword: '沉浸式护肤流程',
    category: '其他护肤',
    signal_class: 'pain_method_trend',
    match: /沉浸式护肤/,
    query_hint: '沉浸式晚间护肤步骤顺序',
    companion_categories: ['精华油/精油', '卸妆', '面膜'],
    image_text_note: '图文端转译为桌面/晚间步骤氛围拆解，跳过纯 ASMR 音视频词',
  },
  {
    cluster_id: 'hc_comic_hands',
    canonical_keyword: '漫画手护手养成',
    category: '身体/手足护理',
    signal_class: 'pain_method_trend',
    match: /漫画手养成|漫画手/,
    query_hint: '漫画手护手霜养成步骤',
    companion_categories: ['身体/手足护理'],
  },
  {
    cluster_id: 'hc_water_glow_skin',
    canonical_keyword: '韩女水光肌',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /韩女水光肌|韩女水光|水光肌/,
    query_hint: '秋冬水光肌护肤搭配公式',
    companion_categories: ['面部精华', '面膜', '精华油/精油'],
  },
  {
    cluster_id: 'hc_early_anti_aging',
    canonical_keyword: '抗初老防垮脸',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /抗初老howto|抗初老|抗老垮脸|护肤抗老|初老精华/,
    query_hint: '抗初老精华面霜怎么选',
    companion_categories: ['面部精华', '乳液/面霜'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_oil_mask',
    canonical_keyword: '油敷面膜法',
    category: '面膜',
    signal_class: 'pain_method_trend',
    match: /欧莱雅油敷面膜|油敷面膜|油敷/,
    query_hint: '秋冬油敷面膜怎么选不闷痘',
    companion_categories: ['面膜', '精华油/精油'],
    brand_hint: '欧莱雅',
  },
  {
    cluster_id: 'hc_pore_blackhead',
    canonical_keyword: '不堵塞毛孔去黑头闭口',
    category: '面膜',
    signal_class: 'pain_method_trend',
    match: /不堵塞毛孔|收毛孔去闭口|去黑头闭口|去黑头how|去黑头|毛孔清洁/,
    query_hint: '去黑头闭口不堵塞毛孔步骤',
    companion_categories: ['面膜', '化妆水/爽肤水', '面部精华'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_firm_bright_mask',
    canonical_keyword: '紧致提亮面膜',
    category: '面膜',
    signal_class: 'pain_method_trend',
    match: /紧致提亮面膜|紧致提亮/,
    query_hint: '紧致提亮面膜对比怎么选',
    companion_categories: ['面膜'],
  },
  {
    cluster_id: 'hc_barrier_repair_serum',
    canonical_keyword: '修护精华',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /精华修护|修复精华|修护精华|修护面霜|护肤修护/,
    query_hint: '敏肌修护精华怎么选',
    companion_categories: ['面部精华', '乳液/面霜'],
    strict_mechanism: true,
  },
  {
    cluster_id: 'hc_lrp_b5',
    canonical_keyword: '理肤泉B5胶原精华',
    category: '面部精华',
    signal_class: 'brand_product_surge',
    match: /理肤泉b5胶原精华|理肤泉b5精华|理肤泉b5|b5胶原精华|b5精华|理肤泉/i,
    query_hint: '理肤泉B5精华与修护面霜怎么选',
    companion_categories: ['面部精华', '乳液/面霜'],
    brand_hint: '理肤泉',
  },
  {
    cluster_id: 'hc_el_platinum',
    canonical_keyword: '雅诗兰黛白金黑神话面霜',
    category: '乳液/面霜',
    signal_class: 'brand_product_surge',
    match: /雅诗兰黛白金黑神话面霜|雅诗兰黛黑神话面霜|雅诗兰黛黑神话|黑神话面霜|雅诗兰黛白金|雅诗兰黛/,
    query_hint: '雅诗兰黛热门面霜精华怎么选',
    companion_categories: ['乳液/面霜', '面部精华'],
    brand_hint: '雅诗兰黛',
  },
  {
    cluster_id: 'hc_loreal_revitalift',
    canonical_keyword: '欧莱雅复颜燕窝酸系列',
    category: '乳液/面霜',
    signal_class: 'brand_product_surge',
    match: /欧莱雅复颜燕窝酸礼盒|欧莱雅复颜|复颜燕窝酸|欧莱雅金致驭龄家族|欧莱雅面膜|欧莱雅/,
    query_hint: '欧莱雅抗老系列对比怎么选',
    companion_categories: ['乳液/面霜', '面膜', '面部精华'],
    brand_hint: '欧莱雅',
  },
  {
    cluster_id: 'hc_ysl_night_toner',
    canonical_keyword: 'YSL夜皇后调皮水',
    category: '化妆水/爽肤水',
    signal_class: 'brand_product_surge',
    match: /ysl夜皇后调皮水|夜皇后调皮水|ysl调皮水|ysl夜皇后|调皮水|夜皇后/i,
    query_hint: 'YSL夜皇后调皮水值不值得买',
    companion_categories: ['化妆水/爽肤水'],
    brand_hint: 'YSL',
  },
  {
    cluster_id: 'hc_fresh_creme',
    canonical_keyword: 'fresh古源乳霜',
    category: '乳液/面霜',
    signal_class: 'brand_product_surge',
    match: /fresh古源乳霜|fresh古源|^fresh$/i,
    query_hint: 'fresh古源乳霜和贵妇面霜对比',
    companion_categories: ['乳液/面霜'],
    brand_hint: 'fresh',
  },
  {
    cluster_id: 'hc_osm_mask',
    canonical_keyword: '欧诗漫面膜',
    category: '面膜',
    signal_class: 'brand_product_surge',
    match: /欧诗漫出片面膜|欧诗漫面膜|欧诗漫/,
    query_hint: '欧诗漫出片面膜实测对比',
    companion_categories: ['面膜'],
    brand_hint: '欧诗漫',
  },
  {
    cluster_id: 'hc_farmacy_balm',
    canonical_keyword: 'Farmacy法沫溪卸妆膏',
    category: '卸妆',
    signal_class: 'brand_product_surge',
    match: /farmacy法沫溪|法沫溪卸妆膏|法沫溪|farmacy/i,
    query_hint: '热门卸妆膏乳化不糊眼对比',
    companion_categories: ['卸妆'],
    brand_hint: 'Farmacy',
  },
  {
    cluster_id: 'hc_anua',
    canonical_keyword: 'ANUA鱼腥草系列',
    category: '化妆水/爽肤水',
    signal_class: 'brand_product_surge',
    match: /^anua$|anua防晒|anua/i,
    query_hint: 'ANUA韩系舒缓湿敷怎么选',
    companion_categories: ['化妆水/爽肤水', '防晒'],
    brand_hint: 'ANUA',
  },
  {
    cluster_id: 'hc_olive_young',
    canonical_keyword: 'Olive Young护肤必买',
    category: '其他护肤',
    signal_class: 'pain_method_trend',
    match: /oliveyoung|olive\s*young|olive必买|^olive$/i,
    query_hint: 'Olive Young护肤热门单品盘点',
    companion_categories: ['面膜', '化妆水/爽肤水', '面部精华'],
  },
  {
    cluster_id: 'hc_hand_care',
    canonical_keyword: '秋冬护手霜',
    category: '身体/手足护理',
    signal_class: 'pain_method_trend',
    match: /护手霜|护手/,
    query_hint: '秋冬护手霜不粘腻怎么选',
    companion_categories: ['身体/手足护理'],
  },
  {
    cluster_id: 'hc_cream_antiaging',
    canonical_keyword: '抗老面霜',
    category: '乳液/面霜',
    signal_class: 'pain_method_trend',
    match: /抗老面霜|面霜护肤|雪融霜/,
    query_hint: '秋冬抗老面霜分肤质怎么选',
    companion_categories: ['乳液/面霜'],
  },
  {
    cluster_id: 'hc_collagen_serum',
    canonical_keyword: '胶原精华',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /胶原精华/,
    query_hint: '胶原蛋白精华怎么选不踩雷',
    companion_categories: ['面部精华'],
  },
  {
    cluster_id: 'hc_morning_c_night_a',
    canonical_keyword: '早C晚A',
    category: '面部精华',
    signal_class: 'pain_method_trend',
    match: /早c晚a|c晚a|早c/i,
    query_hint: '早C晚A搭配顺序防翻车',
    companion_categories: ['面部精华', '乳液/面霜'],
  },
  {
    cluster_id: 'hc_sagging_lift',
    canonical_keyword: '面部提升紧致',
    category: '乳液/面霜',
    signal_class: 'pain_method_trend',
    match: /面部提升紧致|提升紧致|垮脸自救|轮廓线条|清晰轮廓线条|小v脸|打造小v脸|v脸/,
    query_hint: '垮脸熬夜提拉紧致护肤怎么做',
    companion_categories: ['面部精华', '乳液/面霜'],
  },
  {
    cluster_id: 'hc_facial_yoga',
    canonical_keyword: '面部瑜伽按摩',
    category: '其他护肤',
    signal_class: 'pain_method_trend',
    match: /面部瑜伽|面部按摩/,
    query_hint: '面部提拉按摩正确手法避坑',
    companion_categories: ['精华油/精油', '乳液/面霜'],
  },
  {
    cluster_id: 'hc_dry_skin_routine',
    canonical_keyword: '干皮秋冬护肤',
    category: '乳液/面霜',
    signal_class: 'pain_method_trend',
    match: /护肤干皮|秋冬护肤|换季护肤/,
    query_hint: '干皮秋冬起皮卡粉精简护肤',
    companion_categories: ['乳液/面霜', '精华油/精油'],
  },
  {
    cluster_id: 'hc_wrong_habit',
    canonical_keyword: '错误的护肤方式',
    category: '其他护肤',
    signal_class: 'pain_method_trend',
    match: /错误的护肤方式|护肤精简|科学护肤/,
    query_hint: '常见错误护肤习惯纠错清单',
    companion_categories: ['洁面', '乳液/面霜'],
  },
  {
    cluster_id: 'hc_cleanse_balm',
    canonical_keyword: '卸妆膏乳化护理',
    category: '卸妆',
    signal_class: 'pain_method_trend',
    match: /卸妆膏/,
    query_hint: '卸妆膏正确乳化防闭口对比',
    companion_categories: ['卸妆'],
  },
  {
    cluster_id: 'hc_neck_lines',
    canonical_keyword: '颈纹护理',
    category: '颈部护理',
    signal_class: 'pain_method_trend',
    match: /颈纹/,
    query_hint: '颈纹护理和面霜涂法怎么选',
    companion_categories: ['颈部护理', '乳液/面霜'],
  },
  {
    cluster_id: 'hc_lip_care',
    canonical_keyword: '唇部干裂护理',
    category: '唇部护理',
    signal_class: 'pain_method_trend',
    match: /唇膏|唇炎|润唇/,
    query_hint: '唇炎干裂润唇膏怎么厚敷',
    companion_categories: ['唇部护理'],
  },
];

function repairToken(rawKw) {
  const s = String(rawKw || '').trim();
  for (const r of TRUNCATION_REPAIR_MAP) {
    if (r.match.test(s)) return { repaired: r.canonical, repairNote: r.note };
  }
  return { repaired: s, repairNote: null };
}

function inferBrandHint(text) {
  const m = String(text || '').match(
    /(雅诗兰黛|兰蔻|赫莲娜|海蓝之谜|修丽可|理肤泉|欧莱雅|科颜氏|olay|适乐肤|珀莱雅|薇诺娜|娇韵诗|资生堂|ysl|fresh|欧诗漫|法沫溪|farmacy|anua|达尔肤|hbn|优时颜|韩束|玉泽|芙丽芳丝|逐本|至本|林清轩|可复美|敷尔佳|珂润|丝塔芙|雅顿|悦木之源|露得清)/i
  );
  return m ? canonicalizeBrand(m[1]) : '';
}

function matchClusterRule(kw) {
  for (const rule of CLUSTER_RULES) {
    if (rule.match.test(kw)) return rule;
  }
  return null;
}

/**
 * Builds cleaned, deduplicated, non-additive concept clusters from Huitun hotwords.
 * Accepts either raw/audited `hotwords` array from `cleaned-signals.json`.
 */
export function buildHotwordClusters(hotwords = [], { minSkincareShare = 25, maxClusters = 25 } = {}) {
  const clusterMap = new Map();
  const droppedNoise = [];
  const normalizedHotwords = [];

  for (const hw of hotwords || []) {
    const rawKw = String(hw.keyword || hw.word || '').trim();
    if (!rawKw) continue;
    const heat = Number(hw.heat_value || 0) || 0;
    const delta = Number(hw.heat_delta_pct || 0) || 0;
    const share = hw.skincare_share_pct !== null && hw.skincare_share_pct !== undefined && hw.skincare_share_pct !== ''
      ? Number(hw.skincare_share_pct)
      : null;
    const boardNotes = hw.board_note_count !== null && hw.board_note_count !== undefined && hw.board_note_count !== ''
      ? Number(hw.board_note_count)
      : null;

    if (RE_VIDEO_ONLY_FORMAT.test(rawKw)) {
      droppedNoise.push({ keyword: rawKw, heat, delta, reason: 'format_mismatch_video_only_asmr' });
      continue;
    }

    const { repaired, repairNote } = repairToken(rawKw);

    if (RE_FRAGMENT_OR_NOISE.test(rawKw) && !repairNote) {
      droppedNoise.push({ keyword: rawKw, heat, delta, reason: 'noise_or_tokenizer_fragment' });
      continue;
    }
    if (RE_PROMO_OR_SPOKESPERSON.test(rawKw)) {
      // Keep record of suspected ad/spokesperson wave instead of silently discarding context
      const brandHint = inferBrandHint(repaired);
      droppedNoise.push({
        keyword: rawKw,
        heat,
        delta,
        reason: 'promo_giftbox_or_spokesperson_campaign',
        brand_hint: brandHint || null,
      });
      continue;
    }
    if (share !== null && Number.isFinite(share) && share < minSkincareShare) {
      droppedNoise.push({ keyword: rawKw, heat, delta, skincare_share_pct: share, reason: `low_skincare_share_lt_${minSkincareShare}` });
      continue;
    }

    const rule = matchClusterRule(repaired) || matchClusterRule(rawKw);
    if (!rule && RE_GENERIC_SINGLE_ROOT.test(repaired)) {
      droppedNoise.push({ keyword: rawKw, heat, delta, reason: 'generic_single_root_too_broad' });
      continue;
    }
    if (!rule && (repaired.length <= 2 && !/[\u4e00-\u9fa5]{2}/.test(repaired))) {
      droppedNoise.push({ keyword: rawKw, heat, delta, reason: 'short_fragment_unmapped' });
      continue;
    }

    const norm = normalizeZhText(repaired);
    const clusterId = rule ? rule.cluster_id : `hc_dyn_${norm}`;
    const canonicalKeyword = rule ? rule.canonical_keyword : repaired;
    const brandHint = rule?.brand_hint || inferBrandHint(repaired) || '';
    const category = rule?.category || inferCategoryFromText(repaired);
    const signalClass = rule?.signal_class || (brandHint ? 'brand_product_surge' : 'pain_method_trend');
    const suspectedAdWave = Boolean(
      signalClass === 'brand_product_surge'
      && delta >= 80
      && (share === null || share >= 90)
    );

    normalizedHotwords.push({
      ev_id: hw.ev_id || null,
      raw_keyword: rawKw,
      repaired_keyword: repaired,
      repair_note: repairNote,
      cluster_id: clusterId,
      canonical_keyword: canonicalKeyword,
      heat_value: heat,
      heat_delta_pct: delta,
      skincare_share_pct: share,
      board_note_count: boardNotes,
      signal_class: signalClass,
      suspected_ad_wave: suspectedAdWave,
    });

    if (!clusterMap.has(clusterId)) {
      clusterMap.set(clusterId, {
        cluster_id: clusterId,
        canonical_keyword: canonicalKeyword,
        category,
        signal_class: signalClass,
        query_hint: rule?.query_hint || `${repaired}怎么选`,
        companion_categories: rule?.companion_categories || (category && category !== '其他护肤' ? [category] : []),
        brand_hint: brandHint,
        image_text_note: rule?.image_text_note || '',
        strict_mechanism: Boolean(rule?.strict_mechanism),
        requires_oil_texture: Boolean(rule?.requires_oil_texture),
        mechanism_domains: inferMechanismDomains(`${canonicalKeyword} ${repaired} ${rule?.query_hint || ''}`),
        max_heat: heat,
        max_delta_pct: delta,
        max_skincare_share_pct: share ?? 0,
        max_board_note_count: boardNotes ?? 0,
        suspected_ad_wave: suspectedAdWave,
        members: [],
        evidence_refs: [],
        memberNorms: new Set(),
      });
    }
    const c = clusterMap.get(clusterId);
    if (heat > c.max_heat) c.max_heat = heat;
    if (delta > c.max_delta_pct) c.max_delta_pct = delta;
    if (share !== null && share > c.max_skincare_share_pct) c.max_skincare_share_pct = share;
    if (boardNotes !== null && boardNotes > c.max_board_note_count) c.max_board_note_count = boardNotes;
    if (suspectedAdWave) c.suspected_ad_wave = true;
    if (!c.brand_hint && brandHint) c.brand_hint = brandHint;
    if (hw.ev_id && !c.evidence_refs.includes(hw.ev_id)) c.evidence_refs.push(hw.ev_id);
    if (!c.memberNorms.has(norm)) {
      c.memberNorms.add(norm);
      c.members.push({
        raw_keyword: rawKw,
        repaired_keyword: repaired,
        repair_note: repairNote,
        heat_value: heat,
        heat_delta_pct: delta,
        skincare_share_pct: share,
        board_note_count: boardNotes,
        ev_id: hw.ev_id || null,
      });
    }
  }

  const clusters = [...clusterMap.values()].map((c) => {
    const distinctMembers = c.memberNorms.size;
    // NON-ADDITIVE resonance scoring: never sum heats of overlapping substrings!
    const resonanceBonus = Math.min(15, Math.max(0, distinctMembers - 1) * 3);
    const heatNorm = Math.min(100, Math.round((Math.log10(Math.max(10, c.max_heat)) - 3) * 40)); // 1k->0, 10k->40, 100k->80
    const surgeBonus = c.max_delta_pct >= 80 ? 20 : c.max_delta_pct >= 50 ? 15 : c.max_delta_pct >= 25 ? 10 : c.max_delta_pct > 0 ? 5 : 0;
    const adWavePenalty = c.suspected_ad_wave ? 6 : 0;
    const clusterScore = Math.max(0, Math.min(100, Math.round(heatNorm * 0.65 + surgeBonus + resonanceBonus - adWavePenalty)));
    const { memberNorms, ...clean } = c;
    return {
      ...clean,
      distinct_member_count: distinctMembers,
      resonance_bonus: resonanceBonus,
      heat_norm: Math.max(0, heatNorm),
      surge_bonus: surgeBonus,
      cluster_score: clusterScore,
      scoring_formula: 'NON_ADDITIVE: max_heat_norm*0.65 + surge_bonus + min(15,(distinct_members-1)*3) - ad_wave_penalty',
    };
  });

  clusters.sort((a, b) => b.cluster_score - a.cluster_score || b.max_heat - a.max_heat);

  // Track short unmapped/unclustered non-rule hotwords for periodic dictionary review
  const unmappedFragments = normalizedHotwords
    .filter((h) => h.cluster_id && String(h.cluster_id).startsWith('hc_dyn_') && String(h.repaired_keyword || '').length <= 6 && !h.repair_note)
    .map((h) => ({ raw_keyword: h.raw_keyword, heat_value: h.heat_value, heat_delta_pct: h.heat_delta_pct, ev_id: h.ev_id }))
    .slice(0, 30);

  return {
    totalRaw: (hotwords || []).length,
    totalKeptNormalized: normalizedHotwords.length,
    totalDropped: droppedNoise.length,
    clusters: clusters.slice(0, maxClusters),
    allClustersCount: clusters.length,
    droppedNoise,
    unmappedFragments,
    normalizedHotwords,
  };
}
