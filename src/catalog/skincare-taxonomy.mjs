/**
 * Beauty / Skincare taxonomy, Huitun category map (tagId=79, 28 subcategories),
 * brand price-floor guardrails, shared mechanism vocabulary, and initial
 * skincare action/method/habit seeds.
 *
 * Scope: Beauty / Skincare ONLY (no makeup, haircare, or beauty devices).
 */

import { normalizeZhText, sanitizeIdSegment } from '../lib/text-similarity.mjs';

export const SKIN_TAGS = '157,189,205,215,228,237,3922';
export const SKINCARE_HOTWORD_TAG_ID = '157';
export const SKINCARE_GOODS_ROOT_CAT_ID = 79;

/**
 * All 28 level-3 subcategories under Huitun goods category tagId=79 (美容护肤/美体/精油).
 */
export const HUITUN_SKINCARE_CATS = [
  { tagId: 16219, label: 'T区护理', category_l2: 'T区护理', face_core: true, include_in_radar: true },
  { tagId: 16220, label: '唇部护理', category_l2: '唇部护理', face_core: false, include_in_radar: true },
  { tagId: 16221, label: '防晒', category_l2: '防晒', face_core: true, include_in_radar: true },
  { tagId: 16222, label: '化妆水/爽肤水', category_l2: '化妆水/爽肤水', face_core: true, include_in_radar: true },
  { tagId: 16223, label: '洁面', category_l2: '洁面', face_core: true, include_in_radar: true },
  { tagId: 16224, label: '精油芳疗', category_l2: '精华油/精油', face_core: true, include_in_radar: true },
  { tagId: 16225, label: '颈部护理', category_l2: '颈部护理', face_core: false, include_in_radar: true },
  { tagId: 16226, label: '局部护理', category_l2: '局部护理', face_core: false, include_in_radar: true },
  { tagId: 16227, label: '旅行装/体验装', category_l2: '旅行装/体验装', face_core: false, include_in_radar: false },
  { tagId: 16228, label: '美容服务', category_l2: '美容服务', face_core: false, include_in_radar: false },
  { tagId: 16229, label: '美容内服', category_l2: '美容内服', face_core: false, include_in_radar: false },
  { tagId: 16230, label: '面部按摩霜', category_l2: '面部按摩霜', face_core: true, include_in_radar: true },
  { tagId: 16231, label: '面部护理套装', category_l2: '面部护理套装', face_core: false, include_in_radar: true },
  { tagId: 16232, label: '面部精华', category_l2: '面部精华', face_core: true, include_in_radar: true },
  { tagId: 16233, label: '面部磨砂/去角质', category_l2: '去角质', face_core: true, include_in_radar: true },
  { tagId: 16234, label: '面膜', category_l2: '面膜', face_core: true, include_in_radar: true },
  { tagId: 16235, label: '男士面部护理', category_l2: '男士面部护理', face_core: true, include_in_radar: true },
  { tagId: 16236, label: '男士身体护理', category_l2: '男士身体护理', face_core: false, include_in_radar: false },
  { tagId: 16237, label: '其他保养', category_l2: '其他保养', face_core: false, include_in_radar: false },
  { tagId: 16238, label: '乳液/面霜', category_l2: '乳液/面霜', face_core: true, include_in_radar: true },
  { tagId: 16239, label: '身体护理', category_l2: '身体/手足护理', face_core: false, include_in_radar: true },
  { tagId: 16240, label: '身体清洁', category_l2: '身体清洁', face_core: false, include_in_radar: true },
  { tagId: 16241, label: '手部保养', category_l2: '身体/手足护理', face_core: false, include_in_radar: true },
  { tagId: 16242, label: '卸妆', category_l2: '卸妆', face_core: true, include_in_radar: true },
  { tagId: 16243, label: '胸部护理', category_l2: '胸部护理', face_core: false, include_in_radar: false },
  { tagId: 16244, label: '眼部护理', category_l2: '眼部护理', face_core: true, include_in_radar: true },
  { tagId: 16245, label: '医疗器械类护肤品', category_l2: '械字号敷料', face_core: true, include_in_radar: true },
  { tagId: 16246, label: '足部护理', category_l2: '身体/手足护理', face_core: false, include_in_radar: true },
];

export const HUITUN_CAT_BY_ID = new Map(HUITUN_SKINCARE_CATS.map((c) => [c.tagId, c]));

export const FACE_CORE_RADAR_CATS = HUITUN_SKINCARE_CATS.filter((c) => c.face_core && c.include_in_radar);

/**
 * Guardrail floor map preventing samples/pump heads/counterfeits from downgrading
 * prestige/luxury brands into affordable price tiers.
 */
export const BRAND_PRICE_FLOOR = [
  { pattern: /赫莲娜|hr|helena/i, canonical: 'HR赫莲娜', floorTier: '贵妇>400', floorCny: 800 },
  { pattern: /海蓝之谜|lamer|la\s*mer/i, canonical: '海蓝之谜', floorTier: '贵妇>400', floorCny: 600 },
  { pattern: /莱珀妮|la\s*prairie/i, canonical: '莱珀妮', floorTier: '贵妇>400', floorCny: 1200 },
  { pattern: /cpb|肌肤之钥/i, canonical: 'CPB', floorTier: '贵妇>400', floorCny: 450 },
  { pattern: /sk-?ii|sk2/i, canonical: 'SK-II', floorTier: '贵妇>400', floorCny: 550 },
  { pattern: /娇兰|guerlain/i, canonical: '娇兰', floorTier: '贵妇>400', floorCny: 500 },
  { pattern: /希思黎|sisley/i, canonical: '希思黎', floorTier: '贵妇>400', floorCny: 600 },
  { pattern: /修丽可|skinceuticals/i, canonical: '修丽可', floorTier: '贵妇>400', floorCny: 450 },
  { pattern: /兰蔻|lancome/i, canonical: '兰蔻', floorTier: '贵妇>400', floorCny: 400 },
  { pattern: /雅诗兰黛|estee\s*lauder/i, canonical: '雅诗兰黛', floorTier: '贵妇>400', floorCny: 400 },
  { pattern: /科兰黎|galenic/i, canonical: '科兰黎', floorTier: '贵妇>400', floorCny: 400 },
  { pattern: /奥伦纳素|erno\s*laszlo/i, canonical: '奥伦纳素', floorTier: '贵妇>400', floorCny: 450 },
  { pattern: /黛珂|decorte/i, canonical: '黛珂', floorTier: '贵妇>400', floorCny: 400 },
  { pattern: /娇韵诗|clarins/i, canonical: '娇韵诗', floorTier: '贵妇>400', floorCny: 400 },
  { pattern: /资生堂|shiseido/i, canonical: '资生堂', floorTier: '中端150-400', floorCny: 220 },
  { pattern: /伊索|aesop/i, canonical: '伊索', floorTier: '中端150-400', floorCny: 260 },
  { pattern: /科颜氏|kiehl/i, canonical: '科颜氏', floorTier: '中端150-400', floorCny: 180 },
  { pattern: /林清轩/i, canonical: '林清轩', floorTier: '中端150-400', floorCny: 220 },
  { pattern: /优时颜|uniskin/i, canonical: '优时颜', floorTier: '中端150-400', floorCny: 150 },
  { pattern: /薇诺娜|winona/i, canonical: '薇诺娜', floorTier: '中端150-400', floorCny: 150 },
  { pattern: /珀莱雅|proya/i, canonical: '珀莱雅', floorTier: '中端150-400', floorCny: 150 },
  { pattern: /可复美|comfy/i, canonical: '可复美', floorTier: '中端150-400', floorCny: 150 },
];

export const TIER_RANK = {
  unknown: 0,
  '平价<150': 1,
  '中端150-400': 2,
  '贵妇>400': 3,
};

export function findBrandFloor(brand = '') {
  const b = String(brand || '').trim();
  if (!b) return null;
  for (const row of BRAND_PRICE_FLOOR) {
    if (row.pattern.test(b)) return row;
  }
  return null;
}

export function isKnownSkincareBrand(brand = '') {
  const b = String(brand || '').trim();
  if (!b) return false;
  if (findBrandFloor(b)) return true;
  return /^(至本|逐本|芙丽芳丝|freeplus|溪木源|珂润|curel|玉泽|dr\.?yu|丝塔芙|cetaphil|大宝|万紫千红|欧莱雅|loreal|olay|hbn|达尔肤|dr\.?wu|适乐肤|cerave|理肤泉|laroche|敷尔佳|绽妍|润百颜|颐莲|谷雨|雅顿|elizabeth\s*arden|宝拉珍选|paula|博乐达|broda|hfp|优斐斯|安热沙|anessa|mistine|贝德玛|bioderma|凡士林|vaseline|润培|欧舒丹|韩束|皮宝|anua|torriden|abib|round\s*lab|毕生之研|悦木之源|露得清|neutrogena|初尹|the\s*ordinary|john\s*jeff|米蓓尔|夸迪|自然堂|相宜本草|百雀羚|毛戈平|薇姿|雅漾|依泉|城野医生|黛珂|芳珂|fancl|ipsa|茵芙莎|cpb|雪花秀|后|whoo|悦诗风吟|dr\.?jart|蒂佳婷|丸美|片仔癀|同仁堂|协和|标婷|郁美净|启初|瑷尔博士|花西子|彩棠|欧诗漫|高姿|相宜本草|孔凤春|半亩花田|凡士林|妮维雅|nivea|多芬|凡士林|强生|肌研|曼秀雷敦|旁氏|相宜|植村秀|高丝|kose|雪肌精|muji|无印良品|orbis|奥蜜思|dr\.?ci:labo|悦碧施|修丽可|菲洛嘉|filorga|娇韵诗|法尔曼|valmont|hr赫莲娜|ysl|迪奥|香奈儿|chanel|海蓝之谜|莱珀妮|希思黎|兰蔻|雅诗兰黛|科兰黎|资生堂|sk-?ii|sk2)$/i.test(b.replace(/\s+/g, ''));
}

export const RE_NON_FULLSIZE_GOODS = /泵头|压嘴|鸭嘴|空瓶|分装|小样|中样|体验装|试用装|片装|临期|闲置|二手|替换芯|拆卖|收纳|化妆包|赠品|礼袋|纸袋|试色卡|粉扑|刮棒|工具|滴管配件|盖子|按压头|喷头配件|样品|尝鲜装/;

export const RE_BUNDLE_OR_MULTIPACK_GOODS = /套装|礼盒|套盒|组合装|买一送一|两瓶|2瓶|双瓶|双支|2支|两支|三支|3支|双罐|两罐|2罐|多盒|两盒|2盒|三盒|3盒|4盒|5盒|6盒|囤货装|水乳霜|三件套|四件套|五件套|全家桶|正装\+|(?:\*|×|x)\s*[2-9](?:\s*(?:瓶|支|罐|盒|个))?/i;

export const RE_NON_SKINCARE_EXCLUDE = /口红|唇釉|唇泥|粉底|气垫|眼影|腮红|睫毛膏|眉笔|散粉|定妆|美甲|甲油|洗发水|护发素|染发|发膜|假发|香水|香氛喷雾|卫生巾|洗衣液|牙膏|电动牙刷|热玛吉|超声炮|玻尿酸注射|水光针注射|肉毒素|隆鼻|双眼皮|吸脂|软曲奇|巧克力|零食|服装|卫衣|鞋子|手机|耳机|狐臭|狐味|腋下除臭|止汗露|止汗|体臭|脚气|脚臭|灰指甲|脱毛膏|除毛|私处|沐浴露|香皂/;

export const RE_GIVEAWAY_CHALLENGE = /惊喜派送|免费掉|盲盒|招募\d+|限时惊喜|体验官|稳冬挑战|抽奖|宠粉送|送正装|福利官宣|领小样|白嫖/i;

export const RE_SEO_EFFICACY_FILLER = /美白祛斑|美白祛|抗皱紧致|紧致淡纹|淡纹提拉|淡纹|暗沉粗糙|光滑透亮|透亮焕白|补水保湿|去黄提亮|舒缓修护|控油祛痘|深层清洁|清爽不油腻|涂抹式|涂抹|水润嫩肤|男女士|男女通用|官方正品|旗舰店|正品保障|现货速发|强韧屏障|淡化细纹|焕亮肌肤|修护维稳/g;

export const RE_ACID_OR_EXFOLIANT = /水杨酸|果酸|甘醇酸|杏仁酸|乳酸|壬二酸|传明酸|刷酸|去角质|磨砂|焕肤|极光水|博乐达|达尔肤|复合酸|a醇|视黄醇|维a|高浓vc|原型vc/i;

export const RE_VERSION_CONTROVERSY = /改版|新版|旧版|变稀|二代|一代|3\.0|4代|换版|升级|泰版|国版|Soft|五星|无星|DUO\+M|停产|批次|真假|假货/i;

export const RE_SKINCARE_CATEGORY_WORDS = /面霜|乳霜|保湿霜|修护霜|晚霜|日霜|精华露|精华液|精华油|精华|肌底液|次抛|安瓶|爽肤水|化妆水|精萃水|精粹水|柔肤水|发光水|极光水|神仙水|洁面乳|洁面膏|洁面泡|洗面奶|洗面霜|卸妆油|卸妆膏|卸妆水|洁肤液|防晒霜|防晒乳|防晒喷雾|面膜|涂抹面膜|贴片面膜|泥膜|眼霜|眼精华|润肤乳|身体乳|护手霜|润肤脂|润唇膏|唇膏|唇膜|颈霜|素颜霜|敷料|冻干粉|晶冻|凝露|啫喱|面油|角鲨烷|大白罐|黑绷带|白绷带|小棕瓶|小黑瓶|小灯泡|红宝石|双抗|源力|特护霜|小蜜罐|超红瓶|小白瓶|智妍|紫熨斗|b5|duo/i;

export const RE_GENERIC_UNBRANDED_SKU = /^(保湿|补水|美白|抗老|修护|祛痘|控油|温和|平价|贵妇|好用|学生党|敏肌|油皮|干皮|秋冬|夏季|日常|基础)*(面霜|乳霜|乳液|精华|精华油|爽肤水|化妆水|洁面|洗面奶|卸妆|防晒|面膜|眼霜|身体乳|护手霜|唇膏|护肤品|水乳|套盒|套装|次抛)$/;

export const MECHANISM_DOMAINS = [
  'barrier_repair',
  'oil_acne',
  'anti_aging',
  'brightening',
  'sun_protection',
  'gentle_cleanse',
  'hydration_oil',
  'pore_blackhead',
  'lip_body_care',
];

export function detectHasAcid(text = '') {
  return RE_ACID_OR_EXFOLIANT.test(String(text || ''));
}

export function inferMechanismDomains(text = '') {
  const s = String(text || '');
  const out = new Set();
  if (/屏障|修护|泛红|敏感|敏肌|敏皮|退红|维稳|脂皮|脂溢|玫瑰|干敏|神经酰胺|b5|积雪草|特护|玉泽|珂润|敷料|可复美|薇诺娜|丝塔芙/i.test(s)) {
    out.add('barrier_repair');
  }
  if (/油皮|油痘|控油|祛痘|痘痘|痘印|出油|大油田|清爽|闷痘|致痘|壬二酸|水杨酸|皮傲宁|duo/i.test(s)) {
    out.add('oil_acne');
  }
  if (/抗老|淡纹|紧致|垮脸|初老|法令纹|细纹|胶原|玻色因|a醇|视黄醇|胜肽|黑绷带|白绷带|红宝石|小蜜罐|超红瓶|智妍|紫熨斗|眼霜|颈纹/i.test(s)) {
    out.add('anti_aging');
  }
  if (/美白|淡斑|去黄|暗沉|蜡黄|提亮|反黑|vc|烟酰胺|377|传明酸|熊果苷|小白瓶|小灯泡|光感|双抗|抗氧|科兰黎/i.test(s)) {
    out.add('brightening');
  }
  if (/防晒|紫外线|晒黑|晒伤|成膜|补涂|spf|pa\+|安热沙|mistine/i.test(s)) {
    out.add('sun_protection');
  }
  if (/洁面|洗面奶|卸妆|清洁|乳化|氨基酸|皂基|洗脸|洗不净|过度清洁|至本|芙丽芳丝|贝德玛|逐本/i.test(s)) {
    out.add('gentle_cleanse');
  }
  if (/补水|保湿|起皮|干皮|拔干|以油养肤|精华油|面油|角鲨烷|卡粉|滋润|润肤|晶冻|干燥/i.test(s)) {
    out.add('hydration_oil');
  }
  if (/黑头|白头|闭口|毛孔|角质|刷酸|果酸|杏仁酸|泥膜|清洁面膜|粉刺|极光水/i.test(s)) {
    out.add('pore_blackhead');
  }
  if (/护手|身体乳|鸡皮|手足|干裂|唇膏|唇炎|嘴巴|润唇|脚后跟|颈部|万紫千红|凡士林/i.test(s)) {
    out.add('lip_body_care');
  }
  if (out.size === 0) out.add('barrier_repair');
  return [...out];
}

export function inferSeasonality(category = '', text = '') {
  const s = `${category} ${text}`;
  if (/防晒|晒伤|喷雾防晒|降温喷雾|控油吸油/i.test(s)) return 'summer_peak';
  if (/护手|手部|足部|润肤脂|干裂|铁盒|身体乳|秋冬|暖气|面油|以油养肤|重保湿|大白罐/i.test(s)) return 'winter_peak';
  return 'all_year';
}

export function inferCategoryFromText(text = '') {
  const s = String(text || '');
  if (/防晒/.test(s)) return '防晒';
  if (/眼霜|眼部|眼精华|紫熨斗|微笑眼霜/.test(s)) return '眼部护理';
  if (/卸妆|洁肤液|粉水/.test(s)) return '卸妆';
  if (/洁面|洗面/.test(s)) return '洁面';
  if (/唇膏|唇膜|唇部|晶冻/.test(s)) return '唇部护理';
  if (/护手|润肤脂|身体乳|身体|手足|万紫千红/.test(s)) return '身体/手足护理';
  if (/颈霜|颈纹|颈部/.test(s)) return '颈部护理';
  if (/敷料|械字号/.test(s)) return '械字号敷料';
  if (/泥膜|面膜|贴片|冻膜/.test(s)) return '面膜';
  if (/精华油|面油|角鲨烷|芳疗|精油/.test(s)) return '精华油/精油';
  if (/爽肤水|化妆水|精萃水|精粹水|柔肤水|发光水|极光水|神仙水/.test(s)) return '化妆水/爽肤水';
  if (/精华|次抛|安瓶|小棕瓶|小黑瓶|小灯泡|肌底液/.test(s)) return '面部精华';
  if (/面霜|乳霜|保湿霜|修护霜|晚霜|日霜|乳液|大白罐|黑绷带|白绷带|特护霜|sod蜜/i.test(s)) return '乳液/面霜';
  return '其他护肤';
}

export function canonicalizeBrand(rawBrand = '') {
  const b = String(rawBrand || '').trim().replace(/[【】()（）]/g, '').trim();
  if (!b) return '';
  if (/^(other|其他|无品牌|未知)$/i.test(b)) return '';
  const floor = findBrandFloor(b);
  if (floor) return floor.canonical;
  const aliases = [
    [/^(dr\.?\s*yu|玉泽)$/i, '玉泽'],
    [/^(freeplus|芙丽芳丝)$/i, '芙丽芳丝'],
    [/^(curel|珂润)$/i, '珂润'],
    [/^(cetaphil|丝塔芙)$/i, '丝塔芙'],
    [/^(cerave|适乐肤)$/i, '适乐肤'],
    [/^(la\s*roche|理肤泉)$/i, '理肤泉'],
    [/^(l'?oreal|欧莱雅)$/i, '欧莱雅'],
    [/^(the\s*ordinary|to)$/i, 'The Ordinary'],
    [/^(dr\.?\s*wu|达尔肤)$/i, 'DR.WU'],
    [/^(home\s*facial\s*pro|hfp)$/i, 'HFP'],
    [/^(anessa|安热沙|安耐晒)$/i, '安热沙'],
    [/^(bioderma|贝德玛)$/i, '贝德玛'],
    [/^(vaseline|凡士林)$/i, '凡士林'],
    [/^(neutrogena|露得清)$/i, '露得清'],
    [/^(paula'?s?\s*choice|宝拉珍选|宝拉)$/i, '宝拉珍选'],
    [/^(broda|博乐达)$/i, '博乐达'],
    [/^(mistine|蜜丝婷)$/i, 'Mistine'],
  ];
  for (const [re, canon] of aliases) {
    if (re.test(b.replace(/\s+/g, ''))) return canon;
  }
  return b.slice(0, 24);
}

export function slugifyEntityId(prefix = 'sku', brand = '', name = '') {
  const raw = `${brand}_${name}`;
  const clean = normalizeZhText(raw);
  const seg = sanitizeIdSegment(clean || `${prefix}_item`, prefix).slice(0, 36);
  return `${prefix}_${seg}`;
}

export const DISCOVERY_NOTE_STEMS = [
  // Core facial categories
  '面霜 修护', '面霜 抗老', '清爽面霜 油皮', '保湿面霜 干皮', '精华 抗老', '精华 提亮',
  '精华 修护', '肌底液 维稳', '次抛精华 实测', '爽肤水 湿敷', '精萃水 对比', '洁面 氨基酸',
  '洗面奶 油痘肌', '卸妆油 乳化', '卸妆膏 闷痘', '卸妆水 敏肌', '防晒 油皮', '防晒 干皮 搓泥',
  '户外防晒 晒黑', '涂抹面膜 急救', '贴片面膜 补水', '清洁泥膜 黑头', '眼霜 淡纹 搓泥', '眼霜 脂肪粒',
  '唇炎 润唇膏', '身体乳 鸡皮', '护手霜 干裂', '颈霜 颈纹', '械字号敷料 修护', '素颜霜 暗沉',
  // Key active ingredients
  '玻色因 面霜', 'A醇 晚霜 耐受', '胜肽 抗老 精华', '原型VC 精华 氧化', '烟酰胺 刺激 提亮',
  '377 美白 精华', '传明酸 淡斑', '熊果苷 提亮', '水杨酸 去黑头', '杏仁酸 刷酸',
  '壬二酸 闭口 痘印', '果酸水 湿敷', '神经酰胺 修护', 'B5 面霜 闷痘', '油橄榄 精华 退红',
  '积雪草 舒缓', '二裂酵母 维稳', '角鲨烷 精华油', '麦角硫因 抗氧', '重组胶原蛋白 次抛',
  // Skin concerns & routines
  '脂溢性皮炎 面霜', '玫瑰痤疮 修护', '敏肌泛红 急救', '油痘闭口 精简', '黑头毛孔 护理',
  '干皮起皮 卡粉', '暗沉蜡黄 去黄', '初老垮脸 抗老', '早C晚A 翻车', '以油养肤 精华油',
  '面部按摩 消肿', '刷酸 建立耐受', '护肤搓泥 顺序', '过度清洁 屏障', '熬夜护肤 急救',
  '精简护肤 烂脸', '新旧版 改版 护肤', '贵妇面霜 平替',
];

export const BRAND_LINE_SEEDS = [
  '珀莱雅 精华 面霜', '薇诺娜 特护 修护', '理肤泉 B5 精华', '修丽可 色修 精华',
  '适乐肤 乳液 洁面', '至本 洁面 精华', '玉泽 屏障 面霜', '珂润 面霜 洁面',
  '丝塔芙 大白罐 洁面', '赫莲娜 面霜 精华', '海蓝之谜 面霜 精萃水', '兰蔻 精华 极光水',
  '雅诗兰黛 小棕瓶 智妍', 'SK-II 神仙水 小灯泡', '科颜氏 白泥 高保湿', '欧莱雅 面霜 眼霜',
  'OLAY 小白瓶 超红瓶', 'HBN 视黄醇 发光水', '可复美 胶原棒 面霜', '谷雨 光感水 奶罐',
  '溪木源 山茶花 洁面', '优时颜 眼霜 精华', '敷尔佳 面膜 精华', '润百颜 次抛 精华',
  '颐莲 喷雾 面霜', '林清轩 山茶花油', '逐本 卸妆油', '贝德玛 卸妆水',
  '安热沙 防晒', 'Mistine 防晒', '达尔肤 杏仁酸', '博乐达 水杨酸',
  '宝拉珍选 水杨酸', '毕生之研 唇霜 眼霜', '绽妍 敷料 精华', '娇韵诗 双萃 精华',
];

/**
 * 20 initial skincare action/method/habit seed records (Library 1B).
 * All start as `status: 'observed'` until validated by Huitun tagId=157.
 */
export const SEED_SKINCARE_ACTIONS = [
  {
    action_id: 'act_facial_massage_lift',
    canonical_name: '每天面部提拉按摩',
    aliases: ['面部提拉按摩', '每天按摩脸部', '徒手瘦脸', '面部拨筋', '早晚按摩脸'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'requires_face_demo',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['anti_aging', 'barrier_repair'],
    target_skin_concerns: ['垮脸水肿', '拉扯细纹', '屏障受损'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '禁宣称永久去皱/替代热玛吉，聚焦拉扯屏障风险、消水肿与搭配润滑介质',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['精华油/精油', '乳液/面霜', '面部按摩霜'],
    search_queries: ['面部按摩 垮脸', '每天按摩脸部'],
  },
  {
    action_id: 'act_cleansing_oil_emulsify',
    canonical_name: '卸妆油乳化手法',
    aliases: ['卸妆油乳化', '干手干脸卸妆', '卸妆油以油溶油', '卸妆油闷闭口'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['gentle_cleanse', 'pore_blackhead'],
    target_skin_concerns: ['闭口闷痘', '黑头油脂', '卸妆残留'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '聚焦水温、乳化次数与油痘肌防残留',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['卸妆', '洁面'],
    search_queries: ['卸妆油乳化', '卸妆油闷闭口'],
  },
  {
    action_id: 'act_oil_skincare_method',
    canonical_name: '以油养肤方法',
    aliases: ['以油养肤', '油敷法', '水油混合用法', '面油怎么用'],
    action_type: 'ingredient_principle',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['hydration_oil', 'barrier_repair'],
    target_skin_concerns: ['干皮起皮', '卡粉脱皮', '外油内干'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '提示油痘肌/脂皮慎用厚油封包',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['精华油/精油', '乳液/面霜'],
    search_queries: ['以油养肤', '油敷法'],
  },
  {
    action_id: 'act_morning_c_night_a',
    canonical_name: '早C晚A搭配公式',
    aliases: ['早C晚A', '早c晚a', '早c晚a翻车', 'vc和a醇搭配'],
    action_type: 'routine_order',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['anti_aging', 'brightening'],
    target_skin_concerns: ['暗沉蜡黄', '初老细纹', '不耐受爆皮'],
    involves_acid_or_exfoliation: true,
    compliance_risk: 'low',
    compliance_guardrail: '必须提示日间防晒与新手建立耐受频率',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['面部精华', '防晒'],
    search_queries: ['早C晚A翻车', '早c晚a新手'],
  },
  {
    action_id: 'act_acid_tolerance_sop',
    canonical_name: '刷酸建立耐受步骤',
    aliases: ['刷酸建立耐受', '新手刷酸', '局部刷酸', '刷酸反黑爆皮'],
    action_type: 'ingredient_principle',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['pore_blackhead', 'oil_acne'],
    target_skin_concerns: ['黑头闭口', '刷酸灼伤', '油痘反复'],
    involves_acid_or_exfoliation: true,
    compliance_risk: 'medium',
    compliance_guardrail: '仅限家用护肤浓度，禁指导高浓度医用刷酸',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['化妆水/爽肤水', '面部精华', '面膜'],
    search_queries: ['刷酸建立耐受', '刷酸翻车'],
  },
  {
    action_id: 'act_wet_compress_sandwich',
    canonical_name: '三明治湿敷法',
    aliases: ['三明治湿敷', '湿敷护肤', '爽肤水湿敷', '湿敷翻车'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'requires_face_demo',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['hydration_oil', 'barrier_repair'],
    target_skin_concerns: ['敏感泛红', '起皮卡粉', '过度水合'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '提示湿敷时长<=5分钟，含酒精/酸水慎湿敷',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['化妆水/爽肤水', '乳液/面霜'],
    search_queries: ['湿敷翻车', '三明治湿敷'],
  },
  {
    action_id: 'act_sunscreen_film_forming',
    canonical_name: '防晒成膜与补涂习惯',
    aliases: ['防晒成膜', '防晒补涂', '防晒用量一元硬币', '防晒搓泥'],
    action_type: 'routine_order',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['sun_protection'],
    target_skin_concerns: ['晒黑晒伤', '跟妆搓泥', '防晒量不够'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '聚焦成膜时间、足量涂抹与通勤/户外补涂',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['防晒'],
    search_queries: ['防晒搓泥', '防晒补涂'],
  },
  {
    action_id: 'act_face_towel_vs_tissue',
    canonical_name: '洗脸巾vs毛巾擦脸习惯',
    aliases: ['洗脸巾擦脸', '毛巾洗脸', '自然风干脸', '擦脸习惯'],
    action_type: 'lifestyle_habit',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'debate_preferred',
    mechanism_domains: ['gentle_cleanse', 'oil_acne'],
    target_skin_concerns: ['反复长痘', '屏障摩擦', '细菌滋生'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '客观对比卫生与摩擦，勿制造过度焦虑',
    sku_binding_mode: 'standalone_only',
    companion_categories: [],
    search_queries: ['洗脸巾还是毛巾', '擦脸闷痘'],
  },
  {
    action_id: 'act_hot_water_face_wash',
    canonical_name: '热水洗脸与水温误区',
    aliases: ['热水洗脸', '冷热水交替洗脸', '洗脸水温', '早起清水洗脸'],
    action_type: 'lifestyle_habit',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['barrier_repair', 'gentle_cleanse'],
    target_skin_concerns: ['洗后紧绷', '泛红敏感', '越洗越油'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '聚焦接近体温的温水清洁逻辑',
    sku_binding_mode: 'standalone_only',
    companion_categories: [],
    search_queries: ['热水洗脸', '清水洗脸'],
  },
  {
    action_id: 'act_minimalist_skincare_reset',
    canonical_name: '烂脸期精简护肤流程',
    aliases: ['精简护肤', '烂脸急救', '皮肤休克疗法', '停用所有精华'],
    action_type: 'ingredient_principle',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['barrier_repair'],
    target_skin_concerns: ['敏感泛红', '外油内干', '护肤品叠涂过载'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '严重炎症/皮炎提示及时就医',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['乳液/面霜', '洁面'],
    search_queries: ['精简护肤', '烂脸精简护肤'],
  },
  {
    action_id: 'act_anti_pilling_layering',
    canonical_name: '护肤叠涂防搓泥顺序',
    aliases: ['护肤搓泥', '水乳精华顺序', '防搓泥技巧', '早间护肤顺序'],
    action_type: 'routine_order',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['hydration_oil', 'sun_protection'],
    target_skin_concerns: ['底妆斑驳', '精华防晒搓泥', '吸收慢'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '从成膜剂/增稠剂冲突角度解释',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['乳液/面霜', '面部精华', '防晒'],
    search_queries: ['护肤搓泥', '水乳精华顺序'],
  },
  {
    action_id: 'act_blackhead_pore_sop',
    canonical_name: '去黑头收毛孔正确步骤',
    aliases: ['去黑头方法', '黑头越挤越多', '脂质微丝清理', '撕拉鼻贴误区'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['pore_blackhead', 'oil_acne'],
    target_skin_concerns: ['草莓鼻黑头', '毛孔粗大', '撕拉伤屏障'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '区分黑头与正常脂质微丝，禁宣称永久缩毛孔',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['卸妆', '面膜', 'T区护理'],
    search_queries: ['去黑头 脂质微丝', '黑头越挤越多'],
  },
  {
    action_id: 'act_pillowcase_acne_habit',
    canonical_name: '枕套床品清洁与长痘习惯',
    aliases: ['不换枕套长痘', '枕套多久换一次', '托腮长痘', '侧睡压纹'],
    action_type: 'lifestyle_habit',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'debate_preferred',
    mechanism_domains: ['oil_acne', 'anti_aging'],
    target_skin_concerns: ['单侧脸长痘', '反复闭口', '睡眠压纹'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '不夸大因果，作为诱发因素之一科普',
    sku_binding_mode: 'standalone_only',
    companion_categories: [],
    search_queries: ['枕套 长痘', '托腮 闭口'],
  },
  {
    action_id: 'act_lip_licking_thick_mask',
    canonical_name: '嘴唇干裂厚敷与舔唇误区',
    aliases: ['舔嘴唇', '唇炎厚敷', '睡前涂唇膏', '撕死皮'],
    action_type: 'lifestyle_habit',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['lip_body_care', 'barrier_repair'],
    target_skin_concerns: ['起皮流血', '唇炎反复', '嘴唇暗沉'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '严重脱屑渗液提示就医，不替代处方药膏',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['唇部护理'],
    search_queries: ['唇炎 厚敷', '嘴唇起皮 撕死皮'],
  },
  {
    action_id: 'act_barrier_cream_emulsify',
    canonical_name: '厚重面霜掌心乳化涂法',
    aliases: ['面霜乳化', '面霜掌心捂热', '黑绷带乳化', '面霜闷痘涂法'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['barrier_repair', 'hydration_oil'],
    target_skin_concerns: ['面霜闷痘', '推不开卡泥', '涂厚不吸收'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '区分蜡质封闭型与轻薄乳液型涂抹差异',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['乳液/面霜'],
    search_queries: ['面霜乳化', '面霜闷痘'],
  },
  {
    action_id: 'act_over_cleansing_myth',
    canonical_name: '早晚强清洁与过度去角质',
    aliases: ['过度清洁', '每天洗脸几次', '早上要不要用洗面奶', '皂基天天洗'],
    action_type: 'lifestyle_habit',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['gentle_cleanse', 'barrier_repair'],
    target_skin_concerns: ['越洗越油', '角质层薄', '刺痛泛红'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '按油皮/干皮/敏肌差异分流，不搞一刀切',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['洁面'],
    search_queries: ['过度清洁', '早上用不用洗面奶'],
  },
  {
    action_id: 'act_post_procedure_repair',
    canonical_name: '刷酸或光电后修护顺序',
    aliases: ['项目后修护', '光电后护肤', '水光后敷面膜', '屏障急救顺序'],
    action_type: 'routine_order',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['barrier_repair'],
    target_skin_concerns: ['术后反干泛红', '用错功效品刺痛', '敷料时长'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'medium',
    compliance_guardrail: '禁替代医生处方医嘱，聚焦居家温和清洁保湿防晒',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['械字号敷料', '乳液/面霜'],
    search_queries: ['项目后修护', '光电后护肤顺序'],
  },
  {
    action_id: 'act_eye_cream_massage_myth',
    canonical_name: '眼霜涂抹手法与脂肪粒误区',
    aliases: ['眼霜长脂肪粒', '眼霜涂抹手法', '无名指涂眼霜', '眼霜拉扯细纹'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'hands_or_diagram_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['anti_aging'],
    target_skin_concerns: ['脂肪粒争议', '眼周干纹', '熏眼搓泥'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '提示脂肪粒多为微伤口/粟丘疹，不全怪眼霜',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['眼部护理'],
    search_queries: ['眼霜 脂肪粒', '眼霜涂抹手法'],
  },
  {
    action_id: 'act_stay_up_late_rescue',
    canonical_name: '熬夜后去黄暗沉急救流程',
    aliases: ['熬夜护肤', '熬夜去黄', '熬夜暗沉急救', '熬夜爆痘怎么办'],
    action_type: 'routine_order',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'tutorial_preferred',
    mechanism_domains: ['brightening', 'hydration_oil'],
    target_skin_concerns: ['暗黄蜡黄', '出油暗沉', '第二天卡粉'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'low',
    compliance_guardrail: '坦诚护肤品只能缓解表面氧化与缺水，不可替代睡眠',
    sku_binding_mode: 'optional_companion',
    companion_categories: ['面部精华', '面膜'],
    search_queries: ['熬夜去黄', '熬夜护肤'],
  },
  {
    action_id: 'act_squeezing_acne_myth',
    canonical_name: '徒手挤痘与针清误区',
    aliases: ['挤痘痘留痘印', '徒手挤痘', '针清烂脸', '闭口能不能挤'],
    action_type: 'hands_on_technique',
    visual_demo_mode: 'pure_chart_text_ok',
    no_face_reframe_allowed: true,
    recommended_stance_bias: 'myth_bust_preferred',
    mechanism_domains: ['oil_acne', 'barrier_repair'],
    target_skin_concerns: ['痘坑痘印', '红肿发炎', '危险三角区风险'],
    involves_acid_or_exfoliation: false,
    compliance_risk: 'medium',
    compliance_guardrail: '只做科普避坑劝退，严禁鼓励自行针清/挤痘',
    sku_binding_mode: 'standalone_only',
    companion_categories: [],
    search_queries: ['挤痘痘 痘坑', '闭口能不能挤'],
  },
];
