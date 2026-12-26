import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/csv.mjs';

export const LOW_MEM_CHROMIUM_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--mute-audio',
];

const SENSITIVE_QUERY_KEYS = new Set([
  'token', 'xsec_token', 'auth', 'authorization', 'ticket', 'sign', 'signature', 'cookie', 'sid', 'session',
]);

export function getAuthStatePath(fuxiRoot) {
  return path.join(fuxiRoot, '.secrets', 'huitun-storage-state.json');
}

export function getHarvesterDir(fuxiRoot) {
  return path.join(fuxiRoot, 'data', 'harvester');
}

export function getLockPath(fuxiRoot) {
  return path.join(getHarvesterDir(fuxiRoot), 'harvester.lock');
}

export function getCursorPath(fuxiRoot) {
  return path.join(getHarvesterDir(fuxiRoot), 'cursor-state.json');
}

export function resolveChromiumExecutable(pw) {
  const candidates = [];
  if (process.env.FUXI_CHROMIUM_PATH) {
    candidates.push(process.env.FUXI_CHROMIUM_PATH);
  }
  try {
    const pwExec = pw?.chromium?.executablePath?.();
    if (pwExec) candidates.push(pwExec);
  } catch {
    // ignore
  }
  candidates.push(
    '/root/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome',
    '/root/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export async function withHarvesterLock(fuxiRoot, fn) {
  const lockPath = getLockPath(fuxiRoot);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const acquire = () => {
    const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, payload, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    acquire();
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    let holder = null;
    try {
      holder = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      holder = null;
    }
    if (holder?.pid && isPidAlive(holder.pid)) {
      const busyErr = new Error(`Harvester lock busy (pid=${holder.pid}, startedAt=${holder.startedAt || 'unknown'})`);
      busyErr.code = 'LOCK_BUSY';
      busyErr.exitCode = 6;
      throw busyErr;
    }
    // Stale lockfile from dead PID: remove and re-acquire once.
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    try {
      acquire();
    } catch (err2) {
      if (err2?.code === 'EEXIST') {
        const busyErr = new Error('Harvester lock busy (concurrent acquire)');
        busyErr.code = 'LOCK_BUSY';
        busyErr.exitCode = 6;
        throw busyErr;
      }
      throw err2;
    }
  }

  try {
    return await fn();
  } finally {
    try {
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur?.pid === process.pid) fs.unlinkSync(lockPath);
    } catch {
      // ignore if already removed
    }
  }
}

export function loadCursorState(fuxiRoot) {
  const existing = readJson(getCursorPath(fuxiRoot), null);
  return {
    version: 1,
    updatedAt: existing?.updatedAt || null,
    buckets: {
      dual_probes: {},
      skus: {},
      competitors: {},
      comments: {},
      bloggers: {},
      ...(existing?.buckets || {}),
    },
  };
}

export function saveCursorState(fuxiRoot, state) {
  const next = {
    ...state,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  writeJson(getCursorPath(fuxiRoot), next);
  return next;
}

export function isOnCooldown(state, bucket, key, cooldownDays, now = Date.now()) {
  if (!cooldownDays || cooldownDays <= 0) return false;
  const iso = state?.buckets?.[bucket]?.[key];
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return (now - ts) < cooldownDays * 86_400_000;
}

export function markScraped(state, bucket, key, now = new Date().toISOString()) {
  if (!state.buckets) state.buckets = {};
  if (!state.buckets[bucket]) state.buckets[bucket] = {};
  state.buckets[bucket][key] = typeof now === 'string' ? now : new Date(now).toISOString();
}

export function writeHarvesterJson(fuxiRoot, filename, payload) {
  const fullPath = path.join(getHarvesterDir(fuxiRoot), filename);
  writeJson(fullPath, payload);
  return fullPath;
}

export function readHarvesterJson(fuxiRoot, filename, fallback = null) {
  return readJson(path.join(getHarvesterDir(fuxiRoot), filename), fallback);
}

export function sanitizeUrlParts(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const queryKeys = [...new Set([...u.searchParams.keys()].map((k) => (SENSITIVE_QUERY_KEYS.has(k.toLowerCase()) ? `${k}(redacted)` : k)))];
    return {
      origin: u.origin,
      pathname: u.pathname,
      queryKeys,
      sanitizedUrl: `${u.origin}${u.pathname}`,
    };
  } catch {
    return {
      origin: '',
      pathname: String(rawUrl || '').split('?')[0],
      queryKeys: [],
      sanitizedUrl: String(rawUrl || '').split('?')[0],
    };
  }
}

export function jitterDelay(minMs = 2000, maxMs = 4000) {
  const ms = Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
  return new Promise((resolve) => setTimeout(resolve, ms));
}
