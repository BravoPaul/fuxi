import fs from 'node:fs';
import { chromium } from 'playwright-core';
import {
  getAuthStatePath,
  LOW_MEM_CHROMIUM_ARGS,
  readHarvesterJson,
  resolveChromiumExecutable,
  sanitizeUrlParts,
  withHarvesterLock,
  writeHarvesterJson,
} from './runtime.mjs';

function detectArrayPath(obj) {
  if (Array.isArray(obj)) return { arrayFieldPath: '$', sampleItemKeys: obj[0] && typeof obj[0] === 'object' ? Object.keys(obj[0]).slice(0, 20) : [] };
  if (!obj || typeof obj !== 'object') return { arrayFieldPath: null, sampleItemKeys: [] };
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (Array.isArray(v) && v.length > 0 && v[0] && typeof v[0] === 'object') {
      return { arrayFieldPath: `$.${k}`, sampleItemKeys: Object.keys(v[0]).slice(0, 20) };
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k2 of Object.keys(v)) {
        const v2 = v[k2];
        if (Array.isArray(v2) && v2.length > 0 && v2[0] && typeof v2[0] === 'object') {
          return { arrayFieldPath: `$.${k}.${k2}`, sampleItemKeys: Object.keys(v2[0]).slice(0, 20) };
        }
      }
    }
  }
  return { arrayFieldPath: null, sampleItemKeys: [] };
}

export async function probeHuitunXhr({
  fuxiRoot,
  urls = ['https://xhs.huitun.com/'],
  waitSeconds = 12,
  headed = false,
}) {
  const authPath = getAuthStatePath(fuxiRoot);
  if (!fs.existsSync(authPath)) {
    return {
      ok: false,
      status: 'AUTH_MISSING',
      exitCode: 2,
      message: `Missing auth state at ${authPath}. Run \`npm run huitun:auth-export\` first.`,
    };
  }

  return withHarvesterLock(fuxiRoot, async () => {
    const executablePath = resolveChromiumExecutable({ chromium });
    const browser = await chromium.launch({
      headless: !headed,
      executablePath,
      args: LOW_MEM_CHROMIUM_ARGS,
    });
    const endpointMap = new Map();

    try {
      const context = await browser.newContext({ storageState: authPath });
      const page = await context.newPage();

      page.on('response', async (resp) => {
        try {
          const u = new URL(resp.url());
          if (!u.hostname.endsWith('huitun.com')) return;
          const ct = resp.headers()['content-type'] || '';
          if (!ct.includes('json')) return;
          const parts = sanitizeUrlParts(resp.url());
          const method = resp.request().method();
          const sig = `${method} ${parts.sanitizedUrl}`;

          let topLevelKeys = [];
          let arrayMeta = { arrayFieldPath: null, sampleItemKeys: [] };
          try {
            const json = await resp.json();
            if (json && typeof json === 'object' && !Array.isArray(json)) {
              topLevelKeys = Object.keys(json).slice(0, 20);
            }
            arrayMeta = detectArrayPath(json);
          } catch {
            // non-parseable or empty JSON body
          }

          const existing = endpointMap.get(sig);
          if (existing) {
            existing.seenCount += 1;
            existing.queryKeys = [...new Set([...existing.queryKeys, ...parts.queryKeys])];
          } else {
            endpointMap.set(sig, {
              method,
              origin: parts.origin,
              pathname: parts.pathname,
              queryKeys: parts.queryKeys,
              status: resp.status(),
              topLevelKeys,
              arrayFieldPath: arrayMeta.arrayFieldPath,
              sampleItemKeys: arrayMeta.sampleItemKeys,
              seenCount: 1,
            });
          }
        } catch {
          // ignore
        }
      });

      for (const targetUrl of urls) {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await page.waitForTimeout(Math.max(3, waitSeconds) * 1000);
      }

      const discovered = {
        probedAt: new Date().toISOString(),
        urlsVisited: urls,
        endpointCount: endpointMap.size,
        endpoints: [...endpointMap.values()].sort((a, b) => b.seenCount - a.seenCount),
      };
      const discoveredPath = writeHarvesterJson(fuxiRoot, 'discovered-endpoints.json', discovered);

      const existingConfig = readHarvesterJson(fuxiRoot, 'endpoints-config.json', null);
      if (!existingConfig) {
        writeHarvesterJson(fuxiRoot, 'endpoints-config.json', {
          calibrated: false,
          note: '请根据 discovered-endpoints.json 填入真实灰豚 XHR 接口路径与字段映射，并将 calibrated 设为 true 后启用全自动采集。',
          slots: {
            hotwords_board: { enabled: false, url: '', method: 'GET', listPath: '$.data.list', fieldMap: {} },
            viral_lowfan_slice: { enabled: false, url: '', method: 'POST', listPath: '$.data.list', fieldMap: {} },
            search_probe: { enabled: false, url: '', method: 'POST', listPath: '$.data.list', fieldMap: {} },
            comment_analysis: { enabled: false, url: '', method: 'GET', listPath: '$.data.list', fieldMap: {} },
            competitor_profile: { enabled: false, url: '', method: 'GET', listPath: '$.data.list', fieldMap: {} },
            sku_search: { enabled: false, url: '', method: 'POST', listPath: '$.data.list', fieldMap: {} },
          },
        });
      }

      return {
        ok: true,
        status: 'PROBED',
        exitCode: 0,
        endpointCount: discovered.endpointCount,
        discoveredPath,
      };
    } finally {
      await browser.close();
    }
  });
}
