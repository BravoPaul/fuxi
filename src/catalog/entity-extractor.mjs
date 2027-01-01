/**
 * Skincare entity extractor (`src/catalog/entity-extractor.mjs`).
 * Extracts normalized SKU candidates and skincare action/method/habit candidates
 * from Huitun hotwords, note lists, and goods listings — matching existing catalog
 * aliases first to avoid duplicate dirty records.
 */

import {
  RE_GENERIC_UNBRANDED_SKU,
  RE_GIVEAWAY_CHALLENGE,
  RE_NON_FULLSIZE_GOODS,
  RE_NON_SKINCARE_EXCLUDE,
  RE_SEO_EFFICACY_FILLER,
  RE_SKINCARE_CATEGORY_WORDS,
  canonicalizeBrand,
  detectHasAcid,
  inferCategoryFromText,
  inferMechanismDomains,
  inferSeasonality,
  isKnownSkincareBrand,
  slugifyEntityId,
} from './skincare-taxonomy.mjs';
import { isNoiseGoodsItem, parsePriceRange, scoreShopTrust } from './pricing-oracle.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';
import { VERTICAL_CONFIG } from '../../verticals/skincare-image-text/config.mjs';

function buildExistingSkuMatcher(existingSkus = []) {
  const entries = [];
  for (const s of existingSkus) {
    const tokens = [
      s.canonical_name,
      `${s.brand}${s.canonical_name}`,
      ...(s.aliases || []),
    ]
      .map((t) => ({ raw: String(t || '').trim(), norm: normalizeZhText(t) }))
      .filter((t) => t.norm.length >= 2);
    for (const tok of tokens) {
      entries.push({ sku: s, norm: tok.norm, len: tok.norm.length });
    }
  }
  entries.sort((a, b) => b.len - a.len);
  return (text = '') => {
    const nt = normalizeZhText(text);
    if (!nt) return null;
    for (const e of entries) {
      if (nt.includes(e.norm)) return e.sku;
    }
    return null;
  };
}

const RE_CANDIDATE_PRODUCT_NOUN = /([\u4e00-\u9fa5A-Za-z0-9.]{1,8}(?:水喷雾|喷雾|面霜|乳霜|保湿霜|修护霜|晚霜|日霜|精华露|精华液|精华油|精华|肌底液|次抛|安瓶|爽肤水|化妆水|精萃水|精粹水|极光水|神仙水|洁面乳|洁面膏|洁面泡|洗面奶|洗面霜|卸妆油|卸妆膏|卸妆水|洁肤液|防晒霜|防晒乳|泥膜|面膜|眼霜|身体乳|护手霜|润肤脂|润唇膏|唇膏|唇霜|颈霜|敷料|胶原棒|黑绷带|白绷带|小棕瓶|小黑瓶|小灯泡|红宝石|双抗|源力|特护霜|小蜜罐|超红瓶|小白瓶|智妍|紫熨斗|大白罐|发光水|色修|白泥|高保湿|奶罐|双萃))/i;

const RE_HEX_OR_NUMERIC_ID = /^(?:[a-f0-9]{16,}|\d+)$/i;
const RE_COLLOQUIAL_NAME_NOISE = /(?:的|这瓶|这支|这款|那瓶|可用|能用|我丢|真正|值得买|以下|以上|全世界|就会|爱上|绝了|救命|到底|怎么|哪些|什么|合集|盘点|大赏|双十二|双十一|脂皮|油皮|干皮|敏肌|敏皮|痘肌|学生党|姐妹|女生|过就|谁懂|挖到|后悔|扒一扒|消耗|大牌|值不值|踩雷|避坑|真假|红黑榜|种草|开箱|回购|必买|好用|推荐|测评|实测|功课|对比|横评|攻略|榜单|平替)/;

export function cleanCandidateName(title = '', brand = '') {
  let s = String(title || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:ml|mL|ML|g|G|克|毫升|支|片|袋|装)/g, ' ')
    .replace(/惊喜派送中?|陪你皮实|陪你|送你|扒一扒|消耗|打卡|开箱|实测|空瓶|避雷|避坑|踩雷|红黑榜|值不值|合集|盘点|大牌|推荐|种草|测评|好用|分享|必买|回购|真心话|真实评价|自用|正品|现货|新款|老款|升级|男女|适用|限量|礼盒|买一送一|前\d+名|包邮/g, ' ')
    .replace(RE_SEO_EFFICACY_FILLER, ' ')
    .replace(/[!！?？|｜/\\,，.。~～#*+]+/g, ' ')
    .replace(/\s+/g, '')
    .trim();
  const b = canonicalizeBrand(brand);
  if (b) {
    s = s.replace(new RegExp(b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '').trim();
  }
  const m = s.match(RE_CANDIDATE_PRODUCT_NOUN);
  if (!m) return '';
  const cleaned = m[1].trim();
  if (RE_GENERIC_UNBRANDED_SKU.test(cleaned)) return '';
  if (RE_COLLOQUIAL_NAME_NOISE.test(cleaned)) return '';
  return cleaned;
}

function toBrandList(val) {
  let arr = [];
  if (!val) return [];
  if (Array.isArray(val)) arr = val.map((x) => (typeof x === 'object' ? (x?.name || x?.brandName || '') : String(x)));
  else if (typeof val === 'string') arr = val.split(/[,，、|/\s]+/);
  else if (typeof val === 'object') arr = Object.values(val).map((x) => String(x || ''));
  return arr
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 2 && !RE_HEX_OR_NUMERIC_ID.test(s));
}

function isCleanSkincareText(text = '') {
  const s = String(text || '').trim();
  if (!s) return false;
  if (RE_NON_SKINCARE_EXCLUDE.test(s)) return false;
  if (RE_GIVEAWAY_CHALLENGE.test(s)) return false;
  if (VERTICAL_CONFIG.RE_NOISE_CONTAINS.test(s)) return false;
  if (VERTICAL_CONFIG.RE_CELEB_OR_PROMO.test(s)) return false;
  return true;
}

export function extractSkincareSkuCandidates({
  notes = [],
  hotwords = [],
  goods = [],
  existingSkus = [],
} = {}) {
  const matchExisting = buildExistingSkuMatcher(existingSkus);
  const buckets = new Map();

  const touch = (key, payload) => {
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, {
        ...payload,
        mentions: payload.mentions || 1,
        max_organic_likes: payload.max_organic_likes || 0,
        note_refs: payload.note_ref ? [payload.note_ref] : [],
        channels: new Set([payload.discovered_from || 'viral_note']),
      });
      return;
    }
    prev.mentions += payload.mentions || 1;
    prev.max_organic_likes = Math.max(prev.max_organic_likes, payload.max_organic_likes || 0);
    if (payload.note_ref && prev.note_refs.length < 5) {
      prev.note_refs.push(payload.note_ref);
    }
    if (payload.from_goods_radar_verified) prev.from_goods_radar_verified = true;
    prev.channels.add(payload.discovered_from || 'viral_note');
  };

  // 1) Notes (searchV2 / hotNoteV2 / viral slice)
  for (const n of notes) {
    const title = String(n.title || '').trim();
    const desc = String(n.desc || n.note_desc || '').trim();
    const fullText = `${title} ${desc}`;
    if (!isCleanSkincareText(title)) continue;
    const isAd = Boolean(n.isAd === true || n.isAd === 1 || n.businessNote === true || (n.cooperateBind && String(n.cooperateBind) !== '0'));
    const likes = Number(n.like ?? n.likes ?? 0) || 0;
    const organicLikes = isAd ? 0 : likes;
    const noteRef = n.noteId
      ? { ev_id: `HT-${n.noteId}`, title: title.slice(0, 48), note_url: String(n.note_url || ''), likes, slr: likes > 0 ? Math.round(((Number(n.coll ?? n.saves ?? 0) || 0) / likes) * 1000) / 1000 : null }
      : null;

    const relatBrands = toBrandList(n.relatBrands);
    const noteBrands = toBrandList(n.brand);
    const anchorBrands = toBrandList(n.sku_anchor);
    const existing = matchExisting(`${title} ${relatBrands.join(' ')} ${noteBrands.join(' ')}`);
    if (existing) {
      touch(`existing::${existing.sku_id}`, {
        matched_existing_sku_id: existing.sku_id,
        brand: existing.brand,
        canonical_name: existing.canonical_name,
        category_l2: existing.category_l2,
        discovered_from: 'viral_note',
        max_organic_likes: organicLikes,
        note_ref: noteRef,
      });
      continue;
    }

    // Prefer Huitun relatBrands dictionary (real names) over n.brand (often hex IDs array)
    const rawBrands = [...new Set([...relatBrands.slice(0, 2), ...noteBrands.slice(0, 2), ...anchorBrands])];
    for (const rb of rawBrands) {
      const brand = canonicalizeBrand(rb);
      if (!brand || brand.length < 2) continue;
      if (RE_NON_SKINCARE_EXCLUDE.test(brand)) continue;
      const prodName = cleanCandidateName(title, brand);
      if (!prodName || prodName.length < 2) continue;
      if (!RE_SKINCARE_CATEGORY_WORDS.test(prodName) && !RE_SKINCARE_CATEGORY_WORDS.test(title)) continue;
      if (RE_NON_FULLSIZE_GOODS.test(prodName)) continue;
      if (RE_GENERIC_UNBRANDED_SKU.test(prodName)) continue;
      if (!VERTICAL_CONFIG.RE_SKINCARE_DOMAIN.test(`${brand} ${prodName} ${title}`)) continue;

      const key = `new::${normalizeZhText(brand)}::${normalizeZhText(prodName)}`;
      const cat = inferCategoryFromText(`${prodName} ${title}`);
      touch(key, {
        matched_existing_sku_id: null,
        sku_id: slugifyEntityId('sku', brand, prodName),
        brand,
        canonical_name: prodName,
        aliases: [`${brand}${prodName}`],
        category_l2: cat,
        has_acid: detectHasAcid(`${brand} ${prodName} ${fullText}`),
        mechanism_domains: inferMechanismDomains(`${brand} ${prodName} ${title}`),
        seasonality: inferSeasonality(cat, `${prodName} ${title}`),
        discovered_from: 'viral_note',
        max_organic_likes: organicLikes,
        note_ref: noteRef,
      });
      break;
    }
  }

  // 2) Hotwords (tagId=157 skincare hotwords board)
  for (const hw of hotwords) {
    const kw = String(hw.keyword || hw.word || hw.name || '').trim();
    if (!kw || !isCleanSkincareText(kw)) continue;
    if (VERTICAL_CONFIG.RE_NOISE_HOTWORD.test(kw)) continue;
    if (RE_NON_FULLSIZE_GOODS.test(kw)) continue;
    const existing = matchExisting(kw);
    if (existing) {
      touch(`existing::${existing.sku_id}`, {
        matched_existing_sku_id: existing.sku_id,
        brand: existing.brand,
        canonical_name: existing.canonical_name,
        category_l2: existing.category_l2,
        discovered_from: 'hotword',
        mentions: 2,
      });
      continue;
    }
    const brandMatch = kw.match(VERTICAL_CONFIG.RE_BRAND_ACTIVE);
    if (brandMatch && RE_SKINCARE_CATEGORY_WORDS.test(kw)) {
      const brand = canonicalizeBrand(brandMatch[0]);
      if (!brand || /^a醇|早c|烟酰胺|水杨酸|杏仁酸|壬二酸|果酸|甘醇酸|传明酸|熊果苷|vc|b5|玻色因|神经酰胺$/i.test(brand)) {
        continue;
      }
      const prodName = cleanCandidateName(kw, brand);
      if (!prodName || RE_GENERIC_UNBRANDED_SKU.test(prodName) || prodName.length < 2) continue;
      const key = `new::${normalizeZhText(brand)}::${normalizeZhText(prodName)}`;
      const cat = inferCategoryFromText(kw);
      touch(key, {
        matched_existing_sku_id: null,
        sku_id: slugifyEntityId('sku', brand, prodName),
        brand,
        canonical_name: prodName,
        aliases: [kw],
        category_l2: cat,
        has_acid: detectHasAcid(kw),
        mechanism_domains: inferMechanismDomains(kw),
        seasonality: inferSeasonality(cat, kw),
        discovered_from: 'hotword',
        mentions: 1,
      });
    }
  }

  // 3) Goods radar (strictly reject white-label spam & non-fullsize items!)
  for (const g of goods) {
    const title = String(g.title || '').trim();
    if (!isCleanSkincareText(title)) continue;
    if (isNoiseGoodsItem(g, {})) continue;
    const rawBrand = canonicalizeBrand(g.brandName || '');
    if (!rawBrand) continue;
    const trust = scoreShopTrust(g.shopName, rawBrand);
    const knownBrand = isKnownSkincareBrand(rawBrand);
    const noteNum30 = Number(g.noteNum30 || 0) || 0;
    // Tighter goods_radar bar: content field is the primary discovery engine
    if (!knownBrand && !(trust >= 3 && noteNum30 >= 150)) continue;
    const parsed = parsePriceRange(g.price, g.avgPrice);
    if (!parsed || parsed.mid < 15) continue;

    const existing = matchExisting(`${rawBrand} ${title}`);
    if (existing) {
      touch(`existing::${existing.sku_id}`, {
        matched_existing_sku_id: existing.sku_id,
        brand: existing.brand,
        canonical_name: existing.canonical_name,
        category_l2: existing.category_l2,
        discovered_from: 'goods_radar',
        from_goods_radar_verified: true,
        mentions: 1,
      });
      continue;
    }
    const prodName = cleanCandidateName(title, rawBrand);
    if (!prodName || prodName.length < 2 || RE_GENERIC_UNBRANDED_SKU.test(prodName)) continue;
    const cat = inferCategoryFromText(`${prodName} ${title}`);
    const key = `new::${normalizeZhText(rawBrand)}::${normalizeZhText(prodName)}`;
    touch(key, {
      matched_existing_sku_id: null,
      sku_id: slugifyEntityId('sku', rawBrand, prodName),
      brand: rawBrand,
      canonical_name: prodName,
      aliases: [`${rawBrand}${prodName}`],
      category_l2: cat,
      has_acid: detectHasAcid(`${prodName} ${title}`),
      mechanism_domains: inferMechanismDomains(`${prodName} ${title}`),
      seasonality: inferSeasonality(cat, `${prodName} ${title}`),
      discovered_from: 'goods_radar',
      from_goods_radar_verified: trust >= 2 && noteNum30 >= 30,
      mentions: 1,
      seed_goods_item: g,
    });
  }

  return [...buckets.values()].map((b) => ({
    ...b,
    channels: [...b.channels],
    discovered_from: b.channels.has('hotword') ? 'hotword' : b.channels.has('viral_note') ? 'viral_note' : b.discovered_from,
  }));
}

const RE_ACTION_DISCOVERY = /(每天|早晚|睡前|洗完脸|涂完|正确|千万别|不要)?([\u4e00-\u9fa5A-Za-z0-9]{1,6}(?:按摩|拨筋|湿敷|乳化|刷酸|早[Cc]晚[Aa]|以油养肤|油敷法|精简护肤|洗脸|擦脸|防晒成膜|补涂防晒|去角质|去黑头|挤痘|针清|厚敷|叠涂|防搓泥|建立耐受|三明治护肤))/;

function classifyActionType(name = '') {
  if (/早[Cc]晚[Aa]|顺序|叠涂|搓泥|成膜|补涂|搭配/.test(name)) return 'routine_order';
  if (/刷酸|以油养肤|精简护肤|耐受|油敷/.test(name)) return 'ingredient_principle';
  if (/洗脸|擦脸|枕套|熬夜|水温|舔唇|撕皮|毛巾|洗脸巾/.test(name)) return 'lifestyle_habit';
  return 'hands_on_technique';
}

export function extractSkincareActionCandidates({
  notes = [],
  hotwords = [],
  existingActions = [],
} = {}) {
  const existingMatchEntries = [];
  for (const a of existingActions) {
    for (const tok of [a.canonical_name, ...(a.aliases || [])]) {
      const norm = normalizeZhText(tok);
      if (norm.length >= 2) existingMatchEntries.push({ action: a, norm, len: norm.length });
    }
  }
  existingMatchEntries.sort((a, b) => b.len - a.len);

  const matchExistingAction = (text = '') => {
    const nt = normalizeZhText(text);
    for (const e of existingMatchEntries) {
      if (nt.includes(e.norm)) return e.action;
    }
    return null;
  };

  const buckets = new Map();
  const touch = (key, payload) => {
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, {
        ...payload,
        notes_30d: 1,
        max_organic_likes: payload.max_organic_likes || 0,
        note_refs: payload.note_ref ? [payload.note_ref] : [],
      });
      return;
    }
    prev.notes_30d += 1;
    prev.max_organic_likes = Math.max(prev.max_organic_likes, payload.max_organic_likes || 0);
    if (payload.note_ref && prev.note_refs.length < 5) prev.note_refs.push(payload.note_ref);
  };

  const items = [
    ...notes.map((n) => ({
      text: String(n.title || '').trim(),
      likes: n.isAd || n.businessNote ? 0 : (Number(n.like ?? n.likes ?? 0) || 0),
      noteRef: n.noteId ? { ev_id: `HT-${n.noteId}`, title: String(n.title || '').slice(0, 48), note_url: String(n.note_url || ''), likes: Number(n.like ?? n.likes ?? 0) || 0 } : null,
      source: 'viral_note',
    })),
    ...hotwords.map((h) => ({
      text: String(h.keyword || h.word || h.name || '').trim(),
      likes: 0,
      noteRef: null,
      source: 'hotword',
    })),
  ];

  for (const it of items) {
    if (!it.text || !isCleanSkincareText(it.text)) continue;
    if (/医美|注射|热玛吉|超声炮|手术/.test(it.text)) continue;
    const matched = matchExistingAction(it.text);
    if (matched) {
      touch(`existing::${matched.action_id}`, {
        matched_existing_action_id: matched.action_id,
        canonical_name: matched.canonical_name,
        max_organic_likes: it.likes,
        note_ref: it.noteRef,
      });
      continue;
    }
    const m = it.text.match(RE_ACTION_DISCOVERY);
    if (!m) continue;
    const phrase = `${m[1] && /每天|早晚|睡前/.test(m[1]) ? m[1] : ''}${m[2]}`.trim();
    if (phrase.length < 3 || phrase.length > 14) continue;
    if (!VERTICAL_CONFIG.RE_SKINCARE_DOMAIN.test(`${phrase} ${it.text}`)) continue;
    const key = `new::${normalizeZhText(phrase)}`;
    const type = classifyActionType(phrase);
    const requiresFace = /按摩|拨筋|湿敷|涂脸|敷脸|撕拉/.test(phrase);
    touch(key, {
      matched_existing_action_id: null,
      action_id: slugifyEntityId('act', '', phrase),
      canonical_name: phrase,
      aliases: [phrase],
      action_type: type,
      visual_demo_mode: requiresFace ? 'requires_face_demo' : (type === 'hands_on_technique' ? 'hands_or_diagram_ok' : 'pure_chart_text_ok'),
      no_face_reframe_allowed: true,
      recommended_stance_bias: /挤痘|针清|过度|误区|翻车|不要|千万别/.test(phrase) ? 'myth_bust_preferred' : 'tutorial_preferred',
      mechanism_domains: inferMechanismDomains(`${phrase} ${it.text}`),
      target_skin_concerns: [],
      involves_acid_or_exfoliation: detectHasAcid(`${phrase} ${it.text}`),
      compliance_risk: /挤痘|针清|刷酸/.test(phrase) ? 'medium' : 'low',
      compliance_guardrail: '聚焦居家日常护肤安全边界，禁作医疗承诺',
      sku_binding_mode: type === 'lifestyle_habit' ? 'standalone_only' : 'optional_companion',
      companion_categories: type === 'lifestyle_habit' ? [] : [inferCategoryFromText(it.text)].filter((c) => c !== '其他护肤'),
      search_queries: [phrase],
      discovered_from: it.source,
      max_organic_likes: it.likes,
      note_ref: it.noteRef,
    });
  }

  return [...buckets.values()];
}
