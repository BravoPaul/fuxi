export function round(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Number(v.toFixed(d));
}

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function mean(xs) {
  const clean = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : null;
}

export function median(xs) {
  const sorted = xs
    .filter((x) => typeof x === 'number' && Number.isFinite(x))
    .sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function spearman(xs, ys) {
  const pairs = xs
    .map((x, i) => [x, ys[i]])
    .filter(
      ([x, y]) =>
        typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    );
  const n = pairs.length;
  if (n < 4) return null;
  const rank = (arr) => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const out = new Array(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && idx[j + 1].v === idx[i].v) j++;
      const r = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) out[idx[k].i] = r;
      i = j + 1;
    }
    return out;
  };
  const rx = rank(pairs.map((p) => p[0]));
  const ry = rank(pairs.map((p) => p[1]));
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let d1 = 0;
  let d2 = 0;
  for (let i = 0; i < n; i++) {
    const a = rx[i] - mx;
    const b = ry[i] - my;
    num += a * b;
    d1 += a * a;
    d2 += b * b;
  }
  return d1 > 0 && d2 > 0 ? num / Math.sqrt(d1 * d2) : 0;
}

export function computeSLR(saves, likes) {
  const l = Number(likes);
  const s = Number(saves);
  if (!Number.isFinite(l) || l <= 0 || !Number.isFinite(s) || s < 0) return null;
  return round(s / l, 3);
}

export function computeWCM(likes, authorMedianLikes) {
  const l = Number(likes);
  const med = Number(authorMedianLikes);
  if (!Number.isFinite(l) || l < 0 || !Number.isFinite(med) || med <= 0) return null;
  return round(l / med, 3);
}

/**
 * Pure Content Quality Index (PCQI, 0..100, 50 = baseline) calibrated on `local_core_22` (n=967).
 * Power-law expected likes: log10(expLikes+1) = -1.6464 + 1.0116 * log10(fans+100)
 */
export function computePCQI({
  fans = 0,
  likes = 0,
  saves = 0,
  comments = 0,
  shares = 0,
  reads = null,
  authorMedianLikes = null,
  authorNoteCount = 0,
  isLotteryOrOfficial = false,
} = {}) {
  const safeLikes = Math.max(0, Number(likes) || 0);
  const safeSaves = Math.max(0, Number(saves) || 0);
  const safeComments = Math.max(0, Number(comments) || 0);
  const safeShares = Math.max(0, Number(shares) || 0);
  const safeFans = Math.max(0, Number(fans) || 0);

  const adjLogLikes = Math.log10(safeLikes + 1);
  const expLogLikes = -1.6464 + 1.0116 * Math.log10(safeFans + 100);
  const zFan = clamp((adjLogLikes - expLogLikes) / 0.4079, -2.5, 3.0);

  let zPerf = zFan;
  if (authorMedianLikes !== null && Number(authorMedianLikes) > 0 && authorNoteCount >= 5) {
    const zWcm = clamp(
      (adjLogLikes - Math.log10(Number(authorMedianLikes) + 1)) / 0.2555,
      -2.5,
      3.0
    );
    zPerf = 0.45 * zFan + 0.55 * zWcm;
  }

  const slr = safeLikes > 0 ? safeSaves / safeLikes : 0;
  const clr = safeLikes > 0 ? safeComments / safeLikes : 0;
  const shr = safeLikes > 0 ? safeShares / safeLikes : 0;

  const adjSLR = clamp((slr - 0.45) * 26, -14, 16);
  const adjCLR = clamp((clr - 0.05) * 40, -2, 6);
  const adjSHR = clamp((shr - 0.1) * 30, -2, 6);

  let adjRCR = 0;
  if (reads !== null && Number(reads) > 0) {
    const rcr = (safeLikes + safeSaves + safeComments + safeShares) / Number(reads);
    adjRCR = clamp((Math.log10(rcr + 0.005) - Math.log10(0.0763 + 0.005)) * 14, -10, 10);
  }

  let penalty = 0;
  if (slr < 0.25 && safeLikes >= 200) penalty += 8;
  if (isLotteryOrOfficial && slr < 0.5) penalty += 12;

  let score = clamp(50 + 16 * zPerf + adjSLR + adjRCR + adjCLR + adjSHR - penalty, 0, 100);
  if (isLotteryOrOfficial && slr < 0.25) {
    score = Math.min(score, 54);
  }
  return round(score, 1);
}
