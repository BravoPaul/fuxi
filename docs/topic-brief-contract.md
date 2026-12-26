# `Topic Brief Contract` — 上游选题（`fuxi`）与下游笔记生成硬边界协议

> **为什么要死守这条边界？**  
> 切清职责，发布后数据才能精准归因：
> - 曝光/搜索/收藏结构差 → 先查 **选题与切口是否选错（`fuxi` 负责）**；
> - 选题在同赛道已验证甜区且切口精准，但点击/停留/完读/互动差 → 先查 **文案、口癖、排版与视觉成稿（下游笔记生成负责）**。

---

## 一、职责边界矩阵

| 环节 | 归属方 | 明确要求 |
| :--- | :--- | :--- |
| 博主长期记忆、人设定位匹配、历史笔记与跨号 5 天防撞校验 | **`fuxi`（选题大脑）** | 必交，含 `persona_fit_reason` 与 `history_dedup_check` |
| 核心搜词、灰豚甜区供给量、`SLR`、投流率、`TPS v2.1` 评分、流量桶 | **`fuxi`（选题大脑）** | 必交，且必须绑定真实 `EV-*` 证据编号 |
| 切口立场（`angle_stance`）+ 2–3 个方向标题 + 1–2 个封面钩子方向 | **`fuxi`（选题大脑）** | 仅定信息锚点与冲突钩子，不做逐字口癖精修 |
| **推荐结构形态（`T1–T9`，禁 `T10`）+ 1 句核心主线（`core_thesis`）** | **`fuxi`（选题大脑）** | 必交；因为模板形态本身直接决定收藏率 `SLR` |
| 实采弹药包（主/副 SKU、实采痛点、版本/真假争议、灰豚/评论真实问句、1–3 个对标链接） | **`fuxi`（选题大脑）** | 严格溯源 `cleaned-signals.json`，**禁拿 `generic_pending` 冒充实测** |
| 合规与功效红线 + 博主个人硬边界核验 + 目标 `SLR / PCQI` 考核靶子 | **`fuxi`（选题大脑）** | 必交，MVP 默认 `organic_only: true`（零商单） |
| 逐页大纲（`P1/P2/P3...` 怎么分几页、每页讲啥） | **下游笔记生成** | **`fuxi` 严禁越界**（硬门禁 `F09` 自动拦截） |
| 正文逐字稿、反 AI 味博主口癖克隆、情绪节奏 | **下游笔记生成** | **`fuxi` 严禁越界** |
| 3:4 图文排版、字体/配色/视觉出图、真人最小实拍锚点指导 | **下游笔记生成** | **`fuxi` 严禁越界** |
| 评论区置顶文案与作者活人回复话术 | **下游笔记生成** | **`fuxi` 严禁越界** |

---

## 二、机读契约字段（`outbox/<date>/topics-briefs.json` 单条对象）

```json
{
  "topic_id": "FX-20261225-B01-01",
  "date": "2026-12-25",
  "blogger_id": "<blogger_id>",
  "blogger_name": "<博主名>",
  "vertical": "skincare",
  "format": "image_text",
  "commercial_mode": "organic_only",
  "persona_fit_reason": "为什么今天推给该博主（结合她的人设定位/历史强项/缺失拼图）",
  "history_dedup_check": {
    "checked_history_count": 20,
    "max_title_similarity": 0.12,
    "last_same_sku_days_ago": null,
    "conclusion": "与历史笔记及矩阵其他 4 位博主零撞车"
  },
  "mix_bucket": "常青搜索 | 爆品横评避雷 | 季节热词飙升 | 争议问诊讨论",
  "search_core_query": "双词核心搜词",
  "query_evidence": {
    "source": "huitun_search_verified | huitun_hotword | sku_controversy | benchmark_question",
    "search_note_count_30d": 170,
    "supply_band": "sweet_spot",
    "top1_likes": 7895,
    "top1_slr": 1.109,
    "top5_median_slr": 0.508,
    "paid_rate_top5": 0.2,
    "lowfan_hit_500": true
  },
  "primary_sku_id": "to_niacinamide",
  "primary_sku_name": "The Ordinary 10%烟酰胺+1%锌精华",
  "secondary_skus": ["TO 7%甘醇酸爽肤水", "TO 2%水杨酸精华"],
  "angle_stance": "明确冲突点与立场，避免平庸种草",
  "core_angle": "唯一短标识用于去重",
  "title_directions": ["方向标题 1", "方向标题 2", "方向标题 3"],
  "cover_hook_directions": ["封面大字方向 1", "封面大字方向 2"],
  "recommended_template": "T2",
  "core_thesis": "一句话核心主线（≤140字，不含 P1/P2/P3 分页剧本）",
  "ammo_pack": {
    "verified_pain_points": ["仅来自 verified_real 实采 SKU 或诚实留空并注明待补采"],
    "version_controversy": ["实采版本/代际/真假争议原文要点"],
    "real_reader_questions": ["仅来自灰豚评论分析/小红书实采真实问句原文"],
    "benchmark_refs": [
      {
        "ev_id": "EV-02-001",
        "title": "对标标题",
        "note_url": "https://www.xiaohongshu.com/...",
        "likes": 13106,
        "slr": 0.704,
        "why_ref": "借鉴其钩子/结构/切口"
      }
    ]
  },
  "evidence_refs": ["EV-01-SEARCH-031", "EV-02-001"],
  "guardrails": {
    "compliance_notes": "合规提示（孕妇/破皮/就医/不作医疗宣称等）",
    "blogger_boundary_check": "确认符合该博主全部硬边界（如不露脸、只做居家等）"
  },
  "tps_v2_1": { "total": 88, "D": 18, "S": 20, "U": 19, "O": 13, "F": 9, "A": 5, "C": 4 },
  "target_gates": { "slr_gate": ">=0.60", "pcqi_gate": ">=68" }
}
```
