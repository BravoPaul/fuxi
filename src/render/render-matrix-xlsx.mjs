import path from 'node:path';
import ExcelJS from 'exceljs';
import { readBrief } from '../lib/brief-accessors.mjs';

export const SUMMARY_SHEET_NAME = '全部选题一屏总矩阵';
export const DETAIL_SHEET_NAME = '完整选题卡明细';
export const V3_SHEET_NAME = 'V3排班与语义钩子';

export const V3_COLUMNS = [
  { header: 'ID', key: 'topic_id', width: 22, align: 'center' },
  { header: '赛道组', key: 'track_id', width: 16, align: 'center' },
  { header: '博主', key: 'blogger_name', width: 22, align: 'left' },
  { header: '槽位角色', key: 'slot_role', width: 16, align: 'center' },
  { header: '内容形态', key: 'content_archetype', width: 24, align: 'center' },
  { header: '互动目标', key: 'interaction_goal', width: 16, align: 'center' },
  { header: 'CTR触发型', key: 'trigger_type', width: 20, align: 'center' },
  { header: '核心点击钩子(6-12字)', key: 'core_hook', width: 24, align: 'left' },
  { header: '副钩子', key: 'sub_hook', width: 24, align: 'left' },
  { header: '必现画面实体', key: 'must_show_entities', width: 28, align: 'left' },
  { header: '无露脸转译', key: 'no_face_adapted', width: 11, align: 'center' },
  { header: '动态卡位词', key: 'dynamic_keywords_used', width: 24, align: 'left' },
  { header: '首选标题(<=20字)', key: 'first_title', width: 32, align: 'left' },
];

export const SUMMARY_COLUMNS = [
  { header: 'ID', key: 'topic_id', width: 23, align: 'center' },
  { header: '博主', key: 'blogger_name', width: 24, align: 'left' },
  { header: '爆款机制', key: 'viral_mechanism', width: 26, align: 'left' },
  { header: '内容形态', key: 'content_archetype', width: 22, align: 'center' },
  { header: '互动目标', key: 'interaction_goal', width: 14, align: 'center' },
  { header: '核心搜词', key: 'search_core_query', width: 21, align: 'left' },
  { header: '主 SKU', key: 'primary_sku_name', width: 30, align: 'left' },
  { header: '首选方向标题', key: 'first_title', width: 46, align: 'left' },
  { header: 'VBS v3.0', key: 'vbs_total', width: 14, align: 'center' },
  { header: '目标点赞/WCM', key: 'target_gates', width: 29, align: 'center' },
  { header: '核心证据', key: 'evidence_refs', width: 44, align: 'left' },
];

export const DETAIL_COLUMNS = [
  { header: 'ID', key: 'topic_id', width: 23, align: 'center' },
  { header: '博主', key: 'blogger_name', width: 22, align: 'left' },
  { header: '流量桶', key: 'mix_bucket', width: 16, align: 'center' },
  { header: '爆款机制', key: 'viral_mechanism', width: 24, align: 'left' },
  { header: '内容形态', key: 'content_archetype', width: 24, align: 'center' },
  { header: '互动目标', key: 'interaction_goal', width: 15, align: 'center' },
  { header: '核心搜词', key: 'search_core_query', width: 20, align: 'left' },
  { header: '主SKU', key: 'primary_sku_name', width: 28, align: 'left' },
  { header: '副SKU(结构化)', key: 'secondary_skus', width: 34, align: 'left' },
  { header: '切口立场', key: 'angle_stance', width: 38, align: 'left' },
  { header: '备选标题1-3', key: 'title_directions', width: 48, align: 'left' },
  { header: '核心钩子语义', key: 'core_hook', width: 26, align: 'left' },
  { header: '一句话核心主线', key: 'core_thesis', width: 40, align: 'left' },
  { header: '实采痛点', key: 'verified_pain_points', width: 42, align: 'left' },
  { header: '版本/真假争议', key: 'version_controversy', width: 34, align: 'left' },
  { header: '真实读者问句', key: 'real_reader_questions', width: 38, align: 'left' },
  { header: '对标参考链接', key: 'benchmark_refs', width: 52, align: 'left' },
  { header: '为什么能火', key: 'persona_fit_reason', width: 38, align: 'left' },
  { header: '合规与拍摄边界', key: 'compliance_and_boundary', width: 38, align: 'left' },
  { header: 'VBS v3.0', key: 'vbs_total', width: 14, align: 'center' },
  { header: '目标点赞/WCM', key: 'target_gates', width: 29, align: 'center' },
  { header: '组长审定', key: 'team_lead_verdict', width: 14, align: 'center' },
];

const HEADER_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F2937' },
};

const ALT_ROW_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const WHITE_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFFFFF' },
};

const HIGH_VBS_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFEF3C7' },
};

const CELL_BORDER = {
  top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
  left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
  bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
  right: { style: 'thin', color: { argb: 'FFE5E7EB' } },
};

const HEADER_BORDER = {
  top: { style: 'thin', color: { argb: 'FF1F2937' } },
  left: { style: 'thin', color: { argb: 'FF374151' } },
  bottom: { style: 'medium', color: { argb: 'FF111827' } },
  right: { style: 'thin', color: { argb: 'FF374151' } },
};

const FONT_NAME = 'Microsoft YaHei';

function estimateVisualUnits(text) {
  let units = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0) ?? 0;
    units += code > 0x7f ? 2 : 1;
  }
  return units;
}

function estimateRowHeight(rowValues, columns, { lineHeight = 16, pad = 12, minHeight = 28, maxHeight = 220 } = {}) {
  let maxLines = 1;
  for (const col of columns) {
    const val = rowValues[col.key];
    if (val == null || val === '') continue;
    const text = String(val);
    const usableUnits = Math.max(8, Math.floor((col.width - 3) * 1.05));
    const lines = text.split('\n').reduce((acc, part) => {
      const units = estimateVisualUnits(part);
      return acc + Math.max(1, Math.ceil(units / usableUnits));
    }, 0);
    if (lines > maxLines) maxLines = lines;
  }
  return Math.min(maxHeight, Math.max(minHeight, maxLines * lineHeight + pad));
}

function applyHeaderStyle(sheet, columns) {
  const headerRow = sheet.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    cell.border = HEADER_BORDER;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });

  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, sheet.rowCount), column: columns.length },
  };
}

function formatBenchRefsPlain(refs = []) {
  if (!refs.length) return '';
  return refs
    .map((r) => {
      const head = `[${r.ev_id}] ${r.title}（赞${r.likes ?? '—'} / SLR ${r.slr ?? '—'}）`;
      return r.note_url ? `${head}\n${r.note_url}` : head;
    })
    .join('\n\n');
}

function formatArchetypeLabel(code, verticalConfig) {
  const name = verticalConfig?.contentArchetypes?.[code]?.name;
  return name ? `${code} (${name})` : String(code || '');
}

export async function renderMatrixXlsx({ outDir, date, briefs, verticalConfig }) {
  const filename = `00-全部选题一屏总矩阵-${date}.xlsx`;
  const xlsxPath = path.join(outDir, filename);
  const views = (briefs || []).map(readBrief).filter(Boolean);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'fuxi-topic-brain';
  wb.created = new Date();

  // Sheet 1: 全部选题一屏总矩阵 (pure semantic v3 columns)
  const summarySheet = wb.addWorksheet(SUMMARY_SHEET_NAME, {
    properties: { defaultRowHeight: 26 },
  });
  summarySheet.columns = SUMMARY_COLUMNS.map(({ header, key, width }) => ({ header, key, width }));

  views.forEach((b, idx) => {
    const vbsTotal = Number(b.vbs_v3?.total ?? 0);
    const rowObj = {
      topic_id: b.topic_id || '',
      blogger_name: b.blogger_name || '',
      viral_mechanism: b.viral_mechanism || '',
      content_archetype: b.content_archetype || '',
      interaction_goal: b.interaction_goal || '',
      search_core_query: b.search_core_query || '',
      primary_sku_name: b.primary_sku_name || '',
      first_title: b.title_directions?.[0] || '',
      vbs_total: vbsTotal,
      target_gates: `${b.target_gates?.likes_target || ''} / ${b.target_gates?.wcm_gate || ''}`,
      evidence_refs: (b.evidence_refs || []).slice(0, 3).join(' '),
    };
    const row = summarySheet.addRow(rowObj);
    const fill = idx % 2 === 1 ? ALT_ROW_FILL : WHITE_FILL;
    row.height = estimateRowHeight(rowObj, SUMMARY_COLUMNS, { lineHeight: 16, pad: 12, minHeight: 28, maxHeight: 72 });

    SUMMARY_COLUMNS.forEach((col, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      const isVbs = col.key === 'vbs_total';
      const isHighVbs = isVbs && vbsTotal >= 95;
      const isArch = col.key === 'content_archetype';
      const isId = col.key === 'topic_id';
      cell.fill = isHighVbs ? HIGH_VBS_FILL : fill;
      cell.border = CELL_BORDER;
      cell.font = {
        name: FONT_NAME,
        size: 10,
        bold: isVbs || isArch,
        color: { argb: isHighVbs ? 'FF92400E' : isId ? 'FF374151' : 'FF111827' },
      };
      cell.alignment = {
        horizontal: col.align,
        vertical: 'middle',
        wrapText: true,
      };
      if (isVbs) {
        cell.numFmt = '0';
      }
    });
  });

  applyHeaderStyle(summarySheet, SUMMARY_COLUMNS);

  // Sheet 2: 完整选题卡明细 (full drill-down for review)
  const detailSheet = wb.addWorksheet(DETAIL_SHEET_NAME, {
    properties: { defaultRowHeight: 26 },
  });
  detailSheet.columns = DETAIL_COLUMNS.map(({ header, key, width }) => ({ header, key, width }));

  views.forEach((b, idx) => {
    const vbsTotal = Number(b.vbs_v3?.total ?? 0);
    const secStr = (b.secondary_skus || [])
      .map((s) => `${s.name}${s.sku_id ? `(${s.sku_id})` : ''}[${s.role}]`)
      .join(' / ');
    const rowObj = {
      topic_id: b.topic_id || '',
      blogger_name: b.blogger_name || '',
      mix_bucket: b.mix_bucket || '',
      viral_mechanism: b.viral_mechanism || '',
      content_archetype: formatArchetypeLabel(b.content_archetype, verticalConfig),
      interaction_goal: b.interaction_goal || '',
      search_core_query: b.search_core_query || '',
      primary_sku_name: b.primary_sku_name || '',
      secondary_skus: secStr,
      angle_stance: b.angle_stance || '',
      title_directions: (b.title_directions || []).map((t, i) => `${i + 1}. ${t}`).join('\n'),
      core_hook: [b.ctr_hook?.core_hook, b.ctr_hook?.sub_hook].filter(Boolean).join('\n'),
      core_thesis: b.core_thesis || '',
      verified_pain_points: (b.ammo_pack?.verified_pain_points || []).join('\n'),
      version_controversy: (b.ammo_pack?.version_controversy || []).join('\n'),
      real_reader_questions: (b.ammo_pack?.real_reader_questions || []).join('\n'),
      benchmark_refs: formatBenchRefsPlain(b.ammo_pack?.benchmark_refs || []),
      persona_fit_reason: b.persona_fit_reason || '',
      compliance_and_boundary: [b.compliance_notes || '', b.boundary_check_note || ''].filter(Boolean).join('\n'),
      vbs_total: vbsTotal,
      target_gates: `${b.target_gates?.likes_target || ''} / ${b.target_gates?.wcm_gate || ''}`,
      team_lead_verdict: '',
    };
    const row = detailSheet.addRow(rowObj);
    const fill = idx % 2 === 1 ? ALT_ROW_FILL : WHITE_FILL;
    row.height = estimateRowHeight(rowObj, DETAIL_COLUMNS, { lineHeight: 15, pad: 14, minHeight: 42, maxHeight: 240 });

    DETAIL_COLUMNS.forEach((col, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      const isVbs = col.key === 'vbs_total';
      const isHighVbs = isVbs && vbsTotal >= 95;
      cell.fill = isHighVbs ? HIGH_VBS_FILL : fill;
      cell.border = CELL_BORDER;
      cell.font = {
        name: FONT_NAME,
        size: 9.5,
        bold: isVbs,
        color: { argb: isHighVbs ? 'FF92400E' : 'FF111827' },
      };
      cell.alignment = {
        horizontal: col.align,
        vertical: isVbs || col.key === 'team_lead_verdict' || col.key === 'topic_id' ? 'middle' : 'top',
        wrapText: true,
      };
      if (isVbs) {
        cell.numFmt = '0';
      }
      if (col.key === 'team_lead_verdict') {
        cell.dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: ['"通过放行,改切口,驳回"'],
        };
      }
    });
  });

  applyHeaderStyle(detailSheet, DETAIL_COLUMNS);

  // Sheet 3: V3排班与语义钩子 (pure semantic hooks & entities — zero skin/template!)
  const v3Sheet = wb.addWorksheet(V3_SHEET_NAME, {
    properties: { defaultRowHeight: 26 },
  });
  v3Sheet.columns = V3_COLUMNS.map(({ header, key, width }) => ({ header, key, width }));
  const roleLabelMap = {
    positioning_anchor: '主阵地卡位(70%)',
    wild_viral_breakout: '野生追爆(30%)',
    commercial_shell_borrow: '商单借壳(30%)',
  };
  views.forEach((b, idx) => {
    const rowObj = {
      topic_id: b.topic_id || '',
      track_id: b.track_id || '',
      blogger_name: b.blogger_name || '',
      slot_role: roleLabelMap[b.slot_role] || b.slot_role || '',
      content_archetype: b.content_archetype || '',
      interaction_goal: b.interaction_goal || '',
      trigger_type: b.ctr_hook?.trigger_type || '',
      core_hook: b.ctr_hook?.core_hook || '',
      sub_hook: b.ctr_hook?.sub_hook || '',
      must_show_entities: (b.ctr_hook?.must_show_entities || []).join(' / '),
      no_face_adapted: b.ctr_hook?.no_face_adapted ? '是' : '否',
      dynamic_keywords_used: (b.dynamic_keywords_used || []).join(' / '),
      first_title: b.title_directions?.[0] || '',
    };
    const row = v3Sheet.addRow(rowObj);
    const fill = idx % 2 === 1 ? ALT_ROW_FILL : WHITE_FILL;
    row.height = estimateRowHeight(rowObj, V3_COLUMNS, { lineHeight: 16, pad: 12, minHeight: 28, maxHeight: 90 });
    V3_COLUMNS.forEach((col, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      cell.fill = col.key === 'core_hook' ? HIGH_VBS_FILL : fill;
      cell.border = CELL_BORDER;
      cell.font = {
        name: FONT_NAME,
        size: 10,
        bold: col.key === 'core_hook' || col.key === 'slot_role',
        color: { argb: col.key === 'core_hook' ? 'FF92400E' : 'FF111827' },
      };
      cell.alignment = { horizontal: col.align, vertical: 'middle', wrapText: true };
    });
  });
  applyHeaderStyle(v3Sheet, V3_COLUMNS);

  await wb.xlsx.writeFile(xlsxPath);
  return { xlsxPath, filename };
}
