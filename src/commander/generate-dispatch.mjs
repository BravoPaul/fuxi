import fs from 'node:fs';
import path from 'node:path';
import { writeCsv, writeJson } from '../lib/csv.mjs';
import { isOnCooldown } from '../harvester/runtime.mjs';
import { buildDynamicKeywordPlan } from '../engine/dynamic-keyword-engine.mjs';
import { buildHotwordClusters } from '../engine/hotword-cluster.mjs';

const DUAL_WORD_PROBE_BANK = [
  // B1 成分/酸油/配方（成分党馒馒子）
  '水杨酸壬二酸搭配', '果酸水去黑头', '油橄榄精华退红', '传明酸精华怎么选', '玻色因面霜对比', '烟酰胺搓泥怎么办',
  '宝拉水杨酸湿敷', '博乐达水杨酸翻车', '修丽可CE搭配', '修丽可色修退红', 'TO烟酰胺搓泥', 'TO甘醇酸用法',
  '杏仁酸刷酸脱皮', '壬二酸爆痘耐受', 'A醇和酸怎么叠', 'VC精华氧化发黄', '依克多因修护精华', '蓝铜胜肽搭配禁忌',
  // B4 干皮/敏皮/油霜实测（可可爱护肤、梨的护肤日常）
  '干皮秋冬用油', '脂皮面霜推荐', '智妍面霜用法', '小棕瓶干皮实测', '源力2.0和3.0', '娇韵诗双萃混油',
  '林清轩山茶花油', '海蓝之谜经典vsSoft', '可复美敷料怎么选', '敷尔佳白膜改版', '适乐肤全线怎么选', '珂润面霜闷痘',
  '薇诺娜特护霜新版', '干敏皮精简护肤', '玫瑰痤疮护肤避雷', '秋冬卡粉用什么油', '雅顿金胶粉胶区别', '至本面霜油敏皮',
  // B3 热门单品/版本争议/快问快答（静静、陆恒）
  '双抗3.0和4代', '小黑瓶超修搓泥', '科颜氏白泥一代二代', 'Mistine泰版国版', '海蓝之谜精萃水改版', 'DUO+M和旧版区别',
  '安热沙假货怎么辨', '珀莱雅早C晚A套组', '以油养肤精华油对比', '适乐肤C乳大白罐', '丝塔芙大白罐变稀', '露得清A醇爆皮',
  '珀莱雅红宝石3.0', '欧莱雅小蜜罐显黄', 'OLAY超红瓶搓泥', 'HBN发光水避雷', '理肤泉B5厚敷闷痘', '达尔肤杏仁酸浓度',
  // 换季/爆品/品类扩张双词
  '面部精油闷闭口', '收毛孔去闭口', '去黑头闭口溶解剂', '熬夜黄气急救精华', '油痘肌精简护肤', '敏感肌防晒不闷痘',
  '身体乳烟酰胺刺激', '颈纹护理面霜有用吗', '护手霜秋冬不粘腻', '眼霜长脂肪粒避雷', '洗面奶温和洗卸合一', '泥膜干皮刺痛避雷',
  '次抛精华出差怎么带', '韩国oliveyoung护肤', '护肤智商税拔草', '贵妇面霜真心话', '过年急救护肤清单', '早春换季泛红修护',
];

const SEASONAL_PREHEAT_SEEDS = [
  '过年熬夜垮脸急救',
  '春节出门护肤次抛清单',
  '早春换季过敏退红',
  '春季防晒不闷痘',
  '开春去黄美白提亮',
  '情人节护肤礼盒避雷',
  '冬春交替起皮卡粉',
  '复工熬夜暗沉救星',
];

const SKIN_TAG_LIST = '157,189,205,215,228,237,3922';

const SKU_SHORT_ALIASES = {
  to_aha_bha: ['TO 血面膜', 'The Ordinary 血面膜'],
  to_caffeine: ['TO 咖啡因眼精华', 'The Ordinary 咖啡因'],
  to_b5_ha: ['TO B5精华', 'The Ordinary 玻尿酸'],
  to_glycolic: ['TO 甘醇酸', 'The Ordinary 甘醇酸'],
  to_niacinamide: ['TO 烟酰胺', 'The Ordinary 烟酰胺'],
  to_azelaic: ['TO 壬二酸', 'The Ordinary 壬二酸'],
  to_arbutin: ['TO 熊果苷', 'The Ordinary 熊果苷'],
  to_salicylic: ['TO 水杨酸', 'The Ordinary 水杨酸'],
  johnjeff_olive_serum: ['JohnJeff 油橄榄', '油橄榄精华'],
  proya_ruby_serum: ['珀莱雅 红宝石', '红宝石精华'],
  proya_double_antiox: ['珀莱雅 双抗', '双抗精华'],
  proya_source_power: ['珀莱雅 源力', '源力精华'],
  rellet_ha_spray: ['颐莲 喷雾', '颐莲 玻尿酸喷雾'],
  cerave_cream: ['适乐肤 C霜', '适乐肤 面霜'],
  cerave_pm: ['适乐肤 PM乳', '适乐肤 夜间修护乳'],
  cerave_sa_cleanser: ['适乐肤 水杨酸洁面', '适乐肤 洁面'],
  cerave_hydrating: ['适乐肤 温和洁面', '适乐肤 洁面'],
  cerave_resurfacing: ['适乐肤 A醇', '适乐肤 蓝瓶A醇'],
  neutrogena_purple_tube: ['露得清 小紫管', '露得清 A醇晚霜'],
  neutrogena_night: ['露得清 银瓶A醇', '露得清 A醇'],
  cpb_uv_cream: ['CPB 防晒', 'CPB 御龄防晒'],
  shiseido_vital_lotion: ['资生堂 悦薇乳液', '悦薇 乳液'],
  bufang_caffeine_eye: ['毕生之研 咖啡因眼霜', '毕生之研 眼霜'],
  biohyalux_gauze: ['润百颜 白纱布', '润百颜 白纱布4.0'],
  biohyalux_gauze_3: ['润百颜 白纱布', '润百颜 白纱布3.0'],
  kans_377_ampoule: ['韩束 377', '韩束 亮白棒'],
  uniskin_smile_eye: ['优时颜 微笑眼霜', '优时颜 眼霜'],
  abib_heartleaf_mask: ['Abib 鱼腥草面膜', 'Abib 面膜'],
  anua_heartleaf_toner: ['ANUA 鱼腥草水', 'Anua 爽肤水'],
  roundlab_dokdo_toner: ['独岛 爽肤水', 'Round Lab 独岛水'],
  bioderma_sensibio_h2o: ['贝德玛 粉水', '贝德玛 卸妆水'],
  vaseline_jelly: ['凡士林 晶冻', '凡士林 修护晶冻'],
  guyu_glow_toner: ['谷雨 光感水', '谷雨 爽肤水'],
  origins_mushroom_toner: ['悦木之源 菌菇水', '菌菇水'],
  skinceuticals_ce: ['修丽可 CE', '修丽可 CE精华'],
  skinceuticals_ha: ['修丽可 紫米', '修丽可 紫米精华'],
  lrp_b5_plus: ['理肤泉 B5', '理肤泉 B5面霜'],
  lrp_duo_plus: ['理肤泉 DUO', '理肤泉 清痘'],
  winona_cream: ['薇诺娜 特护霜', '薇诺娜 舒敏特护霜'],
};

function cleanShortProductName(productName) {
  return String(productName || '')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/SPF\s*\d+\+?/gi, ' ')
    .replace(/PA\++/gi, ' ')
    .replace(/\d+(?:\.\d+)?%/g, ' ')
    .replace(/\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildShortSkuQueries(sku) {
  const brand = String(sku?.brand || '').trim();
  const shortProd = cleanShortProductName(sku?.product_name) || String(sku?.product_name || '').trim();
  const aliases = SKU_SHORT_ALIASES[sku?.sku_id];
  const primary = aliases?.[0] || `${brand} ${shortProd}`.trim();
  const shortForIntent = aliases?.[0] || shortProd || primary;
  const raw = [
    ...(aliases || [primary]),
    `${shortForIntent} 避雷`,
    `${shortForIntent} 改版`,
  ];
  return [...new Set(raw.map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

function dateSeedOffset(dateStr) {
  const digits = String(dateStr || '').replace(/\D/g, '');
  const n = Number(digits) || 0;
  return n % DUAL_WORD_PROBE_BANK.length;
}

function rotateArray(arr, offset) {
  if (!arr.length) return [];
  const k = ((offset % arr.length) + arr.length) % arr.length;
  return [...arr.slice(k), ...arr.slice(0, k)];
}

/**
 * Generates next-day C-Plan operational dispatch orders under `dispatch/<date>/`:
 *   - Cloud Huitun Playwright Harvester (`harvester-queue.json`): 24x7 P0-P5 queues at $0 LLM token cost
 *   - Muse Agent (`muse-huitun-order.{md,json}`): $20 budget supervisor + <=10 residential XHS P0 URLs + missing blogger sync
 *   - Paid 3rd-party Vendor (`vendor-t1-urls.csv`): 0 rows by default unless `includeVendorSkuBatch: true`
 *   - `justoneapi`: precision real-time fallback rules
 */
export function generateDispatch({
  fuxiRoot,
  dispatchDate,
  bloggerMemories,
  cleanedSignals,
  inboxQaReport,
  includeVendorSkuBatch = false,
  cursorState = null,
  dynamicKeywordPlan = null,
}) {
  const dir = path.join(fuxiRoot, 'dispatch', dispatchDate);
  fs.mkdirSync(dir, { recursive: true });

  // 1. Bloggers missing archived history / fans / xhsUserId
  const bloggersNeedSync = bloggerMemories
    .filter((m) => m.notes.length === 0 || !m.profile.metrics_baseline.fans || !m.profile.source_meta.xhs_user_id)
    .map((m) => ({
      blogger_id: m.blogger_id,
      name: m.name,
      xhs_account_id: m.profile.source_meta.xhs_account_id || '',
      archived_notes: m.notes.length,
      fans: m.profile.metrics_baseline.fans,
      needs: [
        m.notes.length === 0 ? '全量历史笔记+赞藏评' : null,
        !m.profile.metrics_baseline.fans ? '实时粉丝数' : null,
        !m.profile.source_meta.xhs_user_id ? '核验xhsUserId与昵称(防同名误配)' : null,
      ].filter(Boolean),
    }));

  // 2. Dynamic rotated dual-word probes: prioritize AI dynamic positioning keywords + hotword surges, then fill from bank
  const resolvedDynamicPlan = dynamicKeywordPlan || buildDynamicKeywordPlan({
    date: dispatchDate,
    bloggerMemories,
    cleanedSignals,
  });
  const dynamicSeedWords = [];
  const seenDyn = new Set();
  for (const m of bloggerMemories) {
    for (const kw of resolvedDynamicPlan?.perBlogger?.[m.blogger_id]?.dynamic_positioning_keywords || []) {
      const k = String(kw || '').trim();
      if (k && !seenDyn.has(k)) { seenDyn.add(k); dynamicSeedWords.push(k); }
    }
  }
  const clusterReport = buildHotwordClusters(cleanedSignals?.hotwords || [], { maxClusters: 24 });
  for (const hc of clusterReport.clusters.slice(0, 18)) {
    const k = String(hc.query_hint || hc.canonical_keyword || '').trim();
    if (k && k.length >= 3 && !seenDyn.has(k)) { seenDyn.add(k); dynamicSeedWords.push(k); }
  }
  const rotatedProbes = rotateArray(DUAL_WORD_PROBE_BANK, dateSeedOffset(dispatchDate));
  const mergedCandidates = [...dynamicSeedWords, ...rotatedProbes.filter((q) => !seenDyn.has(q))];
  const availableProbes = cursorState
    ? mergedCandidates.filter((q) => !isOnCooldown(cursorState, 'dual_probes', q, 14))
    : mergedCandidates;
  const p3Probes = (availableProbes.length >= 24 ? availableProbes : mergedCandidates).slice(0, 60);
  const dualWordProbes = p3Probes.slice(0, 24);

  // 3. Pending comment benchmarks: top 60 go to Cloud Huitun P0 comment tab; top 8 high-priority flagged for optional Muse residential P1
  const pendingCommentBench = (cleanedSignals.benchmarks || [])
    .filter((b) => !b.has_real_comments && b.note_url)
    .sort((a, b) => (b.likes || 0) - (a.likes || 0) || (b.slr || 0) - (a.slr || 0));
  const cloudCommentQueue = pendingCommentBench.slice(0, 60);
  const museXhsP0Urls = [...pendingCommentBench]
    .sort((a, b) => (b.likes || 0) - (a.likes || 0))
    .slice(0, 8);

  // 4. Competitor radar: aggregate ALL per-blogger benchmark_accounts FIRST, then dedup against static fallback list
  const negMissingWarning = Boolean(inboxQaReport?.tables?.['03_competitor_matrix_radar']?.survivorshipBiasWarning);
  const compPriorityNicks = [
    'dee', '梨的护肤日常', '炸毛贵妃', '欣鸽不鸽（成分勤更版', '阿宝读博中',
    '比格是个成分党（护肤版）', '安娜anna', '阿泥捏Ani', '粉粉佩奇',
  ];
  const compMap = new Map();
  const normCompKey = (name) => String(name || '').replace(/[\s()（）@]/g, '').toLowerCase();
  for (const m of bloggerMemories) {
    const rawList = [
      ...(Array.isArray(m.benchmark_accounts) ? m.benchmark_accounts : []),
      ...(Array.isArray(m.profile?.source_meta?.benchmark_accounts) ? m.profile.source_meta.benchmark_accounts : []),
    ];
    for (const entry of rawList) {
      const nick = String(typeof entry === 'string' ? entry : (entry?.nickname || entry?.name || entry?.handle || '')).replace(/^@/, '').trim();
      if (!nick) continue;
      const key = normCompKey(nick);
      const xhsUid = typeof entry === 'object' ? String(entry?.xhs_user_id || '').trim() : '';
      if (!compMap.has(key)) {
        compMap.set(key, {
          nickname: nick,
          xhs_user_id: xhsUid,
          is_blogger_benchmark: true,
          referenced_by: [m.name],
        });
      } else {
        const cur = compMap.get(key);
        if (!cur.xhs_user_id && xhsUid) cur.xhs_user_id = xhsUid;
        if (!cur.referenced_by.includes(m.name)) cur.referenced_by.push(m.name);
      }
    }
  }
  const bloggerBenchmarkCount = compMap.size;
  for (const nick of compPriorityNicks) {
    const key = normCompKey(nick);
    if (!compMap.has(key)) {
      compMap.set(key, {
        nickname: nick,
        xhs_user_id: '',
        is_blogger_benchmark: false,
        referenced_by: [],
      });
    }
  }
  const competitorQueueTargets = [...compMap.values()];

  // 5. Remaining generic SKUs (now cleared by Cloud Huitun P2 by default; 0 paid vendor rows unless explicitly requested)
  const genericSkus = (cleanedSignals.skus || []).filter((s) => s.evidence_tier === 'generic_pending');
  const brandClusters = {};
  for (const s of genericSkus) {
    brandClusters[s.brand] = brandClusters[s.brand] || [];
    brandClusters[s.brand].push(s);
  }
  const sortedClusters = Object.entries(brandClusters).sort((a, b) => b[1].length - a[1].length);

  // 6. Build 24x7 P0-P5 Cloud Huitun Playwright Queue (`harvester-queue.json`)
  const p0Items = [
    {
      task_id: `P0-VIRAL-UNDER1W-${dispatchDate}`,
      endpoint_slot: 'viral_lowfan_slice',
      target_table: '02',
      label: '近72h <1w粉护肤自然爆文切片（searchV2域内，>=500赞，非商单）',
      params: {
        sourceApi: 'searchV2',
        tagList: SKIN_TAG_LIST,
        tagNames: '护肤',
        noteType: 'normal',
        sort: '1',
        keywords: ['', '护肤', '面霜', '精华'],
        maxFans: 10000,
        days: 3,
        minLikes: 500,
        nonCommercial: true,
      },
      cooldown_bucket: null,
      cooldown_key: null,
      cooldown_days: 0,
    },
    {
      task_id: `P0-VIRAL-1W5W-${dispatchDate}`,
      endpoint_slot: 'viral_lowfan_slice',
      target_table: '02',
      label: '近7天 1w–5w粉护肤成长号爆款切片（searchV2域内，>=1000赞，非商单）',
      params: {
        sourceApi: 'searchV2',
        tagList: SKIN_TAG_LIST,
        tagNames: '护肤',
        noteType: 'normal',
        sort: '1',
        keywords: ['', '护肤'],
        minFans: 10000,
        maxFans: 50000,
        days: 7,
        minLikes: 1000,
        nonCommercial: true,
      },
      cooldown_bucket: null,
      cooldown_key: null,
      cooldown_days: 0,
    },
    {
      task_id: `P0-VIRAL-COMMENTS-${dispatchDate}`,
      endpoint_slot: 'viral_lowfan_slice',
      target_table: '02',
      label: '近7天按评论数降序护肤吵架/求助金矿切片（searchV2 sort=3）',
      params: {
        sourceApi: 'searchV2',
        tagList: SKIN_TAG_LIST,
        tagNames: '护肤',
        noteType: 'normal',
        sort: '3',
        keywords: ['', '护肤'],
        maxFans: 50000,
        days: 7,
        minComments: 50,
        nonCommercial: true,
      },
      cooldown_bucket: null,
      cooldown_key: null,
      cooldown_days: 0,
    },
    {
      task_id: `P0-VIRAL-CROSS-${dispatchDate}`,
      endpoint_slot: 'viral_lowfan_slice',
      target_table: '02',
      label: '近7天韩妆OliveYoung/护手/身体乳跨区护肤爆梗切片（searchV2）',
      params: {
        sourceApi: 'searchV2',
        tagList: SKIN_TAG_LIST,
        tagNames: '护肤',
        noteType: 'normal',
        sort: '1',
        keywords: ['oliveyoung', '韩国 面膜', '护手霜', '身体乳'],
        maxFans: 50000,
        days: 7,
        minLikes: 500,
        limit: 15,
        scope: 'kbeauty_body_med',
      },
      cooldown_bucket: null,
      cooldown_key: null,
      cooldown_days: 0,
    },
    {
      task_id: `P0-HOTWORDS-SURGE-${dispatchDate}`,
      endpoint_slot: 'hotwords_board',
      target_table: '01',
      label: '灰豚护肤热词飙升榜与总量榜更新',
      params: { category: '护肤', board: 'surge_and_total' },
      cooldown_bucket: null,
      cooldown_key: null,
      cooldown_days: 0,
    },
    ...bloggerMemories.map((m) => ({
      task_id: `P0-SELF-${m.blogger_id}`,
      endpoint_slot: 'competitor_profile',
      target_table: '03',
      label: `自家博主更新：${m.name}`,
      params: {
        blogger_id: m.blogger_id,
        nickname: m.name,
        xhs_user_id: m.profile?.source_meta?.xhs_user_id || '',
        isSelf: true,
      },
      cooldown_bucket: 'bloggers',
      cooldown_key: m.blogger_id,
      cooldown_days: 1,
    })),
    ...cloudCommentQueue.map((b) => ({
      task_id: `P0-CMT-${b.note_id}`,
      endpoint_slot: 'comment_analysis',
      target_table: '02',
      label: `评论分析：${b.title}`,
      params: { note_id: b.note_id, ev_id: b.ev_id, title: b.title },
      cooldown_bucket: 'comments',
      cooldown_key: b.note_id,
      cooldown_days: 14,
    })),
  ];

  const p2Items = genericSkus.map((s) => ({
    task_id: `P2-SKU-${s.sku_id}`,
    endpoint_slot: 'sku_search',
    target_table: '04',
    label: `SKU 弹药深采：${s.brand} ${s.product_name}`,
    params: {
      sku_id: s.sku_id,
      priority_tier: s.priority_tier || '',
      brand: s.brand,
      product_name: s.product_name,
      category: s.category || '',
      price_tier: s.price_tier || '',
      queries: buildShortSkuQueries(s),
    },
    cooldown_bucket: 'skus',
    cooldown_key: s.sku_id,
    cooldown_days: 30,
  }));

  const p3Items = p3Probes.map((kw, idx) => ({
    task_id: `P3-PROBE-${String(idx + 1).padStart(2, '0')}`,
    endpoint_slot: 'search_probe',
    target_table: '01',
    label: `双词甜区探测：${kw}`,
    params: { keyword: kw, category: '护肤', noteType: '图文', days: 30, sort: 'likes' },
    cooldown_bucket: 'dual_probes',
    cooldown_key: kw,
    cooldown_days: 14,
  }));

  const p4Items = competitorQueueTargets.map((t, idx) => ({
    task_id: `P4-COMP-${String(idx + 1).padStart(2, '0')}`,
    endpoint_slot: 'competitor_profile',
    target_table: '03',
    label: `${t.is_blogger_benchmark ? '博主专属对标' : '矩阵雷达'}：${t.nickname}${t.referenced_by.length ? `（${t.referenced_by.join('/')}）` : ''}`,
    params: {
      nickname: t.nickname,
      xhs_user_id: t.xhs_user_id || '',
      is_blogger_benchmark: t.is_blogger_benchmark,
      referenced_by: t.referenced_by,
      includeNegativeControl: true,
      days: 90,
    },
    cooldown_bucket: 'competitors',
    cooldown_key: t.nickname,
    cooldown_days: 7,
  }));

  const p5Items = SEASONAL_PREHEAT_SEEDS.map((kw, idx) => ({
    task_id: `P5-SEASON-${String(idx + 1).padStart(2, '0')}`,
    endpoint_slot: 'search_probe',
    target_table: '01',
    label: `换季预埋雷达：${kw}`,
    params: { keyword: kw, category: '护肤', noteType: '图文', days: 30, sort: 'likes', isSeasonalPreheat: true },
    cooldown_bucket: 'dual_probes',
    cooldown_key: `seasonal:${kw}`,
    cooldown_days: 21,
  }));

  const harvesterQueue = {
    generatedAt: new Date().toISOString(),
    dispatchDate,
    architecture: 'C-Plan (Volcano Cloud 0-Token Playwright Huitun Harvester)',
    cooldownPolicyDays: { dual_probes: 14, skus: 30, competitors: 7, comments: 14, bloggers: 1 },
    summary: {
      P0_morning: p0Items.length,
      P2_sku_ammo: p2Items.length,
      P3_dual_probes: p3Items.length,
      P4_competitor_radar: p4Items.length,
      P4_blogger_benchmarks: bloggerBenchmarkCount,
      P5_seasonal_backfill: p5Items.length,
      total: p0Items.length + p2Items.length + p3Items.length + p4Items.length + p5Items.length,
    },
    queues: {
      P0_morning: p0Items,
      P2_sku_ammo: p2Items,
      P3_dual_probes: p3Items,
      P4_competitor_radar: p4Items,
      P5_seasonal_backfill: p5Items,
    },
  };
  writeJson(path.join(dir, 'harvester-queue.json'), harvesterQueue);

  // 7. Write Muse supervisor order JSON + MD (strict $20 budget protection)
  const museOrder = {
    dispatchDate,
    mode: 'C-Plan Supervisor (0-token Cloud Huitun + <=10 residential XHS P0 supplement)',
    channel: 'Muse Agent',
    budgetRule: '严禁 Muse 自己用 GUI 大模型逐条点击灰豚！所有灰豚采集统一走火山云 /root/apps/fuxi/scripts/fuxi-ops.sh（0 Token）。',
    sla: '当日早班 07:40 后巡检云端状态，仅对 P0 入围 ≤8–10 条原帖在住宅网轻补小红书细节',
    cloudOpsCommands: {
      status: '/root/apps/fuxi/scripts/fuxi-ops.sh status',
      health: '/root/apps/fuxi/scripts/fuxi-ops.sh health',
      harvestMorning: `/root/apps/fuxi/scripts/fuxi-ops.sh harvest morning --date ${dispatchDate}`,
      harvestNight: `/root/apps/fuxi/scripts/fuxi-ops.sh harvest night --date ${dispatchDate}`,
      ingest: `/root/apps/fuxi/scripts/fuxi-ops.sh ingest --date ${dispatchDate}`,
      runDaily: `/root/apps/fuxi/scripts/fuxi-ops.sh run-daily --date ${dispatchDate}`,
      publish: `/root/apps/fuxi/scripts/fuxi-ops.sh publish --date ${dispatchDate}`,
    },
    bloggerHomepageChecks: bloggersNeedSync,
    huitunDualWordProbesSample: dualWordProbes,
    residentialXhsP0Queue: museXhsP0Urls.map((b) => ({
      ev_id: b.ev_id,
      note_id: b.note_id,
      title: b.title,
      likes: b.likes,
      slr: b.slr,
      note_url: b.note_url,
    })),
    competitorRadarTasks: {
      captureNegativeControls: negMissingWarning,
      rule: '每个对标号除近期跑赢帖外，同步补录 1 条近期低位帖（WCM <= 0.7 或近10篇最低），标 post_polarity=negative_control',
      priorityBloggers: compPriorityNicks,
    },
    paidVendorEnabled: includeVendorSkuBatch,
    outputTarget: `data/inbox/${dispatchDate}/01..04_*.csv`,
  };
  writeJson(path.join(dir, 'muse-huitun-order.json'), museOrder);

  const museMd = [
    `# Muse Agent 总指挥派单书（C 方案 · 省额度版） · ${dispatchDate}`,
    '',
    '> **核心纪律（护住 \$20 Muse 额度 + 零风控）**：',
    '> 1. **严禁 Muse 用 GUI/LLM 自己逐条点灰豚！** 灰豚高级会员已部署到火山云 **0-Token Playwright 脚本**（`/root/apps/fuxi`），所有灰豚 24×7 P0–P5 队列（今日共 **' + harvesterQueue.summary.total + '** 条）由云端 CLI 执行。',
    '> 2. **小红书直爬严禁上火山云服务器 IP！** 仅在定题后，针对 **P0 头号入围原帖（≤8–10 篇/天）** 或未收录新号主页，用 Muse 本地住宅网轻补。',
    '> 3. **收费第三方日常清零**：今日默认 `vendor-t1-urls.csv` 为 **' + (includeVendorSkuBatch ? '按需开启批量 SKU 模式' : '0 条（日常关闭）') + '**。',
    '',
    '## 一、云端灰豚 0-Token 队列总览（`harvester-queue.json`）',
    '',
    `- **\`P0_morning\`**：**${harvesterQueue.summary.P0_morning}** 项（4 切片低粉/高评论/跨区爆文 + 热词榜 + 5 自家号 + Top ${cloudCommentQueue.length} 灰豚评论分析）`,
    `- **\`P2_sku_ammo\`**：**${harvesterQueue.summary.P2_sku_ammo}** 款空白 SKU（替代第三方付费爬虫，30 天冷却）`,
    `- **\`P3_dual_probes\`**：**${harvesterQueue.summary.P3_dual_probes}** 个动态滚动双词甜区词（14 天冷却）`,
    `- **\`P4_competitor_radar\`**：**${harvesterQueue.summary.P4_competitor_radar}** 个对标号正/负样本雷达（含博主专属对标 **${bloggerBenchmarkCount}** 个，7 天冷却${negMissingWarning ? '，⚠️ 今日差帖对照为 0' : ''}）`,
    `- **\`P5_seasonal_backfill\`**：**${harvesterQueue.summary.P5_seasonal_backfill}** 组换季提前预埋词（21 天冷却）`,
    '',
    '```bash',
    '# 查看云端状态 / 健康检查 / 跑早班 / 验收',
    '/root/apps/fuxi/scripts/fuxi-ops.sh status',
    '/root/apps/fuxi/scripts/fuxi-ops.sh health',
    `/root/apps/fuxi/scripts/fuxi-ops.sh harvest morning --date ${dispatchDate}`,
    `/root/apps/fuxi/scripts/fuxi-ops.sh run-daily --date ${dispatchDate}`,
    '```',
    '',
    '## 二、Muse 亲自处理的少量高价值任务（严控 ≤10 条小红书）',
    '',
    '### 任务 A（最高优先）：补齐未收录内测博主主页建档与核验',
    ...bloggersNeedSync.map((b) => `- **${b.name}**（\`${b.blogger_id}\`）：链接 \`${b.xhs_account_id || '待补充'}\` → 需补：**${b.needs.join(' / ')}**`),
    '',
    '### 任务 B（定题后按需轻补）：P0 候选原帖 Top 热评/首图（≤8 篇，仅限住宅网）',
    ...museXhsP0Urls.map((b, i) => `${i + 1}. \`${b.ev_id}\` **${b.title}**（赞 ${b.likes} / SLR ${b.slr ?? '—'}）`),
    '',
    '### 交付与合入',
    `- 若云端尚未完成 XHR 标定或 Muse 代补了 JSON 原始行，写入 \`/root/apps/fuxi/data/harvester/raw/${dispatchDate}/01..04_*.json\`，然后执行 \`/root/apps/fuxi/scripts/fuxi-ops.sh ingest --date ${dispatchDate}\` 自动按 v2.1 模板合并去重（不会覆盖已实采 SKU）。`,
    '',
  ];
  fs.writeFileSync(path.join(dir, 'muse-huitun-order.md'), museMd.join('\n'), 'utf8');

  // 8. Paid 3rd-party vendor T+1 CSV (0 data rows by default!)
  const vendorRows = includeVendorSkuBatch
    ? genericSkus.map((s) => ({
        task_type: 'sku_painpoint_search_top8',
        priority: ['The Ordinary', '适乐肤', '修丽可', '露得清', 'HBN', 'DR.WU达尔肤'].includes(s.brand) ? 'P0' : 'P1',
        target_id: s.sku_id,
        target_url_or_query: `${s.brand} ${s.product_name} 避雷 实测 肤感`,
        brand_cluster: s.brand,
        note_title_hint: `${s.brand} ${s.product_name} (${s.category})`,
        expected_fields: 'top8_notes_summary,version_changes,authenticity_disputes,real_painpoints,buying_questions',
      }))
    : [];

  writeCsv(
    path.join(dir, 'vendor-t1-urls.csv'),
    ['task_type', 'priority', 'target_id', 'target_url_or_query', 'brand_cluster', 'note_title_hint', 'expected_fields'],
    vendorRows
  );

  const vendorMd = includeVendorSkuBatch
    ? [
        `# 第三方爬虫 T+1 批量订单说明（按需开启 SKU 建库批次） · ${dispatchDate}`,
        '',
        `- **订单文件**：\`vendor-t1-urls.csv\`（UTF-8 BOM，共 **${vendorRows.length}** 款 \`generic_pending\` SKU）`,
        `- **Top 集中品牌簇**：${sortedClusters.slice(0, 8).map(([br, list]) => `${br}(${list.length})`).join('、')}`,
        '- **说明**：仅在一次性建品类/SKU 底库时按需传 `--include-vendor-sku-batch` 生成；日常默认 0 单。',
        '',
      ]
    : [
        `# 第三方爬虫 T+1 订单说明（日常默认关闭 · 0 单） · ${dispatchDate}`,
        '',
        '- **当前状态**：`vendor-t1-urls.csv` 为 **0 条数据行**（日常成本 **¥0/天**）。',
        `- **原因**：灰豚高级会员已切至火山云 0-Token Playwright 脚本承接 \`P0–P5\` 队列（含原 64 条待补评论直链与剩余 **${genericSkus.length}** 款 \`generic_pending\` SKU 深采）；小红书仅留 ≤8–10 篇 P0 原帖给 Muse 住宅网轻补。`,
        '- **按需开启**：仅在扩新品类或想一次性买断 50+ 款 SKU 深度差评底库时，运行 `npm run fuxi:dispatch -- --date ' + dispatchDate + ' --include-vendor-sku-batch`。',
        '',
      ];
  fs.writeFileSync(path.join(dir, 'vendor-t1-brief.md'), vendorMd.join('\n'), 'utf8');

  // 9. justoneapi precision fallback rules
  const joMd = [
    `# \`justoneapi\` 应急与实时核验触发规则 · ${dispatchDate}`,
    '',
    '1. **立即触发场景（结果优先，不等 T+1）**：',
    '   - 组长对某条当日主推选题的实时赞藏/投流状态存疑；',
    '   - 需要确认 `静静` / `陆恒` 主页链接真实 `xhsUserId` 与近期发帖（特别核实 `陆恒` 是否即 `美妆圈陆恒`）；',
    '   - 出现突发护肤热词/改版争议，且云端灰豚或 Muse 尚未返数。',
    '2. **调用方式**：配置环境变量 `JUSTONEAPI_TOKEN`，使用 `src/bridges/justoneapi-client.mjs`（内置去重缓存、单日熔断与脱敏审计日志 `data/logs/justoneapi-usage.jsonl`）。',
    '3. **安全红线**：严禁将 Token 写入代码库或日志；若遇风控异常立即停调并交回总指挥。',
    '',
  ];
  fs.writeFileSync(path.join(dir, 'justoneapi-probe-rules.md'), joMd.join('\n'), 'utf8');

  return {
    dispatchDir: dir,
    queuePath: path.join(dir, 'harvester-queue.json'),
    bloggersNeedSyncCount: bloggersNeedSync.length,
    dualWordProbeCount: dualWordProbes.length,
    cloudQueueSummary: harvesterQueue.summary,
    museUrgentUrlCount: museXhsP0Urls.length,
    vendorRowCount: vendorRows.length,
    paidVendorEnabled: includeVendorSkuBatch,
  };
}
