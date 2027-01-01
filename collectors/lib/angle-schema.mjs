/**
 * Self-contained Angle Bank Schema v1.0 validator & skeleton distiller for `collectors/`.
 * ZERO imports from `src/engine/*` — strict contract decoupling.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ALLOWED_SOURCE_LAYERS = new Set([
  'wechat_10w',
  'xhs_evergreen',
  'youtube_evergreen',
  'manual_curated',
]);

export const ALLOWED_STATUSES = new Set(['verified', 'draft', 'deprecated']);

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function validateBrick(brick) {
  const errors = [];
  if (!brick || typeof brick !== 'object' || Array.isArray(brick)) {
    return { valid: false, errors: ['brick must be an object'] };
  }
  const id = String(brick.angle_id || '').trim();
  if (!/^ANG-[A-Z0-9_-]{3,}$/.test(id)) {
    errors.push(`invalid angle_id "${id}"`);
  }
  if (!ALLOWED_SOURCE_LAYERS.has(brick.source_layer)) {
    errors.push(`invalid source_layer "${brick.source_layer}"`);
  }
  if (!brick.source_ref || !String(brick.source_ref.title_origin || '').trim()) {
    errors.push('source_ref.title_origin required');
  }
  if (!String(brick.core_thesis || '').trim()) {
    errors.push('core_thesis required');
  }
  if (!Array.isArray(brick.logic_pillars) || brick.logic_pillars.length === 0) {
    errors.push('logic_pillars must be non-empty array');
  }
  if (!Array.isArray(brick.concept_keys) || brick.concept_keys.length === 0) {
    errors.push('concept_keys must be non-empty array');
  }
  if (!ALLOWED_STATUSES.has(brick.status)) {
    errors.push(`invalid status "${brick.status}"`);
  }
  if (brick.raw_body || brick.full_text || String(brick.core_thesis || '').length > 400) {
    errors.push('raw body forbidden; core_thesis must be <= 400 chars');
  }
  return { valid: errors.length === 0, errors };
}

export function validateBank(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.records)) {
    return { valid: false, errors: ['angle-bank.records must be an array'] };
  }
  const seen = new Set();
  doc.records.forEach((r, i) => {
    const res = validateBrick(r);
    if (!res.valid) errors.push(`records[${i}]: ${res.errors.join('; ')}`);
    else if (seen.has(r.angle_id)) errors.push(`duplicate angle_id: ${r.angle_id}`);
    else seen.add(r.angle_id);
  });
  return { valid: errors.length === 0, errors, count: doc.records.length };
}

const CONCEPT_RULES = [
  ['price_value', /越贵越好|平价|贵价|性价比|大牌|平替|值不值|智商税|省钱|混搭/i],
  ['cleanse_method', /洗脸|洁面|洗面奶|清洁|皂基|氨基酸|过度清洁/i],
  ['barrier_repair', /屏障|修护|泛红|刺痛|维稳|舒缓|敏感|敏肌|神经酰胺|b5|换季/i],
  ['rosacea_seborrheic', /玫瑰痤疮|脂皮|脂溢|退红|红血丝/i],
  ['retinoid_tolerance', /a醇|视黄醇|视黄醛|a酯|a酸|建立耐受|早c晚a|脱皮/i],
  ['azelaic_acid', /壬二酸|杜鹃花酸|红痘印|闭口|祛痘/i],
  ['anti_aging', /抗老|抗衰|淡纹|垮脸|紧致|胶原|玻色因|胜肽/i],
  ['brighten_dull', /美白|淡斑|提亮|暗沉|去黄|烟酰胺|vc|传明酸|安白瓶|冷白皮/i],
  ['formula_ratio', /配方|浓度|比例|成分表|复配|工艺|胆固醇/i],
  ['oil_skincare', /以油养肤|精华油|护肤油|干皮|起皮|卡粉/i],
  ['routine_minimal', /精简|流程|步骤|水乳霜|成套|叠涂|搓泥/i],
  ['version_audit', /新版|旧版|升级|改版|新旧版/i],
  ['sunscreen_safety', /防晒|隔年|光老化|致癌|补涂/i],
  ['acid_exfoliation', /刷酸|水杨酸|果酸|杏仁酸|闭口|黑头|去角质/i],
];

const DOMAIN_RULES = [
  ['barrier_repair', /屏障|修护|泛红|维稳|神经酰胺|玫瑰痤疮|脂皮|敏肌/i],
  ['anti_aging', /抗老|抗衰|淡纹|紧致|胶原|玻色因|a醇|视黄醇|胜肽/i],
  ['brightening', /美白|淡斑|提亮|去黄|暗沉|烟酰胺|vc|传明酸|冷白皮/i],
  ['acne_pore', /油痘|闭口|黑头|毛孔|祛痘|控油|水杨酸|果酸|壬二酸/i],
  ['cleansing', /洗脸|洁面|洗面奶|卸妆|皂基|氨基酸/i],
  ['hydration', /保湿|补水|干皮|起皮|卡粉|以油养肤|面霜/i],
  ['sunscreen', /防晒|spf|pa|紫外线/i],
  ['general_decision', /越贵越好|平价|贵价|性价比|混搭|成套|精简|配方|新版|旧版|升级/i],
];

export function inferConcepts(text = '') {
  const hits = CONCEPT_RULES.filter(([, re]) => re.test(text)).map(([k]) => k);
  return hits.length ? hits : ['routine_minimal'];
}

export function inferDomains(text = '') {
  const hits = DOMAIN_RULES.filter(([, re]) => re.test(text)).map(([k]) => k);
  return hits.length ? hits : ['general_decision'];
}

export function inferSkinTags(text = '') {
  const tags = [];
  if (/玫瑰痤疮|脂皮|脂溢/.test(text)) tags.push('rosacea');
  if (/油皮|油痘|痘肌|闭口|黑头/.test(text)) tags.push('oily_acne');
  if (/干皮|起皮|卡粉/.test(text)) tags.push('dry_skin');
  if (/敏肌|敏感/.test(text)) tags.push('sensitive');
  return tags.length ? tags : ['all'];
}

export function makeAngleId(prefix, title = '') {
  const hash = crypto.createHash('sha1').update(`${prefix}:${title}`).digest('hex').slice(0, 6).toUpperCase();
  const safePrefix = String(prefix || 'LOCAL').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 8) || 'LOCAL';
  return `ANG-${safePrefix}-${hash}`;
}

/**
 * Distills a structured Angle Bank brick from a raw local article/note/JSON
 * WITHOUT retaining the raw body text.
 */
export function distillDryGoodsToBrick(entry = {}, defaultSourceLayer = 'wechat_10w') {
  const titleOrigin = String(entry.title_origin || entry.title || '').trim();
  if (!titleOrigin) return null;
  const bodyText = String(entry.content || entry.body || entry.summary || '').trim();
  const combined = `${titleOrigin} ${bodyText} ${(entry.logic_pillars || []).join(' ')}`;

  const sourceLayer = ALLOWED_SOURCE_LAYERS.has(entry.source_layer) ? entry.source_layer : defaultSourceLayer;
  const angleId = String(entry.angle_id || '').trim() || makeAngleId(sourceLayer.split('_')[0], titleOrigin);

  // Extract concise core thesis (<= 200 chars, never raw body dump)
  let coreThesis = String(entry.core_thesis || '').trim();
  if (!coreThesis && bodyText) {
    const sentences = bodyText
      .replace(/[#>*`]/g, ' ')
      .split(/[。！？\n]+/)
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter((s) => s.length >= 10 && s.length <= 140);
    coreThesis = (sentences.find((s) => /核心|结论|真相|关键|误区|其实|本质|别再|先看/.test(s)) || sentences[0] || '').slice(0, 180);
  }
  if (!coreThesis) {
    coreThesis = `围绕「${titleOrigin.slice(0, 40)}」拆解的核心选购/避坑判断框架。`;
  }

  // Extract concise logic pillars
  let logicPillars = Array.isArray(entry.logic_pillars)
    ? entry.logic_pillars.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  if (logicPillars.length === 0 && bodyText) {
    const headings = bodyText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^(?:#{1,4}\s+|[-*]\s+|\d+[.、）)]\s*)/.test(l))
      .map((l) => l.replace(/^(?:#{1,4}\s+|[-*]\s+|\d+[.、）)]\s*)/, '').replace(/\*\*/g, '').trim())
      .filter((l) => l.length >= 2 && l.length <= 28)
      .slice(0, 5);
    logicPillars = headings.length ? headings : ['核心机理/判断标准', '常见误区与踩雷信号', '不同肤质/预算适配'];
  }
  if (logicPillars.length === 0) {
    logicPillars = ['核心判断标准', '常见误区排查', '适用人群与搭配边界'];
  }

  // Extract reader questions
  let readerQuestions = Array.isArray(entry.reader_questions)
    ? entry.reader_questions.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4)
    : [];
  if (readerQuestions.length === 0 && bodyText) {
    readerQuestions = bodyText
      .split(/[。！？\n]+/)
      .map((s) => s.trim())
      .filter((s) => /怎么选|能不能|要不要|真的|值得|吗$|？|\?/.test(s) && s.length >= 6 && s.length <= 45)
      .map((s) => (s.endsWith('？') || s.endsWith('?') ? s : `${s}？`))
      .slice(0, 3);
  }

  const factCheckRequired = typeof entry.fact_check_required === 'boolean'
    ? entry.fact_check_required
    : /新版|旧版|升级|改版|浓度|禁用|限用|法规|药监|孕妇|A醇|壬二酸|防晒/i.test(combined);

  return {
    angle_id: angleId,
    source_layer: sourceLayer,
    source_ref: {
      author: String(entry.author || entry.source_ref?.author || '本机导入').trim(),
      title_origin: titleOrigin.slice(0, 120),
      url: String(entry.url || entry.source_ref?.url || '').trim(),
    },
    proven_metric: String(entry.proven_metric || '本机人工/工具导入').trim(),
    core_thesis: coreThesis.slice(0, 260),
    logic_pillars: logicPillars,
    reader_questions: readerQuestions,
    concept_keys: Array.isArray(entry.concept_keys) && entry.concept_keys.length ? entry.concept_keys : inferConcepts(combined),
    skin_tags: Array.isArray(entry.skin_tags) && entry.skin_tags.length ? entry.skin_tags : inferSkinTags(combined),
    mechanism_domains: Array.isArray(entry.mechanism_domains) && entry.mechanism_domains.length ? entry.mechanism_domains : inferDomains(combined),
    fact_check_required: factCheckRequired,
    status: ALLOWED_STATUSES.has(entry.status) ? entry.status : 'verified',
    created_at: new Date().toISOString(),
  };
}
