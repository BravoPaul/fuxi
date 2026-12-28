# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：确定性兜底基线 vs Arm A（旗舰主理版）vs Arm B（DeepSeek V4 Pro 自动版）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以 DeepSeek 控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 耗时。

## 一、量化总分卡

| 指标维度 | Arm B v2 · 串行版 (26m) | Arm A · 旗舰主理版 | Arm B v3 · 5人并发生产版 |
| :--- | :---: | :---: | :---: |
| 运行模式 / 尝试次数 | `llm` / 7次 | `commander_flagship_v2` / 1次 | `llm` / 5次 |
| 12 道 QA 门禁 | **12/12** | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（陆恒酸 / 梨夏 / 未转译素人 / 噪声痛点 / 价格带错配） | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 4 / 1 | 10 / 5 / 0 | 10 / 5 / 0 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **14/15** / 14 | **15/15** / 15 | **15/15** / 15 |
| PK 类题配副 SKU 比例 | 2/2 (100%) | 8/8 (100%) | 5/6 (83%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 2.27 / 15/15 | 2.73 / 14/15 | 2.27 / 15/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 8 / 14/15 | 7 / 12/15 | 5 / 13/15 |
| 皮肤覆盖（已用 / 可用） | 7/7 (100%) | 7/7 (100%) | 7/7 (100%) |
| 模板数 / mix_bucket 数 | 9 / 5 | 9 / 5 | 7 / 6 |
| 平均/最大标题字数 / ≤20字率 | 13.3 / 17 / 100% | 16.7 / 20 / 100% | 11.1 / 17 / 100% |
| 机械拼接/残缺缺陷数 | **0** | **0** | **0** |
| 封面大字 6–12 字命中 / 素人转译标记 | 15/15 / 3 | 15/15 / 2 | 15/15 / 1 |
| VBS v3.0 均值（区间） | **89.4** (86–94) | **91** (87–96) | **89.3** (85–94) |
| 优先级分布 (`P0/P1/P2`) | 15 / 0 / 0 | 12 / 3 / 0 | 15 / 0 / 0 |
| 模型 / 耗时 | `deepseek-v4-pro` / 1568.2s | `-` / — | `deepseek-v4-pro` / 288.0s |
| Token 消耗（入 / 出 / 思考 / 缓存 / 总） | 117571 / 113274 / 88341 / 56064 / **230845** | — | 84048 / 83603 / 66224 / 2048 / **167651** |

## 二、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.304（共享 7 个：`anessa_gold_milk`、`uface_tranexamic_3`、`haa_lip_balm`、`cetaphil_cream_tub`、`hfp_lactobionic_water`、`lrp_duo_plus`、`freeplus_cleanser`）
- **爆文/对标信号重合度（Jaccard）**：0.385（共享 5 个：`EV-02-003`、`EV-02-001`、`EV-02-009`、`EV-03-017`、`EV-02-007`）

## 三、逐博主 15 条题面并排对比（Arm A · 旗舰主理版 vs Arm B v3 · 5人并发生产版）

| 博主 | # | Arm A · 旗舰主理版 | Arm B v3 · 5人并发生产版 |
| :--- | :---: | :--- | :--- |
| 成分党馒馒子 | 1 | **防晒放一年真会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 96 | **林清轩油闷痘？**<br>封面「山茶花油闷痘？」· `zhenhuan_memo_cover` · `T2` · `linqingxuan_camellia_oil` · VBS 87 |
| 成分党馒馒子 | 2 | **优斐斯传明酸3%和5%千万别买反！**<br>封面「优斐斯3%还是5%？」· `zhishi_black_banner` · `T2` · `uface_tranexamic_3` · VBS 88 | **修丽可CE配黑绷带？**<br>封面「修丽可CE配黑绷带？」· `zhishi_black_banner` · `T2` · `hr_black_bandage` · VBS 85 |
| 成分党馒馒子 | 3 | **VC精华涂完反而更黄？原因在这！**<br>封面「VC越涂越黄真相」· `zhishi_black_banner` · `T6` · `galenic_vc_serum` · VBS 87 | **防晒放一年真致癌？**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 94 |
| 可可爱护肤（成分党版） | 1 | **秋冬嘴唇莫名起皮像唇炎？先查牙膏**<br>封面「嘴唇越涂越干真相」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 95 `[转译]` | **适乐肤C乳vs大白罐**<br>封面「适乐肤C乳vs大白罐」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 88 |
| 可可爱护肤（成分党版） | 2 | **抛弃大牌！百元过日子护肤尽头清单**<br>封面「百元过日子护肤」· `zhenhuan_memo_cover` · `T3` · `cetaphil_cream_tub` · VBS 90 | **干皮秋冬卡粉先别急买油**<br>封面「干皮秋冬用油？」· `zhenhuan_memo_cover` · `T2` · `torriden_dive_in_serum` · VBS 86 |
| 可可爱护肤（成分党版） | 3 | **敏肌温和刷酸怎么选？杏仁酸浓度表**<br>封面「敏肌刷酸选几%？」· `zhishi_black_banner` · `T5` · `drwu_mandelic_8` · VBS 88 | **秋冬嘴巴起皮别撕**<br>封面「秋冬嘴巴这样是为啥」· `zhishi_black_banner` · `V1` · `haa_lip_balm` · VBS 93 `[转译]` |
| 梨的护肤日常 | 1 | **姜乘澜去黑头真有用？油皮实测跟练**<br>封面「姜乘澜去黑头实测」· `real_photo_zero_text` · `T9` · `zhuben_cleansing_oil` · VBS 95 | **果酸水去闭口，HFP新版偏黏？**<br>封面「果酸水去闭口？」· `light_solid_large_bottles` · `T2` · `hfp_lactobionic_water` · VBS 92 |
| 梨的护肤日常 | 2 | **果酸水去黑头越用越黏？油皮说实话**<br>封面「果酸水去黑头避坑」· `light_solid_large_bottles` · `T6` · `hfp_lactobionic_water` · VBS 90 | **DUO+M点涂范围，涂错刺痛留黑印**<br>封面「痘肌祛痘膏点涂？」· `real_photo_zero_text` · `T9` · `lrp_duo_plus` · VBS 90 |
| 梨的护肤日常 | 3 | **原来自己涂祛痘膏的习惯全是错的！**<br>封面「祛痘膏你一直涂错了」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 91 | **白泥刮黑头总翻车？先热敷？**<br>封面「白泥刮黑头翻车？」· `minimal_white_table` · `V1` · `kiehls_rare_earth_mask` · VBS 94 |
| 静静 | 1 | **修丽可色修 vs 穷姐夫油橄榄怎么选**<br>封面「色修vs油橄榄」· `ep_red_top_compare` · `T7` · `skinceuticals_phyto` · VBS 92 | **色修退红还是小棕瓶？**<br>封面「色修VS小棕瓶」· `ep_red_top_compare` · `T7` · `el_anr_serum` · VBS 89 |
| 静静 | 2 | **一分钟搞懂适乐肤怎么选！（无广）**<br>封面「适乐肤全线怎么选」· `zhenhuan_memo_cover` · `T5` · `cerave_lotion` · VBS 91 | **超红瓶和黑绷带差在哪**<br>封面「贵妇面霜智商税？」· `zhenhuan_memo_cover` · `T2` · `olay_super_red_cream` · VBS 86 |
| 静静 | 3 | **白绷带跟妆总搓泥？5个高频Q&A**<br>封面「白绷带真不值得买？」· `bige_qa_cover` · `T8` · `hr_white_bandage` · VBS 89 | **传明酸精华真能温和白？**<br>封面「十年美白避坑」· `bige_qa_cover` · `T8` · `uface_tranexamic_3` · VBS 87 |
| 陆恒 | 1 | **脂皮求修护面霜？这2类千万别乱涂**<br>封面「脂皮修护霜别乱买」· `light_solid_large_bottles` · `T8` · `curel_moisture_cream` · VBS 94 `[转译]` | **混油皮双萃小黑瓶怎么选**<br>封面「双萃混油真会黄？」· `light_solid_large_bottles` · `T7` · `clarins_double_serum` · VBS 89 |
| 陆恒 | 2 | **脂皮秋冬千万别碰的精华！避雷清单**<br>封面「脂皮精华避雷清单」· `minimal_white_table` · `T3` · `proya_source_power` · VBS 92 | **芙丽芳丝洗面奶要停产了吗**<br>封面「洗面奶突然变涩？」· `minimal_white_table` · `T6` · `freeplus_cleanser` · VBS 88 |
| 陆恒 | 3 | **芙丽芳丝新版变涩辣眼？老粉说实话**<br>封面「敏肌洁面别乱换」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 87 | **脂皮屏障霜怎么选不踩雷**<br>封面「脂皮求霜别乱涂」· `real_photo_zero_text` · `T8` · `dr_yu_barrier_cream` · VBS 92 |

