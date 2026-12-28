# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：确定性兜底基线 vs Arm A（旗舰主理版）vs Arm B（DeepSeek V4 Pro 自动版）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以 DeepSeek 控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 耗时。

## 一、量化总分卡

| 指标维度 | Det · 确定性兜底基线 | Arm A · 旗舰主理版 (Option A) | Arm B · DeepSeek V4 Pro 自动版 |
| :--- | :---: | :---: | :---: |
| 运行模式 / 尝试次数 | `deterministic` / 1次 | `commander_flagship_v2` / 1次 | `llm+auto_repair` / 4次 *(autoRepaired)* |
| 12 道 QA 门禁 | **12/12** | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（陆恒酸 / 梨夏 / 未转译素人 / 噪声痛点） | 0 / 0 / 0 / 2 | 0 / 0 / 0 / 0 | 1 / 0 / 0 / 0 |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 5 / 0 | 10 / 5 / 0 | 10 / 5 / 0 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **8/15** / 8 | **15/15** / 15 | **15/15** / 15 |
| PK 类题配副 SKU 比例 | 5/7 (71%) | 8/8 (100%) | 8/8 (100%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 1.27 / 3/15 | 2.73 / 14/15 | 1.67 / 10/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 4 / 10/15 | 7 / 12/15 | 6 / 11/15 |
| 皮肤覆盖（已用 / 可用） | 6/7 (86%) | 7/7 (100%) | 6/7 (86%) |
| 模板数 / mix_bucket 数 | 6 / 4 | 9 / 5 | 7 / 6 |
| 平均/最大标题字数 / ≤20字率 | 15.6 / 20 / 100% | 16.7 / 20 / 100% | 13.1 / 16 / 100% |
| 机械拼接/残缺缺陷数 | **11** | **0** | **0** |
| 封面大字 6–12 字命中 / 素人转译标记 | 15/15 / 2 | 15/15 / 2 | 14/15 / 2 |
| VBS v3.0 均值（区间） | **86.5** (80–93) | **91** (87–96) | **85.3** (80–93) |
| 优先级分布 (`P0/P1/P2`) | 15 / 0 / 0 | 12 / 3 / 0 | 15 / 0 / 0 |
| 模型 / 耗时 | `-` / — | `-` / — | `deepseek-v4-pro` / 1134.0s |
| Token 消耗（入 / 出 / 思考 / 总） | — | — | 55440 / 66529 / 39884 / **121969** |

## 二、机械缺陷/残缺抽样

- **Det · 确定性兜底基线**（11 处）：`FX-20261227-B01-01:澳洲丨防晒放一年怎么选不踩雷`、`FX-20261227-B01-01:秋冬澳洲丨防晒放一年避坑清单`、`FX-20261227-B01-01:别瞎叠！澳洲丨防晒放一年心得`、`FX-20261227-B01-01:澳洲丨防晒放一年避坑`、`FX-20261227-B01-01:护肤组合方案`、`FX-20261227-B02-01:护肤组合方案`、`FX-20261227-B02-03:护肤组合方案`、`FX-20261227-B03-01:护肤组合方案`

## 三、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.429（共享 9 个：`anessa_gold_milk`、`uface_tranexamic_3`、`haa_lip_balm`、`hfp_lactobionic_water`、`skinceuticals_phyto`、`cerave_lotion`、`curel_moisture_cream`、`proya_source_power`、`freeplus_cleanser`）
- **爆文/对标信号重合度（Jaccard）**：0.727（共享 8 个：`EV-02-003`、`EV-02-001`、`EV-02-010`、`EV-02-009`、`EV-02-002`、`EV-03-018`、`EV-02-007`、`EV-03-020`）

## 四、逐博主 15 条题面并排对比（Arm A · 旗舰主理版 (Option A) vs Arm B · DeepSeek V4 Pro 自动版）

| 博主 | # | Arm A · 旗舰主理版 (Option A) | Arm B · DeepSeek V4 Pro 自动版 |
| :--- | :---: | :--- | :--- |
| 成分党馒馒子 | 1 | **防晒放一年真会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 96 | **万紫千红新版变油？先看这3点**<br>封面「新版变油还闷痘？」· `zhishi_black_banner` · `T7` · `wanziquanhong_cream` · VBS 83 |
| 成分党馒馒子 | 2 | **优斐斯传明酸3%和5%千万别买反！**<br>封面「优斐斯3%还是5%？」· `zhishi_black_banner` · `T2` · `uface_tranexamic_3` · VBS 88 | **HFP果酸水新版变黏？真相**<br>封面「新版变黏去闭口无效？」· `zhishi_black_banner` · `T7` · `hfp_lactobionic_water` · VBS 84 |
| 成分党馒馒子 | 3 | **VC精华涂完反而更黄？原因在这！**<br>封面「VC越涂越黄真相」· `zhishi_black_banner` · `T6` · `galenic_vc_serum` · VBS 87 | **秋冬嘴角干裂？查这3个原因**<br>封面「嘴角干裂别只怪唇膏」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 93 `[转译]` |
| 可可爱护肤（成分党版） | 1 | **秋冬嘴唇莫名起皮像唇炎？先查牙膏**<br>封面「嘴唇越涂越干真相」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 95 `[转译]` | **林清轩山茶花油升级变稀？**<br>封面「升级版变稀还闷痘？」· `zhishi_black_banner` · `T7` · `linqingxuan_camellia_oil` · VBS 85 |
| 可可爱护肤（成分党版） | 2 | **抛弃大牌！百元过日子护肤尽头清单**<br>封面「百元过日子护肤」· `zhenhuan_memo_cover` · `T3` · `cetaphil_cream_tub` · VBS 90 | **芙丽芳丝新版涩感？真假辨别**<br>封面「新版涩感假货疑云」· `zhishi_black_banner` · `T6` · `freeplus_cleanser` · VBS 83 |
| 可可爱护肤（成分党版） | 3 | **敏肌温和刷酸怎么选？杏仁酸浓度表**<br>封面「敏肌刷酸选几%？」· `zhishi_black_banner` · `T5` · `drwu_mandelic_8` · VBS 88 | **防晒放一年真会致癌？**<br>封面「隔年防晒会致癌？」· `zhishi_black_banner` · `V2` · `anessa_gold_milk` · VBS 87 |
| 梨的护肤日常 | 1 | **姜乘澜去黑头真有用？油皮实测跟练**<br>封面「姜乘澜去黑头实测」· `real_photo_zero_text` · `T9` · `zhuben_cleansing_oil` · VBS 95 | **溪木源洁面刺痛？油痘肌先看这3点**<br>封面「山茶花洁面刺痛起疹？」· `real_photo_zero_text` · `T6` · `ximuyuan_camellia_cleanser` · VBS 81 |
| 梨的护肤日常 | 2 | **果酸水去黑头越用越黏？油皮说实话**<br>封面「果酸水去黑头避坑」· `light_solid_large_bottles` · `T6` · `hfp_lactobionic_water` · VBS 90 | **至本洁面油皮假滑？双瓶对比**<br>封面「至本洁面油皮洗不净？」· `light_solid_large_bottles` · `T7` · `zhiben_cleanser` · VBS 82 |
| 梨的护肤日常 | 3 | **原来自己涂祛痘膏的习惯全是错的！**<br>封面「祛痘膏你一直涂错了」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 91 | **脂皮别乱买修复霜！先看这3个雷**<br>封面「脂皮求修复霜？先排查这3点」· `minimal_white_table` · `T8` · `curel_moisture_cream` · VBS 90 `[转译]` |
| 静静 | 1 | **修丽可色修 vs 穷姐夫油橄榄怎么选**<br>封面「色修vs油橄榄」· `ep_red_top_compare` · `T7` · `skinceuticals_phyto` · VBS 92 | **优斐斯3%和5%区别？选错烂脸**<br>封面「3%和5%选错烂脸」· `ep_red_top_compare` · `T7` · `uface_tranexamic_3` · VBS 83 |
| 静静 | 2 | **一分钟搞懂适乐肤怎么选！（无广）**<br>封面「适乐肤全线怎么选」· `zhenhuan_memo_cover` · `T5` · `cerave_lotion` · VBS 91 | **色修退红真有用？还是心理安慰**<br>封面「退红是玄学还是真效」· `ep_red_top_compare` · `T6` · `skinceuticals_phyto` · VBS 89 |
| 静静 | 3 | **白绷带跟妆总搓泥？5个高频Q&A**<br>封面「白绷带真不值得买？」· `bige_qa_cover` · `T8` · `hr_white_bandage` · VBS 89 | **适乐肤20款怎么选？一张图**<br>封面「20款怎么选不踩雷」· `zhenhuan_memo_cover` · `T5` · `cerave_lotion` · VBS 86 |
| 陆恒 | 1 | **脂皮求修护面霜？这2类千万别乱涂**<br>封面「脂皮修护霜别乱买」· `light_solid_large_bottles` · `T8` · `curel_moisture_cream` · VBS 94 `[转译]` | **脂皮别乱用源力精华！先看这2点**<br>封面「源力精华脂皮慎用？」· `real_photo_zero_text` · `T3` · `proya_source_power` · VBS 80 |
| 陆恒 | 2 | **脂皮秋冬千万别碰的精华！避雷清单**<br>封面「脂皮精华避雷清单」· `minimal_white_table` · `T3` · `proya_source_power` · VBS 92 | **双萃油皮越用越黄？先看版本**<br>封面「双萃油皮越用越黄？」· `light_solid_large_bottles` · `T7` · `clarins_double_serum` · VBS 83 |
| 陆恒 | 3 | **芙丽芳丝新版变涩辣眼？老粉说实话**<br>封面「敏肌洁面别乱换」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 87 | **护手霜越涂越干？先改这3个习惯**<br>封面「护手霜越涂越干？停」· `minimal_white_table` · `V1` · `roopy_hand_cream` · VBS 90 |

