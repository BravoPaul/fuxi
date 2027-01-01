#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../src/lib/csv.mjs';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { importXiujianBaseline } from '../src/bridges/import-xiujian-baseline.mjs';
import { importShowmeYayou } from '../src/bridges/import-showme-yayou.mjs';
import { loadSharedProfiles, syncSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { loadTopicDecisions, loadConceptCooldown } from '../src/bridges/load-topic-decisions.mjs';
import { auditInbox } from '../src/qa/inbox-auditor.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { loadOrInitWeights, loadOrInitWeightsV3, validateVBSv3DualSet } from '../src/engine/tps-scorer.mjs';
import { buildOpportunityPack } from '../src/engine/opportunity-matcher.mjs';
import { synthesizeWithLlm } from '../src/synthesis/llm-synthesizer.mjs';
import { runAbComparison } from '../src/eval/ab-evaluator.mjs';
import { validateBriefs } from '../src/qa/brief-validator.mjs';
import { renderOutbox } from '../src/render/render-outbox.mjs';
import { generateDispatch } from '../src/commander/generate-dispatch.mjs';
import { recordFeedback } from '../src/evolution/record-feedback.mjs';
import { evolveStrategy } from '../src/evolution/evolve-strategy.mjs';
import { exportHuitunAuth, pushHuitunAuth, checkHuitunHealth } from '../src/harvester/huitun-auth.mjs';
import { probeHuitunXhr } from '../src/harvester/huitun-probe.mjs';
import { ingestRawToInbox, runHuitunHarvester } from '../src/harvester/huitun-runner.mjs';
import { loadCursorState } from '../src/harvester/runtime.mjs';
import {
  bootstrapCatalogFromInbox,
  loadActionMaster,
  loadSkuMaster,
  pruneCatalogNoise,
  summarizeCatalog,
  writeJsonAtomic,
  CATALOG_PATHS,
} from '../src/catalog/catalog-store.mjs';
import { projectEligibleTopicPool } from '../src/catalog/lifecycle-engine.mjs';
import { loadAngleBank } from '../src/catalog/angle-bank.mjs';
import { loadExternalSignals } from '../src/engine/topic-signal-hub.mjs';
import { runCatalogRepair, runScoutLoop, runUrgentEnrich } from '../src/catalog/scout-daemon.mjs';
import { formatShanghaiDate } from '../src/harvester/huitun-api-client.mjs';
import { writeCsv } from '../src/lib/csv.mjs';
import { V21_HEADERS } from '../src/harvester/huitun-runner.mjs';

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

function loadRollingPriorBenchmarks(fuxiRoot, currentDate, windowDays = 7) {
  const inboxRoot = path.join(fuxiRoot, 'data/inbox');
  if (!fs.existsSync(inboxRoot)) return [];
  const curMs = Date.parse(currentDate);
  const dirs = fs.readdirSync(inboxRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < currentDate)
    .filter((d) => {
      const ms = Date.parse(d);
      return Number.isFinite(curMs) && Number.isFinite(ms) ? ((curMs - ms) / 86400000 <= windowDays) : true;
    })
    .sort()
    .reverse();
  const out = [];
  const seen = new Set();
  for (const d of dirs) {
    const cs = readJson(path.join(inboxRoot, d, 'cleaned-signals.json'), null);
    for (const b of cs?.benchmarks || []) {
      const key = b.note_id || b.note_url || b.title;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ ...b, date: b.date || d });
    }
  }
  return out;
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
        includeSnapshotOnlyAccounts: Boolean(flags['include-shared-accounts']),
        orgIdFilter: flags.org ? String(flags.org) : null,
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

      const topicDecisions = flags['no-t1-cooldown']
        ? null
        : loadTopicDecisions({
            fuxiRoot: FUXI_ROOT,
            date,
            decisionsPath: flags.decisions ? String(flags.decisions) : null,
          });
      const rollingBenchmarks = loadRollingPriorBenchmarks(FUXI_ROOT, date, 7);
      const conceptCooldown = flags['no-t1-cooldown']
        ? null
        : loadConceptCooldown({ fuxiRoot: FUXI_ROOT, date, windowDays: 3, queryAliases: VERTICAL_CONFIG.queryAliases });
      const allowSkip = Boolean(flags['allow-skip']);
      const minQualityScore = flags['min-quality-score'] !== undefined ? Number(flags['min-quality-score']) : 60;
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
        rollingBenchmarks,
        conceptCooldown,
        fuxiRoot: FUXI_ROOT,
        topicDecisions,
        allowSkip,
        minQualityScore,
      });
      writeJson(path.join(runsDir, 'opportunity-pack.json'), oppPack);
      if (oppPack.dynamicKeywordPlan) {
        writeJson(path.join(runsDir, 'dynamic-keywords-proposal.json'), oppPack.dynamicKeywordPlan);
      }
      if (oppPack.hotwordClusters) {
        writeJson(path.join(runsDir, 'hotword-clusters.json'), oppPack.hotwordClusters);
      }
      if (oppPack.brandPulse) {
        writeJson(path.join(runsDir, 'brand-pulse.json'), oppPack.brandPulse);
      }
      if (oppPack.signalHub) {
        writeJson(path.join(runsDir, 'topic-signals.json'), oppPack.signalHub);
      }
      if (oppPack.dryGoodsGaps) {
        writeJson(path.join(runsDir, 'dry-goods-gaps.json'), oppPack.dryGoodsGaps);
      }
      if (oppPack.selectionTrace) {
        writeJson(path.join(runsDir, 'selection-trace.json'), oppPack.selectionTrace);
      }

      console.log('=== PLAN POOL & v5.0 DRY-GOODS + TRAFFIC-MOMENTUM + VBS v3.0 COMPLETE ===');
      console.log('Seeds:', oppPack.totalSeedsGenerated, JSON.stringify(oppPack.seedsByKind));
      console.log('Buckets:', JSON.stringify(oppPack.bucketStats));
      console.log('Ad/Fraud stats:', JSON.stringify(oppPack.adRiskStats));
      console.log(`v5.0 Assets: angleBank=${oppPack.angleBankLoadedCount}, inciIndex=${oppPack.inciIndexLoaded}, gaps=${oppPack.dryGoodsGaps?.gaps?.length || 0}, allowSkip=${allowSkip}, minScore=${minQualityScore}`);
      if (oppPack.selectionTrace?.summary) {
        console.log('v5.0 Trace Summary:', JSON.stringify(oppPack.selectionTrace.summary));
      }
      console.log('Sponsor radar brands:', (oppPack.sponsorBudgetRadar || []).length);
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
        includeSnapshotOnlyAccounts: Boolean(flags['include-shared-accounts']),
        orgIdFilter: flags.org ? String(flags.org) : null,
      });
      const topicDecisions = flags['no-t1-cooldown']
        ? null
        : loadTopicDecisions({
            fuxiRoot: FUXI_ROOT,
            date,
            decisionsPath: flags.decisions ? String(flags.decisions) : null,
          });
      if (topicDecisions) {
        console.log(`=== COOLDOWN: T-1=${topicDecisions.yesterdayDate || 'none'}(${topicDecisions.yesterdayBriefCount} briefs), ShowMe=${topicDecisions.showmeLoaded ? topicDecisions.showmeDecisionCount : 'none'} ===`);
      }
      const runsDir = path.join(FUXI_ROOT, 'data/runs', date);
      const packOutPath = flags['pack-out'] ? path.resolve(String(flags['pack-out'])) : path.join(runsDir, 'opportunity-pack.json');
      let opportunityPack = !flags['build-pool'] ? readJson(packOutPath) : null;
      if (!opportunityPack) {
        const b50 = readJson(path.join(FUXI_ROOT, 'verticals/skincare-image-text/baseline/bloggers-50.json'));
        const weights = loadOrInitWeights({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
        const weightsV3 = loadOrInitWeightsV3({ fuxiRoot: FUXI_ROOT, verticalConfig: VERTICAL_CONFIG });
        const rollingBenchmarks = loadRollingPriorBenchmarks(FUXI_ROOT, date, 7);
        const conceptCooldown = flags['no-t1-cooldown']
          ? null
          : loadConceptCooldown({ fuxiRoot: FUXI_ROOT, date, windowDays: 3, queryAliases: VERTICAL_CONFIG.queryAliases });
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
          rollingBenchmarks,
          conceptCooldown,
          fuxiRoot: FUXI_ROOT,
          topicDecisions,
        });
        writeJson(packOutPath, opportunityPack);
        if (opportunityPack.dynamicKeywordPlan && !flags['pack-out']) {
          writeJson(path.join(runsDir, 'dynamic-keywords-proposal.json'), opportunityPack.dynamicKeywordPlan);
        }
        if (opportunityPack.hotwordClusters && !flags['pack-out']) {
          writeJson(path.join(runsDir, 'hotword-clusters.json'), opportunityPack.hotwordClusters);
        }
        if (opportunityPack.brandPulse && !flags['pack-out']) {
          writeJson(path.join(runsDir, 'brand-pulse.json'), opportunityPack.brandPulse);
        }
        if (opportunityPack.signalHub && !flags['pack-out']) {
          writeJson(path.join(runsDir, 'topic-signals.json'), opportunityPack.signalHub);
        }
        if (opportunityPack.selectionTrace && !flags['pack-out']) {
          writeJson(path.join(runsDir, 'selection-trace.json'), opportunityPack.selectionTrace);
        }
      }

      const apiConfig = {};
      if (flags.provider) apiConfig.provider = String(flags.provider);
      if (flags['base-url']) apiConfig.baseUrl = String(flags['base-url']);
      if (flags.model) apiConfig.model = String(flags.model);
      if (flags['max-tokens']) apiConfig.maxTokens = Number(flags['max-tokens']);
      if (flags['timeout-sec']) apiConfig.timeoutMs = Number(flags['timeout-sec']) * 1000;

      const fallbackApiConfig = {};
      if (flags['fallback-provider']) fallbackApiConfig.provider = String(flags['fallback-provider']);
      if (flags['fallback-base-url']) fallbackApiConfig.baseUrl = String(flags['fallback-base-url']);
      if (flags['fallback-model']) fallbackApiConfig.model = String(flags['fallback-model']);
      if (flags['fallback-max-tokens']) fallbackApiConfig.maxTokens = Number(flags['fallback-max-tokens']);
      if (flags['fallback-timeout-sec']) fallbackApiConfig.timeoutMs = Number(flags['fallback-timeout-sec']) * 1000;

      const fallback2ApiConfig = {};
      if (flags['fallback2-provider']) fallback2ApiConfig.provider = String(flags['fallback2-provider']);
      if (flags['fallback2-base-url']) fallback2ApiConfig.baseUrl = String(flags['fallback2-base-url']);
      if (flags['fallback2-model']) fallback2ApiConfig.model = String(flags['fallback2-model']);
      if (flags['fallback2-max-tokens']) fallback2ApiConfig.maxTokens = Number(flags['fallback2-max-tokens']);
      if (flags['fallback2-timeout-sec']) fallback2ApiConfig.timeoutMs = Number(flags['fallback2-timeout-sec']) * 1000;

      const fallbackApiConfigs = [];
      if (Object.keys(fallbackApiConfig).length) fallbackApiConfigs.push(fallbackApiConfig);
      if (Object.keys(fallback2ApiConfig).length) fallbackApiConfigs.push(fallback2ApiConfig);

      const allowSkipSynth = Boolean(flags['allow-skip']);
      const extLoadedSynth = loadExternalSignals({ fuxiRoot: FUXI_ROOT, date });
      const angleBankSynth = loadAngleBank(FUXI_ROOT, { onlyVerified: true });
      const enrichedSignalsSynth = {
        ...cleanedSignals,
        externalSignals: extLoadedSynth.signals || [],
        angleRecords: angleBankSynth.records || [],
      };
      const synthRes = await synthesizeWithLlm({
        opportunityPack,
        bloggerMemories,
        cleanedSignals: enrichedSignalsSynth,
        verticalConfig: VERTICAL_CONFIG,
        date,
        mode: flags.mode ? String(flags.mode) : 'auto',
        minPerBlogger: allowSkipSynth ? 0 : (flags.perBlogger ? Number(flags.perBlogger) : 3),
        requireStage0Fields: true,
        apiConfig,
        fallbackApiConfigs: fallbackApiConfigs.length ? fallbackApiConfigs : null,
        maxRetries: flags.retries !== undefined ? Number(flags.retries) : 2,
        autoRepairFallback: flags['no-auto-repair'] ? false : true,
        batchStrategy: flags['batch-strategy'] ? String(flags['batch-strategy']) : 'auto',
        maxBloggersPerBatch: flags['max-bloggers-per-batch'] ? Number(flags['max-bloggers-per-batch']) : 3,
        concurrency: flags.concurrency ? Number(flags.concurrency) : 5,
        useStream: flags['no-stream'] ? false : undefined,
        scopePoolToLane: flags['scope-pool-to-lane'] !== undefined ? Boolean(flags['scope-pool-to-lane']) : undefined,
        topicDecisions,
      });

      const outBriefsPath = flags.out
        ? path.resolve(String(flags.out))
        : path.join(runsDir, 'topics-briefs.json');
      writeJson(outBriefsPath, {
        schema_version: '3.0',
        engine_version: 'fuxi-v5.0',
        generatedAt: new Date().toISOString(),
        date,
        mode: synthRes.mode,
        attempts: synthRes.attempts,
        autoRepaired: synthRes.autoRepaired,
        qaPassed: synthRes.report.allPassed,
        allowSkip: allowSkipSynth,
        allSkipped: Boolean(allowSkipSynth && synthRes.report.allPassed && synthRes.briefs.length === 0),
        llmMeta: synthRes.llmMeta || null,
        briefs: synthRes.briefs,
      });

      console.log(`=== SYNTHESIS COMPLETE (${synthRes.mode}, ${synthRes.briefs.length} briefs, QA ${synthRes.report.passedGates}/${synthRes.report.totalGates}, attempts=${synthRes.attempts}, autoRepaired=${synthRes.autoRepaired}) ===`);
      if (synthRes.llmMeta) {
        const u = synthRes.llmMeta.totalUsage || {};
        const wc = synthRes.llmMeta.wallClockMs ?? synthRes.llmMeta.totalLatencyMs;
        const chainLabel = (synthRes.llmMeta.fallbackChain || []).map((f) => `${f.provider}/${f.model}`).join('->') || 'none';
        const promotedLabel = synthRes.llmMeta.promotedFromPrimary ? ` promotedFrom=${synthRes.llmMeta.promotedFromPrimary.provider}/${synthRes.llmMeta.promotedFromPrimary.model}` : '';
        console.log(`=== LLM META: provider=${synthRes.llmMeta.provider} model=${synthRes.llmMeta.model}${promotedLabel} fallbackUsed=${Boolean(synthRes.llmMeta.fallbackUsed)} fallbackChain=${chainLabel} strategy=${synthRes.llmMeta.batchStrategy} concurrency=${synthRes.llmMeta.concurrency ?? 1} wallClock=${(wc / 1000).toFixed(1)}s tokens=${u.prompt_tokens}/${u.completion_tokens}/${u.reasoning_tokens}/${u.total_tokens} (in/out/reason/total, cached=${u.cached_tokens ?? 0}) ===`);
        if (synthRes.llmMeta.editorialWarnings?.length) {
          console.log('=== EDITORIAL WARNINGS ===', JSON.stringify(synthRes.llmMeta.editorialWarnings));
        }
      }
      console.log('Saved to:', outBriefsPath);
      if (flags.render) {
        const inboxQaReport = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'inbox-qa-report.json'));
        const tpsValidation = readJson(path.join(runsDir, 'vbs-v3-validation.json'));
        const rendered = await renderOutbox({
          fuxiRoot: FUXI_ROOT,
          outDirOverride: flags['out-dir'] ? path.resolve(String(flags['out-dir'])) : null,
          date,
          briefs: synthRes.briefs,
          qaReport: synthRes.report,
          bloggerMemories,
          inboxQaReport,
          tpsValidation,
          verticalConfig: VERTICAL_CONFIG,
          dynamicKeywordPlan: opportunityPack?.dynamicKeywordPlan || readJson(path.join(runsDir, 'dynamic-keywords-proposal.json'), null),
          sponsorBudgetRadar: opportunityPack?.sponsorBudgetRadar || cleanedSignals?.sponsorBudgetRadar || [],
          selectionTrace: opportunityPack?.selectionTrace || readJson(path.join(runsDir, 'selection-trace.json'), null),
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
        includeSnapshotOnlyAccounts: Boolean(flags['include-shared-accounts']),
        orgIdFilter: flags.org ? String(flags.org) : null,
      });

      const topicDecisions = flags['no-t1-cooldown']
        ? null
        : loadTopicDecisions({
            fuxiRoot: FUXI_ROOT,
            date,
            decisionsPath: flags.decisions ? String(flags.decisions) : null,
          });
      const allowSkipVal = Boolean(flags['allow-skip'] || raw.allowSkip);
      const extLoadedVal = loadExternalSignals({ fuxiRoot: FUXI_ROOT, date });
      const angleBankVal = loadAngleBank(FUXI_ROOT, { onlyVerified: true });
      const qaReport = validateBriefs({
        briefs,
        bloggerMemories,
        cleanedSignals: {
          ...cleanedSignals,
          externalSignals: extLoadedVal.signals || [],
          angleRecords: angleBankVal.records || [],
        },
        verticalConfig: VERTICAL_CONFIG,
        date,
        allowSkip: allowSkipVal,
        requireStage0Fields: Boolean(flags.stage0),
        allowLegacyV2: Boolean(flags['allow-legacy-v2']),
        topicDecisions,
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

      const runsDirVal = path.join(FUXI_ROOT, 'data/runs', date);
      const rendered = await renderOutbox({
        fuxiRoot: FUXI_ROOT,
        outDirOverride: flags['out-dir'] ? path.resolve(String(flags['out-dir'])) : null,
        date,
        briefs,
        qaReport,
        bloggerMemories,
        inboxQaReport,
        tpsValidation,
        verticalConfig: VERTICAL_CONFIG,
        dynamicKeywordPlan: readJson(path.join(runsDirVal, 'dynamic-keywords-proposal.json'), null),
        sponsorBudgetRadar: cleanedSignals?.sponsorBudgetRadar || [],
        selectionTrace: readJson(path.join(runsDirVal, 'selection-trace.json'), null),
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
      const sharedLoaded = loadSharedProfiles({
        fuxiRoot: FUXI_ROOT,
        snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
        required: false,
      });
      const sharedSnapshot = sharedLoaded.ok ? sharedLoaded.snapshot : null;
      const bloggerMemories = loadBloggerMemories({
        fuxiRoot: FUXI_ROOT,
        verticalConfig: VERTICAL_CONFIG,
        sharedSnapshot,
        includeSnapshotOnlyAccounts: Boolean(flags['include-shared-accounts']),
      });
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

    case 'ab-compare': {
      const cleanedSignals = readJson(path.join(FUXI_ROOT, 'data/inbox', date, 'cleaned-signals.json'));
      if (!cleanedSignals) throw new Error(`Missing cleaned-signals.json for ${date}.`);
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
        includeSnapshotOnlyAccounts: Boolean(flags['include-shared-accounts']),
        orgIdFilter: flags.org ? String(flags.org) : null,
      });
      const hermesRosterPath = flags['hermes-roster'] ? path.resolve(String(flags['hermes-roster'])) : null;
      const hermesRoster = hermesRosterPath && fs.existsSync(hermesRosterPath) ? readJson(hermesRosterPath) : null;

      const arms = [];
      if (flags.baseline) {
        const p = path.resolve(String(flags.baseline));
        arms.push({ label: String(flags['label-baseline'] || 'Det · 确定性兜底基线'), briefsPath: p, briefsPayload: readJson(p) });
      }
      if (flags['arm-a']) {
        const p = path.resolve(String(flags['arm-a']));
        arms.push({ label: String(flags['label-a'] || 'Arm A'), briefsPath: p, briefsPayload: readJson(p) });
      }
      if (flags['arm-b']) {
        const p = path.resolve(String(flags['arm-b']));
        arms.push({ label: String(flags['label-b'] || 'Arm B'), briefsPath: p, briefsPayload: readJson(p) });
      }
      if (flags['arm-c']) {
        const p = path.resolve(String(flags['arm-c']));
        arms.push({ label: String(flags['label-c'] || 'Arm C'), briefsPath: p, briefsPayload: readJson(p) });
      }
      if (arms.length < 2) throw new Error('ab-compare requires at least --arm-a and --arm-b');
      const outDir = path.resolve(String(flags['out-dir'] || path.join(FUXI_ROOT, 'outbox', date)));
      const reportBaseName = flags['report-name'] ? String(flags['report-name']) : 'ab-compare-deepseek-v4-pro';
      const res = runAbComparison({
        arms,
        bloggerMemories,
        cleanedSignals,
        verticalConfig: VERTICAL_CONFIG,
        date,
        hermesRoster,
        outDir,
        reportBaseName,
      });
      console.log('=== AB COMPARE COMPLETE ===');
      console.log('JSON:', res.jsonPath);
      console.log('MD:', res.mdPath);
      for (const a of res.report.arms) {
        console.log(`  [${a.label}] QA=${a.qa.passedGates}/${a.qa.totalGates} Hermes=${a.hermesCompat.allPassed ? 'PASS' : 'FAIL'} SKU=${a.skuQuality.nonGenericSkuCount}/${a.count} DualEv=${a.evidenceDepth.dualAnchoredCount}/${a.count} Defects=${a.copyCraft.roboticDefectCount} VBS=${a.vbs.avgVbs} Acid=${a.guardrailCleanliness.luHengAcidLeaks.length} Summer=${a.guardrailCleanliness.liSummerLeaks.length} Noise=${a.guardrailCleanliness.noisyPainpointLeaks.length} PriceGap=${a.guardrailCleanliness.priceTierMismatchCount}`);
      }
      return;
    }

    case 'catalog-bootstrap': {
      const targetDate = flags.date ? String(flags.date) : null;
      const res = bootstrapCatalogFromInbox({ fuxiRoot: FUXI_ROOT, date: targetDate });
      console.log('=== CATALOG BOOTSTRAPPED ===');
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    case 'catalog-status': {
      const res = summarizeCatalog(FUXI_ROOT);
      console.log('=== CATALOG STATUS ===');
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    case 'catalog-project': {
      const targetDate = flags.date ? String(flags.date) : formatShanghaiDate();
      const skuMaster = loadSkuMaster(FUXI_ROOT);
      const actionMaster = loadActionMaster(FUXI_ROOT);
      const cleaned = readJson(path.join(FUXI_ROOT, 'data/inbox', targetDate, 'cleaned-signals.json'), {});
      const proj = projectEligibleTopicPool({
        skuMaster,
        actionMaster,
        date: targetDate,
        dailyHotSignals: {
          hotwords: cleaned.hotwords || [],
          benchmarks: cleaned.benchmarks || [],
          competitors: cleaned.competitors || [],
        },
      });
      const projPath = path.join(CATALOG_PATHS(FUXI_ROOT).projectionsDir, `${targetDate}.json`);
      writeJsonAtomic(projPath, proj);
      if (flags['write-inbox']) {
        const inboxDir = path.join(FUXI_ROOT, 'data/inbox', targetDate);
        fs.mkdirSync(inboxDir, { recursive: true });
        writeCsv(path.join(inboxDir, '04_sku_heat_and_painpoints.csv'), V21_HEADERS['04'], proj.table04Rows);
        writeJsonAtomic(path.join(inboxDir, '04b_eligible_actions.json'), proj.eligibleActions);
      }
      console.log('=== CATALOG PROJECTION ===', projPath);
      console.log(JSON.stringify(proj.stats, null, 2));
      return;
    }

    case 'catalog-scout': {
      const res = await runScoutLoop({
        fuxiRoot: FUXI_ROOT,
        once: Boolean(flags.once),
        phase: flags.phase ? String(flags.phase) : 'all',
        maxRequests: flags['max-requests'] ? Number(flags['max-requests']) : 40,
      });
      console.log('=== CATALOG SCOUT EXIT ===', JSON.stringify(res));
      return;
    }

    case 'catalog-prune': {
      const res = pruneCatalogNoise(FUXI_ROOT, { dryRun: Boolean(flags['dry-run']) });
      console.log(res.dryRun ? '=== CATALOG PRUNE DRY-RUN ===' : '=== CATALOG PRUNED ===');
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    case 'catalog-urgent-enrich': {
      const targetDate = flags.date ? String(flags.date) : formatShanghaiDate();
      const res = await runUrgentEnrich({
        fuxiRoot: FUXI_ROOT,
        date: targetDate,
        maxItems: flags['max-items'] ? Number(flags['max-items']) : 5,
      });
      console.log('=== CATALOG URGENT ENRICH ===', JSON.stringify(res));
      return;
    }

    case 'catalog-repair': {
      const res = await runCatalogRepair({
        fuxiRoot: FUXI_ROOT,
        repriceAll: Boolean(flags['reprice-all']),
        maxSkus: flags['max-skus'] ? Number(flags['max-skus']) : 30,
        maxActions: flags['max-actions'] ? Number(flags['max-actions']) : 20,
      });
      console.log('=== CATALOG REPAIR ===', JSON.stringify(res));
      return;
    }

    default:
      console.log('fuxi CLI commands: import-baseline | init-showme | sync-shared-profiles | audit-inbox | plan-pool | synthesize | validate-outbox | ab-compare | dispatch | feedback | evolve | huitun-auth-export | huitun-auth-push | huitun-health | huitun-probe-xhr | huitun-run | huitun-ingest | catalog-bootstrap | catalog-status | catalog-project | catalog-scout | catalog-prune | catalog-urgent-enrich');
  }
}

main().catch((err) => {
  console.error('FUXI ERROR:', err.message);
  process.exit(1);
});
