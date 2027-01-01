import fs from 'node:fs';
import path from 'node:path';
import { writeCsv, writeJson } from '../lib/csv.mjs';
import { round } from '../lib/stats.mjs';
import { readBrief } from '../lib/brief-accessors.mjs';
import { renderMatrixXlsx } from './render-matrix-xlsx.mjs';

function formatBenchRefs(refs = []) {
  if (!refs.length) return '- 暂无直接对标链接（待明日补采）';
  return refs
    .map((r) => `- [\`${r.ev_id}\`] **${r.title}**（赞 ${r.likes ?? '—'} / SLR ${r.slr ?? '—'}）｜${r.note_url ? `[原帖链接](${r.note_url})` : '无直链'} — *借鉴点：${r.why_ref}*`)
    .join('\n');
}

export async function renderOutbox({
  fuxiRoot,
  outDirOverride = null,
  date,
  briefs,
  qaReport,
  bloggerMemories,
  inboxQaReport,
  tpsValidation,
  verticalConfig,
  dynamicKeywordPlan = null,
  sponsorBudgetRadar = [],
  selectionTrace = null,
}) {
  const outDir = outDirOverride ? path.resolve(outDirOverride) : path.join(fuxiRoot, 'outbox', date);
  const bloggersOutDir = path.join(outDir, 'bloggers');
  fs.mkdirSync(bloggersOutDir, { recursive: true });
  const views = (briefs || []).map(readBrief).filter(Boolean);

  // 1. Machine-readable v3.0 JSON & CSV
  const jsonPayload = {
    schema_version: '3.0',
    generatedAt: new Date().toISOString(),
    date,
    engineVersion: 'fuxi-v4.5 / VBS-v3.0',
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
  if (dynamicKeywordPlan) {
    writeJson(path.join(outDir, 'dynamic-keywords-proposal.json'), dynamicKeywordPlan);
  }
  if (selectionTrace) {
    writeJson(path.join(outDir, 'selection-trace.json'), selectionTrace);
  }

  const csvCols = [
    'topic_id', 'date', 'blogger_id', 'blogger_name', 'track_id', 'priority', 'slot_role',
    'content_archetype', 'interaction_goal', 'ctr_trigger_type', 'ctr_core_hook', 'ctr_sub_hook',
    'must_show_entities', 'no_face_adapted', 'dynamic_keywords_used', 'commercial_mode', 'mix_bucket',
    'viral_mechanism', 'search_core_query', 'effective_keywords', 'primary_sku_id', 'primary_sku_name',
    'secondary_skus', 'core_angle', 'angle_stance', 'title_directions',
    'core_thesis', 'persona_fit_reason', 'vbs_total', 'vbs_E', 'vbs_H', 'vbs_S', 'vbs_I',
    'vbs_P', 'vbs_M', 'evidence_refs', 'ad_risk_level', 'ad_risk_score', 'ad_risk_reasons',
    'shooting_boundaries', 'likes_target', 'wcm_gate', 'slr_or_comment_gate',
    'compliance_notes', 'boundary_check_note',
  ];
  writeCsv(
    path.join(outDir, 'topics-briefs.csv'),
    csvCols,
    views.map((b) => ({
      topic_id: b.topic_id,
      date: b.date,
      blogger_id: b.blogger_id,
      blogger_name: b.blogger_name,
      track_id: b.track_id || '',
      priority: b.priority || '',
      slot_role: b.slot_role || '',
      content_archetype: b.content_archetype || '',
      interaction_goal: b.interaction_goal || '',
      ctr_trigger_type: b.ctr_hook?.trigger_type || '',
      ctr_core_hook: b.ctr_hook?.core_hook || '',
      ctr_sub_hook: b.ctr_hook?.sub_hook || '',
      must_show_entities: (b.ctr_hook?.must_show_entities || []).join(' | '),
      no_face_adapted: b.ctr_hook?.no_face_adapted ? 'yes' : 'no',
      dynamic_keywords_used: (b.dynamic_keywords_used || []).join(' | '),
      commercial_mode: b.commercial_mode,
      mix_bucket: b.mix_bucket,
      viral_mechanism: b.viral_mechanism,
      search_core_query: b.search_core_query,
      effective_keywords: (b.effective_keywords || []).join(' | '),
      primary_sku_id: b.primary_sku_id,
      primary_sku_name: b.primary_sku_name,
      secondary_skus: (b.secondary_skus || []).map((s) => `${s.name}${s.sku_id ? `(${s.sku_id})` : ''}[${s.role}]`).join(' / '),
      core_angle: b.core_angle,
      angle_stance: b.angle_stance,
      title_directions: (b.title_directions || []).join(' | '),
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
      ad_risk_level: b.ad_risk_level || 'clean',
      ad_risk_score: b.ad_risk_score ?? 0,
      ad_risk_reasons: (b.ad_risk_reasons || []).map((r) => (typeof r === 'string' ? r : `${r.rule_id}:${r.detail}`)).join(' ; '),
      shooting_boundaries: [
        b.shooting_boundaries?.no_face ? '不露脸' : '可露脸',
        b.shooting_boundaries?.home_only ? '仅居家' : '不限场地',
        b.shooting_boundaries?.avoid_acid ? '禁含酸' : '',
      ].filter(Boolean).join('/'),
      likes_target: b.target_gates.likes_target,
      wcm_gate: b.target_gates.wcm_gate,
      slr_or_comment_gate: b.target_gates.slr_or_comment_gate,
      compliance_notes: b.compliance_notes,
      boundary_check_note: b.boundary_check_note,
    }))
  );

  // 1b. Styled Excel workbook (daily one-screen matrix + full review drill-down + v3 semantic hooks)
  const matrixXlsx = await renderMatrixXlsx({ outDir, date, briefs, verticalConfig });

  // 2. Per-blogger clean, scannable review card files
  const bloggerLinks = [];
  for (let i = 0; i < bloggerMemories.length; i++) {
    const mem = bloggerMemories[i];
    const p = mem.profile;
    const myBriefs = views.filter((b) => b.blogger_id === mem.blogger_id);
    const fn = `${String(i + 1).padStart(2, '0')}-${p.name.replace(/[/\\:*?"<>|]/g, '_')}-选题卡.md`;
    const fullPath = path.join(bloggersOutDir, fn);
    bloggerLinks.push({ name: p.name, fn, count: myBriefs.length, archetype: p.archetype, archivedNotes: mem.notes.length });

    const lines = [
      `# ${p.name} · 今日专属选题卡（${date}｜v3.0 双脑解耦纯自然流）`,
      '',
      `> **档案速览**：原型 \`${p.archetype}\` ｜ 粉丝 ${p.metrics_baseline.fans ?? '待同步'} ｜ 中位赞 ${p.metrics_baseline.author_median_likes ?? '待同步'} ｜ 基线 SLR ${p.metrics_baseline.baseline_slr ?? '待同步'} ｜ 已归档历史笔记 **${mem.notes.length}** 篇`,
      `> **定位**：${p.positioning}`,
      `> **物理拍摄红线**：${mem.activeHardConstraints.length ? mem.activeHardConstraints.join(' ｜ ') : '无特殊限制'}`,
      `> **今日配额**：共 **${myBriefs.length}** 条选题（严格遵守 \`v3.0\` 五区块契约，不含皮肤/模板/排版指令）`,
      '',
      '---',
      '',
    ];

    myBriefs.forEach((b, idx) => {
      const archInfo = verticalConfig.contentArchetypes?.[b.content_archetype];
      const qe = b.query_evidence || {};
      const grayBadge = b.ad_risk_level === 'gray_zone'
        ? ` ｜ **⚠️ 灰区疑似广/刷量 (score=${b.ad_risk_score ?? 0})**`
        : '';
      const secText = (b.secondary_skus || []).length
        ? b.secondary_skus.map((s) => `${s.name}${s.sku_id ? `(\`${s.sku_id}\`)` : '(`库外变体`)'} [${s.role}]`).join('、')
        : '无';
      lines.push(
        `## 选题 ${idx + 1}：\`${b.topic_id}\`${b.priority ? ` [${b.priority}]` : ''} · ${b.title_directions[0]}`,
        '',
        `> **排产与风控**：赛道 \`${b.track_id || '—'}\` ｜ 槽位 \`${b.slot_role || '—'}\` ｜ 互动目标 \`${b.interaction_goal || '—'}\` ｜ 反广风控 \`${b.ad_risk_level || 'clean'}\`${grayBadge}`,
        '',
        `> **纯语义点击钩子（视觉选模交 Hermes）**：形态 \`${b.content_archetype || '—'}\`（${archInfo?.name || '—'}）｜ 触发型 \`${b.ctr_hook?.trigger_type || '—'}\` ｜ 核心钩子：**「${b.ctr_hook?.core_hook || '—'}」**（副钩子：${b.ctr_hook?.sub_hook || '—'}）｜ 画面必现实体：${(b.ctr_hook?.must_show_entities || []).join('、') || '—'}${b.ctr_hook?.no_face_adapted ? ' ｜ *已执行无露脸转译*' : ''}`,
        ...(b.dynamic_keywords_used?.length ? [`> **AI 动态卡位词**：${b.dynamic_keywords_used.map((k) => `\`${k}\``).join(' ')}`] : []),
        '',
        `| 爆款机制 | 流量桶 | 内容形态 | 互动目标 | 核心搜词 | 主 SKU | VBS v3.0 | 目标（点赞 / WCM / 互动） |`,
        `| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- |`,
        `| **${b.viral_mechanism}** | ${b.mix_bucket} | \`${b.content_archetype}\` | \`${b.interaction_goal}\` | \`${b.search_core_query}\` | ${b.primary_sku_name} | **${b.vbs_v3.total}** (\`E${b.vbs_v3.E}/H${b.vbs_v3.H}/S${b.vbs_v3.S}/I${b.vbs_v3.I}/P${b.vbs_v3.P}/M${b.vbs_v3.M}\`) | ${b.target_gates.likes_target} / \`${b.target_gates.wcm_gate}\` / ${b.target_gates.slr_or_comment_gate} |`,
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
        `- **一句话核心主线**：${b.core_thesis}`,
        '',
        `### ④ 结构化产品与实采弹药包（100% 可溯源，零编造）`,
        `- **主 SKU**：${b.primary_sku_name}（\`${b.primary_sku_id}\`｜${b.primary_sku?.category || '—'}｜${b.primary_sku?.price_tier || '—'}）`,
        `- **副 SKU / 对照品**：${secText}`,
        `- **实采痛点**：${b.ammo_pack.verified_pain_points.length ? b.ammo_pack.verified_pain_points.join('；') : '当前 SKU 尚未实采痛点（严禁用通用模板替代）'}`,
        `- **版本 / 真假争议**：${b.ammo_pack.version_controversy.length ? b.ammo_pack.version_controversy.join('；') : '暂无已证实版本变动'}`,
        `- **真实读者问句（灰豚评论分析 / 实采）**：${b.ammo_pack.real_reader_questions.length ? b.ammo_pack.real_reader_questions.map((q) => `「${q}」`).join('；') : '暂无'}`,
        `- **对标高藏参考**：`,
        formatBenchRefs(b.ammo_pack.benchmark_refs),
        '',
        `### ⑤ 合规与拍摄边界`,
        `- **合规提示**：${b.compliance_notes}`,
        `- **拍摄红线**：${b.shooting_boundaries?.no_face ? '不露脸' : '可露脸'} / ${b.shooting_boundaries?.home_only ? '仅居家' : '不限场地'} / ${b.shooting_boundaries?.allow_hands_or_desk_realshot ? '可桌面手部实拍' : '禁桌面手部实拍'}${b.shooting_boundaries?.avoid_acid ? ' / 禁含酸' : ''}`,
        `- **边界核验**：${b.boundary_check_note}`,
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
  const archCounts = {};
  const goalCounts = {};
  for (const b of views) {
    bucketCounts[b.mix_bucket] = (bucketCounts[b.mix_bucket] || 0) + 1;
    archCounts[b.content_archetype] = (archCounts[b.content_archetype] || 0) + 1;
    goalCounts[b.interaction_goal] = (goalCounts[b.interaction_goal] || 0) + 1;
  }
  const avgVbs = round(views.reduce((s, b) => s + b.vbs_v3.total, 0) / Math.max(1, views.length), 1);

  const c60 = tpsValidation?.sets?.combined60?.comparison;
  const h30 = tpsValidation?.sets?.holdoutSim30?.comparison;
  const b30 = tpsValidation?.sets?.baseline30?.comparison;

  const slotLabel = (r) => r === 'wild_viral_breakout' ? '野生追爆(30%)' : r === 'commercial_shell_borrow' ? '商单借壳(30%)' : '主阵地卡位(70%)';
  const trackGroupsOrder = [...new Set(views.map((b) => b.track_id || 'general_image_text'))];
  const trackAssignmentLines = [];
  for (const tid of trackGroupsOrder) {
    const groupBriefs = views.filter((b) => (b.track_id || 'general_image_text') === tid);
    const recKws = (dynamicKeywordPlan?.perTrackRecommendedKeywords?.[tid] || []).map((x) => `\`${x.keyword}\``).join(' ');
    trackAssignmentLines.push(
      `### 赛道组：\`${tid}\`（${groupBriefs.length} 条）${recKws ? `｜ 建议组公共词：${recKws}` : ''}`,
      '',
      '| 博主 | 槽位角色 | 内容形态 | 互动目标 | 核心点击钩子 | 首选标题 | 无露脸转译 |',
      '| :--- | :---: | :--- | :---: | :--- | :--- | :---: |',
      ...groupBriefs.map((b) => `| ${b.blogger_name} | ${slotLabel(b.slot_role)} | \`${b.content_archetype}\` | \`${b.interaction_goal}\` | ${b.ctr_hook?.core_hook || '—'} | ${b.title_directions[0]} | ${b.ctr_hook?.no_face_adapted ? '是' : '—'} |`),
      ''
    );
  }

  const dynKwLines = dynamicKeywordPlan?.perBlogger
    ? [
        '| 博主 | 赛道组 | 定位特征 | 本月 AI 动态卡位词（4–6词，运营只需留/删） | 自动淘汰/冲突词 |',
        '| :--- | :---: | :--- | :--- | :--- |',
        ...Object.values(dynamicKeywordPlan.perBlogger).map((d) => {
          const flags = [d.price_tier_focus === 'affordable' ? '平价替代' : d.price_tier_focus === 'mid_high' ? '中高端成分' : '通用', d.avoid_acid ? '脂皮禁刷酸' : ''].filter(Boolean).join('/');
          const dropped = (d.dropped_keywords || []).map((x) => `\`${x.keyword}\`(${x.reason.split('（')[0]})`).join('、') || '无';
          return `| ${d.name} | \`${d.track_id}\` | ${flags} | ${(d.dynamic_positioning_keywords || []).map((k) => `\`${k}\``).join(' ')} | ${dropped} |`;
        }),
      ]
    : ['- 暂无动态卡位词提案'];

  const radarLines = (sponsorBudgetRadar || []).length > 0
    ? [
        '| 品牌 | 近期商单频次 | 平均赞 | 代表笔记 |',
        '| :--- | :---: | ---: | :--- |',
        ...sponsorBudgetRadar.slice(0, 12).map((r) => `| **${r.brand}** | ${r.count} | ${r.avg_likes} | ${(r.sample_titles || [])[0] || '—'} |`),
      ]
    : ['- 本期 `02/03` 暂无带显性 `cooperate_bind` 的品牌商单样本（待云端下次采集带回 `brand_names` 自动填充）。'];

  const overviewLines = [
    `# 伏羲（fuxi）v3.0 双脑解耦选题总指挥审核总览 · ${date}`,
    '',
    `> **唯一北极星**：**能火、能爆、低粉能破千/破万赞**（70%动态卡位 / 30%野生追爆 + 纯内容语义五区块工单，视觉模板/轮换/白底图盘点全权交 Hermes）。`,
    `> **给组长看的一屏总览**：**${bloggerMemories.length} 位内测博主** × 每人 **${Math.round(views.length / Math.max(1, bloggerMemories.length))} 条** = **${views.length} 条** ｜ **QA 门禁**：**\`${qaReport.passedGates}/${qaReport.totalGates} ${qaReport.allPassed ? 'ALL PASS' : 'FAILED'}\`** ｜ **平均 VBS v3.0 爆款分**：**${avgVbs}**`,
    `> **边界承诺**：\`fuxi\` 只管选题语义、落人排班、物理拍摄红线、结构化主副品与点击钩子语义；**\`hermes\` 全权负责模板路由、视觉轮换与白底图齐备度**。`,
    `> **Excel 一屏总矩阵**：[${matrixXlsx.filename}](${matrixXlsx.filename})（含「全部选题一屏总矩阵」、「完整选题卡明细」、「V3排班与语义钩子」三 Sheet）`,
    '',
    '## 一、分博主专属选题卡入口',
    '',
    '| 序号 | 博主 | 原型 | 历史归档 | 今日选题数 | 专属审阅卡 |',
    '| :---: | :--- | :---: | ---: | :---: | :--- |',
    ...bloggerLinks.map((bl, idx) => `| ${idx + 1} | **${bl.name}** | \`${bl.archetype}\` | ${bl.archivedNotes} 篇${bl.archivedNotes === 0 ? ' *(已派明日首同步)*' : ''} | ${bl.count} | [${bl.fn}](bloggers/${bl.fn}) |`),
    '',
    '## 二、按赛道组 → 落实到人排班总表（70% 卡位 / 30% 追爆）',
    '',
    ...trackAssignmentLines,
    '## 三、全部选题一屏总矩阵（唯爆论 · 纯语义 & 零撞车）',
    '',
    '| ID | 博主 | 爆款机制 | 内容形态 | 互动目标 | 核心搜词 | 主 SKU | 首选方向标题 | VBS v3.0 | 目标点赞/WCM | 核心证据 |',
    '| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- | :---: | :--- | :--- |',
    ...views.map((b) => `| \`${b.topic_id}\` | ${b.blogger_name} | ${b.viral_mechanism} | \`${b.content_archetype}\` | \`${b.interaction_goal}\` | \`${b.search_core_query}\` | ${b.primary_sku_name} | ${b.title_directions[0]} | **${b.vbs_v3.total}** | ${b.target_gates.likes_target} / \`${b.target_gates.wcm_gate}\` | ${b.evidence_refs.slice(0, 3).map((e) => `\`${e}\``).join(' ')} |`),
    '',
    `- **流量桶分布**：${Object.entries(bucketCounts).map(([k, v]) => `${k} **${v}**`).join(' ｜ ')}`,
    `- **内容形态分布**：${Object.entries(archCounts).sort().map(([k, v]) => `\`${k}\` **${v}**`).join(' ｜ ')}`,
    `- **互动目标分布**：${Object.entries(goalCounts).sort().map(([k, v]) => `\`${k}\` **${v}**`).join(' ｜ ')}`,
    '',
    '## 四、本月 AI 动态卡位词提案（运营只需点留/删）',
    '',
    ...dynKwLines,
    '',
    '## 五、近期品牌商单预算雷达（辅助商务与养号）',
    '',
    ...radarLines,
    '',
    '## 六、今日收件箱双轨验收与脏数据隔离摘要',
    '',
    inboxQaReport ? [
      `- \`01\` 热词甜区：可用甜区 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].sweetSpotValidCount}** 词｜口径漂移隔离 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].mismatchQuarantinedCount}** 条（禁假甜区）｜总隔离 **${inboxQaReport.tables['01_hotwords_and_sweetspot'].quarantinedTotal}**`,
      `- \`02\` 低粉爆文（双轨）：净可用 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].cleanVerifiedBenchmarks}** 篇（🔥 流量爆款轨 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].viralExplosionTrackCount ?? 0}** / 高藏常青轨 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].highSaveEvergreenTrackCount ?? 0}**；真实评论 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].realHuitunCommentCount}** 篇）｜隔离脏行 **${inboxQaReport.tables['02_lowfan_high_slr_bench'].quarantinedTotal}**`,
      `- \`03\` 竞品雷达（双轨）：净对标 **${inboxQaReport.tables['03_competitor_matrix_radar'].cleanCompetitors}** 号（🔥 含大流量低藏爆帖 **${inboxQaReport.tables['03_competitor_matrix_radar'].pureTrafficExplosionCount ?? 0}** 条，如金三米 5.7w 赞）｜差帖对照 **${inboxQaReport.tables['03_competitor_matrix_radar'].negativeControlsCount}**${inboxQaReport.tables['03_competitor_matrix_radar'].survivorshipBiasWarning ? '（⚠️ 明日已派差帖补采）' : ''}｜隔离 **${inboxQaReport.tables['03_competitor_matrix_radar'].quarantinedTotal}**`,
      `- \`04\` SKU 痛点：实采 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].verifiedRealSkuCount}** 款（含版本/真假争议 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].versionControversyCount}** 款）｜通用待巡检 **${inboxQaReport.tables['04_sku_heat_and_painpoints'].genericPendingSkuCount}** 款`,
      `- \`05\` 发布闭环：示例行隔离 **${inboxQaReport.tables['05_post_publish_feedback_qa'].exampleRowsQuarantined}** 条`,
    ].join('\n') : '- 未附收件箱报告',
    '',
    '## 七、VBS v3.0 零泄露双集校准快照（60 真实灰豚词）',
    '',
    c60 ? [
      '| 数据集 | Naive 追大词 | TPS v2.1 | **VBS v3.0 (唯爆论)** | `VBS ρ(avgLikes)` | `VBS ρ(compEff)` |',
      '| :--- | :---: | :---: | :---: | :---: | :---: |',
      `| 历史基线 30 词 | ${b30.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${b30.fullTPSv2_1.topKSweetSpotWinPrecision} | **${b30.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${b30.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${b30.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
      `| **样本外留出 sim30** | ${h30.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${h30.fullTPSv2_1.topKSweetSpotWinPrecision} | **${h30.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${h30.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${h30.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
      `| **全量合并 60 词** | ${c60.demandOnlyBaseline.topKSweetSpotWinPrecision} | ${c60.fullTPSv2_1.topKSweetSpotWinPrecision} | **${c60.fullVBSv3?.topKSweetSpotWinPrecision ?? '—'}** | \`${c60.fullVBSv3?.spearman_avgLikes ?? '—'}\` | \`${c60.fullVBSv3?.spearman_compEff ?? '—'}\` |`,
    ].join('\n') : '- 暂无验证报告',
    '',
    '## 八、12 道硬 QA 门禁结果',
    '',
    ...qaReport.gates.map((g) => `- [${g.pass ? 'PASS' : 'FAIL'}] \`${g.id}\` ${g.name}`),
    '',
    '## 九、组长批审操作',
    '- 打开上方各博主专属选题卡核阅，若有修改意见或博主反馈，直接通过 `npm run fuxi:feedback` 录入（客观硬边界立即写入记忆，主观判断进假设库待 T+7d 数据检验）。',
    '- 放行后的 `topics-briefs.json` / `topics-briefs.csv` 可直接移交下游「笔记生成流程」。',
    '',
  ];

  fs.writeFileSync(path.join(outDir, '00-组长审核总览.md'), overviewLines.join('\n'), 'utf8');
  return { outDir, bloggerLinks, xlsxPath: matrixXlsx.xlsxPath, xlsxFilename: matrixXlsx.filename };
}
