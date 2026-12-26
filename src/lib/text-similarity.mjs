/**
 * Lightweight Chinese/ASCII text normalization, bigram Jaccard similarity,
 * and query-alias canonicalization.
 */

export function normalizeZhText(input = '') {
  return String(input ?? '')
    .toLowerCase()
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[\s\-_·・•|/\\,，.。!！?？:：;；'"“”‘’()（）【】[\]《》<>~～@#￥$%^&*+=—…、]/g, '')
    .trim();
}

export function extractBigrams(input = '') {
  const s = normalizeZhText(input);
  const set = new Set();
  if (!s) return set;
  if (s.length === 1) {
    set.add(s);
    return set;
  }
  for (let i = 0; i < s.length - 1; i++) {
    set.add(s.slice(i, i + 2));
  }
  return set;
}

export function jaccardSimilarity(a, b) {
  const sa = a instanceof Set ? a : extractBigrams(a);
  const sb = b instanceof Set ? b : extractBigrams(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersect = 0;
  for (const item of sa) {
    if (sb.has(item)) intersect++;
  }
  const union = sa.size + sb.size - intersect;
  return union > 0 ? intersect / union : 0;
}

export function titleOverlapScore(candidateTitle, historyTitle) {
  const nc = normalizeZhText(candidateTitle);
  const nh = normalizeZhText(historyTitle);
  if (!nc || !nh) return 0;
  if (nc === nh) return 1;
  if (nc.length >= 6 && nh.length >= 6 && (nc.includes(nh) || nh.includes(nc))) {
    return Math.max(0.75, jaccardSimilarity(nc, nh));
  }
  return jaccardSimilarity(nc, nh);
}

export function normalizeQueryKey(query = '', aliasMap = {}) {
  const norm = normalizeZhText(query);
  if (!norm) return '';
  if (aliasMap[norm]) return normalizeZhText(aliasMap[norm]);
  return norm;
}

export function sanitizeIdSegment(input = '', fallback = 'item') {
  const s = String(input ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return s || fallback;
}
