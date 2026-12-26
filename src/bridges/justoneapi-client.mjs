import fs from 'node:fs';
import path from 'node:path';

/**
 * Result-first `justoneapi` emergency / precision lookup client.
 * Reads token strictly from env `JUSTONEAPI_TOKEN` — never hardcoded or printed.
 * Logs sanitized request metadata to `data/logs/justoneapi-usage.jsonl`.
 */
export class JustOneApiClient {
  constructor({
    fuxiRoot = process.cwd(),
    token = process.env.JUSTONEAPI_TOKEN || '',
    baseUrl = process.env.JUSTONEAPI_BASE_URL || 'https://api.justoneapi.com',
    dailyLimit = Number(process.env.FUXI_JUSTONE_DAILY_LIMIT || 200),
  } = {}) {
    this.token = token;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.dailyLimit = Number.isFinite(dailyLimit) && dailyLimit > 0 ? dailyLimit : 200;
    this.logPath = path.join(fuxiRoot, 'data/logs/justoneapi-usage.jsonl');
    this.cache = new Map();
  }

  isConfigured() {
    return Boolean(this.token && this.token.trim());
  }

  _countTodayCalls() {
    if (!fs.existsSync(this.logPath)) return 0;
    const today = new Date().toISOString().slice(0, 10);
    const lines = fs.readFileSync(this.logPath, 'utf8').split('\n').filter(Boolean);
    let count = 0;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (String(entry.ts || '').startsWith(today)) count++;
      } catch {
        // ignore malformed log line
      }
    }
    return count;
  }

  _logCall({ endpoint, key, ok, status, cached = false, reason = '' }) {
    fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
    const entry = {
      ts: new Date().toISOString(),
      endpoint,
      key,
      ok: Boolean(ok),
      status: status ?? null,
      cached,
      reason,
    };
    fs.appendFileSync(this.logPath, JSON.stringify(entry) + '\n', 'utf8');
  }

  async _get(endpoint, params = {}, reason = 'precision_verify') {
    if (!this.isConfigured()) {
      throw new Error('JUSTONEAPI_TOKEN is not set in environment; refusing live call.');
    }
    const cacheKey = `${endpoint}?${new URLSearchParams(params).toString()}`;
    if (this.cache.has(cacheKey)) {
      this._logCall({ endpoint, key: cacheKey, ok: true, status: 200, cached: true, reason });
      return this.cache.get(cacheKey);
    }
    const todayCalls = this._countTodayCalls();
    if (todayCalls >= this.dailyLimit) {
      throw new Error(`justoneapi loop-guard cap reached for today (${todayCalls}/${this.dailyLimit}).`);
    }
    const url = new URL(`${this.baseUrl}${endpoint}`);
    url.searchParams.set('token', this.token);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const resp = await fetch(url.toString(), { method: 'GET', signal: AbortSignal.timeout(25_000) });
    const json = await resp.json().catch(() => null);
    const ok = resp.ok && json !== null;
    this._logCall({ endpoint, key: cacheKey, ok, status: resp.status, cached: false, reason });
    if (!ok) throw new Error(`justoneapi ${endpoint} failed with HTTP ${resp.status}`);
    this.cache.set(cacheKey, json);
    return json;
  }

  async fetchNoteDetail(noteId, reason = 'urgent_note_verify') {
    return this._get('/api/xiaohongshu/get-note-detail/v2', { noteId }, reason);
  }

  async fetchCreatorNotes(userId, reason = 'creator_realtime_sync') {
    return this._get('/api/xiaohongshu/get-user-note-list/v2', { userId }, reason);
  }

  async searchKeywordNotes(keyword, reason = 'hotword_precision_check') {
    return this._get('/api/xiaohongshu/search-note/v2', { keyword, page: 1, sort: 'popularity_descending' }, reason);
  }
}
