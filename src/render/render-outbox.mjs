import fs from 'node:fs';
import path from 'node:path';
import { writeCsv, writeJson } from '../lib/csv.mjs';
import { round } from '../lib/stats.mjs';
import { renderMatrixXlsx } from './render-matrix-xlsx.mjs';

function formatBenchRefs(refs = []) {
  if (!refs.length) return '- 暂无直接对标链接（待明日补采）';
  return refs
    .map((r) => `- [\`${r.ev_id}\`] **${r.title}**（赞 ${r.likes ?? '—'} / SLR ${r.slr ?? '—'}）｜${r.note_url ? `[原帖链接](${r.note_url})` : '无直链'} — *借鉴点：${r.why_ref}*`)
    .join('\n');
}

export async function renderOutbox({
  fuxiRoot,
  date,
  briefs,
  qaReport,
  bloggerMemories,
  inboxQaReport,
  tpsValidation,
  verticalConfig,
}) {
  const outDir = path.join(fuxiRoot, 'outbox', date);
  const bloggersOutDir = path.join(outDir, 'bloggers');
  fs.mkdirSync(bloggersOutDir, { recursive: true });

  // 1. Machine-readable JSON & CSV (downstream Note Generation contract)
  const jsonPayload = {
    generatedAt: new Date().toISOString(),
    date,
    engineVersion: 'fuxi-v0.2 / VBS-v3.0 (唯爆论)',
    vertical: verticalConfig.vertical,
    format: verticalConfig.format,
    commercialMode: 'organic_only',
    qaPassed: qaReport.allPassed,
    passedGates: `${qaReport.passedGates}/${qaReport.totalGates}`,
    totalBriefs: briefs.length,
    briefs,
  };
  writeJson(path.join(outDir, 'topics-briefs.json'), jsonPayload);
  writeJson(path.join(outDir, 'qa-gate-report.json'), qaReport);

  const csvCols = [
    'topic_id', 'date', 'blogger_id', 'blogger_name', 'track_id', 'priority', 'commercial_mode', 'mix_bucket',
    'viral_mechanism', 'recommended_template', 'search_core_query', 'effective_keywords', 'primary_sku_id', 'primary_sku_name',
    'secondary_skus', 'core_angle', 'angle_stance', 'title_directions', 'cover_hook_directions',
    'core_thesis', 'persona_fit_reason', 'vbs_total', 'vbs_E', 'vbs_H', 'vbs_S', 'vbs_I',
    'vbs_P', 'vbs_M', 'evidence_refs', 'asset_completeness', 'ad_risk_level', 'ad_risk_score', 'ad_risk_reasons',
    'likes_target', 'wcm_gate', 'slr_or_comment_gate',
    'compliance_notes', 'blogger_boundary_check',
  ];
  writeCsv(
    path.join(outDir, 'topics-briefs.csv'),
    csvCols,
    briefs.map((b) => ({
      topic_id: b.topic_id,
      date: b.date,
      blogger_id: b.blogger_id,
      blogger_name: b.blogger_name,
      track_id: b.track_id || '',
      priority: b.priority || '',
      commercial_mode: b.commercial_mode,
      mix_bucket: b.mix_bucket,
      viral_mechanism: b.viral_mechanism,
      recommended_template: b.recommended_template,
      search_core_query: b.search_core_query,
      effective_keywords: (b.effective_keywords || []).join(' | '),
      primary_sku_id: b.primary_sku_id,
      primary_sku_name: b.primary_sku_name,
      secondary_skus: (b.secondary_skus || []).join(' / '),
      core_angle: b.core_angle,
      angle_stance: b.angle_stance,
      title_directions: (b.title_directions || []).join(' | '),
      cover_hook_directions: (b.cover_hook_directions || []).join(' | '),
      core_thesis: b.core_thesis,
      persona_fit_reason: b.persona_fit_reason,
      vbs_total: b.vbs_v3.total,
      vbs_E: b.vbs_v3.E,
      vbs_H: b.vbs_v3.H,
      vbs_S: b.vbs_v3.S,
      vbs_I: b.vbs_v3.I,
      vbs_P: b.vbs_v3.P,
      vbs_M: b.vbs_v3.M,
      evidence_refs: (b.evidence_refs || []).join(' '),
      asset_completeness: b.asset_completeness || 'missing',
      ad_risk_level: b.ad_risk_level || 'clean',
      ad_risk_score: b.ad_risk_score ?? 0,
      ad_risk_reasons: (b.ad_risk_reasons || []).map((r) => (typeof r === 'string' ? r : `${r.rule_id}:${r.detail}`)).join(' ; '),
      likes_target: b.target_gates.likes_target,
      wcm_gate: b.target_gates.wcm_gate,
      slr_or_comment_gate: b.target_gates.slr_or_comment_gate,
      compliance_notes: b.guardrails.compliance_notes,
      blogger_boundary_check: b.guardrails.blogger_boundary_check,
    }))
  );

  // 1b. Styled Excel workbook (daily one-screen matrix + full review drill-down)
  const matrixXlsx = await renderMatrixXlsx({ outDir, date, briefs, verticalConfig });

  // 2. Per-blogger clean, scannable review card files
  const bloggerLinks = [];
  for (let i = 0; i < bloggerMemories.length; i++) {
    const mem = bloggerMemories[i];
    const p = mem.profile;
    const myBriefs = briefs.filter((b) => b.blogger_id === mem.blogger_id);
    const fn = `${String(i + 1).padStart(2, '0')}-${p.name.replace(/[/\\:*?"<>|]/g, '_')}-选题卡.md`;
    const fullPath = path.join(bloggersOutDir, fn);
    bloggerLinks.push({ name: p.name, fn, count: myBriefs.length, archetype: p.archetype, archivedNotes: mem.notes.length });

    const lines = [
      `# ${p.name} · 今日专属选题卡（${date}｜纯自然流 MVP）`,
      '',
      `> **档案速览**：原型 \`${p.archetype}\` ｜ 粉丝 ${p.metrics_baseline.fans ?? '待同步'} ｜ 中位赞 ${p.metrics_baseline.author_median_likes ?? '待同步'} ｜ 基线 SLR ${p.metrics_baseline.baseline_slr ?? '待同步'} ｜ 已归档历史笔记 **${mem.notes.length}** 篇`,
      `> **定位**：${p.positioning}`,
      `> **硬边界**：${mem.activeHardConstraints.length ? mem.activeHardConstraints.join(' ｜ ') : '无特殊限制'}`,
      `> **今日配额**：共 **${myBriefs.length}** 条选题（严格遵守 \`Topic Brief Contract\`，不含逐页剧本与逐字文案）`,
      '',
      '---',
      '',
    ];

    myBriefs.forEach((b, idx) => {
      const tplInfo = verticalConfig.templates[b.recommended_template];
      const qe = b.query_evidence || {};
      const grayBadge = b.ad_risk_level === 'gray_zone'
        ? ` ｜ **⚠️ 灰区疑似广/刷量 (score=${b.ad_risk_score ?? 0})**`
        : '';
      lines.push(
        `## 选题 ${idx + 1}：\`${b.topic_id}\`${b.priority ? ` [${b.priority}]` : ''} · ${b.title_directions[0]}`,
        '',
        ...(b.track_id || b.asset_completeness || grayBadge ? [
          `> **赛道/资产/风控**：赛道 \`${b.track_id || '—'}\` ｜ 资产完整度 \`${b.asset_completeness || 'missing'}\` ｜ 反广风控 \`${b.ad_risk_level || 'clean'}\`${grayBadge}`,
          '',
        ] : []),
        `| 爆款机制 | 流量桶 | 推荐打法 | 核心搜词 | 主 SKU | VBS v3.0 爆款分 | 目标（点赞 / WCM / 互动） |`,
        `| :--- | :--- | :--- | :--- | :--- | :---: | :--- |`,
        `| **${b.viral_mechanism}** | ${b.mix_bucket} | \`${b.recommended_template}\` ${tplInfo?.name || ''} | \`${b.search_core_query}\` | ${b.primary_sku_name} | **${b.vbs_v3.total}** (\`E${b.vbs_v3.E}/H${b.vbs_v3.H}/S${b.vbs_v3.S}/I${b.vbs_v3.I}/P${b.vbs_v3.P}/M${b.vbs_v3.M}\`) | ${b.target_gates.likes_target} / \`${b.target_gates.wcm_gate}\` / ${b.target_gates.slr_or_comment_gate} |`,
        '',
        `### ① 为什么这条能火 + 账号承接/避重`,
        `- **爆款与人设契合**：${b.persona_fit_reason}`,
        `- **避重核验**：已核对历史 ${b.history_dedup_check.checked_history_count} 篇笔记（最高标题相似度 \`${b.history_dedup_check.max_title_similarity}\`）｜同 SKU 最近发布：${b.history_dedup_check.last_same_sku_days_ago ?? '未曾主讲'}｜结论：${b.history_dedup_check.conclusion}`,
        '',
        `### ② 搜索靶心与灰豚硬证据`,
        `- **来源**：\`${qe.source}\` ｜ **证据编号**：${b.evidence_refs.map((e) => `\`${e}\``).join(' ')}`,
        `- **实测数据**：近30天图文供给 ${qe.search_note_count_30d ?? '待测'} 篇（\`${qe.supply_band ?? 'unmeasured'}\`）｜Top1赞 ${qe.top1_likes ?? '—'}｜Top1 SLR ${qe.top1_slr ?? '—'}｜Top5中位SLR ${qe.top5_median_slr ?? '—'}｜前5投流率 ${qe.paid_rate_top5 ?? '—'}｜低粉破500：${qe.lowfan_hit_500 === true ? '是' : qe.lowfan_hit_500 === false ? '否' : '待测'}`,
        '',
        `### ③ 切口立场与方向标题`,
        `- **切口立场**：${b.angle_stance}`,
        `- **方向标题（供下游定稿挑选/润色）**：`,
        ...b.title_directions.map((t, k) => `  ${k + 1}. ${t}`),
        `- **封面大字方向**：${b.cover_hook_directions.map((h) => `「${h}」`).join(' ／ ')}`,
        `- **推荐结构与一句话核心主线**：\`${b.recommended_template}\` — ${b.core_thesis}`,
        '',
        `### ④ 实采弹药包（100% 可溯源，零编造）`,
        `- **副 SKU / 参照品**：${(b.secondary_skus || []).length ? b.secondary_skus.join('、') : '无'}`,
        `- **实采痛点**：${b.ammo_pack.verified_pain_points.length ? b.ammo_pack.verified_pain_points.join('；') : '当前 SKU 尚未实采痛点（已派单补采，严禁用通用模板替代）'}`,
        `- **版本 / 真假争议**：${b.ammo_pack.version_controversy.length ? b.ammo_pack.version_controversy.join('；') : '暂无已证实版本变动'}`,
        `- **真实读者问句（灰豚评论分析 / 实采）**：${b.ammo_pack.real_reader_questions.length ? b.ammo_pack.real_reader_questions.map((q) => `「${q}」`).join('；') : '暂无'}`,
        `- **对标高藏参考**：`,
        formatBenchRefs(b.ammo_pack.benchmark_refs),
        '',
        `### ⑤ 合规红线与组长审阅`,
        `- **合规提示**：${b.guardrails.compliance_notes}`,
        `- **边界核验**：${b.guardrails.blogger_boundary_check}`,
        `- **组长审定**：\`[ ] 通过放行\`  \`[ ] 改切口\`  \`[ ] 驳回（原因：__________）\``,
        '',
        '---',
        ''
      );
    });

    fs.writeFileSync(fullPath, lines.join('\n'), 'utf8');
  }

  // 3. Executive Team Lead overview (`00-组长审核总览.md`)
  const bucketCounts = {};
  const tplCounts = {};
  for (const b of briefs) {
    bucketCounts[b.mix_bucket] = (bucketCounts[b.mix_bucket] || 0) + 1;
    tplCounts[b.recommended_template] = (tplCounts[b.recommended_template] || 0) + 1;
  }
  const avgVbs = round(briefs.reduce((s, b) => s + b.vbs_v3.total, 0) / Math.max(1, briefs.length), 1);

  const c60 = tpsValidation?.sets?.combined60?.comparison;
  const h30 = tpsValidation?.sets?.holdoutSim30?.comparison;
  const b30 = tpsValidation?.sets?.baseline30?.comparison;

  const overviewLines = [
    `# 伏羲（fuxi）唯爆论 · 每日选题总指挥审核总览 · ${date}`,
    '',
    `> **唯一北极星**：**能火、能爆、低粉能破千/破万赞**（不纠结原创与教条有用；\`V1/V2/V3\` 翻拍洗稿、强情绪冲突、求助钓鱼全开绿灯，仅守防限流底线与真实数据不编造）。`,
    `> **给组长看的一屏总览**：杭州亚优文化 **${bloggerMemories.length} 位内测博主** × 每人 **3 条** = **${briefs.length} 条** ｜ **QA 门禁**：**\`${qaReport.passedGates}/${qaReport.totalGates} ${qaReport.allPassed ? 'ALL PASS' : 'FAILED'}\`** ｜ **平均 VBS v3.0 爆款分**：**${avgVbs}**`,
    `> **边界承诺**：只交爆款选题决策、打法形态（\`V1–V3 / T1–T9\`）与真实弹药包，**不越界写逐页剧本/逐字文案/视觉排版**。机读协议见 \`topics-briefs.json\` / \`topics-briefs.csv\`。`,
    `> **Excel 一屏总矩阵**：[${matrixXlsx.filename}](${matrixXlsx.filename})（含「全部选题一屏总矩阵」与「完整选题卡明细」双 Sheet，每日随 \`fuxi:validate-outbox\` 自动生成）`,
    '',
    '## 一、分博主专属选题卡入口',
    '',
    '| 序号 | 博主 | 原型 | 历史归档 | 今日选题数 | 专属审阅卡 |',
    '| :---: | :--- | :---: | ---: | :---: | :--- |',
    ...bloggerLinks.map((bl, idx) => `| ${idx + 1} | **${bl.name}** | \`${bl.archetype}\` | ${bl.archivedNotes} 篇${bl.archivedNotes === 0 ? ' *(已派明日首同步)*' : ''} | ${bl.count} | [${bl.fn}](bloggers/${bl.fn}) |`),
    '',
    '## 二、全部选题一屏总矩阵（唯爆论 · 按人设承接 & 零撞车）',
    '',
    '| ID | 博主 | 爆款机制 | 打法 | 核心搜词 | 主 SKU | 首选方向标题 | VBS v3.0 | 目标点赞/WCM | 核心证据 |',
    '| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :---: | :--- | :--- |',
    ...briefs.map((b) => `| \`${b.topic_id}\` | ${b.blogger_name} | ${b.viral_mechanism} | \`${b.recommended_template}\` | \`${b.search_core_query}\` | ${b.primary_sku_name} | ${b.title_directions[0]} | **${b.vbs_v3.total}** | ${b.target_gates.likes_target} / \`${b.target_gates.wcm_gate}\` | ${b.evidence_refs.slice(0, 3).map((e) => `\`${e}\``).join(' ')} |`),
    '',
    `- **流量桶分布**：${Object.entries(bucketCounts).map(([k, v]) => `${k} **${v}**`).join(' ｜ ')}`,
    `- **打法分布（零 \`T10\`）**：${Object.entries(tplCounts).sort().map(([k, v]) => `\`${k}\` **${v}**`).join(' ｜ ')}`,
    '',
    '## 三、今日收件箱双轨验收与脏数据隔离摘要',
    '',
    inboxQaReport ? [
      `- \`01\` 热词甜区：可用甜区 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].sweetSpotValidCount}** 词｜口径漂移隔离 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].mismatchQuarantinedCount}** 条（禁假甜区）｜总隔离 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].quarantinedTotal}**`,
      `- \`02\` 低粉爆文（双轨）：净可用 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].cleanVerifiedBenchmarks}** 篇（🔥 流量爆款轨 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].viralExplosionTrackCount ?? 0}** / 高藏常青轨 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].highSaveEvergreenTrackCount ?? 0}**；真实评论 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].realHuitunCommentCount}** 篇）｜隔离脏行 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].quarantinedTotal}**`,
      `- \`03\` 竞品雷达（双轨）：净对标 **${inboxQaReport.tables['03_competitor_matrix_radar'].cleanCompetitors}** 号（🔥 含大流量低藏爆帖 **${inboxQaReport.tables['03_competitor_matrix_radar'].pureTrafficExplosionCount ?? 0}** 条，如金三米 5.7w 赞）｜差帖对照 **${inboxQaReport.tables['03_competitor_matrix_radar'].negativeControlsCount}**${inboxQaReport.tables['03_competitor_matrix_radar'].survivorshipBiasWarning ? '（⚠️ 明日已派差帖补采）' : ''}｜隔离 **${inboxQaReport.tables['03_competitor_matrix_radar'].quarantinedTotal}**`,
      `- \`04\` SKU 痛点：实采 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].verifiedRealSkuCount}** 款（含版本/真假争议 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].versionControversyCount}** 款）｜通用待巡检 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].genericPendingSkuCount}** 款`,
      `- \`05\` 发布闭环：示例行隔离 **${inboxQaReport.tables['05_post_publish_feedback_qa'].exampleRowsQuarantined}** 条`,
    ].join('\n') : '- 未附收件箱报告',
    '',
    '## 四、VBS v3.0 零泄露双集校准快照（60 真实灰豚词）',
    '',
    c60 ? [
      '| 数据集 | Naive 追大词 | TPS v2.1 | **VBS v3.0 (唯爆论)** | `VBS ρ(avgLikes)` | `VBS ρ(compEff)` |',
      '| :--- | :---: | :---: | :---: | :---: | :---: |',
      `| 历史基线 30 词 | ${b30.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${b30.fullTPSv2_1.topKSweetSpotWinPrecision} | **${b30.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${b30.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${b30.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
      `| **样本外留出 sim30** | ${h30.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${h30.fullTPSv2_1.topKSweetSpotWinPrecision} | **${h30.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${h30.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${h30.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
      `| **全量合并 60 词** | ${c60.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${c60.fullTPSv2_1.topKSweetSpotWinPrecision} | **${c60.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${c60.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${c60.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
    ].join('\n') : '- 暂无验证报告',
    '',
    '## 五、12 道硬 QA 门禁结果',
    '',
    ...qaReport.gates.map((g) => `- [${g.pass ? 'PASS' : 'FAIL'}] \`${g.id}\` ${g.name}`),
    '',
    '## 六、组长批审操作',
    '- 打开上方各博主专属选题卡核阅，若有修改意见或博主反馈，直接通过 `npm run fuxi:feedback` 录入（客观硬边界立即写入记忆，主观判断进假设库待 T+7d 数据检验）。',
    '- 放行后的 `topics-briefs.json` / `topics-briefs.csv` 可直接移交下游「笔记生成流程」。',
    '',
  ];

  fs.writeFileSync(path.join(outDir, '00-组长审核总览.md'), overviewLines.join('\n'), 'utf8');
  return { outDir, bloggerLinks, xlsxPath: matrixXlsx.xlsxPath, xlsxFilename: matrixXlsx.filename };
}
