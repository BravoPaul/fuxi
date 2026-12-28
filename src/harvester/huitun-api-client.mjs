/**
 * Shared zero-secret Huitun API client (`src/harvester/huitun-api-client.mjs`).
 *
 * Security invariants:
 *   - Cookie loaded strictly from `<fuxiRoot>/.secrets/huitun-storage-state.json`.
 *   - AES-128-ECB decrypt key loaded strictly from `process.env.HUITUN_DECRYPT_KEY`
 *     (or in-memory from `<fuxiRoot>/.env`). NEVER logs, echoes, or hardcodes values.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SKIN_TAGS, SKINCARE_HOTWORD_TAG_ID } from '../catalog/skincare-taxonomy.mjs';

const DEFAULT_API_BASE = 'https://xhsapi.huitun.com';
const DEFAULT_VS = '16101520.52.102';
const DAY_MS = 86400000;

export class HuitunAuthError extends Error {
  constructor(message, meta = {}) {
    super(message);
    this.name = 'HuitunAuthError';
    this.meta = meta;
  }
}

export class HuitunConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HuitunConfigError';
    this.code = code;
  }
}

export function formatShanghaiDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getShanghaiHourMinute(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return { hour: hour === 24 ? 0 : hour, minute };
}

export function getDateRange(days = 30, refDate = new Date()) {
  const end = formatShanghaiDate(new Date(refDate.getTime() - DAY_MS));
  const start = formatShanghaiDate(new Date(refDate.getTime() - days * DAY_MS));
  return { dateStart: start, dateEnd: end };
}

export function getLatestWeekLabel(refDate = new Date()) {
  const shanghaiStr = formatShanghaiDate(refDate);
  const [y, m, d] = shanghaiStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay() || 7; // Mon=1 .. Sun=7
  const thisMonday = dt.getTime() - (dow - 1) * DAY_MS;
  const weekStart = new Date(thisMonday - 7 * DAY_MS).toISOString().slice(0, 10);
  const weekEnd = new Date(thisMonday - DAY_MS).toISOString().slice(0, 10);
  return `${weekStart}至${weekEnd}`;
}

function readEnvKeyInMemory(fuxiRoot, keyName) {
  if (process.env[keyName]) return process.env[keyName];
  const envPath = path.join(fuxiRoot, '.env');
  if (!fs.existsSync(envPath)) return '';
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.replace(/^export\s+/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    if (k !== keyName) continue;
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    return v;
  }
  return '';
}

export function loadHuitunCookieHeader(fuxiRoot) {
  const statePath = path.join(fuxiRoot, '.secrets/huitun-storage-state.json');
  if (!fs.existsSync(statePath)) {
    throw new HuitunAuthError('Missing .secrets/huitun-storage-state.json', { code: 'MISSING_STATE' });
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const cookies = (state.cookies || [])
    .filter((c) => String(c.domain || '').includes('huitun.com'))
    .map((c) => `${c.name}=${c.value}`);
  if (!cookies.length) {
    throw new HuitunAuthError('No huitun.com cookies found in storage state', { code: 'EMPTY_COOKIES' });
  }
  return { cookieHeader: cookies.join('; '), statePath };
}

export function writeAuthAlert(fuxiRoot, { date = formatShanghaiDate(), shift = 'scout', message = 'Huitun auth expired' } = {}) {
  const harvesterDir = path.join(fuxiRoot, 'data/harvester');
  fs.mkdirSync(harvesterDir, { recursive: true });
  const alertPath = path.join(harvesterDir, 'auth-alert.json');
  const tmpPath = `${alertPath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    alert: 'HUITUN_AUTH_EXPIRED',
    date,
    shift,
    exitCode: 3,
    detectedAt: new Date().toISOString(),
    message,
    action: 'Run locally: npm run huitun:auth-export && npm run huitun:auth-push',
  };
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, alertPath);
  return alertPath;
}

export function createHuitunApiClient({
  fuxiRoot,
  apiBase = process.env.HUITUN_API_BASE || DEFAULT_API_BASE,
  decryptKey = null,
  minDelayMs = 2200,
  maxDelayMs = 4200,
  dailyCap = 6000,
  timeoutMs = 25000,
  fetchImpl = globalThis.fetch,
  onRequest = null,
} = {}) {
  const resolvedKey = decryptKey || readEnvKeyInMemory(fuxiRoot, 'HUITUN_DECRYPT_KEY');
  if (!resolvedKey) {
    throw new HuitunConfigError(
      'MISSING_HUITUN_DECRYPT_KEY',
      'HUITUN_DECRYPT_KEY is not set in environment or <fuxiRoot>/.env'
    );
  }
  const keyBuf = Buffer.from(resolvedKey, 'utf8');
  let lastRequestAt = 0;

  function decrypt(b64) {
    const cleaned = String(b64 || '').replace(/ /g, '+').trim();
    const decipher = crypto.createDecipheriv('aes-128-ecb', keyBuf, null);
    decipher.setAutoPadding(true);
    const out = Buffer.concat([decipher.update(Buffer.from(cleaned, 'base64')), decipher.final()]);
    const txt = out.toString('utf8');
    try {
      return JSON.parse(txt);
    } catch {
      return JSON.parse(txt.replace(/([{,])(\d+):/g, '$1"$2":'));
    }
  }

  async function politeWait() {
    if (maxDelayMs <= 0) return;
    const target = minDelayMs + Math.random() * Math.max(0, maxDelayMs - minDelayMs);
    const elapsed = Date.now() - lastRequestAt;
    if (lastRequestAt > 0 && elapsed < target) {
      await new Promise((r) => setTimeout(r, target - elapsed));
    }
  }

  let requestCount = 0;
  let dayKey = formatShanghaiDate();

  async function call(apiPath, params = {}) {
    const today = formatShanghaiDate();
    if (today !== dayKey) {
      dayKey = today;
      requestCount = 0;
    }
    if (dailyCap > 0 && requestCount >= dailyCap) {
      const err = new Error(`Huitun daily request cap reached (${dailyCap})`);
      err.code = 'DAILY_CAP_REACHED';
      throw err;
    }
    const { cookieHeader } = loadHuitunCookieHeader(fuxiRoot);
    await politeWait();
    lastRequestAt = Date.now();
    requestCount++;
    if (typeof onRequest === 'function') onRequest({ apiPath, requestCount, dayKey });

    const qs = new URLSearchParams({
      _t: String(Date.now()),
      vs: DEFAULT_VS,
      source: 'web',
      ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')),
    });

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    let j;
    try {
      res = await fetchImpl(`${apiBase}${apiPath}?${qs}`, {
        headers: {
          Cookie: cookieHeader,
          Referer: 'https://xhs.huitun.com/',
          'User-Agent': 'Mozilla/5.0',
        },
        signal: ac.signal,
      });
      j = await res.json();
    } finally {
      clearTimeout(timer);
    }

    const msg = String(j?.message || '');
    if (
      res.status === 401 ||
      res.status === 403 ||
      j?.status === 401 ||
      j?.status === 403 ||
      j?.status === 1001 ||
      /未登[录入]|登录失效|登录过期|unauthorized|token.*(失效|过期|无效)/i.test(msg)
    ) {
      throw new HuitunAuthError(`AUTH FAIL at ${apiPath}: http=${res.status} status=${j?.status} message=${msg}`, {
        apiPath,
        httpStatus: res.status,
        status: j?.status,
      });
    }

    if (j?.status !== 0 && j?.status !== undefined) {
      return { ok: false, status: j.status, message: msg, data: null };
    }
    if (j?.encrypt && typeof j.extData === 'string') {
      try {
        return { ok: true, status: 0, data: decrypt(j.extData) };
      } catch (e) {
        return { ok: false, status: 'DECRYPT_ERROR', message: e.message, data: null };
      }
    }
    return { ok: true, status: 0, data: j?.extData ?? null };
  }

  return {
    call,
    getStats: () => ({ requestCount, dayKey, dailyCap }),
    async getHotwords({ tagId = SKINCARE_HOTWORD_TAG_ID, date = getLatestWeekLabel(), page = 1, pageSize = 25, sort = '6' } = {}) {
      return call('/hotword/rank/incr', { rankType: '1', tagId: String(tagId), date, page: String(page), pageSize: String(pageSize), sort: String(sort) });
    },
    async searchNotes({ keyword, days = 30, dateStart = null, dateEnd = null, sort = '1', page = 1, pageSize = 20, tagList = SKIN_TAGS, tagNames = '护肤' } = {}) {
      const range = dateStart && dateEnd ? { dateStart, dateEnd } : getDateRange(days);
      return call('/note/searchV2', {
        keyword,
        sort: String(sort),
        rangeList: '1,2,3,5',
        days: String(days),
        dateStart: range.dateStart,
        dateEnd: range.dateEnd,
        del: 'true',
        noteType: 'normal',
        tagList,
        tagNames,
        page: String(page),
        pageSize: String(pageSize),
      });
    },
    async getSearchResult({ keyword, days = 30, dateStart = null, dateEnd = null, sort = '1', tagList = SKIN_TAGS, tagNames = '护肤' } = {}) {
      const range = dateStart && dateEnd ? { dateStart, dateEnd } : getDateRange(days);
      return call('/note/searchResult', {
        keyword,
        sort: String(sort),
        rangeList: '1,2,3,5',
        days: String(days),
        dateStart: range.dateStart,
        dateEnd: range.dateEnd,
        del: 'true',
        noteType: 'normal',
        tagList,
        tagNames,
        page: '1',
        pageSize: '20',
      });
    },
    async getHotNotes({ lastDays = 7, page = 1, pageSize = 20, sort = '1', dateStart = null, dateEnd = null } = {}) {
      const range = dateStart && dateEnd ? { dateStart, dateEnd } : getDateRange(lastDays);
      return call('/rank/hotNoteV2', {
        gender: '',
        noteType: 'normal',
        lastDays: String(lastDays),
        dateStart: range.dateStart,
        dateEnd: range.dateEnd,
        page: String(page),
        pageSize: String(pageSize),
        sort: String(sort),
      });
    },
    async getCommentHotwords(noteId) {
      return call('/note/detail/commentHotWords', { noteId: String(noteId) });
    },
    async searchGoods({ keyword = '', catIds = '', sort = '1', lastDays = '30', page = 1, pageSize = 10 } = {}) {
      return call('/goods/search', {
        ...(keyword ? { keyword } : {}),
        ...(catIds ? { catIds: String(catIds) } : {}),
        sort: String(sort),
        lastDays: String(lastDays),
        page: String(page),
        pageSize: String(pageSize),
      });
    },
    async getGoodsCats() {
      return call('/common/getGoodsCats', {});
    },
  };
}
