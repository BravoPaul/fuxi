import fs from 'node:fs';
import path from 'node:path';
import { validateBriefs } from '../qa/brief-validator.mjs';
import { isCleanStructuredPainpoint } from '../synthesis/llm-synthesizer.mjs';
import {
  CONTENT_ARCHETYPES,
  INTERACTION_GOALS,
  SECONDARY_SKU_ROLES,
  isV3Brief,
  readBrief,
  findForbiddenKeysInBrief,
  detectLayoutLeakTexts,
} from '../lib/brief-accessors.mjs';

const ROBOTIC_DEFECT_RE = /（方案|·\d{2}|澳洲丨|护肤组合方案|护肤实战方案|（延伸切口）|（场景延伸）|热词[:：]/;

function charLen(s) {
  return Array.from(String(s || '')).length;
}

function round(n, digits = 2) {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function jaccard(setA, setB) {
  const inter = [...setA].filter((x) => setB.has(x));
  const union = new Set([...setA, ...setB]);
  return { shared: inter, ratio: union.size > 0 ? round(inter.length / union.size, 3) : 0 };
}

function hasUnmatchedParens(str) {
  const s = String(str || '');
  const openFull = (s.match(/（/g) || []).length;
  const closeFull = (s.match(/）/g) || []).length;
  const openHalf = (s.match(/\(/g) || []).length;
  const closeHalf = (s.match(/\)/g) || []).length;
  return openFull !== closeFull || openHalf !== closeHalf;
}

export function evaluateArm({
  label,
  briefsPath = null,
  briefsPayload,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  hermesRoster = null,
}) {
  const payload = briefsPayload || {};
  const rawBriefs = Array.isArray(payload) ? payload : (payload.briefs || []);
  const briefs = rawBriefs.map(readBrief).filter(Boolean);
  const allV3 = rawBriefs.length > 0 && rawBriefs.every(isV3Brief);
  const skuById = new Map((cleanedSignals?.skus || []).map((s) => [s.sku_id, s]));
  const benchIds = new Set((cleanedSignals?.benchmarks || []).map((b) => b.ev_id));
  const compIds = new Set((cleanedSignals?.competitors || []).map((c) => c.ev_id));
  const amateurIds = new Set(
    (cleanedSignals?.benchmarks || [])
      .filter((b) => b.signal_bucket === 'amateur_pain_mine')
      .map((b) => b.ev_id)
  );

  // 1. fuxi 12-gate QA (auto-detects v3 vs legacy v2 archive arm)
  const qaReport = validateBriefs({
    briefs: rawBriefs,
    bloggerMemories,
    cleanedSignals,
    verticalConfig,
    date,
    requireStage0Fields: true,
    allowLegacyV2: !allV3,
  });

  // 2. Hermes v3 readiness compatibility (H01–H08; zero skin/template checks on v3!)
  const rosterArr = Array.isArray(hermesRoster) ? hermesRoster : (hermesRoster?.bloggers || []);
  const rosterIds = new Set(rosterArr.map((b) => b.blogger_id || b.id));
  const archSet = new Set(CONTENT_ARCHETYPES);
  const goalSet = new Set(INTERACTION_GOALS);
  const h02Unknown = rosterArr.length > 0 ? briefs.filter((b) => !rosterIds.has(b.blogger_id)).map((b) => b.topic_id) : [];
  const h03BadArch = briefs.filter((b) => !archSet.has(b.content_archetype) || !goalSet.has(b.interaction_goal)).map((b) => `${b.topic_id}:${b.content_archetype}/${b.interaction_goal}`);
  const h05MissingHook = briefs.filter((b) => !b.ctr_hook?.core_hook || !b.ctr_hook?.must_show_entities?.length).map((b) => b.topic_id);
  const h07MissingPrio = briefs.filter((b) => !['P0', 'P1', 'P2'].includes(b.priority)).map((b) => b.topic_id);
  const h08Over20 = briefs.flatMap((b) => (b.title_directions || []).filter((t) => charLen(t) > 20).map((t) => `${b.topic_id}:${t}`));
  const hermesAllPass = h02Unknown.length === 0 && h03BadArch.length === 0
    && h05MissingHook.length === 0 && h07MissingPrio.length === 0 && h08Over20.length === 0;

  // 3. Guardrail cleanliness & v3 cross-boundary leak audit
  const luHengAcidLeaks = briefs
    .filter((b) => String(b.blogger_name || '').includes('陆恒'))
    .filter((b) => /酸/.test(JSON.stringify({
      t: b.title_directions,
      h: b.ctr_hook,
      a: b.core_angle,
      th: b.core_thesis,
      q: b.search_core_query,
      d: b.dynamic_keywords_used,
      r: b.ammo_pack?.real_reader_questions,
    })))
    .map((b) => b.topic_id);

  const priceTierMismatch = briefs
    .filter((b) => {
      const mem = (bloggerMemories || []).find((m) => m.blogger_id === b.blogger_id);
      const focus = mem?.positioning_capsule?.price_tier_focus || 'all';
      const avoidAcid = Boolean(mem?.positioning_capsule?.avoid_acid);
      if (focus === 'mid_high' && (['wanziquanhong_cream', 'roopy_hand_cream', 'dabao_sod'].includes(b.primary_sku_id) || /护手霜|铁盒/.test(`${b.primary_sku_name || ''}`))) {
        return true;
      }
      if (avoidAcid && /护手霜/.test(`${b.primary_sku_name || ''} ${b.search_core_query || ''} ${(b.title_directions || []).join(' ')}`)) {
        return true;
      }
      return false;
    })
    .map((b) => b.topic_id);

  const liSummerLeaks = briefs
    .filter((b) => String(b.blogger_name || '').includes('梨'))
    .filter((b) => /夏/.test(JSON.stringify({
      t: b.title_directions,
      h: b.ctr_hook,
      a: b.core_angle,
      th: b.core_thesis,
      q: b.search_core_query,
      d: b.dynamic_keywords_used,
    })))
    .map((b) => b.topic_id);

  const untranslatedAmateur = briefs
    .filter((b) => {
      const mem = (bloggerMemories || []).find((m) => m.blogger_id === b.blogger_id);
      const noFace = Boolean(mem?.positioning_capsule?.no_face ?? mem?.activeHardConstraints?.some((c) => /不露脸/.test(c)));
      const citesAmateur = (b.evidence_refs || []).some((r) => amateurIds.has(r));
      return noFace && citesAmateur && b.ctr_hook?.no_face_adapted !== true;
    })
    .map((b) => b.topic_id);

  const noisyPainpointLeaks = briefs
    .filter((b) => {
      const pains = b.ammo_pack?.verified_pain_points || [];
      if (pains.length === 0) return false;
      const sku = skuById.get(b.primary_sku_id);
      if (sku && !isCleanStructuredPainpoint(sku.top_pain_points)) return true;
      return pains.some((p) => {
        const s = String(p || '');
        if (s.includes('【品类通用') || s.includes('待SKU巡检')) return true;
        const tokens = s.split('、');
        return tokens.length >= 4 && tokens.every((tk) => tk.trim().length <= 4);
      });
    })
    .map((b) => b.topic_id);

  const layoutLeaks = rawBriefs.flatMap((raw) => {
    const r = readBrief(raw);
    if (!r) return [];
    const fk = r.isV3 ? findForbiddenKeysInBrief(raw).map((k) => `${r.topic_id}:key:${k}`) : [];
    const tl = r.isV3 ? detectLayoutLeakTexts(raw).map((h) => `${r.topic_id}:${h}`) : [];
    return [...fk, ...tl];
  });

  // 4. Slot mix
  const slotMix = { positioning_anchor: 0, wild_viral_breakout: 0, commercial_shell_borrow: 0 };
  for (const b of briefs) {
    const r = b.slot_role || 'positioning_anchor';
    slotMix[r] = (slotMix[r] || 0) + 1;
  }

  // 5. SKU quality & structured PK secondary_skus
  const nonGeneric = briefs.filter((b) => b.primary_sku_id && b.primary_sku_id !== 'general_skincare');
  const uniquePrimarySkus = new Set(nonGeneric.map((b) => b.primary_sku_id));
  const pkBriefs = briefs.filter((b) => b.content_archetype === 'dual_sku_pk' || b.ctr_hook?.trigger_type === 'compare_verdict');
  const pkWithSecondary = pkBriefs.filter((b) => Array.isArray(b.secondary_skus) && b.secondary_skus.some((s) => s && s.name && SECONDARY_SKU_ROLES.includes(s.role)));

  // 6. Evidence depth
  const totalRefs = briefs.reduce((s, b) => s + (Array.isArray(b.evidence_refs) ? b.evidence_refs.length : 0), 0);
  const dualAnchoredCount = briefs.filter((b) => {
    const refs = b.evidence_refs || [];
    const hasTop = refs.some((r) => /^EV-0[123]-/.test(r));
    const hasSku = refs.some((r) => /^EV-04-/.test(r));
    return hasTop && hasSku;
  }).length;
  const validNoteUrlRefs = briefs.reduce((s, b) => {
    const brs = b.ammo_pack?.benchmark_refs || [];
    return s + brs.filter((r) => typeof r?.note_url === 'string' && /^https?:\/\//.test(r.note_url)).length;
  }, 0);
  const hasRealPainOrCommentsCount = briefs.filter((b) => {
    const p = b.ammo_pack?.verified_pain_points?.length || 0;
    const q = (b.ammo_pack?.real_reader_questions || []).some((x) => /实采/.test(x));
    return p > 0 || q;
  }).length;

  // 7. Diversity (content_archetype / interaction_goal / mix_bucket — ZERO skin coverage!)
  const usedArchetypes = new Set(briefs.map((b) => b.content_archetype).filter(Boolean));
  const usedGoals = new Set(briefs.map((b) => b.interaction_goal).filter(Boolean));
  const usedBuckets = new Set(briefs.map((b) => b.mix_bucket).filter(Boolean));

  // 8. Copy craft
  const allTitles = briefs.flatMap((b) => b.title_directions || []);
  const titleLens = allTitles.map(charLen);
  const avgTitleLen = titleLens.length ? round(titleLens.reduce((a, b) => a + b, 0) / titleLens.length, 1) : 0;
  const maxTitleLen = titleLens.length ? Math.max(...titleLens) : 0;
  const titlesLe20Count = titleLens.filter((l) => l <= 20).length;
  const roboticDefects = [];
  for (const b of briefs) {
    const texts = [
      ...(b.title_directions || []),
      b.ctr_hook?.core_hook || '',
      b.primary_sku_name || '',
    ];
    for (const txt of texts) {
      if (ROBOTIC_DEFECT_RE.test(txt) || hasUnmatchedParens(txt)) {
        roboticDefects.push(`${b.topic_id}:${txt}`);
      }
    }
  }
  const headlineIn6to12Count = briefs.filter((b) => {
    const l = charLen(b.ctr_hook?.core_hook || '');
    return l >= 6 && l <= 12;
  }).length;
  const translationAppliedCount = briefs.filter((b) => b.ctr_hook?.no_face_adapted === true).length;

  // 9. VBS
  const vbsTotals = briefs.map((b) => Number(b.vbs_v3?.total || 0));
  const avgVbs = vbsTotals.length ? round(vbsTotals.reduce((a, b) => a + b, 0) / vbsTotals.length, 1) : 0;
  const prioCounts = { P0: 0, P1: 0, P2: 0 };
  for (const b of briefs) prioCounts[b.priority] = (prioCounts[b.priority] || 0) + 1;

  // 10. Telemetry
  const meta = payload.llmMeta || null;
  const totalUsage = meta?.totalUsage || {};
  const telemetry = {
    provider: meta?.provider || (payload.mode === 'deterministic' ? 'local_deterministic' : payload.mode || 'commander_manual'),
    model: meta?.model || '-',
    latencyMs: meta?.wallClockMs ?? meta?.totalLatencyMs ?? null,
    promptTokens: totalUsage.prompt_tokens ?? null,
    completionTokens: totalUsage.completion_tokens ?? null,
    reasoningTokens: totalUsage.reasoning_tokens ?? null,
    cachedTokens: totalUsage.cached_tokens ?? null,
    totalTokens: totalUsage.total_tokens ?? null,
  };

  // Bench/comp IDs for overlap
  const citedBenchOrComp = new Set(
    briefs.flatMap((b) => (b.evidence_refs || []).filter((r) => benchIds.has(r) || compIds.has(r)))
  );

  return {
    label,
    briefsPath,
    count: briefs.length,
    qa: {
      passedGates: qaReport.passedGates,
      totalGates: qaReport.totalGates,
      allPassed: qaReport.allPassed,
      failedGates: qaReport.gates.filter((g) => !g.pass).map((g) => g.id),
      mode: payload.mode || 'unknown',
      attempts: payload.attempts ?? 1,
      autoRepaired: Boolean(payload.autoRepaired),
    },
    hermesCompat: {
      allPassed: hermesAllPass,
      H01_count: briefs.length,
      H02_unknownBloggers: h02Unknown,
      H03_badArchetypes: h03BadArch,
      H05_missingCtrHooks: h05MissingHook,
      H07_missingPriority: h07MissingPrio,
      H08_over20Titles: h08Over20,
    },
    guardrailCleanliness: {
      luHengAcidLeaks,
      liSummerLeaks,
      untranslatedAmateur,
      noisyPainpointLeaks,
      priceTierMismatch,
      priceTierMismatchCount: priceTierMismatch.length,
      layoutLeaks,
      layoutLeakCount: layoutLeaks.length,
    },
    slotMix,
    skuQuality: {
      nonGenericSkuCount: nonGeneric.length,
      uniquePrimarySkuCount: uniquePrimarySkus.size,
      pkTotal: pkBriefs.length,
      pkWithSecondary: pkWithSecondary.length,
      pkWithStructuredSecondary: pkWithSecondary.length,
      pkWithSecondaryRatio: pkBriefs.length > 0 ? round(pkWithSecondary.length / pkBriefs.length, 2) : 1,
    },
    evidenceDepth: {
      avgEvidenceRefs: briefs.length ? round(totalRefs / briefs.length, 2) : 0,
      dualAnchoredCount,
      validNoteUrlRefs,
      hasRealPainOrCommentsCount,
    },
    diversity: {
      distinctArchetypesUsed: usedArchetypes.size,
      distinctInteractionGoalsUsed: usedGoals.size,
      distinctMixBucketsUsed: usedBuckets.size,
    },
    copyCraft: {
      totalTitles: allTitles.length,
      avgTitleLen,
      maxTitleLen,
      titlesLe20Ratio: titleLens.length ? round(titlesLe20Count / titleLens.length, 3) : 0,
      roboticDefectCount: roboticDefects.length,
      roboticDefectSamples: roboticDefects.slice(0, 8),
      headlineIn6to12Count,
      translationAppliedCount,
    },
    vbs: {
      avgVbs,
      minVbs: vbsTotals.length ? Math.min(...vbsTotals) : 0,
      maxVbs: vbsTotals.length ? Math.max(...vbsTotals) : 0,
      ...prioCounts,
    },
    telemetry,
    _sets: {
      primarySkus: [...uniquePrimarySkus],
      citedBenchOrComp: [...citedBenchOrComp],
    },
    _briefs: briefs,
  };
}

function fmtCellBrief(b) {
  if (!b) return '—';
  const title = b.title_directions?.[0] || '-';
  const hl = b.ctr_hook?.core_hook || '-';
  const arch = b.content_archetype || '-';
  const goal = b.interaction_goal || '-';
  const sku = b.primary_sku_id && b.primary_sku_id !== 'general_skincare' ? b.primary_sku_id : 'general';
  const secCount = Array.isArray(b.secondary_skus) ? b.secondary_skus.length : 0;
  const tr = b.ctr_hook?.no_face_adapted ? ' `[无露脸转译]`' : '';
  return `**${title}**<br>钩子「${hl}」· \`${arch}\` · \`${goal}\` · \`${sku}\`${secCount ? `(+${secCount}副)` : ''} · VBS ${b.vbs_v3?.total ?? '-'}${tr}`;
}

export function renderAbMarkdown({ date, evaluatedArms, pairwiseAB, bloggerOrder }) {
  const cols = evaluatedArms.map((a) => a.label);
  const sep = evaluatedArms.map(() => ':---:').join(' | ');
  const row = (name, fn) => `| ${name} | ${evaluatedArms.map(fn).join(' | ')} |`;

  const lines = [
    `# 伏羲（fuxi）自动化 A/B 对比报告 · ${date}`,
    '',
    `> 对比对象：${evaluatedArms.map((a) => a.label).join(' vs ')}。所有指标均由 \`src/eval/ab-evaluator.mjs\` 独立机器测算，不偏袒任何一方。`,
    '> 备注：若包含 Token 费用，请以各模型控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 缓存命中 / 总耗时。',
    '',
    '## 一、量化总分卡',
    '',
    `| 指标维度 | ${cols.join(' | ')} |`,
    `| :--- | ${sep} |`,
    row('运行模式 / 尝试次数', (a) => `\`${a.qa.mode}\` / ${a.qa.attempts}次${a.qa.autoRepaired ? ' *(autoRepaired)*' : ''}`),
    row('12 道 QA 门禁', (a) => `**${a.qa.passedGates}/${a.qa.totalGates}**${a.qa.failedGates.length ? ` (失败:${a.qa.failedGates.join(',')})` : ''}`),
    row('Hermes 兼容 (`H01–H08`)', (a) => (a.hermesCompat.allPassed ? `PASS (${a.hermesCompat.H01_count}条)` : `FAIL (形态:${a.hermesCompat.H03_badArchetypes.length}/超20字:${a.hermesCompat.H08_over20Titles.length})`)),
    row('硬边界泄漏（酸 / 夏 / 未转译 / 噪声 / 价格带 / 排版越权）', (a) => `${a.guardrailCleanliness.luHengAcidLeaks.length} / ${a.guardrailCleanliness.liSummerLeaks.length} / ${a.guardrailCleanliness.untranslatedAmateur.length} / ${a.guardrailCleanliness.noisyPainpointLeaks.length} / ${a.guardrailCleanliness.priceTierMismatchCount} / **${a.guardrailCleanliness.layoutLeakCount}**`),
    row('槽位配比（卡位 / 追爆 / 借壳）', (a) => `${a.slotMix.positioning_anchor} / ${a.slotMix.wild_viral_breakout} / ${a.slotMix.commercial_shell_borrow}`),
    row('实体 SKU 绑定数 / 唯一主 SKU 数', (a) => `**${a.skuQuality.nonGenericSkuCount}/${a.count}** / ${a.skuQuality.uniquePrimarySkuCount}`),
    row('对比/PK 题配结构化副 SKU 比例', (a) => `${a.skuQuality.pkWithStructuredSecondary}/${a.skuQuality.pkTotal} (${Math.round(a.skuQuality.pkWithSecondaryRatio * 100)}%)`),
    row('平均证据数 / 双锚定(`01/02/03+04`)', (a) => `${a.evidenceDepth.avgEvidenceRefs} / ${a.evidenceDepth.dualAnchoredCount}/${a.count}`),
    row('实采 `note_url` 引用 / 含实采痛点或热评', (a) => `${a.evidenceDepth.validNoteUrlRefs} / ${a.evidenceDepth.hasRealPainOrCommentsCount}/${a.count}`),
    row('三维多样性（形态 / 互动目标 / 流量桶）', (a) => `${a.diversity.distinctArchetypesUsed} / ${a.diversity.distinctInteractionGoalsUsed} / ${a.diversity.distinctMixBucketsUsed}`),
    row('平均/最大标题字数 / ≤20字率', (a) => `${a.copyCraft.avgTitleLen} / ${a.copyCraft.maxTitleLen} / ${Math.round(a.copyCraft.titlesLe20Ratio * 100)}%`),
    row('机械拼接/残缺缺陷数', (a) => `**${a.copyCraft.roboticDefectCount}**`),
    row('核心钩子 6–12 字命中 / 无露脸转译标记', (a) => `${a.copyCraft.headlineIn6to12Count}/${a.count} / ${a.copyCraft.translationAppliedCount}`),
    row('VBS v3.0 均值（区间）', (a) => `**${a.vbs.avgVbs}** (${a.vbs.minVbs}–${a.vbs.maxVbs})`),
    row('优先级分布 (`P0/P1/P2`)', (a) => `${a.vbs.P0} / ${a.vbs.P1} / ${a.vbs.P2}`),
    row('模型 / 耗时', (a) => `\`${a.telemetry.model}\` / ${a.telemetry.latencyMs != null ? `${(a.telemetry.latencyMs / 1000).toFixed(1)}s` : '—'}`),
    row('Token 消耗（入 / 出 / 思考 / 缓存 / 总）', (a) => (a.telemetry.totalTokens != null ? `${a.telemetry.promptTokens} / ${a.telemetry.completionTokens} / ${a.telemetry.reasoningTokens} / ${a.telemetry.cachedTokens ?? 0} / **${a.telemetry.totalTokens}**` : '—')),
    '',
  ];

  // Defect samples if any
  const armsWithDefects = evaluatedArms.filter((a) => a.copyCraft.roboticDefectCount > 0);
  if (armsWithDefects.length > 0) {
    lines.push('## 二、机械缺陷/残缺抽样', '');
    for (const a of armsWithDefects) {
      lines.push(`- **${a.label}**（${a.copyCraft.roboticDefectCount} 处）：${a.copyCraft.roboticDefectSamples.map((s) => `\`${s}\``).join('、')}`);
    }
    lines.push('');
  }

  if (pairwiseAB) {
    lines.push(
      `## ${armsWithDefects.length > 0 ? '三' : '二'}、Arm A vs Arm B 重合度分析`,
      '',
      `- **主 SKU 重合度（Jaccard）**：${pairwiseAB.primarySkuOverlap.ratio}（共享 ${pairwiseAB.primarySkuOverlap.shared.length} 个：${pairwiseAB.primarySkuOverlap.shared.map((x) => `\`${x}\``).join('、') || '无'}）`,
      `- **爆文/对标信号重合度（Jaccard）**：${pairwiseAB.benchmarkEvOverlap.ratio}（共享 ${pairwiseAB.benchmarkEvOverlap.shared.length} 个：${pairwiseAB.benchmarkEvOverlap.shared.map((x) => `\`${x}\``).join('、') || '无'}）`,
      '',
    );
  }

  // Side-by-side 15-topic table across ALL evaluated arms
  const sideHeader = evaluatedArms.map((a) => a.label).join(' | ');
  const sideSep = evaluatedArms.map(() => ':---').join(' | ');
  lines.push(
    `## ${armsWithDefects.length > 0 ? '四' : '三'}、逐博主 15 条题面并排对比（${evaluatedArms.map((a) => a.label).join(' vs ')}）`,
    '',
    `| 博主 | # | ${sideHeader} |`,
    `| :--- | :---: | ${sideSep} |`,
  );
  for (const mem of bloggerOrder) {
    const perArmLists = evaluatedArms.map((arm) => (arm._briefs || []).filter((b) => b.blogger_id === mem.blogger_id));
    const rows = Math.max(...perArmLists.map((l) => l.length), 3);
    for (let i = 0; i < rows; i++) {
      lines.push(`| ${mem.name} | ${i + 1} | ${perArmLists.map((l) => fmtCellBrief(l[i])).join(' | ')} |`);
    }
  }
  lines.push('');

  return lines.join('\n');
}

export function runAbComparison({
  arms,
  bloggerMemories,
  cleanedSignals,
  verticalConfig,
  date,
  hermesRoster = null,
  outDir = null,
  reportBaseName = 'ab-compare-deepseek-v4-pro',
}) {
  const evaluatedArms = arms.map((arm) => evaluateArm({
    label: arm.label,
    briefsPath: arm.briefsPath || null,
    briefsPayload: arm.briefsPayload,
    bloggerMemories,
    cleanedSignals,
    verticalConfig,
    date,
    hermesRoster,
  }));

  let pairwiseAB = null;
  if (evaluatedArms.length >= 2) {
    const a = evaluatedArms[evaluatedArms.length - 2];
    const b = evaluatedArms[evaluatedArms.length - 1];
    pairwiseAB = {
      armA: a.label,
      armB: b.label,
      primarySkuOverlap: jaccard(new Set(a._sets.primarySkus), new Set(b._sets.primarySkus)),
      benchmarkEvOverlap: jaccard(new Set(a._sets.citedBenchOrComp), new Set(b._sets.citedBenchOrComp)),
    };
  }

  const md = renderAbMarkdown({ date, evaluatedArms, pairwiseAB, bloggerOrder: bloggerMemories || [] });
  const serializable = {
    generatedAt: new Date().toISOString(),
    date,
    arms: evaluatedArms.map(({ _sets, _briefs, ...rest }) => rest),
    pairwiseAB,
  };

  let jsonPath = null;
  let mdPath = null;
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    jsonPath = path.join(outDir, `${reportBaseName}.json`);
    mdPath = path.join(outDir, `${reportBaseName}.md`);
    fs.writeFileSync(jsonPath, JSON.stringify(serializable, null, 2) + '\n', 'utf8');
    fs.writeFileSync(mdPath, md + '\n', 'utf8');
  }

  return { report: serializable, markdown: md, jsonPath, mdPath };
}
