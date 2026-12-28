# 伏羲（fuxi）自动化 A/B 对比报告 · 2026-12-27

> 对比对象：确定性兜底基线 vs Arm A（旗舰主理版）vs Arm B（DeepSeek V4 Pro 自动版）。所有指标均由 `src/eval/ab-evaluator.mjs` 独立机器测算，不偏袒任何一方。
> 备注：若包含 Token 费用，请以 DeepSeek 控制台实际账单为准；本报告严格记录真实返回的 `prompt_tokens` / `completion_tokens` / `reasoning_tokens` / 耗时。

## 一、量化总分卡

| 指标维度 | 旗舰主理版（本会话） | DeepSeek V4 Pro（5人并发） | DeepSeek Flash（5人并发） |
| :--- | :---: | :---: | :---: |
| 运行模式 / 尝试次数 | `commander_flagship_v2` / 1次 | `llm` / 5次 | `llm` / 11次 |
| 12 道 QA 门禁 | **12/12** | **12/12** | **12/12** |
| Hermes 兼容 (`H01–H08`) | PASS (15条) | PASS (15条) | PASS (15条) |
| 硬边界泄漏（陆恒酸 / 梨夏 / 未转译素人 / 噪声痛点 / 价格带错配） | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |
| 槽位配比（卡位 / 追爆 / 借壳） | 10 / 5 / 0 | 10 / 5 / 0 | 10 / 5 / 0 |
| 实体 SKU 绑定数 / 唯一主 SKU 数 | **15/15** / 15 | **15/15** / 15 | **15/15** / 15 |
| PK 类题配副 SKU 比例 | 8/8 (100%) | 5/6 (83%) | 6/6 (100%) |
| 平均证据数 / 双锚定(`01/02/03+04`) | 2.73 / 14/15 | 2.27 / 15/15 | 3.27 / 15/15 |
| 实采 `note_url` 引用 / 含实采痛点或热评 | 7 / 12/15 | 5 / 13/15 | 8 / 15/15 |
| 皮肤覆盖（已用 / 可用） | 7/7 (100%) | 7/7 (100%) | 7/7 (100%) |
| 模板数 / mix_bucket 数 | 9 / 5 | 7 / 6 | 6 / 5 |
| 平均/最大标题字数 / ≤20字率 | 16.7 / 20 / 100% | 11.1 / 17 / 100% | 14.7 / 17 / 100% |
| 机械拼接/残缺缺陷数 | **0** | **0** | **0** |
| 封面大字 6–12 字命中 / 素人转译标记 | 15/15 / 2 | 15/15 / 1 | 15/15 / 2 |
| VBS v3.0 均值（区间） | **91** (87–96) | **89.3** (85–94) | **90.6** (85–94) |
| 优先级分布 (`P0/P1/P2`) | 12 / 3 / 0 | 15 / 0 / 0 | 12 / 3 / 0 |
| 模型 / 耗时 | `-` / — | `deepseek-v4-pro` / 288.0s | `deepseek-flash` / 348.4s |
| Token 消耗（入 / 出 / 思考 / 缓存 / 总） | — | 84048 / 83603 / 66224 / 2048 / **167651** | 134564 / 173648 / 141212 / 106880 / **308212** |

## 二、Arm A vs Arm B 重合度分析

- **主 SKU 重合度（Jaccard）**：0.429（共享 9 个：`linqingxuan_camellia_oil`、`anessa_gold_milk`、`cetaphil_cream_tub`、`haa_lip_balm`、`hfp_lactobionic_water`、`lrp_duo_plus`、`uface_tranexamic_3`、`freeplus_cleanser`、`dr_yu_barrier_cream`）
- **爆文/对标信号重合度（Jaccard）**：0.438（共享 7 个：`EV-02-003`、`EV-02-001`、`EV-03-017`、`EV-03-015`、`EV-02-009`、`EV-02-008`、`EV-02-007`）

## 三、逐博主 15 条题面并排对比（DeepSeek V4 Pro（5人并发） vs DeepSeek Flash（5人并发））

| 博主 | # | DeepSeek V4 Pro（5人并发） | DeepSeek Flash（5人并发） |
| :--- | :---: | :--- | :--- |
| 成分党馒馒子 | 1 | **林清轩油闷痘？**<br>封面「山茶花油闷痘？」· `zhenhuan_memo_cover` · `T2` · `linqingxuan_camellia_oil` · VBS 87 | **韩国逛店面霜别乱囤，3步挑对**<br>封面「韩国逛店面霜别乱囤」· `zhenhuan_memo_cover` · `T3` · `loreal_honey_cream` · VBS 90 |
| 成分党馒馒子 | 2 | **修丽可CE配黑绷带？**<br>封面「修丽可CE配黑绷带？」· `zhishi_black_banner` · `T2` · `hr_black_bandage` · VBS 85 | **防晒放一年会致癌？奥克立林真相**<br>封面「隔年防晒会致癌？」· `zhishi_black_banner` · `V2` · `anessa_gold_milk` · VBS 93 |
| 成分党馒馒子 | 3 | **防晒放一年真致癌？**<br>封面「隔年防晒会致癌？」· `zhenhuan_memo_cover` · `V2` · `anessa_gold_milk` · VBS 94 | **千元精华油闷痘？山茶花油vs双萃**<br>封面「千元精华油闷痘？」· `zhenhuan_memo_cover` · `T7` · `linqingxuan_camellia_oil` · VBS 88 |
| 可可爱护肤（成分党版） | 1 | **适乐肤C乳vs大白罐**<br>封面「适乐肤C乳vs大白罐」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 88 | **原来洁面第一步就做错了**<br>封面「洗面奶洗不干净？」· `zhenhuan_memo_cover` · `V1` · `ximuyuan_camellia_cleanser` · VBS 91 |
| 可可爱护肤（成分党版） | 2 | **干皮秋冬卡粉先别急买油**<br>封面「干皮秋冬用油？」· `zhenhuan_memo_cover` · `T2` · `torriden_dive_in_serum` · VBS 86 | **两个大白罐别买错：丝塔芙vs适乐肤**<br>封面「两个大白罐别买错」· `zhishi_black_banner` · `T7` · `cetaphil_cream_tub` · VBS 89 |
| 可可爱护肤（成分党版） | 3 | **秋冬嘴巴起皮别撕**<br>封面「秋冬嘴巴这样是为啥」· `zhishi_black_banner` · `V1` · `haa_lip_balm` · VBS 93 `[转译]` | **秋冬嘴唇起皮，真不只是缺水**<br>封面「嘴唇起皮先别怪唇炎」· `zhenhuan_memo_cover` · `T8` · `haa_lip_balm` · VBS 93 `[转译]` |
| 梨的护肤日常 | 1 | **果酸水去闭口，HFP新版偏黏？**<br>封面「果酸水去闭口？」· `light_solid_large_bottles` · `T2` · `hfp_lactobionic_water` · VBS 92 | **湿敷果酸水去黑头，我踩了3个坑**<br>封面「湿敷去黑头，越敷越堵？」· `light_solid_large_bottles` · `T9` · `hfp_lactobionic_water` · VBS 92 |
| 梨的护肤日常 | 2 | **DUO+M点涂范围，涂错刺痛留黑印**<br>封面「痘肌祛痘膏点涂？」· `real_photo_zero_text` · `T9` · `lrp_duo_plus` · VBS 90 | **点涂祛痘乳别全脸厚敷！旧版更凶**<br>封面「点涂祛痘乳别全脸厚敷」· `minimal_white_table` · `V1` · `lrp_duo_plus` · VBS 93 |
| 梨的护肤日常 | 3 | **白泥刮黑头总翻车？先热敷？**<br>封面「白泥刮黑头翻车？」· `minimal_white_table` · `V1` · `kiehls_rare_earth_mask` · VBS 94 | **油痘肌别跟风小黑瓶！3个雷区**<br>封面「贵妇小黑瓶油痘肌别碰」· `real_photo_zero_text` · `T8` · `lancome_genifique` · VBS 91 |
| 静静 | 1 | **色修退红还是小棕瓶？**<br>封面「色修VS小棕瓶」· `ep_red_top_compare` · `T7` · `el_anr_serum` · VBS 89 | **VC精华变黄还能涂吗？先看这3点**<br>封面「VC变黄还能上脸吗」· `ep_red_top_compare` · `T7` · `galenic_vc_serum` · VBS 94 |
| 静静 | 2 | **超红瓶和黑绷带差在哪**<br>封面「贵妇面霜智商税？」· `zhenhuan_memo_cover` · `T2` · `olay_super_red_cream` · VBS 86 | **智妍胶原霜清爽还是滋润？别买错**<br>封面「面霜买错版本白花钱」· `bige_qa_cover` · `T8` · `el_revitalizing_cream` · VBS 85 |
| 静静 | 3 | **传明酸精华真能温和白？**<br>封面「十年美白避坑」· `bige_qa_cover` · `T8` · `uface_tranexamic_3` · VBS 87 | **十年美白就靠它？先别再买错浓度**<br>封面「十年美白栽在浓度上」· `zhenhuan_memo_cover` · `T9` · `uface_tranexamic_3` · VBS 90 |
| 陆恒 | 1 | **混油皮双萃小黑瓶怎么选**<br>封面「双萃混油真会黄？」· `light_solid_large_bottles` · `T7` · `clarins_double_serum` · VBS 89 | **脂皮爆红该用啥面霜？先看这3点**<br>封面「脂皮爆红别乱涂面霜」· `minimal_white_table` · `T8` · `dr_yu_barrier_cream` · VBS 90 `[转译]` |
| 陆恒 | 2 | **芙丽芳丝洗面奶要停产了吗**<br>封面「洗面奶突然变涩？」· `minimal_white_table` · `T6` · `freeplus_cleanser` · VBS 88 | **脂皮精华别乱买！这瓶先停一停**<br>封面「这瓶精华脂皮先别上脸」· `light_solid_large_bottles` · `T3` · `proya_source_power` · VBS 92 |
| 陆恒 | 3 | **脂皮屏障霜怎么选不踩雷**<br>封面「脂皮求霜别乱涂」· `real_photo_zero_text` · `T8` · `dr_yu_barrier_cream` · VBS 92 | **洗面奶换版变涩？脂皮先别硬洗**<br>封面「洗面奶换版变涩还辣眼」· `real_photo_zero_text` · `T7` · `freeplus_cleanser` · VBS 88 |

