# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：确定性兜底基线 vs Arm A（旗舰主理版）vs Arm B（DeepSeek V4 Pro 自动版）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以 DeepSeek 控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 耗时。

## 一、量化总分卡

| 指标维度 | Arm B v1 · 修上下文前 DeepSeek | Arm A · 旗舰主理版 | Arm B v2 · 修上下文后 DeepSeek |
| :--- | :---: | :---: | :---: |
| 运行模式 / 尝试次数 | `llm+auto_repair` / 4次 *(autoRepaired)* | `commander_flagship_v2` / 1次 | `llm` / 7次 |
| 12 道 QA 门禁 | **12/12** | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（陆恒酸 / 梨夏 / 未转译素人 / 噪声痛点 / 价格带错配） | 0 / 0 / 0 / 0 / 2 | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 5 / 0 | 10 / 5 / 0 | 10 / 4 / 1 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **15/15** / 15 | **15/15** / 15 | **14/15** / 14 |
| PK 类题配副 SKU 比例 | 8/8 (100%) | 8/8 (100%) | 2/2 (100%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 1.67 / 10/15 | 2.73 / 14/15 | 2.27 / 15/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 6 / 11/15 | 7 / 12/15 | 8 / 14/15 |
| 皮肤覆盖（已用 / 可用） | 6/7 (86%) | 7/7 (100%) | 7/7 (100%) |
| 模板数 / mix_bucket 数 | 7 / 6 | 9 / 5 | 9 / 5 |
| 平均/最大标题字数 / ≤20字率 | 13.1 / 16 / 100% | 16.7 / 20 / 100% | 13.3 / 17 / 100% |
| 机械拼接/残缺缺陷数 | **0** | **0** | **0** |
| 封面大字 6–12 字命中 / 素人转译标记 | 14/15 / 2 | 15/15 / 2 | 15/15 / 3 |
| VBS v3.0 均值（区间） | **85.3** (80–93) | **91** (87–96) | **89.4** (86–94) |
| 优先级分布 (`P0/P1/P2`) | 15 / 0 / 0 | 12 / 3 / 0 | 15 / 0 / 0 |
| 模型 / 耗时 | `deepseek-v4-pro` / 1134.0s | `-` / — | `deepseek-v4-pro` / 1568.2s |
| Token 消耗（入 / 出 / 思考 / 缓存 / 总） | 55440 / 66529 / 39884 / 36480 / **121969** | — | 117571 / 113274 / 88341 / 56064 / **230845** |

## 二、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.381（共享 8 个：`anessa_gold_milk`、`uface_tranexamic_3`、`cetaphil_cream_tub`、`hfp_lactobionic_water`、`lrp_duo_plus`、`hr_white_bandage`、`proya_source_power`、`freeplus_cleanser`）
- **爆文/对标信号重合度（Jaccard）**：0.5（共享 8 个：`EV-02-003`、`EV-02-010`、`EV-02-009`、`EV-03-017`、`EV-02-002`、`EV-03-018`、`EV-02-007`、`EV-03-020`）

## 三、逐博主 15 条题面并排对比（Arm A · 旗舰主理版 vs Arm B v2 · 修上下文后 DeepSeek）

| 博主 | # | Arm A · 旗舰主理版 | Arm B v2 · 修上下文后 DeepSeek |
| :--- | :---: | :--- | :--- |
| 成分党馒馒子 | 1 | **防晒放一年真会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 96 | **干皮用油越用越干？林清轩真相**<br>封面「干皮用油别乱涂」· `zhishi_black_banner` · `T2` · `linqingxuan_camellia_oil` · VBS 88 |
| 成分党馒馒子 | 2 | **优斐斯传明酸3%和5%千万别买反！**<br>封面「优斐斯3%还是5%？」· `zhishi_black_banner` · `T2` · `uface_tranexamic_3` · VBS 88 | **双萃混油能用吗？先看乳化用量**<br>封面「双萃油皮真不能用？」· `zhenhuan_memo_cover` · `T6` · `clarins_double_serum` · VBS 86 |
| 成分党馒馒子 | 3 | **VC精华涂完反而更黄？原因在这！**<br>封面「VC越涂越黄真相」· `zhishi_black_banner` · `T6` · `galenic_vc_serum` · VBS 87 | **防晒放一年真会致癌？拆奥克立林**<br>封面「隔年防晒会致癌？」· `zhishi_black_banner` · `V2` · `anessa_gold_milk` · VBS 94 |
| 可可爱护肤（成分党版） | 1 | **秋冬嘴唇莫名起皮像唇炎？先查牙膏**<br>封面「嘴唇越涂越干真相」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 95 `[转译]` | **至本洁面全网最真实拔草？干皮别盲入**<br>封面「至本洁面拔草？」· `zhenhuan_memo_cover` · `T6` · `zhiben_cleanser` · VBS 87 |
| 可可爱护肤（成分党版） | 2 | **抛弃大牌！百元过日子护肤尽头清单**<br>封面「百元过日子护肤」· `zhenhuan_memo_cover` · `T3` · `cetaphil_cream_tub` · VBS 90 | **大宝SOD蜜从小涂错？难怪没效果**<br>封面「大宝涂错了几十年？」· `zhishi_black_banner` · `T7` · `dabao_sod` · VBS 90 `[转译]` |
| 可可爱护肤（成分党版） | 3 | **敏肌温和刷酸怎么选？杏仁酸浓度表**<br>封面「敏肌刷酸选几%？」· `zhishi_black_banner` · `T5` · `drwu_mandelic_8` · VBS 88 | **脂皮求屏障霜？大白罐先排查这3点**<br>封面「脂皮还敢乱涂霜？」· `zhenhuan_memo_cover` · `V2` · `cetaphil_cream_tub` · VBS 92 `[转译]` |
| 梨的护肤日常 | 1 | **姜乘澜去黑头真有用？油皮实测跟练**<br>封面「姜乘澜去黑头实测」· `real_photo_zero_text` · `T9` · `zhuben_cleansing_oil` · VBS 95 | **果酸水去黑头，这3步别乱来**<br>封面「果酸水去黑头翻车？」· `light_solid_large_bottles` · `T6` · `hfp_lactobionic_water` · VBS 91 |
| 梨的护肤日常 | 2 | **果酸水去黑头越用越黏？油皮说实话**<br>封面「果酸水去黑头避坑」· `light_solid_large_bottles` · `T6` · `hfp_lactobionic_water` · VBS 90 | **祛痘膏点涂刺痛？范围别乱来**<br>封面「点涂祛痘刺痛？」· `real_photo_zero_text` · `T4` · `lrp_duo_plus` · VBS 94 |
| 梨的护肤日常 | 3 | **原来自己涂祛痘膏的习惯全是错的！**<br>封面「祛痘膏你一直涂错了」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 91 | **原来祛痘膏一直涂错了？**<br>封面「祛痘膏点涂错了？」· `minimal_white_table` · `V1` · `general` · VBS 90 |
| 静静 | 1 | **修丽可色修 vs 穷姐夫油橄榄怎么选**<br>封面「色修vs油橄榄」· `ep_red_top_compare` · `T7` · `skinceuticals_phyto` · VBS 92 | **传明酸3%和5%怎么选？**<br>封面「传明酸选错浓度？」· `ep_red_top_compare` · `T7` · `uface_tranexamic_3` · VBS 88 |
| 静静 | 2 | **一分钟搞懂适乐肤怎么选！（无广）**<br>封面「适乐肤全线怎么选」· `zhenhuan_memo_cover` · `T5` · `cerave_lotion` · VBS 91 | **白绷带新旧版差在哪？**<br>封面「白绷带新版避雷」· `zhenhuan_memo_cover` · `T2` · `hr_white_bandage` · VBS 91 |
| 静静 | 3 | **白绷带跟妆总搓泥？5个高频Q&A**<br>封面「白绷带真不值得买？」· `bige_qa_cover` · `T8` · `hr_white_bandage` · VBS 89 | **白泥跟练前先看这3点**<br>封面「白泥跟练翻车了？」· `bige_qa_cover` · `T9` · `kiehls_rare_earth_mask` · VBS 86 |
| 陆恒 | 1 | **脂皮求修护面霜？这2类千万别乱涂**<br>封面「脂皮修护霜别乱买」· `light_solid_large_bottles` · `T8` · `curel_moisture_cream` · VBS 94 `[转译]` | **玉泽屏障霜三问：脂皮能用吗**<br>封面「玉泽屏障霜三问」· `light_solid_large_bottles` · `T8` · `dr_yu_barrier_cream` · VBS 88 |
| 陆恒 | 2 | **脂皮秋冬千万别碰的精华！避雷清单**<br>封面「脂皮精华避雷清单」· `minimal_white_table` · `T3` · `proya_source_power` · VBS 92 | **芙丽芳丝洁面到底选哪版？**<br>封面「温和洁面避坑」· `real_photo_zero_text` · `V2` · `freeplus_cleanser` · VBS 86 |
| 陆恒 | 3 | **芙丽芳丝新版变涩辣眼？老粉说实话**<br>封面「敏肌洁面别乱换」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 87 | **脂皮修护精华别乱入！先看3点**<br>封面「脂皮精华避雷」· `minimal_white_table` · `T3` · `proya_source_power` · VBS 90 `[转译]` |

