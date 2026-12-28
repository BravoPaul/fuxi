# 伏羲美容护肤双库供给架构（Master Catalog vs Eligible Pool）

> 第一期范围：仅打透 **美容护肤**（灰豚 `SKIN_TAGS = 157,189,205,215,228,237,3922`，热词榜 `tagId = 157`，商品一级类目 `79` 下 28 个护肤三级类目，排除旅行装/美容服务/内服/胸部护理等非核心类目）。

## 一、双库物理分层（「宽进严出」）

| 维度 | **库 1：资产主库（Master Catalog）** | **库 2：每日选题弹药池（Eligible Pool）** |
| :--- | :--- | :--- |
| **路径** | `data/catalog/sku-master.json`、`data/catalog/action-master.json` | `data/catalog/projections/<YYYY-MM-DD>.json`、`data/inbox/<date>/04_sku_heat_and_painpoints.csv`、`04b_eligible_actions.json` |
| **写入方** | 24h PM2 守护进程 `fuxi-sku-scout`（原子替换 `tmp -> rename`） | 每日 `huitun-ingest` / `catalog-project`（只读库 1 投影生成） |
| **准入策略** | **宽进建档**：有明确品牌+具体正装单品或护肤动作信号即入 `observed` | **严进出战**：必须通过 6 道硬门禁才能进入当日选题 |

### 库 2 的 6 道硬门禁
1. `status === 'active'`（拦截 `observed / cooling / cooling_seasonal / retired / blacklisted / blocked`）；
2. 反商单达标：`paid_rate < 0.70`（`legacy_bootstrap` 14 天过渡期除外）；
3. 需求/脉冲达标：`organic_note_count >= 50 && (lowfan_hits_500 >= 1 || median_slr >= 0.45)`，或 `heat_trend_7d_vs_30d >= 1.5`，或命中当日 `01/02/03` 爆点脉冲；
4. 实采弹药齐全：`evidence_tier === 'verified_real'` 且含真实痛点或评论区问句；
5. 正装价格带已知：`price_tier !== 'unknown'`；
6. 含酸标签与机理域已标注（动作类须满足 `compliance_risk !== 'high_medical_block'` 且 `visual_demo_mode` 已标注）。

## 二、软出库与自动复活状态机

绝不物理删除实体 ID，确保历史查重与复盘归因不断链：
- `observed → active`：低商单 + 实采痛点 + 达到自然流热度门槛；
- `active → cooling` / `cooling_seasonal`：连续 2 轮低热（`organic_note_count < 30 && notes_7d <= 3`）或 `paid_rate >= 0.85` 且无真实痛点；
- `cooling* → retired`：连续 4 轮低热停止高频刷新；
- `blacklisted`：无知名品牌背书 + `paid_rate >= 0.90` + 无真实痛点；
- **自动复活**：`retired / cooling*` 遇新爆文脉冲（`max_organic_likes >= 500`）或换季前 30 天自动回流 `observed`。

**分级刷新配额**：`S` 级（48h）｜ `A` 级（7d）｜ `B` 级 / `cooling*`（14d）。

## 三、四级正装核价漏斗（`pricing-oracle.mjs`）

1. **L4 `manual_override`**（`data/catalog/price-overrides.json`）：人工覆写最高优先；
2. **L1 `/goods/search` 正装清洗价**：先剔除泵头/压嘴/空瓶/分装/小样/临期/闲置及 `<10ml/g`（眼霜/唇膏/次抛除外），再按店铺可信度取**官方旗舰店 > 免税/海外旗舰店 > 普通店正装中位数**；
3. **L2 笔记正文价格中位数**：抽取 `¥xxx / xxx块 / 三千多 / 几十块`；
4. **L3 品牌价位护栏（`BRAND_PRICE_FLOOR`）**：保护赫莲娜、海蓝之谜、SK-II 等大牌绝不因脏价格误标为平价。

## 四、双采集链路协作（Phase A 弹性配额版）

- **慢链路（`fuxi-sku-scout`，独立轻量入口 `bin/fuxi-scout.mjs` 常驻 PM2）**：不加载 `exceljs` / `playwright-core`，常驻内存压降至 `<90MB`；请求间隔 `2.2~4.2s`、日上限 `6000`；
- **弹性动态配额**：
  - 冷启动期（库 1 有效 SKU `< 800`）：默认 **55% 发现 : 45% 核价/刷新**，内容场（`tagId=157` 热词 1~16 页 + 60+ 护肤搜索词 + 36 品牌线 + `hotNoteV2`）占发现预算 >= 90%，商品雷达每轮最多 1 次；
  - 稳态期（`>= 800`）：自动切回 **20% 发现 : 80% S/A/B 分级维护与出库**；
  - **空闲自动流转**：维护队列有富余时自动把剩余配额转给发现队列，避免空转；
  - **动作保底防饿死**：存在待刷动作时每轮优先预留动作深挖槽位，再刷 SKU。
- **72 小时跨轮累计缓冲池（`data/catalog/discovery-staging.json`）**：单轮仅出现 1 次的合格候选暂存 72h，跨轮累计提及 `>= 2`（或单篇自然流 `>= 500` 赞）自动晋升进库 1 `observed`；超 72h 自动淘汰。
- **噪声拦截与清洗**：排除狐臭/止汗/除毛/沐浴露/抽奖活动贴，移除 `16226 局部护理` 雷达，`cleanCandidateName` 按完整品类词截断并禁止半截断字；支持 `node bin/fuxi-scout.mjs --prune` 净化存量。
- **让路窗**：每天 **`06:55 ~ 07:50`（`Asia/Shanghai`）** 自动进入 `yield_pause`，零并发让路给早间采集与 `run-daily`；
- **鉴权熔断与自愈**：任意接口返回 HTTP `401/403` 或 JSON `status === 1001` 立即写 `data/harvester/auth-alert.json` 并暂停；重新上传更新的 `.secrets/huitun-storage-state.json` 后自动清除告警恢复运行；
- **早间快链路（`fuxi-ops.sh`）**：有 `sku-master.json` 时，`night` 仅跑 `probe competitor`，`morning` 跑 `hotwords viral` 后执行 `catalog-urgent-enrich --max-items 5`，再由 `huitun-ingest` 自动投影库 1 → 库 2。

## 五、常用命令

```bash
npm run fuxi:catalog-bootstrap -- --date 2026-12-28
npm run fuxi:catalog-status
npm run fuxi:catalog-project -- --date 2026-12-28
node bin/fuxi-scout.mjs --status
node bin/fuxi-scout.mjs --prune
node bin/fuxi-scout.mjs --once --max-requests 40
node bin/fuxi.mjs catalog-urgent-enrich --date 2026-12-28 --max-items 5
```

> 密钥要求：AES 解密密钥仅从环境变量 `HUITUN_DECRYPT_KEY`（或 gitignored `.env`）读取，严禁写入仓库或日志。
