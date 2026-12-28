# `fuxi` 选题结果目录对接说明（供 `showme` 扫描使用）

本文档说明 `fuxi`（伏羲小红书选题大脑）每日落盘的结果目录、绝对路径、扫描规则与 JSON 数据契约，供 `showme` 项目直接扫描读取。

---

## 1. 完整路径总览

| 用途 | 完整绝对路径 |
| :--- | :--- |
| **扫描根目录** | `/Users/kun/antigravity/fuxi/outbox` |
| **按日结果目录** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>` |
| **主数据源（机读 JSON）** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.json` |
| **QA 门禁验收报告** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/qa-gate-report.json` |
| **平铺导出 CSV（UTF-8 BOM）** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.csv` |
| **双 Sheet 审阅 Excel** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/00-全部选题一屏总矩阵-<YYYY-MM-DD>.xlsx` |
| **AI 动态卡位词提案** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/dynamic-keywords-proposal.json` |
| **当日审核总览 Markdown** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/00-组长审核总览.md` |
| **分博主选题卡目录** | `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/bloggers/` |
| **博主名册（可选只读）** | `/Users/kun/antigravity/fuxi/data/bloggers/roster.json` |

### 当前真实示例路径（`2026-12-25`）

```text
/Users/kun/antigravity/fuxi/outbox/2026-12-25/
├── topics-briefs.json
├── qa-gate-report.json
├── topics-briefs.csv
├── 00-全部选题一屏总矩阵-2026-12-25.xlsx
├── 00-组长审核总览.md
└── bloggers/
    ├── 01-成分党馒馒子-选题卡.md
    ├── 02-可可爱护肤（成分党版）-选题卡.md
    ├── 03-梨的护肤日常-选题卡.md
    ├── 04-静静-选题卡.md
    └── 05-陆恒-选题卡.md
```

---

## 2. 目录结构与 `showme` 扫描规则

1. **目录过滤**：仅扫描 `/Users/kun/antigravity/fuxi/outbox` 下目录名匹配 `/^\d{4}-\d{2}-\d{2}$/` 的子目录，自动忽略 `.DS_Store` 等隐藏文件或非日期文件。
2. **有效批次判定**：读取 `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.json`，校验：
   - `qaPassed === true`
   - `Array.isArray(briefs)`
   - 仅通过 12 道硬 QA 门禁（`F01`–`F12`）的批次才会写入 `outbox/`。
3. **重跑与增量刷新感知**：同一天如果重跑选题，会直接覆盖同日期目录并更新顶层 `generatedAt`（ISO-8601 时间戳）。`showme` 只需按 `date` 记录上次同步的 `generatedAt`，检测到变化时按该日整批覆盖刷新即可。
4. **主键与博主关联**：
   - **选题唯一键**：`brief.topic_id`（格式 `FX-<YYYYMMDD>-B<两位博主序号>-<两位题号>`，例如 `FX-20261225-B01-01`）。
   - **博主关联键**：`brief.blogger_id` **直接使用 ShowMe 线上 creator ID**，无需按昵称再做映射：

| 博主序号 | ShowMe `blogger_id` | `blogger_name` |
| :---: | :--- | :--- |
| `B01` | `c-ob-1797862535617-00ebfd6a` | 成分党馒馒子 |
| `B02` | `c-ob-1797865108529-4967bebe` | 可可爱护肤（成分党版） |
| `B03` | `c-ob-1798010707533-733921f1` | 梨的护肤日常 |
| `B04` | `c-ob-1798027708489-98417ec6` | 静静 |
| `B05` | `c-ob-1798111776665-b61ffee2` | 陆恒 |

> 如需动态读取全部活跃博主列表，可同时只读参考 `/Users/kun/antigravity/fuxi/data/bloggers/roster.json`。

---

## 3. 主文件 `topics-briefs.json` 数据结构

文件路径：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.json`

### 3.1 顶层字段

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `generatedAt` | `string` (ISO-8601) | 生成时间，用于判断当日批次是否重跑更新 |
| `date` | `string` (`YYYY-MM-DD`) | 选题日期，与目录名一致 |
| `engineVersion` | `string` | 引擎版本标识，如 `"fuxi-v0.2 / VBS-v3.0 (唯爆论)"` |
| `vertical` | `string` | 赛道，当前 `"skincare"` |
| `format` | `string` | 内容形态，当前 `"image_text"` |
| `commercialMode` | `string` | 商业模式，当前 `"organic_only"` |
| `qaPassed` | `boolean` | 是否通过全部门禁（正常落盘均为 `true`） |
| `passedGates` | `string` | 如 `"12/12"` |
| `totalBriefs` | `number` | 当日总选题数（如 `15`，5 位博主 × 3 条） |
| `briefs` | `TopicBrief[]` | 选题明细数组 |

### 3.2 单条 `TopicBrief` 字段定义

| 字段 | 类型 | 说明 / 枚举 / 可空性 |
| :--- | :--- | :--- |
| `topic_id` | `string` | 全局唯一选题 ID（如 `"FX-20261225-B01-01"`） |
| `date` | `string` | `YYYY-MM-DD` |
| `blogger_id` | `string` | **ShowMe creator ID** |
| `blogger_name` | `string` | 博主昵称 |
| `vertical` | `string` | `"skincare"` |
| `format` | `string` | `"image_text"` |
| `commercial_mode` | `string` | `"organic_only"` |
| `mix_bucket` | `string` | 枚举：`爆款翻拍洗稿` \| `情绪冲突爆击` \| `常青搜索` \| `爆品横评避雷` \| `季节热词飙升` \| `争议问诊讨论` |
| `viral_mechanism` | `string` | 一句话爆款机制标签（如 `"92粉万赞求助钓鱼洗稿"`） |
| `recommended_template` | `string` | 推荐打法代码：`V1`–`V3` \| `T1`–`T9`（不含 `T10`） |
| `search_core_query` | `string` | 核心搜索词 |
| `query_evidence` | `object` | 灰豚/搜索硬数据：`source` (`string`), `supply_band` (`string`), `search_note_count_30d` (`number\|null`), `top1_likes` (`number\|null`), `top1_slr` (`number\|null`), `top5_median_slr` (`number\|null`), `paid_rate_top5` (`number\|null`), `lowfan_hit_500` (`boolean\|null`) |
| `primary_sku_id` | `string` | 主 SKU 标识（如 `"paulas_bha_2"`） |
| `primary_sku_name` | `string` | 主 SKU 中文名 |
| `secondary_skus` | `string[]` | 副 SKU / 对比品列表（可为空数组 `[]`） |
| `angle_stance` | `string` | 切口立场说明 |
| `core_angle` | `string` | 唯一短切口标识 |
| `title_directions` | `string[]` | **2–3 个方向标题**（`title_directions[0]` 为首选展示标题） |
| `cover_hook_directions` | `string[]` | **1–2 个封面大字方向** |
| `core_thesis` | `string` | 一句话核心主线（不含逐页剧本） |
| `persona_fit_reason` | `string` | 为什么能火 + 为什么适合该博主 |
| `history_dedup_check` | `object` | 避重核验：`checked_history_count` (`number`), `max_title_similarity` (`number`), `last_same_sku_days_ago` (`number\|null`), `conclusion` (`string`) |
| `ammo_pack` | `object` | 实采弹药包（4 个字段均为数组，无实采数据时为空数组 `[]`）：<br>- `verified_pain_points: string[]`<br>- `version_controversy: string[]`<br>- `real_reader_questions: string[]`<br>- `benchmark_refs: Array<{ ev_id, title, note_url?, likes, slr: number\|null, why_ref }>` |
| `evidence_refs` | `string[]` | 关联证据编号数组（非空） |
| `guardrails` | `object` | `{ compliance_notes: string, blogger_boundary_check: string }` |
| `vbs_v3` | `object` | 爆款评分：`{ total, E, H, S, I, P, M }`（均为有限数值，`total` 满分 100） |
| `target_gates` | `object` | 目标考核：`{ likes_target: string, wcm_gate: string, slr_or_comment_gate: string }` |

### 3.3 实际可空字段提醒

在真实落盘数据（如 `2026-12-25`）中，以下字段可能出现 `null`，解析时需做好空值兼容：
- `history_dedup_check.last_same_sku_days_ago`
- `query_evidence.search_note_count_30d`
- `query_evidence.top5_median_slr`
- `query_evidence.paid_rate_top5`
- `query_evidence.lowfan_hit_500`
- `ammo_pack.benchmark_refs[].slr`

### 3.4 真实样本片段（摘自 `/Users/kun/antigravity/fuxi/outbox/2026-12-25/topics-briefs.json`）

```json
{
  "generatedAt": "2026-12-25T08:38:24.834Z",
  "date": "2026-12-25",
  "engineVersion": "fuxi-v0.2 / VBS-v3.0 (唯爆论)",
  "vertical": "skincare",
  "format": "image_text",
  "commercialMode": "organic_only",
  "qaPassed": true,
  "passedGates": "12/12",
  "totalBriefs": 15,
  "briefs": [
    {
      "topic_id": "FX-20261225-B01-01",
      "date": "2026-12-25",
      "blogger_id": "c-ob-1797862535617-00ebfd6a",
      "blogger_name": "成分党馒馒子",
      "vertical": "skincare",
      "format": "image_text",
      "commercial_mode": "organic_only",
      "persona_fit_reason": "近7天全库第一小号核弹（EV-02-001: 92粉爆13,106赞/1,801评），且馒馒子监控词正是「油痘肌/刷酸教程」、可不露脸桌面/手背实拍，直接翻拍是最短爆款路径！",
      "history_dedup_check": {
        "checked_history_count": 90,
        "max_title_similarity": 0.107,
        "last_same_sku_days_ago": null,
        "conclusion": "已核验历史 90 篇，零高危撞车且矩阵 5 号间零同 SKU / 零同搜词"
      },
      "mix_bucket": "爆款翻拍洗稿",
      "viral_mechanism": "92粉万赞求助钓鱼洗稿",
      "search_core_query": "收毛孔去闭口",
      "query_evidence": {
        "source": "viral_clone_7d",
        "search_note_count_30d": 917,
        "supply_band": "sweet_spot",
        "top1_likes": 13000,
        "top1_slr": 0.71,
        "top5_median_slr": 0.418,
        "paid_rate_top5": 0.4,
        "lowfan_hit_500": true
      },
      "primary_sku_id": "paulas_bha_2",
      "primary_sku_name": "宝拉珍选 2%水杨酸焕采精华液",
      "secondary_skus": ["博乐达超分子水杨酸面膜", "颐莲玻尿酸喷雾"],
      "angle_stance": "直接洗稿近7天最强低粉神帖（92粉/13,106赞/1,801评）的“求助+痛点反问”结构，叠加宝拉2%水杨酸实采火辣翻车争议引爆评论区",
      "core_angle": "复刻92粉1.3万赞闭口求助爆款＋宝拉2%水杨酸火辣翻车",
      "title_directions": [
        "这种反复长闭口还火辣脱皮的，到底怎么办呀😭",
        "湿敷宝拉2%水杨酸脸辣红了…收毛孔去闭口救命",
        "收毛孔去闭口别乱湿敷了！90%人第一步就翻车"
      ],
      "cover_hook_directions": ["这种闭口到底咋办", "湿敷水杨酸翻车了"],
      "recommended_template": "V3",
      "core_thesis": "照抄 92 粉 1.3w 赞求助钓鱼情绪钩子，精准抢占 sim30 甜区词「收毛孔去闭口」(n=917, Top1=1.3w赞) 自然推荐池。",
      "ammo_pack": {
        "verified_pain_points": [
          "宝拉珍选2%水杨酸焕采精华液：【实采6篇·batch6】湿敷5分钟火辣、敏感肌慎湿敷 / 长闭口自述（与烟酰胺同用疑虑） / 刺激需耐受、不能天天用 / 黏、气味差"
        ],
        "version_controversy": [],
        "real_reader_questions": [
          "毛孔大怎么办呀（灰豚评论分析实采2026-12-25前3页；词云:闭口8/生理盐水5/熬夜5）",
          "这款用湿敷后要洗脸吗？ / 哇哦。 适合敏感肌吗 / 真的吗？（灰豚评论分析实采2026-12-25前3页；词云:闭口6/这款4/适合3）"
        ],
        "benchmark_refs": [
          {
            "ev_id": "EV-02-001",
            "title": "这种闭口到底该怎么办呀",
            "note_url": "https://www.xiaohongshu.com/discovery/item/6b17ffbe000000001b028f74?xsec_token=CBLaKTlOy9iwupLzuYy2l7h5oIHXMUmOF3r0sEixQqh6Y=&xsec_source=app_share",
            "likes": 13106,
            "slr": 0.704,
            "why_ref": "92粉 13,106赞 / 1,801评 / SLR 0.704 — 直接复刻其短求助标题与评论钓鱼结构"
          }
        ]
      },
      "evidence_refs": ["EV-02-001", "EV-01-SEARCH-033", "EV-04-paulas_bha_2", "EV-02-020"],
      "guardrails": {
        "compliance_notes": "禁写医疗根治/绝对词；保留阿司匹林过敏与孕妇慎用一句底线提示即可。",
        "blogger_boundary_check": "已核验符合全部物理边界：不露脸拍摄/出镜、仅居家/桌面场景，不拍门店或外部场地"
      },
      "vbs_v3": { "total": 100, "E": 25, "H": 20, "S": 20, "I": 15, "P": 10, "M": 10 },
      "target_gates": {
        "likes_target": ">=1000(冲3000+)",
        "wcm_gate": ">=2.0x",
        "slr_or_comment_gate": ">=0.30 或 评>=100"
      }
    }
  ]
}
```

---

## 4. 同目录配套文件说明（按需读取/挂载下载）

- **Excel 总矩阵**：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/00-全部选题一屏总矩阵-<YYYY-MM-DD>.xlsx`
  - Sheet 1 `全部选题一屏总矩阵`：10 列（`ID`、`博主`、`爆款机制`、`打法`、`核心搜词`、`主 SKU`、`首选方向标题`、`VBS v3.0`、`目标点赞/WCM`、`核心证据`）。
  - Sheet 2 `完整选题卡明细`：21 列下钻明细，最右侧「组长审定」列带 Excel 下拉选项（`通过放行 / 改切口 / 驳回`）。
- **QA 门禁报告**：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/qa-gate-report.json`（含 `auditedAt`, `date`, `passedGates`, `totalGates`, `allPassed`, `gates[{ id, name, pass, detail }]`）。
- **平铺 CSV**：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.csv`（UTF-8 BOM，31 列）。
- **Markdown 审阅文档**：
  - `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/00-组长审核总览.md`
  - `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/bloggers/01..NN-<博主名>-选题卡.md`

---

## 5. V2 向后兼容新增字段（2026-12-27 升级）

以下字段全部为**向后兼容增量追加**，不影响既有 `showme` 或 `hermes` 消费端读取：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `track_id` | `string` | 赛道组 ID（如 `ingredient_nerd`、`oily_acne`） |
| `priority` | `"P0" \| "P1" \| "P2"` | 排产优先级（供 `hermes` 切换正式态排产） |
| `topic_slot_role` | `"positioning_anchor" \| "wild_viral_breakout" \| "commercial_shell_borrow"` | 7:3 槽位角色（主阵地卡位 / 野生追爆 / 高互动商单借壳） |
| `ctr_trigger_type` | `string` | 封面点击触发型：`bottle_single_hero` / `bottle_pk_or_grid` / `qa_or_myth_bust` / `real_step_or_pain_demo` / `pure_text_debate` |
| `recommended_skin_id` | `string \| null` | 从该博主 `locked_skins` 中点选的最配皮肤 ID |
| `recommended_cover_mode` | `string` | 对应皮肤的 `cover_mode` / `native_skin_type` |
| `cover_ctr_hook` | `object` | `{ headline (6–12字), sub_hook, hero_visual_subject, translation_applied, source_cover_pattern }` |
| `dynamic_keywords_used` | `string[]` | 本题吃到的 AI + 灰豚动态卡位词 |
| `asset_completeness` | `"complete" \| "partial" \| "missing"` | 主 SKU 本地素材完备度 |
| `ad_risk_level` | `"clean" \| "gray_zone"` | 反广风控等级（`hard_ad_rejected` 永不落入 `outbox`） |

### 配套新文件 `dynamic-keywords-proposal.json`
- 路径：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/dynamic-keywords-proposal.json`
- 用途：按月/按季给每位博主推荐 `4–6` 个基于灰豚实测甜区/热词/爆文痛点生成的动态卡位词（同时列出自动淘汰的过季词与定位冲突词），供运营在 `showme` 后台只做勾选留/删，无需人工空写关键词；**不会篡改** ShowMe 原始 `effective_keywords`。

## 6. 向后兼容约定

- `/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/` 目录命名规则与核心文件名保持固定不变。
- `topics-briefs.json` 后续如需扩展字段（例如新增 `priority` 等），只做增量追加，不改名、不删除以上已有字段。
- Excel `00-全部选题一屏总矩阵-<YYYY-MM-DD>.xlsx` 保持 Sheet 1（10 列）与 Sheet 2（21 列）位置不变，并新增 Sheet 3 **`V2排班与封面钩子`**（12 列）。
- `fuxi` 与下游 `showme` 仅通过文件系统只读扫描解耦，`showme` 无需修改 `fuxi` 目录内的任何文件。

---

## 7. v3.0 五区块双脑解耦契约（2026-12-27 起新批次生效）

自 `v3.0` 起，`fuxi` 与 `hermes` 正式解耦为「纯内容与流量语义」五区块工单，彻底移除 `recommended_skin_id`、`recommended_cover_mode`、`recommended_template`、`asset_completeness`、`cover_ctr_hook` / `hero_visual_subject`。完整 TypeScript 类型、枚举与可空字段说明请见 [topic-brief-contract-v3.md](./topic-brief-contract-v3.md)。

> 说明：`showme` 仓库本次暂不改动，未来启用时请直接按 `v3.0` 五区块契约接入。
