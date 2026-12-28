import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeObjectiveAudit } from '../eval/topic-review-harness.mjs';

const FUXI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(mjs|js|cjs)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

test('eval isolation: zero references to eval benchmark/harness in src/ or bin/', () => {
  const files = [...walkFiles(path.join(FUXI_ROOT, 'src')), ...walkFiles(path.join(FUXI_ROOT, 'bin'))];
  const forbidden = ['eval/sealed-benchmark', 'gold-topics-v1', 'topic-review-harness'];
  const hits = [];
  for (const f of files) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const token of forbidden) {
      if (txt.includes(token)) hits.push(`${path.relative(FUXI_ROOT, f)}:${token}`);
    }
  }
  assert.deepEqual(hits, [], `Found forbidden eval leak references: ${hits.join(', ')}`);
});

test('objective audit catches sunscreen downgrade, barrier-for-antiaging graft, and cliches', () => {
  const mockSignals = {
    skus: [
      { sku_id: 'arden_pink_capsules', brand: '雅顿', product_name: '粉胶精华', category: '面部精华', price_tier: '贵妇>400' },
      { sku_id: 'winona_cream', brand: '薇诺娜', product_name: '舒敏保湿特护霜', category: '乳液/面霜', price_tier: '中端150-400' },
      { sku_id: 'lancome_genifique', brand: '兰蔻', product_name: '小黑瓶精华', category: '面部精华', price_tier: '贵妇>400' },
    ],
    benchmarks: [
      { ev_id: 'EV-02-003', title: '澳洲丨防晒放一年 致癌物翻倍', follower_count: 2935, likes: 3806, saves: 3872, slr: 1.01 },
      { ev_id: 'EV-02-004', title: '越累脸越垮❓从成分看fresh古源乳霜怎么破局', follower_count: 150636, likes: 3141, saves: 136, slr: 0.043 },
    ],
    competitors: [],
  };
  const mockBriefs = [
    {
      schema_version: '3.0',
      topic_id: 'T1',
      production: { blogger_id: 'b1', blogger_name: '成分党馒馒子', date: '2026-12-28', slot_role: 'wild_viral_breakout' },
      topic_and_hook: {
        content_archetype: 'myth_bust_correction',
        interaction_goal: 'comment_debate',
        title_directions: ['雅顿粉胶放久变色还能涂？氧化自检清单'],
        ctr_hook: { core_hook: '雅顿粉胶氧化还能涂？', sub_hook: '变质自检', trigger_type: 'fear_myth_bust', must_show_entities: ['雅顿粉胶'] },
      },
      product_and_ammo: {
        primary_sku: { sku_id: 'arden_pink_capsules', name: '雅顿 粉胶精华', brand: '雅顿', category: '面部精华', price_tier: '贵妇>400' },
        secondary_skus: [],
        ammo_pack: { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [{ ev_id: 'EV-02-003', title: '澳洲丨防晒放一年 致癌物翻倍' }] },
      },
      audit_meta: { evidence_refs: ['EV-02-003', 'EV-04-arden_pink_capsules'], vbs_v3: { total: 94 } },
    },
    {
      schema_version: '3.0',
      topic_id: 'T2',
      production: { blogger_id: 'b2', blogger_name: '静静', date: '2026-12-28', slot_role: 'positioning_anchor' },
      topic_and_hook: {
        content_archetype: 'single_sku_deep_review',
        interaction_goal: 'comment_debate',
        title_directions: ['越累脸越垮？拆成分看薇诺娜特护霜'],
        ctr_hook: { core_hook: '薇诺娜特护霜救垮脸？', sub_hook: '拆成分', trigger_type: 'pain_resonance', must_show_entities: ['薇诺娜特护霜'] },
      },
      product_and_ammo: {
        primary_sku: { sku_id: 'winona_cream', name: '薇诺娜 舒敏保湿特护霜', brand: '薇诺娜', category: '乳液/面霜', price_tier: '中端150-400' },
        secondary_skus: [],
        ammo_pack: { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [{ ev_id: 'EV-02-004', title: '越累脸越垮❓从成分看fresh古源乳霜怎么破局' }] },
      },
      audit_meta: { evidence_refs: ['EV-02-004', 'EV-04-winona_cream'], vbs_v3: { total: 93 } },
    },
    {
      schema_version: '3.0',
      topic_id: 'T3',
      production: { blogger_id: 'b2', blogger_name: '静静', date: '2026-12-28', slot_role: 'positioning_anchor' },
      topic_and_hook: {
        content_archetype: 'version_upgrade_audit',
        interaction_goal: 'search_intent',
        title_directions: ['一篇讲清兰蔻小黑瓶：超修新版避坑'],
        ctr_hook: { core_hook: '小黑瓶新旧版怎么选', sub_hook: '新版避坑', trigger_type: 'version_alert', must_show_entities: ['兰蔻小黑瓶'] },
      },
      product_and_ammo: {
        primary_sku: { sku_id: 'lancome_genifique', name: '兰蔻 小黑瓶精华', brand: '兰蔻', category: '面部精华', price_tier: '贵妇>400' },
        secondary_skus: [],
        ammo_pack: { verified_pain_points: [], version_controversy: [], real_reader_questions: [], benchmark_refs: [] },
      },
      audit_meta: { evidence_refs: ['EV-04-lancome_genifique'], vbs_v3: { total: 90 } },
    },
  ];

  const audit = computeObjectiveAudit({
    label: 'bad_mock',
    briefsPayload: { briefs: mockBriefs },
    cleanedSignals: mockSignals,
    date: '2026-12-28',
  });
  assert.equal(audit.mass_sunscreen_nuke_intact, false);
  assert.equal(audit.cliche_count, 1);
  assert.ok(audit.crossCategoryGrafts.some((x) => x.includes('SUNSCREEN_NUKE_ON_NON_SUNSCREEN')));
  assert.ok(audit.crossCategoryGrafts.some((x) => x.includes('ANTIAGING_HOOK_ON_BARRIER_ONLY')));
  assert.ok(audit.hardAdShellLeaks.length === 1);
});
