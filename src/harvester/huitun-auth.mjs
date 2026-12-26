import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import {
  getAuthStatePath,
  LOW_MEM_CHROMIUM_ARGS,
  resolveChromiumExecutable,
  withHarvesterLock,
  writeHarvesterJson,
} from './runtime.mjs';

const HUITUN_HOME_URL = 'https://xhs.huitun.com/';
const SAFE_HOST_RE = /^[a-zA-Z0-9._@-]+$/;
const SAFE_DIR_RE = /^\/[a-zA-Z0-9._/-]+$/;

function waitForEnter(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, () => {
      rl.close();
      resolve();
    });
  });
}

export async function exportHuitunAuth({ fuxiRoot, fromFile = null }) {
  const authPath = getAuthStatePath(fuxiRoot);
  fs.mkdirSync(path.dirname(authPath), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(authPath), 0o700); } catch { /* ignore */ }

  if (fromFile) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(fromFile), 'utf8'));
    const normalized = Array.isArray(raw)
      ? { cookies: raw, origins: [] }
      : { cookies: Array.isArray(raw.cookies) ? raw.cookies : [], origins: Array.isArray(raw.origins) ? raw.origins : [] };
    if (normalized.cookies.length === 0) {
      throw new Error('Auth JSON contains zero cookies.');
    }
    fs.writeFileSync(authPath, JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(authPath, 0o600);
    return { ok: true, authPath, source: 'file', cookieCount: normalized.cookies.length };
  }

  const executablePath = resolveChromiumExecutable( { chromium } );
  const browser = await chromium.launch({
    headless: false,
    executablePath,
    args: ['--disable-dev-shm-usage'],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(HUITUN_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForEnter('请在弹出的浏览器中完成灰豚登录，确认进入工作台后按回车保存登录态...');
    await context.storageState({ path: authPath });
    fs.chmodSync(authPath, 0o600);
    const saved = JSON.parse(fs.readFileSync(authPath, 'utf8'));
    return { ok: true, authPath, source: 'interactive_browser', cookieCount: saved.cookies?.length || 0 };
  } finally {
    await browser.close();
  }
}

export function pushHuitunAuth({
  fuxiRoot,
  remoteHost = 'volc-server',
  remoteDir = '/root/apps/fuxi',
  verify = true,
}) {
  if (!SAFE_HOST_RE.test(remoteHost)) throw new Error(`Invalid remoteHost: ${remoteHost}`);
  if (!SAFE_DIR_RE.test(remoteDir)) throw new Error(`Invalid remoteDir: ${remoteDir}`);

  const localAuth = getAuthStatePath(fuxiRoot);
  if (!fs.existsSync(localAuth)) {
    const err = new Error(`Local auth state missing: ${localAuth}. Run \`npm run huitun:auth-export\` first.`);
    err.exitCode = 2;
    throw err;
  }

  const remoteSecrets = `${remoteDir}/.secrets`;
  const remoteAuth = `${remoteSecrets}/huitun-storage-state.json`;

  execFileSync('ssh', [remoteHost, `mkdir -p ${remoteSecrets} && chmod 700 ${remoteSecrets}`], { stdio: 'inherit' });
  execFileSync('scp', [localAuth, `${remoteHost}:${remoteAuth}`], { stdio: 'inherit' });
  execFileSync('ssh', [remoteHost, `chmod 600 ${remoteAuth}`], { stdio: 'inherit' });

  let remoteHealthExit = 0;
  if (verify) {
    try {
      execFileSync('ssh', [remoteHost, `cd ${remoteDir} && node bin/fuxi.mjs huitun-health`], { stdio: 'inherit' });
    } catch (err) {
      remoteHealthExit = err?.status || 1;
    }
  }
  return { ok: remoteHealthExit === 0, remoteHost, remoteAuth, remoteHealthExit };
}

export async function checkHuitunHealthUnlocked({ fuxiRoot, smokeNoAuth = false }) {
  const checkedAt = new Date().toISOString();
  const authPath = getAuthStatePath(fuxiRoot);
  const authFileExists = fs.existsSync(authPath);

  if (!smokeNoAuth && !authFileExists) {
    const res = {
      ok: false,
      status: 'AUTH_MISSING',
      exitCode: 2,
      checkedAt,
      authFileExists: false,
      authPath,
      message: '缺少灰豚登录态文件。请在本机执行 `npm run huitun:auth-export && npm run huitun:auth-push` 上传。',
    };
    writeHarvesterJson(fuxiRoot, 'health.json', res);
    return res;
  }

  const executablePath = resolveChromiumExecutable({ chromium });
  let browser = null;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
      args: LOW_MEM_CHROMIUM_ARGS,
    });
    const ctxOpts = (!smokeNoAuth && authFileExists) ? { storageState: authPath } : {};
    const context = await browser.newContext(ctxOpts);
    const page = await context.newPage();

    let jsonResponseCount = 0;
    let api401Count = 0;
    page.on('response', (resp) => {
      try {
        const u = new URL(resp.url());
        if (!u.hostname.endsWith('huitun.com')) return;
        const ct = resp.headers()['content-type'] || '';
        if (ct.includes('json')) {
          jsonResponseCount++;
          if (resp.status() === 401) api401Count++;
        }
      } catch {
        // ignore invalid URLs
      }
    });

    const resp = await page.goto(HUITUN_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(3000);

    const httpStatus = resp ? resp.status() : null;
    const finalUrl = page.url();
    const title = await page.title();
    const bodySnippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 2000));

    let status = 'OK';
    let exitCode = 0;
    let ok = true;
    let message = '灰豚登录态与浏览器环境正常';

    if (smokeNoAuth) {
      ok = httpStatus !== null && httpStatus >= 200 && httpStatus < 400;
      status = ok ? 'SMOKE_BROWSER_OK' : 'NETWORK_ERROR';
      exitCode = ok ? 0 : 4;
      message = ok
        ? '无登录态浏览器冒烟通过：Chromium 正常启动并访问灰豚首页'
        : `无登录态冒烟失败：HTTP ${httpStatus}`;
    } else if (/滑块|验证码|安全验证|captcha|geetest/i.test(bodySnippet)) {
      ok = false;
      status = 'CAPTCHA_REQUIRED';
      exitCode = 3;
      message = '灰豚页面触发安全验证/滑块，请人工完成后重新导出登录态';
    } else if (
      /\/login|passport|signin/i.test(finalUrl) ||
      api401Count > 0 ||
      (/扫码登录|短信登录|密码登录|请先登录/.test(bodySnippet) && !/退出登录|工作台|数据大盘/.test(bodySnippet))
    ) {
      ok = false;
      status = 'AUTH_EXPIRED';
      exitCode = 2;
      message = '灰豚登录态已失效或未登录，请在本机重新执行 `npm run huitun:auth-export && npm run huitun:auth-push`';
    }

    const res = {
      ok,
      status,
      exitCode,
      checkedAt,
      smokeNoAuth,
      authFileExists,
      executablePath: executablePath || 'playwright-default',
      httpStatus,
      finalUrl,
      title,
      jsonResponseCount,
      api401Count,
      message,
    };
    writeHarvesterJson(fuxiRoot, 'health.json', res);
    return res;
  } catch (err) {
    const res = {
      ok: false,
      status: 'NETWORK_ERROR',
      exitCode: 4,
      checkedAt,
      smokeNoAuth,
      authFileExists,
      executablePath: executablePath || 'playwright-default',
      error: err.message,
      message: `灰豚健康检查失败：${err.message}`,
    };
    writeHarvesterJson(fuxiRoot, 'health.json', res);
    return res;
  } finally {
    if (browser) await browser.close();
  }
}

export async function checkHuitunHealth(options) {
  return withHarvesterLock(options.fuxiRoot, () => checkHuitunHealthUnlocked(options));
}
