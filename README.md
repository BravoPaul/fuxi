# 伏羲（`fuxi`）小红书选题大脑与总指挥系统

无前端、协议驱动、结果优先、可持续自演进的小红书选题大脑与总指挥系统。与 ShowMe 历史后台彻底解耦，MVP 聚焦**护肤图文纯自然流起号测试**，底层内核与垂类/形态插件解耦以支持未来扩展其他赛道与视频形态。

## 核心架构

- `verticals/skincare-image-text/`：护肤图文垂类插件包（`B1–B6` 原型、`T1–T9` 模板字典、甜区曲线、噪词与别名词典、只读迁入基座）
- `templates/`：v2.1 标准采集模板（UTF-8 BOM Excel 友好 CSV）
- `src/lib/`：CSV 读写、统计指标（`SLR / WCM / PCQI / Spearman`）、中文文本相似度与关键词归一化
- `src/schemas/`：博主记忆档案、`Topic Brief Contract`、反馈台账 Schema 校验器
- `src/bridges/`：只读基座导入、一次性只读 ShowMe 亚优导入、`justoneapi` 应急实时查数客户端
- `src/qa/`：5 表收件箱硬验收与隔离闸门（`inbox-auditor.mjs`）+ 12 道输出硬 QA 门禁（`brief-validator.mjs`）
- `src/engine/`：博主长期记忆引擎、`TPS v2.1` 评分与 60 词双集零泄露校准、动态机会池匹配器
- `src/synthesis/`：可插拔 LLM API 选题合成器（与总指挥亲审模式共用同一份 JSON Schema）
- `src/render/`：输出组长审核总览、分博主专属选题卡、每日 Excel 总矩阵（`00-全部选题一屏总矩阵-<date>.xlsx`）及下游机读 `JSON / CSV`
- `src/commander/`：自动生成下一日 Muse Agent 灰豚/链接派单书与第三方 T+1 URL 清单
- `src/evolution/`：反馈录入（硬约束 vs 待验主观假设分离）与客观指标驱动的权重演进

## 常用 CLI 命令

```bash
# 1. 只读迁入 xiujian 历史基座与 sim30-run2 实采收件箱
npm run fuxi:import-baseline

# 2. 一次性只读拉取线上 ShowMe 亚优内测博主档案与历史笔记
npm run fuxi:init-showme

# 3. 收件箱 5 表硬验收与脏数据隔离
npm run fuxi:audit-inbox -- --date 2026-12-25

# 4. 刷新博主记忆 + TPS v2.1 60词双集无泄露校准 + 生成每人专属机会包
npm run fuxi:plan-pool -- --date 2026-12-25

# 5. 12 道硬 QA 门禁验收并渲染 outbox/<date>/ 审阅目录（含自动生成 00-全部选题一屏总矩阵-<date>.xlsx）
npm run fuxi:validate-outbox -- --date 2026-12-25

# 6. 生成次日 Muse Agent 派单书与第三方 T+1 URL 订单
npm run fuxi:dispatch -- --date 2026-12-26

# 7. 录入反馈/上线数据 & 运行策略自演进
npm run fuxi:feedback -- --help
npm run fuxi:evolve -- --date 2026-12-25

# 8. 运行自动化测试
npm test
```

## 文档

- [伏羲总指挥运行手册 v1.0](docs/fuxi-command-playbook.md)
- [Topic Brief Contract 上下游边界协议](docs/topic-brief-contract.md)
