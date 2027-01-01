# `collectors/` — 本机 Mac 双轮采集与干货导入层（契约解耦）

> **硬解耦铁律**：本目录下所有脚本**严禁 `import` `src/engine/*` 或 `src/synthesis/*`**，仅通过标准化 JSON 资产文件（`angle-bank.json`、`dry-goods-gaps.json`、`data/signals/<date>/*.json`、`data/reference/inci-index.json`）与云端 `volc-server` 通信。  
> **单一写主权铁律**：本机 `collectors/` 是 `angle-bank.json` 与 `data/signals/` 的唯一写入方；**严禁向云端覆盖推送 `sku-master.json`、`.env`、`.secrets/` 或 `cookies.json`**。

## 常用工作流

### 1. 本机干货导入（公众号历史爆款 / Markdown / TXT / JSON）
把你在本机获取的干货文章放到 `collectors/inbox/`，执行：
```bash
node collectors/import-dry-goods.mjs --dry-run   # 先预览拆解结果
node collectors/import-dry-goods.mjs             # 校验并写入 data/catalog/angle-bank.json (status: verified)
```
支持输入格式：
- `.json`：单条或数组（含 `title`, `author`, `proven_metric`, `url`, `core_thesis`, `logic_pillars`, `reader_questions` 或 `content`）
- `.md` / `.txt`：自动读取标题、元信息头（可选 YAML/KV 行）、核心观点与问句，**只入库逻辑骨架，绝不保存原文**。

### 2. T+1 反向补采（读取云端 Top 3–5 缺口词）
```bash
node collectors/reverse-harvest.mjs --date 2027-01-01          # 从 volc-server 拉取 dry-goods-gaps.json
node collectors/reverse-harvest.mjs --gaps /path/to/gaps.json  # 或读取本地缺口单
```
- 仅处理 Top 3–5 个缺口词（保护小号与本机资源）。
- 真空新词（如全网仅极少结果）不强抓低质帖，直接记录跳过建议。

### 3. 周度正向囤库 & 候选 Top 5 点检（含评论同 IP 预警）
```bash
node collectors/evergreen-sweep.mjs --date 2027-01-01 --dry-run
```

### 4. 安全单向推回火山云
```bash
node collectors/push-assets.mjs --date 2027-01-01 --dry-run
node collectors/push-assets.mjs --date 2027-01-01
```
白名单范围（硬锁定）：
- `data/catalog/angle-bank.json`
- `data/signals/<date>/`
- `data/signals/latest/`
- `data/reference/inci-index.json`
