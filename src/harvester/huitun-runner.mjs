import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { parseCSV, readJson, writeCsv } from '../lib/csv.mjs';
import { generateDispatch } from '../commander/generate-dispatch.mjs';
import { loadBloggerMemories } from '../engine/blogger-memory.mjs';
import { VERTICAL_CONFIG } from '../../verticals/skincare-image-text/config.mjs';
import { checkHuitunHealthUnlocked } from './huitun-auth.mjs';
import {
  CATALOG_PATHS,
  loadActionMaster,
  loadSkuMaster,
  writeJsonAtomic,
} from '../catalog/catalog-store.mjs';
import { projectEligibleTopicPool } from '../catalog/lifecycle-engine.mjs';
import {
  getAuthStatePath,
  isOnCooldown,
  jitterDelay,
  loadCursorState,
  LOW_MEM_CHROMIUM_ARGS,
  markScraped,
  readHarvesterJson,
  resolveChromiumExecutable,
  saveCursorState,
  withHarvesterLock,
  writeHarvesterJson,
} from './runtime.mjs';

export const V21_HEADERS = {
  '01': ['date','operator_id','source_board','supply_role','keyword','heat_value','heat_delta_pct','skincare_share_pct','board_note_count','search_note_count_30d','total_likes_30d','total_saves_30d','top1_likes','top1_slr','top5_median_slr','lowfan_hit_500','paid_rate_top5','header_list_mismatch','noise_flag','notes'],
  '02': ['date','operator_id','source_board','note_id','note_url','title','author_name','follower_count','likes','saves','comments','shares','slr','is_paid_promo','inferred_template','sku_anchor','cover_hook_pattern','comment_source','hot_comment_question','business_note','cooperate_bind','user_type','author_biz_rate','note_desc','cover_image_url','brand_names'],
  '03': ['date','operator_id','blogger_nickname','archetype','fans','post_polarity','recent_breakout_title','recent_breakout_likes','author_median_likes','wcm','slr','pcqi','dominant_template','sequel_fatigue_warning','replicable_angle'],
  '04': ['date','operator_id','sku_id','priority_tier','brand','product_name','category','price_tier','hot1000_rank','hot1000_heat','painpoint_evidence_tier','version_change_or_promo','top_pain_points','top_buying_questions','local_asset_status'],
  '05': ['publish_date','operator_id','topic_id','blogger_id','blogger_name','fans','template_code','search_core_query','primary_sku_id','team_lead_verdict','blogger_status','blogger_feedback_type','blogger_feedback_note','reads_24h','likes_24h','saves_24h','slr_24h','likes_7d','saves_7d','comments_7d','shares_7d','slr_7d','shr_7d','author_med_likes','wcm_7d','pcqi_7d','verdict','next_action'],
};

const FILE_NAMES = {
  '01': '01_hotwords_and_sweetspot.csv',
  '02': '02_lowfan_high_slr_bench.csv',
  '03': '03_competitor_matrix_radar.csv',
  '04': '04_sku_heat_and_painpoints.csv',
  '05': '05_post_publish_feedback_qa.csv',
};

function findPriorTableCsv(inboxRoot, currentDate, fileName) {
  if (!fs.existsSync(inboxRoot)) return null;
  const dirs = fs.readdirSync(inboxRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < currentDate && fs.existsSync(path.join(inboxRoot, d, fileName)))
    .sort()
    .reverse();
  return dirs.length ? path.join(inboxRoot, dirs[0], fileName) : null;
}

const SHIFT_QUEUES = {
  morning: ['P0_morning'],
  afternoon: ['P2_sku_ammo', 'P3_dual_probes'],
  night: ['P2_sku_ammo', 'P3_dual_probes', 'P4_competitor_radar', 'P5_seasonal_backfill'],
  all: ['P0_morning', 'P2_sku_ammo', 'P3_dual_probes', 'P4_competitor_radar', 'P5_seasonal_backfill'],
};

function readRawRecords(filePath) {
  const rawText = fs.readFileSync(filePath, 'utf8').trim();
  if (!rawText) return [];
  if (filePath.endsWith('.jsonl')) {
    return rawText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter(Boolean);
  }
  const parsed = JSON.parse(rawText);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.rows)) return parsed.rows;
  if (Array.isArray(parsed.items)) return parsed.items;
  if (Array.isArray(parsed.data)) return parsed.data;
  return [];
}

function normalizeRow(tableCode, r, date) {
  const out = {};
  for (const h of V21_HEADERS[tableCode]) {
    const val = r[h];
    out[h] = val === undefined || val === null ? '' : String(val).trim();
  }
  if (!out.date) out.date = date;
  if (!out.operator_id) out.operator_id = 'CLOUD_HT';
  return out;
}

function rowKey(tableCode, r) {
  if (tableCode === '01') return `${r.source_board || ''}::${r.keyword || ''}`;
  if (tableCode === '02') return `${r.note_id || ''}`;
  if (tableCode === '03') return `${r.blogger_nickname || ''}::${r.recent_breakout_title || ''}`;
  return `${r.sku_id || ''}`;
}

function mergeRow(tableCode, prev, next) {
  if (!prev) return next;
  if (tableCode === '04') {
    const prevTier = prev.painpoint_evidence_tier;
    const nextTier = next.painpoint_evidence_tier;
    // NEVER downgrade verified_real SKU painpoints to generic_pending/empty!
    if (prevTier === 'verified_real' && nextTier !== 'verified_real') {
      const merged = { ...prev };
      for (const h of ['hot1000_rank', 'hot1000_heat', 'local_asset_status']) {
        if (!merged[h] && next[h]) merged[h] = next[h];
      }
      return merged;
    }
  }
  const merged = { ...prev };
  for (const h of V21_HEADERS[tableCode]) {
    if (next[h] !== '' && next[h] !== undefined && next[h] !== null) {
      merged[h] = next[h];
    }
  }
  return merged;
}

export function ingestRawToInbox({ fuxiRoot, date, rawDir = null }) {
  const resolvedRawDir = rawDir ? path.resolve(rawDir) : path.join(fuxiRoot, 'data/harvester/raw', date);
  const inboxDir = path.join(fuxiRoot, 'data/inbox', date);
  fs.mkdirSync(inboxDir, { recursive: true });

  const cursor = loadCursorState(fuxiRoot);
  const filesByTable = { '01': [], '02': [], '03': [], '04': [] };
  if (fs.existsSync(resolvedRawDir)) {
    for (const fn of fs.readdirSync(resolvedRawDir).sort()) {
      if (!/\.jsonl?$/i.test(fn)) continue;
      const m = fn.match(/^(0[1-4])_/);
      if (m) filesByTable[m[1]].push(path.join(resolvedRawDir, fn));
    }
  }

  let filesProcessed = 0;
  const tables = {};
  const nowIso = new Date().toISOString();

  const inboxRoot = path.join(fuxiRoot, 'data/inbox');
  for (const code of ['01', '02', '03', '04']) {
    const csvPath = path.join(inboxDir, FILE_NAMES[code]);
    let carriedForward = false;
    let carriedFrom = null;
    let existingRows = [];
    if (fs.existsSync(csvPath)) {
      existingRows = parseCSV(fs.readFileSync(csvPath, 'utf8')).rows;
    } else if (code === '04' || code === '01') {
      const priorCsv = findPriorTableCsv(inboxRoot, date, FILE_NAMES[code]);
      if (priorCsv) {
        existingRows = parseCSV(fs.readFileSync(priorCsv, 'utf8')).rows;
        carriedForward = existingRows.length > 0;
        carriedFrom = path.basename(path.dirname(priorCsv));
      }
    }
    const incomingFiles = filesByTable[code];
    if (incomingFiles.length === 0 && !fs.existsSync(csvPath) && !carriedForward) {
      tables[code] = { existing: 0, incoming: 0, merged: 0, written: false };
      continue;
    }

    const map = new Map();
    for (const row of existingRows) {
      const n = normalizeRow(code, row, date);
      const k = rowKey(code, n);
      if (k && !/^::+$/.test(k)) map.set(k, n);
    }

    let incomingCount = 0;
    for (const fp of incomingFiles) {
      filesProcessed++;
      const recs = readRawRecords(fp);
      for (const rec of recs) {
        const n = normalizeRow(code, rec, date);
        const k = rowKey(code, n);
        if (!k || /^::+$/.test(k)) continue;
        incomingCount++;
        map.set(k, mergeRow(code, map.get(k), n));

        if (code === '01' && n.supply_role === 'candidate_probe' && n.keyword) {
          markScraped(cursor, 'dual_probes', n.keyword, nowIso);
        } else if (code === '02' && n.note_id && n.comment_source && n.comment_source !== 'pending') {
          markScraped(cursor, 'comments', n.note_id, nowIso);
        } else if (code === '03' && n.blogger_nickname) {
          markScraped(cursor, 'competitors', n.blogger_nickname, nowIso);
        } else if (code === '04' && n.sku_id && n.painpoint_evidence_tier === 'verified_real') {
          markScraped(cursor, 'skus', n.sku_id, nowIso);
        }
      }
    }

    const mergedRows = [...map.values()];
    const shouldWrite = incomingFiles.length > 0 || carriedForward;
    if (shouldWrite) {
      writeCsv(csvPath, V21_HEADERS[code], mergedRows);
    }
    tables[code] = {
      existing: existingRows.length,
      incoming: incomingCount,
      merged: mergedRows.length,
      written: shouldWrite,
      ...(carriedFrom ? { carriedFrom } : {}),
    };
  }

  for (const code of ['01', '02', '03', '04', '05']) {
    const csvPath = path.join(inboxDir, FILE_NAMES[code]);
    if (!fs.existsSync(csvPath)) {
      writeCsv(csvPath, V21_HEADERS[code], []);
      tables[code] = {
        ...(tables[code] || { existing: 0, incoming: 0, merged: 0 }),
        written: true,
        autoCreatedEmptyHeader: true,
      };
    }
  }

  saveCursorState(fuxiRoot, cursor);

  // Project Library 1 (Master Catalog) -> Library 2 (Daily Eligible Pool) when catalog exists
  let catalogProjection = null;
  const catalogPaths = CATALOG_PATHS(fuxiRoot);
  if (fs.existsSync(catalogPaths.skuMaster)) {
    const skuMaster = loadSkuMaster(fuxiRoot);
    const actionMaster = loadActionMaster(fuxiRoot);
    const readInboxCsv = (code) => {
      const p = path.join(inboxDir, FILE_NAMES[code]);
      return fs.existsSync(p) ? parseCSV(fs.readFileSync(p, 'utf8')).rows : [];
    };
    const projection = projectEligibleTopicPool({
      skuMaster,
      actionMaster,
      date,
      dailyHotSignals: {
        hotwords: readInboxCsv('01'),
        benchmarks: readInboxCsv('02'),
        competitors: readInboxCsv('03'),
      },
    });
    const projPath = path.join(catalogPaths.projectionsDir, `${date}.json`);
    writeJsonAtomic(projPath, projection);

    // Merge projected active Table 04 rows without downgrading any existing verified_real row
    const csv04Path = path.join(inboxDir, FILE_NAMES['04']);
    const existing04 = fs.existsSync(csv04Path) ? parseCSV(fs.readFileSync(csv04Path, 'utf8')).rows : [];
    const map04 = new Map();
    for (const row of existing04) {
      const n = normalizeRow('04', row, date);
      if (n.sku_id && n.painpoint_evidence_tier === 'verified_real') map04.set(n.sku_id, n);
    }
    for (const row of projection.table04Rows) {
      const n = normalizeRow('04', row, date);
      if (n.sku_id) map04.set(n.sku_id, mergeRow('04', map04.get(n.sku_id), n));
    }
    if (map04.size > 0 || projection.table04Rows.length > 0) {
      writeCsv(csv04Path, V21_HEADERS['04'], [...map04.values()]);
      tables['04'] = {
        ...(tables['04'] || {}),
        merged: map04.size,
        written: true,
        projectedFromCatalog: projection.table04Rows.length,
      };
    }
    writeJsonAtomic(path.join(inboxDir, '04b_eligible_actions.json'), projection.eligibleActions);
    catalogProjection = projection.stats;
  }

  return { date, rawDir: resolvedRawDir, filesProcessed, tables, ...(catalogProjection ? { catalogProjection } : {}) };
}

function findLatestCleanedSignals(fuxiRoot) {
  const inboxRoot = path.join(fuxiRoot, 'data/inbox');
  if (!fs.existsSync(inboxRoot)) return { signals: { benchmarks: [], skus: [], competitors: [] }, qaReport: null, date: null };
  const dirs = fs.readdirSync(inboxRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(inboxRoot, d, 'cleaned-signals.json')))
    .sort()
    .reverse();
  if (dirs.length === 0) return { signals: { benchmarks: [], skus: [], competitors: [] }, qaReport: null, date: null };
  const d = dirs[0];
  return {
    signals: readJson(path.join(inboxRoot, d, 'cleaned-signals.json'), { benchmarks: [], skus: [], competitors: [] }),
    qaReport: readJson(path.join(inboxRoot, d, 'inbox-qa-report.json'), null),
    date: d,
  };
}

function getByDotPath(obj, dotPath) {
  if (!dotPath || dotPath === '$') return obj;
  const parts = String(dotPath).replace(/^\$\./, '').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function selectPendingItems(queue, shift, explicitTasks, cursor, limit) {
  const qNames = explicitTasks && explicitTasks.length
    ? explicitTasks
    : (SHIFT_QUEUES[shift] || SHIFT_QUEUES.morning);

  const selected = [];
  for (const qName of qNames) {
    const items = Array.isArray(queue?.queues?.[qName]) ? queue.queues[qName] : [];
    for (const item of items) {
      const bucket = item.cooldown_bucket;
      const key = item.cooldown_key;
      const days = item.cooldown_days || 0;
      if (bucket && key && days > 0 && isOnCooldown(cursor, bucket, key, days)) {
        continue;
      }
      selected.push({ queue: qName, ...item });
      if (limit && selected.length >= limit) return selected;
    }
  }
  return selected;
}

export async function runHuitunHarvester({
  fuxiRoot,
  date,
  shift = 'morning',
  tasks = null,
  limit = null,
  dryRun = false,
}) {
  const startedAt = new Date().toISOString();
  const queuePath = path.join(fuxiRoot, 'dispatch', date, 'harvester-queue.json');
  let queue = readJson(queuePath, null);
  if (!queue) {
    const latest = findLatestCleanedSignals(fuxiRoot);
    const bloggerMemories = loadBloggerMemories({ fuxiRoot, verticalConfig: VERTICAL_CONFIG });
    const cursorTmp = loadCursorState(fuxiRoot);
    generateDispatch({
      fuxiRoot,
      dispatchDate: date,
      bloggerMemories,
      cleanedSignals: latest.signals,
      inboxQaReport: latest.qaReport,
      cursorState: cursorTmp,
    });
    queue = readJson(queuePath, { queues: {} });
  }

  const cursor = loadCursorState(fuxiRoot);
  const selected = selectPendingItems(queue, shift, tasks, cursor, limit);
  const countByQueue = {};
  for (const s of selected) {
    countByQueue[s.queue] = (countByQueue[s.queue] || 0) + 1;
  }

  if (dryRun) {
    const res = {
      ok: true,
      mode: 'dry_run',
      status: 'DRY_RUN_OK',
      exitCode: 0,
      startedAt,
      finishedAt: new Date().toISOString(),
      date,
      shift,
      totalSelected: selected.length,
      countByQueue,
      sampleTasks: selected.slice(0, 8),
    };
    writeHarvesterJson(fuxiRoot, 'last-run.json', res);
    return res;
  }

  return withHarvesterLock(fuxiRoot, async () => {
    const health = await checkHuitunHealthUnlocked({ fuxiRoot, smokeNoAuth: false });
    if (!health.ok) {
      const res = {
        ok: false,
        mode: 'live',
        status: health.status,
        exitCode: health.exitCode,
        startedAt,
        finishedAt: new Date().toISOString(),
        date,
        shift,
        message: health.message,
      };
      writeHarvesterJson(fuxiRoot, 'last-run.json', res);
      return res;
    }

    const endpointsCfg = readHarvesterJson(fuxiRoot, 'endpoints-config.json', null);
    if (!endpointsCfg || endpointsCfg.calibrated !== true) {
      const res = {
        ok: false,
        mode: 'live',
        status: 'NEEDS_CALIBRATION',
        exitCode: 5,
        startedAt,
        finishedAt: new Date().toISOString(),
        date,
        shift,
        pendingTasks: selected.length,
        countByQueue,
        message: '灰豚接口尚未完成首次标定。请运行 `npm run huitun:probe-xhr` 生成 discovered-endpoints.json，配置 data/harvester/endpoints-config.json（calibrated: true）后再跑自动采集。',
      };
      writeHarvesterJson(fuxiRoot, 'last-run.json', res);
      return res;
    }

    const rawDir = path.join(fuxiRoot, 'data/harvester/raw', date);
    fs.mkdirSync(rawDir, { recursive: true });
    const authPath = getAuthStatePath(fuxiRoot);
    const executablePath = resolveChromiumExecutable({ chromium });
    const browser = await chromium.launch({ headless: true, executablePath, args: LOW_MEM_CHROMIUM_ARGS });
    const capturedByTable = { '01': [], '02': [], '03': [], '04': [] };
    let executed = 0;
    let errors = 0;

    try {
      const context = await browser.newContext({ storageState: authPath });
      const page = await context.newPage();
      await page.goto('https://xhs.huitun.com/', { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(2000);

      for (const item of selected) {
        const slot = endpointsCfg.slots?.[item.endpoint_slot];
        if (!slot || !slot.enabled || !slot.url) continue;
        try {
          const url = String(slot.url).replace(/\{\{(\w+)\}\}/g, (_, k) => encodeURIComponent(String(item.params?.[k] ?? '')));
          const payload = await page.evaluate(
            async ({ reqUrl, method, body }) => {
              const opts = { method: method || 'GET', credentials: 'include', headers: { 'Content-Type': 'application/json' } };
              if (method === 'POST' && body) opts.body = JSON.stringify(body);
              const r = await fetch(reqUrl, opts);
              if (!r.ok) return { __httpError: r.status };
              return await r.json();
            },
            { reqUrl: url, method: slot.method, body: slot.bodyTemplate || item.params || null }
          );
          if (payload?.__httpError === 401) {
            throw Object.assign(new Error('HTTP 401 from Huitun API'), { exitCode: 2, status: 'AUTH_EXPIRED' });
          }
          const rows = getByDotPath(payload, slot.listPath || '$.data.list');
          if (Array.isArray(rows) && item.target_table && capturedByTable[item.target_table]) {
            const fm = slot.fieldMap || {};
            for (const row of rows) {
              const mapped = {};
              for (const [dst, src] of Object.entries(fm)) {
                mapped[dst] = row[src];
              }
              if (Object.keys(mapped).length === 0) Object.assign(mapped, row);
              capturedByTable[item.target_table].push(mapped);
            }
          }
          if (item.cooldown_bucket && item.cooldown_key) {
            markScraped(cursor, item.cooldown_bucket, item.cooldown_key);
          }
          executed++;
        } catch (err) {
          errors++;
          if (err?.exitCode === 2) {
            const failRes = {
              ok: false,
              mode: 'live',
              status: 'AUTH_EXPIRED',
              exitCode: 2,
              startedAt,
              finishedAt: new Date().toISOString(),
              date,
              shift,
              executed,
              errors,
              message: err.message,
            };
            writeHarvesterJson(fuxiRoot, 'last-run.json', failRes);
            return failRes;
          }
        }
        await jitterDelay(2000, 4000);
      }

      for (const [code, rows] of Object.entries(capturedByTable)) {
        if (rows.length > 0) {
          fs.writeFileSync(
            path.join(rawDir, `${code}_cloud_${shift}.json`),
            JSON.stringify(rows, null, 2) + '\n',
            'utf8'
          );
        }
      }
      saveCursorState(fuxiRoot, cursor);
      const ingestSummary = ingestRawToInbox({ fuxiRoot, date, rawDir });
      const res = {
        ok: true,
        mode: 'live',
        status: 'OK',
        exitCode: 0,
        startedAt,
        finishedAt: new Date().toISOString(),
        date,
        shift,
        executed,
        errors,
        capturedCounts: Object.fromEntries(Object.entries(capturedByTable).map(([k, v]) => [k, v.length])),
        ingestSummary,
      };
      writeHarvesterJson(fuxiRoot, 'last-run.json', res);
      return res;
    } finally {
      await browser.close();
    }
  });
}
