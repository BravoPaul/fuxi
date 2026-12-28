/**
 * Skincare Image-Text vertical plugin configuration (`verticals/skincare-image-text/config.mjs`).
 * Decouples vertical-specific heuristics, templates, taxonomy, noise rules, and query aliases
 * from the generic `fuxi` core engine so future verticals & video formats can plug in cleanly.
 */

export const VERTICAL_CONFIG = {
  id: 'skincare-image-text',
  vertical: 'skincare',
  format: 'image_text',
  label: '护肤 · 图文（唯爆论 · 能火是唯一标准）',

  archetypes: {
    B1: { code: 'B1', label: '成分配方/文献解析型', focus: '机理表解/浓度阶梯/冲突排查/备案核验' },
    B2: { code: 'B2', label: '行业内幕/产品经理锐评型', focus: '全线红黑榜/版本算账/选型避坑/去滤镜' },
    B3: { code: 'B3', label: '备忘录/纯干货清单流型', focus: '白底抄作业/搭配公式树/极简步骤' },
    B4: { code: 'B4', label: '真实肤质/日记实测上岸型', focus: '油痘脂皮敏肌自救/空瓶体感/修护SOP' },
    B5: { code: 'B5', label: '购物图鉴/对比红黑榜型', focus: '渠道加购留删/多款横评/肤质预算泳道' },
    B6: { code: 'B6', label: '泛好物/情绪种草带货型', focus: '情绪场景/高粉泛种草（MVP慎选，S/A仅0.8%）' },
  },

  templates: {
    V1: { code: 'V1', name: '7天低粉爆款翻拍/洗稿卡', utilityPrior: 20, viralPrior: 20, slrGate: '>=0.30 或 赞>=1000' },
    V2: { code: 'V2', name: '强情绪/反差/冲突挑事卡', utilityPrior: 19, viralPrior: 19, slrGate: '>=0.25 或 评/赞>=0.08' },
    V3: { code: 'V3', name: '伪素人悬念/求助钓鱼卡', utilityPrior: 19, viralPrior: 19, slrGate: '>=0.30 或 评>=100' },
    T1: { code: 'T1', name: '备忘录/白底纯干货清单卡', utilityPrior: 17, viralPrior: 17, slrGate: '>=0.45 或 赞>=500' },
    T2: { code: 'T2', name: '表格讲义/参数矩阵筛选卡', utilityPrior: 19, viralPrior: 18, slrGate: '>=0.50 或 赞>=500' },
    T3: { code: 'T3', name: '全线红黑榜/夯到拉梯队锐评', utilityPrior: 18, viralPrior: 19, slrGate: '>=0.40 或 赞>=800' },
    T4: { code: 'T4', name: '大括号搭配脑图/早晚公式树', utilityPrior: 18, viralPrior: 17, slrGate: '>=0.50 或 赞>=500' },
    T5: { code: 'T5', name: '肤质横排泳道/深色图鉴选型卡', utilityPrior: 19, viralPrior: 18, slrGate: '>=0.45 或 赞>=500' },
    T6: { code: 'T6', name: '购物车/渠道清单+荧光贴字锐评', utilityPrior: 18, viralPrior: 19, slrGate: '>=0.45 或 赞>=800' },
    T7: { code: 'T7', name: '多款硬核横评/双品对比PK', utilityPrior: 16, viralPrior: 17, slrGate: '>=0.35 或 赞>=800' },
    T8: { code: 'T8', name: '单品深扒/成分祛魅Q&A卡', utilityPrior: 13, viralPrior: 15, slrGate: '>=0.35 或 评/赞>=0.06' },
    T9: { code: 'T9', name: '保姆级跟练/问题肌SOP步骤卡', utilityPrior: 17, viralPrior: 17, slrGate: '>=0.40 或 赞>=500' },
    T10: { code: 'T10', name: '无机制空泛短图文（禁用，须明确归入V1/V2/V3）', utilityPrior: 0, viralPrior: 0, slrGate: 'BANNED' },
  },

  allowedOutputTemplates: ['V1', 'V2', 'V3', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'],

  contentArchetypes: {
    myth_bust_correction: { code: 'myth_bust_correction', name: '反常识辟谣 / 错误习惯纠错', defaultInteractionGoal: 'comment_debate', utilityPrior: 19, viralPrior: 20, slrGate: '>=0.30 或 赞>=1000' },
    dual_sku_pk: { code: 'dual_sku_pk', name: '双品 / 多品 / 贵替平替横评 PK', defaultInteractionGoal: 'save_utility', utilityPrior: 18, viralPrior: 18, slrGate: '>=0.35 或 赞>=800' },
    single_sku_deep_review: { code: 'single_sku_deep_review', name: '单品深度祛魅 / 值不值实测', defaultInteractionGoal: 'save_utility', utilityPrior: 17, viralPrior: 18, slrGate: '>=0.35 或 赞>=600' },
    ingredient_decision_guide: { code: 'ingredient_decision_guide', name: '成分 / 浓度 / 肤质选型决策', defaultInteractionGoal: 'save_utility', utilityPrior: 19, viralPrior: 18, slrGate: '>=0.45 或 赞>=500' },
    routine_step_tutorial: { code: 'routine_step_tutorial', name: '步骤跟练 / 搭配防搓泥公式', defaultInteractionGoal: 'save_utility', utilityPrior: 18, viralPrior: 17, slrGate: '>=0.45 或 赞>=500' },
    curated_rank_list: { code: 'curated_rank_list', name: '红黑榜 / 避雷合集 / 精简清单', defaultInteractionGoal: 'save_utility', utilityPrior: 18, viralPrior: 19, slrGate: '>=0.40 或 赞>=800' },
    pain_qa_diagnosis: { code: 'pain_qa_diagnosis', name: '痛点问诊 / 高频 Q&A / 素人求助共鸣', defaultInteractionGoal: 'comment_debate', utilityPrior: 17, viralPrior: 19, slrGate: '>=0.30 或 评>=100' },
    version_upgrade_audit: { code: 'version_upgrade_audit', name: '新旧版改版 / 真假差异核查', defaultInteractionGoal: 'search_intent', utilityPrior: 18, viralPrior: 18, slrGate: '>=0.35 或 赞>=600' },
  },

  mixBuckets: ['爆款翻拍洗稿', '情绪冲突爆击', '常青搜索', '爆品横评避雷', '季节热词飙升', '争议问诊讨论'],

  supplySweetSpot: {
    min: 20,
    max: 1000,
    redOceanMidMax: 2500,
  },

  bannedDeadQueries: new Set([
    '平价面霜避雷',
    '至本洁面测评',
    '护肤品红黑榜',
    '果酸水去鸡皮',
    '白纱布4.0',
    '错误的护肤方式',
  ]),

  // Broad category roots are NOT irrelevant noise, just too broad to serve as search probes.
  broadCategoryRoots: new Set([
    '护肤', '肌肤', '面部', '脸部', '防晒', '闭口', '黑头', '护手霜', '身体乳',
    '唇膏', '敏肌', '油痘肌', '垮脸', '去黄', '抗老面霜', '换季护肤', '秋冬护肤',
    '以油养肤', '油养肤', '水光肌', '面霜', '精华', '洁面', '洗面奶', '面膜', '眼霜',
  ]),

  // Incorporates all 26 missed noise patterns from sim30 01_audit.md while NOT banning 变白 / 护肤.
  RE_NOISE_HOTWORD: /^(变美|变美小|变美小技巧|逆袭变美|howto变美逆袭|美妆|好物|好用的|冷门|分享|日常|记录|推荐|礼物|圣诞|天猫双|天猫双十一攻略|双十一|双11|双12|618|年终|倒计时礼盒|购物|女生|女大|姐妹|生活|颜值|精致|打卡|vlog|jeff|田栩宁|李佳琦|李佳|佳琦直播间|李佳琦直播间|185大帅哥|万物皆可淘|高端局|回购|互联网的意义|拉宏徒步计划|和nana一起好好生活|狮心向光一往无前|特价全能猫|拿货|秋冬好物|小众好物|发现小众好物|howto发现小众好物|howto10分钟|自来水分享|代言|官宣|直播|抽奖|福利|送礼|新品|礼盒|套盒|百亿补贴|大促|必买|合集|种草|拔草|测评|品牌|als|修复|发黄)$/i,

  RE_NOISE_CONTAINS: /天猫双|田栩宁|李佳琦|代言人|全球代言|抽奖|宠粉抽|送正装|福利官宣|直播间|拉宏徒步|互联网的意义|狮心向光|万物皆可淘|特价全能猫|185大帅哥|和nana一起/i,

  RE_CELEB_OR_PROMO: /范冰冰|vivo|代言|官宣|剧透|抽奖|宠粉|送正装|福利|身高对比|圣诞礼物|预售|直播间|空降|体验礼|惊喜盒子|中奖了|硬广|陈毅|成毅|白小纯/i,

  RE_SKINCARE_DOMAIN: /护肤|面霜|精华|水乳|洁面|洗面奶|防晒|面膜|眼霜|爽肤水|精油|油养|卸妆|素颜霜|刷酸|a醇|早c|美白|抗老|修护|祛痘|痘印|痘痘|控油|保湿|补水|毛孔|黑头|闭口|暗黄|提亮|去黄|淡纹|紧致|屏障|敏感|敏皮|敏肌|油皮|干皮|混油|痘肌|脂皮|玫瑰|成分|配方|护肤品|唇膏|唇炎|嘴巴|颈纹|身体乳|鸡皮|润肤|护手霜|次抛|水杨酸|杏仁酸|壬二酸|果酸|甘醇酸|传明酸|烟酰胺|玻色因|角鲨烷|神仙水|小棕瓶|小黑瓶|特护霜|发光水|色修|白泥|大白罐|b5|c霜|pm乳|c乳|duo|olive\s*young|大创|睿珂|优时颜|瑷尔博士|可复美|薇诺娜|理肤泉|修丽可|适乐肤|珀莱雅|兰蔻|雅诗兰黛|海蓝之谜|赫莲娜|科颜氏|露得清|达尔肤|至本|逐本|博乐达|宝拉|林清轩|科兰黎|敷尔佳|绽妍|玉泽|珂润|丝塔芙|安热沙|mistine|hfp|hbn|the\s*ordinary/i,

  RE_BRAND_ACTIVE: /珀莱雅|薇诺娜|理肤泉|修丽可|雅诗兰黛|兰蔻|海蓝之谜|赫莲娜|hr|sk-?ii|sk2|olay|hbn|达尔肤|适乐肤|敷尔佳|可复美|可丽金|溪木源|林清轩|优时颜|欧莱雅|资生堂|科颜氏|娇韵诗|芙丽芳丝|the\s*ordinary|\bto\b|to护肤|john\s*jeff|谷雨|颐莲|润百颜|绽妍|玉泽|至本|逐本|雅顿|珂润|丝塔芙|大宝|万紫千红|科兰黎|宝拉珍选|博乐达|hfp|优斐斯|安热沙|mistine|贝德玛|凡士林|润培|欧舒丹|韩束|皮宝|anua|torriden|abib|round\s*lab|毕生之研|悦木之源|cpb|haa|露得清|初尹|a醇|早c晚a|烟酰胺|水杨酸|杏仁酸|壬二酸|果酸|甘醇酸|传明酸|熊果苷|vc|b5|玻色因|神经酰胺|油橄榄|鱼腥草|山茶花|二裂酵母|麦角硫因/i,

  RE_DEAD_SUFFIX: /(测评|避雷|红黑榜|分享|日常|推荐)$/,
  // Unbanned viral emotional words (无广/毒舌/刻薄/第一炸); only block XHS shadowban medical violations.
  RE_PLATFORM_BAN_RISK: /根治|彻底根除|药效|医疗级|100%有效|三天祛斑|永久去皱|立竿见影治好|包治/,
  RE_VIRAL_HOOK: /发癫|邪门|恐怖|封神|智商税|劝退|烂脸|灼伤|变稀|变差|假货|晒黑|交学费|别买|砍掉|没长|怎么办|吊打|踩雷|暴击|大实话|无广|夯到拉|避雷|翻车|搓泥|闷痘|后悔|吓人|毒舌|刻薄|第一炸|停用|最严厉|救命|真香|必买/,
  RE_CLICHE_BAD: /(?!)/, // Disabled under 唯爆论: whatever clicks & explodes wins!
  RE_SEASONAL: /秋冬|冬日|冬季|暖气|干皮|起皮|卡粉|干裂|身体乳|护手霜|唇|颈纹|暗沉|蜡黄|紧致|抗老|黑头|闭口|年末|跨年|大风|寒潮|换季|油养|急救|精油/i,
  RE_STRUCT_UTILITY: /表|清单|公式|泳道|横评|对比|vs|红黑榜|夯到拉|sop|跟练|步骤|全线|账本|留删|速查|怎么选|搭配|不翻车|区别|图鉴|改版|真假/i,

  // Cross-expression query alias mapping so real Huitun probes like TO护肤 / 收毛孔去闭口 / 面部精油 resolve cleanly.
  queryAliases: {
    'theordinary全线': 'to护肤',
    'theordinary': 'to护肤',
    'to全线': 'to护肤',
    'to护肤': 'to护肤',
    'to精华': 'to护肤',
    '去黑头闭口': '收毛孔去闭口',
    '黑头闭口护理': '收毛孔去闭口',
    '收毛孔闭口': '收毛孔去闭口',
    '闭口毛孔': '收毛孔去闭口',
    '收毛孔去闭口': '收毛孔去闭口',
    '面部精油怎么选': '面部精油',
    '以油养肤精华油': '面部精油',
    '油养精华油': '面部精油',
    '面部精油': '面部精油',
    '暗沉蜡黄护肤': '皮肤暗沉蜡黄',
    '皮肤暗沉蜡黄': '皮肤暗沉蜡黄',
    '初老精华怎么选': '初老精华',
    '初老精华': '初老精华',
    '润百颜白纱布': '润百颜白纱布次抛',
    '白纱布次抛': '润百颜白纱布次抛',
    '理肤泉b5': '理肤泉b5闷痘',
    '理肤泉b5闷痘': '理肤泉b5闷痘',
    '可复美面霜': '可复美焦点面霜',
    '可复美焦点面霜': '可复美焦点面霜',
    '适乐肤选型': '适乐肤怎么选',
    '适乐肤全线': '适乐肤怎么选',
    '适乐肤怎么选': '适乐肤怎么选',
    '修丽可早晚搭配': '修丽可搭配',
    '修丽可搭配': '修丽可搭配',
    '达尔肤杏仁酸': '达尔肤杏仁酸刷酸',
    '达尔肤杏仁酸刷酸': '达尔肤杏仁酸刷酸',
    '露得清a醇晚霜': '露得清a醇',
    '露得清a醇': '露得清a醇',
    '提升紧致': '面部提升紧致',
    '面部提升紧致': '面部提升紧致',
    '颈纹': '颈纹护理',
    '颈纹护理': '颈纹护理',
  },

  defaultWeightsV3_0: {
    version: 'v3.0',
    updatedAt: '2026-12-25',
    note: 'Viral Breakthrough Score (唯爆论): E(25)+H(20)+S(20)+I(15)+P(10)+M(10)=100. Zero originality penalty; zero low-SLR penalty on high-like/high-comment organic explosions.',
    ceilings: { E: 25, H: 20, S: 20, I: 15, P: 10, M: 10 },
    params: {
      sweetSpotScore: 20,
      redOceanDarkHorseScore: 14,
      redOceanMidScore: 12,
      redOceanHighScore: 7,
      narrowScore: 3,
      mismatchSupplyScore: 4,
      mismatchPurityPenalty: 5,
      paidOnlyNoLowfanPenalty: 3,
      controlRefPenalty: 3,
      multiHitBonus: 3,
      viralHookBonus: 4,
      versionControversyBonus: 3,
    },
  },
  defaultWeightsV2_1: {
    version: 'v2.1',
    updatedAt: '2026-12-25',
    note: 'Calibrated on 30 frozen baseline + 30 sim30 holdout Huitun queries with zero outcome leakage.',
    ceilings: { D: 20, S: 20, U: 20, O: 15, F: 10, A: 10, C: 5 },
    params: {
      sweetSpotScore: 20,
      redOceanMidScore: 12,
      redOceanHighScore: 7,
      narrowScore: 3,
      mismatchSupplyScore: 4,
      mismatchPurityPenalty: 6,
      lowTop1SlrPenalty: 4,
      paidRateHighThreshold: 0.9,
      paidRateHighPenalty: 1.5,
      paidRateMidThreshold: 0.75,
      paidRateMidPenalty: 0.5,
      controlRefPenalty: 4,
      verifiedSkuBonus: 2,
      versionControversyBonus: 1,
      genericSkuPenalty: 2,
      realCommentBonus: 1,
      competitorAngleBonus: 1,
    },
  },
};
