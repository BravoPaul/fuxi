#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../src/lib/csv.mjs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { importXiujianBaseline } from '../src/bridges/import-xiujian-baseline.mjs';
import { importShowmeYayou } from '../src/bridges/import-showme-yayou.mjs';
import { loadSharedProfiles, syncSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { auditInbox } from '../src/qa/inbox-auditor.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { loadOrInitWeights, loadOrInitWeightsV3, validateVBSv3DualSet } from '../src/engine/tps-scorer.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import { synthesizeWithLlm } from '../src/synthesis/llm-synthesizer.mjs';
import { validateBriefs } from '../src/qa/brief-validator.mjs';
import { renderOutbox } from '../src/render/render-outbox.mjs';
import { generateDispatch } from '../src/commander/generate-dispatch.mjs';
import { recordFeedback } from '../src/evolution/record-feedback.mjs';
import { evolveStrategy } from '../src/evolution/evolve-strategy.mjs';
import { exportHuitunAuth, pushHuitunAuth, checkHuitunHealth } from '../src/harvester/huitun-auth.mjs';
import { probeHuitunXhr } from '../src/harvester/huitun-probe.mjs';
import { ingestRawToInbox, runHuitunHarvester } from '../src/harvester/huitun-runner.mjs';
import { loadCursorState } from '../src/harvester/runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const FUXI_ROOT = path.resolve(path.dirname(__filename), '..');

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    } else {
      flags._.push(a);
    }
  }
  return flags;
}

const [cmd, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
const date = String(flags.date || '2026-12-25');

async function main() {
  switch (cmd) {
    case 'import-baseline': {
      const m = importXiujianBaseline({
        fuxiRoot: FUXI_ROOT,
        date,
        inboxVariant: String(flags.variant || '2026-12-25-sim30-run2'),
      });
      console.log('=== BASELINE IMPORTED ===', JSON.stringify(m.rowCounts));
      return;
    }

    case 'init-showme': {
      const roster = await importShowmeYayou({
        fuxiRoot: FUXI_ROOT,
        orgQuery: String(flags.org || '亚优'),
        baseUrl: flags.url ? String(flags.url) : undefined,
        sessionFile: flags['session-file'] ? String(flags['session-file']) : undefined,
        fromExport: flags['from-export'] ? String(flags['from-export']) : null,
      });
      console.log('=== SHOWME BLOGGERS IMPORTED ===');
      console.log(JSON.stringify(roster, null, 2));
      return;
    }

    case 'sync-shared-profiles': {
      const res = syncSharedProfiles({
        fuxiRoot: FUXI_ROOT,
        snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
        writeProfiles: !flags['dry-run'],
      });
      console.log('=== SHARED PROFILES SYNCED ===');
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    case 'audit-inbox': {
      const { summary } = auditInbox({ fuxiRoot: FUXI_ROOT, date, verticalConfig: VERTICAL_CONFIG });
      console.log('=== INBOX AUDIT COMPLETE ===');
      console.log(JSON.stringify(summary.tables, null, 2));
      return;
    }

    case 'plan-pool': {
      const cleanedSignals = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'cleaned-signals.json'));
      if (!cleanedSignals) throw new Error(`Missing cleaned-signals.json for ${date}. Run audit-inbox first.`);
      const b50 = readJson(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/bloggers-50.json'));
      const baseline30 = readJson(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/live-backtest-30.json'));
      const weights = loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
      const weightsV3 = loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
      const sharedLoaded = loadSharedProfiles({
        fuxiRoot: FUXI_ROOT,
        snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
        required: Boolean(flags.snapshot),
      });
      const sharedSnapshot = sharedLoaded.ok ? sharedLoaded.snapshot : null;
      const bloggerMemories = loadBloggerMemories({
        fuxiRoot: FUXI_ROOT,
        verticalConfig: VERTICAL_CONFIG,
        sharedSnapshot,
      });

      const validation = validateVBSv3DualSet({
        baseline30,
        cleanedSignals,
        b50,
        weightsV21: weights,
        weightsV3,
        verticalConfig: VERTICAL_CONFIG,
      });
      const runsDir = path.join(FUXI_ROOT, 'data/runs', date);
      writeJson(path.join(runsDir, 'vbs-v3-validation.json'), validation);
      writeJson(path.join(runsDir, 'tps-v2.1-validation.json'), validation);

      const oppPack = buildOpportunityPack({
        cleanedSignals,
        bloggerMemories,
        b50,
        weights,
        weightsV3,
        verticalConfig: VERTICAL_CONFIG,
        date,
        sharedSnapshot,
        strictTrackPool: Boolean(flags['strict-track']),
      });
      writeJson(path.join(runsDir, 'opportunity-pack.json'), oppPack);

      console.log('=== PLAN POOL & VBS v3.0 (唯爆论) VALIDATION COMPLETE ===');
      console.log('Seeds:', oppPack.totalSeedsGenerated, JSON.stringify(oppPack.seedsByKind));
      console.log('Ad/Fraud stats:', JSON.stringify(oppPack.adRiskStats));
      console.log('Track pools:', Object.keys(oppPack.perTrackPool || {}).join(', '));
      for (const [k, s] of Object.entries(validation.sets)) {
        const c = s.comparison;
        console.log(`  [${k} n=${s.totalQueries} wins=${s.totalWinningQueries}] Demand=${c.demandOnlyBaseline.topKSweetSpotWinPrecision} | TPSv2.1=${c.fullTPSv2_1.topKSweetSpotWinPrecision} | VBSv3.0=${c.fullVBSv3.topKSweetSpotWinPrecision} (rhoL=${c.fullVBSv3.spearman_avgLikes}, rhoEff=${c.fullVBSv3.spearman_compEff})`);
      }
      console.log('Bloggers packed:', Object.values(oppPack.perBlogger).map((b) => `${b.name}[${b.track_id || '-'}](${b.top_opportunities.length})`).join(', '));
      return;
    }

    case 'synthesize': {
      const cleanedSignals = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'cleaned-signals.json'));
      if (!cleanedSignals) throw new Error(`Missing cleaned-signals.json for ${date}. Run audit-inbox first.`);
      const sharedLoaded = loadSharedProfiles({
        fuxiRoot: FUXI_ROOT,
        snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
        required: Boolean(flags.snapshot),
      });
      const sharedSnapshot = sharedLoaded.ok ? sharedLoaded.snapshot : null;
      const bloggerMemories = loadBloggerMemories({
        fuxiRoot: FUXI_ROOT,
        verticalConfig: VERTICAL_CONFIG,
        sharedSnapshot,
      });
      const runsDir = path.join(FUXI_ROOT, 'data/runs', date);
      let opportunityPack = readJson(path.join(runsDir, 'opportunity-pack.json'));
      if (!opportunityPack || flags['build-pool']) {
        const b50 = readJson(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/bloggers-50.json'));
        const weights = loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
        const weightsV3 = loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
        opportunityPack = buildOpportunityPack({
          cleanedSignals,
          bloggerMemories,
          b50,
          weights,
          weightsV3,
          verticalConfig: VERTICAL_CONFIG,
          date,
          sharedSnapshot,
          strictTrackPool: Boolean(flags['strict-track']),
        });
        writeJson(path.join(runsDir, 'opportunity-pack.json'), opportunityPack);
      }

      const synthRes = await synthesizeWithLlm({
        opportunityPack,
        bloggerMemories,
        cleanedSignals,
        verticalConfig: VERTICAL_CONFIG,
        date,
        mode: flags.mode ? String(flags.mode) : 'auto',
        minPerBlogger: flags.perBlogger ? Number(flags.perBlogger) : 3,
        requireStage0Fields: true,
      });

      const outBriefsPath = flags.out
        ? path.resolve(String(flags.out))
        : path.join(runsDir, 'topics-briefs.json');
      writeJson(outBriefsPath, {
        generatedAt: new Date().toISOString(),
        date,
        mode: synthRes.mode,
        attempts: synthRes.attempts,
        autoRepaired: synthRes.autoRepaired,
        qaPassed: synthRes.report.allPassed,
        briefs: synthRes.briefs,
      });

      console.log(`=== SYNTHESIS COMPLETE (${synthRes.mode}, ${synthRes.briefs.length} briefs, QA ${synthRes.report.passedGates}/${synthRes.report.totalGates}) ===`);
      console.log('Saved to:', outBriefsPath);
      if (flags.render) {
        const inboxQaReport = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'inbox-qa-report.json'));
        const tpsValidation = readJson(path.join(runsDir, 'vbs-v3-validation.json'));
        const rendered = await renderOutbox({
          fuxiRoot: FUXI_ROOT,
          date,
          briefs: synthRes.briefs,
          qaReport: synthRes.report,
          bloggerMemories,
          inboxQaReport,
          tpsValidation,
          verticalConfig: VERTICAL_CONFIG,
        });
        console.log('=== OUTBOX RENDERED ===', rendered.outDir);
      }
      return;
    }

    case 'validate-outbox': {
      const briefsPath = String(flags.briefs || path.join(FUXI_ROOT, 'data/runs', date, 'topics-briefs.json'));
      const raw = readJson(briefsPath);
      if (!raw) throw new Error(`Missing briefs JSON at ${briefsPath}`);
      const briefs = Array.isArray(raw) ? raw : raw.briefs || [];
      const cleanedSignals = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'cleaned-signals.json'));
      const inboxQaReport = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'inbox-qa-report.json'));
      const tpsValidation = readJson(path.join(FUXI_ROOT, 'data/runs', date, 'vbs-v3-validation.json'))
        || readJson(path.join(FUXI_ROOT, 'data/runs', date, 'tps-v2.1-validation.json'));
      const sharedLoaded = loadSharedProfiles({
        fuxiRoot: FUXI_ROOT,
        snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
        required: Boolean(flags.snapshot),
      });
      const sharedSnapshot = sharedLoaded.ok ? sharedLoaded.snapshot : null;
      const bloggerMemories = loadBloggerMemories({
        fuxiRoot: FUXI_ROOT,
        verticalConfig: VERTICAL_CONFIG,
        sharedSnapshot,
      });

      const qaReport = validateBriefs({
        briefs,
        bloggerMemories,
        cleanedSignals,
        verticalConfig: VERTICAL_CONFIG,
        date,
        requireStage0Fields: Boolean(flags.stage0),
      });

      console.log(`=== FUXI OUTPUT QA: ${qaReport.passedGates}/${qaReport.totalGates} GATES PASSED ===`);
      for (const g of qaReport.gates) {
        console.log(`  [${g.pass ? 'PASS' : 'FAIL'}] ${g.id} ${g.name} -> ${JSON.stringify(g.detail)}`);
      }
      if (!qaReport.allPassed) {
        writeJson(path.join(FUXI_ROOT, 'data/runs', date, 'qa-gate-failed.json'), qaReport);
        process.exitCode = 1;
        return;
      }

      const rendered = await renderOutbox({
        fuxiRoot: FUXI_ROOT,
        date,
        briefs,
        qaReport,
        bloggerMemories,
        inboxQaReport,
        tpsValidation,
        verticalConfig: VERTICAL_CONFIG,
      });
      console.log('=== OUTBOX RENDERED ===', rendered.outDir);
      console.log('=== MATRIX XLSX ===', rendered.xlsxPath);
      return;
    }

    case 'dispatch': {
      let inboxDate = flags['inbox-date'] ? String(flags['inbox-date']) : null;
      if (!inboxDate) {
        const inboxRoot = path.join(FUXI_ROOT, 'data/inbox');
        const avail = fs.existsSync(inboxRoot)
          ? fs.readdirSync(inboxRoot).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(inboxRoot, d, 'cleaned-signals.json'))).sort().reverse()
          : [];
        inboxDate = avail[0] || '2026-12-25';
      }
      const cleanedSignals = readJson(path.join(FUXI_ROOT, 'data/inbox', inboxDate, 'cleaned-signals.json'), { benchmarks: [], skus: [], competitors: [] });
      const inboxQaReport = readJson(path.join(FUXI_ROOT, 'data/inbox', inboxDate, 'inbox-qa-report.json'), null);
      const bloggerMemories = loadBloggerMemories({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
      const cursorState = loadCursorState(FUXI_ROOT);
      const res = generateDispatch({
        fuxiRoot: FUXI_ROOT,
        dispatchDate: date,
        bloggerMemories,
        cleanedSignals,
        inboxQaReport,
        includeVendorSkuBatch: Boolean(flags['include-vendor-sku-batch']),
        cursorState,
      });
      console.log('=== DISPATCH GENERATED ===', JSON.stringify(res));
      return;
    }

    case 'huitun-auth-export': {
      const res = await exportHuitunAuth({
        fuxiRoot: FUXI_ROOT,
        fromFile: flags['from-file'] ? String(flags['from-file']) : null,
      });
      console.log('=== HUITUN AUTH EXPORTED ===', JSON.stringify(res));
      return;
    }

    case 'huitun-auth-push': {
      const res = pushHuitunAuth({
        fuxiRoot: FUXI_ROOT,
        remoteHost: flags.host ? String(flags.host) : 'volc-server',
        remoteDir: flags['remote-dir'] ? String(flags['remote-dir']) : '/root/apps/fuxi',
        verify: flags['no-verify'] ? false : true,
      });
      console.log('=== HUITUN AUTH PUSHED ===', JSON.stringify(res));
      if (!res.ok) process.exitCode = res.remoteHealthExit || 1;
      return;
    }

    case 'huitun-health': {
      const res = await checkHuitunHealth({
        fuxiRoot: FUXI_ROOT,
        smokeNoAuth: Boolean(flags['smoke-no-auth']),
      });
      console.log('=== HUITUN HEALTH ===', JSON.stringify(res, null, 2));
      process.exitCode = res.exitCode ?? (res.ok ? 0 : 1);
      return;
    }

    case 'huitun-probe-xhr': {
      const urls = flags.url ? String(flags.url).split(',').map((u) => u.trim()).filter(Boolean) : undefined;
      const res = await probeHuitunXhr({
        fuxiRoot: FUXI_ROOT,
        urls,
        waitSeconds: flags.wait ? Number(flags.wait) : 12,
        headed: Boolean(flags.headed),
      });
      console.log('=== HUITUN XHR PROBE ===', JSON.stringify(res, null, 2));
      process.exitCode = res.exitCode ?? (res.ok ? 0 : 1);
      return;
    }

    case 'huitun-run': {
      const tasks = flags.tasks ? String(flags.tasks).split(',').map((t) => t.trim()).filter(Boolean) : null;
      const res = await runHuitunHarvester({
        fuxiRoot: FUXI_ROOT,
        date,
        shift: flags.shift ? String(flags.shift) : 'morning',
        tasks,
        limit: flags.limit ? Number(flags.limit) : null,
        dryRun: Boolean(flags['dry-run']),
      });
      console.log('=== HUITUN HARVEST ===', JSON.stringify(res, null, 2));
      process.exitCode = res.exitCode ?? (res.ok ? 0 : 1);
      return;
    }

    case 'huitun-ingest': {
      const res = ingestRawToInbox({
        fuxiRoot: FUXI_ROOT,
        date,
        rawDir: flags['raw-dir'] ? String(flags['raw-dir']) : null,
      });
      console.log('=== HUITUN INGEST ===', JSON.stringify(res, null, 2));
      return;
    }

    case 'feedback': {
      if (flags.help || !flags.json) {
        console.log('Usage: npm run fuxi:feedback -- --json \'{"blogger_id":"...","feedback_type":"hard_constraint|subjective_opinion|performance_metric|team_lead_review","source_role":"blogger|team_lead","summary":"..."}\'');
        return;
      }
      const entry = JSON.parse(String(flags.json));
      const res = recordFeedback({ fuxiRoot: FUXI_ROOT, entry });
      console.log('=== FEEDBACK RECORDED ===', JSON.stringify(res));
      return;
    }

    case 'evolve': {
      const report = evolveStrategy({ fuxiRoot: FUXI_ROOT, date });
      console.log('=== EVOLUTION REPORT ===', JSON.stringify({ liveMetricCount: report.liveMetricCount, weightsMutated: report.weightsMutated, openHypothesesCount: report.openHypothesesCount, recommendation: report.recommendation }));
      return;
    }

    default:
      console.log('fuxi CLI commands: import-baseline | init-showme | sync-shared-profiles | audit-inbox | plan-pool | synthesize | validate-outbox | dispatch | feedback | evolve | huitun-auth-export | huitun-auth-push | huitun-health | huitun-probe-xhr | huitun-run | huitun-ingest');
  }
}

main().catch((err) => {
  console.error('FUXI ERROR:', err.message);
  process.exit(1);
});
