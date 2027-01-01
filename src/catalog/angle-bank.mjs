/**
 * Evergreen Dry-Goods Angle Bank (`src/catalog/angle-bank.mjs`).
 *
 * Single-writer contract:
 *   - Written exclusively by local `collectors/` (import-dry-goods, reverse-harvest,
 *     evergreen-sweep) and pushed one-way to `volc-server`.
 *   - Read-only inside `fuxi` topic engine (`src/engine/*`).
 *   - Stores structured logic skeletons only — NEVER raw article bodies.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/csv.mjs';
import { normalizeZhText } from '../lib/text-similarity.mjs';

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export const ANGLE_SOURCE_LAYERS = Object.freeze([
  'wechat_10w',
  'xhs_evergreen',
  'youtube_evergreen',
  'manual_curated',
]);

export const ANGLE_STATUSES = Object.freeze([
  'verified',
  'draft',
  'deprecated',
]);

export const ANGLE_BANK_RELATIVE_PATH = 'data/catalog/angle-bank.json';

export function resolveAngleBankPath(fuxiRoot) {
  return path.join(fuxiRoot, ANGLE_BANK_RELATIVE_PATH);
}

/**
 * Validates one atomic dry-goods brick against Angle Bank Schema v1.0.
 * Returns { valid: boolean, errors: string[] }.
 */
export function validateAngleBrick(brick) {
  const errors = [];
  if (!brick || typeof brick !== 'object' || Array.isArray(brick)) {
    return { valid: false, errors: ['brick must be a non-null object'] };
  }
  const id = String(brick.angle_id || '').trim();
  if (!id || !/^ANG-[A-Z0-9_-]{3,}$/.test(id)) {
    errors.push(`invalid angle_id "${id}" (expected /^ANG-[A-Z0-9_-]{3,}$/)`);
  }
  if (!ANGLE_SOURCE_LAYERS.includes(brick.source_layer)) {
    errors.push(`invalid source_layer "${brick.source_layer}" (allowed: ${ANGLE_SOURCE_LAYERS.join('|')})`);
  }
  if (!brick.source_ref || typeof brick.source_ref !== 'object') {
    errors.push('missing source_ref object');
  } else if (!String(brick.source_ref.title_origin || '').trim()) {
    errors.push('source_ref.title_origin is required');
  }
  if (!String(brick.core_thesis || '').trim()) {
    errors.push('core_thesis is required');
  }
  if (!Array.isArray(brick.logic_pillars) || brick.logic_pillars.filter((x) => String(x || '').trim()).length === 0) {
    errors.push('logic_pillars must be a non-empty string array');
  }
  if (!Array.isArray(brick.reader_questions)) {
    errors.push('reader_questions must be an array');
  }
  if (!Array.isArray(brick.concept_keys) || brick.concept_keys.length === 0) {
    errors.push('concept_keys must be a non-empty array');
  }
  if (!Array.isArray(brick.skin_tags)) {
    errors.push('skin_tags must be an array');
  }
  if (!Array.isArray(brick.mechanism_domains)) {
    errors.push('mechanism_domains must be an array');
  }
  if (typeof brick.fact_check_required !== 'boolean') {
    errors.push('fact_check_required must be a boolean');
  }
  if (!ANGLE_STATUSES.includes(brick.status)) {
    errors.push(`invalid status "${brick.status}" (allowed: ${ANGLE_STATUSES.join('|')})`);
  }
  // Ensure no raw full article body sneaks in
  if (brick.raw_body || brick.full_text || (typeof brick.core_thesis === 'string' && brick.core_thesis.length > 400)) {
    errors.push('angle brick must store distilled logic skeletons only (no raw_body/full_text, core_thesis <= 400 chars)');
  }
  return { valid: errors.length === 0, errors };
}

export function validateAngleBank(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { valid: false, errors: ['angle-bank document must be an object'] };
  }
  if (!Array.isArray(doc.records)) {
    return { valid: false, errors: ['angle-bank.records must be an array'] };
  }
  const seen = new Set();
  for (let i = 0; i < doc.records.length; i++) {
    const r = doc.records[i];
    const res = validateAngleBrick(r);
    if (!res.valid) {
      errors.push(`records[${i}](${r?.angle_id || '?'}): ${res.errors.join('; ')}`);
    } else if (seen.has(r.angle_id)) {
      errors.push(`duplicate angle_id: ${r.angle_id}`);
    } else {
      seen.add(r.angle_id);
    }
  }
  return { valid: errors.length === 0, errors, count: doc.records.length };
}

export function loadAngleBank(fuxiRoot, { angleBankPath = null, onlyVerified = false } = {}) {
  const target = angleBankPath || resolveAngleBankPath(fuxiRoot);
  if (!target || !fs.existsSync(target)) {
    return { schema_version: '1.0', updatedAt: null, records: [], loadedFrom: null };
  }
  const doc = readJson(target, { schema_version: '1.0', records: [] });
  const records = Array.isArray(doc?.records) ? doc.records : [];
  const filtered = onlyVerified ? records.filter((r) => r && r.status === 'verified') : records;
  return {
    schema_version: doc?.schema_version || '1.0',
    updatedAt: doc?.updatedAt || null,
    records: filtered,
    loadedFrom: target,
  };
}

export function saveAngleBank(fuxiRoot, doc, { angleBankPath = null } = {}) {
  const target = angleBankPath || resolveAngleBankPath(fuxiRoot);
  const out = {
    schema_version: '1.0',
    updatedAt: new Date().toISOString(),
    records: Array.isArray(doc?.records) ? doc.records : [],
  };
  const check = validateAngleBank(out);
  if (!check.valid) {
    throw new Error(`Invalid angle-bank payload: ${check.errors.join(' | ')}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeJsonAtomic(target, out);
  return { path: target, count: out.records.length, updatedAt: out.updatedAt };
}

/**
 * Structured concept/domain keyword dictionary for matching angle bricks without
 * brittle single-character regex collisions.
 */
const CONCEPT_MATCH_TERMS = Object.freeze({
  price_value: ['越贵越好', '平价', '贵价', '性价比', '大牌', '平替', '值不值', '智商税', '混搭', '省钱', '专柜', '贵妇', '价位', 'worth the hype'],
  cleanse_method: ['洗脸', '洁面', '洗面奶', '清洁', '氨基酸', '皂基', '过度清洁', '毛孔', '洗卸', '早晚洁面', 'face wash', 'cleanser'],
  barrier_repair: ['屏障', '修护', '烂脸', '泛红', '刺痛', '维稳', '舒缓', '精简', '干敏', '敏感肌', '敏感', '换季', '神经酰胺', 'b5', '绷带', '面霜', 'skin barrier', 'barrier repair', 'irritated skin', 'damaged barrier', 'ceramide'],
  rosacea_seborrheic: ['玫瑰痤疮', '脂皮', '脂溢', '退红', '红血丝', '脸颊泛红', '壬二酸', 'rosacea'],
  retinoid_tolerance: ['a醇', '视黄醇', '视黄醛', 'a酯', 'a酸', '建立耐受', '刷a', '早c晚a', '翻车', '脱皮', '浓度', '抗老', '淡纹', 'retinol', 'retinoid', 'tretinoin'],
  azelaic_acid: ['壬二酸', '杜鹃花酸', '痘印', '红痘印', '闭口', '祛痘', '黑头', '油痘', 'azelaic'],
  anti_aging: ['抗老', '抗衰', '淡纹', '垮脸', '紧致', '胶原', '玻色因', '胜肽', 'a醇', '视黄醇', '面霜', '精华', 'anti aging', 'anti-aging'],
  brighten_dull: ['美白', '淡斑', '提亮', '暗沉', '去黄', '黄气', '烟酰胺', 'vc', '传明酸', '安白瓶', '小白瓶', '发光', '冷白皮', '黑黄皮', 'brightening', 'dark spot', 'dark mark', 'pigmentation', 'niacinamide', 'dull skin', 'txa'],
  formula_ratio: ['配方', '浓度', '比例', '神经酰胺', '成分表', '复配', '协同', '胆固醇', '游离脂肪酸', '渗透', '工艺', 'science-backed'],
  oil_skincare: ['以油养肤', '精华油', '护肤油', '干皮', '起皮', '卡粉', '秋冬季', '秋冬', '保湿'],
  routine_minimal: ['精简', '沉浸式', '流程', '步骤', '水乳霜', '成套', '早晚', '顺序', '叠加', '叠涂', '搓泥', 'skincare routine'],
  version_audit: ['新版', '旧版', '升级', '改版', '新旧版', '对比', '成分核查', '2.0', '3.0', '4代', '二代', '三代'],
  k_beauty_filter: ['韩女', '水光肌', '韩妆', '跟风', '网红', 'olive', '爆款', '值不值', 'k-beauty', 'korean skincare', 'glass skin'],
  sunscreen_safety: ['防晒', '隔年', '光老化', '致癌', '补涂', '防晒霜', '防晒乳', 'sunscreen'],
  acid_exfoliation: ['刷酸', '水杨酸', '果酸', '杏仁酸', '闭口', '黑头', '去角质', '抛光', '湿敷', 'salicylic', 'glycolic', 'exfoliant'],
});

export function inferConceptKeysFromText(text = '') {
  const s = String(text || '').toLowerCase();
  const matched = [];
  for (const [key, terms] of Object.entries(CONCEPT_MATCH_TERMS)) {
    if (terms.some((t) => s.includes(t.toLowerCase()))) {
      matched.push(key);
    }
  }
  return matched;
}

const DOMAIN_TERM_MAP = Object.freeze({
  barrier_repair: ['屏障', '修护', '泛红', '维稳', '舒缓', '神经酰胺', '玫瑰痤疮', '脂皮', '敏肌', 'barrier', 'irritated'],
  anti_aging: ['抗老', '抗衰', '淡纹', '紧致', '胶原', '玻色因', 'a醇', '视黄醇', '胜肽', 'retinol', 'retinoid', 'anti aging', 'anti-aging'],
  brightening: ['美白', '淡斑', '提亮', '去黄', '暗沉', '烟酰胺', 'vc', '传明酸', '安白瓶', '冷白皮', 'brightening', 'dark spot', 'dark mark', 'pigmentation', 'niacinamide'],
  acne_pore: ['油痘', '闭口', '黑头', '毛孔', '祛痘', '控油', '水杨酸', '果酸', '壬二酸', 'azelaic', 'acne', 'salicylic'],
  cleansing: ['洗脸', '洁面', '洗面奶', '卸妆', '皂基', '氨基酸', 'face wash', 'cleanser'],
  hydration: ['保湿', '补水', '干皮', '起皮', '卡粉', '以油养肤', '面霜', 'moisturizer'],
  sunscreen: ['防晒', 'spf', 'pa', '紫外线', 'sunscreen'],
  general_decision: ['越贵越好', '平价', '贵价', '性价比', '混搭', '成套', '精简', '配方', '新版', '旧版', '升级', '2.0', '3.0', 'science-backed'],
});

export function inferMechanismDomainsFromText(text = '') {
  const s = String(text || '').toLowerCase();
  const out = [];
  for (const [domain, terms] of Object.entries(DOMAIN_TERM_MAP)) {
    if (terms.some((t) => s.includes(t.toLowerCase()))) {
      out.push(domain);
    }
  }
  return out;
}

/**
 * Matches 1..maxMatches verified angle bricks for a candidate seed or text context.
 * Uses structured concept_keys, mechanism_domains, and skin_tags (no single-char noise).
 */
export function matchAnglesForSeed({
  text = '',
  conceptKeys = [],
  mechanismDomains = [],
  skinTags = [],
  angleRecords = [],
  maxMatches = 2,
  minScore = 2.0,
} = {}) {
  const active = (angleRecords || []).filter((r) => r && r.status === 'verified');
  if (active.length === 0) return [];

  const textLower = String(text || '').toLowerCase();
  const seedConcepts = new Set([
    ...conceptKeys,
    ...inferConceptKeysFromText(textLower),
  ]);
  const seedDomains = new Set([
    ...mechanismDomains,
    ...inferMechanismDomainsFromText(textLower),
  ]);
  const seedSkinTags = new Set(skinTags.filter(Boolean));
  const seedNorm = normalizeZhText(text);

  const scored = [];
  for (const brick of active) {
    let score = 0;
    const matchedConcepts = (brick.concept_keys || []).filter((c) => seedConcepts.has(c));
    const matchedDomains = (brick.mechanism_domains || []).filter((d) => seedDomains.has(d));
    const matchedTerms = [];

    // Direct concept overlap (strongest signal)
    score += matchedConcepts.length * 2.5;
    // Domain overlap
    score += matchedDomains.length * 1.2;

    // Specific skin tag compatibility
    const brickSkin = brick.skin_tags || ['all'];
    if (brickSkin.includes('all')) {
      score += 0.3;
    } else if (seedSkinTags.size > 0 && brickSkin.some((t) => seedSkinTags.has(t))) {
      score += 1.5;
    } else if (seedSkinTags.size > 0 && !brickSkin.some((t) => seedSkinTags.has(t))) {
      // Mismatched specific skin brick (e.g. rosacea-only brick on pure oily-acne seed)
      score -= 1.5;
    }

    // Specific pillar / origin token bonus (>=2 normalized chars)
    if (seedNorm.length >= 2) {
      const originNorm = normalizeZhText(brick.source_ref?.title_origin || '');
      if (originNorm.length >= 4 && seedNorm.includes(originNorm.slice(0, 4))) {
        score += 1.5;
        matchedTerms.push(brick.source_ref.title_origin.slice(0, 8));
      }
      for (const p of brick.logic_pillars || []) {
        const pn = normalizeZhText(p);
        if (pn.length >= 2 && seedNorm.includes(pn)) {
          score += 0.8;
          matchedTerms.push(p);
        }
      }
    }

    // Avoid generic matching solely on 'all' + weak domain
    if (matchedConcepts.length === 0 && matchedDomains.length < 2 && matchedTerms.length === 0) {
      continue;
    }
    if (score >= minScore) {
      scored.push({
        angle_id: brick.angle_id,
        source_layer: brick.source_layer,
        source_title: brick.source_ref?.title_origin || '',
        author: brick.source_ref?.author || '',
        proven_metric: brick.proven_metric || '',
        core_thesis: brick.core_thesis,
        logic_pillars: brick.logic_pillars || [],
        reader_questions: brick.reader_questions || [],
        fact_check_required: Boolean(brick.fact_check_required),
        match_score: Math.round(score * 100) / 100,
        matched_concepts: matchedConcepts,
        matched_domains: matchedDomains,
        matched_terms: [...new Set(matchedTerms)],
      });
    }
  }

  scored.sort((a, b) => b.match_score - a.match_score || a.angle_id.localeCompare(b.angle_id));
  return scored.slice(0, maxMatches);
}

export function summarizeAngleBank(doc) {
  const records = Array.isArray(doc?.records) ? doc.records : [];
  const byLayer = {};
  const byStatus = {};
  for (const r of records) {
    byLayer[r.source_layer] = (byLayer[r.source_layer] || 0) + 1;
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  }
  return {
    total: records.length,
    verified: byStatus.verified || 0,
    byLayer,
    byStatus,
  };
}
