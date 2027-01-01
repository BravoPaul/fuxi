# 伏羲（Fuxi）护肤图文选题引擎 v5.0 完整方案与改造计划（最终确认版）

> 状态：**最终确认版**（已完成三仓代码与 `volc-server` 线上实况审计及 `/grill-me` 决策对齐，**当前尚未启动改造编码**）  
> 适用范围：`/Users/kun/antigravity/fuxi`（`volc-server:/root/apps/fuxi`），协同 `showme` / `hermes` 三仓既有 `shared-profile-snapshot v2.2.0` 基线  
> 更新日期：2027-01-01  
> 证据基线：12-31 会议纪要与选题中心截图、灰豚 `2026-12-28 ~ 2027-01-01` 实采数据、小红书 MCP 实测、YouTube `last30days` 实测、三仓代码审计及 `volc-server` 运行态实查

---

## 一、背景与旧版核心痛点

1. **选题结构失衡**：旧版过度依赖单品争议与静态探测词（`2026-12-28` 旧版 147 种子中 SKU 池占 66%，方法/趋势/全线/横评池为 0），导致 `芙丽芳丝`/`玉泽`/`逐本` 等低自然热度、强广告属性单品扎堆。
2. **漏掉高热非品牌热词**：灰豚热词榜里的 `抗老面霜`、`沉浸式护肤流程`、`以油养肤`、`黑黄皮逆袭冷白皮`、`韩女水光肌`、`漫画手` 等高热词，因缺少热词出题池与分词截断修复，长期选不上。
3. **重“新”轻“热”误区**：将“当天发的新内容”误当作好选题（如公众号当日随笔《忍住不撕嘴皮。》），忽视了“**热并不一定新**”——经过历史验证的大爆款母题才具备稳定干货骨架。
4. **账号分组曾靠猜并误锁价位**：旧版 `data/bloggers/*/profile.json` 缺少显式分组，曾靠 `monitor_keywords` 临时猜组别并误把 3 个成分党号锁在 `≤400` 元。（*注：本地三仓已完成 `shared-profile-snapshot v2.2.0` 改造，待本次 Phase 0 收口部署上线。*）
5. **风控与透明度不足**：旧版曾出现灰区广告占 Top 1、跨品牌错误对标链接、部分候选池短路跳过风控，以及缺乏全链路后台选品依据（`为什么选它 / 为什么不选别的`）。
6. **硬性凑满配额**：`F01`/`F12` 门禁、合成器与看门狗强锁每位博主必须产出 `3` 条，导致弱槽位也被 auto-repair 强凑低质题。

---

## 二、核心设计原则

1. **核心选题公式（常青干货 × 当期热词 × 多 SKU 杠杆）**：
   $$\text{完整选题} = \underbrace{\text{通用干货积木（1～N 块）}}_{\text{不限新旧，须经历史爆款验证}} \times \underbrace{\text{分组新热词 / 新概念}}_{\text{近期必热，经搜量/投流率/相关性校验}} \times \underbrace{\text{高热大牌多 SKU}}_{\text{提升点击、对比感与搜索覆盖}}$$
   - *底线补充*：底层护肤原理不看新旧；涉及具体产品**新版配方 / 升级参数 / 现行法规**时，必须经 `INCI Lens` 成分索引与近期实测核查。
2. **宁缺毋滥，允许 `SKIP`**：能选出高质量题就选，不达标就跳过（支持 `0~3` 条/博主/天），全链路贯通 `opportunity-matcher`、`llm-synthesizer`、`brief-validator` 与 ShowMe 看门狗，绝不强凑弱题。
3. **信号驱动替代硬黑名单**：不做死板的 `bd_protect` 品牌封杀；低热/常投广品牌（如 `玉泽`/`芙丽芳丝`/`逐本`）只打**非拦截软提醒**，冷门时自然沉底，一旦真爆仍可参选。
4. **全链路后台透明化**：后台完整记录每颗种子的来源、清洗/修复/丢弃原因、评分拆解、风控拦截、干货积木挂载与冷却/跳过结果（落盘 `data/runs/<date>/selection-trace.json` 等）；是否展示给运营侧由下游按需决定。
5. **单一真相源与最小跨仓改动**：账号分组直接沿用三仓已同步的 `shared-profile-snapshot v2.2.0`（不再另建重复配置）；v5 核心算法与资产演进集中在伏羲仓内完成，**不破坏 `topics-briefs.json` v3.0 契约**，`showme` 仅补 1 处看门狗 `allSkipped` 兼容，`hermes` 无额外代码改动。

---

## 三、账号体系与风格定义（以三仓 `shared-profile-snapshot v2.2.0` 为唯一真相源）

不再维护复杂的“成分党组 / 贵妇组 / 抗老组”等抽象细分赛道，统一采用三仓已对齐的 **`shared-profile-snapshot v2.2.0`** 原子模型（由 ShowMe 唯一配置并导出至 `server/data/shared/account-profiles.json`，伏羲与赫尔墨斯只读消费，**不另建 `data/config/blogger-groups.json`**）：

```text
1. 组别（track_id + group_kind + face_mode，只管“能写什么 + 露不露脸”）
   ├─ 通用组（group_kind = "general"，护肤全池放开，不锁价位上限）
   │    ├─ general_image_text（face_mode = "no_face"）：通用图文组（不露脸，桌面多品横评/清单/成分对比/误区辟谣/流程拆解）
   │    └─ general_face_shot （face_mode = "face"）   ：通用脸部实拍组（露脸，上脸实测/肤况变化/口播对比）
   │
   └─ 特定组（group_kind = "specific"，本人就是活素材，只吃精准肤质词）
        ├─ oily_acne（油皮组）
        ├─ rosacea  （玫瑰痤疮组，强制 avoid_acid 安全边界）
        └─ dry_skin （干皮组）

2. 风格（直接 = 对标账号 benchmark_accounts）
   └─ 取消人工编写抽象风格标签；在 ShowMe 中为账号填 0~3 个对标账号（含 weight / style_note），
      伏羲在 LLM 合成 prompt 中直接注入对标账号风格信息。
      多个账号允许共用同一对标账号，靠防撞车与冷却规则错开具体题目与主 SKU。

3. 去重与冷却（防止矩阵内耗）
   └─ 跨账号：5 天内不撞同一 primary_sku_id 与同一 core_query（F05）
      同账号：3 天概念/热词簇/query_key 冷却 + T-1 主 SKU 冷却 + ShowMe 14天采纳/7天否决冷却
      高热大母题拆多组写时，错峰 2–5 天发布，拆开长尾搜词、痛点切口与 SKU 组合。
```

### 现有在编账号确认清单（已拍板）

| 账号 | `blogger_id` | 状态 | 确认归组 (`track_id`) | 对标账号说明 |
| :--- | :--- | :-: | :--- | :--- |
| **成分党馒馒子** | `c-ob-1797862535617-00ebfd6a` | `active` | `general_image_text` | 沿用 ShowMe 现有配置（钮祜禄芝士、懂成分的甄嬛） |
| **可可爱护肤（成分党版）** | `c-ob-1797865108529-4967bebe` | `active` | `general_image_text` | 沿用 ShowMe 现有配置，后续按需在后台微调 |
| **梨的护肤日常** | `c-ob-1798010707533-733921f1` | `active` | `general_image_text` | 沿用 ShowMe 现有配置（在野的护肤日历等） |
| **静静** | `c-ob-1798027708489-98417ec6` | `active` | `general_image_text` | 沿用 ShowMe 现有配置（比格、懂成分的甄嬛、摸鱼的Ep） |
| *陆恒* | `c-ob-1798111776665-b61ffee2` | **`active: false`** | *已停更/停支持* | Phase 0 在本地与线上 `roster.json` 置 `active: false`，不再参与出题 |

---

## 四、双资产层与多源数据职责矩阵

### A. 各数据源真实能力与确认分工

| 数据源 | 运行位置 | 定位层级 | 是否需要登录 / 费用 | 确认用法与注意事项 |
| :--- | :--- | :--- | :--- | :--- |
| **灰豚（`xhsapi.huitun.com`）** | 火山云 `volc-server` | **主流量入口 & 卡词器** | 需 Cookie 续期（本机 `huitun:auth-export/push`） | 每日定时采 `hotwords` 热词榜、`viral` 7d 低粉爆文、`searchV2` 探针、`sponsorBudgetRadar`。`searchV2` 必须联动 `sr_noteNum` + 投流率折价 + 标题相关性校验。 |
| **本机导入干货（公众号历史爆款等）** | 本机 Mac `collectors/` | **核心常青干货母题源** | 由用户本机获取，**零第三方付费 API** | **不接 JustOneAPI 公众号接口，废弃 `we-mp-rss`**（微信读书接口已废且无阅读/点赞数）。用户在本机拿到公众号/外部高爆干货后丢入 `collectors/inbox/`，由 `import-dry-goods.mjs` 自动拆解为原子干货积木写入 `angle-bank.json` 并单向推回云端。 |
| **小红书 MCP（`xiaohongshu-mcp`）** | 本机 Mac `collectors/` | **常青爆款挖矿 + Top 5 点检** | 需小号扫码（不上传云端） | ① 反向缺口补采 & 每周低频扫 `半年内/不限 + 最多点赞` 挖真历史万赞爆款入干货库；② 对当日候选 Top 5 查最新图文与评论原话（含 `ipLocation` 同省集中种草识别）。 |
| **`last30days` YouTube（`yt-dlp`）** | 本机 Mac `collectors/` | **常青百万播干货 + 海外提前量** | 免登录 / 免费 | 双轨打标：`evergreen_proven_hit`（如 262.5 万播屏障修护 / 53.9 万播 / 36.5 万播壬二酸）与 `overseas_early_trend`（皮肤科医生近期热片）。 |
| **突发监管 / 辟谣雷达** | 火山云 `volc-server` | **突发安全 / 辟谣借势雷达** | 免登录 / 免费 | 仅用于捕获“央视曝光/违禁/召回/挤痘面瘫/辟谣”等突发事件；强制要求**监管/辟谣词与护肤实体双命中**，避免娱乐热点误入。 |
| **`INCI Lens` 静态索引** | 火山云（只读快照）+ 本机 | **成分事实核查卡** | 本地免费 / 免登录 | 从本机 `/Users/kun/antigravity/inci-lens` 导出轻量只读 `data/reference/inci-index.json` 同步上云，支撑云端“轻干货过渡档”做致痘风险、孕期提示与叠涂冲突核查；标注 2016 CosIng 快照属性，发布前需核现行 NMPA/CosIng 法规。 |

---

### B. 新增核心资产表 Schema：通用常青干货积木库（`data/catalog/angle-bank.json`）

> 只存结构化逻辑骨架，**不存/不抄原文**；本机 `collectors/` 为唯一写入方，经 Schema 校验后单向同步到 `volc-server`（云端只读消费）。

```json
{
  "schema_version": "1.0",
  "updatedAt": "2027-01-01T12:00:00.000Z",
  "records": [
    {
      "angle_id": "ANG-PRICE-VS-VALUE",
      "source_layer": "wechat_10w | xhs_evergreen | youtube_evergreen | manual_curated",
      "source_ref": {
        "author": "护肤问莫嫡",
        "title_origin": "护肤品越贵越好吗？",
        "url": ""
      },
      "proven_metric": "新榜美体周榜#2，周阅读56万+/单篇最高10万+",
      "core_thesis": "基础保湿与清洁价差收益递减，贵价主要差在肤感、耐受性、稳定性与进阶功效体系",
      "logic_pillars": ["保湿时长", "肤感与搓泥", "刺激与致敏率", "进阶活性体系"],
      "reader_questions": ["哪些护肤钱该省、哪些钱值得花？", "平价和大牌能不能混搭？"],
      "concept_keys": ["anti_aging", "brighten_dull", "barrier_repair", "price_value"],
      "skin_tags": ["all"],
      "mechanism_domains": ["anti_aging", "brightening", "barrier_repair"],
      "fact_check_required": false,
      "status": "verified",
      "created_at": "2027-01-01T12:00:00.000Z"
    }
  ]
}
```

- **入库状态规则**：经高赞爆款校验或本机导入拆解的积木默认 `status: "verified"` 直接生效，支持事后人工抽查修改或改为 `deprecated`（亦保留 `draft` 状态供实验性条目使用）。
- **一鱼四吃用法**：每篇历史爆款只拆出 `1～3` 块原子干货积木；出题时由系统匹配 `1～2` 块积木挂载到高热词簇/蓝海词种子上，或结合定向蓝海搜词生成独立 Pool A 选题，再经博主 `benchmark_accounts` 风格转译。

---

## 五、端到端选题流水线（v5.0 目标流程）

```text
[0. 账号同步层]
  读取 ShowMe 导出的 shared-profile-snapshot v2.2.0（5 组定义 + benchmark_accounts + hard_boundaries）
        │
        ▼
[1. 数据采集与资产读取层]
  火山云：灰豚(hotwords/viral/searchV2/goods) + 突发监管/辟谣雷达 + 只读 angle-bank.json + 只读 inci-index.json
  本机同步：data/signals/<date>/{xhs-spotcheck,last30days-youtube}.json + data/signals/latest/*
        │
        ▼
[2. 清洗与归一化层]
  • 热词簇：字典外置化的截断修复、噪词/促销/ASMR 过滤、非求和计分（max_heat + 异构子词共振）
  • 品牌脉冲：别名归一化、big_evergreen/mid_mainstream/niche 层级、
              推流窗口（按同批 paid_rate 基线相对背离判定，防常态高投流误报）、品类共震
  • SKU 洁净门：在 entity-extractor 入库阶段直接拦截脏名，配合 catalog-prune 定期清理存量
        │
        ▼
[3. 候选池组装 + 干货融合层（全池统一过风控器，不再硬写 clean）]
  • 干货挂载增强（优先）：为 Pool H/M/W/E/B/V 种子匹配 1~2 块 angle-bank 积木，避免抢槽重复
  • Pool A（独立蓝海干货池）：针对有定向 searchV2 蓝海验证、但未上本周热词榜的常青干货词独立出种
  • Pool H / M1 / M2 / W / X / E / B / V：修完 B1-B8 缺陷后的清洁候选池
  • 3 档兜底与缺口单：
      ① 主力档（命中干货池）→ 高分参选
      ② 轻干货过渡档（高热但干货池暂空）→ 真实评论提问 + INCI 客观成分/冲突卡 + 多 SKU 对照撑底，
         同时吐出 Top 3~5 个缺口词到 data/runs/<date>/dry-goods-gaps.json 触发本机 T+1 补采
      ③ 淘汰档（无干货且无客观对比证据）→ 淘汰 / SKIP
        │
        ▼
[4. 风控、capsule 强校验、排序与 SKIP 层]
  • 所有池统一执行 evaluateAdAndFraudRisk + 品牌级嫌疑标签（硬广剔除；灰区拦出 Top 槽位进待审队列）
  • 热词/甜区词按 paid_rate_top5 分档折价，拦截 searchV2 语义跑偏词
  • 主 SKU 与副 SKU 均强制过博主 capsule（特定组肤质/avoid_acid/不露脸/价位段上限）
  • 3 天概念/热词簇/query 冷却 + T-1 主 SKU 冷却 + ShowMe 14d/7d 冷却 + F05 跨博主防撞车
  • 单条质量门槛（默认 v5_score >= 60，回测校准）：不达标直接 SKIP（产出 0~3 条/博主）
        │
        ▼
[5. 对标风格转译、自适应 QA 与输出层]
  • LLM prompt 正式注入 benchmark_accounts（nickname/weight/style_note），按每博主实际入选数(0..3)合成，
    禁止 auto-repair 强凑弱题
  • QA 门禁：F01 支持 allowSkip(min=0)；F12 对 <=1 条自适应；F08 索引纳入当日真实 EXT-*/ANG-*/EV-ACT-*
  • ShowMe 输出（兼容 v3.0 契约 + allSkipped 元数据供看门狗识别）+ 后台 sidecar 完整落盘：
    data/runs/<date>/{hotword-clusters,brand-pulse,topic-signals,dry-goods-gaps,selection-trace}.json
```

---

## 六、已验证数据证据汇总（基线留存）

### 1. v4.5.1 在 `volc-server` 的实跑对比（`2026-12-28 ~ 2027-01-01`）

| 日期 | 旧版多 SKU | v4.5.1 多 SKU | 趋势/横评/全线占比 | 灰区拦出 Top 3 | 玉泽/芙丽芳丝/逐本主品 | 跨天唯一率 / QA |
| :--- | --: | --: | --: | --: | :-: | :-: |
| `2026-12-28` | 6/15 (40.0%) | **11/15 (73.3%)** | 80.0% | 24 | **0** | 4天60槽 **60/60 (100%)** / 12/12 |
| `2026-12-29` | 7/15 (46.7%) | **9/15 (60.0%)** | 80.0% | 24 | **0** | 12/12 |
| `2026-12-30` | 5/15 (33.3%) | **12/15 (80.0%)** | 80.0% | 35 | **0** | 12/12 |
| `2026-12-31` | 4/15 (26.7%) | **12/15 (80.0%)** | 93.3% | 27 | **0** | 12/12 |
| `2027-01-01` | — | **12/15 (80.0%)** | 93.3% | 34 | **0** | 12/12（含 YT 15 + XHS 7） |

### 2. 定向灰豚 `searchV2` 实测（`2027-01-01`，30d `sort=1`）—— 验证“干货积木 × 卡词”

| 探测词 | `sr_noteNum` | 中位 SLR | 报备/商业占比 | 低粉爆文(`≥500赞`) | 判定与启示 |
| :--- | --: | --: | --: | --: | :--- |
| **`科颜氏安白瓶新版`** | **3** | **0.667** | **0/3 (0%)** | 0 | **极佳真空新词蓝海**（搭配莫嫡《越贵越好吗》+ XHS 877赞升级热点） |
| **`脂皮面霜推荐`**（既有探针） | **111** | **0.710** | **0.4** | — | **全场最佳甜区**（低投流率 + 高收藏） |
| **`玫瑰脂皮面霜`** | **24** | 0.477 | 9/10 | **2** | 甜区、有低粉突围样本（需强清单祛广） |
| **`洗脸误区`** | **160** | **0.325** | **5/10 (50%)** | 0 | 低投流率长尾词（配 XHS 9.6w/8.6w 赞洗脸双爆款） |
| **`A醇建立耐受`** | **629** | **0.403** | 10/10 | **2** | 甜区上沿，商业词密，需靠干货结构差异化 |
| `A醇新手怎么选` | 32 | 0.620 | 9/10 | 0 | 小甜区高收藏 |
| `干皮以油养肤` | **2,950** | 0.435 | 9/10 | 0 | **红海大词**，改卡细分 `干皮秋冬用油` |
| `水乳霜成套` | 20 | 0.500 | 7/10 | 0 | 单开偏弱，**降级为干货积木**融入他题 |
| `精华油成分对比` | 2 | 0.473 | 10/10 | 0 | **脏数据/语义跑偏**（返回韩束身体乳），淘汰 |

---

## 七、代码审计发现的 10 个待修 Bug 与缺陷清单（已精确校正文件定位）

| 级别 | 编号 | 问题与影响 | 精确位置 | 修复方案 |
| :-: | :-: | :--- | :--- | :--- |
| **P0** | B1 | 预绑多 SKU 未传 `capsule`，进入博主评分后仅过滤副 SKU，**`primary_sku` 未做价位/禁忌校验** | `src/engine/opportunity-matcher.mjs:858-1062, 1216-1349` | 建池保留全量；进入每博主评分循环前，对**主 SKU 与副 SKU 同时校验** `isSkuAllowedForCapsule`，不合规直接拒收并记入 `selection-trace` |
| **P0** | B2 | Pool M1/M2/W/X **硬写 `ad_risk_level: 'clean'`，短路跳过风控器**（同品牌在 H 池被拦、在 M1 池放行） | `src/engine/opportunity-matcher.mjs:945, 983, 1023, 1056, 1069-1076` | 删除硬编码 `clean`，所有池统一执行 `evaluateAdAndFraudRisk`，并叠加品牌级 `hotword_ad_wave` / 嫌疑标记 |
| **P0** | B3 | **`sweet_spot` 给满分未扣 `paid_rate_top5`**；`boost_window` 在 `paid>=0.45 + 1条低粉` 即误触发 | `src/engine/opportunity-matcher.mjs:449-463`、`src/engine/brand-pulse.mjs:273-290` | 甜区按 `paid_rate_top5` 分档折价并检验搜索结果语义相关性；推流窗口改用同批商业占比基线相对背离 + 多信号共震 |
| **P0** | B4 | Pool X（外部信号）**硬截 16 字**且对无品牌科普**强绑无关主 SKU** | `src/engine/opportunity-matcher.mjs:1032-1062` | 取消 16 字硬截，提炼完整短 query；无品牌命中时允许 `primary_sku: null` |
| **P1** | B5 | `benchmark_accounts` 在伏羲仅做弱字符串 +3 加分，**未传入 LLM 合成 prompt** | `src/engine/opportunity-matcher.mjs:1207`、`src/synthesis/llm-synthesizer.mjs:611-635, 863-950` | 在 `buildCompactLlmContext` 博主卡片注入 `benchmark_accounts`（`nickname`/`weight`/`style_note`），并在系统 prompt 约束按对标风格生成标题与切口 |
| **P1** | B6 | 热词修复与噪词表、小众品牌别名静态硬编码在逻辑文件内 | `src/engine/hotword-cluster.mjs:18-35`、`src/engine/brand-pulse.mjs:15-70` | 词表外置到 `verticals/skincare-image-text/dictionaries/*.json`；未在 SKU 库/`searchV2` 证实的新词不给品牌推流加分，落盘未映射碎词供周度回流 |
| **P1** | B7 | `external_signal` 一律硬给 `hotSearch = 12`，未区分百万播常青爆款与普通新帖，也未接搜量验证 | `src/engine/opportunity-matcher.mjs:413`、`src/engine/topic-signal-hub.mjs` | 按 `evergreen_proven_hit` 互动量级分档给分，并支持挂载定向 `searchV2` 核查结果 |
| **P1** | B8 | `sku-master.json` 脏名（如 `扒一扒特护霜`、`消耗面膜`、`海蓝之谜大牌精华`）仅在消费端打补丁 | `src/catalog/entity-extractor.mjs:55-80`、`src/catalog/catalog-store.mjs:117-182` | 将脏词拦截前移至入库门 `cleanCandidateName`，强化 `pruneCatalogNoise` 并在 `volc-server` 执行存量清理 |
| **P2** | B9 | `SKIP`（0~3 条）在 4 处存在硬锁：`F01` 锁 `>=3`、`F12` 锁 `>=2` 多样性、`llm-synthesizer` 强补弱题、`ShowMe` 看门狗对 0 条报 critical、且 `F08` 未索引 `EXT-*`/`ANG-*` | `src/qa/brief-validator.mjs:12-21, 166-178, 495-519`、`src/synthesis/llm-synthesizer.mjs:2378, 2453`、`showme/server/services/opsWatchdogService.mjs:446` | 全链路打通 `allowSkip`：`F01` 放开 `min=0`、`F12` 对 `<=1` 条自适应、`F08` 扩展当日真实信号/积木索引、合成器禁用弱题强补、ShowMe 看门狗识别 `allSkipped` |
| **P2** | B10 | 灰豚健康检查起慢速 Chromium 仅看 `#/home` HTTP 200，业务码 `status=1001 未登入` 仍假绿 `OK` | `src/harvester/huitun-auth.mjs:100-217`（`checkHuitunHealthUnlocked`） | 复用 `createHuitunApiClient.getHotwords({ page: 1, pageSize: 5 })` 校验业务码 `status===0`；`1001`/401/403 直接判红 `exitCode=2` 并写 `auth-alert.json` 联动 ShowMe 告警 |

---

## 八、四池分工、Git/写主权边界与双轮闭环架构

### 1. 四池职责与严格单一写主权

| 池子 | 路径（`volc-server:/root/apps/fuxi/data/`） | 唯一写入方 | Git 追踪策略 | 更新方式 |
| :--- | :--- | :--- | :--- | :--- |
| **基础素材池** | `catalog/sku-master.json`、`action-master.json`、`discovery-staging.json` | **仅火山云**（PM2 `fuxi-sku-scout` + 云端 `catalog-prune`） | 移出 Git（`.gitignore`） | 云端常驻低频增量 + 定期体检清洗；**本机严禁覆盖推送 `sku-master.json`** |
| **干货池**（新增） | `catalog/angle-bank.json` | **仅本机 Mac `collectors/`** | 移出 Git（`.gitignore`） | 本机导入公众号爆款 + T+1 缺口补采 + 周度正向囤库 → Schema 校验后单向推云（云端只读） |
| **静态核查库**（新增） | `reference/inci-index.json` | **仅本机 Mac 导出** | 单向同步（只读快照） | 从 `inci-lens` 定期导出轻量只读 JSON 上云，供轻干货过渡档实时核查 |
| **当期热词 & 信号池** | `inbox/<date>/`、`signals/<date>/`、`signals/latest/` | 灰豚/突发雷达（云端）+ MCP/YT（本机单向推） | 仅保留 `2026-12-25..28` 冻结测试样本在 Git，其余移出 | 每日灰豚 + 突发雷达；按需/每周本机推送 XHS/YT 信号 |
| **选题结果层** | `runs/<date>/*`、`outbox/<date>/*` | **仅火山云 `run-daily`** | 仅保留 `2026-12-25,27` 冻结测试样本在 Git，其余移出 | 每日 `07:40` 现算生成并发布至 `/root/apps/external-results/fuxi/outbox/` |

> **线上独有采集脚本保护**：`volc-server:/root/apps/fuxi/scripts-local/huitun-api-harvest.mjs`（35KB，每日 `00:30`/`07:00` cron 直接调用）加入 `.gitignore`，服务器接 Git 时原位保留不受影响；同时清理本地误落盘的 `cookies.json` 并加入 `.gitignore`。

### 2. 工程边界：同仓 `collectors/` 物理与契约解耦
- **暂不拆第 4 个独立仓库**，本机重登录采集与干货导入代码统一放入独立子目录 `collectors/`。
- **硬解耦规则**：`collectors/` 严禁 `import` `src/engine/*` 选题打分代码，仅通过标准化 JSON Schema（`angle-bank.json`、`dry-goods-gaps.json`、`signals/<date>/*.json`）通信。
- **拆仓触发线**：若后续扩展非护肤垂类或多平台采集膨胀为重服务，可直接整包迁出 `collectors/`，零重构成本。

### 3. 本机 Mac vs 火山云「T+1 异步双轮闭环」

```text
[每日 00:30 / 07:00 / 07:40｜火山云 volc-server（7×24 全自动，零阻塞）]
  00:30  night harvest（灰豚 searchV2 探针 + 竞品）
  07:00  morning harvest（灰豚热词榜 + 7d 低粉爆文 + catalog-urgent-enrich）+ 突发安全/辟谣雷达
  07:40  sync-shared-profiles → audit-inbox → plan-pool → synthesize → validate(allowSkip) → publish ShowMe
         ├─ 命中 angle-bank.json ──► 主力档高分出题
         ├─ 干货池暂空但够热 ──────► 轻干货过渡档（真评论 + INCI 核查卡 + 多品对照）先出题，
         │                           同时吐出 Top 3~5 缺口词：data/runs/<date>/dry-goods-gaps.json
         └─ 无干货且无客观对比证据 ─► 直接 SKIP（不强凑）

[白天按需 / 定时｜本机 Mac collectors/（住宅 IP + 敏感 Cookie 不上云）]
  ├─ 【本地干货导入】用户将本机拿到的公众号爆款/外部干货放入 collectors/inbox/
  │    → collectors/import-dry-goods.mjs 自动去原文拆解积木 → 标 verified 写入 angle-bank.json
  ├─ 【T+1 反向补采】collectors/reverse-harvest.mjs 拉取云端 dry-goods-gaps.json（限 Top 3~5 词）
  │    → 定向查 XHS MCP（半年内/最多点赞）+ YouTube last30days + INCI Lens
  │    → 真空新词不强抓低质帖，改用母题积木 + INCI + 旧版对照
  │    → 提炼原子干货积木标 verified 追加 angle-bank.json（永久复用，越跑越厚）
  ├─ 【周度正向囤库 & 候选 Top 5 点检】collectors/evergreen-sweep.mjs
  └─ 【安全单向推云】collectors/push-assets.mjs 校验 Schema 后仅推送 angle-bank / signals / inci-index
```

**反向补采 3 条硬边界**：
1. 每次仅补 **Top 3–5 个缺口热词**（控频保小号、控时间成本）；
2. 真空新词找不到真爆款时不硬凑低质帖，允许降级或 `SKIP`；
3. 反向补回的干货必须沉淀进 `angle-bank.json`，越跑越省、越滚越厚。

---

## 九、分阶段详细改造计划（Phase 0 ~ Phase 4）

### 跨仓改动总览

| 仓库 | 涉及文件 | 改动性质 |
| :--- | :--- | :--- |
| **`showme`** | 已改好的 5 个 v2.2.0 文件 + `server/services/opsWatchdogService.mjs` | 提交部署 v2.2.0；看门狗增加 `qaPassed && allSkipped` 正常识别 |
| **`hermes`** | 已改好的 4 个 v2.2.0 文件 | 仅提交对齐 v2.2.0 基线，本次无新增功能改动 |
| **`fuxi`** | 见下方 Phase 0–4 清单 | 核心引擎、资产库、健康探针、`collectors/` 与测试全面升级 |

---

### Phase 0：三仓基线收口 & `volc-server` 安全 Git 化
1. **三仓 v2.2.0 提交与部署**
   - 核验并跑通 `showme`、`hermes`、`fuxi` 三仓当前单测后提交 v2.2.0 改动。
   - 本地与线上 `fuxi/data/bloggers/roster.json` 将 `陆恒`（`c-ob-1798111776665-b61ffee2`）改为 `"active": false`。
   - 部署 `showme` v2.2.0 至 `volc-server` 并导出新版 `/root/apps/showme/server/data/shared/account-profiles.json`，确认 4 活跃号归入 `general_image_text`。
2. **代码与活数据剥离（保 80/80 测试基线）**
   - 删除本地根目录 `cookies.json`，更新 `.gitignore` 忽略 `cookies.json`、`scripts-local/`、`data/catalog/*.json`、`data/catalog/projections/`、`data/bloggers/`、`data/signals/`、`outbox/`（显式放行 `data/inbox/2026-12-25..28` 与 `data/runs/2026-12-25,27` 冻结测试样本）。
   - 执行 `git rm --cached` 移出活数据追踪，验证 `npm test` 80/80 全绿。
3. **`volc-server:/root/apps/fuxi` 接入 Git**
   - 备份整站至 `/root/apps/fuxi/backups/pre-git-v5/`，接入 Git 并保护 `.env`、`.secrets/`、`scripts-local/huitun-api-harvest.mjs`、536KB `sku-master.json`、80KB `action-master.json`、既有 `inbox/runs/outbox` 零丢失。
   - 在 `scripts/fuxi-ops.sh` `run-daily` 头部增加容错 `sync-shared-profiles`。
4. **验收标准**：三仓 `npm test` 全绿；`volc-server` 上 `git status` 干净、PM2 `fuxi-sku-scout` 正常在线且 536KB `sku-master.json` 完好无损。

---

### Phase 1：基础数据资产建设（干货池 + SKU 源头净化 + INCI 静态索引上云）
1. **干货池模块与初始资产**
   - 新增 `src/catalog/angle-bank.mjs`（`loadAngleBank` / `saveAngleBank` / `validateAngleBrick` / `matchAnglesForSeed`）。
   - 新增并灌入 `data/catalog/angle-bank.json` 首批 12 块已验证常青干货积木（莫嫡经典 4 块 + XHS 万赞 5 块 + YT 百万播 3 块）。
2. **修 B8：SKU 洁净门前移 + 线上存量清理**
   - 强化 `src/catalog/entity-extractor.mjs` 的 `cleanCandidateName` 与 `RE_COLLOQUIAL_NAME_NOISE`，入库阶段直接拦截营销/测评/脏词。
   - 强化 `src/catalog/catalog-store.mjs` 的 `pruneCatalogNoise`（支持 `--dry-run` 审计清单与别名归并）；在 `volc-server` 备份后执行 `node bin/fuxi.mjs catalog-prune`。
3. **INCI 只读索引上云 & 废弃 `we-mp-rss`**
   - 新增导出脚本将 `/Users/kun/antigravity/inci-lens` 精简为 `data/reference/inci-index.json`，新增 `src/catalog/inci-lookup.mjs` 供云端轻干货过渡档调用。
   - 清理 `scripts/sync-external-signals.mjs`：删除 `we-mp-rss` 分支，将硬编码路径改为环境变量/CLI 参数。
4. **验收标准**：`angle-bank.json` 校验通过；线上 `sku-master.json` 脏名清零；`inci-lookup.mjs` 本地与云端均可离线查验致痘/孕期/叠涂冲突。

---

### Phase 2：伏羲核心选题引擎 v5.0 改造（B1–B10 + 干货融合 + `SKIP` 闭环）
1. **风控与约束补洞（B1、B2）**
   - `src/engine/opportunity-matcher.mjs`：对每个博主的候选评分同时校验 `primary_sku` 与 `secondary_skus` 的 `isSkuAllowedForCapsule`；移除 Pool M1/M2/W/X 硬编码 `clean`，全池统一过 `evaluateAdAndFraudRisk` + 品牌级嫌疑标签。
2. **商业折价、推流校准与外部信号升级（B3、B4、B6、B7）**
   - `src/engine/opportunity-matcher.mjs`：`sweet_spot` 按 `paid_rate_top5` 分档折价并拦截 `searchV2` 语义跑偏词；Pool X 取消 16 字硬截，无品牌允许 `primary_sku: null`，按 `evergreen_proven_hit` 互动量级分档给分并接定向 `searchV2` 验证分。
   - `src/engine/brand-pulse.mjs`：`boost_window` 改用同批 `paid_rate` 基线相对背离判定；词表抽至 `verticals/skincare-image-text/dictionaries/*.json`，未在 SKU 库/`searchV2` 证实的新词不加推流分。
   - `src/engine/hotword-cluster.mjs`：截断修复与噪词表外置至 `dictionaries/*.json`，记录未映射短碎词至 `selection-trace`。
3. **干货池融合 + 3 档兜底 + 缺口单（Pool A & `dry-goods-gaps.json`）**
   - 优先为热词簇/蓝海词/横评种子挂载 1–2 块 `angle-bank` 积木；对具备蓝海定向搜词证据的常青干货生成独立 Pool A 种子。
   - 未命中干货池但高热的词走「真实评论 + `inci-lookup` 成分卡 + 多 SKU 对照」轻干货过渡档，并输出 `data/runs/<date>/dry-goods-gaps.json`（Top 3–5 缺口词）。
4. **对标风格透传 + 全链路 `SKIP` + 完整 Trace（B5、B9）**
   - `src/synthesis/llm-synthesizer.mjs`：博主卡片注入 `benchmark_accounts`（`nickname`/`weight`/`style_note`）并写入 prompt；支持每博主 `0~3` 条动态配额，`allowSkip: true` 时禁用 `buildSynthesizedFallbackOpp` 强凑弱题。
   - `src/qa/brief-validator.mjs`：`F01` 支持 `allowSkip: true`（`minPerBlogger = 0`）；`F12` 对产出 `0~1` 条自适应；`F08` `buildEvidenceIndex` 扩展索引当日真实加载的 `EXT-*`、`ANG-*`、`EV-ACT-*`。
   - `src/engine/selection-trace.mjs`：新增 `angle_ids_used`、`group_id`、`skip_reason`、`paid_rate_adjusted_score`、`search_probe_verified`、`dry_goods_gaps_count`。
   - `showme/server/services/opsWatchdogService.mjs:446`：识别 `qaPassed === true && allSkipped === true` 不误报故障。
5. **灰豚真业务探针（B10）**
   - `src/harvester/huitun-auth.mjs`：默认改用 `createHuitunApiClient({ fuxiRoot }).getHotwords({ page: 1, pageSize: 5 })` 校验业务码 `status === 0`，遇 `1001`/401/403 直接判红 `exitCode=2` 并写 `auth-alert.json`。
6. **验收标准**：`fuxi` 与 `showme` 新增单测与既有基线 100% 通过；`huitun-health` 实测可准确区分 `status=0` 与 `status=1001`。

---

### Phase 3：本机 `collectors/` 双轮闭环 & 本地干货导入工具
1. **建立独立解耦目录 `collectors/`（禁 `import src/engine/*`）**
   - `collectors/import-dry-goods.mjs`：扫描 `collectors/inbox/`（支持用户本机抓取的公众号文章 Markdown / TXT / JSON），自动去原文提炼结构化干货积木，校验 Schema 后以 `status: "verified"` 写入 `angle-bank.json`。
   - `collectors/reverse-harvest.mjs`：拉取云端 `data/runs/<date>/dry-goods-gaps.json`（仅处理 Top 3–5 缺口词）→ 调本机 XHS MCP + YouTube `last30days` + `INCI Lens` → 真空词不硬凑低质帖 → 追加 `angle-bank.json`。
   - `collectors/evergreen-sweep.mjs`：每周低频常青爆款囤库 + 候选 Top 5 XHS MCP 点检（含评论同 IP 种草预警）。
   - `collectors/push-assets.mjs`：校验 Schema 后仅白名单单向原子推送 `angle-bank.json`、`data/signals/<date>/`、`data/signals/latest/`、`data/reference/inci-index.json` 至 `volc-server`（硬禁止触碰 `sku-master.json` / `.env` / `.secrets/`）。
2. **火山云轻量突发监管/辟谣雷达**
   - 新增 `scripts/fetch-breaking-skincare.mjs`（免登录、强制监管词 + 护肤实体双命中），落盘 `data/signals/<date>/trendradar-events.json`，挂入早间 cron。
3. **验收标准**：用真实本地干货文件跑通 `import-dry-goods.mjs → push-assets.mjs`；用真实缺口单跑通 `reverse-harvest.mjs → push-assets.mjs`，验证云端 `sku-master.json` 零改动。

---

### Phase 4：全量测试、5 天实数回测与生产切换
1. **5 天隔离回测（`2026-12-28 ~ 2027-01-01`）**
   - 在 `volc-server` 渲染至隔离目录 `outbox/<date>-v5/`，输出 **v4.5.1 vs v5.0 量化对比表**（多 SKU 占比、干货积木命中率、高投流词折价/拦截数、灰区拦截数、`SKIP` 分布、跨天唯一率、脏 SKU 残留数、QA 门禁通过率），并据此校准最终 `SKIP` 阈值（默认 60）。
2. **灰度切流与全链验收**
   - 切入生产后完整观察 1 轮线上 cron（`00:30` night → `07:00` morning → `07:40` run-daily → ShowMe 同步展示 + 看门狗全绿），确认无异常即完成 v5.0 上线。

---

## 十、已锁定决策记录（原待拍板项全部关闭）

1. **账号分组与改造边界**：采用三仓已同步的 `shared-profile-snapshot v2.2.0` 作为唯一真相源，不另建 `blogger-groups.json`；ShowMe 仅补 1 处看门狗 `allSkipped` 兼容，Hermes 仅提交已改好的 v2.2.0 基线。
2. **4 个活跃号归组与停用账号**：`成分党馒馒子` / `可可爱护肤（成分党版）` / `梨的护肤日常` / `静静` 全部归入 `general_image_text`（沿用 ShowMe 现有对标配置）；`陆恒` 置 `active: false` 停用。
3. **服务器 Git 化与写主权**：活数据移出 Git 追踪（保留冻结测试样本与线上 `scripts-local/`），云端唯一写 `sku-master`，本机 `collectors/` 唯一写 `angle-bank.json` 与 `signals/` 单向校验推云。
4. **反向补采节奏与审核口径**：采用 **T+1 异步闭环 + 高赞爆款/本机导入直入 `verified`（事后抽查）**，不阻塞每日 `07:40` 自动出题。
5. **公众号干货来源**：**不接入 JustOneAPI 公众号接口，废弃 `we-mp-rss`**；公众号历史爆款由本机获取后，通过 `collectors/import-dry-goods.mjs` 标准化拆解入库并同步上云。
6. **`SKIP` 质量门槛**：默认以 `v5_score >= 60` 且无主品禁忌/语义跑偏作为起跑线，在 Phase 4 结合 5 天实跑数据微调定稿。
