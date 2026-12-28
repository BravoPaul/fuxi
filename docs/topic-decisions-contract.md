# 伏羲 ↔ ShowMe 选题决策快照契约（`topic-decisions.json`）

> 本文档定义 ShowMe 向伏羲单向提供的**只读选题采纳/否决事实快照**格式，供另一会话在 `showme` 侧独立实现；在文件未生成期间，`fuxi` 会优雅降级为仅启用「昨日 `outbox/<T-1>` 同博主短冷却」。

## 文件路径与覆盖规则

- **默认读取路径**：`/Users/kun/antigravity/showme/server/data/shared/topic-decisions.json`（与 `account-profiles.json` 同目录）
- **环境变量覆盖**：`FUXI_TOPIC_DECISIONS_PATH`
- **CLI 覆盖**：`--decisions <path>`
- **建议保留窗口**：仅导出最近 **30 天**的记录（单文件 `< 50 KB`），在 `approve`、`rate`、`ad-review`、`external-sync` 后原子覆盖写入。

## JSON 结构

```json
{
  "schema_version": "1.0.0",
  "exported_at": "2026-12-28T08:30:00.000Z",
  "source": "showme",
  "decisions": [
    {
      "topic_id": "FX-20261227-B01-01",
      "blogger_id": "c-ob-1797862535617-00ebfd6a",
      "date": "2026-12-27",
      "primary_sku_id": "anessa_gold_milk",
      "title": "防晒放一年真致癌？3步自检清单直接抄",
      "hook_ev_id": "EV-02-004",
      "status": "selected",
      "reason": "运营3选1采纳"
    },
    {
      "topic_id": "FX-20261227-B02-03",
      "blogger_id": "c-ob-1797865108529-4967bebe",
      "date": "2026-12-27",
      "primary_sku_id": "fuerjia_white_mask",
      "title": "原来刷酸后敷白膜的习惯全是错的！",
      "hook_ev_id": "EV-02-002",
      "status": "archived",
      "reason": "灰区广告人工剔除"
    }
  ]
}
```

## 字段与冷却语义

| `status` 取值 | 伏羲侧冷却规则（仅针对同一 `blogger_id`） |
| :--- | :--- |
| `selected` / `approved` / `published` | 同博主 `primary_sku_id` 或相同标题 **14 天硬冷却** |
| `archived` / `rejected` / `fail` / `excluded` | 同博主 `primary_sku_id` 或同 `hook_ev_id` **7 天静默** |
| `candidate`（未选择 / 未处理） | **不在此处长锁**；伏羲仅对昨日（`T-1`）`outbox` 做 **1 天短冷却**，前天（`T-2`）自动解禁继续唯爆竞选 |
