# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：v2·Gemini 4 Neon（解耦前） vs v3.0·Gemini 4 Neon（双脑解耦）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以各模型控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 缓存命中 / 总耗时。

## 一、量化总分卡

| 指标维度 | v2·Gemini 4 Neon（解耦前） | v3.0·Gemini 4 Neon（双脑解耦） |
| :--- | :---: | :---: |
| 运行模式 / 尝试次数 | `llm` / 9次 | `llm` / 5次 |
| 12 道 QA 门禁 | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（酸 / 夏 / 未转译 / 噪声 / 价格带 / 排版越权） | 0 / 0 / 0 / 0 / 0 / **0** | 0 / 0 / 0 / 0 / 0 / **0** |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 5 / 0 | 10 / 5 / 0 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **15/15** / 15 | **15/15** / 15 |
| 对比/PK 题配结构化副 SKU 比例 | 5/5 (100%) | 4/4 (100%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 2.73 / 14/15 | 2.6 / 15/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 6 / 13/15 | 7 / 14/15 |
| 三维多样性（形态 / 互动目标 / 流量桶） | 5 / 3 / 5 | 6 / 3 / 5 |
| 平均/最大标题字数 / ≤20字率 | 17.6 / 19 / 100% | 17.7 / 19 / 100% |
| 机械拼接/残缺缺陷数 | **0** | **0** |
| 核心钩子 6–12 字命中 / 无露脸转译标记 | 15/15 / 2 | 15/15 / 2 |
| VBS v3.0 均值（区间） | **90.8** (86–94) | **90.9** (86–95) |
| 优先级分布 (`P0/P1/P2`) | 11 / 4 / 0 | 10 / 5 / 0 |
| 模型 / 耗时 | `gemini-4-neon` / 247.0s | `gemini-4-neon` / 166.6s |
| Token 消耗（入 / 出 / 思考 / 缓存 / 总） | 58723 / 30638 / 5039 / 0 / **94400** | 32898 / 21252 / 3850 / 0 / **58000** |

## 二、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.667（共享 12 个：`anessa_gold_milk`、`linqingxuan_camellia_oil`、`haa_lip_balm`、`cetaphil_cream_tub`、`fuerjia_white_mask`、`kiehls_rare_earth_mask`、`hfp_lactobionic_water`、`galenic_vc_serum`、`el_revitalizing_cream`、`dr_yu_barrier_cream`、`clarins_double_serum`、`freeplus_cleanser`）
- **爆文/对标信号重合度（Jaccard）**：0.769（共享 10 个：`EV-02-003`、`EV-02-001`、`EV-03-018`、`EV-02-002`、`EV-02-009`、`EV-03-017`、`EV-02-008`、`EV-03-024`、`EV-02-007`、`EV-03-020`）

## 三、逐博主 15 条题面并排对比（v2·Gemini 4 Neon（解耦前） vs v3.0·Gemini 4 Neon（双脑解耦））

| 博主 | # | v2·Gemini 4 Neon（解耦前） | v3.0·Gemini 4 Neon（双脑解耦） |
| :--- | :---: | :--- | :--- |
| 成分党馒馒子 | 1 | **防晒放一年真会致癌？奥克立林真相**<br>钩子「隔年防晒真会致癌？」· `myth_bust_correction` · `comment_debate` · `anessa_gold_milk` · VBS 94 | **防晒放一年真致癌？3步自检清单直接抄**<br>钩子「防晒放一年真不能涂？」· `myth_bust_correction` · `comment_debate` · `anessa_gold_milk` · VBS 95 |
| 成分党馒馒子 | 2 | **林清轩山茶花油vs双萃！油痘别踩坑**<br>钩子「山茶花油越用越干？」· `dual_sku_pk` · `save_utility` · `linqingxuan_camellia_oil`(+1副) · VBS 88 | **林清轩山茶花油新旧版怎么选？避雷清单**<br>钩子「山茶花油变稀还值吗？」· `version_upgrade_audit` · `search_intent` · `linqingxuan_camellia_oil`(+2副) · VBS 89 |
| 成分党馒馒子 | 3 | **修丽可CE配白绷带搓泥？3步抄作业**<br>钩子「早C配白绷带总搓泥？」· `routine_step_tutorial` · `search_intent` · `hr_white_bandage`(+1副) · VBS 86 | **黑绷带vs白绷带与AGE，3步选对霜**<br>钩子「黑绷带到底值不值？」· `dual_sku_pk` · `save_utility` · `hr_black_bandage`(+3副) · VBS 92 |
| 可可爱护肤（成分党版） | 1 | **秋冬嘴巴干裂起皮？先排查这3个习惯**<br>钩子「秋冬嘴唇干裂别乱舔！」· `pain_qa_diagnosis` · `comment_debate` · `haa_lip_balm` · VBS 93 `[无露脸转译]` | **秋冬嘴唇莫名起皮干裂？先查这3样东西**<br>钩子「秋冬嘴唇莫名起皮干裂？」· `pain_qa_diagnosis` · `comment_debate` · `haa_lip_balm` · VBS 93 `[无露脸转译]` |
| 可可爱护肤（成分党版） | 2 | **大白罐涂脸闷痘？你可能买错版本了**<br>钩子「百元大白罐能替贵妇霜？」· `dual_sku_pk` · `save_utility` · `cetaphil_cream_tub`(+1副) · VBS 91 | **丝塔芙大白罐vs适乐肤C乳，干皮怎么选**<br>钩子「大白罐vsC乳怎么选？」· `dual_sku_pk` · `save_utility` · `cetaphil_cream_tub`(+2副) · VBS 91 |
| 可可爱护肤（成分党版） | 3 | **原来敷白膜的习惯一直错了？怪不得爆痘**<br>钩子「原来白膜一直敷错了！」· `myth_bust_correction` · `comment_debate` · `fuerjia_white_mask` · VBS 90 | **原来刷酸后敷白膜的习惯全是错的！**<br>钩子「刷酸后敷白膜习惯全错」· `myth_bust_correction` · `search_intent` · `fuerjia_white_mask`(+2副) · VBS 89 |
| 梨的护肤日常 | 1 | **白泥去黑头辣脸泛红？这3步抄作业不翻车**<br>钩子「白泥辣脸泛红？你敷错了」· `routine_step_tutorial` · `save_utility` · `kiehls_rare_earth_mask` · VBS 93 | **HFP果酸水用完无感？这5个坑别再踩**<br>钩子「果酸水去黑头5大雷区」· `ingredient_decision_guide` · `save_utility` · `hfp_lactobionic_water`(+1副) · VBS 92 |
| 梨的护肤日常 | 2 | **HFP果酸水去闭口没用？拆解湿敷雷区**<br>钩子「果酸水去闭口智商税？」· `single_sku_deep_review` · `search_intent` · `hfp_lactobionic_water` · VBS 91 | **白泥去黑头辣脸拔干？油痘肌0痛跟练**<br>钩子「白泥别等干裂才洗！」· `routine_step_tutorial` · `search_intent` · `kiehls_rare_earth_mask`(+1副) · VBS 91 |
| 梨的护肤日常 | 3 | **至本VS溪木源：油痘肌平价洁面谁踩雷？**<br>钩子「至本VS溪木源油皮选谁」· `dual_sku_pk` · `save_utility` · `zhiben_cleanser`(+1副) · VBS 89 | **理肤泉DUO+M别全脸厚敷！灼伤真相**<br>钩子「DUO+M别全脸厚敷！」· `myth_bust_correction` · `comment_debate` · `lrp_duo_plus`(+2副) · VBS 91 |
| 静静 | 1 | **用完12盒VC还反黄？3个习惯太坑**<br>钩子「VC涂成黄脸？坑在这」· `myth_bust_correction` · `comment_debate` · `galenic_vc_serum` · VBS 92 | **VC精华发黄还能涂？氧化真相与避坑**<br>钩子「VC氧化变质真会伤肤？」· `myth_bust_correction` · `comment_debate` · `galenic_vc_serum` · VBS 94 |
| 静静 | 2 | **修丽可色修退红靠谱吗？5个实话避坑**<br>钩子「色修退红是智商税？」· `pain_qa_diagnosis` · `comment_debate` · `skinceuticals_phyto` · VBS 89 | **智妍胶原霜vs白绷带，冬季贵妇霜避坑**<br>钩子「智妍vs白绷带谁更坑？」· `dual_sku_pk` · `save_utility` · `el_revitalizing_cream`(+1副) · VBS 91 |
| 静静 | 3 | **智妍胶原霜vs白绷带，干皮冬天买谁？**<br>钩子「智妍vs白绷带怎么选」· `dual_sku_pk` · `save_utility` · `el_revitalizing_cream`(+1副) · VBS 92 | **优斐斯3%和5%传明酸对比，敏皮别乱买**<br>钩子「传明酸3%和5%别乱冲」· `ingredient_decision_guide` · `search_intent` · `uface_tranexamic_3`(+1副) · VBS 87 |
| 陆恒 | 1 | **脂皮选修护霜必看：玉泽红白罐vs珂润**<br>钩子「脂皮选修护霜别乱踩雷」· `dual_sku_pk` · `comment_debate` · `dr_yu_barrier_cream`(+1副) · VBS 93 `[无露脸转译]` | **脂皮求修护霜先别买！玉泽新旧款拆解**<br>钩子「脂皮修护霜怎么选不踩雷」· `pain_qa_diagnosis` · `comment_debate` · `dr_yu_barrier_cream`(+2副) · VBS 92 `[无露脸转译]` |
| 陆恒 | 2 | **脂皮混油别乱跟风双萃！轻盈版也照样黏油**<br>钩子「脂皮混油别跟风双萃」· `single_sku_deep_review` · `save_utility` · `clarins_double_serum`(+1副) · VBS 92 | **脂皮慎入大牌精华！双萃混油实测避雷**<br>钩子「脂皮用大牌双萃会爆发？」· `myth_bust_correction` · `save_utility` · `clarins_double_serum`(+1副) · VBS 91 |
| 陆恒 | 3 | **芙丽芳丝新版发涩辣眼？老粉避坑快问快答**<br>钩子「芙丽芳丝新版变涩翻车？」· `pain_qa_diagnosis` · `comment_debate` · `freeplus_cleanser` · VBS 89 | **芙丽芳丝洗面霜改版变涩？新旧版怎么辨**<br>钩子「芙丽芳丝改版变涩真相」· `version_upgrade_audit` · `search_intent` · `freeplus_cleanser`(+2副) · VBS 86 |

