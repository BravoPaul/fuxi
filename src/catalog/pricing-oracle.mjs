/**
 * 4-tier SKU Pricing Oracle (`src/catalog/pricing-oracle.mjs`).
 *
 * Priority:
 *   L4 manual_override         -> high confidence
 *   L1 official_flagship       -> high confidence (Huitun /goods/search cleaned)
 *      goods_cleaned_median    -> high/medium confidence
 *   L2 note_text_median        -> medium confidence (extracted from organic note titles/descs/comments)
 *   L3 brand_prior             -> low confidence (known luxury/mid floor guardrail)
 */

import {
  RE_BUNDLE_OR_MULTIPACK_GOODS,
  RE_NON_FULLSIZE_GOODS,
  TIER_RANK,
  canonicalizeBrand,
  findBrandFloor,
} from './skincare-taxonomy.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';

function round2(n) {
  return Math.round(n * 100) / 100;
}

function median(nums = []) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : round2((s[m - 1] + s[m]) / 2);
}

export function inferPriceTierFromCny(cny) {
  const n = Number(cny);
  if (!Number.isFinite(n) || n <= 0) return 'unknown';
  if (n < 150) return '平价<150';
  if (n <= 400) return '中端150-400';
  return '贵妇>400';
}

export function parsePriceRange(priceStr = '', avgPrice = null) {
  const s = String(priceStr ?? '').replace(/[¥￥,\s]/g, '').trim();
  const nums = [];
  const rangeMatch = s.match(/^(\d+(?:\.\d+)?)\s*[~～\-至]\s*(\d+(?:\.\d+)?)$/);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    if (Number.isFinite(a) && a > 0) nums.push(a);
    if (Number.isFinite(b) && b > 0) nums.push(b);
  } else {
    const single = Number(s);
    if (Number.isFinite(single) && single > 0) nums.push(single);
  }
  const avg = Number(String(avgPrice ?? '').replace(/[¥￥,\s]/g, ''));
  if (!nums.length && Number.isFinite(avg) && avg > 0) {
    return { min: avg, max: avg, mid: avg };
  }
  if (!nums.length) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const mid = Number.isFinite(avg) && avg >= min && avg <= max
    ? round2(avg)
    : round2((min + max) / 2);
  return { min, max, mid };
}

function hasTinySampleVolume(title = '', category = '') {
  const ctx = `${category} ${title}`;
  if (/眼部|眼霜|唇部|唇膏|次抛|安瓶|胶囊|祛痘|点涂|DUO\+/i.test(ctx)) {
    return false;
  }
  const matches = [...String(title || '').matchAll(/(\d+(?:\.\d+)?)\s*(ml|mL|ML|g|G|克|毫升)/g)];
  if (!matches.length) return false;
  // Multi-pack like "30支*1.5ml" is full size — check if multiplication sign present
  if (/\*|x|X|×|支|片|袋|组/.test(String(title || ''))) {
    const maxVol = Math.max(...matches.map((m) => Number(m[1])));
    if (maxVol < 10 && /(支|片|袋)/.test(title)) {
      const packMatch = String(title).match(/(\d+)\s*(支|片|袋)/);
      if (packMatch && Number(packMatch[1]) >= 10) return false;
    }
  }
  const maxVol = Math.max(...matches.map((m) => Number(m[1])));
  if (!Number.isFinite(maxVol) || maxVol <= 0) return false;
  if (/面霜|乳霜|洁面|洗面|爽肤水|化妆水|防晒|面膜/.test(ctx) && maxVol < 25) return true;
  if (/精华/.test(ctx) && maxVol < 20) return true;
  return maxVol < 10;
}

const DISTINCT_PRODUCT_TOKENS = [
  '白泥', '双抗', '小金瓶', '智妍', '特护', '黑绷带', '白绷带', '极光', '小黑瓶',
  '小棕瓶', '红宝石', '油橄榄', '水杨酸', '果酸', '传明酸', '大白罐', '小灯泡',
  '神仙水', '色修', '粉胶', '金胶', '小蜜罐', '超红瓶', '小白瓶', '源力', '安白瓶',
  'DUO', 'B5', 'SOD', 'CE', 'AGE', 'A醇', 'VC', '冻干', '紫熨斗', '乳糖酸', '山茶花',
];

const CROSS_CAT_GUARDS = [
  { targetRe: /精华|次抛|安瓶/, rejectRe: /贴片面膜|片装面膜|面膜|洗面奶|洁面乳|洁面膏|洗发水|护发素/ },
  { targetRe: /面霜|乳霜|保湿霜|修护霜|晚霜|日霜|乳液/, rejectRe: /洗面奶|洁面乳|洁面膏|贴片面膜|片装面膜|洗发水|护发素/ },
  { targetRe: /防晒/, rejectRe: /洗面奶|洁面乳|洁面膏|贴片面膜|洗发水|护发素|护手霜/ },
  { targetRe: /爽肤水|化妆水|精萃水|精粹水/, rejectRe: /洗面奶|洁面乳|贴片面膜|护手霜|身体乳/ },
  { targetRe: /洁面|洗面/, rejectRe: /贴片面膜|面霜|护手霜|防晒乳|精华液/ },
];

export function isNoiseGoodsItem(item = {}, { brand = '', productName = '', category = '' } = {}) {
  if (!item || typeof item !== 'object') return true;
  const title = String(item.title || item.goodsName || item.name || '').trim();
  const shop = String(item.shopName || '').trim();
  const itemBrand = String(item.brandName || item.brand || '').trim();
  if (!title) return true;
  if (RE_NON_FULLSIZE_GOODS.test(title)) return true;
  if (RE_BUNDLE_OR_MULTIPACK_GOODS.test(title)) return true;
  if (/非全新|瑕疵不退|效期\d{2}\.\d+|到手\d+片/.test(title)) return true;
  if (/泵头|压嘴|鸭嘴|空瓶|分装|配件|二手|闲置|省钱版|小样|直播号/.test(shop)) return true;
  if (/^other$/i.test(itemBrand) && /适用|替代|替换|泵头|压嘴|盖子/.test(title)) return true;
  const parsed = parsePriceRange(item.price, item.avgPrice);
  if (!parsed || parsed.mid <= 0) return true;
  if (hasTinySampleVolume(title, category)) return true;
  if (brand && itemBrand && !/^other$/i.test(itemBrand)) {
    const b1 = normalizeZhText(canonicalizeBrand(brand));
    const b2 = normalizeZhText(canonicalizeBrand(itemBrand));
    if (b1 && b2 && !b1.includes(b2) && !b2.includes(b1)) {
      // Allow mismatch only if title explicitly contains target brand
      const nt = normalizeZhText(title);
      if (!nt.includes(b1)) return true;
    }
  }
  // Cross-category mismatch guard (e.g., reject 双抗面膜 when pricing 双抗精华)
  const catText = `${category || ''} ${productName || ''}`;
  for (const g of CROSS_CAT_GUARDS) {
    if (g.targetRe.test(category || productName) && g.rejectRe.test(title)) {
      if (!g.rejectRe.test(productName || '')) return true;
    }
  }
  // Product token relevance guard: if canonical productName has distinct tokens, require >=1 in title
  if (productName) {
    const pnUpper = String(productName).toUpperCase();
    const titleUpper = title.toUpperCase();
    const required = DISTINCT_PRODUCT_TOKENS.filter((tok) => pnUpper.includes(tok.toUpperCase()));
    if (required.length > 0 && !required.some((tok) => titleUpper.includes(tok.toUpperCase()))) {
      return true;
    }
    void catText;
  }
  return false;
}

export function scoreShopTrust(shopName = '', brand = '') {
  const shop = String(shopName || '').trim();
  if (!shop) return 1;
  if (/省钱版|闲置|二手|分装|小铺|清仓|临期/.test(shop)) return 0;
  // Downgrade random alphanumeric personal reseller stores (e.g. 阿卫9ir的店, Lyinnnnn7788的店)
  if (/[a-zA-Z]{2,}\d{2,}|\d[a-zA-Z]{2,}|([a-zA-Z])\1{3,}|小红薯[0-9A-Za-z]+/.test(shop) && /的店$/.test(shop)) return 0;
  const normShop = normalizeZhText(shop);
  const canonBrand = normalizeZhText(canonicalizeBrand(brand));
  const coreBrand = canonBrand.replace(/^(hr|dr|la)/i, '');
  const brandHit = Boolean(
    (canonBrand && normShop.includes(canonBrand)) ||
    (coreBrand && coreBrand.length >= 2 && normShop.includes(coreBrand))
  );
  if (brandHit && /旗舰店/.test(shop) && !/海外|代购|免税|甄选/.test(shop)) return 3;
  if (/官方|旗舰店|免税|海外旗舰/.test(shop)) return 2;
  return 1;
}

const CN_APPROX_PRICES = [
  [/四位数|上千|一千多|1千多/, 1200],
  [/三千多|3千多/, 3300],
  [/两千多|二千多|2千多/, 2300],
  [/五六百/, 550],
  [/四五百/, 450],
  [/三四百/, 350],
  [/两三百|二三百/, 250],
  [/一两百|一二百/, 150],
  [/百元|一百多|1百多/, 120],
  [/几十块|几十元|两位数/, 60],
];

export function extractNoteTextPrices(noteTexts = []) {
  const prices = [];
  for (const raw of noteTexts) {
    const s = String(raw || '');
    if (!s) continue;
    // Skip obvious volume/percent numbers by requiring currency prefix/suffix
    for (const m of s.matchAll(/[¥￥]\s*(\d{2,5}(?:\.\d{1,2})?)/g)) {
      const v = Number(m[1]);
      if (v >= 10 && v <= 15000) prices.push(v);
    }
    for (const m of s.matchAll(/(?<!\d)(\d{2,4})\s*(?:块|元|r|RMB|rmb)(?!\s*[gGmMlL片支])/g)) {
      const v = Number(m[1]);
      if (v >= 10 && v <= 15000) prices.push(v);
    }
    for (const [re, approx] of CN_APPROX_PRICES) {
      if (re.test(s)) prices.push(approx);
    }
  }
  return prices;
}

function applyBrandFloorGuard(result, brand) {
  const floor = findBrandFloor(brand);
  if (!floor) return result;
  const currentRank = TIER_RANK[result.price_tier] ?? 0;
  const floorRank = TIER_RANK[floor.floorTier] ?? 0;
  const belowFloorCny = result.price_cny !== null && result.price_cny < floor.floorCny * 0.7;
  if (result.price_tier === 'unknown' || currentRank < floorRank || belowFloorCny) {
    return {
      ...result,
      price_cny: null,
      price_range: `>=${floor.floorCny}`,
      price_tier: floor.floorTier,
      price_source: 'brand_prior',
      price_confidence: 'low',
      floor_guard_applied: true,
    };
  }
  return result;
}

export function resolveSkuPrice({
  brand = '',
  productName = '',
  category = '',
  goodsItems = [],
  noteTexts = [],
  existingOverride = null,
  existingTier = '',
  nowIso = new Date().toISOString(),
} = {}) {
  // L4: Manual override always wins
  if (existingOverride && (Number(existingOverride.price_cny) > 0 || existingOverride.price_tier)) {
    const cny = Number(existingOverride.price_cny) > 0 ? round2(Number(existingOverride.price_cny)) : null;
    const tier = existingOverride.price_tier || inferPriceTierFromCny(cny);
    return {
      price_cny: cny,
      price_range: existingOverride.price_range || (cny ? cny.toFixed(2) : tier),
      price_tier: tier,
      price_source: 'manual_override',
      price_confidence: 'high',
      matched_shop: existingOverride.note || 'manual_override',
      sample_count: 1,
      floor_guard_applied: false,
      price_checked_at: nowIso,
    };
  }

  // L1: Huitun /goods/search cleaned full-size items
  const floor = findBrandFloor(brand);
  const cleaned = [];
  for (const item of goodsItems) {
    if (isNoiseGoodsItem(item, { brand, productName, category })) continue;
    const parsed = parsePriceRange(item.price, item.avgPrice);
    if (!parsed) continue;
    const trust = scoreShopTrust(item.shopName, brand);
    if (trust === 0) continue;
    // Reject obvious sample/accessory price below 55% of known brand floor
    if (floor && parsed.mid < floor.floorCny * 0.55) continue;
    cleaned.push({ item, parsed, trust });
  }

  if (cleaned.length > 0) {
    // Skip wide multi-spec single-listing selectors (e.g. 326~990 covering 1-box vs 3-box) when narrower listings exist
    const tightItems = cleaned.filter((x) => !(x.parsed.min > 0 && x.parsed.max >= x.parsed.min * 2.0));
    const effectiveCleaned = tightItems.length > 0 ? tightItems : cleaned;

    effectiveCleaned.sort((a, b) => b.trust - a.trust || (Number(b.item.noteNum30) || 0) - (Number(a.item.noteNum30) || 0));
    let topTrust = effectiveCleaned[0].trust;
    let pool = effectiveCleaned.filter((x) => x.trust === topTrust);

    // Cross-trust sanity check: drop single bogus high-trust outlier > 2.5x median of other valid items
    if (pool.length === 1 && effectiveCleaned.length >= 2) {
      const others = effectiveCleaned.filter((x) => x !== pool[0]);
      const otherMed = median(others.map((x) => x.parsed.mid));
      if (otherMed && otherMed > 0 && pool[0].parsed.mid > otherMed * 2.5) {
        const filteredCleaned = others;
        filteredCleaned.sort((a, b) => b.trust - a.trust || (Number(b.item.noteNum30) || 0) - (Number(a.item.noteNum30) || 0));
        topTrust = filteredCleaned[0].trust;
        pool = filteredCleaned.filter((x) => x.trust === topTrust);
      }
    }

    // Outlier bundle protection within same trust pool (e.g., official shop [379, 648] -> keep single-bottle 379)
    if (pool.length >= 2) {
      const sortedMids = pool.map((x) => x.parsed.mid).sort((a, b) => a - b);
      const minMid = sortedMids[0];
      const maxMid = sortedMids[sortedMids.length - 1];
      if (minMid > 0 && maxMid >= minMid * 1.55) {
        const singleBottlePool = pool.filter((x) => x.parsed.mid < minMid * 1.55);
        if (singleBottlePool.length > 0) pool = singleBottlePool;
      }
    }

    const mids = pool.map((x) => x.parsed.mid);
    const medPrice = median(mids);
    const minP = Math.min(...pool.map((x) => x.parsed.min));
    const maxP = Math.max(...pool.map((x) => x.parsed.max));
    const source = topTrust >= 3 ? 'official_flagship' : 'goods_cleaned_median';
    const confidence = topTrust >= 2 || pool.length >= 2 ? 'high' : 'medium';
    const res = {
      price_cny: medPrice,
      price_range: minP === maxP ? minP.toFixed(2) : `${minP.toFixed(2)}~${maxP.toFixed(2)}`,
      price_tier: inferPriceTierFromCny(medPrice),
      price_source: source,
      price_confidence: confidence,
      matched_shop: String(pool[0].item.shopName || ''),
      sample_count: pool.length,
      floor_guard_applied: false,
      price_checked_at: nowIso,
    };
    return applyBrandFloorGuard(res, brand);
  }

  // L2: Note text / comment price mentions median
  const notePrices = extractNoteTextPrices(noteTexts).filter((p) => !floor || p >= floor.floorCny * 0.55);
  if (notePrices.length > 0) {
    const medNote = median(notePrices);
    const res = {
      price_cny: medNote,
      price_range: `~${medNote.toFixed(0)}`,
      price_tier: inferPriceTierFromCny(medNote),
      price_source: 'note_text_median',
      price_confidence: 'medium',
      matched_shop: '',
      sample_count: notePrices.length,
      floor_guard_applied: false,
      price_checked_at: nowIso,
    };
    return applyBrandFloorGuard(res, brand);
  }

  // L3: Known brand floor guardrail prior
  if (floor) {
    return {
      price_cny: null,
      price_range: `>=${floor.floorCny}`,
      price_tier: floor.floorTier,
      price_source: 'brand_prior',
      price_confidence: 'low',
      matched_shop: '',
      sample_count: 0,
      floor_guard_applied: true,
      price_checked_at: nowIso,
    };
  }

  // Keep existing verified tier only as low-confidence fallback if explicitly known
  if (existingTier && TIER_RANK[existingTier] > 0) {
    return {
      price_cny: null,
      price_range: existingTier,
      price_tier: existingTier,
      price_source: 'brand_prior',
      price_confidence: 'low',
      matched_shop: '',
      sample_count: 0,
      floor_guard_applied: false,
      price_checked_at: nowIso,
    };
  }

  return {
    price_cny: null,
    price_range: '',
    price_tier: 'unknown',
    price_source: 'brand_prior',
    price_confidence: 'low',
    matched_shop: '',
    sample_count: 0,
    floor_guard_applied: false,
    price_checked_at: nowIso,
  };
}
