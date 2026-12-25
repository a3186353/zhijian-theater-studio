import fs from 'node:fs';
import { collectUniqueMatches } from './存储.mjs';

function loadPromptPolicyFallback() {
  try {
    const p = new URL('../../配置/提示词策略.json', import.meta.url);
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch { /* fallback to built-in defaults */ }
  return {
    短镜推荐甜区: [350, 800],
    长镜推荐甜区: [900, 1600],
    创作硬顶: 4000,
    目标长度上限: 4500,
    本地长度上限: 5000,
    参考音频总长上限秒: 15.0,
    对白气口上限: { 画内开口: 24, 画外与OS: 30, 闭口心声连写: 45 },
    分集镜数与碎度: { 建议镜数区间: [18, 32], 偏碎最少镜数: 28, 偏碎均长下限秒: 4.2, 长段基准秒: 12, 长段最低占比: 0.08 },
    快切与回位策略: { 成片ASL区间秒: [3, 7], 单镜默认生成区间秒: [4, 8], 精选长段打包区间秒: [12, 22] },
    语速档位字每秒: { 慢抒情: [3.5, 4.5], 常态: [4.5, 5.5], 偏快提醒: 6.0, 爆窗阻断: 7.5 },
    单镜发声护尾: { 前摇秒: 0.4, 闭口余量秒: 0.6, 停顿标点折算秒: 0.35, 画内有效语速提醒: 6.5 },
    碎秒最小跨度秒: 0.8,
  };
}

export const DEFAULT_PROMPT_POLICY = Object.freeze(loadPromptPolicyFallback());

function 拆分提示词分段(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const bracketRe = /^【([^】]+)】/;
  const headingRe = /^#{1,3}\s+(.+)$/;
  const fieldRe = /^(画面|动作|对白|声音|约束|时间|导演意图|场景|人物|光照|画面描述|起态|首帧|终态|尾帧|情绪|景别|运镜|转场|保持|排除|限制|视频限制|负面约束|视频原文)：/;
  const hasBrackets = lines.some(l => bracketRe.test(l.trim()));
  const hasHeadings = !hasBrackets && lines.filter(l => headingRe.test(l.trim())).length >= 2;
  const hasFields = !hasBrackets && !hasHeadings && lines.filter(l => fieldRe.test(l.trim())).length >= 2;
  const segments = [];
  let curTitle = null;
  let buf = [];
  const flush = () => {
    const content = buf.join('\n').trim();
    if (!content) return;
    segments.push({ 标题: curTitle ?? '引导段', 内容: content });
    buf = [];
  };
  if (hasBrackets || hasHeadings || hasFields) {
    for (const line of lines) {
      const t = line.trim();
      let match = null;
      if (hasBrackets) match = bracketRe.exec(t)?.[0];
      else if (hasHeadings) match = headingRe.exec(t)?.[1];
      else if (hasFields) match = fieldRe.exec(t)?.[1];
      if (match) {
        flush();
        curTitle = match.slice(0, 32);
      }
      buf.push(line);
    }
    flush();
  } else {
    const parts = normalized.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
    if (parts.length > 1) parts.forEach((p, idx) => segments.push({ 标题: `第${idx + 1}段`, 内容: p }));
    else if (normalized.trim()) segments.push({ 标题: '整段', 内容: normalized });
  }
  return segments.length ? segments : [{ 标题: '整段', 内容: '' }];
}

const EIGHT_SECTION_WEIGHTS = Object.freeze({
  '【参考资产】': 0.075,
  '【场景与起始状态】': 0.075,
  '【时间线与动作】': 0.55,
  '【摄影机】': 0.06,
  '【光线与风格】': 0.06,
  '【声音】': 0.06,
  '【终止状态】': 0.06,
  '【画面边界】': 0.06,
});

function resolveSectionLimits(parts, 目标上限, 硬上限) {
  const matchedStandard = parts.filter(p => Object.hasOwn(EIGHT_SECTION_WEIGHTS, p.标题)).length;
  if (matchedStandard >= 4) {
    const rawWeights = parts.map(p => EIGHT_SECTION_WEIGHTS[p.标题] ?? 0.05);
    const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;
    return {
      mode: 'weighted_8',
      limits: rawWeights.map(w => ({
        建议上限: Math.max(1, Math.round((目标上限 * w) / sumW)),
        均分上限: Math.max(1, Math.round((硬上限 * w) / sumW)),
      })),
    };
  }
  const 段数 = parts.length;
  const 均分目标 = Math.max(1, Math.floor(目标上限 / 段数));
  const 均分硬限 = Math.max(1, Math.floor(硬上限 / 段数));
  return {
    mode: 'equal',
    limits: parts.map(() => ({
      建议上限: 段数 === 1 ? 目标上限 : 均分目标,
      均分上限: 段数 === 1 ? 硬上限 : 均分硬限,
    })),
  };
}

/** 统计整段与各细分段落的长度、目标(4500)、硬限(5000)超限明细及自然段优化建议。 */
export function 统计提示词分段预算(text, policy = {}) {
  const 目标上限 = policy.目标长度上限 ?? DEFAULT_PROMPT_POLICY.目标长度上限 ?? 4500;
  const 硬上限 = policy.本地长度上限 ?? DEFAULT_PROMPT_POLICY.本地长度上限 ?? 5000;
  const durationSec = policy.durationSec;
  const 正文UTF16 = text.length;
  const JSON字段UTF16 = JSON.stringify(text).length;
  const 计入总长 = Math.max(正文UTF16, JSON字段UTF16);
  const parts = 拆分提示词分段(text);
  const 段数 = parts.length;
  const { mode, limits } = resolveSectionLimits(parts, 目标上限, 硬上限);
  const 分段明细 = parts.map((p, idx) => {
    const 字数 = p.内容.length;
    const JSON增量 = JSON.stringify(p.内容).length - 2;
    const 建议上限 = limits[idx].建议上限;
    const 均分上限 = limits[idx].均分上限;
    return {
      序号: idx + 1,
      标题: p.标题,
      字数,
      JSON增量,
      建议上限,
      均分上限,
      超出建议: 字数 - 建议上限,
      超出均分硬限: 字数 - 均分上限,
    };
  });
  const 短镜上沿 = (policy.短镜推荐甜区 ?? DEFAULT_PROMPT_POLICY.短镜推荐甜区 ?? [350, 800])[1];
  const 长镜上沿 = (policy.长镜推荐甜区 ?? DEFAULT_PROMPT_POLICY.长镜推荐甜区 ?? [900, 1600])[1];
  const longPrompt = isLongDirectorPrompt(durationSec, text, policy);
  const 优化建议 = [];
  if (mode !== 'weighted_8') {
    if (Number.isFinite(durationSec) && durationSec > 0 && !longPrompt && 正文UTF16 > 短镜上沿) {
      优化建议.push(`短镜自然导演段（${durationSec}s）当前 ${正文UTF16} 字，建议精简至 ${短镜上沿} 字内以保焦点与动作张力（I2V 勿复述首帧静态外貌）。`);
    } else if ((!Number.isFinite(durationSec) || longPrompt) && 段数 === 1 && 正文UTF16 > 长镜上沿) {
      优化建议.push(`长镜无分段单块当前 ${正文UTF16} 字，建议拆为「参考职责 + 按秒段动作流」简洁结构。`);
    }
  }
  const ok = 计入总长 <= 硬上限;
  const 达标 = 计入总长 <= 目标上限;
  return {
    状态: ok ? 'ready' : 'blocked',
    达标,
    分配模式: mode,
    长度: { 正文UTF16, JSON字段UTF16, 目标上限, 上限: 硬上限 },
    超出目标: Math.max(0, 计入总长 - 目标上限),
    超出上限: Math.max(0, 计入总长 - 硬上限),
    分段数: 段数,
    分段明细,
    优化建议,
  };
}

export function 格式化分段超限明细(report, 前缀 = '正文') {
  const { 长度, 超出上限, 分段数, 分段明细, 分配模式 } = report;
  const modeDesc = 分配模式 === 'weighted_8'
    ? '按 8 段权重配额分配（头2段 15% / 时间线与动作 55% / 尾5段 30%）'
    : `单段均分目标 ≤ ${分段明细[0]?.建议上限 ?? 长度.目标上限} 字 / 均分硬线 ≤ ${分段明细[0]?.均分上限 ?? 长度.上限} 字`;
  const lines = [
    `${前缀}超出本地上限 ${长度.上限} 字（正文 ${长度.正文UTF16} 字 / JSON字段 ${长度.JSON字段UTF16} 字，共超 ${超出上限} 字；整段展开目标 ≤ ${长度.目标上限} 字（创作硬顶 ≤ ${DEFAULT_PROMPT_POLICY.创作硬顶 ?? 4000} 字））。`,
    `逐段明细（共 ${分段数} 段，${modeDesc}）：`,
  ];
  const hardLabel = 分配模式 === 'weighted_8' ? '加权硬线' : '均分硬线';
  const overHardPrefix = 分配模式 === 'weighted_8' ? '超加权线' : '超均分线';
  for (const s of 分段明细) {
    const targetDelta = s.超出建议 > 0 ? `超目标 +${s.超出建议} 字` : `余 ${-s.超出建议} 字`;
    const hardDelta = s.超出均分硬限 > 0 ? `${overHardPrefix} +${s.超出均分硬限} 字` : `未超${hardLabel}`;
    lines.push(`- [${s.序号}] ${s.标题}：${s.字数} 字（目标 ${s.建议上限} 字，${targetDelta}；${hardLabel} ${s.均分上限} 字，${hardDelta}）`);
  }
  return lines.join('\n');
}

// === 单镜导演级视听与 AI 防崩信号扫描（零内部依赖，供 导演体检.mjs 与 盲审打包与回填.mjs 共享单一真源）===

const DIR_ANTISLOP_RE = /史诗级|电影感|氛围感|高级感|大片感|唯美|动感十足|震撼人心|视觉盛宴|(?<![A-Za-z0-9])8K(?![A-Za-z0-9])|4K超清|大师作品|杰作|阴森恐怖|诡异莫测|精致绝伦|美轮美奂|栩栩如生|超逼真|超写实大片/giu;
const DIR_RESULT_ACT_RE = /眼神闪过一丝|眼中闪过一丝|眼里闪过|眸中闪过|心中暗想|心里暗想|内心无比|心里想着|露出愤怒的表情|露出悲伤的表情|露出震惊的表情|露出得意的表情|显得十分愤怒|显得非常悲伤|十分愤怒地|非常悲伤地|霸气侧漏|气场全开|散发着强大气场|满脸写着|充满绝望的眼神/gu;
const DIR_RED_TEAR_RE = /血泪|红泪|红色眼泪|猩红(?:眼泪|泪水|眼眸|双眸|双目)|眼(?:部|睛|眸|瞳)(?:自)?发(?:红|蓝|绿|紫|彩)?光|双(?:眼|眸|目)冒(?:红|蓝|绿|紫|彩)?光/gu;
const DIR_LIGHT_EYE_RE = /(?:(?:蓝|红|青|紫|绿|彩|冰青|冷蓝|幽蓝|猩红|荧光|全息|霓虹|激光)(?:色)?(?:微光|光芒|光晕|辉光|冷光|反光|光影|光斑)|(?:辉光|冷光|荧光|激光|电光|幽光))[^，。；\n]{0,12}(?:映亮|映入|泛入|照亮|漫过|扫过|落入)[^，。；\n]{0,8}(?:眼眸|眼瞳|瞳孔|双眸|眼底)|(?:眼眸|眼瞳|瞳孔|双眸|眼底)[^，。；\n]{0,8}(?:泛起|亮起|闪烁|流转|燃起)(?:一道|一抹|阵阵)?(?:蓝|红|冰青|青|紫|绿|荧光|冷|电|幽|激光|全息)(?:色)?(?:光|芒|辉|晕)|(?:双眸|双眼|双目|眼神|眼眸|眼底|眸光)[^，。；\n]{0,4}(?:骤然|猛地|突然|忽然|瞬间)?(?:骤亮|发亮|一亮|大亮|放光|泛亮|亮起)/gu;
const DIR_WORLD_COORD_RE = /(?:(?:朝|向|往)(?:正)?(?:东南方|东北方|西南方|西北方|正东|正西|正南|正北|东方|西方|南方|北方|[东西南北](?=[快急猛慢缓疾轻]?[步身头眼手]?[走跑看望冲退飞掠移去来行奔撤转盯]))(?=[快急猛慢缓疾轻]?[步身头眼手]?[走跑看望冲退飞掠移去来行奔撤转盯]|[，。；\s]|$))/gu;
const DIR_NEG_ACT_RE = /不要说话|别说话|不要动|别动|不要张嘴|不流血|无血腥|没有血|不见血|无伤口|防穿模|不要穿模|不要蓄力/gu;
const DIR_FREEZE_ACT_RE = /画面(?:极短)?骤停|画面定格/gu;
const DIR_CROWD_CHEER_RE = /(?:群众|众人|官兵|人群|观众|士兵|围观者)[^。！？\n]{0,18}(?:爆发|震天|齐声|高声|激动|狂喜)?(?:呐喊|欢呼|高呼)/gu;
const EYE_NEGATION_PREFIX_RE = /(?:零|无|不|禁|绝无|绝不|非|避免|无任何)[^，。；\n（）()]{0,4}$/u;

function collectNonNegatedMatches(text, regex) {
  const src = String(text ?? '');
  if (!src) return [];
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const hits = new Set();
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0;
    const prefix = src.slice(Math.max(0, idx - 10), idx);
    if (EYE_NEGATION_PREFIX_RE.test(prefix)) continue;
    hits.add(m[0]);
  }
  return [...hits];
}
const DIR_STRONG_JOY_RE = /哈哈大笑|放声大笑|开怀大笑|咧嘴大笑|狂笑|大笑起来/u;
const DIR_CLOSED_LIPS_RE = /双唇紧闭|紧闭双唇|闭唇|双唇自然合拢|闭口心声/u;
const DIR_MUTE_CLIP_RE = /全程无人声|全程纯现场自然声|全程无对白|纯默片|无任何人声/u;
const DIR_FINE_INTERACT_RE = /执筷|夹菜|夹起(?:菜|肉|鱼|饭|冷饭|饺|筷|丸|块|片|粒|豆|花生|果|炭|火炭|余烬)|递名片|递上名片|签字|写字|系鞋带|牌匾|大匾|烫金匾|中文标牌|全息.*(?:卡|面板)|鉴别卡|结算卡/u;
const DIR_LONG_FINE_HAND_RE = /执筷|夹菜|夹起(?:菜|肉|鱼|饭|冷饭|饺|筷|丸|块|片|粒|豆|花生|果|炭|火炭|余烬)|递名片|递上名片|签字|写字|系鞋带|鞋带|解扣|藤扣|(?:捏碎|按入|翻开|揭开|塞进|推过|推回|拨进|按住|压住)[^，。；\n]{0,8}(?:票|卡|纸|信|单|册|账|页|盒|瓶|盖|扣|栓|针|线|匙|钥匙|戒指|玉佩|徽章|芯片|引信|火折|竹签|药丸|果核)/u;
const DIR_AGGRESSIVE_CAM_RE = /急甩|甩镜|剧烈晃动|高速跟拍|高速前跟|快速环绕/u;
const LOCKED_CAM_MOVE_RE = /急推|急拉|(?:高速|快速|大幅度?)(?:运镜|推|拉|环绕|横移|摇|跟拍|绕拍)|(?:镜头|机位|摄影机)(?:猛然)?(?:环绕|跟拍|横移|俯冲|推进|拉远|绕拍|大幅移动)/u;
const DIR_RIGID_COMBAT_LONG_RE = /(?:刺入|捅入|扎进|扎入|穿透|贯穿|劈断|撞断|崩断|折断|卡死在|卡滞在|硬木尖|木尖|枪尖|刀刃|剑刃)[^。！？\n]{0,18}(?:咽喉|胸膛|肩胛|后臀|躯干|树干|岩壁|护盾|骨|甲|肉|折断|崩裂)|(?:拼刀|白刃交锋|连续格挡|多回合搏杀)/u;
const DIR_UI_FILE_RE = /(?:^|[\\/_-])UI[_A-Za-z0-9]*|(?:全息|鉴别卡|结算卡|属性面板|抽奖面板|状态栏|牌匾)/iu;
const DIR_FEMALE_AUDIO_RE = /女声|女音|系统女|女主|女配|母亲|妈妈|妹妹|姐姐|女孩|少女|少妇|老妇|女青年|女主持|阿姨|婆婆|奶奶|夫人|小姐/u;
const DIR_MALE_AUDIO_RE = /男声|男音|男主|男配|父亲|爸爸|哥哥|弟弟|男孩|少年|青年男|男青年|中年男|老年男|大叔|爷爷|老翁|老汉|男兵|男队员/u;
const DIR_MALE_CROWD_RE = /官兵|男兵|士兵|男性(?:群众|人群|队员|群演|欢呼)|男声.*欢呼|壮汉.*(?:喊|欢呼)/u;
const DIR_INTERNAL_LABEL_RE = /【\s*(?:空当|强调)\s*】|(?:^|\n)\s*(?:空当|强调)\s*[：:]/gu;
const DIR_VFX_FACE_OCCLUDE_RE = /(?:强光|电弧|粒子|光柱|激光|烈焰|爆炸火光|能量流)[^，。；\n]{0,10}(?:糊满|遮住|覆盖|吞没|淹没)[^，。；\n]{0,6}(?:五官|整张脸|脸庞|面部)/gu;
const DIR_PROFILE_OR_BACK_RE = /(?<![\d.])\d{1,3}(?:\.\d+)?\s*[°度]\s*(?:微侧|[正大]?侧[脸面影])|(?:微侧|侧脸|侧面|[脸面]部偏转)\s*\d{1,3}(?:\.\d+)?\s*[°度]|(?<!微|半|轻)正侧[脸面]|大侧脸|背对(?:镜头|画面|机位)|纯背影/u;

function hasRiskyLipPose(body) {
  return body.normalize('NFKC').replace(/‘[^’]*’/gu, '').split(/[。;!\n]/u).some(sentence => {
    if (/(?<![\d.])90\s*[°度]\s*(?:正?侧[脸面影]?)?\s*剪影/u.test(sentence)) return false;
    return collectNonNegatedMatches(sentence, DIR_PROFILE_OR_BACK_RE).some(hit => {
      const angle = hit.match(/\d+(?:\.\d+)?/u);
      return !angle || (Number(angle[0]) > 30 && Number(angle[0]) <= 180);
    });
  });
}
const DIR_STATIC_APPEARANCE_RE = /身穿|身着|穿着|衣着|留着[^，。；\n]{1,8}发|一头[^，。；\n]{1,8}发|乌黑[^，。；\n]{1,6}发|短黑碎发|长发披肩|五官(?:立体|精致|俊朗|清秀|冷峻|深邃)|面容(?:冷峻|清秀|精致|俊朗|沧桑)|内搭[^，。；\n]{1,8}(?:衫|衣)|浓眉大眼|剑眉星目|脚踏[^，。；\n]{1,8}靴|腰系[^，。；\n]{1,8}带/gu;
const DIR_GROSS_MOTOR_GROUPS = [
  ['起立跃起', /猛地起身|骤然起身|站起身|纵身跃起|腾空跃起/u],
  ['狂奔疾冲', /狂奔|疾冲|飞奔|猛冲向|冲刺/u],
  ['翻滚滑铲', /就地翻滚|侧滚|扑倒|滑铲/u],
  ['攀爬上树', /攀爬|爬上|蹿上[^，。]{0,6}(?:树|高枝|屋顶|岩壁)/u],
  ['急转折返', /猛然转身|急转身|回身折返|调头狂奔/u],
  ['重击劈刺', /挥刀劈|抡起[^，。]{0,8}(?:砸|劈|砍)|狠狠突刺|飞踹/u],
];

// 分镜核查和正文剥离共用职责标题，防止样音台词计入实际表演。
const DIR_REF_SECTION_RE = /【参考(?:资产|素材|绑定|角色|图音|职责)[^】\n]*】/u;
const DIR_REF_LABEL_RE = /参考(?:素材)?(?:职责|分配|绑定)[：:]/u;

function startsShotAfterReference(line) {
  const text = line.normalize('NFKC');
  if (/^【[^】\n]+】\s*仅供参考[。.]?$/u.test(text)) return false;
  if (/^(?:【|(?:动作|画面|镜头|表演|时间线)\s*:|第?\s*[\d一二三四五六七八九十百零两]+\s*拍|\d+(?:\.\d+)?\s*(?:s|秒钟?)?\s*[—\-–~至])/iu.test(text)) return true;
  const mode = text.search(/[\[〔](?:画内开口|开口|闭口|画外|OS|心声)/iu);
  return mode >= 0 && !/(?:样音|音色示例|参考台词|样例|试音)/u.test(text.slice(0, mode));
}

function 剥离行内参考职责句(afterHeader) {
  // 按句号「。」拆分同一自然段，仅剥离声明参考图音职责的句子，保留后续同行画面与运镜正文
  const sentences = String(afterHeader || '').split(/(?<=。)/u);
  let idx = 0;
  while (idx < sentences.length) {
    const s = sentences[idx].trim();
    if (!s) {
      idx++;
      continue;
    }
    const startsWithTimeOrCam = /^(?:\d+(?:\.\d+)?\s*[—\-–~～至]\s*\d|【|固定|全景|远景|大远景|中景|中近景|近景|特写|大特写|过肩|肩后|镜头|机位|画面)/u.test(s);
    const looksLikeRefDuty = /(?:@(?:图片|音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\})[^。]{0,40}(?:用于|定|取|剥离|不采用|为准|提供|锚定)/u.test(s)
      || (!startsWithTimeOrCam && idx === 0 && /(?:@(?:图片|音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\})/u.test(s) && !/\[(?:画内开口|闭口心声|画外系统|画外公告)\]/u.test(s));
    if (looksLikeRefDuty) {
      idx++;
    } else {
      break;
    }
  }
  return sentences.slice(idx).join('').trimStart();
}

export function 剥离参考职责头(prompt) {
  const lines = String(prompt ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept = [];
  let inSection = false;
  let inRefBlock = false;
  for (const line of lines) {
    const t = line.trim();
    const heading = line.match(DIR_REF_SECTION_RE);
    if (heading) {
      const before = line.slice(0, heading.index).trimEnd();
      if (before) kept.push(before);
      inSection = true;
      inRefBlock = false;
      continue;
    }
    if (inSection) {
      if (!startsShotAfterReference(t)) continue;
      inSection = false;
    }
    if (inRefBlock) {
      if (!t || /^(?:\d|主体|场景|攻防|【)/u.test(t)) {
        inRefBlock = false;
      } else if (/^@(?:图片|音频|视频)\d+|^\{\{\s*ref\s+\d+\s*\}\}/u.test(t)) {
        continue;
      } else {
        inRefBlock = false;
      }
    }
    // 兼容首行单段式自然导演段写法：如「6 秒，16:9，1080p。参考素材职责：@图片1 定林默，剥离白底。固定近景...」
    const inlineMatch = line.match(DIR_REF_LABEL_RE);
    if (inlineMatch && inlineMatch.index !== undefined) {
      const before = line.slice(0, inlineMatch.index).trimEnd();
      const after = line.slice(inlineMatch.index + inlineMatch[0].length).trimStart();
      if (!after) {
        if (before) kept.push(before);
        inRefBlock = true;
      } else {
        const tailShotBody = 剥离行内参考职责句(after);
        const joined = [before, tailShotBody].filter(Boolean).join(' ');
        if (joined) kept.push(joined);
      }
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').trim();
}

// 只核画面线索。原话、参考图上已有的状态和场外音都不能充当一次在画面里完成的动作。
export function visualText(prompt) {
  return 剥离参考职责头(prompt).normalize('NFKC')
    .replace(/【(?:声音|配音|音效|同期声|画外音|旁白|心声|对白|参考资产|参考职责|画面边界|负面约束|限制|禁语)】[\s\S]*?(?=\n\s*【|$)/gu, '\n')
    .replace(/^(?:限制|约束|禁语|负面约束|对白|声音|台词|音效|画外音|旁白|心声|同期声)\s*:.*$/gmu, '')
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|‘[^’]*’|\{\{[^}]*\}\}|\{[^{}\n]*\}|@(?:图片|视频|音频)\d+/gu, ' ')
    .replace(/(?:严禁|禁止|不要|不得|避免|切勿|不可|不拍|不再|禁用|不许|无需|不准|不使用|不采用|(?:不|无|未)(?=再|出现|甩|推|拉|跟拍|环绕|横移|急|高速|快速|大幅|钉|击中|刺|抽|拔|起身|转身|回头))[^,。;!?\n]*/gu, ' ');
}

// 镜内切回另一空间时，后一段人物的眼神和露脸都不能算在前一段。
const EYE_TURN_RE = /(?:眼神|目光|视线|眼底|瞳孔)[^,。;!?\n]{0,12}(?:转|变|移|闪|掠过|颤|收|躲|亮|暗|凝|定|落|抬|避|缩|松)|(?:看清|读出|捕捉|特写)[^,。;!?\n]{0,8}(?:眼神|眼睛|目光|双眼)/u;
export function hiddenEyeTurn(visual, source, offsets) {
  if (!EYE_TURN_RE.test(source ?? visual)) return false;
  let end = 0;
  return visual.split(/(?=硬切|切至|切回|切到|切入|骤切|转场|反打)/u).some(part => {
    const start = end;
    end += part.length;
    const matched = offsets ? offsets.filter(pos => pos >= start && pos < end).length >= 2 : EYE_TURN_RE.test(part);
    if (!matched) return false;
    const back = part.search(/纯背[面影]|背[对向](?:着)?(?:镜头|机位)|(?:只拍|只见|全程|始终)(?:是|拍)?背影/u);
    const turn = part.search(EYE_TURN_RE);
    if (back < 0 || (turn >= 0 && turn < back)) return false;
    const before = part.slice(back, turn < 0 ? undefined : turn).replace(/(?:不|未|没|没有)(?:再|曾)?(?:露脸|回头|转身|转脸|露出(?:正脸|侧脸|眼睛))/gu, '');
    return !/回头|转(?:过)?(?:头|身|脸)|回眸|转正|正脸|侧脸|露脸|露出[^,。;!?\n]{0,6}眼|镜中|倒影/u.test(before);
  });
}

// 只数能落到画面的主动变化。同类动作跨秒重述、受力反馈和收势不另起一击。
const ACTION_CHANGE_RE = /(?<draw>抽[出尽净]|拔出|拔刀|拔剑|取出|接住|夺过)|(?<switch>换手|换到[左右]手)|(?<handoff>递给|交给|递出)|(?<rise>翻身跃起|站起身|起身|腾身跃起)|(?<turn>折返|转身)|(?<step>跨[步出]|换脚|侧滚|翻滚)|(?<hit>猛钉|钉[进入牢紧回住]|(?<!反)打中(?!近景|景)|[击砸踢踹劈斩刺射扫捅扎]中|[刺扎捅][进入穿]|[拳脚刀剑矛][^,。;!?\n]{0,5}(?:砸在|打在|落在|击在|踹在|劈在)|劈断|命中)/gu;
function actionChanges(visual) {
  const text = visual.replace(/【(?:场景与起始状态|起始状态|起态|首帧|终止状态|终态|尾帧|光线与风格|摄影机|机位|运镜)】[\s\S]*?(?=【|$)/gu, '\n');
  let last, lastSide, primaryHits = 0, changeCount = 0;
  for (const clause of text.split(/[,。;!?\n]/u)) {
    if (/被|余势|反震|回震|回弹|反作用|冲力|惯性|同一击|仍然|已经|次要命中|未能|没有|未曾|落空|险些|未命中|不命中/u.test(clause)) continue;
    let previousEnd = 0;
    for (const m of clause.matchAll(ACTION_CHANGE_RE)) {
      const kind = Object.keys(m.groups).find(k => m.groups[k]);
      const followup = /又|再|接着|随后|紧接|另|第[二三四五2-5]|补上/u.test(clause.slice(previousEnd, m.index));
      previousEnd = m.index + m[0].length;
      if (kind === 'draw' && last === 'hit' && m[0] === '拔出' && !followup && !/另|最后|第[二三四五2-5]/u.test(clause)) continue;
      if (kind === 'hit') {
        const side = clause.slice(m.index).match(/([左右远近])(?:侧|前|后)?(?:肩|臂|腿|胸|肋|拳|脚)/u)?.[1];
        if (last === 'hit' && !followup && !(side && lastSide && side !== lastSide)) continue;
        lastSide = side;
        primaryHits++;
      } else if (last === kind) continue;
      last = kind;
      changeCount++;
    }
  }
  return { primaryHits, changeCount };
}

// 接受剧本交接时沿用的声态标签，支持音色词写在槽后括号或含音色特征的短词中，只规范分析副本。
export const INLINE_VOICE_DESC_SRC =
  '(?:[ \\t　]*(?:的[ \\t　]*)?(?:音色|声线|嗓音))?'
  + '(?:[ \\t　]*(?:[（(][^（）()\\n「」“”"]{1,48}[)）]|(?:(?!(?:例句|样音|作背景|背景音|环境音|环境声|音效|配乐|音乐|拟音|汽笛|钟声|风声|雨声|铃声|门声|脚步|伴随|播报))(?=[^\\s，,。；;：:！？!「」“”"\\[\\]〔〕（）()]{0,20}(?:女声|男声|童声|嗓音|声底|清脆|低沉|温润|沙哑|冷冽|轻柔|浑厚|急切|微带|克制|偏低|偏高))[^\\s，,。；;：:！？!「」“”"\\[\\]〔〕（）()]{2,24})))?';
const DELIVERY_SLOT_RE = new RegExp(
  '(?:以|用|取|绑定|参考)?\\s*(?:@音频\\d+|\\{\\{\\s*ref\\s+\\d+\\s*\\}\\})' + INLINE_VOICE_DESC_SRC + '(?=\\s*\\[画内开口\\])', 'giu',
);

const SPEAKER_DELIVERY_SUFFIX_RE =
  /(?:[，,\s]*(?:以\s*(?:@(?:音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\})[^，,。！？!；;\n\[]{0,20})?[，,\s]*(?:低声|沉声|轻声|高声|冷声|厉声|柔声|哑声|嘶声|缓声|大声|冷笑着?|哽咽着?|笑着|咬牙|怒喝|低语|喝道|说道|开口)?)+$/u;
const NON_SPEAKER_TOKEN_RE =
  /^(?:同时|随即|接着|此时|随后|突然|猛地|低声|沉声|轻声|高声|冷声|厉声|开口|声音|画面|镜头|机位|全景|中景|中近景|近景|特写|固定|平稳|男声|女声|少年音|青年音|老年音)$/u;
const CLAUSE_LEADING_PREFIX_RE =
  /^(?:@(?:图片|音频|视频)\d+\s*|\{\{\s*ref\s+\d+\s*\}\}\s*|\d+(?:\.\d+)?\s*[—\-–~～至]\s*\d+(?:\.\d+)?\s*(?:s|秒)\s*[：:\s]*|(?:固定|平稳|三脚架)?(?:大远景|远景|全景|中景|中近景|近景|大特写|特写|过肩|肩后)[^，,。；\n]{0,8}[，,。：\s]*|(?:画左|画右|画面左侧|画面右侧|前景|中景|后景|左侧|右侧|身旁|对面|此时|随即|随后|紧接着|同时)\s*)+/u;
const ON_CAM_SPEECH_CUE_RE =
  /\[画内开口\]|(?<!闭口|无声|心中|心底|脑海|画外)(?:(?:张嘴|张口|开口|沉声|低声|冷声|厉声|高声|放声|怒|咬牙)(?:开口)?(?:说道|问道|答道|喊道|喝道|怒喝|暴喝|厉喝|说|道|问|答|喝|喊)|(?:回应|急喊|急说|快答|怒吼|嘶吼|咆哮|说道|问道|答道|喊道|喝道|怒喝|暴喝|厉喝|笑道|骂道|冷嘲|追问|反问))(?:中文|普通话)?[：:\s]*(?=[“"「『{])/gu;

function 统计画内开口轮次与说话人(raw) {
  const speakers = new Set();
  let turnCount = 0;
  for (const m of String(raw || '').matchAll(ON_CAM_SPEECH_CUE_RE)) {
    const pos = m.index ?? 0;
    const beforeAll = raw.slice(Math.max(0, pos - 90), pos);
    const sentence = (beforeAll.split(/[。！？!；;\n”"」』]/u).at(-1) || '').trim();
    if (/\[(?:闭口心声|闭口\s*OS|OS|画外系统|画外公告|画外)\]|闭口|默念|画外|系统[^，。]{0,6}播报|宇宙意志/iu.test(sentence)) {
      continue;
    }
    turnCount += 1;
    if (!sentence) continue;
    const stripped = sentence.replace(SPEAKER_DELIVERY_SUFFIX_RE, '').trim();
    const clauses = stripped.split(/[，,]/u).map(s => s.trim()).filter(Boolean);
    let candidate = null;
    // 先尝试紧邻分句末尾或分句主语（如「林默」），若紧邻分句为纯动作（如「执筷夹菜」「拍桌」）则回溯本句首分句主语
    for (let i = clauses.length - 1; i >= 0; i--) {
      const cleaned = clauses[i]
        .replace(CLAUSE_LEADING_PREFIX_RE, '')
        .replace(/@(?:图片|音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\}/gu, ' ')
        .trim();
      if (!cleaned) continue;
      const headMatch = cleaned.match(/^([\p{Script=Han}A-Za-z0-9]{2,6}?)(?:(?=上前|退后|一步|执|夹|拍|抬|按|握|攥|转|看|望|盯|走|迈|站|坐|蹲|靠|俯|仰|侧|点|挑|皱|蹙|冷笑|微微|猛地|缓缓|正|以\b)|$)/u);
      const tok = (headMatch ? headMatch[1] : (cleaned.length <= 5 ? cleaned : '')).trim();
      if (tok.length >= 2 && !NON_SPEAKER_TOKEN_RE.test(tok) && !/^(?:执筷|夹菜|拍桌|抬头|低头|转身|起身|迈步|握紧|按住|上前|退后)/u.test(tok)) {
        candidate = tok;
        break;
      }
    }
    if (candidate) speakers.add(candidate);
  }
  return { speakers, turnCount };
}

function 估算画内开口净字数(raw, fallbackSpokenChars) {
  let onCamChars = 0;
  let sawExplicitMode = false;
  let lastEnd = 0;
  for (const qm of String(raw || '').matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」|『([^』]+)』/gu)) {
    const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? '').trim();
    const start = qm.index ?? 0;
    const before = (raw.slice(Math.max(lastEnd, start - 48), start).split(/[。！？!；;\n]/u).at(-1) || '');
    lastEnd = start + qm[0].length;
    if (/\[(?:闭口心声|闭口\s*OS|OS|画外系统|画外公告)\]|闭口心声|贴耳心声|心中默念|系统[^。]{0,6}播报|宇宙意志/iu.test(before)) {
      sawExplicitMode = true;
      continue;
    }
    if (/\[画内开口\]|张嘴(?:开口)?说|开口说|开口道|(?<!闭口|无声)(?:说道|问道|答道|喊道|喝道|厉喝|怒喝|暴喝|冷声道|沉声说道|低声说道|高声喊道)/u.test(before)) {
      sawExplicitMode = true;
      onCamChars += inner.replace(/[\s\u3000，,。\.！!？?、；;：:—\-–…·]/gu, '').length;
    }
  }
  return sawExplicitMode ? onCamChars : fallbackSpokenChars;
}

/**
 * 扫描单条视频提示词的导演级 P1 视听与防崩风险（不依赖外部模块，供 导演体检 与 盲审导出 复用）。
 */
export function 扫描镜头导演信号({
  seg = 'UNKNOWN',
  prompt = '',
  promptNoDlg = '',
  visual = visualText(promptNoDlg || prompt),
  doubleLock = false,
  muteConflictBlocked = false,
  refs = [],
  duration = null,
  mode = '',
  channel = '',
  modelLabel = '',
  spokenChars = 0,
  resolution = '',
} = {}) {
  const raw = String(prompt ?? '').replace(/\r\n?/g, '\n').trim();
  const noDlg = String(promptNoDlg || raw);
  const bodyNoDlg = 剥离参考职责头(noDlg);
  const dur = (duration !== null && duration !== undefined && duration !== '' && Number.isFinite(Number(duration)))
    ? Number(duration)
    : null;
  const refList = Array.isArray(refs) ? refs : [];
  const warnings = [];
  const tags = [];

  if (doubleLock && (DIR_AGGRESSIVE_CAM_RE.test(visual) || LOCKED_CAM_MOVE_RE.test(visual))) {
    warnings.push('[双锁运镜待核] ' + seg + ' 首尾双锁宜固定机位或仅作极微移动，大幅运镜容易偏离两端构图');
    tags.push('[双锁运镜待核]');
  }
  const slopHits = collectUniqueMatches(bodyNoDlg, DIR_ANTISLOP_RE);
  if (slopHits.length) {
    warnings.push(`[视听虚词脱水] ${seg} 含不可拍空评价/感觉词：${slopHits.join('、')} → 改用具体机位、物理光源与材质动作（参 01 分册第五节）`);
    tags.push(`[虚词:${slopHits.slice(0, 3).join(',')}]`);
  }
  const resultHits = collectUniqueMatches(bodyNoDlg, DIR_RESULT_ACT_RE);
  if (resultHits.length) {
    warnings.push(`[结果表演词] ${seg} 含不可演抽象心理词：${resultHits.join('、')} → 改用具体躯体与视线动作（如呼吸骤停、手指松紧、视线错开、脚步顿住等，忌复读单一套话）`);
    tags.push(`[结果词:${resultHits.slice(0, 2).join(',')}]`);
  }
  const eyeHits = [...collectNonNegatedMatches(bodyNoDlg, DIR_RED_TEAR_RE), ...collectNonNegatedMatches(bodyNoDlg, DIR_LIGHT_EYE_RE)];
  if (eyeHits.length) {
    warnings.push(`[激光眼/红眼泪风险] ${seg} 命中彩光入瞳或发光眼词：${eyeHits.join('、')} → 写实人像建议将彩光落颧骨/眉弓（若为奇幻瞳术/异兽设定可忽略）`);
    tags.push('[⚠️激光眼风险]');
  }
  const coordHits = collectUniqueMatches(bodyNoDlg, DIR_WORLD_COORD_RE);
  if (coordHits.length) {
    warnings.push(`[世界坐标泄露] ${seg} 正文含纯罗盘方位词：${coordHits.join('、')} → 建议按当前机位译为画左/画右、前/中/后景`);
    tags.push(`[世界坐标:${coordHits[0]}]`);
  }
  const negHits = collectUniqueMatches(bodyNoDlg, DIR_NEG_ACT_RE);
  if (negHits.length) {
    warnings.push(`[否定词反向召唤风险] ${seg} 命中易被视频模型反向生成的否定表达：${negHits.join('、')} → 建议改用正向动作或借位描写`);
    tags.push(`[否定词:${negHits.slice(0, 2).join(',')}]`);
  }
  const freezeHits = collectUniqueMatches(bodyNoDlg, DIR_FREEZE_ACT_RE);
  if (freezeHits.length) {
    warnings.push(`[后期顿帧词提醒] ${seg} 含「${freezeHits.join('、')}」→ 若追求干脆顿帧定格，建议交 OpenFilm 后期裁帧更可控`);
  }
  const internalLabelHits = collectUniqueMatches(bodyNoDlg, DIR_INTERNAL_LABEL_RE);
  if (internalLabelHits.length) {
    warnings.push(`[内部拆拍标签泄露] ${seg} 正文残留案头标签：${internalLabelHits.join('、')} → 请改为自然动作与停顿描写`);
    tags.push('[⚠️内部标签泄露]');
  }
  const vfxFaceHits = collectUniqueMatches(bodyNoDlg, DIR_VFX_FACE_OCCLUDE_RE);
  if (vfxFaceHits.length) {
    warnings.push(`[高能特效糊脸风险] ${seg} 描写「${vfxFaceHits[0]}」易致五官融化崩坏 → 高能粒子/电弧须保持在人物五官与手部干净剪影轮廓之外`);
    tags.push('[⚠️特效糊脸]');
  }
  const audRefs = refList.filter(r => r.mediaType === 'audio');
  const crowdHits = collectUniqueMatches(bodyNoDlg, DIR_CROWD_CHEER_RE);
  const crowdSilentOrForeign = /无声|静默|隔窗|玻璃外|远景剪影|海外|外网|欧美/u.test(bodyNoDlg);
  if (crowdHits.length && !crowdSilentOrForeign && audRefs.length === 0 && (spokenChars === 0 || !/中文|普通话|国人/u.test(raw))) {
    warnings.push(`[群戏人声语种提醒] ${seg} 出现「${crowdHits[0]}」且未绑参考音/中文短句 → 若需中文台词欢呼建议补前景中文短句防飙外语`);
    tags.push('[⚠️群戏缺中文短句]');
  }
  const hasSameLineJoyClosedConflict = bodyNoDlg.split(/\n+/u).some(line => DIR_STRONG_JOY_RE.test(line) && DIR_CLOSED_LIPS_RE.test(line));
  if (hasSameLineJoyClosedConflict) {
    warnings.push(`[强喜悦闭唇冲突] ${seg} 在同一动作拍内同时写了强喜悦大笑与闭唇约束（易出僵笑，建议放松唇线或分拍写）`);
    tags.push('[⚠️强喜悦闭唇]');
  }

  const hasYanYiCue = /颜艺|翻白眼|石化|瞳孔地震|下巴脱臼|风火轮|崩颜|破功|五官变形|夸张变形|舌头伸长|凸眼/u.test(bodyNoDlg);
  if (hasYanYiCue) {
    const hasHardCutBack = /硬切回写实|秒切(?:回)?写实|瞬间切回写实|直接硬切回/u.test(bodyNoDlg);
    const hasFakeOcclusion = /(?:树叶|草叶|手掌|双手|衣袖|手臂)[^。；\n]{0,14}(?:挡脸|捂脸|埋进|遮住脸|掩面)[^。；\n]{0,22}(?:抬头|放下|移开|切回|变回|恢复)/u.test(bodyNoDlg);
    const hasElasticReset = /重眨|闭眼\s*[2-5二三四五]\s*帧|抿唇|清嗓|轻咳|咽口水|呼(?:出)?(?:一口)?白气|五官肌肉[^。；\n]{0,12}(?:收紧|回弹|松弛|复位)|双锚帧|弹性回弹/u.test(bodyNoDlg);
    if (hasHardCutBack || (hasFakeOcclusion && !hasElasticReset)) {
      warnings.push(`[颜艺硬切或刻意挡脸提醒] ${seg} 颜艺收尾采用生硬硬切或刻意拿物挡脸变脸 → 建议改走无遮挡「收放自如」：常规颜艺同镜写实起拍借「重眨眼+抿唇轻咳清嗓/呼白气沉肩」0.6–0.9s 露脸弹性回正；极限变形用同构图原位双锚帧连续回弹`);
      tags.push('[⚠️颜艺收功生硬]');
    }
  }

  const uiRefs = refList.filter(r => r.mediaType === 'image' && DIR_UI_FILE_RE.test(r.file || '') && !/净底母版|空台|底板|空框|母版|空景|背景/u.test(r.file || ''));
  if (uiRefs.length >= 2) {
    warnings.push(`[单镜多UI串字风险] ${seg} 同镜绑定 ${uiRefs.length} 张带字 UI 图（${uiRefs.map(x => x.file).join(' + ')}）→ 极易变形串字，建议拆为单卡稳镜逐张直出`);
    tags.push(`[⚠️双UI碰撞:${uiRefs.length}张]`);
  }
  const hasFemaleRef = audRefs.some(r => DIR_FEMALE_AUDIO_RE.test(r.file || ''));
  const hasMaleRef = audRefs.some(r => DIR_MALE_AUDIO_RE.test(r.file || ''));
  if (hasFemaleRef && !hasMaleRef && DIR_MALE_CROWD_RE.test(bodyNoDlg) && /欢呼|喊|呐喊|画内开口/u.test(raw)) {
    warnings.push(`[男女声混绑串音风险] ${seg} 仅绑定女声参考音频但正文含男性群戏/开口 → 极易女声污染男群戏，建议拆镜隔离音色`);
    tags.push('[⚠️男女声串音]');
  }
  if (!muteConflictBlocked && DIR_MUTE_CLIP_RE.test(noDlg) && (audRefs.length > 0 || spokenChars > 0 || /\[(?:画外系统|闭口心声|画外公告|画内开口)\]/u.test(raw))) {
    warnings.push(`[声画指令自相矛盾] ${seg} 正文写「全程无人声/纯现场自然声」，却同时绑定参考音频或包含直出人声台词`);
    tags.push('[⚠️默片指令冲突]');
  }
  const isOmniNoStartLock = String(mode || '').trim().toLowerCase() === 'omni2video'
    && !/(?:承接|基于)\s*(?:@图片\d+|\{\{ref\s+\d+\}\})\s*首帧|以\s*(?:@图片\d+|\{\{ref\s+\d+\}\})\s*为首帧/u.test(raw);
  const isExplicitI2v = !isOmniNoStartLock && (
    refList.some(r => r.isKeyFrame)
    || /(?:承接|基于)\s*(?:@图片\d+|\{\{ref\s+\d+\}\})\s*首帧|以\s*(?:@图片\d+|\{\{ref\s+\d+\}\})\s*为首帧/u.test(raw)
  );
  const staticAppHits = isExplicitI2v ? collectUniqueMatches(bodyNoDlg, DIR_STATIC_APPEARANCE_RE) : [];
  if (isExplicitI2v && ((refList.some(r => r.isKeyFrame) && dur !== null && dur <= 12 && bodyNoDlg.length > 850) || staticAppHits.length >= 2)) {
    warnings.push(`[I2V 静态复述偏重] ${seg} 已绑定首帧 KF 但正文仍复述静态外貌（${staticAppHits.length >= 2 ? staticAppHits.slice(0, 3).join('、') : `${bodyNoDlg.length} 字`}）→ I2V 严禁复述首帧静态外貌，专注首帧起跳后的动态变化`);
    tags.push('[⚠️I2V复述静貌]');
  }

  if (hiddenEyeTurn(visual)) {
    warnings.push('[眼神转折待核] ' + seg + ' 纯背面看不清眼神转折，可在转折前转到能看见眼睛的一侧');
    tags.push('[眼神转折待核]');
  }
  const speechQuotes = [];
  const speechScanText = 剥离参考职责头(raw)
    .replace(/【(?:声音|配音|音效|同期声|参考资产|参考职责|负面约束|限制|禁语)】[\s\S]*?(?=\n\s*【|$)/gu, '\n')
    .replace(/[“"「『][^”"」』\n]*[”"」』]/gu, m => `\x01Q${speechQuotes.push(m) - 1}\x02`)
    .replace(/(?:〔(?:画内)?开口〕|\[开口\])/gu, '[画内开口]')
    .replace(DELIVERY_SLOT_RE, '')
    .replace(/(?:严禁|禁止|不要|不得|避免|切勿|不可|不拍)[^，,。；;！？!\n]*/gu, ' ')
    .replace(/\x01Q(\d+)\x02/gu, (_, i) => speechQuotes[Number(i)]);
  const onCamStats = 统计画内开口轮次与说话人(speechScanText);
  const onCamTurns = Math.max((raw.match(/\[画内开口\]/gu) || []).length, onCamStats.turnCount);
  const onCamSpeakers = onCamStats.speakers;
  const onCamSpokenChars = 估算画内开口净字数(raw, spokenChars);
  const leadSlice = bodyNoDlg.slice(0, 140);
  const isTightCloseUp = /(?:大特写|特写|(?<!中)近景)/u.test(leadSlice) && !/全景|远景|中景|过肩|肩后/u.test(bodyNoDlg.slice(0, 60));
  if (isTightCloseUp && onCamSpokenChars >= 8 && (onCamTurns > 0 || /张嘴(?:开口)?说|开口说|开口道/u.test(raw)) && hasRiskyLipPose(bodyNoDlg)) {
    warnings.push(`[吃重口型角度防崩] ${seg} 近景/特写画内开口 ${onCamSpokenChars} 字，侧脸角度可能过大或背身，请核对说话时是否正面或 ≤30° 微侧`);
    tags.push('[⚠️大侧脸吃重口型]');
  }

  const isMagi = /magi/iu.test(channel) || /magi/iu.test(modelLabel);
  const isSeedanceOrVeo = /toonflow|seedance|即梦|veo/iu.test(channel) || /seedance|即梦|veo/iu.test(modelLabel);
  const isHappyWan = !isMagi && (
    /happywan|\bwan\b/iu.test(channel)
    || /happywan|\bwan\b/iu.test(modelLabel)
    || (!isSeedanceOrVeo && (/oiioii/iu.test(channel) || /oiioii/iu.test(modelLabel)))
  );
  const shortSweetMax = Number(DEFAULT_PROMPT_POLICY.短镜推荐甜区?.[1]) || 800;
  const shortWarnMax = Math.round(shortSweetMax * 1.1875);
  const longBenchSec = Number(DEFAULT_PROMPT_POLICY.分集镜数与碎度?.长段基准秒) || 12;
  const isHappyWanHoloCall = isHappyWan && /全息(?:光幕|虚屏|视讯|连线)|跨界.*连线|视讯光窗/u.test(noDlg);
  let hitLongFineHand = false;
  if (dur !== null && dur >= longBenchSec) {
    // 接触词只提示核对可读性。已经明报的精确接触另由模式和时长校验。
    const longRedlines = [];
    if (dur >= 20 && DIR_RIGID_COMBAT_LONG_RE.test(bodyNoDlg)) {
      warnings.push(`[长段接触待核] ${seg} 确认发力路径、接触和受力后果能看清。需要锁定终态再选刚体接触并核对前后镜。`);
    }
    const bodyRawForUi = 剥离参考职责头(raw);
    const hasPhysicalPlaque = /(?:牌匾|大匾|烫金匾|中文标牌)(?:[：:\s]*[“"「『]|[^。！？\n]{0,14}(?:大字|字样|文字|中文|汉字))/u.test(bodyRawForUi);
    const uiCardMentions = bodyRawForUi.match(/鉴别(?:卡|框|面板)|鉴定(?:卡|框|面板)|识别(?:框|面板)|结算(?:卡|面板)|全息(?:面板|界面|字卡|提示框)|抽奖(?:面板|轮盘|界面)/gu) || [];
    const hasMultiUiCard = uiRefs.length >= 2 || new Set(uiCardMentions).size >= 2;
    if (hasPhysicalPlaque || hasMultiUiCard) {
      longRedlines.push('拆短②实体牌匾或≥2卡带字UI');
    }
    const hasFineHand = DIR_LONG_FINE_HAND_RE.test(bodyNoDlg);
    hitLongFineHand = hasFineHand;
    const hasThreePlusOnCam = onCamSpeakers.size >= 3 && !isHappyWanHoloCall;
    if (hasFineHand || hasThreePlusOnCam) {
      const details = [];
      if (hasFineHand) details.push('精细手部小道具');
      if (hasThreePlusOnCam) details.push(`${onCamSpeakers.size}角开口防串音`);
      longRedlines.push(`拆短③${details.join('/')}`);
    }
    if (longRedlines.length) {
      warnings.push(`[长段触发拆短红线] ${seg} (${dur}s) 命中 ${longRedlines.join('、')} → 评估单拆（实体牌匾/多卡 UI/精细手部拆 4–7s 稳镜，≥3 角开口拆 ≤2 人镜）`);
      tags.push(dur >= 20 ? `[⚠️20s触红线:${longRedlines.length}项]` : `[⚠️长段触红线:${longRedlines.length}项]`);
    }
  }
  if (dur === null || dur < 20) {
    if (dur !== null && dur > 8 && dur < longBenchSec && onCamSpeakers.size >= 3 && !isHappyWanHoloCall) {
      warnings.push(`[长段触发拆短红线] ${seg} (${dur}s) 命中 拆短③${onCamSpeakers.size}角开口防串音 → 建议拆 ≤2 人镜`);
      tags.push('[⚠️长段触红线:1项]');
    }
    if (!hitLongFineHand && DIR_FINE_INTERACT_RE.test(bodyNoDlg) && DIR_AGGRESSIVE_CAM_RE.test(visual)) {
      warnings.push(`[精细交互非稳镜] ${seg} 含牌匾/全息大字或精细手部交互却配大幅动镜 → 建议改固定/极缓稳机位并单拆 4–7s 稳镜`);
      tags.push('[⚠️精细交互晃镜]');
    }
    if (!hitLongFineHand && (uiRefs.length > 0 || DIR_FINE_INTERACT_RE.test(bodyNoDlg)) && onCamTurns >= 2 && onCamSpeakers.size >= 2) {
      warnings.push(`[精细交互混塞多角口型] ${seg} 同镜混塞带字 UI/精细手部交互与 ${onCamSpeakers.size} 角交替画内开口 → 极易糊字或穿模，须将精细交互单拆 4–7s 纯稳镜`);
      tags.push('[⚠️UI/手部混多角口型]');
    }
    if (dur !== null && dur <= 6) {
      const hitMotorGroups = DIR_GROSS_MOTOR_GROUPS.filter(([, re]) => re.test(visual)).map(([name]) => name);
      if (hitMotorGroups.length >= 4) {
        warnings.push(`[短镜动作拓扑过载] ${seg} (${dur}s) 单条极短镜连塞 ${hitMotorGroups.length} 类全身大位移（${hitMotorGroups.join('→')}）→ 建议按「一镜一核心动作」拆镜防肢体崩坏`);
        tags.push(`[⚠️动作过载:${hitMotorGroups.length}步]`);
      }
    }
    if (dur !== null && !isLongDirectorPrompt(dur, noDlg) && raw.length > shortWarnMax) {
      warnings.push(`[短镜偏长] ${seg} (${dur}s) 正文 ${raw.length} 字超出短镜预警线 ${shortWarnMax} 字（推荐甜区 ≤ ${shortSweetMax} 字，建议删冗词保焦点）`);
    }
  }

  if (channel === 'toonflow_seedance25') {
    const hasDuties = DIR_REF_SECTION_RE.test(raw) || DIR_REF_LABEL_RE.test(raw)
      || /\{\{\s*ref\s+\d+\s*\}\}[^。；\n]{0,16}(?:用于|用作|锚定|提供|为准)/u.test(raw);
    if (refList.length && !hasDuties) {
      warnings.push('[Seedance 参考职责] ' + seg + ' 已绑参考，请在开头写清各槽提供的角色外形、场景或音色');
      tags.push('[缺参考职责]');
    }
    if (dur !== null && dur >= 6) {
      // 仅比较独立成行的动作段，剔除声音总窗；短促的动作细分不按完整子拍处理。
      const action = bodyNoDlg.normalize('NFKC').replace(/【(?:声音|配音|音效|摄影机|光线与风格)】[\s\S]*?(?=\n\s*【|$)/gu, '');
      const spans = [...action.matchAll(/^[ \t]*(?:第?[ \t]*[\d一二三四五六七八九十百零两]+[ \t]*拍[：: \t]*)?(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[—\-–~至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)[：:\s]/gimu)];
      const long = spans.filter(m => Number(m[2]) - Number(m[1]) > 10.05);
      if (long.length) {
        warnings.push('[Seedance 子拍偏长] ' + seg + ' 动作段 ' + long.map(m => m[1] + '–' + m[2] + 's').join('、') + '，建议按自然动作拆成 6–10s 子拍');
        tags.push('[子拍偏长]');
      }
    }
  }
  if (isHappyWan || isMagi) {
    const labelName = isMagi ? 'Magi-2' : 'HappyWan';
    const firstLine = (raw.split('\n')[0] || '').normalize('NFKC');
    const expectedRes = /^(?:720p|1080p)$/iu.test(String(resolution || '').trim())
      ? String(resolution).trim().toLowerCase()
      : '1080p';
    if (!isMagi) {
      const missing = [];
      if (!/^\d+(?:\.\d+)?\s*(?:s|秒钟?)(?!\s*(?:至|[-–—~]))/iu.test(firstLine)) missing.push('秒数');
      if (!/\b(?:16\s*:\s*9|9\s*:\s*16)\b/u.test(firstLine)) missing.push('画幅');
      const expectedResRe = expectedRes === '720p' ? /\b720\s*p\b/iu : /\b1080\s*p\b/iu;
      if (!expectedResRe.test(firstLine)) missing.push(expectedRes);
      if (missing.length) {
        warnings.push('[HappyWan 首行缺项] ' + seg + ' 首行缺少' + missing.join('、') + '，请按本剧画幅与生成分辨率核对');
        tags.push('[首行缺项]');
      }
    }
    if (/\b24\s*fps\b/iu.test(firstLine)) {
      warnings.push(
        isMagi
          ? `[Magi-2 无效帧率] ${seg} 首行写了 24fps（历史 Magi-2 原生输出 25fps 由后期统一转 24fps，首行只写「X 秒，16:9，1080p。」）`
          : `[HappyWan 无效帧率] ${seg} 首行写了 24fps（HappyWan 默认按 24fps 交付，首行只写「X 秒，<16:9|9:16>，${expectedRes}。」）`,
      );
      tags.push('[⚠️首行24fps]');
    }
    const intentionalCut = hasIntentionalInternalCut(noDlg);
    const isLongMultiShot = !isMagi && dur !== null && dur >= 15;
    if (!intentionalCut && !isLongMultiShot && !/no cuts|一镜到底|单一长镜头/iu.test(raw)) {
      warnings.push(`[缺防乱切尾签] ${seg} 为 ${labelName} 单空间短镜但未附 no cuts 声明 → 建议末附 One continuous camera move, no cuts. 或 Locked-off tripod shot, no cuts.`);
      tags.push('[缺no cuts]');
    }
  }

  const subjectCount = onCamSpeakers.size >= 3 ? onCamSpeakers.size : 0;
  return { warnings, tags, uiRefCount: uiRefs.length, isMagi, subjectCount, ...actionChanges(visual) };
}

const INTERNAL_CUT_TOKEN_PATTERN =
  '硬切|反打|切至|切入|骤切|切镜|穿屏|推入(?:大屏|主屏|屏幕|光幕)|匹配转场|Match\\s*Cut|快切|多镜头?|分拍|第一镜|第二镜|两拍|三拍|同场[^。！？\\n]{0,12}切';
const NEGATED_INTERNAL_CUT_RE = new RegExp(`(?:禁止|严禁|不要|避免|不可|不得|不|无|零)\\s*(?:${INTERNAL_CUT_TOKEN_PATTERN})`, 'giu');
export const INTERNAL_MULTI_SHOT_CUT_RE = new RegExp(INTERNAL_CUT_TOKEN_PATTERN, 'iu');

// 12 秒起明确分拍的稿件按长段估算。无切点的长镜沿用原 20 秒界线。
export function isLongDirectorPrompt(duration, text, policy = DEFAULT_PROMPT_POLICY) {
  const min = Number(policy.分集镜数与碎度?.长段基准秒 ?? DEFAULT_PROMPT_POLICY.分集镜数与碎度?.长段基准秒) || 12;
  return duration >= 20 || (duration >= min && hasIntentionalInternalCut(
    String(text || '').replace(/[“「『"][^”」』"\n]*[”」』"]/gu, ''),
  ));
}

export function hasIntentionalInternalCut(text) {
  const cleaned = String(text || '').replace(NEGATED_INTERNAL_CUT_RE, '');
  return INTERNAL_MULTI_SHOT_CUT_RE.test(cleaned);
}
