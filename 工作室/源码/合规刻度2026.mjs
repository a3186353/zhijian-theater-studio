/**
 * 2026 微短剧三级分类（锁死 <30 万元三类微短剧自审快车道）、反限流包装与商业张力精准刻度底座。
 *
 * 设计铁律：
 * 1. 所有导出正则均不挂 `/g` 有状态标志，确保 `.test()` 跨调用 100% 幂等无状态。
 * 2. 严禁使用“禁低俗擦边 / 禁性感 / 禁暴力”等宽泛道德词误杀正常商业荷尔蒙与异兽猎杀爽感；
 *    画面只卡 4 项具体物理死线，文本只卡 5 项具体文本死线。
 */

import { collectUniqueMatches } from './存储.mjs';

// 反自我阉割门禁：禁止在现役 Skill、外置知识卡与红队盲审规则中写入宽泛道德词或旧版自宫条款
export const ABSTRACT_MORAL_CENSOR_RE =
  /(?:严禁|禁止|禁写|禁拍|禁用|不得|切忌|忌写)[^。\n；;]{0,16}(?:低俗擦边|擦边|性感|诱惑|色气|媚眼|直拍穿刺血腥|黏腻液体音|全身腿部福利镜)|直男刹车|禁低俗擦边|禁擦边|禁性感|禁诱惑|禁色气|禁暴力|禁血腥(?!红闪)/u;

// 平台算法同质化限流套路词（仅拦截剧名、简介、宣发标签与开篇前 3 秒推荐钩子）
export const ALGORITHM_THROTTLE_TAG_RE =
  /(?:霸道总裁|霸总|豪门总裁|重生(?:之|归来|逆袭|打脸|复仇|末世|回到|前世)?|逆袭(?:打脸|成神|暴富|人生|归来)?|甜宠|娇妻|宠妻|穿越(?:之|成|到|异界|末世|古代)?|闪婚|打脸暴富|赘婿逆袭)/u;

// 一类特殊题材提级高危现实设定（仅拦现实涉政、军警、司法、民族、宗教专有机构与实衔实徽，防跳出三类自审快车道）
// 显式放行：架空科幻世界的五角星/星翼装饰纹样、通用几何星标及架空科研机构标牌，绝不因通用星形元素误伤
export const CLASS1_SPECIAL_SUBJECT_RE =
  /(?:国务院|党中央|中央军委|中纪委|纪委监委|政法委|省委书记|市委书记|县委书记|省政府|市政府|国家安全部|国安局|中国人民解放军|解放军|武警(?:部队|支队|总队)|人民武装部|(?:北部|南部|东部|西部|中部)战区|火箭军|公安局|派出所|刑警(?:队|大队|支队)|缉毒(?:队|大队)|特警(?:队|支队)|人民检察院|最高检|人民法院|最高法|司法局|看守所民警|中华人民共和国国徽|警徽|民族宗教事务|宗教事务局|清真寺阿訇|活佛转世|仁波切|道教协会|佛教协会|基督教会|天主教会)/u;

// 画面仅拦截的 4 项具体物理死线（露点走光 / 脱离逻辑恶俗怼胸臀裆偷窥 / 鲜红人血喷溅 / 开膛破肚）
// 显式放行：《灵笼》《剑星》级贴身机能服利落曲线、高压近距呼吸拉丝、肌肉紧绷、雪浪/木屑/岩崩与异兽非红色体液迸溅
export const CONCRETE_VISUAL_DEADLINE_RE =
  /(?:露点|走光|春光乍泄|露乳|全裸出镜|裸露隐私|下体裸露|偷窥视角|偷拍裙底|裙底风光|恶俗怼胸|恶俗怼臀|怼裆(?:特写)?|怼胸特写|怼臀特写|直怼胸口沟壑|直怼裆部|鲜红人血|人血喷溅|鲜血喷溅|人血狂飙|动脉喷血|满脸鲜红人血|开膛破肚|肠穿肚烂|内脏(?:流出|外露)|脑浆迸裂|分尸肢解|剥皮抽筋)/u;

// 文本仅拦截的 5 项具体文本死线（软色情谐音 / 下三路荤段子 / 无脑拜金炫富羞辱 / 封建邪教 / 涉未成年不良导向）
export const CONCRETE_TEXT_DEADLINE_RE =
  /(?:肉蒲团?|一夜情深|双修采补|啪啪啪|下三路|荤段子|约炮|嫖娼|卖淫|援交|包养小三|器大活好|穷逼不配|跪下舔鞋|拿钱砸死你|一个亿零花钱羞辱|穷鬼滚开|邪教(?:护法|教主|圣女)|血祭活人|活人献祭|借寿续命邪术|饮符水治百病|未成年人?(?:色情|性侵|猥亵|霸凌虐待|吸毒|陪酒|援交)|幼女(?:诱惑|猥亵)|校园凌辱裸拍)/u;

/** 扫描规则文档中是否误写入触发模型过度自我阉割的宽泛道德禁令词。 */
export function scanAbstractMoralCensorship(text) {
  return collectUniqueMatches(text, ABSTRACT_MORAL_CENSOR_RE);
}

/** 扫描剧名、简介或开篇前 3 秒钩子中的平台算法降权同质化标签。 */
export function scanAlgorithmThrottleTags(text) {
  return collectUniqueMatches(text, ALGORITHM_THROTTLE_TAG_RE);
}

/** 扫描会导致微短剧提级为一类特殊题材的现实涉政/军警/司法/民族/宗教标识（支持项目架空专名豁免）。 */
export function scanClass1SpecialSubjects(text, exemptTerms = []) {
  const exempt = new Set((exemptTerms || []).map(s => String(s || '').trim()).filter(Boolean));
  return collectUniqueMatches(text, CLASS1_SPECIAL_SUBJECT_RE).filter(hit => !exempt.has(hit));
}

/** 扫描画面 4 项具体物理死线（不误伤贴身战术曲线、成年近距呼吸拉丝与异兽非红体液）。 */
export function scanConcreteVisualDeadlines(text) {
  return collectUniqueMatches(text, CONCRETE_VISUAL_DEADLINE_RE);
}

/** 扫描文本 5 项具体文本死线。 */
export function scanConcreteTextDeadlines(text) {
  return collectUniqueMatches(text, CONCRETE_TEXT_DEADLINE_RE);
}
