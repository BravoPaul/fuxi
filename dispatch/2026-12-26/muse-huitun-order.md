# Muse Agent 总指挥派单书（C 方案 · 省额度版） · 2026-12-26

> **核心纪律（护住 $20 Muse 额度 + 零风控）**：
> 1. **严禁 Muse 用 GUI/LLM 自己逐条点灰豚！** 灰豚高级会员已部署到火山云 **0-Token Playwright 脚本**（`/root/apps/fuxi`），所有灰豚 24×7 P0–P5 队列（今日共 **202** 条）由云端 CLI 执行。
> 2. **小红书直爬严禁上火山云服务器 IP！** 仅在定题后，针对 **P0 头号入围原帖（≤8–10 篇/天）** 或未收录新号主页，用 Muse 本地住宅网轻补。
> 3. **收费第三方日常清零**：今日默认 `vendor-t1-urls.csv` 为 **0 条（日常关闭）**。

## 一、云端灰豚 0-Token 队列总览（`harvester-queue.json`）

- **`P0_morning`**：**70** 项（4 切片低粉/高评论/跨区爆文 + 热词榜 + 5 自家号 + Top 60 灰豚评论分析）
- **`P2_sku_ammo`**：**55** 款空白 SKU（替代第三方付费爬虫，30 天冷却）
- **`P3_dual_probes`**：**60** 个动态滚动双词甜区词（14 天冷却）
- **`P4_competitor_radar`**：**9** 个对标号正/负样本雷达（7 天冷却，⚠️ 今日差帖对照为 0）
- **`P5_seasonal_backfill`**：**8** 组换季提前预埋词（21 天冷却）

```bash
# 查看云端状态 / 健康检查 / 跑早班 / 验收
/root/apps/fuxi/scripts/fuxi-ops.sh status
/root/apps/fuxi/scripts/fuxi-ops.sh health
/root/apps/fuxi/scripts/fuxi-ops.sh harvest morning --date 2026-12-26
/root/apps/fuxi/scripts/fuxi-ops.sh run-daily --date 2026-12-26
```

## 二、Muse 亲自处理的少量高价值任务（严控 ≤10 条小红书）

### 任务 A（最高优先）：补齐未收录内测博主主页建档与核验
- **梨的护肤日常**（`c-ob-1798010707533-733921f1`）：链接 `https://xhslink.com/o/4volsnwrrk5` → 需补：**核验xhsUserId与昵称(防同名误配)**
- **静静**（`c-ob-1798027708489-98417ec6`）：链接 `https://xhslink.com/o/6wJbSYElu58` → 需补：**全量历史笔记+赞藏评 / 实时粉丝数 / 核验xhsUserId与昵称(防同名误配)**
- **陆恒**（`c-ob-1798111776665-b61ffee2`）：链接 `https://xhslink.com/o/8yeEv07aHnX` → 需补：**全量历史笔记+赞藏评 / 实时粉丝数 / 核验xhsUserId与昵称(防同名误配)**

### 任务 B（定题后按需轻补）：P0 候选原帖 Top 热评/首图（≤8 篇，仅限住宅网）
1. `EV-02-003` **痘印严重的都去oliveyoung买这个！！！**（赞 7690 / SLR 0.603）
2. `EV-02-005` **Oliveyoung这个护手霜好闻到颠覆认知了**（赞 3786 / SLR 0.428）
3. `EV-02-006` **面霜圈5大巨头，我替你们挨个试完了**（赞 3670 / SLR 0.463）
4. `EV-02-008` **普通人不医美如何达到自身提亮上限**（赞 3361 / SLR 0.552）
5. `EV-02-009` **手糙的可以试试韩国olive这个护手霜**（赞 2903 / SLR 0.426）
6. `EV-02-011` **韩国这个黑头溶解剂好用到颠覆认知！！！**（赞 2601 / SLR 0.498）
7. `EV-02-012` **无广锐评姐的34支护手霜合集。。。（千手观音版**（赞 2522 / SLR 0.529）
8. `EV-02-013` **韩国的鬼面膜，要敷1h**（赞 2464 / SLR 0.421）

### 交付与合入
- 若云端尚未完成 XHR 标定或 Muse 代补了 JSON 原始行，写入 `/root/apps/fuxi/data/harvester/raw/2026-12-26/01..04_*.json`，然后执行 `/root/apps/fuxi/scripts/fuxi-ops.sh ingest --date 2026-12-26` 自动按 v2.1 模板合并去重（不会覆盖已实采 SKU）。
