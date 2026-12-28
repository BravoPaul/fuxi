# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：1·旗舰主理版（本会话） vs 2·DeepSeek V4 Pro（5人并发） vs 3·DeepSeek Flash（5人并发） vs 4·中转站 Gemini 4 Neon（5人并发）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以各模型控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 缓存命中 / 总耗时。

## 一、量化总分卡

| 指标维度 | 1·旗舰主理版（本会话） | 2·DeepSeek V4 Pro（5人并发） | 3·DeepSeek Flash（5人并发） | 4·中转站 Gemini 4 Neon（5人并发） |
| :--- | :---: | :---: | :---: | :---: |
| 运行模式 / 尝试次数 | `commander_flagship_v2` / 1次 | `llm` / 5次 | `llm` / 11次 | `llm` / 9次 |
| 12 道 QA 门禁 | **12/12** | **12/12** | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（陆恒酸 / 梨夏 / 未转译素人 / 噪声痛点 / 价格带错配） | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 5 / 0 | 10 / 5 / 0 | 10 / 5 / 0 | 10 / 5 / 0 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **15/15** / 15 | **15/15** / 15 | **15/15** / 15 | **15/15** / 15 |
| PK 类题配副 SKU 比例 | 8/8 (100%) | 5/6 (83%) | 6/6 (100%) | 5/5 (100%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 2.73 / 14/15 | 2.27 / 15/15 | 3.27 / 15/15 | 2.73 / 14/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 7 / 12/15 | 5 / 13/15 | 8 / 15/15 | 6 / 13/15 |
| 皮肤覆盖（已用 / 可用） | 7/7 (100%) | 7/7 (100%) | 7/7 (100%) | 7/7 (100%) |
| 模板数 / mix_bucket 数 | 9 / 5 | 7 / 6 | 6 / 5 | 7 / 5 |
| 平均/最大标题字数 / ≤20字率 | 16.7 / 20 / 100% | 11.1 / 17 / 100% | 14.7 / 17 / 100% | 17.6 / 19 / 100% |
| 机械拼接/残缺缺陷数 | **0** | **0** | **0** | **0** |
| 封面大字 6–12 字命中 / 素人转译标记 | 15/15 / 2 | 15/15 / 1 | 15/15 / 2 | 15/15 / 2 |
| VBS v3.0 均值（区间） | **91** (87–96) | **89.3** (85–94) | **90.6** (85–94) | **90.8** (86–94) |
| 优先级分布 (`P0/P1/P2`) | 12 / 3 / 0 | 15 / 0 / 0 | 12 / 3 / 0 | 11 / 4 / 0 |
| 模型 / 耗时 | `-` / — | `deepseek-v4-pro` / 288.0s | `deepseek-flash` / 348.4s | `gemini-4-neon` / 247.0s |
| Token 消耗（入 / 出 / 思考 / 缓存 / 总） | — | 84048 / 83603 / 66224 / 2048 / **167651** | 134564 / 173648 / 141212 / 106880 / **308212** | 58723 / 30638 / 5039 / 0 / **94400** |

## 二、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.429（共享 9 个：`anessa_gold_milk`、`linqingxuan_camellia_oil`、`cetaphil_cream_tub`、`haa_lip_balm`、`hfp_lactobionic_water`、`galenic_vc_serum`、`el_revitalizing_cream`、`dr_yu_barrier_cream`、`freeplus_cleanser`）
- **爆文/对标信号重合度（Jaccard）**：0.625（共享 10 个：`EV-02-003`、`EV-02-002`、`EV-03-018`、`EV-02-001`、`EV-02-009`、`EV-03-017`、`EV-03-024`、`EV-02-008`、`EV-02-007`、`EV-03-020`）

## 三、逐博主 15 条题面并排对比（1·旗舰主理版（本会话） vs 2·DeepSeek V4 Pro（5人并发） vs 3·DeepSeek Flash（5人并发） vs 4·中转站 Gemini 4 Neon（5人并发））

| 博主 | # | 1·旗舰主理版（本会话） | 2·DeepSeek V4 Pro（5人并发） | 3·DeepSeek Flash（5人并发） | 4·中转站 Gemini 4 Neon（5人并发） |
| :--- | :---: | :--- | :--- | :--- | :--- |
| 成分党馒馒子 | 1 | **防晒放一年真会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 96 | **林清轩油闷痘？**<br>封面「山茶花油闷痘？」· `zhenhuan_memo_cover` · `T2` · `linqingxuan_camellia_oil` · VBS 87 | **韩国逛店面霜别乱囤，3步挑对**<br>封面「韩国逛店面霜别乱囤」· `zhenhuan_memo_cover` · `T3` · `loreal_honey_cream` · VBS 90 | **防晒放一年真会致癌？奥克立林真相**<br>封面「隔年防晒真会致癌？」· `zhishi_black_banner` · `V2` · `anessa_gold_milk` · VBS 94 |
| 成分党馒馒子 | 2 | **优斐斯传明酸3%和5%千万别买反！**<br>封面「优斐斯3%还是5%？」· `zhishi_black_banner` · `T2` · `uface_tranexamic_3` · VBS 88 | **修丽可CE配黑绷带？**<br>封面「修丽可CE配黑绷带？」· `zhishi_black_banner` · `T2` · `hr_black_bandage` · VBS 85 | **防晒放一年会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhishi_black_banner` · `V2` · `anessa_gold_milk` · VBS 93 | **林清轩山茶花油vs双萃！油痘别踩坑**<br>封面「山茶花油越用越干？」· `zhenhuan_memo_cover` · `T7` · `linqingxuan_camellia_oil` · VBS 88 |
| 成分党馒馒子 | 3 | **VC精华涂完反而更黄？原因在这！**<br>封面「VC越涂越黄真相」· `zhishi_black_banner` · `T6` · `galenic_vc_serum` · VBS 87 | **防晒放一年真致癌？**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 94 | **千元精华油闷痘？山茶花油vs双萃**<br>封面「千元精华油闷痘？」· `zhenhuan_memo_cover` · `T7` · `linqingxuan_camellia_oil` · VBS 88 | **修丽可CE配白绷带搓泥？3步抄作业**<br>封面「早C配白绷带总搓泥？」· `zhishi_black_banner` · `T4` · `hr_white_bandage` · VBS 86 |
| 可可爱护肤（成分党版） | 1 | **秋冬嘴唇莫名起皮像唇炎？先查牙膏**<br>封面「嘴唇越涂越干真相」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 95 `[转译]` | **适乐肤C乳vs大白罐**<br>封面「适乐肤C乳vs大白罐」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 88 | **原来洁面第一步就做错了**<br>封面「洗面奶洗不干净？」· `zhenhuan_memo_cover` · `V1` · `ximuyuan_camellia_cleanser` · VBS 91 | **秋冬嘴巴干裂起皮？先排查这3个习惯**<br>封面「秋冬嘴唇干裂别乱舔！」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 93 `[转译]` |
| 可可爱护肤（成分党版） | 2 | **抛弃大牌！百元过日子护肤尽头清单**<br>封面「百元过日子护肤」· `zhenhuan_memo_cover` · `T3` · `cetaphil_cream_tub` · VBS 90 | **干皮秋冬卡粉先别急买油**<br>封面「干皮秋冬用油？」· `zhenhuan_memo_cover` · `T2` · `torriden_dive_in_serum` · VBS 86 | **两个大白罐别买错：丝塔芙vs适乐肤**<br>封面「两个大白罐别买错」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 89 | **大白罐涂脸闷痘？你可能买错版本了**<br>封面「百元大白罐能替贵妇霜？」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 91 |
| 可可爱护肤（成分党版） | 3 | **敏肌温和刷酸怎么选？杏仁酸浓度表**<br>封面「敏肌刷酸选几%？」· `zhishi_black_banner` · `T5` · `drwu_mandelic_8` · VBS 88 | **秋冬嘴巴起皮别撕**<br>封面「秋冬嘴巴这样是为啥」· `zhishi_black_banner` · `V1` · `haa_lip_balm` · VBS 93 `[转译]` | **秋冬嘴唇起皮，真不只是缺水**<br>封面「嘴唇起皮先别怪唇炎」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 93 `[转译]` | **原来敷白膜的习惯一直错了？怪不得爆痘**<br>封面「原来白膜一直敷错了！」· `zhishi_black_banner` · `V1` · `fuerjia_white_mask` · VBS 90 |
| 梨的护肤日常 | 1 | **姜乘澜去黑头真有用？油皮实测跟练**<br>封面「姜乘澜去黑头实测」· `real_photo_zero_text` · `T9` · `zhuben_cleansing_oil` · VBS 95 | **果酸水去闭口，HFP新版偏黏？**<br>封面「果酸水去闭口？」· `light_solid_large_bottles` · `T2` · `hfp_lactobionic_water` · VBS 92 | **湿敷果酸水去黑头，我踩了3个坑**<br>封面「湿敷去黑头，越敷越堵？」· `light_solid_large_bottles` · `T9` · `hfp_lactobionic_water` · VBS 92 | **白泥去黑头辣脸泛红？这3步抄作业不翻车**<br>封面「白泥辣脸泛红？你敷错了」· `real_photo_zero_text` · `T9` · `kiehls_rare_earth_mask` · VBS 93 |
| 梨的护肤日常 | 2 | **果酸水去黑头越用越黏？油皮说实话**<br>封面「果酸水去黑头避坑」· `light_solid_large_bottles` · `T6` · `hfp_lactobionic_water` · VBS 90 | **DUO+M点涂范围，涂错刺痛留黑印**<br>封面「痘肌祛痘膏点涂？」· `real_photo_zero_text` · `T9` · `lrp_duo_plus` · VBS 90 | **点涂祛痘乳别全脸厚敷！旧版更凶**<br>封面「点涂祛痘乳别全脸厚敷」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 93 | **HFP果酸水去闭口没用？拆解湿敷雷区**<br>封面「果酸水去闭口智商税？」· `minimal_white_table` · `T6` · `hfp_lactobionic_water` · VBS 91 |
| 梨的护肤日常 | 3 | **原来自己涂祛痘膏的习惯全是错的！**<br>封面「祛痘膏你一直涂错了」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 91 | **白泥刮黑头总翻车？先热敷？**<br>封面「白泥刮黑头翻车？」· `minimal_white_table` · `V1` · `kiehls_rare_earth_mask` · VBS 94 | **油痘肌别跟风小黑瓶！3个雷区**<br>封面「贵妇小黑瓶油痘肌别碰」· `real_photo_zero_text` · `T8` · `lancome_genifique` · VBS 91 | **至本VS溪木源：油痘肌平价洁面谁踩雷？**<br>封面「至本VS溪木源油皮选谁」· `light_solid_large_bottles` · `T7` · `zhiben_cleanser` · VBS 89 |
| 静静 | 1 | **修丽可色修 vs 穷姐夫油橄榄怎么选**<br>封面「色修vs油橄榄」· `ep_red_top_compare` · `T7` · `skinceuticals_phyto` · VBS 92 | **色修退红还是小棕瓶？**<br>封面「色修VS小棕瓶」· `ep_red_top_compare` · `T7` · `el_anr_serum` · VBS 89 | **VC精华变黄还能涂吗？先看这3点**<br>封面「VC变黄还能上脸吗」· `ep_red_top_compare` · `T7` · `galenic_vc_serum` · VBS 94 | **用完12盒VC还反黄？3个习惯太坑**<br>封面「VC涂成黄脸？坑在这」· `zhenhuan_memo_cover` · `V1` · `galenic_vc_serum` · VBS 92 |
| 静静 | 2 | **一分钟搞懂适乐肤怎么选！（无广）**<br>封面「适乐肤全线怎么选」· `zhenhuan_memo_cover` · `T5` · `cerave_lotion` · VBS 91 | **超红瓶和黑绷带差在哪**<br>封面「贵妇面霜智商税？」· `zhenhuan_memo_cover` · `T2` · `olay_super_red_cream` · VBS 86 | **智妍胶原霜清爽还是滋润？别买错**<br>封面「面霜买错版本白花钱」· `bige_qa_cover` · `T8` · `el_revitalizing_cream` · VBS 85 | **修丽可色修退红靠谱吗？5个实话避坑**<br>封面「色修退红是智商税？」· `bige_qa_cover` · `T8` · `skinceuticals_phyto` · VBS 89 |
| 静静 | 3 | **白绷带跟妆总搓泥？5个高频Q&A**<br>封面「白绷带真不值得买？」· `bige_qa_cover` · `T8` · `hr_white_bandage` · VBS 89 | **传明酸精华真能温和白？**<br>封面「十年美白避坑」· `bige_qa_cover` · `T8` · `uface_tranexamic_3` · VBS 87 | **十年美白就靠它？先别再买错浓度**<br>封面「十年美白栽在浓度上」· `zhenhuan_memo_cover` · `T9` · `uface_tranexamic_3` · VBS 90 | **智妍胶原霜vs白绷带，干皮冬天买谁？**<br>封面「智妍vs白绷带怎么选」· `ep_red_top_compare` · `T7` · `el_revitalizing_cream` · VBS 92 |
| 陆恒 | 1 | **脂皮求修护面霜？这2类千万别乱涂**<br>封面「脂皮修护霜别乱买」· `light_solid_large_bottles` · `T8` · `curel_moisture_cream` · VBS 94 `[转译]` | **混油皮双萃小黑瓶怎么选**<br>封面「双萃混油真会黄？」· `light_solid_large_bottles` · `T7` · `clarins_double_serum` · VBS 89 | **脂皮爆红该用啥面霜？先看这3点**<br>封面「脂皮爆红别乱涂面霜」· `minimal_white_table` · `T8` · `dr_yu_barrier_cream` · VBS 90 `[转译]` | **脂皮选修护霜必看：玉泽红白罐vs珂润**<br>封面「脂皮选修护霜别乱踩雷」· `minimal_white_table` · `T7` · `dr_yu_barrier_cream` · VBS 93 `[转译]` |
| 陆恒 | 2 | **脂皮秋冬千万别碰的精华！避雷清单**<br>封面「脂皮精华避雷清单」· `minimal_white_table` · `T3` · `proya_source_power` · VBS 92 | **芙丽芳丝洗面奶要停产了吗**<br>封面「洗面奶突然变涩？」· `minimal_white_table` · `T6` · `freeplus_cleanser` · VBS 88 | **脂皮精华别乱买！这瓶先停一停**<br>封面「这瓶精华脂皮先别上脸」· `light_solid_large_bottles` · `T3` · `proya_source_power` · VBS 92 | **脂皮混油别乱跟风双萃！轻盈版也照样黏油**<br>封面「脂皮混油别跟风双萃」· `light_solid_large_bottles` · `T6` · `clarins_double_serum` · VBS 92 |
| 陆恒 | 3 | **芙丽芳丝新版变涩辣眼？老粉说实话**<br>封面「敏肌洁面别乱换」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 87 | **脂皮屏障霜怎么选不踩雷**<br>封面「脂皮求霜别乱涂」· `real_photo_zero_text` · `T8` · `dr_yu_barrier_cream` · VBS 92 | **洗面奶换版变涩？脂皮先别硬洗**<br>封面「洗面奶换版变涩还辣眼」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 88 | **芙丽芳丝新版发涩辣眼？老粉避坑快问快答**<br>封面「芙丽芳丝新版变涩翻车？」· `real_photo_zero_text` · `T8` · `freeplus_cleanser` · VBS 89 |

