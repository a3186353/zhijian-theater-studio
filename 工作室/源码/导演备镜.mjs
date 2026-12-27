import fs from 'node:fs';
import path from 'node:path';
import { 写入派生文稿, 安全输出路径, 解析项目输入路径, 文件摘要 } from './存储.mjs';
import { 核对分集复用, 复用摘要 } from './分集复用核对.mjs';
import { characterDebutIndex } from './人物首秀.mjs';
import { 读取图源限制 } from './美术取用.mjs';
import { DEFAULT_PROMPT_POLICY } from './镜头正文.mjs';
import { discoverToonflowWorkspace, probeAudioDurationSeconds } from './同步检查.mjs';
import { isClear4ViewPath, MAX_REF_AUDIO_SECONDS } from './同步检查.mjs';
import { 提取按需知识卡, 核对上集承接, 提取角色名称集合, 解析主源设定文件列表 } from './编剧备稿.mjs';
import { loadProjectSyncPolicy } from './盲审打包与回填.mjs';
import { estimateDurationRange, parseDialogueLine, parseScreenplayMarkdown, SCENE_CODE_RE } from './剧本解析.mjs';
import { describeEffectiveEpisodeRouting, isHappyWanOiioiiPolicy } from './分集派生与核验.mjs';
import {
  extractChapterRanges,
  filterStageValidImages,
  inferEpisodeAndChapterContext,
  naturalCompare,
  parseEpisodeNumber,
} from './连戏与批处理门禁.mjs';

const UI_SIGNBOARD_RE = /片内界面|叙事界面|Diegetic UI|HUD|罗盘|浮卡|悬浮(?:字卡|卡片|卡)|危险感知|危机感知|导航(?:线|箭头|标记)?|目标标记|光幕|全息|面板|鉴别(?:卡|框|面板|字卡|光幕|结果|界面)|鉴定(?:卡|框|面板|字卡|光幕|结果|界面)|识别(?:卡|框|面板|字卡|光幕|结果|界面)|结算(?:卡|面板)|属性面板|扫描卡|抽奖|提示框|字幕卡/u;
const FINE_HAND_PROP_RE = /执筷|夹起(?:菜|肉|鱼|饭|冷饭|饺|筷|丸|块|片|粒|豆|花生|果|炭|火炭|余烬)|夹菜|递上名片|递名片|签字|写字|藤扣|鞋带|解扣|(?:塞进|捏碎|按入|翻开|揭开|推过|推回|拨进|按住|压住)[^，。；\n]{0,8}(?:票|卡|纸|信|单|册|账|页|盒|瓶|盖|扣|栓|针|线|匙|钥匙|戒指|玉佩|徽章|芯片|引信|火折|竹签|药丸|果核)/u;
const RIGID_WEAPON_IMPACT_RE = /(?:刺入|捅入|扎进|扎入|穿透|贯穿|劈断|撞断|崩断|折断|卡死在|卡滞在)[^。！？\n]{0,18}(?:咽喉|胸膛|肩胛|后臀|躯干|树干|岩壁|护盾|骨|甲|肉)|(?:硬木尖|枪尖|刀刃|剑刃)[^。！？\n]{0,12}(?:刺入|折断|崩断|贯穿)|拼刀|多回合搏杀/u;
const FIGHT_CUE_RE = /伏击|扑杀|飞扑|扑袭|搭弓(?:射箭)?|搭箭(?:上弦)?|弯弓|拉弓|开弓|引弓|满弓|放箭|射箭|松弦|离弦|打斗|搏杀|拼刀|格挡|招架|反击|追击|拦截|扑咬|挥砍|挥拳|出拳|出招|拆招|对打|攻防|缠斗|搏斗|追打|冲撞|围攻|混战|突刺|闪避|反杀|反扑|追杀|追逐|激战|近身交手/u;
const VFX_CUE_RE = /扫光|光柱|双螺旋|声呐|涟漪|波纹|流光|金幕|星环|法阵|预警微光|微光掠过|能量|星尘|闪电|火光暴涨/u;
const NEGATED_VFX_RE = new RegExp('(?:没有|并未|未见|未出现|无)(?:任何|出现|使用|明显的?)?(?:' + VFX_CUE_RE.source + ')+', 'gu');
const CROWD_CHEER_RE = /欢呼|呐喊|喝彩|起哄|哗然|鼎沸|沸腾|相拥(?:欢呼|而泣|庆祝)?|齐声|(?:人群|群众|众人|官兵|全场)[^，。；！？\n]{0,10}(?:喊|叫|呼|吼|唱|吵|嚷|议论|骚动|鼓掌)|鼓掌/u;
const B_TRACK_CUE_RE = /搏杀|智杀|猎杀|绝杀|高潮|对决|生死|爆发|奇观|闪回|断章|决裂|牺牲|反杀|核弹|重击|催泪|泪点|摊牌|情感锚点|诀别|离别|认亲|重逢|团聚|守夜|忍泪|暗涌|试探|博弈|抉择|两难|撕心|哭喊|生离死别|剥离|崩溃|狂欢|泪崩|嘶吼/u;
const YANYI_SCENE_RE = /(?:嘴角|唇角)(?:不由|忍不住|轻轻|轻微|微微|微|轻)?(?:抽|颤|一僵|绷不住)|(?:眼神|目光|双眼|两眼)(?:瞬间|一下子?|微微|一瞬)?(?:发直|直了|一滞|呆滞)|眉梢(?:一挑|微挑)|挑眉撇嘴|(?<!没有|没在|不曾|并未)(?:憋笑|忍笑|压住笑意)|颜艺|翻白眼|石化|瞳孔地震|下巴脱臼|风火轮|崩颜|老六|破功|夸张.*表情|梦游/u;

const IGNORE_ASSET_DIRS = new Set(['02_回片', '已完结画布', '回收站', '.pipeline-cache', '废片', '备份', '淘汰', 'node_modules']);

const FALLBACK_DIALOGUE_LINE_RE = /^\s*\*{0,2}[^*\n：:〔【(（]{1,20}\*{0,2}\s*[〔\[（(]\s*(?:画内|画外|开口|闭口|内心|心声|OS|旁白|系统|公告|弹幕|无线电|通话|对讲|电话|广播|低语)[^〕\]）)]*[〕\]）)]\s*\*{0,2}[：:\s　]/iu;
const NEGATED_CLAUSE_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{0,6}?(?:不(?:得(?!不)|要|用|拍|出现|含|走|涉及)|禁(?:止|用|拍)|严禁|避免|无(?:需|须)|并无|并非|不是)/u;
const CONTINUITY_HANDOFF_RE = /承接上(?:一)?(?:集|场)|续接上(?:一)?(?:集|场)|紧接上(?:一)?(?:集|场)|上(?:一)?(?:集|场)(?:末|尾|遗留|未完|下坠|悬念)|集尾留问|下集首拍|接住上一场/u;

/**
 * 抽取场次的真实动作/戏眼信号文本：复用剧本解析真源剥离全部角色台词正文、书名号《…》与引号引文，
 * 并滤除含短主语前缀的否定分句，避免道具书名或角色口头提及的词误判 B 轨与滥推无关知识卡。
 */
function extractSceneActionSignalText(sc) {
  const nonDialogueBody = (sc.bodyLines || []).filter(line => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return false;
    return !parseDialogueLine(trimmed) && !FALLBACK_DIALOGUE_LINE_RE.test(trimmed);
  });
  const raw = [sc.heading, sc.eyeAndIrony, sc.causalChain, sc.dramaAnchors, ...nonDialogueBody]
    .filter(Boolean)
    .join('\n');
  const stripped = raw
    .replace(/《[^》\n]*》/gu, ' ')
    .replace(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/gu, ' ');
  return stripped
    // “大屏上，……”后紧接的是转播内容。屏前的人物动作仍独立分句。
    .replace(/((?:大屏幕?|背景屏|巨屏|主屏|显示屏|屏幕)(?:上|中|里|内|文字|字幕))[，,]\s*/gu, '$1')
    .split(/[\n，,。；！？]/u)
    .map(part => part.trim())
    .filter(part => part && !NEGATED_CLAUSE_RE.test(part))
    .join('\n');
}

// 生成预算只用于选方案，成片取用时间由导演另估。
const fastCut = DEFAULT_PROMPT_POLICY.快切与回位策略 || {};
function durationBand(value, fallback) {
  return Array.isArray(value) && value.length === 2 ? value.join('–') + 's' : fallback;
}
const singleBand = durationBand(fastCut.单镜默认生成区间秒, '4–8s');
const packBand = durationBand(fastCut.精选长段打包区间秒, '12–22s');

function sceneLocationTag(heading) {
  const text = String(heading || '').trim();
  const location = SCENE_CODE_RE.test(text)
    ? text.replace(SCENE_CODE_RE, '').replace(/^[\s】｜|:：、.-]+/u, '')
    : text.split(/[｜|]/u).slice(1).join('｜');
  return location.replace(/\s*[｜|]\s*/gu, '｜').replace(/\s+/gu, ' ').trim();
}

// 同一场可以兼有对话与打斗。剧本里的信号只用来提醒选拍法，不代替镜头的实际申报。
function suggestStaging(sc, signalText, onCamSpeakers, hasRigidImpact, opts = {}) {
  const { hasVfx = false, isBTrack = false, hasSceneTransition = false } = opts;
  const advice = [];
  if (onCamSpeakers.length >= 2) {
    advice.push('先看这句话想让对方做什么。关系清楚可守双人中景，答案藏在听者脸上时再移焦或切近，给沉默留时间。');
  } else if (onCamSpeakers.length || sc.dialogues.some(d => d.category === '画外声源')) {
    advice.push('听者的反应能改变句意时把画面交给听者。独白可停在同一人身上，留住说与没说之间的停顿。');
  }
  if (sc.dialogues.some(d => d.category === '闭口心声')) {
    advice.push('心声透露盘算或误判时，画面给出依据或反差。按知情范围拍真实反应。');
  }
  if (hasRigidImpact || FIGHT_CUE_RE.test(signalText)) {
    advice.push('晚进早出，4–6s 只留 1–2 个主动作节拍。生死主峰留在现场，禁插场外解说或无关切镜，长界面等脱险再接。');
    advice.push('按一回合交代距离与支点，拍清谁受阻、怎样变招或借力。接触时看清受力方向，前一招的余势如何带出下一招？');
    advice.push('防过家家：先看哪一步让他站不住，环境反馈（裂皮、犁泥、雪落、震退）跟着真实受力走；一口气看清就连，碰不到或看不出后果才沿接触拆。');
  }
  if (hasRigidImpact) {
    advice.push('核对接触前后的形变与位置。需精确锁定两端时评估单拆，明确申报刚体接触建议 3–5s，双锁须首尾实图。');
  }
  // 同场优先核接触点可读性，再看光影、转场。细查最多两册。
  if (hasVfx) {
    advice.push('特效两给一不挡：用前景参照定距离，有真实照明才给环境回光（私域 UI 不照亮旁人），严禁光效烟雾遮死接触点（细查 07 核查卡）。');
  }
  if (isBTrack) {
    advice.push('电影感光影与纵深：先看物理主光从哪来、退路和手能否同时看清，按需叠前景纵深，稳机为主、关系转折再动（细查 01 光影分册）。');
  }
  if (hasSceneTransition) {
    advice.push(hasVfx && isBTrack
      ? '跨场转场先问要不要让观众提前听见，优先接声音或动作，禁跨场硬变形。'
      : '跨场转场：先问要不要让观众提前听见，按需选 J/L-Cut 声桥、动作匹配或反差硬切，禁跨场硬变形（细查 04 转场分册）。');
  }
  if (!advice.length) advice.push('先让观众看清人物或环境的变化，静默能传意就停留。需要看清新的线索或位置时再动镜。');
  return advice;
}

/**
 * 基于唯一剧本解析器产出导演案头拆解结构（场次、戏眼、必拍因果、台词硬时长账、场面调度与片内直出预判）。
 */
export function parseScriptForDirector(scriptText, syncPolicy = {}) {
  const base = parseScreenplayMarkdown(scriptText, { syncPolicy });
  const speakerStats = new Map();

  const analyzedScenes = base.scenes.map((sc, idx) => {
    const signalText = extractSceneActionSignalText(sc);
    // 只排除屏内转播和屏上文字，保留同一场、屏前或后续分句的真实动作。
    const actionText = signalText.replace(
      /(?:背景屏|曲面屏|大屏幕|大屏(?!幕)|巨屏|主屏|显示屏|屏幕)(?!前|旁|边|外|下方)[^\n]*/gu, '',
    );
    const bodyOnly = sc.bodyLines.join('\n');
    const sceneSpokenChars = sc.dialogues.reduce((s, d) => s + d.pureChars, 0);
    const sceneMinSpeechSec = Number(sc.dialogues.reduce((s, d) => s + d.minSecNormal, 0).toFixed(2));
    const onCamDialogues = sc.dialogues.filter(d => d.category === '画内开口');
    const onCamSpeakers = [...new Set(onCamDialogues.map(d => d.speaker))];

    const redlines = [];
    const longShotFit = [];
    const hardSplitPoints = [];
    // 全息界面不等于实景大屏。同场牌匾不能吞掉独立界面的调度提示。
    const hasScreen = /曲面屏|三联屏|主屏|大屏|实景屏幕/u.test(signalText);
    const hudCardHits = signalText.match(/鉴别(?:卡|框|面板)|鉴定(?:卡|框|面板)|识别(?:框|面板)|结算(?:卡|面板)|属性面板|扫描卡/gu) || [];
    const hasPhysicalPlaque = /牌匾|大匾|标牌/u.test(signalText);
    const hasUi = UI_SIGNBOARD_RE.test(signalText) || (!hasPhysicalPlaque && /字样|大字/u.test(signalText));
    const hasFineHand = FINE_HAND_PROP_RE.test(signalText);
    const hasRigidImpact = RIGID_WEAPON_IMPACT_RE.test(actionText);
    const isBTrack = B_TRACK_CUE_RE.test(actionText);
    const hasVfx = VFX_CUE_RE.test(actionText.replace(NEGATED_VFX_RE, ''));
    const prevTag = idx > 0 ? sceneLocationTag(base.scenes[idx - 1]?.heading) : '';
    const curTag = sceneLocationTag(sc.heading);
    const hasSceneTransition = Boolean(prevTag && curTag && prevTag !== curTag);
    const stagingAdvice = suggestStaging(sc, actionText, onCamSpeakers, hasRigidImpact, {
      hasVfx,
      isBTrack,
      hasSceneTransition,
    });

    if (/[×↔→]/u.test(sc.heading) && hasScreen && onCamSpeakers.length <= 2) {
      longShotFit.push(`实景大屏可向屏直推，同向硬切接下场（${packBand}，单子拍≥3–5s禁morph）`);
    }
    if (hasPhysicalPlaque) {
      redlines.push('拆短②实体牌匾稳机读字，保留环境参照');
      hardSplitPoints.push('实体牌匾单拆');
    }
    const hudCategories = new Set(hudCardHits.map(hit => {
      if (/^(?:鉴别|鉴定|识别)/u.test(hit)) return 'identify';
      if (/^结算/u.test(hit)) return 'settle';
      if (/^属性/u.test(hit)) return 'attr';
      if (/^扫描/u.test(hit)) return 'scan';
      return hit;
    }));
    const explicitMultiHud = /(?:又|再|另)(?:出现|弹出|亮起|浮现)(?:一?张)?(?:鉴别|鉴定|识别|结算|属性|扫描)?(?:卡|框|面板)|第二张(?:鉴别|鉴定|识别|结算|属性|扫描)?(?:卡|框|面板)|两张(?:带字\s*UI|面板|鉴定卡|鉴别卡|识别框)/u.test(signalText);
    if (hudCategories.size >= 2 || explicitMultiHud) {
      redlines.push('多张带字 UI 分次读清（同卡刷新除外），每次只留一张，别切断主动作');
      hardSplitPoints.push('多张带字 UI 随视线先后出现');
    }
    if (hasUi) {
      const ui = '片内叙事界面（Diegetic UI）以单卡HUD随主角主观视线动态嵌入实景，保留前景与纵深，追踪目标后退净，单屏 ≤4 项、≤6s，不挡五官';
      if (!hasRigidImpact && onCamSpeakers.length <= 1) longShotFit.push(ui + '，接回人物反应');
      else stagingAdvice.push(ui);
      if (hasFineHand) stagingAdvice.push('同场兼有片内 UI 与精细手部交互，先定先读框还是先看手，别抢同一拍。');
    }
    if (hasFineHand || onCamSpeakers.length >= 3) {
      const reasons = [];
      if (hasFineHand) {
        reasons.push('精细小道具/手部交互单拆 4–7s 稳镜');
        hardSplitPoints.push('精细手部/小道具(4–7s)');
      }
      if (onCamSpeakers.length >= 3) {
        reasons.push(`${onCamSpeakers.length} 角画内开口拆 ≤2 人镜防串音`);
        hardSplitPoints.push(`${onCamSpeakers.length}角开口防串音(拆≤2人镜)`);
      }
      redlines.push(`拆短③精细小道具或 ≥3 人开口（${reasons.join('；')}）`);
    }
    if (onCamSpeakers.length === 2 && !hasRigidImpact && !hasFineHand) {
      longShotFit.push(`≤2角异声线交锋/正反打精选原生多镜 ${packBand}（内拍 3–6s）`);
    }
    if (!longShotFit.length && !hardSplitPoints.length) {
      longShotFit.push(`常态 ${singleBand} 单镜，按场内变化选切点`);
    }
    const hasYanYiWindow = YANYI_SCENE_RE.test(signalText);

    const directIo = [];
    if (hasUi) directIo.push('片内 UI 嵌入实景直出');
    if (hasPhysicalPlaque) directIo.push('实体牌匾稳机直出');
    if (hasVfx) directIo.push('片内原生特效直出');
    if (sc.dialogues.some(d => d.category === '画外系统')) directIo.push('系统提示音直出');
    if (sc.dialogues.some(d => d.category === '闭口心声')) directIo.push('主角闭口 OS 直出');
    if (sc.dialogues.some(d => d.category === '画外公告')) directIo.push('世界广播/宏大公告直出');
    const hasCrowdVoice = actionText
      .split(/[\n，,。；！？]/u)
      .some(cl => CROWD_CHEER_RE.test(cl) && !/(?:不(?:再|许|准|敢|曾)|没(?:有|人)?|无人|停止|收住|屏息|死寂|鸦雀无声)/u.test(cl));
    if (hasCrowdVoice) directIo.push('群众中文欢呼/群戏现场人声直出（需中文台词时写明前景短句）');

    const suggestedTrack = isBTrack ? 'B 轨（高光反差）' : 'A 轨（快爽稳态）';
    const recommendedCards = [];
    if (sc.index === 1) recommendedCards.push('卡51');
    const continuitySignal = signalText.replace(/承接〈?上(?:一)?(?:场|集)结果[^〉｜|，,。；;\n]*〉?(?=[｜|，,。；;\s]|$)/gu, '');
    if (CONTINUITY_HANDOFF_RE.test(continuitySignal)) recommendedCards.push('卡61');
    if (/巨兽|凶兽|怪兽|巨蟒|巨熊|妖兽|兽潮|庞然(?:大物|巨兽)|(?:体长|身高)逾?[两三四五六七八九十\d]+\s*米|(?:千斤|百千克)[^。！？\n]{0,12}(?:兽|熊|蟒|鳄|鹰|狼|怪)/u.test(signalText)) {
      recommendedCards.push('卡41', '卡42');
    }
    if (FIGHT_CUE_RE.test(actionText) || /猎杀|撞断|对决|绝杀|空袭/u.test(actionText)) recommendedCards.push('卡40', '卡43');
    if (/对峙|谈判|试探|摊牌|逼选|博弈/u.test(signalText)) recommendedCards.push('卡13');
    const intimacyClauses = signalText.split(/[\n，,。；！？]/u).map(s => s.trim()).filter(Boolean);
    if (intimacyClauses.some(cl => !/(?:没有|没在|没去|没替|未曾|并未|不曾|拒绝)/u.test(cl)
      && /搜身|卸武|包扎|止血|窄舱|窄岩|贴耳|呼吸拂过|呼吸压迫|眼神拉丝|扣住手?腕/u.test(cl))) {
      recommendedCards.push('卡50');
    }
    if (/倒计时|分钟内|时限|截标/u.test(signalText)) recommendedCards.push('卡46');
    if (/饥饿|挨饿|断粮|让粮|让食|空碗|半块干粮/u.test(signalText)) recommendedCards.push('卡32');
    else if (/遗物|旧照|信物|情感锚点|忍泪|相拥而泣/u.test(signalText)) recommendedCards.push('卡48');
    const uniqueRecCards = [...new Set(recommendedCards)];
    const [estSceneMinSec, estSceneMaxSec] = estimateDurationRange({
      minSpeechSec: sceneMinSpeechSec,
      silentActionSec: sc.silentActionSec,
      dialogueCount: sc.dialogues.length,
      sceneCount: 1,
    });

    for (const d of sc.dialogues) {
      const prev = speakerStats.get(d.speaker) || { speaker: d.speaker, lines: 0, chars: 0, categories: new Set() };
      prev.lines++;
      prev.chars += d.pureChars;
      prev.categories.add(d.category);
      speakerStats.set(d.speaker, prev);
    }

    return {
      ...sc,
      spokenChars: sceneSpokenChars,
      minSpeechSec: sceneMinSpeechSec,
      estRangeSec: [estSceneMinSec, estSceneMaxSec],
      onCamSpeakers,
      stagingAdvice,
      redlines,
      longShotFit,
      hardSplitPoints,
      hasYanYiWindow,
      directIo,
      suggestedTrack,
      recommendedCards: uniqueRecCards,
    };
  });

  const speakers = [...speakerStats.values()]
    .map(s => ({ ...s, categories: [...s.categories] }))
    .sort((a, b) => b.chars - a.chars);

  return {
    title: base.title,
    baseSha256: base.baseSha256,
    speechPolicy: base.speechPolicy,
    topNotes: base.topNotes,
    scenes: analyzedScenes,
    dialogueLines: base.dialogueLines,
    voicedDanmakuLines: base.voicedDanmakuLines,
    silentDanmakuLines: base.silentDanmakuLines,
    speakers,
    danmakuLayerLines: base.danmakuLayerLines,
    danmakuIntrusionLines: base.danmakuIntrusionLines,
    endStateLines: base.endStateLines,
    totals: base.totals,
  };
}

function walkFilesFiltered(dir, maxDepth = 5, depth = 0, out = []) {
  if (!dir || !fs.existsSync(dir) || depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (IGNORE_ASSET_DIRS.has(ent.name) || /废片|淘汰|历史归档|备份/u.test(ent.name)) continue;
      walkFilesFiltered(abs, maxDepth, depth + 1, out);
    } else if (ent.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

const NON_CHAR_ASSET_DIR_RE = /(?:^|\/)(?:空景|纯景|场景|背景|UI与HUD|UI_HUD|道具|特效)(?:\/|$)/iu;
const CHAR_ASSET_HINT_RE = /定妆|立绘|脸部特写|face|四视图|角色|正面|侧面|背面/iu;

function buildSpeakerTokens(speakerName) {
  const clean = String(speakerName || '').trim();
  if (!clean) return [];
  const tokens = new Set();
  const baseNoParen = clean.replace(/[（(][^）)]*[）)]/gu, '').trim();
  if (clean.length >= 2) tokens.add(clean);
  if (baseNoParen.length >= 2) tokens.add(baseNoParen);
  for (const pm of clean.matchAll(/[（(]([^）)]+)[）)]/gu)) {
    const inner = pm[1].trim();
    if (inner.length >= 2) tokens.add(inner);
  }
  // 去掉通用中文职务/声域前缀保留核心称谓，并补充去译名间隔号（·）变体以匹配磁盘无点文件名（如 麦克·薇儿 -> 麦克薇儿）
  const stripped = baseNoParen.replace(/^(?:系统|广播|现场|播报|青年|老年|年轻|中年|画外)/u, '').trim();
  if (stripped.length >= 2) tokens.add(stripped);
  for (const t of [...tokens]) {
    const dotless = t.replace(/[·•・]/gu, '').trim();
    if (dotless.length >= 2) tokens.add(dotless);
  }
  return [...tokens].filter(t => t.length >= 2);
}

/**
 * 通用扫描项目本地角色卡、视觉拆分单图/送模四视图与精裁音色母版（零特定剧目硬编码）。
 */
export function scanProjectDirectorAssets(projectDir, speakers = [], explicitWorkspace = null, stageContext = {}, includeFiles = false, cards = []) {
  const syncPolicy = loadProjectSyncPolicy(projectDir);
  const debutLookup = characterDebutIndex(syncPolicy, stageContext.epNum);
  const stageAssetRules = Array.isArray(syncPolicy.stageAssetRules) ? syncPolicy.stageAssetRules : [];
  const roleCardsDir = path.join(projectDir, '制作资料', '剧情与设定', '角色');
  const roleCards = fs.existsSync(roleCardsDir)
    ? fs.readdirSync(roleCardsDir).filter(f => f.endsWith('.md')).sort(naturalCompare)
    : [];

  const workspaceDir = discoverToonflowWorkspace(projectDir, explicitWorkspace);
  const imageFiles = [];
  const audioFiles = [];
  const uiFiles = [];

  if (workspaceDir && fs.existsSync(workspaceDir)) {
    // 已封存镜头的原路径要保留，备镜时按本集的取用范围排除已停用图。
    const { policy, limits } = 读取图源限制(projectDir);
    const retired = new Set(Object.values(policy.图源 ?? {})
      .filter(ref => typeof ref?.路径 === 'string' && Number.isSafeInteger(ref.停用起集)
        && ref.停用起集 <= (stageContext.epNum ?? 1))
      .map(ref => path.resolve(projectDir, ref.路径)));
    // 画布另存后图名、目录会改变。先按大小筛选，再核原图摘要。
    const retiredSizes = new Set(Object.values(limits)
      .filter(ref => retired.has(path.resolve(projectDir, ref.路径)))
      .map(ref => fs.statSync(path.resolve(projectDir, ref.路径)).size));
    const allFiles = walkFilesFiltered(workspaceDir, 6);
    for (const abs of allFiles) {
      if (retired.has(path.resolve(abs))) continue;
      const ext = path.extname(abs).toLowerCase();
      const rel = path.relative(workspaceDir, abs).replace(/\\/g, '/');
      const base = path.basename(abs);
      if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
        if (retiredSizes.size && retiredSizes.has(fs.statSync(abs).size)) {
          const limit = limits[文件摘要(abs).sha256];
          if (limit && limit.停用起集 <= (stageContext.epNum ?? 1)) continue;
        }
        imageFiles.push({
          abs,
          rel,
          base,
          isClear4v: isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns || []),
          isWebp: ext === '.webp',
          isNonCharDir: NON_CHAR_ASSET_DIR_RE.test(rel) && !CHAR_ASSET_HINT_RE.test(base),
        });
        if (/(?:^|\/)UI/iu.test(base) || /UI与HUD|UI_HUD/iu.test(rel)) {
          uiFiles.push({ abs, rel, base });
        }
      } else if (['.wav', '.mp3', '.m4a'].includes(ext)) {
        let sec = null;
        try {
          const probed = probeAudioDurationSeconds(abs);
          if (Number.isFinite(probed) && probed > 0) sec = Number(probed.toFixed(2));
        } catch { /* skip unreadable audio */ }
        audioFiles.push({ abs, rel, base, sec });
      }
    }
  }

  const speakerReadiness = speakers.map(sp => {
    const baseTokens = buildSpeakerTokens(sp.speaker);
    const matchBy = (str, toks) => toks.some(t => str.includes(t));
    const named = cards.filter(c => c.names.some(x => baseTokens.includes(x)));
    const card = named.length === 1 ? named[0] : null;
    const cardHit = card?.name ?? (cards.length ? null : roleCards.find(f => matchBy(f, baseTokens)) || null);
    const tokens = [...new Set([...baseTokens, ...(card?.names || [])])];
    if (cardHit) {
      const cardStem = cardHit.replace(/\.md$/u, '').replace(/^\d+_/u, '');
      for (const part of cardStem.split('_')) {
        const clean = part.trim();
        if (clean.length >= 2 && !/^(?:静态卡|角色卡|设定|生物|人物)$/u.test(clean) && !tokens.includes(clean)) {
          tokens.push(clean);
        }
      }
    }
    const matchName = str => matchBy(str, tokens);
    const GENERIC_ASSET_PARENT_RE = /^(?:\.|03_资产|04_声音|角色定妆|角色|人物|定妆|送模单图|单图送模|四视图|声音|音频|配音|音色|精裁音色母版|精裁音色|音色母版|声音母版|人声|对白|VO|voice|audio|assets|characters)$/iu;
    const matchParentDir = rel => {
      const parent = path.basename(path.dirname(rel || ''));
      if (!parent || GENERIC_ASSET_PARENT_RE.test(parent) || /[与和及]/u.test(parent)) return false;
      return matchName(parent);
    };
    // 匹配文件名 base 或专属角色父目录名，排除纯场景/空景/UI 目录避免把缺图角色误标就绪
    const matchedImgs = imageFiles.filter(f => !f.isNonCharDir && (matchName(f.base) || matchParentDir(f.rel)));
    const rawSafeImgs = matchedImgs.filter(f => !f.isClear4v && !f.isWebp);
    const { validImages: safeImgs, blockedByStage } = filterStageValidImages(rawSafeImgs, sp.speaker, stageContext, stageAssetRules);
    const splitFace = safeImgs.find(f => /脸部特写|face/iu.test(f.base)) || null;
    const safeBlurredBody = safeImgs.find(f => /(?:正面全身|侧面全身|全身立绘|单人全身|全身净底|单人净底|后期妆造|战损派生).*?(?:面部模糊|无五官|无脸|打码|素面)/iu.test(f.base)) || null;
    const unblurredFrontOrSideBody = !safeBlurredBody
      ? (safeImgs.find(f => /(?:正面全身|侧面全身|全身立绘|单人全身|全身净底|单人净底|后期妆造|战损派生)/iu.test(f.base)
        && !/(?:背面|背影|面部模糊|无五官|无脸|打码|素面|四视图|脸部特写|面部特写|头部特写|面特|空景|道具|空气人台|无头|服装人台|服装正背)/iu.test(f.base)) || null)
      : null;
    const backOnlyBody = (!safeBlurredBody && !unblurredFrontOrSideBody)
      ? (safeImgs.find(f => /背面全身/iu.test(f.base)) || null)
      : null;
    const blurredBody = safeBlurredBody || unblurredFrontOrSideBody || backOnlyBody || null;
    let firstChapter = null;
    let badgeRole = null;
    let cardDisplayName = null;
    if (cardHit) {
      try {
        const cardTxt = card?.content ?? fs.readFileSync(path.join(roleCardsDir, cardHit), 'utf8');
        const chM = /^first_chapter:\s*(\d+)/mu.exec(cardTxt);
        if (chM) firstChapter = Number(chM[1]);
        const nmM = /^name:\s*(.+)$/mu.exec(cardTxt);
        if (nmM) cardDisplayName = nmM[1].trim().replace(/^["']|["']$/g, '');
        const roleM = /\|\s*\*{0,2}身份定位\*{0,2}\s*\|\s*([^|\n]+)/u.exec(cardTxt);
        if (roleM) {
          let cleanedRole = roleM[1]
            .replace(/<br\s*\/?>/giu, ' ')
            .split(/[（(。；;、，,]/u)[0]
            .replace(/\*{1,2}|`/gu, '')
            .replace(/^(?:海外)?架空(?:海外)?阵营\s*/u, '')
            .replace(/^\d{3,4}\s*年\s*/u, '')
            .replace(/^\d+\+?\s*岁\s*/u, '')
            .trim();
          if (cleanedRole.length > 16) cleanedRole = cleanedRole.slice(0, 16).trim();
          badgeRole = cleanedRole || null;
        }
      } catch { /* ignore unreadable role card */ }
    }
    const debut = debutLookup?.(sp.speaker) ?? debutLookup?.(cardDisplayName);
    const chapterDebut = Boolean(
      firstChapter !== null
      && Number.isFinite(stageContext?.minCh)
      && firstChapter >= stageContext.minCh
      && firstChapter <= (Number.isFinite(stageContext?.maxCh) ? stageContext.maxCh : stageContext.minCh),
    );
    const onlyClear4v = matchedImgs.length > 0 && rawSafeImgs.length === 0 && matchedImgs.some(f => f.isClear4v);
    const onlyWrongStage = rawSafeImgs.length > 0 && safeImgs.length === 0 && blockedByStage.length > 0;
    // 只有声线参考能填音色槽，成句补音、异场干声和音效另查。
    const matchedAudios = audioFiles.filter(f => (matchName(f.base) || matchParentDir(f.rel))
      && /音色|声线|样音|声音母版|^HOST-|\/HOST-/iu.test(f.rel)
      && !/补音|音效|对白|废片|试听|测试/u.test(f.rel)
      && (!stageContext.epNum || (parseEpisodeNumber(f.rel) ?? 0) <= stageContext.epNum));
    const scoreAudio = f => {
      let sc = 0;
      if (/精裁音色母版|精裁音色/u.test(f.rel)) sc += 6;
      else if (/母版|精裁/u.test(f.rel)) sc += 4;
      if (/候选|试听|测试|旧版/u.test(f.rel)) sc -= 4;
      if (f.sec !== null && f.sec <= MAX_REF_AUDIO_SECONDS) sc += 2;
      if (f.sec !== null && f.sec > MAX_REF_AUDIO_SECONDS) sc -= 8;
      if (f.base.endsWith('.wav')) sc += 1;
      return sc;
    };
    const preferredAudio = [...matchedAudios].sort((a, b) => scoreAudio(b) - scoreAudio(a))[0] || null;
    const audioOverLimit = preferredAudio && preferredAudio.sec !== null && preferredAudio.sec > MAX_REF_AUDIO_SECONDS;
    const isOffscreenVoiceOnly = sp.categories.every(c => c === '画外系统' || c === '画外公告' || c === '画外声源');
    const isEpisodeDebut = debut
      ? !isOffscreenVoiceOnly && debut.episode === stageContext.epNum
      : chapterDebut;
    const bodyNeedsFaceBlur = Boolean(!isOffscreenVoiceOnly && unblurredFrontOrSideBody);
    const bodyBlurNotice = bodyNeedsFaceBlur
      ? '[待消权提醒：当前仅检出未打码全身图，正/侧露脸镜送模前请先跑 --single 导出 *_面部模糊.png 配脸部特写]'
      : null;

    const gaps = [];
    if (!isOffscreenVoiceOnly && safeImgs.length === 0) {
      if (onlyWrongStage) {
        gaps.push(`未检出当前阶段造型图（已拦截跨阶段旧/未来定妆：${blockedByStage.map(b => b.file).slice(0, 2).join('、')}）`);
      } else {
        gaps.push(onlyClear4v ? '仅检出未拆清晰四视图，确无已拆副本时再用 制作送模四视图.mjs --split' : '未检出角色参考图，核别名和冻结引用');
      }
    }
    if (!preferredAudio) gaps.push('未检出音色母版，先核声线表（原生直出需 ≤15s 样音）');
    if (preferredAudio && preferredAudio.sec === null) gaps.push('音色参考时长无法核实，先试听');
    if (audioOverLimit) gaps.push(`音色样音超限 (${preferredAudio.sec}s > ${MAX_REF_AUDIO_SECONDS}s)`);

    return {
      speaker: sp.speaker,
      lines: sp.lines,
      chars: sp.chars,
      categories: sp.categories,
      roleCard: cardHit,
      ...(includeFiles ? { aliases: tokens, audioPath: preferredAudio?.rel || null } : {}),
      visualCount: safeImgs.length,
      faceRef: splitFace ? splitFace.base : (safeImgs[0]?.base || null),
      bodyRef: blurredBody ? blurredBody.base : null,
      bodyNeedsFaceBlur,
      bodyBlurNotice,
      firstChapter,
      isEpisodeDebut,
      ...(debut?.reason ? { badgeNote: debut.reason + '，不重复挂标' } : {}),
      ...(debut?.waitForFace && !isOffscreenVoiceOnly ? { badgeNote: '待核首次清晰露脸，确认后再挂标' } : {}),
      suggestedCharBadge: (!isOffscreenVoiceOnly && badgeRole && (!debut || isEpisodeDebut))
        ? { name: cardDisplayName || sp.speaker, role: badgeRole }
        : null,
      audioRef: preferredAudio ? `${preferredAudio.base}${preferredAudio.sec !== null ? ` (${preferredAudio.sec}s)` : ''}` : null,
      ready: gaps.length === 0,
      gaps,
    };
  });

  const bgAssets = imageFiles.filter(f => /(?:空景|场景|BG|LOC)/iu.test(f.base) || /场景|空景/u.test(f.rel));
  const propAssets = imageFiles.filter(f => /(?:道具|净底|单品|PROP|武器|怪物|巨兽)/iu.test(f.base) || /道具|怪物/u.test(f.rel));
  const kfAssets = imageFiles.filter(f => /(?:^|[_-])(?:KF|IF|REF_LAYOUT)\d*[_-]/iu.test(f.base));
  const reusableVideoDir = workspaceDir ? path.join(workspaceDir, '02_回片') : null;
  const reusableVideos = reusableVideoDir && fs.existsSync(reusableVideoDir)
    ? walkFilesFiltered(reusableVideoDir, 4).filter(f => /\.(?:mp4|mov|webm)$/iu.test(f))
    : [];

  return {
    workspaceRel: workspaceDir ? path.relative(projectDir, workspaceDir).replace(/\\/g, '/') : null,
    totalImages: imageFiles.length,
    totalAudios: audioFiles.length,
    totalUiAssets: uiFiles.length,
    bgAssetCount: bgAssets.length,
    propAssetCount: propAssets.length,
    kfAssetCount: kfAssets.length,
    reusableVideoCount: reusableVideos.length,
    ...(includeFiles ? { files: [
      ...imageFiles.map(f => ({ ...f, kind: '图' })),
      ...audioFiles.map(f => ({ ...f, kind: '音' })),
      ...reusableVideos.map(abs => ({
        kind: '片', base: path.basename(abs), rel: path.relative(workspaceDir, abs).replace(/\\/g, '/'), abs,
      })),
    ] } : {}),
    speakerReadiness,
  };
}

function enrichStageContextFromNovelLineSpan(projectDir, scriptText, stageContext) {
  if (!stageContext || (stageContext.minCh !== null && stageContext.maxCh !== null)) return stageContext;
  const lineM = /原著起止行号\s*[：:]\s*L?(\d+)\s*[—\-–~至]\s*L?(\d+)/u.exec(String(scriptText || ''));
  if (!lineM) return stageContext;
  const sLine = Number(lineM[1]);
  const eLine = Number(lineM[2]);
  if (!Number.isFinite(sLine) || !Number.isFinite(eLine) || sLine <= 0 || eLine < sLine) return stageContext;
  const novelBase = path.join(projectDir, '来源', '小说接入');
  if (!fs.existsSync(novelBase)) return stageContext;
  try {
    for (const ent of fs.readdirSync(novelBase, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const idxPath = path.join(novelBase, ent.name, '来源索引.json');
      if (!fs.existsSync(idxPath)) continue;
      const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      const chNums = [];
      let chSeq = 0;
      for (const seg of idx?.片段 || []) {
        if (seg?.类型 !== '章节') continue;
        chSeq++;
        if (Number(seg.结束行) >= sLine && Number(seg.起始行) <= eLine) {
          const ranges = extractChapterRanges(String(seg.标题 || ''), { stripNegated: false });
          chNums.push(ranges.length ? ranges[0][0] : chSeq);
        }
      }
      if (chNums.length > 0) {
        return { ...stageContext, minCh: Math.min(...chNums), maxCh: Math.max(...chNums) };
      }
    }
  } catch { /* fallback to existing stageContext */ }
  return stageContext;
}

/**
 * CLI 入口能力：`导演 备镜包` —— 从纯戏剧分场剧本一键生成导演案头拆解、硬时长账、调度建议与资产就绪盘点包。
 */
export function 生成导演备镜包(ctx, r = {}) {
  const scriptAbs = 解析项目输入路径(ctx.dir, r.剧本, '请通过 --剧本 指定纯戏剧分场剧本文件路径。');
  if (!fs.existsSync(scriptAbs)) throw Error(`找不到分场剧本文件：${scriptAbs}`);
  const scriptRel = path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/');
  const scriptText = fs.readFileSync(scriptAbs, 'utf8');

  const outAbs = r.输出 ? 安全输出路径(ctx.dir, r.输出) : null;
  const pickedKb = 提取按需知识卡(ctx.dir, r.挑卡, outAbs ? path.dirname(outAbs) : ctx.dir);

  const syncPolicy = loadProjectSyncPolicy(ctx.dir);
  const stageContext = enrichStageContextFromNovelLineSpan(
    ctx.dir,
    scriptText,
    inferEpisodeAndChapterContext({ scriptText, epHint: scriptRel }),
  );
  const parsed = parseScriptForDirector(scriptText, syncPolicy);
  const named = parseEpisodeNumber(path.basename(scriptAbs));
  if (named !== null && named !== stageContext.epNum) throw Error('本集剧本文件名与标题集号不符。');
  const { ledger, script: prevScript, proof } = 核对上集承接(ctx, r, stageContext.epNum, stageContext.minCh);
  const pending = [];
  const prevState = prevScript ? prevScript.markdown.replace(/\s*\n+\s*/gu, ' ； ') : ledger.matchedRow?.raw.trim();
  const prevStateLabel = proof.上集 || '';
  const prevStateSource = prevScript ? prevScript.rel + '（成片后复核）' : ledger.entry?.name || 'STATE';
  const cards = [];
  if (ctx.db) {
    try {
      const folder = path.join(ctx.dir, '制作资料', '剧情与设定', '角色');
      for (const card of 解析主源设定文件列表(ctx, folder, 'CHAR', /\.md$/iu)) {
        const names = 提取角色名称集合(card.rel.startsWith('冻结快照/') ? '' : card.name, card.content).filter(n => n.length >= 2 && !/静态卡|角色卡|^人物$|^设定$|^CHAR[-_]/iu.test(n));
        cards.push({ ...card, names });
      }
    } catch (err) { pending.push('角色卡来源未核实，仅列文件线索。' + err.message.slice(0, 120)); }
  }
  const { files, ...assets } = scanProjectDirectorAssets(ctx.dir, parsed.speakers, r.工作区 || null, stageContext, true, cards);
  const reuse = 核对分集复用(ctx, { files, stage: stageContext, parsed, policy: syncPolicy, previous: prevState, proof: { ...proof, 待核: [...proof.待核, ...pending] },
    workspace: assets.workspaceRel, cards, speakers: assets.speakerReadiness, output: outAbs });
  const allRecommendedCards = [...new Set(parsed.scenes.flatMap(sc => sc.recommendedCards || []))];

  const primaryCard = allRecommendedCards.find(c => c !== '卡51') || allRecommendedCards[0];
  const spPol = parsed.speechPolicy;
  const useContentRouting = syncPolicy.enableOiiOii !== false && isHappyWanOiioiiPolicy(syncPolicy);
  const debutBadges = assets.speakerReadiness
    .filter(sr => sr.isEpisodeDebut && sr.suggestedCharBadge)
    .map(sr => sr.suggestedCharBadge);
  const yanyiScenes = parsed.scenes.filter(sc => sc.hasYanYiWindow);
  const fragPol = DEFAULT_PROMPT_POLICY.分集镜数与碎度 || {};
  const aslBand = durationBand(fastCut.成片ASL区间秒, '3–7s');
  const recShots = Array.isArray(fragPol.建议镜数区间) && fragPol.建议镜数区间.length === 2 ? fragPol.建议镜数区间 : [18, 32];
  const lines = [
    `# ${ctx.id} 导演案头备镜包｜${parsed.title}`,
    '',
    `- **依据剧本**：\`${scriptRel}\``,
    `- **选模** ${describeEffectiveEpisodeRouting(syncPolicy)}`,
    `- **预算参考**　成片 ASL ${aslBand}、单集约 ${recShots[0]}–${recShots[1]} 镜。常态单镜生成 ${singleBand}，仅异声双人正反打、大屏直推、单卡 HUD 可精选打包 ${packBand} 原生多镜（内拍 3–6s）。分开估算生成与取用秒数，按戏调整。`,
    `- **场次与体量**：共 **${parsed.totals.sceneCount}** 场 ｜ 纯有声总计 **${parsed.totals.spokenTotalChars}** 字（正场有声台词 **${parsed.totals.dialogueCount}** 句 / **${parsed.totals.spokenChars}** 字 ＋ 有声公播弹幕 **${parsed.totals.voicedDanmakuCount}** 句 / **${parsed.totals.voicedDanmakuChars}** 字） ｜ 默演标记累计 **${parsed.totals.silentActionSec}s**`,
    `- **硬时长容量预估**：已计对白最低净窗 **${parsed.totals.minSpeechSec}s**（按策略常态中值 ${spPol.normalCps} 字/秒）＋ 已标默演与呼吸余量 ➔ 预估落位 **${parsed.totals.estEpisodeSecRange[0]}–${parsed.totals.estEpisodeSecRange[1]}s**（未标纯动作、等反应及读数按实际取用再核）`,
    `- **本地资产扫描**：工作区 \`${assets.workspaceRel || '未发现 Toonflow 工作区'}\`（图 ${assets.totalImages}［空景 ${assets.bgAssetCount} / 道具怪物 ${assets.propAssetCount} / 关键帧 ${assets.kfAssetCount}］ / 音 ${assets.totalAudios} / UI ${assets.totalUiAssets} / 既有回片 ${assets.reusableVideoCount}）｜文件有疑点或未命中的角色 **${assets.speakerReadiness.filter(s => !s.ready).length}** 位`,
    ...(debutBadges.length > 0 ? [`- **🏷️ 本集新登场首秀人物铭牌（后期 \`char_badge\` 必挂）**：${debutBadges.map(b => `\`${b.name}｜${b.role}\``).join('、')}`] : []),
    ...(yanyiScenes.length > 0 ? [`- **反差表演**　${yanyiScenes.map(sc => `场 ${sc.index}`).join('、')} 让观众看清破功前后的神态，剧本已有的有声弹幕避开表演重音。`] : []),
    ...(primaryCard ? [`- **外置知识卡按需路由**：推荐 \`--挑卡 ${primaryCard.slice(1)}\`（已调取：${pickedKb.picked.length ? pickedKb.picked.join('、') : '未显式传入'}）｜按当前最难读的一拍至多取 1 张，场面已清楚或威胁已露面时不硬套首现模板`] : []),
    ...(parsed.totals.breathExceededCount > 0 ? [`- **⚠️ 气口预警**：剧本含 **${parsed.totals.breathExceededCount}** 句超气口长句（画内 >${spPol.onCamMaxChars} 字或画外/OS >${spPol.offCamMaxChars} 字），拆镜时须留气口或拆子拍防爆窗`] : []),
    ...(parsed.danmakuIntrusionLines.length > 0 ? [`- **⚠️ 弹幕格式纠偏**：检测到 **${parsed.danmakuIntrusionLines.length}** 句公播弹幕角色误写进正场对白（已自动隔离至第四节弹幕清单，请挪回剧本 \`> **后期公播弹幕层**\` 块）`] : []),
    ...(prevState ? [`- **${prevScript ? (proof.版本 ? '上集锁稿暂接' : '上集剧本暂接，锁稿待核') : '上集 STATE 结余'}（${prevStateLabel}｜来源：\`${prevStateSource}\`）**：${prevState}`] : []),
    '', ...复用摘要(reuse, parsed.totals.dialogueCount),
    '',
    '---',
    '',
    '## 一、逐场导演拆解与双端分流预判',
    '',
    '| 场次 | 建议轨别 | 台词（句/字/净窗） | 默演 | 建议时长 | 片内直出四要素 | 拆短与打包预判 |',
    '| :-: | :---: | :---: | :-: | :---: | :--- | :--- |',
  ];

  for (const sc of parsed.scenes) {
    const regularPlan = useContentRouting ? sc.longShotFit.join('、') : '按戏选切点，按指定通道核时长';
    const hasUiOverlap = sc.redlines.length > 0
      && sc.directIo.includes('片内 UI 嵌入实景直出')
      && !sc.redlines.some(r => r.includes('UI'));
    const splitPlan = sc.redlines.length
      ? `${sc.redlines.join('；')}${hasUiOverlap ? '｜同场含片内 UI：先定读框与手部/对话先后' : ''}`
      : regularPlan;
    lines.push(
      `| 场 ${sc.index} | ${sc.suggestedTrack} | ${sc.dialogues.length}句 / ${sc.spokenChars}字 / ${sc.minSpeechSec}s | ${sc.silentActionSec}s | ${sc.estRangeSec[0]}–${sc.estRangeSec[1]}s | ${sc.directIo.length ? sc.directIo.join('；') : '常规同期声'} | ${splitPlan} |`,
    );
  }

  lines.push('', '## 二、逐场戏眼、必拍因果与台词净窗明细', '');
  for (const sc of parsed.scenes) {
    lines.push(`### 场 ${sc.index}｜${sc.heading}`);
    if (sc.eyeAndIrony) lines.push(`- **戏眼与认知差**：${sc.eyeAndIrony}`);
    if (sc.causalChain) lines.push(`- **必拍因果链**：${sc.causalChain}`);
    if (sc.dramaAnchors) lines.push(`- **专属戏剧锚点**：${sc.dramaAnchors}`);
    lines.push('- **调度建议**　' + sc.stagingAdvice.join(''));
    if (sc.silentActionMarks.length) {
      const beats = sc.silentActionMarks.map(m => `剧本L${m.lineNo}（约 ${m.sec}s）`).join('、');
      lines.push('- **默演回查**　' + beats + '。对应行号可附在“必须看见什么变化”，另核动作先后与承接。');
    }
    if (sc.tags.length) lines.push(`- **剧本交接标签**：${sc.tags.join(' · ')}`);
    if (sc.dialogues.length) {
      lines.push('', `| 行号 | 说话人 | 直出声域 | 纯字数 | 常态净窗(${spPol.normalCps}字/s) | 慢抒情净窗(${spPol.slowCps}字/s) | 台词原文 |`, '| :-: | :--- | :---: | :-: | :-: | :-: | :--- |');
      for (const d of sc.dialogues) {
        const flag = d.breathExceeded ? ` ⚠️>${d.breathLimit}字` : '';
        lines.push(`| L${d.lineNo} | ${d.speaker} | ${d.category} | ${d.pureChars}${flag} | ${d.minSecNormal}s | ${d.minSecSlow}s | ${d.spoken.replace(/\|/g, '｜')} |`);
      }
    } else {
      lines.push('- *本场无正场有声台词（纯动作默演场）*');
    }
    lines.push('');
  }

  lines.push('## 三、出场角色图音候选盘点', '');
  if (assets.speakerReadiness.length) {
    lines.push('| 说话人 | 台词量 | 声域 | 角色卡 | 视觉候选 | 音色样音（≤15.0s） | 文件检查 |', '| :--- | :---: | :--- | :--- | :--- | :--- | :--- |');
    for (const sr of assets.speakerReadiness) {
      const visSummary = sr.faceRef
        ? `${sr.faceRef}${sr.bodyRef && sr.bodyRef !== sr.faceRef ? ` + ${sr.bodyRef}` : ''} (共${sr.visualCount}张)${sr.bodyBlurNotice ? ` ${sr.bodyBlurNotice}` : ''}`
        : '—';
      const debutTag = sr.isEpisodeDebut && sr.suggestedCharBadge
        ? ` ｜ 🏷️首秀挂牌「${sr.suggestedCharBadge.name}·${sr.suggestedCharBadge.role}」`
        : sr.badgeNote ? ' ｜ ' + sr.badgeNote : '';
      lines.push(
        `| ${sr.speaker} | ${sr.lines}句/${sr.chars}字 | ${sr.categories.join('/')} | ${sr.roleCard || '—'} | ${visSummary} | ${sr.audioRef || '—'} | ${sr.ready ? '有候选，待实核' : `⚠️ ${sr.gaps.join('；')}`}${debutTag} |`,
      );
    }
  } else {
    lines.push('- *剧本未解析到具名说话人。*');
  }

  if (parsed.danmakuLayerLines.length) {
    lines.push('', '## 四、后期公播弹幕层隔离清单（交 OpenFilm，严禁写进视频提示词正文）', '');
    for (const dl of parsed.danmakuLayerLines) lines.push(dl);
  }

  if (parsed.endStateLines.length) {
    lines.push('', '## 五、集末状态与道具禁区提醒（连戏硬锁）', '');
    for (const el of parsed.endStateLines) lines.push(el);
  }

  lines.push(
    '',
    '## 六、导演案头待填骨架',
    '',
    '| 镜号 | 观众看谁 | 必须看见什么变化 | 交给下一镜 |',
    '| --- | --- | --- | --- |',
    '| <沿用净稿镜号> | <焦点> | <动作及后果> | <接点> |',
    '',
    '场号与镜号分开。前表是整场估时，只用于选镜，不自动把一场当成一镜。分端、生成时长、拟剪、实绑图音沿用采用清单。',
    '复杂段只展开有争议的地标、视线、持物、知情或落音。接实尾等父镜回片，改图或改尾姿只复看相邻接点。',
    '高危段选 1–3 处，用已有声画或临读粗排一轮。无需另制图、精配或全片预演。无争议可跳过。',
    '- 草稿按需跑 `质检 分镜工程`。采用并派生后只跑在线 `studio sync --check` 联检。主创授权且在线检查通过后方可付费，冻结状态不变。',
  );

  if (pickedKb.sections.length > 0) {
    lines.push('', '## 七、按需调取外置知识卡切片（`--挑卡`）', '');
    for (const sec of pickedKb.sections) {
      lines.push(sec, '');
    }
  }

  const markdown = lines.join('\n').trimEnd() + '\n';
  let outRel = null;
  if (outAbs) {
    写入派生文稿(outAbs, markdown);
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    状态: 'ready',
    项目编号: ctx.id,
    剧本路径: scriptRel,
    剧本标题: parsed.title,
    统计: parsed.totals,
    推荐知识卡: allRecommendedCards,
    ...(r.挑卡 ? { 命中知识卡: pickedKb.picked, 未命中知识卡: pickedKb.missing } : {}),
    承接核对: proof,
    复用核对: reuse,
    资产盘点: {
      工作区: assets.workspaceRel,
      有候选待实核人数: assets.speakerReadiness.filter(s => s.ready).length,
      文件待核人数: assets.speakerReadiness.filter(s => !s.ready).length,
      明细: assets.speakerReadiness,
    },
    场次拆解: parsed.scenes.map(sc => ({
      场次: sc.index,
      标题: sc.heading,
      建议轨别: sc.suggestedTrack,
      台词句数: sc.dialogues.length,
      纯字数: sc.spokenChars,
      最短说话净窗秒: sc.minSpeechSec,
      默演秒: sc.silentActionSec,
      建议时长区间秒: sc.estRangeSec,
      片内直出: sc.directIo,
      调度建议: sc.stagingAdvice,
      拆短红线: sc.redlines,
      长视频合拍范式: sc.longShotFit,
      真拆短点: sc.hardSplitPoints,
      推荐挑卡: sc.recommendedCards,
    })),
    输出文件: outRel,
    ...(outRel ? {} : { 备镜包正文: markdown }),
  };
}
