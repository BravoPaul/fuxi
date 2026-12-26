# Muse 部署信息与每日任务执行手册（C 方案 · 省额度版）

> **可直接把这份文档交给 Muse**。核心原则：**灰豚全部走火山云 0-Token Playwright 脚本（不扣 Muse \$20 额度），Muse 只负责调度/巡检 + 极少量（≤8–10 篇/天）小红书住宅网精补，收费第三方日常清零（0 单/天）。**

---

## 一、云端部署事实（供 Muse 直接调用）

| 项目 | 值 |
| :--- | :--- |
| **SSH 别名 / 服务器** | `volc-server`（`115.190.215.189`，`root`，端口 `22`；私钥在本机 `~/.ssh/id_rsa_huoshan`，**严禁读取/复制/泄露私钥内容**） |
| **云端项目根目录** | `/root/apps/fuxi` |
| **本机项目根目录** | `/Users/kun/antigravity/fuxi` |
| **ShowMe 扫描输出目录** | `/root/apps/external-results/fuxi/outbox/<YYYY-MM-DD>/`（含 `topics-briefs.json`、`00-全部选题一屏总矩阵-<YYYY-MM-DD>.xlsx`） |
| **运行环境** | Node `v22.22.0`、`playwright-core@1.66.1`、复用已有 Chromium `/root/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome` |
| **灰豚登录态路径** | `/root/apps/fuxi/.secrets/huitun-storage-state.json`（权限 `600`，`.gitignore` 已忽略，**严禁输出或上传其内容**） |
| **运行状态与日志** | `/root/apps/fuxi/data/harvester/{health.json,last-run.json,cursor-state.json,discovered-endpoints.json,endpoints-config.json}`；`/root/apps/fuxi/logs/cron-*.log` |
| **定时任务（`Asia/Shanghai`）** | `00:30` 夜间 `harvest night` ｜ `07:00` 早班 `harvest morning` ｜ `07:40` 自动 `run-daily`（均带文件存在守卫，无登录态/无当日 inbox 时静默跳过） |

---

## 二、统一 CLI 入口：`fuxi-ops.sh`（一行命令调用）

云端直接运行 `/root/apps/fuxi/scripts/fuxi-ops.sh <cmd>`（本机可通过 `ssh volc-server "/root/apps/fuxi/scripts/fuxi-ops.sh <cmd>"` 调用）：

```bash
# 1. 查看部署、登录态、接口标定、最近运行与最新 inbox/outbox 状态
/root/apps/fuxi/scripts/fuxi-ops.sh status

# 2. 检查灰豚登录态和无头浏览器（退出码见下表）
/root/apps/fuxi/scripts/fuxi-ops.sh health

# 3. 登录后执行一次 XHR 接口探测（生成 discovered-endpoints.json 与 endpoints-config.json 模板）
/root/apps/fuxi/scripts/fuxi-ops.sh probe-xhr --wait 15

# 4. 触发灰豚采集队列（可选 --dry-run / --limit N / --tasks P2_sku_ammo,P3_dual_probes）
/root/apps/fuxi/scripts/fuxi-ops.sh harvest morning --date 2026-12-26
/root/apps/fuxi/scripts/fuxi-ops.sh harvest afternoon --date 2026-12-26
/root/apps/fuxi/scripts/fuxi-ops.sh harvest night --date 2026-12-26

# 5. 将原始 JSON/JSONL 合入标准 v2.1 inbox CSV（自动去重 + 不覆盖已实采 SKU）
/root/apps/fuxi/scripts/fuxi-ops.sh ingest --date 2026-12-26

# 6. 跑每日验收 + 双集校准 + 次日派单 + 演进报告
/root/apps/fuxi/scripts/fuxi-ops.sh run-daily --date 2026-12-26

# 7. 12/12 硬门禁验收通过后发布到 ShowMe 外部扫描目录
/root/apps/fuxi/scripts/fuxi-ops.sh publish --date 2026-12-26
```

### 退出码约定（Muse 据此自动判断动作）

| 退出码 | 状态 | Muse 动作 |
| :---: | :--- | :--- |
| `0` | `OK` / `DRY_RUN_OK` / `SMOKE_BROWSER_OK` | 正常继续 |
| `2` | `AUTH_MISSING` / `AUTH_EXPIRED` | **立即停止重试**，提醒人工在本机执行一次 `npm run huitun:auth-export && npm run huitun:auth-push` |
| `3` | `CAPTCHA_REQUIRED` | **立即停止重试**，提醒人工完成滑块/验证码后重新导出登录态 |
| `4` | `NETWORK_ERROR` / 缺目录 | 检查网络或对应 `data/inbox/<date>/` |
| `5` | `NEEDS_CALIBRATION` | 灰豚接口尚未完成首次标定：先跑 `probe-xhr` 并填好 `endpoints-config.json`（`calibrated: true`） |
| `6` | `LOCK_BUSY` | 已有采集进程在运行，跳过本次勿并发启动 |

---

## 三、Muse \$20 额度保护与红线

1. **禁止用 Muse GUI/LLM 逐条点击灰豚网页**——全部灰豚动作走云端 `fuxi-ops.sh`。
2. **禁止在火山云服务器 IP 上直爬小红书**（机房 IP 会秒触发风控）；小红书直链仅在定题后，由 Muse 本地/住宅网执行 **≤ 8–10 篇/天 P0 原帖轻补**。
3. **禁止随意调用付费第三方爬虫**：`dispatch/<date>/vendor-t1-urls.csv` 默认 **0 条**；除非人工明确要求扩品类一次性建库，否则不要开批量付费单。
4. **禁止输出或提交**：SSH 私钥、`.secrets/huitun-storage-state.json` 内容、`JUSTONEAPI_TOKEN`。

---

## 四、首次上线 4 步点火清单

1. **【人工在本机 Mac 执行一次，约 10 秒】导出并上传灰豚登录态**：
   ```bash
   cd /Users/kun/antigravity/fuxi
   npm run huitun:auth-export   # 弹出浏览器登录灰豚工作台后按回车
   npm run huitun:auth-push     # 自动 scp 到 volc-server (chmod 600) 并做云端 health 校验
   ```
   *(若本机已有 Playwright/浏览器导出的 Cookie JSON，可改为：`npm run huitun:auth-export -- --from-file /path/to/cookies.json && npm run huitun:auth-push`)*
2. **【Muse 或人工】确认云端健康检查返回 `exit 0`**：
   ```bash
   ssh volc-server "/root/apps/fuxi/scripts/fuxi-ops.sh health"
   ```
3. **【Muse 或人工】首次标定灰豚真实 XHR 接口**：
   - 运行 `npm run huitun:probe-xhr -- --headed --wait 30`（或云端 `fuxi-ops.sh probe-xhr --url ...`），依次打开热词榜、低粉爆文榜、笔记搜索、评论分析、SKU 搜索、达人详情。
   - 根据生成的 `data/harvester/discovered-endpoints.json` 填写 `data/harvester/endpoints-config.json` 中 6 个槽位（`hotwords_board` / `viral_lowfan_slice` / `search_probe` / `comment_analysis` / `competitor_profile` / `sku_search`）并将 `"calibrated": true` 同步至云端。
4. **【试跑验证】跑一小批确认落盘成功**：
   ```bash
   ssh volc-server "/root/apps/fuxi/scripts/fuxi-ops.sh harvest morning --date 2026-12-26 --limit 5"
   ```
   之后 `cron` 会自动在每天 `00:30` / `07:00` / `07:40` 无人值守连轴转。

---

## 五、今日（`2026-12-26`）立刻交给 Muse 的任务清单

1. **巡检云端部署状态**：跑一次 `ssh volc-server "/root/apps/fuxi/scripts/fuxi-ops.sh status"`，确认环境就绪（若 `AUTH_STATE=MISSING` 提醒人工完成上面第 1 步）。
2. **【高优先】补齐 3 位内测博主主页建档与核验**（详单见 `/root/apps/fuxi/dispatch/2026-12-26/muse-huitun-order.md`）：
   - `梨的护肤日常`（`c-ob-1798010707533-733921f1`）：核验 `xhsUserId` 防同名误配
   - `静静`（`c-ob-1798027708489-98417ec6`）：补全量历史笔记 + 实时粉丝数 + `xhsUserId`
   - `陆恒`（`c-ob-1798111776665-b61ffee2`）：补全量历史笔记 + 实时粉丝数 + `xhsUserId`（**严禁未核验就等同于 `美妆圈陆恒`**）
3. **【可选轻补，≤8 篇，仅住宅网】**：对照 `/root/apps/fuxi/dispatch/2026-12-26/muse-huitun-order.json` 的 `residentialXhsP0Queue`，仅对今日确实要翻拍的 P0 原帖补 Top 热评与封面构图。
4. **数据回传规范**：
   - 如 Muse 补到了任何 `01`–`04` 原始数据，保存为 `/root/apps/fuxi/data/harvester/raw/<YYYY-MM-DD>/01_*.json`、`02_*.json`、`03_*.json`、`04_*.json`（或 `.jsonl`），字段名对齐 `/root/apps/fuxi/templates/01..04_*.csv` 表头。
   - 执行 `/root/apps/fuxi/scripts/fuxi-ops.sh ingest --date <YYYY-MM-DD>` 自动合并去重入库（**绝不把 `verified_real` SKU 降级覆盖为 `generic_pending`**）。
   - 执行 `/root/apps/fuxi/scripts/fuxi-ops.sh run-daily --date <YYYY-MM-DD>` 完成硬验收与次日派单。
