import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/csv.mjs';
import { mean, median, round } from '../lib/stats.mjs';

function readLedger(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    })
    .filter(Boolean);
}

/**
 * Objective data-driven strategy evolution report.
 * Only uses live, non-example `performance_metric` entries across active bloggers.
 * Does NOT blindly mutate weights from subjective opinions or small sample noise (<15 live posts).
 */
export function evolveStrategy({ fuxiRoot, date }) {
  const bloggersDir = path.join(fuxiRoot, 'data/bloggers');
  const roster = readJson(path.join(bloggersDir, 'roster.json'), { bloggers: [] });
  const liveMetrics = [];

  for (const r of roster.bloggers || []) {
    const ledger = readLedger(path.join(bloggersDir, r.blogger_id, 'feedback-ledger.jsonl'));
    for (const e of ledger) {
      if (e.feedback_type === 'performance_metric' && !/EXAMPLE/i.test(String(e.topic_id || ''))) {
        liveMetrics.push({ ...e, blogger_name: r.name });
      }
    }
  }

  const hypPath = path.join(fuxiRoot, 'data/strategy/hypotheses.json');
  const hypStore = readJson(hypPath, { updatedAt: null, hypotheses: [] });
  const weightsPath = path.join(fuxiRoot, 'data/strategy/weights-v3.0.json');
  const fallbackPath = path.join(fuxiRoot, 'data/strategy/weights-v2.1.json');
  const currentWeights = readJson(weightsPath, null) || readJson(fallbackPath, null);

  const byTemplate = {};
  const byBucket = {};
  for (const e of liveMetrics) {
    const t = e.template_code || 'UNKNOWN';
    const b = e.mix_bucket || 'UNKNOWN';
    byTemplate[t] = byTemplate[t] || [];
    byTemplate[t].push(e.metrics);
    byBucket[b] = byBucket[b] || [];
    byBucket[b].push(e.metrics);
  }

  const summarizeGroup = (map) =>
    Object.fromEntries(
      Object.entries(map).map(([k, list]) => [
        k,
        {
          n: list.length,
          viralHit500Pct: round((list.filter((m) => (m.likes_7d ?? 0) >= 500).length / list.length) * 100, 1),
          viralHit1000Pct: round((list.filter((m) => (m.likes_7d ?? 0) >= 1000).length / list.length) * 100, 1),
          wcm2xRatePct: round((list.filter((m) => (m.wcm_7d ?? 0) >= 2.0).length / list.length) * 100, 1),
          medLikes: round(median(list.map((m) => m.likes_7d)), 0),
          medWCM: round(median(list.map((m) => m.wcm_7d)), 2),
          medSLR: round(median(list.map((m) => m.slr_7d)), 3),
          meanPCQI: round(mean(list.map((m) => m.pcqi_7d)), 1),
        },
      ])
    );

  const readyToTune = liveMetrics.length >= 15;
  const report = {
    generatedAt: new Date().toISOString(),
    date,
    northStar: 'viral_hit_rate (WCM>=2.0x / likes>=500 / likes>=1000)',
    liveMetricCount: liveMetrics.length,
    minimumSampleForWeightMutation: 15,
    weightsMutated: false,
    currentWeightsVersion: currentWeights?.version || 'v3.0',
    openHypothesesCount: hypStore.hypotheses.filter((h) => h.status === 'open_pending_data').length,
    byTemplate: summarizeGroup(byTemplate),
    byBucket: summarizeGroup(byBucket),
    recommendation: readyToTune
      ? '样本量已达 >=15 篇，可基于上方模板/流量桶真实 PCQI 与 SLR 执行双集零泄露重标定并晋升权重版本。'
      : `当前真实闭环样本 ${liveMetrics.length}/15 篇，严禁因主观意见或极小样本盲改全局权重，保持 ${currentWeights?.version || 'v2.1'} 稳定运行并继续累积 T+7d 数据。`,
  };

  const outJson = path.join(fuxiRoot, 'data/strategy', `evolution-report-${date}.json`);
  const outMd = path.join(fuxiRoot, 'data/strategy', `evolution-report-${date}.md`);
  writeJson(outJson, report);
  const md = [
    `# 伏羲（fuxi）策略演进报告 · ${date}`,
    '',
    `- **当前权重版本**：\`${report.currentWeightsVersion}\`（本次是否自动改权重：\`${report.weightsMutated ? 'YES' : 'NO'}\`）`,
    `- **已回收真实 T+7d 闭环样本**：**${report.liveMetricCount}** 篇（晋升调权门槛：\`>= ${report.minimumSampleForWeightMutation}\`）`,
    `- **待检验主观假设数**：**${report.openHypothesesCount}** 条`,
    `- **结论**：${report.recommendation}`,
    '',
    '## 按模板表现',
    Object.keys(report.byTemplate).length
      ? JSON.stringify(report.byTemplate, null, 2)
      : '暂无真实上线闭环数据（等待 MVP 首批选题发布回收 T+7d）。',
    '',
    '## 待检验主观假设清单',
    ...(hypStore.hypotheses.length
      ? hypStore.hypotheses.map((h) => `- \`${h.hypothesis_id}\` [${h.status}] (${h.source_role}): ${h.statement}`)
      : ['- 暂无主观假设']),
    '',
  ];
  fs.writeFileSync(outMd, md.join('\n'), 'utf8');
  return report;
}
