import {deliverySizes} from './画幅.mjs';
import { directorFocus } from './导演表核验.mjs';
import {shotSegment} from './镜号.mjs';
import { recommendRoughPass,roughSeconds,joinsInSequence,planRate } from './声画试排.mjs';
import {
  auditOmniReferenceWarnings,
  classifyOmniImageRef,
  imageTooLarge,
  isOmniReferenceMode,
  isUnblurredFrontOrSideBodyName,
} from './制作送模四视图.mjs';
import { checkRequiredRefs } from './声明参考核验.mjs';
import { inferRefIsKeyFrame, layoutLockConflict, layoutConflictMessage, shotMode } from './参考图用途.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 精确版本 } from './资产.mjs';
import { imageHeader } from './图片头.mjs';
import { frameRole, inspectDeclaredContact, inspectOiiModePlan } from './视频内容路由.mjs';
import { collectUniqueMatches, 写入派生文稿, 安全输出路径, 文件摘要, 解析项目输入路径 } from './存储.mjs';
import {
  buildLeakedMetaRegex,
  DEFAULT_LEAKED_META_RE,
  findFragmentRun,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  stripDialogueQuotes,
  discoverToonflowWorkspace,
  probeAudioDurationSeconds,
  validateModelResolution,
} from './同步检查.mjs';
import {
  canonicalizeVideoModelFamily,
  HAPPYWAN_MAX_DURATION_SEC,
  HAPPYWAN_MIN_DURATION_SEC,
  isHappyWanOiioiiPolicy,
  isLegacyMagi2OiioiiPolicy,
  loadAdoptedEpisodeManifests,
  MAX_SHOT_DURATION_SEC,
  MIN_SHOT_DURATION_SEC,
  prepareEpisodeShotVideoTarget,
  resolveInlineShotMediaRefs,
  resolveShotAssetMediaRefs,
  resolveOiioiiConfigModelFamily,
} from './分集派生与核验.mjs';
import { DEFAULT_PROMPT_POLICY, INLINE_VOICE_DESC_SRC, isLongDirectorPrompt, hasIntentionalInternalCut, visualText, 统计提示词分段预算, 剥离参考职责头, 扫描镜头导演信号 } from './镜头正文.mjs';
import {
  analyzePromptSpeechRate,
  arabicNumberToChineseReading,
  loadProjectSyncPolicy,
  loadStoryboardItems,
  normalizeLF,
  resolveBlindReviewRedactions,
} from './盲审打包与回填.mjs';
import { parseScreenplayMarkdown, publicDisplayRisks } from './剧本解析.mjs';
import { reviewScriptBeats } from './剧本节拍核验.mjs';
import {
  evaluateStageAssetRules,
  extractCanonicalShotKey,
  extractChapterRanges,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  matchesEpisodeFilter,
  parseEpisodeNumber,
} from './连戏与批处理门禁.mjs';
import {
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PUNCT_RE = /[\s\u3000，,。\.！!？?、；;：:“”"‘’'（）()【】\[\]「」『』《》<>—\-–…·~`]/gu;

// 景别与运镜识别（供跨镜镜语复读与景别分布诊断）
const SHOT_SIZE_PATTERNS = [
  ['ECU', /大特写|特写|眼部特写|手部特写/u],
  ['CU', /(?<!中)近景|85mm|100mm/iu],
  ['MS', /中近景|胸上|肩后|过肩|50mm/iu],
  ['M', /(?<!远|全|前|后|画左|画右|画面|左|右)中景(?!处|层|区|里|内|位置)|35mm/iu],
  ['W', /极远景|大远景|远景|全景|广角|24mm|28mm/iu],
];

const EXPLICIT_STATIC_CAM_RE = /Locked-off|三脚架|固定机位|固定不动|固定(?:极远景|大远景|远景|全景|广角|中景|中近景|近景|大特写|特写|越肩|镜头|画面)|静止稳拍|稳机位|稳住同框|低伏稳住|镜头静止/iu;
const EXPLICIT_CAM_MOVE_RE = /(?:镜头|机位|画面)?(?:缓缓推(?:进|近|向|至)|微幅缓推|极缓微推|(?<!缓)缓推(?!过|开|出|回|倒)|慢推|微推|推近|稳步推进|急推|缓拉|后拉|拉远|横移|横摇|带移|跟拍|上摇|下摇|微抬|微仰|下俯|环绕|甩镜)|(?:镜头|机位)推进|推镜头|拉镜头|平稳横移|平稳跟拍|摇镜|摇臂|移焦|拉焦|急甩|甩镜/u;

const CAMERA_MOVE_PATTERNS = [
  ['RACK_FOCUS', /移焦|拉焦/u],
  ['PUSH', /缓缓推(?:进|近|向|至)|微幅缓推|极缓微推|(?<!缓)缓推(?!过|开|出|回|倒)|慢推|微推|推近|稳步推进|(?:镜头|机位)推进|急推|推镜头/u],
  ['PULL', /缓拉|后拉|拉远|拉成全景|拉镜头/u],
  ['TRACK', /跟拍|横移|侧跟|跟冲|平稳跟|带移|(?:镜头|机位)[^，。；\n]{0,8}跟(?:随|着|住|下去|上去|进)/u],
  ['PAN_TILT', /上摇|下摇|横摇|摇镜|摇臂|仰扫|俯扫|(?:镜头|机位|画面)(?:微抬|微仰|下俯)/u],
  ['ORBIT', /环绕/u],
  ['WHIP', /甩镜|急甩|(?:镜头|机位)[^，。；\n]{0,10}甩(?:向|至|到|平)/u],
  ['STATIC', EXPLICIT_STATIC_CAM_RE],
];

function resolvePath(projectDir, inputPath, label) {
  return 解析项目输入路径(projectDir, inputPath, `请通过 ${label} 指定路径。`);
}

const collectMatches = collectUniqueMatches;

function findEarliestShotSizeInSlice(slice) {
  let bestCode = null;
  let bestIndex = Infinity;
  let bestPriority = Infinity;
  SHOT_SIZE_PATTERNS.forEach(([code, re], priority) => {
    const m = re.exec(slice);
    if (!m) return;
    if (m.index + 2 < bestIndex || (Math.abs(m.index - bestIndex) <= 2 && priority < bestPriority)) {
      bestCode = code;
      bestIndex = m.index;
      bestPriority = priority;
    }
  });
  return bestCode;
}

function detectShotSize(body) {
  // 优先识别开场建立段（前 180 字）的主景别，避免多拍长镜末尾局部特写覆盖建立全景/中景
  const leadHit = findEarliestShotSizeInSlice(body.slice(0, 180));
  if (leadHit) return leadHit;
  return findEarliestShotSizeInSlice(body);
}

function detectCameraMoves(visual) {
  const moves = CAMERA_MOVE_PATTERNS.filter(([code, re]) => code !== 'STATIC' && re.test(visual));
  const fixed = EXPLICIT_STATIC_CAM_RE.test(visual) && (!moves.length || !EXPLICIT_CAM_MOVE_RE.test(visual));
  // 横移、后拉和环绕也可能在说人物或环境。只对明确的运镜指令累计负载。
  const camera = visual.split(/[,。;!?\n、]/u).filter(part =>
    /镜头|摄影机|机位|运镜|甩镜|摇镜|移焦|拉焦|跟拍/u.test(part)
      || EXPLICIT_CAM_MOVE_RE.exec(part.replace(/^\s*(?:再|随后|接着|然后|最后)?(?:快速|高速|大幅)?/u, ''))?.index === 0).join('\n');
  const count = moves.filter(([, re]) => re.test(camera)).length;
  return { main: fixed ? 'STATIC' : (moves[0]?.[0] ?? null), count: fixed ? 0 : count };
}

function normalizeSpokenForMatch(text) {
  return arabicNumberToChineseReading(String(text || ''))
    .replace(PUNCT_RE, '')
    .toLowerCase();
}

function bigramOverlap(a, b) {
  if (!a || !b) return 0;
  if (b.includes(a)) return 1;
  if (a.length < 2) return b.includes(a) ? 1 : 0;
  const grams = [];
  for (let i = 0; i < a.length - 1; i++) grams.push(a.slice(i, i + 2));
  let hit = 0;
  for (const g of grams) if (b.includes(g)) hit++;
  return hit / grams.length;
}

const VOICE_SLOT_TO_MODE_AFTER_RE = new RegExp(
  `^${INLINE_VOICE_DESC_SRC}[ \\t　]*\\[(?:画内开口|闭口心声|闭口\\s*OS|OS|画外(?:系统|公告|声源|广播|无线电|通话)?)\\]`,
  'iu',
);
const MUTED_DIRECT_VOICE_RE = new RegExp(
  `(?:@音频(\\d+)|\\{\\{\\s*ref\\s+(\\d+)\\s*\\}\\})${INLINE_VOICE_DESC_SRC}[ \\t　]*\\[(?:画内开口|画外公告|画外系统|闭口心声|闭口\\s*OS)\\][ \\t　]*[：:]?[ \\t　]*「台词」`,
  'giu',
);

function normalizeVoiceTags(text, warn = null) {
  const bound = new RegExp(
    `((?:@音频\\d+|\\{\\{\\s*ref\\s+\\d+\\s*\\}\\})${INLINE_VOICE_DESC_SRC})[ \\t　]*(?:\\[([^\\[\\]\\n「」“”"]{1,96})\\]|〔([^〔〕\\n「」“”"]{1,96})〕)(?=[ \\t　]*[：:]?[ \\t　]*[「“"『])`,
    'giu',
  );
  const normalized = text.replace(bound, (original, slot, ascii, full) => {
    const label = (ascii ?? full).trim();
    const match = label.match(/^(画内开口|开口|闭口心声|闭口\s*OS|OS|画外(?:系统|公告|声源|广播|无线电|通话)?)(?:[，,；;、：: \t]+(.+))?$/iu);
    if (match && !match[2]) return slot + ' [' + match[1] + ']';
    warn?.();
    if (!match) return original;
    const rest = /^(闭口|OS)/iu.test(match[1]) ? match[2].replace(/心声/gu, '') : match[2];
    if (/闭口|开口|画外|心声|默念|旁白|广播|系统|OS/iu.test(rest)) return original;
    return slot + ' [' + match[1] + ']';
  });
  return normalized.replace(/〔(画内开口|开口|闭口心声|闭口\s*OS|OS|画外系统|画外公告|画外声源|画外)〕|\[开口\]/giu,
    (_, mode) => '[' + (!mode || mode === '开口' ? '画内开口' : mode) + ']');
}

function normalizeSlotTags(prompt) {
  return prompt.replace(/[＠｛｝０-９]/gu, s => s.normalize('NFKC'))
    .replace(/(@(?:图片|音频|视频))[ \t　]+(?=\d)/gu, '$1');
}

function checkShotHeadings(body, seg, errors) {
  for (const line of body.split(/\n|(?<=[。;])/u)) {
    const heading = line.trim()
      .replace(/^(?:#{1,6}\s+|第[\d一二三四五六七八九十]+拍[\s:]*|\d+[、.](?!\d)\s*)/u, '')
      .replace(/^([【[(]?)\s*\d+(?:\.\d+)?\s*(?:s|秒)?\s*[-–—~至]\s*\d+(?:\.\d+)?\s*(?:s|秒)[\s:|]*/iu, '$1');
    if (!/[【[(:*|]/u.test(heading) && !/^\s*#{1,6}\s+|\|/u.test(line)) continue;
    const hit = heading.match(/^(?:[【[(]|\*{1,2})?\s*(起势预载|蓄势定重|启动推进|节奏顿停|命中交锋|受力瞬爆|惯性滑退|稳步收尾)(?:\*{1,2})?\s*(?:[】\]):|]|$)/u);
    if (hit) errors.push('[拆拍标题泄露P0] ' + seg + ' 正文含拆拍标题「' + hit[1] + '」');
  }
}

function checkContinuousTail(body, seg, dur, warnings) {
  const locked = 'Locked-off tripod shot, no cuts.';
  const moving = 'One continuous camera move, no cuts.';
  const declared = /(?:^|[。,;:【】\s])(?:全程|固定机位)?(?:一镜到底|单一长镜头|(?:单镜头)?连续镜头?)(?=[。,;:】\s]|$)/u.test(body);
  if (!declared && !body.includes(locked) && !body.includes(moving)) return;
  const picture = body.replace(/(?:^|\n)\s*【(?:声音|配音|音效)】[^【]*$/u, '').trimEnd();
  if (hasIntentionalInternalCut(picture)) return;
  const fixed = /固定机位|固定镜头|三脚架/u.test(picture) && !EXPLICIT_CAM_MOVE_RE.test(picture);
  if (!picture.endsWith(locked) && (fixed || !picture.endsWith(moving))) {
    warnings.push('[连续镜尾签待核] ' + seg + ' 镜尾应为 ' + (fixed ? locked : moving + ' 或 ' + locked));
  }
  if (!(dur > 0 && dur < 20)) return;
  // 普通动作窗可已包含余势。只采信明确标出的余势或动作终点。
  const action = body.replace(/【(?:声音|配音|音效|摄影机|机位|运镜|光线与风格)】[\s\S]*?(?=\n\s*【|$)/gu, '\n');
  const explicit = action.match(/镜尾\s*(?:预?留|保留)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)\s*(?:动作)?余势/iu);
  const range = [...action.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)\s*:?\s*(?:动作)?余势/giu)].at(-1);
  const end = [...action.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|秒)\s*:?\s*(?:主)?动作结束(?=[。,;!\s]|$)/giu)].at(-1);
  const seconds = explicit ? Number(explicit[1])
    : range && Number(range[2]) === dur ? dur - Number(range[1])
    : end ? dur - Number(end[1]) : null;
  if (seconds !== null && seconds >= 0 && seconds < 0.5 - 1e-9) {
    warnings.push('[连续镜余势不足] ' + seg + ' 标注余势仅 ' + Number(seconds.toFixed(6)) + 's，若需收势可留约 0.5s，动作中切则核下镜接点');
  }
}

// directing 仅供体检。时长是镜内秒数，每个 reactionSec 代表一处已标明的实景反应。
function checkDeclaredShot(d, seg, duration, editSec, warnings, syncPolicy) {
  if (!d) return;
  if (d.spaceChange === true && d.spaceEstablished !== true) {
    warnings.push(`[空间回位待核] ${seg} 标明空间关系改变，请核对同框参照、视线或跟镜是否交代新位置`);
  }
  if (d.foregroundCheers !== undefined) {
    const lines = d.foregroundCheers;
    if (!Array.isArray(lines) || lines.some(s => typeof s !== 'string' || !s.trim())) {
      warnings.push('[前景欢呼待核] ' + seg + ' 请按每句一项列出普通话短句');
    } else if (lines.length < 1 || lines.length > 2) {
      warnings.push('[前景欢呼待核] ' + seg + ' 已列 ' + lines.length + ' 句，建议 1–2 句短促普通话');
    }
  }
  const seconds = (name, n, lo, hi) => {
    if (Number.isFinite(n) && n >= 0 && (n < lo || n > hi)) {
      warnings.push('[' + name + '时长待核] ' + seg + ' 标注为 ' + n + ' 秒，建议 ' + lo + '–' + hi + ' 秒');
    }
  };
  for (const [label, sec] of [['关键前置', d.setupSec], ['反应镜', d.reactionSec]]) {
    if (Number.isFinite(sec) && (sec < 0 || (duration > 0 && sec > duration))) {
      warnings.push('[' + label + '时长待核] ' + seg + ' 标注超出本镜时窗');
    }
  }
  if (d.kind === '高危短镜') seconds(d.kind, duration, 3, 7);
  const range = syncPolicy?.longWalkSecRange;
  if (d.kind === '长走位' && Array.isArray(range) && range.length === 2 &&
      range.every(Number.isFinite) && range[0] > 0 && range[1] >= range[0]) {
    seconds(d.kind, duration, range[0], range[1]);
  }
  if (Number.isSafeInteger(d.denseUiCards) && d.denseUiCards > 1) {
    warnings.push('[密字UI卡数待核] ' + seg + ' 标注 ' + d.denseUiCards + ' 张，建议单镜至多一卡');
  }
}

// 正文只给下界，旧稿若标出更多仍提醒一次，避免漏核或重复报数。
function checkShotLoad(d, observed, seg, duration, editSec, warnings) {
  const count = key => Math.max(observed[key] || 0, Number.isSafeInteger(d?.[key]) ? d[key] : 0);
  const hits = count('primaryHits');
  if (hits > 1) {
    const source = hits === observed.primaryHits ? '正文疑有 ' : '标注 ';
    warnings.push('[主命中次数待核] ' + seg + ' ' + source + hits + ' 次，核对前一击如何逼出下一招、落点和收势是否看清，同一股劲可连拍');
  }
  // 生成与计划取用的短窗均需可读。两人同框、跟拍后收稳或短暂静止本身不代表过载。
  const window = Math.min(duration > 0 ? duration : Infinity, editSec ?? Infinity);
  if (window <= 8) {
    const pressure = [['主体', 'subjectCount', '人'], ['核心变化', 'changeCount', '处'], ['运镜', 'moveCount', '种']]
      .filter(([, key]) => count(key) > 2)
      .map(([name, key, unit]) => name + (count(key) === observed[key] ? '疑有 ' : '标注 ') + count(key) + ' ' + unit);
    if (pressure.length) warnings.push('[短镜调度待核] ' + seg + ' ' + window + ' 秒内' + pressure.join('、')
      + '，核对视线转移、腾手或换支撑等串行动作。同框反应和同一动作的余势可并行');
  }
}

const SIZE_STEPS = ['W', 'M', 'MS', 'CU', 'ECU'];
const DECLARED_MOVES = new Set([...CAMERA_MOVE_PATTERNS.map(([code]) => code), 'DOLLY_ZOOM']);
const declaredShot = item => item?.directing ?? item?.rawData?.directing;
const plannedSeconds=roughSeconds;
function declaredEpisode(item) {
  const ep = parseEpisodeNumber(item.rawData?.ep ?? item.ep);
  const prefix = /^EP?(\d+)[-_]/iu.exec(item.seg);
  const segEp = prefix ? Number(prefix[1]) : null;
  if (ep !== null && segEp !== null && ep !== segEp) return null;
  return ep ?? segEp;
}
const validDeg = n => Number.isFinite(n) && n >= 0 && n <= 360;
const sameId = (a, b) => typeof a === 'string' && a.trim() && a === b;

function checkDeclaredSequence(items, warnings, syncPolicy, adjacent) {
  const episodes = new Map();
  let previous, run = 0;
  const limit = Number(syncPolicy?.maxReactionShotsPerEp);
  for (const [idx, item] of items.entries()) {
    const d = declaredShot(item);
    const { seg } = item;
    const ep = d && declaredEpisode(item);
    if (!d || ep === null) { previous = null; run = 0; continue; }
    if (!episodes.has(ep)) episodes.set(ep, { reactions: [], zooms: [] });
    const { reactions, zooms } = episodes.get(ep);
    if (Number.isFinite(d.reactionSec) && d.reactionSec > 0) reactions.push(seg);
    if (d.cameraMove === 'DOLLY_ZOOM') zooms.push(seg);

    const scene = extractExplicitShotSceneCode(item)?.code ?? d.scene;
    const p = adjacent(idx) && previous?.ep === ep && previous.scene === scene ? previous.d : null;
    const pair = previous?.seg + ' → ' + seg;
    const size = SIZE_STEPS.indexOf(d.shotSize);
    const move = DECLARED_MOVES.has(d.cameraMove);
    const multi = hasIntentionalInternalCut(剥离参考职责头(stripDialogueQuotes(item.prompt || '')));
    previous = multi ? null : { ep, scene, seg, d };
    // 同侧正反打、不同叙事任务和内部切镜都可以延续相同景别。
    if (multi || !p || !sameId(p.subjectId, d.subjectId) || p.shotFunc !== d.shotFunc) {
      run = multi ? 0 : 1;
      continue;
    }
    const angleDiff = validDeg(p.angleDeg) && validDeg(d.angleDeg) ? Math.abs(p.angleDeg - d.angleDeg) : null;
    const angle = angleDiff === null ? null : Math.min(angleDiff, 360 - angleDiff);
    const sameView = p.axisId === d.axisId && p.axisSide === d.axisSide && p.height === d.height && (angle === null || angle < 30);
    run = sameView && move && size >= 0 && p.shotSize === d.shotSize && p.cameraMove === d.cameraMove ? run + 1 : 1;
    if (run === 3) warnings.push('[景别运镜复读待核] 至 ' + seg + ' 同主体连续三镜同为 ' + d.shotSize + ' / ' + d.cameraMove + '，核对人物态度、距离或受力是否有新变化');
    if (!sameView || angle === null || size < 0 || !SIZE_STEPS.includes(p.shotSize)) continue;
    if (Math.abs(size - SIZE_STEPS.indexOf(p.shotSize)) < 2) {
      warnings.push('[同主体跳切待核] ' + pair + ' 视点相近，核对动作或视线是否顺接。若位置、情绪变化清楚可沿用原机位');
    }
  }
  for (const { reactions, zooms } of episodes.values()) {
    if (Number.isSafeInteger(limit) && limit > 0 && reactions.length > limit) {
      warnings.push('[反应镜处数待核] ' + reactions.join('、') + ' 超过本项目提示值 ' + limit + ' 处，复核有无重复反馈');
    }
    if (zooms.length > 1) warnings.push('[眩晕变焦待核] ' + zooms.join('、') + ' 同集超过一次，请复核设计依据');
  }
}

function checkHudWindows(hud, seg, errors, warnings) {
  const timedCards = [];
  let hasSingleCardOverLimit = false;
  for (const [i, card] of (Array.isArray(hud) ? hud : [hud]).entries()) {
    // OpenFilm 的公播壳层可跨镜，不是单屏信息卡。
    if (!card || ['live_hud', 'loc_badge', 'char_badge', 'sys_bar'].includes(card.type)) continue;
    const fields = card.fields ?? card.items;
    const start = card.start ?? card.in ?? 0;
    const time = card.durationSec ?? card.duration;
    const end = card.end ?? card.out ?? (Number.isFinite(time) ? start + time : undefined);
    const label = seg + ' 第' + (i + 1) + '张';
    if (Array.isArray(card.fields) && Array.isArray(card.items) && card.fields.length !== card.items.length)
      errors.push('[单屏HUD冲突] ' + label + '两份字段列表项数不一致');
    if (Number.isFinite(time) && Number.isFinite(end) && Math.abs(end-start-time)>0.001)
      errors.push('[单屏HUD冲突] ' + label + '起止与持续时间不一致');
    let validCount = 0;
    if (Array.isArray(fields)) {
      const count = fields.filter(f => typeof f === 'string' ? f.trim()
        : Number.isFinite(f) || (f && typeof f === 'object' && !Array.isArray(f) && Object.keys(f).length)).length;
      validCount = count;
      if (count > 4) {
        hasSingleCardOverLimit = true;
        errors.push('[单屏HUD超项P0] ' + label + '有' + count + '项，单屏上限4项');
      }
      if (count !== fields.length) warnings.push('[单屏HUD字段待核] ' + label + '含空项或无效项');
    } else if (fields !== undefined && fields !== null) {
      warnings.push('[单屏HUD字段待核] ' + label + '字段列表须为数组');
    }
    if (card.start === undefined && card.in === undefined && end === undefined) continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      warnings.push('[单屏HUD时窗待核] ' + label + '起止秒无效');
    } else {
      if (end - start > 6 + 1e-9) {
        errors.push('[单屏HUD超时P0] ' + label + '显示' + Number((end - start).toFixed(9)) + '秒，上限6秒');
      }
      if (validCount > 0 && validCount <= 4) timedCards.push({ start, end, count: validCount });
    }
  }
  if (!hasSingleCardOverLimit && timedCards.length > 1) {
    let maxOverlap = 0;
    for (const { start: t } of timedCards) {
      const sum = timedCards.reduce((acc, c) => (c.start <= t && t < c.end - 1e-9 ? acc + c.count : acc), 0);
      if (sum > maxOverlap) maxOverlap = sum;
    }
    if (maxOverlap > 4) {
      errors.push('[单屏HUD超项P0] ' + seg + ' 多张HUD同屏重叠达' + maxOverlap + '项，单屏上限4项');
    }
  }
}

// 仅显式标为带字 UI 的图片参与硬检查。文件名和分析出的疑似 UI 仍只提示。
function checkTextPanels(refs, seg, errors, warnings) {
  const panels = refs.filter(r => r.mediaType === 'image' && typeof r.role === 'string'
    && /^带字\s*UI(?:图|卡)?$/iu.test(r.role.trim()));
  if (panels.length > 1) errors.push('[带字UI超量P0] ' + seg + ' 实绑 ' + panels.length + ' 张带字 UI，单镜限 1 张');
  checkHudWindows(panels.map(r => ({ fields:r.fields })), seg + ' 带字UI参考', errors, warnings);
}

function checkShotImageRoles(body, seg, refs, warnings) {
  const smallCast = /(?:^|[。,;:【】\n])\s*(?:单人(?:中?近景|大?特写)|双人对手戏)(?=[。,;:】\s]|$)/u.test(body)
    && !/群戏|群像|多人同框|[三四五六七八九十3-9]人同框/u.test(body);
  const offscreen = /(?:^|[。,;:【】\n])\s*(?:本镜|全镜|全程)?(?:不拍死兽(?:正面)?|(?:死兽|活兽)不(?:出镜|入画)|无需活兽)(?=[。,;:】\s]|$)/u.test(body);
  if (!smallCast && !offscreen) return;
  let characters = 0;
  for (const ref of refs) {
    if (ref.mediaType !== 'image' || ref.isKeyFrame) continue;
    const role = String(ref.role || '').trim();
    const file = path.win32.basename(String(ref.file || ref.rel || ''));
    if (role ? /^(?:角色图?|人物图|角色定妆|脸部特写|[正侧背]面全身)$/u.test(role)
      : /_(?:脸部特写|[正侧背]面全身)(?:_面部模糊|_无五官(?:素面)?|_无脸(?:素面)?)?(?:_扩边送模|_中性灰送模)?\.(?:png|jpe?g)$/iu.test(file)) characters++;
    if (offscreen && (role ? role === '活兽母版' : /(?:^|[_-])活兽母版\.(?:png|jpe?g)$/iu.test(file))) {
      warnings.push('[活兽母版待核] ' + seg + ' 本镜明确不拍兽体或正面，请核对 ' + (ref.tag || file || role) + ' 是否需要保留');
    }
  }
  if (smallCast && characters > 4) warnings.push('[角色图超量待核] ' + seg + ' 已绑 ' + characters + ' 张角色图，单人近景或双人对手戏建议不超过 4 张');
}

function checkDirectingAssignments(action, seg, refs, audioPlan, errors, warnings) {
  const sentences = action.split(/[。；;！!\n]/u).map(s => s.trim());
  for (const sentence of sentences) {
    const card = sentence.match(/^(?:单屏|单卡)\s*(?:HUD|信息窗|信息卡)\s*[：:]?\s*(?:显示\s*(\d+)\s*项[，,]?\s*)?(?:持续\s*(\d+(?:\.\d+)?)\s*(?:秒|s))?$/iu);
    if (card && (Number(card[1]) > 4 || Number(card[2]) > 6)) {
      warnings.push('[单屏HUD待核] ' + seg + ' ' + sentence.replace(/\s+/gu, ''));
    }
    if (/^(?:片内)?(?:私域\s*UI|鉴定卡|3D\s*(?:交互|全息)(?:面板|界面)?)\s*(?:交由|交给|由)\s*(?:OpenFilm|后期)\s*平面(?:叠加|代做|补做)$/iu.test(sentence)) {
      warnings.push('[片内派工待核] ' + seg + ' ' + sentence);
    }
  }
  if (audioPlan && audioPlan !== 'keep') return;
  if (!sentences.some(s => /^(?:全程无人声|全程静音|无任何人声|纯默片)$/u.test(s))) return;
  if (/后期(?:配音|补音)|后配|补录/u.test(action)) return;
  const audios = refs.filter(r => r.mediaType === 'audio');
  for (const m of action.matchAll(MUTED_DIRECT_VOICE_RE)) {
    const ref = m[1] ? audios[Number(m[1]) - 1] : refs[Number(m[2]) - 1];
    if (ref?.mediaType !== 'audio' || isNegatedVoiceUse(action.slice(0, m.index))) continue;
    errors.push('[直出人声与静音冲突P0] ' + seg + ' 全镜要求无声，同时实绑音色并要求直出台词');
    return true;
  }
}

/**
 * 分析单条视频分镜提示词的全部导演级质量风险（零磁盘写操作，供 导演体检 与 盲审导出 共同复用）。
 */
export function analyzeShotDirectingRisks(item, { syncPolicy = {}, explicitEmptyRefs = false } = {}) {
  const seg = item.seg || 'UNKNOWN';
  const prompt = normalizeLF(item.prompt || '').trim();
  const promptNoDlg = stripDialogueQuotes(prompt);
  const dur = (item.duration !== null && item.duration !== undefined && item.duration !== '' && Number.isFinite(Number(item.duration)))
    ? Number(item.duration)
    : null;
  const refs = Array.isArray(item.refs) ? item.refs.map(r =>
    r.mediaType === 'image' && !r.file && typeof r.rel === 'string'
      ? { ...r, file: path.win32.basename(r.rel) } : r) : [];
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, syncPolicy.extraLeakedMetaPatterns || []);

  const errors = [];
  const warnings = [];
  const tags = []; // 短标签汇总，供盲审打包预检提示复用

  let mixedVoiceTag = false;
  const performance = normalizeVoiceTags(剥离参考职责头(prompt), () => { mixedVoiceTag = true; });
  const action = performance.replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’/gu,
    quote => /[\p{L}\p{N}]/u.test(quote) ? '「台词」' : '「」');
  const body = action.normalize('NFKC');
  const speech = analyzePromptSpeechRate(performance, dur);
  const audioPlan = String(item.audioPlan || item.rawData?.audio_plan || item.rawData?.audioPlan || '').trim();
  const directing = declaredShot(item);
  const editSec = plannedSeconds(item);
  const focus=directorFocus(item);
  if (focus.conflict) warnings.push('[导演短表待核] '+seg+' 的 change 与 mustSee 不一致，核对可见变化');
  if (focus.provided && focus.missing.length) warnings.push('[导演短表待核] '+seg+' 已写镜头意图但缺 '+focus.missing.join('、')+'，可直接看原表，不重复填');
  checkDeclaredShot(directing, seg, dur, editSec, warnings, syncPolicy);
  checkRequiredRefs(directing?.requiredRefs, item.refs, seg + ' 必要参考', errors, warnings);
  checkTextPanels(refs, seg, errors, warnings);
  checkHudWindows(item.hud ?? item.rawData?.hud, seg, errors, warnings);
  const screens = item.overlays ?? item.rawData?.overlays;
  if (Array.isArray(screens)) checkHudWindows(screens.filter(h => h && (Array.isArray(h.items) ||
    Array.isArray(h.fields) || /hud|screen_card/iu.test(h.type))), seg, errors, warnings);
  const muteConflictBlocked = checkDirectingAssignments(normalizeSlotTags(action), seg, refs, audioPlan, errors, warnings);
  checkShotHeadings(body, seg, errors);
  checkShotImageRoles(body, seg, refs, warnings);
  if (mixedVoiceTag) warnings.push('[声态标签待核] ' + seg + ' 请核对音频槽后的声态，动作和语气放在标签外');
  const budget = 统计提示词分段预算(prompt, { ...DEFAULT_PROMPT_POLICY, durationSec: dur ?? undefined });
  const maxLen = Math.max(budget.长度.正文UTF16, budget.长度.JSON字段UTF16);
  const audioSumSec = Number(refs.reduce((s, r) => s + (r.audioSec || 0), 0).toFixed(3));
  const visual = visualText(promptNoDlg);
  const moves = detectCameraMoves(visual);
  const shotSize = SIZE_STEPS.includes(directing?.shotSize) ? directing.shotSize : detectShotSize(visual);
  const cameraMove = DECLARED_MOVES.has(directing?.cameraMove) ? directing.cameraMove : moves.main;
  const oiConfig = item.sourceKind === 'oiioii_composition' ? item.rawData?.generation_config : null;
  const oiModel = oiConfig && resolveOiioiiConfigModelFamily(oiConfig.mcp_method_name, oiConfig.model_version);
  const happyWanInComposition = /^happywan/iu.test(oiModel || '');
  const channel = happyWanInComposition ? 'oiioii_happywan' : item.channel;
  const modelLabel = happyWanInComposition
    ? (oiModel === 'happywanprime' ? 'OiiOii HappyWan Prime' : 'OiiOii HappyWan')
    : item.modelLabel;

  // === A. P0 硬阻断项 ===
  const contentProfile = [item.contentProfile, item.拍摄重点, item.rawData?.contentProfile, item.rawData?.拍摄重点]
    .find(value => typeof value === 'string' && value.trim())?.trim();
  const contact = inspectDeclaredContact({ seg, duration: dur, refs: item.refs, contentProfile });
  const explicitMode = shotMode(item);
  if (refs.some((ref, i) => layoutLockConflict({ ...ref, role: ref.role || item.rawData?.references?.[i]?.role }))) {
    errors.push('[KF用途冲突] ' + seg + ' ' + layoutConflictMessage);
  }
  const frameRoles = new Set(refs.map((ref, i) => ref.mediaType === 'image' && frameRole(ref.role || item.rawData?.references?.[i]?.role)));
  const doubleLock = explicitMode === 'frame2Video' || contentProfile === '刚体接触'
    || (frameRoles.has('首帧') && frameRoles.has('尾帧'));
  errors.push(...contact.errors);
  warnings.push(...contact.warnings);
  if (explicitMode && explicitMode !== 'auto') {
    const chHint = `${modelLabel || ''} ${channel || ''}`;
    const isOiiLike = !/^toonflow/iu.test(channel || '') && !/seedance|即梦|veo/iu.test(chHint);
    if (isOiiLike) {
      const modePlan = inspectOiiModePlan({ seg, mode: explicitMode, contentProfile, duration: dur, refs: item.refs });
      for (const me of modePlan.errors) {
        if (me !== layoutConflictMessage && !contact.errors.includes(me)) errors.push(`[Oii模式冲突P0] ${seg} ${me}`);
      }
    }
  }
  const resErr = validateModelResolution(seg, modelLabel || channel, item.resolution);
  if (resErr) {
    errors.push(`[分辨率违例] ${resErr}`);
    tags.push(`[分辨率违例:${item.resolution}]`);
  }
  const isToonflow = /^toonflow/iu.test(channel || '');
  const shotChannelHint = `${modelLabel || ''} ${channel || ''} ${path.basename(item.filePath || '')}`;
  const isExplicitLegacyMagi2 = !isToonflow && isLegacyMagi2OiioiiPolicy(syncPolicy, shotChannelHint);
  const isExplicitSeedanceOrVeo = /seedance|即梦|veo/iu.test(shotChannelHint);
  const hasProjectHwConfig = Boolean(String(syncPolicy?.oiioiiPrimaryModel || '').trim())
    || Number(syncPolicy?.oiioiiMaxDurationSec) > 20;
  const happyWanMode = !isToonflow && !isExplicitLegacyMagi2 && !isExplicitSeedanceOrVeo && (
    /happywan|\bwan\b/iu.test(shotChannelHint)
    || /oiioii/iu.test(shotChannelHint)
    || (channel === 'standalone_txt' && hasProjectHwConfig && isHappyWanOiioiiPolicy(syncPolicy, shotChannelHint))
  );
  const minDur = happyWanMode
    ? Math.max(HAPPYWAN_MIN_DURATION_SEC, Number(syncPolicy.oiioiiMinDurationSec) || HAPPYWAN_MIN_DURATION_SEC)
    : MIN_SHOT_DURATION_SEC;
  const maxDur = happyWanMode
    ? Math.min(HAPPYWAN_MAX_DURATION_SEC, Number(syncPolicy.oiioiiMaxDurationSec) || HAPPYWAN_MAX_DURATION_SEC)
    : MAX_SHOT_DURATION_SEC;
  if (dur !== null && (dur < minDur || dur > maxDur)) {
    errors.push(`[时长越界] ${seg} duration=${dur}s 超出模型合法区间 [${minDur}, ${maxDur}]s`);
  } else if (item.routePlatform === 'invalid_duration') {
    errors.push(`[模型分流越界] ${seg} 的时长或采用通道与模型能力不匹配`);
  }
  if (/oiioii/iu.test(channel || '') && isExplicitLegacyMagi2 && dur !== null && dur >= 20) {
    errors.push(`[双端分流违例] ${seg} 显式走历史 Magi-2 通道但时长 ${dur}s >= 20s（≥20s 须切 HappyWan 2–45s 主力通道或走 Toonflow Seedance 2.5）`);
  }
  const allowShortSeedance = Boolean(
    item.allowShortSeedance
    || syncPolicy.enableOiiOii === false
    || syncPolicy.allowShortSeedance
    || (Array.isArray(syncPolicy.allowShortSeedanceSegs) && syncPolicy.allowShortSeedanceSegs.includes(seg)),
  );
  if (channel === 'toonflow_seedance25' && dur !== null && dur < 20 && !allowShortSeedance) {
    const defaultModel = isHappyWanOiioiiPolicy(syncPolicy) ? 'HappyWan' : 'Magi-2';
    warnings.push(`[短镜占长段通道预警] ${seg} 时长 ${dur}s < 20s 却走 Toonflow Seedance 2.5 按条通道（常规短镜宜走 OiiOii ${defaultModel} 1080p）`);
  }
  if (audioSumSec > MAX_REF_AUDIO_SECONDS) {
    errors.push(`[参考音频超限] ${seg} 参考音频总长 ${audioSumSec}s > ${MAX_REF_AUDIO_SECONDS}s`);
  }
  if (refs.some(r => r.isClear4View)) {
    errors.push(`[禁用清晰四视图] ${seg} 实绑清晰四视图原版（须改用 --split 拆分单图或 *_送模四视图.png）`);
  }
  if (refs.some(r => r.isWebp)) {
    errors.push(`[禁用WEBP] ${seg} 实绑 .webp 参考图（须转为 PNG/JPG）`);
  }
function readImageDimensionsFast(absPath) {
  if (!absPath || !fs.existsSync(absPath)) return null;
  let fd;
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size < 24) return null;
    const readLen = Math.min(stat.size, 65536);
    const buf = Buffer.allocUnsafe(readLen);
    fd = fs.openSync(absPath, 'r');
    const n = fs.readSync(fd, buf, 0, readLen, 0);
    if (n >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf[12] === 0x49 && buf[13] === 0x48 && buf[14] === 0x44 && buf[15] === 0x52) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (n >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < n) {
        if (buf[off] !== 0xff) { off++; continue; }
        while (off < n && buf[off] === 0xff) off++;
        if (off >= n) break;
        const marker = buf[off++];
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (off + 2 > n) break;
        const segLen = buf.readUInt16BE(off);
        if (segLen < 2 || off + segLen > n) break;
        if (
          (marker >= 0xc0 && marker <= 0xc3)
          || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb)
          || (marker >= 0xcd && marker <= 0xcf)
        ) {
          if (off + 7 <= n) {
            return { height: buf.readUInt16BE(off + 3), width: buf.readUInt16BE(off + 5) };
          }
          break;
        }
        off += segLen;
      }
      if (stat.size <= 25 * 1024 * 1024) {
        const parsed = imageHeader(fs.readFileSync(absPath));
        if (parsed?.width && parsed?.height) return { width: parsed.width, height: parsed.height };
      }
    }
  } catch { /* ignore */ } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  return null;
}

const escapeLiteralRe = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bannedHudBases = (syncPolicy.bannedHudBasenames || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
  const bannedHudUriRes = (syncPolicy.bannedHudUriPatterns || [])
    .map(p => String(p || '').trim())
    .filter(Boolean)
    .map(p => new RegExp(escapeLiteralRe(p), 'iu'));
  for (const r of refs) {
    const rBase = path.basename(String(r.rel || r.file || '')).toLowerCase();
    const rFull = String(r.rel || r.file || '');
    const rUri = String(r.uri || '');
    if (
      (rBase && bannedHudBases.some(b => rBase === b || rBase.includes(b)))
      || bannedHudUriRes.some(re => re.test(rFull) || (rUri && re.test(rUri)))
    ) {
      errors.push(`[禁用公播壳层送模P0] ${seg} 实绑禁送模公播壳层「${r.file || r.rel}」（公播壳层仅交 OpenFilm 渲染，严禁送视频模型）`);
    }
    if (r.mediaType === 'image' && !r.isKeyFrame) {
      const rawBase = path.basename(String(r.rel || r.file || ''), path.extname(String(r.rel || r.file || '')));
      const rawNameWithExt = path.basename(String(r.rel || r.file || ''));
      if (/\.(?:png|jpe?g|webp)$/iu.test(rawNameWithExt) && isUnblurredFrontOrSideBodyName(rawBase)) {
        warnings.push(`[全身参考未打码提醒] ${seg} 实绑未打码正/侧全身图「${r.file || rawNameWithExt}」→ 建议优先使用 *_面部模糊.png 或无五官素面全身图，防小脸抢脸部特写权重`);
      }
    }
    if (r.mediaType === 'image' && Number.isFinite(r.bytes) && imageTooLarge(r.bytes)) {
      errors.push(`[参考图超体积上限P0] ${seg} 参考图「${r.file || r.rel}」体积 ${(r.bytes / (1024 * 1024)).toFixed(2)} MiB >= 10 MiB 网关上限`);
    }
    if (r.mediaType === 'image' && r.absPath) {
      const dims = readImageDimensionsFast(r.absPath);
      if (item.status === 'empty' && (!dims || Math.max(dims.width, dims.height) < 32)) {
        const reason = dims ? '疑似占位图 ' + dims.width + 'x' + dims.height : '尺寸不可读';
        warnings.push('[参考图尺寸待核] ' + seg + '「' + (r.file || path.basename(r.absPath)) + '」' + reason);
      }
      if (dims && Math.max(dims.width, dims.height) >= 32 && Math.min(dims.width, dims.height) < 300) {
        errors.push(`[参考图过窄阻断P0] ${seg} 参考图「${r.file || r.rel}」像素尺寸 ${dims.width}x${dims.height} 存在 < 300px 窄边（严禁喂入视频模型，请改用 ≥300px 独立高清立绘）`);
      }
    }
  }
  if (budget.状态 === 'blocked') {
    errors.push(`[长度超硬限] ${seg} 提示词 ${maxLen} 字超本地硬限 ${budget.长度.上限} 字`);
  }
  const fragHits = findFragmentRun(performance.normalize('NFKC').replace(
    /(\d)[ \t]*(?:s|秒钟?)?[ \t]*[—\-–~至][ \t]*(?=\d+(?:\.\d+)?[ \t]*(?:s(?![a-z])|秒))/giu, '$1–',
  ));
  if (fragHits.length >= 3) {
    warnings.push(`[碎秒拍提醒] ${seg} 动作段包含 ${fragHits.length} 处 < 0.8s 碎秒时间段：${fragHits.join('、')}（核对动作路径与反应能否看清，再决定是否合并）`);
    tags.push(`[碎秒拍:${fragHits.length}]`);
  }
  // 仅剥离单行/双行闭合角色发声引文，保留非发声引号（如“LIVE角标”“字幕安全区”）及异常跨段引号以防绕过黑名单元词检测
  const promptNoSpokenDlgOnly = prompt.replace(
    /“([^”\n]{1,160})”|"([^"\n]{1,160})"|「([^」\n]{1,160})」|『([^』\n]{1,160})』/gu,
    (full, q1, q2, q3, q4, offset) => {
      const before = (prompt.slice(Math.max(0, offset - 56), offset).split(/[。！？!；;\n]/u).at(-1) || '');
      const after = prompt.slice(offset + full.length, offset + full.length + 14);
      if (isVisualOnlyQuoteContext(before, after)) return full;
      const hasCue = /\[(?:画内开口|闭口心声|闭口\s*OS|OS|画外[^\]]*)\]|(?:开口|张嘴|张口|闭口|默念|心声|\bOS\b|播报|提示音|响起|念道|宣判|低语|暴喝|厉喝|高喝|喝令|欢呼|说|道|问|答|喊|喝|叹|骂|@音频\d+|\{\{\s*ref\s+\d+\s*\}\})/iu.test(before);
      return hasCue ? '“”' : full;
    },
  );
  if (effectiveMetaRe && (effectiveMetaRe.test(promptNoDlg) || effectiveMetaRe.test(promptNoSpokenDlgOnly))) {
    const metaHits = [...new Set([
      ...collectMatches(promptNoDlg, effectiveMetaRe),
      ...collectMatches(promptNoSpokenDlgOnly, effectiveMetaRe),
    ])];
    errors.push(`[违禁元词/否定词] ${seg} 正文命中黑名单元词：${metaHits.join('、')}`);
  }
  // 首行画幅/时长与正文时间轴越界核查（兼容中文“秒”与英文“s”，避开 \b 不认中文字符的问题）
  const firstPromptLine = (prompt.split('\n')[0] || '').normalize('NFKC');
  if (dur !== null) {
    const headDurMatch = firstPromptLine.match(/^\s*(\d+(?:\.\d+)?)\s*(?:s(?![a-z0-9_])|秒(?:钟)?)(?!\s*(?:后|时|处|内|起|至|[-–—~～]))/iu);
    if (headDurMatch && Math.abs(Number(headDurMatch[1]) - dur) >= 0.5) {
      errors.push(`[首行秒数不一致P0] ${seg} 首行声明 ${headDurMatch[1]}s 与节点配置时长 ${dur}s 不一致`);
    }
    const bodyForTimeScan = 剥离参考职责头(promptNoDlg.normalize('NFKC'));
    const overRanges = [];
    for (const tm of bodyForTimeScan.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|秒钟?)?\s*[—\-–~～至]\s*(\d+(?:\.\d+)?)\s*(?:s(?![a-z])|秒)/giu)) {
      const tEnd = Number(tm[2]);
      const tStart = Number(tm[1]);
      if (Number.isFinite(tEnd) && tEnd > tStart && tEnd > dur + 0.05) {
        overRanges.push(`${tm[1]}–${tm[2]}s`);
      }
    }
    if (overRanges.length > 0) {
      errors.push(`[时间轴超镜长P0] ${seg} (配置 ${dur}s) 正文动作/台词时间段超出镜长：${overRanges.join('、')}（必导致片尾动作或尾字被硬腰斩）`);
    }
  }
  const expectedRatio = String(syncPolicy.aspectRatio || '').trim();
  const declaredRatio=String(item?.ratio||item?.aspectRatio||'').trim();
  for (const ratio of new Set([expectedRatio,declaredRatio].filter(Boolean))) {
    if (!Object.hasOwn(deliverySizes,ratio)) errors.push('[画幅错配P0] '+seg+' 正式画幅仅支持 9:16 / 16:9，收到 '+ratio);
  }
  if (expectedRatio && declaredRatio && expectedRatio!==declaredRatio) errors.push('[画幅错配P0] '+seg+' 分镜数据与本剧画幅不符');
  if (expectedRatio === '16:9' && /\b9\s*:\s*16\b/u.test(firstPromptLine)) {
    errors.push(`[画幅错配P0] ${seg} 首行声明 9:16 竖屏，与当前剧目主画幅 16:9 冲突`);
  } else if (expectedRatio === '9:16' && /\b16\s*:\s*9\b/u.test(firstPromptLine)) {
    errors.push(`[画幅错配P0] ${seg} 首行声明 16:9 横屏，与当前剧目主画幅 9:16 冲突`);
  }
  // 文字可能在描述多张卡。仅提示阅读压力，结构化单卡一律按同一边界核对。
  {
    let hudItemCount = 0;
    let maxHudDurSec = 0;
    for (const hm of promptNoSpokenDlgOnly.matchAll(/(?:HUD|全息(?:鉴别|提示|结算|扫描)?(?:面板|卡|框|界面))(?:[^。！？\n]{0,24}?(?:显示|列出|含|包含|浮现)[：:\s]*|[：:\s]*)[「『“"\[【]([^」』”"\]】\n]{6,160})[」』”"\]】]/giu)) {
      const fields = hm[1].split(/[｜|；;、\n]+/u).map(s => s.trim()).filter(Boolean);
      if (fields.length > hudItemCount) hudItemCount = fields.length;
    }
    for (const dm of promptNoSpokenDlgOnly.matchAll(/(?:HUD|全息(?:鉴别|提示|结算|扫描)?(?:面板|卡|框|界面))[^。！？\n]{0,36}?(?:持续|停留|悬停|常驻|保持显示)\s*(\d+(?:\.\d+)?)\s*(?:s(?![a-z])|秒)/giu)) {
      const dSec = Number(dm[1]);
      if (Number.isFinite(dSec) && dSec > maxHudDurSec) maxHudDurSec = dSec;
    }
    if (hudItemCount > 4 || maxHudDurSec > 6) {
      const detailParts = [];
      if (hudItemCount > 4) detailParts.push(`单屏项数 ${hudItemCount} 项 > 4 项`);
      if (maxHudDurSec > 6) detailParts.push(`单次停留 ${Number(maxHudDurSec.toFixed(2))}s > 6s`);
      warnings.push(`[HUD超载提醒] ${seg} 文字提示 ${detailParts.join('、')}，按单屏核对 ≤4 项、≤6s 且不挡五官`);
      tags.push('[⚠️HUD超载]');
    }
    for (const m of promptNoSpokenDlgOnly.matchAll(/(?:稳显|显示|浮现|读出|信息卡|面板)[：:\s]*((?:「[^」\n]+」\s*){2,})/gu)) {
      const lines=[...m[1].matchAll(/「([^」]+)」/gu)].map(r=>r[1]);
      const parts=lines.flatMap(s=>s.split(/[、|｜；;／/]/u)).filter(s=>s.trim());
      if (parts.length > 4) warnings.push('[阅读负荷待核] '+seg+' '+lines.length+' 行内有多组信息，试排时连声看完，核对是否挤掉动作或反应');
    }
  }
  // 分镜画内开口私域词公播泄密核查
  const redactions = resolveBlindReviewRedactions(syncPolicy);
  if (redactions.privateSystemLeakRe) {
    const {exposed,uncertain} = publicDisplayRisks(performance,redactions.privateSystemLeakRe);
    if (exposed.length) errors.push('[分镜公播泄密P0] '+seg+' 画面公开展示 '+exposed.join('、'));
    if (uncertain.length) warnings.push('[画面受众待核] '+seg+' 核谁能看见 '+uncertain.join('、'));
    for (const qm of performance.matchAll(/“([^”\n]+)”|"([^"\n]+)"|「([^」\n]+)」|『([^』\n]+)』/gu)) {
      const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? '').trim();
      if (!inner || !redactions.privateSystemLeakRe.test(inner)) continue;
      const before = performance.slice(Math.max(0, qm.index - 64), qm.index).split(/[。！？!；;\n”」』"]/u).at(-1) || '';
      const isExplicitOpenMouth = /\[画内开口\]|(?<!闭口|无声)(?:张嘴|张口|开口说|开口道|沉声说道|低声说道|高声喊道|说道|问道|答道|喊道|喝道|冷声道|厉喝|大喊|欢呼|怒喝|暴喝)/u.test(before);
      if (/\[画内开口\]|\[画外(?:公告|广播|声源)?\]/u.test(before) ||
            (isExplicitOpenMouth && !/闭口|默念|心声|\bOS\b|\[画外系统\]/iu.test(before))) {
        const leakHits = collectMatches(inner, redactions.privateSystemLeakRe);
        errors.push(`[分镜公播泄密P0] ${seg} 公开台词泄露私域系统词：${leakHits.join('、')}`);
      }
    }
  }
  const hardTextDeadlines = scanConcreteTextDeadlines(prompt);
  if (hardTextDeadlines.length > 0) {
    errors.push(`[极简真违法底线P0] ${seg} 触碰硬底线：${hardTextDeadlines.join('、')}`);
    tags.push('[⚠️硬底线P0]');
  }
  const visualRejectWarns = scanConcreteVisualDeadlines(promptNoDlg);
  if (visualRejectWarns.length > 0) {
    warnings.push(`[送模拒审词提醒] ${seg} 含视频模型易拒审画面词：${visualRejectWarns.join('、')}（建议借位或改写，避免送审失败）`);
    tags.push('[⚠️送模拒审词]');
  }
  // 槽位混用与越界核查
  const slots = normalizeSlotTags(prompt);
  const hasMustache = /\{\{\s*ref\s+\d+\s*\}\}/u.test(slots);
  const hasAtTag = /@(?:图片|音频|视频)\d+/u.test(slots);
  if (hasMustache && hasAtTag) {
    errors.push(`[槽位语法混用] ${seg} 同时混用 {{ref k}} 与 @图片/@音频 标签`);
    tags.push('[槽位混用P0]');
  }
  const hasStructuralRefs = explicitEmptyRefs || refs.length > 0 || item.sourceKind === 'toonflow_canvas' || item.sourceKind === 'oiioii_composition';
  if (hasStructuralRefs) {
    const imgCount = refs.filter(r => r.mediaType === 'image').length;
    const audCount = refs.filter(r => r.mediaType === 'audio').length;
    const vidCount = refs.filter(r => r.mediaType === 'video').length;
    if (hasAtTag) {
      const usedImgs = [...new Set([...slots.matchAll(/@图片(\d+)/gu)].map(m => Number(m[1])))];
      const usedAuds = [...new Set([...slots.matchAll(/@音频(\d+)/gu)].map(m => Number(m[1])))];
      const usedVids = [...new Set([...slots.matchAll(/@视频(\d+)/gu)].map(m => Number(m[1])))];
      const usedImgSet = new Set(usedImgs);
      const usedAudSet = new Set(usedAuds);
      const usedVidSet = new Set(usedVids);
      const badImg = usedImgs.filter(n => n < 1 || n > imgCount);
      const badAud = usedAuds.filter(n => n < 1 || n > audCount);
      const badVid = usedVids.filter(n => n < 1 || n > vidCount);
      if (badImg.length || badAud.length || badVid.length) {
        errors.push(`[参考槽越界] ${seg} 正文引用了未绑定槽号（图越界:${badImg.join(',') || '无'} 音越界:${badAud.join(',') || '无'} 视越界:${badVid.join(',') || '无'}；实绑 ${imgCount}图/${audCount}音/${vidCount}视）`);
      }
      const unusedRefs = [];
      let imgIdx = 0;
      let audIdx = 0;
      let vidIdx = 0;
      for (const r of refs) {
        if (r.mediaType === 'image') {
          imgIdx++;
          if (r.tag?.startsWith('@') && !usedImgSet.has(imgIdx)) unusedRefs.push(`${r.tag}(${r.file})`);
        } else if (r.mediaType === 'audio') {
          audIdx++;
          if (r.tag?.startsWith('@') && !usedAudSet.has(audIdx)) unusedRefs.push(`${r.tag}(${r.file})`);
        } else if (r.mediaType === 'video') {
          vidIdx++;
          if (r.tag?.startsWith('@') && !usedVidSet.has(vidIdx)) unusedRefs.push(`${r.tag}(${r.file})`);
        }
      }
      if (unusedRefs.length) {
        warnings.push(`[闲置绑定参考] ${seg} 实绑参考未在正文声明职责：${unusedRefs.join('、')}（建议声明用途或解绑省槽）`);
      }
    }
    // 只核对明确的音色指令。双端分别按全局槽号和媒体类别内序号解析。
    const voiceUse = normalizeSlotTags(promptNoDlg);
    for (const m of voiceUse.matchAll(/(?:用|以|取|绑定|参考)\s*(\{\{\s*ref\s+(\d+)\s*\}\}|@(图片|视频)(\d+))\s*(?:的\s*)?(?:音色|声线|嗓音)/gu)) {
      if (isNegatedVoiceUse(voiceUse.slice(Math.max(0, m.index - 24), m.index))) continue;
      const ref = m[2] ? refs[Number(m[2]) - 1]
        : refs.filter(r => r.mediaType === (m[3] === '图片' ? 'image' : 'video'))[Number(m[4]) - 1];
      if (ref?.mediaType === 'image' || ref?.mediaType === 'video') {
        errors.push('[音色槽类型错配P0] ' + seg + ' 明确以 ' + m[1] + ' 作音色，实绑为 ' + ref.mediaType + '，请改为音频槽');
      }
    }
    if (hasMustache) {
      const usedRefs = [...new Set([...slots.matchAll(/\{\{\s*ref\s+(\d+)\s*\}\}/gu)].map(m => Number(m[1])))];
      const usedRefSet = new Set(usedRefs);
      const badRef = usedRefs.filter(n => n < 1 || n > refs.length);
      if (badRef.length) {
        errors.push(`[参考槽越界] ${seg} 正文引用 {{ref ${badRef.join(',')}}} 超出实绑数 ${refs.length}`);
      }
      const unusedMustacheRefs = [];
      refs.forEach((r, idx) => {
        if ((r.mediaType === 'image' || r.mediaType === 'audio' || r.mediaType === 'video') && r.tag?.startsWith('{{ref') && !usedRefSet.has(idx + 1)) {
          unusedMustacheRefs.push(`${r.tag}(${r.file})`);
        }
      });
      if (unusedMustacheRefs.length) {
        warnings.push(`[闲置绑定参考] ${seg} 实绑参考未在正文声明职责：${unusedMustacheRefs.join('、')}（建议声明用途或解绑省槽）`);
      }
    }
    const postTtsReason = String(item.postTtsReason || item.rawData?.post_tts_reason || item.rawData?.postTtsReason || '').trim();
    if (audioPlan === 'zero_ref_post_tts' && !postTtsReason) {
      warnings.push(`[零音后配缺局部原因预警] ${seg} 声明 audio_plan="zero_ref_post_tts" 但未填写 post_tts_reason 局部窗口原因`);
    } else if (audioPlan !== 'zero_ref_post_tts' && speech.totalSpokenChars > 0 && audCount === 0) {
      errors.push(`[直出台词缺音色参考P0] ${seg} 含 ${speech.totalSpokenChars} 字直出台词（当前实绑 ${imgCount} 图 / 0 音），未绑定任何 @音频/{{ref}} 音色母版（必致视频模型随机变声；若确属后期配音须显式标 audio_plan="zero_ref_post_tts"）`);
      tags.push('[⚠️缺音色参考P0]');
    }
  }
  if (item.sourceKind === 'oiioii_composition' && /\{\{\s*ref\s+\d+\s*\}\}/u.test(prompt)) {
    errors.push(`[未编译槽位残留P0] ${seg} OiiOii 清单残留 Toonflow 模板语法 {{ref k}}（须编译为 @图片k/@音频m）`);
  }
  // 全镜语速分级核查（允许 1s 短急喊；全镜 >=10 字且 > 7.5 字/秒判 P0，6.0–7.5 与局部子窗降为 P1 提醒）
  const speechNormLow = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[0]) || 4.5;
  const speechNormHigh = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[1]) || 5.5;
  const speechWarnLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.偏快提醒) || 6.0;
  const speechBurstLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 7.5;
  const tailGuard = DEFAULT_PROMPT_POLICY.单镜发声护尾 || {};
  const tailLeadInSec = Number(tailGuard.前摇秒) || 0.4;
  const tailCloseMarginSec = Number(tailGuard.闭口余量秒) || 0.6;
  const onCamNetLimit = Number(tailGuard.画内有效语速提醒) || 6.5;
  const hitBurstP0 = speech.overallRate !== null && speech.totalSpokenChars >= 10 && speech.overallRate > speechBurstLimit;
  const hitOnCamTail = !hitBurstP0 && speech.effectiveOnCamRate !== null && speech.effectiveOnCamRate > onCamNetLimit;
  if (hitBurstP0) {
    errors.push(`[全镜物理爆窗P0] ${seg} 开口净字数 ${speech.totalSpokenChars} 字 / ${dur}s = ${speech.overallRate} 字/秒 > ${speechBurstLimit} 字/秒（须加秒或拆镜，禁砍金句）`);
  } else if (hitOnCamTail) {
    const pauseNote = speech.pauseSec > 0 ? `+停顿${speech.pauseSec}s` : '';
    const netRateText = Number.isFinite(speech.effectiveOnCamRate) ? `${speech.effectiveOnCamRate} 字/秒` : '净窗≤0s';
    warnings.push(`[画内净窗吞尾提醒] ${seg} 含画内开口 ${speech.onCamSpokenChars} 字 / 扣前摇${tailLeadInSec}s+闭口${tailCloseMarginSec}s${pauseNote}后净窗 ${speech.effectiveWindowSec}s = ${netRateText}（表观 ${speech.overallRate} 字/秒，净窗 > ${onCamNetLimit} 字/秒易吞尾或崩口型 → 建议加秒、压词或转画外/OS）`);
    tags.push('[⚠️画内吞尾风险]');
  } else if (speech.overallRate !== null && speech.overallRate > speechWarnLimit) {
    warnings.push(`[全镜语速偏快提醒] ${seg} 开口净字数 ${speech.totalSpokenChars} 字 / ${dur}s = ${speech.overallRate} 字/秒（> ${speechWarnLimit} 字/秒，请核听节奏）`);
  }
  if (editSec !== null && editSec < dur) {
    if (speech.effectiveOnCamRate !== null && !hitBurstP0 && !hitOnCamTail &&
        speech.onCamSpokenChars > onCamNetLimit * (editSec - tailLeadInSec - tailCloseMarginSec - (speech.pauseSec || 0))) {
      warnings.push('[计划取用台词待核] ' + seg + ' 计划保留 ' + editSec + 's，若整句保留请核对口型和跨镜延音');
    }
    if (directing?.reactionSec > editSec && directing.reactionSec <= dur) {
      warnings.push('[计划取用反应待核] ' + seg + ' 取用窗短于反应，确认情绪转折仍可见');
    }
  }
  if (speech.endsWithCommaCut) {
    const lastLine = speech.spokenItems.at(-1)?.text || '';
    warnings.push(`[跨镜悬空断句提醒] ${seg} 末句台词以逗号/顿号收尾（「${lastLine.slice(-14)}」），独立生成跨镜极易语调断层或吞尾 → 建议用句号/问号完整收束，或改原生多镜打包/后期 L-Cut 延音`);
    tags.push('[⚠️跨镜逗号断句]');
  }
  if (speech.peakSubWindow && speech.peakSubWindow.rate > speechWarnLimit) {
    warnings.push(`[局部子窗偏快提醒] ${seg} 子窗 ${speech.peakSubWindow.range} 达 ${speech.peakSubWindow.chars}字/${speech.peakSubWindow.windowSec}s = ${speech.peakSubWindow.rate} 字/秒（若时间戳为起音点可忽略）`);
  }

  // === B. P1 导演级视听与 AI 防崩预警 ===
  const creativeCap = Number(DEFAULT_PROMPT_POLICY.创作提醒线) || 4000;
  const targetJsonCap = Number(DEFAULT_PROMPT_POLICY.目标长度上限) || 4500;
  const longSweetMax = Number(DEFAULT_PROMPT_POLICY.长镜推荐甜区?.[1]) || 1600;
  const rawChars = budget.长度.正文UTF16;
  const jsonChars = budget.长度.JSON字段UTF16;
  if (budget.状态 !== 'blocked' && jsonChars > targetJsonCap) {
    warnings.push(`[超序列化目标上限] ${seg} 展开/JSON 长度 ${jsonChars} 字符（正文 ${rawChars} 字）> 目标上限 ${targetJsonCap}（硬阻断 ${budget.长度.上限}），建议精简拆镜`);
  } else if (budget.状态 !== 'blocked' && rawChars > creativeCap) {
    warnings.push(`[超创作目标上限] ${seg} 正文 ${rawChars} 字（JSON ${jsonChars} 字符）> 创作目标上限 ${creativeCap} 字（展开预警 ${targetJsonCap} / 本地硬阻断 ${budget.长度.上限}），建议精简拆镜`);
  } else if (dur !== null && isLongDirectorPrompt(dur, promptNoDlg) && rawChars > longSweetMax + 300) {
    warnings.push(`[长段信息偏载预警] ${seg} (${dur}s) 正文 ${rawChars} 字超出长段推荐甜区上限 ${longSweetMax} 字，易导致后半拍动作退化或切拍过密`);
  }

  // B1–B4. 复用共享单镜导演信号扫描（视听虚词、结果表演词、激光眼/坐标/否定词、多UI、男女声、3类真拆短点、双端规范）
  const signals = 扫描镜头导演信号({
    seg, visual, doubleLock, muteConflictBlocked,
    prompt,
    promptNoDlg,
    refs,
    duration: dur,
    mode: explicitMode || '',
    channel: channel || '',
    modelLabel: happyWanMode && !/magi|seedance/iu.test(modelLabel || '') ? 'HappyWan' : (modelLabel || ''),
    spokenChars: speech.totalSpokenChars,
    resolution: item.resolution || syncPolicy?.oiioiiResolution || '',
  });
  checkShotLoad(directing, { ...signals, moveCount: moves.count }, seg, dur, editSec, warnings);
  warnings.push(...signals.warnings);
  tags.push(...signals.tags);
  if (!isToonflow && !/seedance/iu.test(modelLabel || '') && (happyWanMode || signals.isMagi)) {
    checkContinuousTail(body, seg, dur, warnings);
  }

  return {
    seg,
    duration: dur,
    channel,
    modelLabel,
    routeReason: item.routeReason,
    resolution: item.resolution,
    promptChars: prompt.length,
    spokenChars: speech.totalSpokenChars,
    overallRate: speech.overallRate,
    peakSubWindow: speech.peakSubWindow,
    audioSumSec,
    shotSize,
    cameraMove,
    changeCount: signals.changeCount || null,
    primaryHits: signals.primaryHits || null,
    editSec,
    uiRefCount: signals.uiRefCount,
    isMagi: signals.isMagi,
    errors,
    warnings,
    tags,
  };
}

/**
 * 整集/多镜序列级导演诊断：机械运镜复读、时长均分平推、景别失衡、同首帧跳切与同场跳光。
 */
export function auditSequenceDirecting(shotReports, items, { retainedShotSet = null, syncPolicy = {} } = {}) {
  const errors = [];
  const warnings = [];
  const active = [], activeItems = [], positions = [];
  for (const [idx, report] of shotReports.entries()) {
    if (report.collapsed || items[idx]?.collapsed) continue;
    active.push(report);
    positions.push(idx);
    const item = items[idx] ?? { seg: report.seg };
    const d = declaredShot(item);
    // 同主体比对可借用单镜已读出的镜语；主体、轴侧和角度仍由实际记录给出。
    activeItems.push(d?.subjectId
      ? { ...item, directing: { shotSize: report.shotSize, cameraMove: report.cameraMove, ...d } }
      : item);
  }
  const sizeCounts = { W: 0, M: 0, MS: 0, CU: 0, ECU: 0 };
  let sizedTotal = 0;
  for (const s of active) {
    if (s.shotSize && Object.hasOwn(sizeCounts, s.shotSize)) {
      sizeCounts[s.shotSize]++;
      sizedTotal++;
    }
  }
  const coverage = {
    planned: activeItems.filter(item => plannedSeconds(item) !== null).length,
    subject: activeItems.filter(item => typeof declaredShot(item)?.subjectId === 'string' && declaredShot(item).subjectId.trim()).length,
    shotSize: sizedTotal,
    cameraMove: active.filter(s => DECLARED_MOVES.has(s.cameraMove)).length,
    load: activeItems.filter((item, i) => active[i].changeCount > 0
      || (Number.isSafeInteger(declaredShot(item)?.changeCount) && declaredShot(item).changeCount >= 0)).length,
    reactions: activeItems.filter(item => Number.isFinite(declaredShot(item)?.reactionSec) && declaredShot(item).reactionSec > 0).length,
  };
  const baseMetrics = {
    coverage,
    activeCount: active.length,
    totalDurationSec: Number(active.reduce((s, x) => s + (x.duration || 0), 0).toFixed(2)),
    shotSizeDistribution: sizeCounts,
  };
  if (active.length < 2) return { errors, warnings, metrics: baseMetrics };

  // 仅待生成筛选会折叠已拍段。过滤后的前后两行可能隔着一整段戏。
  const episodes = activeItems.map(declaredEpisode);
  const adjacent = i => i > 0 && positions[i] === positions[i - 1] + 1 &&
    joinsInSequence(activeItems[i-1],activeItems[i]) &&
    (episodes[i] == null || episodes[i - 1] == null || episodes[i] === episodes[i - 1]);
  checkDeclaredSequence(activeItems, warnings, syncPolicy, adjacent);

  // 1. 未完整标注的三连缓推保留原文本预警（内部已含切镜/反打/穿屏的多拍复合镜不计入单一死板缓推连击）。
  let pushStreak = [], lastEp = null, lastScene, needsLegacyCheck = false;
  const finishPush = () => {
    if (pushStreak.length >= 3 && needsLegacyCheck) {
      warnings.push(`[缓推复读预警] 连续 ${pushStreak.length} 镜采用推镜（${pushStreak.join(' → ')}），复核靠近后看到了什么。视点或关系有变化可保留`);
    }
    pushStreak = [];
    needsLegacyCheck = false;
  };
  for (const [idx, s] of active.entries()) {
    const item = activeItems[idx];
    const ep = declaredEpisode(item);
    const cleanPrompt = 剥离参考职责头(stripDialogueQuotes(item?.prompt || ''));
    const hasInternalMultiShot = hasIntentionalInternalCut(cleanPrompt);
    const scene = extractExplicitShotSceneCode(item)?.code ?? declaredShot(item)?.scene;
    if (!adjacent(idx) || s.cameraMove !== 'PUSH' || hasInternalMultiShot || scene !== lastScene || ep !== lastEp) finishPush();
    lastScene = scene;
    lastEp = ep;
    if (s.cameraMove !== 'PUSH' || hasInternalMultiShot) continue;
    const d = declaredShot(item);
    const prev = declaredShot(activeItems[idx - 1]);
    if (prev?.subjectId && d?.subjectId && !sameId(prev.subjectId, d.subjectId)) finishPush();
    if (ep === null || !DECLARED_MOVES.has(d?.cameraMove) || !SIZE_STEPS.includes(d?.shotSize)) needsLegacyCheck = true;
    pushStreak.push(s.seg);
  }
  finishPush();

  // 2. 只对连续、同场、单拍且明确给出取用秒数的镜头比较计划节拍。
  let durStreak = [], lastDur = null, boundary = null;
  const finishDuration = () => {
    if (durStreak.length >= 5) warnings.push(`[节奏均分平推预警] 连续 ${durStreak.length} 镜计划取用均为 ${lastDur}s（${durStreak.join('、')}），复核重音、停顿和行动转折。刻意等拍可保留`);
    durStreak = [];
  };
  for (const [idx, item] of activeItems.entries()) {
    const scene = extractExplicitShotSceneCode(item)?.code ?? declaredShot(item)?.scene;
    const key = JSON.stringify([declaredEpisode(item), scene]);
    const seconds = hasIntentionalInternalCut(剥离参考职责头(stripDialogueQuotes(item.prompt || ''))) ? null : plannedSeconds(item);
    if (!adjacent(idx) || seconds === null || seconds !== lastDur || key !== boundary) finishDuration();
    if (seconds !== null) durStreak.push(item.seg);
    lastDur = seconds;
    boundary = key;
  }
  finishDuration();

  // 3. 景别分布供参考。空间换位单独按实填标注检查。
  // 4. 首镜 0–3s 慢热黑屏淡入预警 & 跨镜微表演套话高频复读检测
  const firstPromptBody = 剥离参考职责头(stripDialogueQuotes(activeItems[0]?.prompt || ''));
  if (/黑屏渐显|从黑屏(?:缓缓)?淡入|缓慢淡入|画面(?:慢慢|渐渐)亮起/u.test(firstPromptBody.slice(0, 120))) {
    warnings.push(`[首镜0–3s慢热起幅预警] ${active[0].seg} 开篇采用黑屏渐显/缓慢淡入，前五秒不易看清人物处境 → 建议首帧直落危险、反常物证或正在做的事`);
  }
  const SEQ_CLICHE_PATTERNS = [
    ['下睑水膜', /下睑[^，。；\n]{0,6}水膜/u],
    ['喉结滚动/吞咽', /喉结[^，。；\n]{0,4}(?:一动|微动|滚动|上下滚动|吞咽|咽|滚)/u],
    ['指节泛白/攥紧', /指节(?:泛白|发白|攥得发白)|攥紧(?:拳头|双拳|掌心|衣角)|握紧(?:拳头|双拳)/u],
    ['瞳孔骤缩', /瞳孔(?:骤缩|猛缩|微缩|急缩)/u],
    ['嘴角微勾', /嘴角(?:微勾|勾起|微微扬起)/u],
    ['咬紧牙关', /咬紧(?:牙关|后槽牙)/u],
    ['眉头紧锁', /眉头(?:紧锁|深锁|紧皱)/u],
  ];
  for (const [label, re] of SEQ_CLICHE_PATTERNS) {
    const hitSegs = [];
    for (let idx = 0; idx < active.length; idx++) {
      const body = 剥离参考职责头(stripDialogueQuotes(activeItems[idx]?.prompt || ''));
      if (re.test(body)) hitSegs.push(active[idx].seg);
    }
    if (hitSegs.length >= 3) {
      warnings.push(`[微表演套话复读预警] 本批共有 ${hitSegs.length} 条镜头重复「${label}」（${hitSegs.join('、')}）→ 每次由谁触发、后果有何不同？若关系递进清楚可保留，重复填词可改为停顿或删去`);
    }
  }

  // 6. 相邻镜复用相同首帧 KF 硬跳切门禁（按真实字节 SHA-256 / 绑定资产版本 / 完整规范路径判定，杜绝同名异图误拦与异名同图漏拦）
  const isKfFilename = f => /(?:^|[_-])(?:KF|IF)\d*(?:[_.-]|$)|(?:首帧|起始帧|定帧)/iu.test(path.basename(String(f || '')));
  const isPlaceholderRefUri = u => /^hogi:\/\/(?:image|audio|video)\/(?:pending_|dryrun_)/iu.test(String(u || '').trim());
  const kfHashCache = new Map();
  const computeFileShaSafe = (absPath) => {
    if (!absPath) return null;
    const normKey = process.platform === 'win32' ? path.resolve(absPath).toLowerCase() : path.resolve(absPath);
    if (kfHashCache.has(normKey)) return kfHashCache.get(normKey);
    let digest = null;
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        digest = 文件摘要(absPath).sha256;
      }
    } catch { /* ignore unreadable ref */ }
    kfHashCache.set(normKey, digest);
    return digest;
  };
  const buildBoundImageIdentity = (img, fallbackLabel = 'REF') => {
    const refKey = img.rel || img.file || '';
    if (!(refKey || img.assetId || img.asset_id || img.sha256 || img.uri || img.absPath)) return null;
    const label = path.basename(refKey || img?.assetId || img?.asset_id || img?.uri || fallbackLabel);
    const declaredSha = (typeof img.sha256 === 'string' && /^[a-f0-9]{16,64}$/iu.test(img.sha256.trim()))
      ? img.sha256.trim().toLowerCase()
      : null;
    const diskSha = (!declaredSha || declaredSha.length < 64) ? computeFileShaSafe(img.absPath) : null;
    const sha = (diskSha && (!declaredSha || diskSha.startsWith(declaredSha))) ? diskSha : (declaredSha || diskSha);
    const rawAssetId = String(img.assetId || img.asset_id || '').trim();
    const assetKey = rawAssetId ? `${rawAssetId}@${String(img.version || '').trim()}` : null;
    const rawUri = String(img.uri || '').trim();
    const uri = rawUri && !isPlaceholderRefUri(rawUri) ? rawUri : null;
    const rawPath = img.absPath
      ? path.resolve(img.absPath)
      : (refKey ? String(refKey).replace(/\\/g, '/').replace(/^(?:\.\/)+/u, '') : '');
    const normPath = rawPath ? (process.platform === 'win32' ? rawPath.toLowerCase() : rawPath) : null;
    return { sha, assetKey, uri, normPath, label, refKey, fromRef: true };
  };
  const extractPrimaryKfIdentity = (it) => {
    const raw = it.rawData;
    const mode = shotMode(it);
    if (['omni2Video', 'text2Video', 'endframe2Video'].includes(mode)) return null;
    const images = (it.refs || []).map((ref, i) => ({
      ref, role: String(ref.role ?? '').trim() || String(raw?.references?.[i]?.role ?? '').trim(),
    }))
      .filter(({ref}) => ref.mediaType === 'image');
    // 先核真实槽位。过程、尾幅、定妆等显式职责优先于文件名和历史 isKeyFrame 推断。
    const start = images.find(({role}) => frameRole(role) === '首帧')
      ?? images.find(({role}) => /^(?:剧情|关键|镜头|视频)(?:首帧|起始帧)$/u.test(role));
    const locked = mode === 'firstframe2Video' || mode === 'frame2Video';
    const candidate = start ?? (locked ? (images[0]?.role ? null : images[0])
      : !mode && images.find(({ref, role}) => !role && (ref.isKeyFrame || isKfFilename(ref.rel || ref.file))));
    if (candidate) {
      const id = buildBoundImageIdentity(candidate.ref, 'KF');
      if (id) return id;
    }
    if (images.length && !candidate) return null;
    const pm = String(it?.prompt || '').match(/(?:^|[\s(（【"'/\\])((?:(?:KF|IF)\d*[_.-]?|[^\s)）】"'，。；,;]*?(?:首帧|起始帧))[^\s)）】"'，。；,;]*?\.(?:png|jpe?g|webp))/iu);
    if (pm) {
      const base = path.basename(pm[1]);
      return { sha: null, assetKey: null, uri: null, normPath: null, label: base, refKey: pm[1], fromRef: false };
    }
    return null;
  };
  const shaPrefixEqual = (a, b) => Boolean(a && b && (a === b || (Math.min(a.length, b.length) >= 16 && (a.startsWith(b) || b.startsWith(a)))));
  const matchBoundKfIdentity = (prevKf, curKf) => {
    if (prevKf.sha && curKf.sha) {
      return shaPrefixEqual(prevKf.sha, curKf.sha)
        ? { matched: true, tag: prevKf.sha.slice(0, 12) }
        : { matched: false, tag: null };
    }
    if (prevKf.assetKey && curKf.assetKey && prevKf.assetKey === curKf.assetKey) {
      return { matched: true, tag: prevKf.assetKey };
    }
    if (prevKf.uri && curKf.uri && prevKf.uri === curKf.uri) {
      return { matched: true, tag: prevKf.uri };
    }
    if (prevKf.normPath && curKf.normPath && prevKf.normPath === curKf.normPath) {
      return { matched: true, tag: prevKf.label };
    }
    return { matched: false, tag: null };
  };
  for (let i = 1; i < activeItems.length; i++) {
    if (!adjacent(i)) continue;
    const prevIt = activeItems[i - 1];
    const curIt = activeItems[i];
    const prevKf = extractPrimaryKfIdentity(prevIt);
    const curKf = extractPrimaryKfIdentity(curIt);
    if (!prevKf || !curKf) continue;
    const bothExempt = retainedShotSet
      && retainedShotSet.has(String(prevIt.seg || '').toUpperCase())
      && retainedShotSet.has(String(curIt.seg || '').toUpperCase());
    if (prevKf.fromRef && curKf.fromRef) {
      const cmp = matchBoundKfIdentity(prevKf, curKf);
      if (cmp.matched) {
        const displayRef = prevKf.label === curKf.label
          ? `「${curKf.label}」`
          : `「${prevKf.label}」与「${curKf.label}」（同一资产/源图指纹 ${cmp.tag}）`;
        const kfMsg = `${prevIt.seg} → ${curIt.seg} 实绑完全相同的首帧参考${displayRef}，请核实起幅与前镜结果，按真实接点选择首帧`;
        if (bothExempt) {
          warnings.push(`[相邻镜复用相同首帧豁免留档] ${kfMsg}`);
        } else {
          errors.push(`[相邻镜复用相同首帧阻断P0] ${kfMsg}`);
        }
      }
    } else if (prevKf.label.toLowerCase() === curKf.label.toLowerCase()) {
      const kfMsg = `${prevIt.seg} → ${curIt.seg} 提示词提及同名首帧「${curKf.label}」（未绑定实体文件或资产版本，无法核实源图字节指纹）→ 请确认非同一张首帧复用`;
      if (bothExempt) {
        warnings.push(`[相邻镜复用相同首帧豁免留档] ${kfMsg}`);
      } else {
        warnings.push(`[相邻镜同名首帧待核预警] ${kfMsg}`);
      }
    }
  }

  // 6b. 全能参考（omni2Video / 未显式锁帧）相邻镜共用带人构图参考 P1 提示；纯无人布局图与空景不报警，跳过前镜尾帧续接
  const extractHumanCompositeIdentities = (it, { skipTailFrame = false } = {}) => {
    const raw = it.rawData;
    const list = [];
    for (const [idx, ref] of (it.refs || []).entries()) {
      if (ref?.mediaType !== 'image') continue;
      const role = String(ref.role ?? '').trim() || String(raw?.references?.[idx]?.role ?? '').trim();
      if (skipTailFrame && frameRole(role) === '尾帧') continue;
      const info = classifyOmniImageRef({ ...ref, role });
      if (!info.isCompositeRef || info.isUnmannedLayout) continue;
      const id = buildBoundImageIdentity(ref);
      if (id) list.push(id);
    }
    return list;
  };
  for (let i = 1; i < activeItems.length; i++) {
    if (!adjacent(i)) continue;
    const prevIt = activeItems[i - 1];
    const curIt = activeItems[i];
    if (!isOmniReferenceMode(prevIt) && !isOmniReferenceMode(curIt)) continue;
    const prevPrimary = extractPrimaryKfIdentity(prevIt);
    const curPrimary = extractPrimaryKfIdentity(curIt);
    const alreadyMatchedPrimary = prevPrimary && curPrimary && prevPrimary.fromRef && curPrimary.fromRef
      && matchBoundKfIdentity(prevPrimary, curPrimary).matched;
    if (alreadyMatchedPrimary) continue;
    const prevRefs = extractHumanCompositeIdentities(prevIt, { skipTailFrame: true });
    const curRefs = extractHumanCompositeIdentities(curIt);
    if (!prevRefs.length || !curRefs.length) continue;
    let shared = null;
    for (const pRef of prevRefs) {
      for (const cRef of curRefs) {
        if (matchBoundKfIdentity(pRef, cRef).matched) {
          shared = cRef;
          break;
        }
      }
      if (shared) break;
    }
    if (shared) {
      warnings.push(
        `[相邻镜复用带人构图参考提醒] ${prevIt.seg} → ${curIt.seg} 在全能参考下共用同一张含人构图参考「${shared.label}」，请核对两镜姿态与构图是否需差异化，避免前镜微瑕延续或画面瞬移；纯空间复用建议改挂空景或无人布局图`,
      );
    }
  }

  // 7. 同场相邻镜光色/天气与主光来向跳变预警（仅检查未显式跨场景切场且无剧情断电/警报/爆炸触发的相邻镜）
  const detectLightMood = (txt) => {
    const clean = 剥离参考职责头(stripDialogueQuotes(txt || ''));
    if (/阴云|阴冷暴雪|漫射冷灰|冷灰漫射|暴雪漫射/u.test(clean)) return 'OVERCAST_COOL';
    if (/暖金斜阳|暖阳|金色阳光|4200K|夕阳暖光|暖金阳光/u.test(clean)) return 'WARM_SUN';
    if (/深蓝紫|冷暮光|深夜|午夜|幽暗夜色/u.test(clean)) return 'NIGHT_DUSK';
    return null;
  };
  const detectKeyLightSide = (txt) => {
    const clean = 剥离参考职责头(stripDialogueQuotes(txt || ''));
    const hasLeftKey = /主光(?:自|从|由)?(?:画(?:面)?)?左|左侧主光|左前(?:方)?主光/u.test(clean);
    const hasRightKey = /主光(?:自|从|由)?(?:画(?:面)?)?右|右侧主光|右前(?:方)?主光/u.test(clean);
    if (hasLeftKey && !hasRightKey) return 'LEFT_KEY';
    if (hasRightKey && !hasLeftKey) return 'RIGHT_KEY';
    return null;
  };
  const SCENE_JUMP_RE = /切至|切回|转场|室内外切换|演播室|演播厅|指挥室|会议室|教室|医院|餐桌|夜幕降临|破晓|次日|翌日|数日后|断电|停电|熄灭|爆炸|警报红光|点燃火把/u;
  for (let i = 1; i < activeItems.length; i++) {
    if (!adjacent(i)) continue;
    const prevSc = extractExplicitShotSceneCode(activeItems[i - 1]);
    const curSc = extractExplicitShotSceneCode(activeItems[i]);
    if (prevSc && curSc && prevSc.code !== curSc.code) continue;
    if (SCENE_JUMP_RE.test(activeItems[i]?.prompt || '')) continue;
    const prevMood = detectLightMood(activeItems[i - 1]?.prompt);
    const curMood = detectLightMood(activeItems[i]?.prompt);
    if (prevMood && curMood && prevMood !== curMood) {
      warnings.push(
        `[同场光色跳变预警] ${activeItems[i - 1].seg}（${prevMood}）→ ${activeItems[i].seg}（${curMood}）疑似同场内天气或色温跳变 → 请按单集 Color Script 锁定统一天气与色温`,
      );
    }
    const prevKeySide = detectKeyLightSide(activeItems[i - 1]?.prompt);
    const curKeySide = detectKeyLightSide(activeItems[i]?.prompt);
    if (prevKeySide && curKeySide && prevKeySide !== curKeySide && !/环绕|反打|过肩|俯拍|切至|切回|转场至/u.test(stripDialogueQuotes(activeItems[i]?.prompt || ''))) {
      warnings.push(
        `[同场主光侧翻转预警] ${activeItems[i - 1].seg}（${prevKeySide}）→ ${activeItems[i].seg}（${curKeySide}）同场内主光来向左右翻转 → 请核对主光源空间一致性`,
      );
    }
  }

  // 8. 全局画风套话批量复读提醒（画风应归单剧补充与参考图，不逐镜重复占用字数预算）
  const styleBoilerplateSegs = activeItems
    .filter(it => /电影级半写实风格化三维\s*CG|UE5\s*电影过场级/iu.test(it.prompt || ''))
    .map(it => it.seg);
  if (styleBoilerplateSegs.length >= 4 && styleBoilerplateSegs.length / Math.max(1, activeItems.length) >= 0.5) {
    warnings.push(
      `[全局画风套话批量复读] 共 ${styleBoilerplateSegs.length}/${activeItems.length} 条镜头逐镜复述全局 UE5/3D CG 画风套话 → 建议归口单剧补充与参考图，把字数预算还给动作、微表演与布光变化`,
    );
  }

  // 9. 只用生成秒数检查是否切成过多生产单元。成片节拍由 editSec 单独判断。
  const fragPolicy = DEFAULT_PROMPT_POLICY.分集镜数与碎度 || {};
  const fragMinShots = Number(fragPolicy.偏碎最少镜数) || 28;
  const fragMinAvgDur = Number(fragPolicy.偏碎均长下限秒) || 4.2;
  const fragLongSec = Number(fragPolicy.长段基准秒) || 12;
  const fragMinLongRatio = Number(fragPolicy.长段最低占比) || 0.08;
  const byEpisode = new Map();
  for (const [i, s] of active.entries()) {
    const item = activeItems[i];
    if (/magi/iu.test(`${s.channel || ''} ${s.modelLabel || ''}`) || !(Number.isFinite(s.duration) && s.duration > 0)) continue;
    const ep = declaredEpisode(item);
    if (!byEpisode.has(ep)) byEpisode.set(ep, []);
    byEpisode.get(ep).push(s);
  }
  for (const shots of byEpisode.values()) {
    if (shots.length < fragMinShots) continue;
    const avgDur = shots.reduce((sum, s) => sum + s.duration, 0) / shots.length;
    const longCount = shots.filter(s => s.duration >= fragLongSec).length;
    if (avgDur < fragMinAvgDur && longCount / shots.length < fragMinLongRatio) {
      warnings.push(`[全集分镜偏碎预警] 从 ${shots[0].seg} 起共 ${shots.length} 个生成单元，均长 ${avgDur.toFixed(1)}s，≥${fragLongSec}s 仅 ${longCount} 个。复核分段是否截断同一次表演、取物或借力，避免按生成时长推断成片节奏`);
    }
  }

  // 10. 同集已建道具/生物参考疑似漏挂预警（仅从道具/生物资产文件名提取实体核心词，排除场景/UI/关键帧与同集人名，零剧目硬编码）
  const NON_PROP_ASSET_RE = /^(?:LOC|CHAR|UI|KF|IF|SC|BG|L\d+)[-_0-9]|(?:^|[\\/_-])REF_LAYOUT[-_0-9]|^\d+秒_|(?:空景|内景|外景|全景|远景|四机位|场景|无人净底|取火净底|鉴别(?:卡|框|面板)?|鉴定(?:卡|框)?|扫描卡|全息(?:卡|面板|界面)|字卡|界面|定妆|角色|面部|音色|样音|线稿)/iu;
  const PROP_OR_CREATURE_SIGNAL_RE = /(?:^|[\\/_-])(?:PROP|MON|MOB|BEAST|P\d+)[-_0-9A-Za-z]*|(?:^|[\\/])(?:道具|怪物|异兽|单品)(?:[\\/]|$)|(?:道具|单品|活兽|异兽|巨兽|猛兽|凶兽|野兽|怪物)(?:母版|参考|三视图|四视图|正背图|净底)?/iu;
  const GENERIC_ASSET_TOKEN_RE = /^(?:道具|净底|母版|单品|怪物|异兽|巨兽|猛兽|生物|野兽|凶兽|空景|场景|背景|首帧|尾帧|起始帧|定妆|送模|四视图|三视图|正背图|正面|侧面|背面|特写|全身|扩边|中性灰|高光|全息|面板|界面|标牌|牌匾|卡片|图片|视频|音频|总成|阶段|参考|参考图|定版|定稿|原版|高清|候选|轻修|块茎|物资|组套|照片)$/u;
  const knownCharTokens = new Set();
  for (const it of activeItems) {
    for (const ref of (it?.refs || [])) {
      const base = path.basename(String(ref?.file || ref?.rel || ''), path.extname(String(ref?.file || ref?.rel || '')));
      const meta = `${base} ${ref?.rel || ''} ${ref?.role || ''}`;
      if (ref?.mediaType === 'audio' || /^(?:CHAR)[-_0-9]|(?:角色|人物|定妆|音色|样音)/iu.test(meta)) {
        const cleanedChar = base
          .replace(/(?:送模四视图|四视图|三视图|正背图|定妆|面部特写|特写|精裁音色|音色|样音|原声|母版|扩边|中性灰)/gu, ' ')
          .replace(/[A-Za-z0-9_-]+/gu, ' ');
        for (const seg of cleanedChar.split(/[\s、，,。；;（()）【】\[\]｜|]+/u)) {
          const t = seg.trim();
          if (t.length >= 2 && t.length <= 4 && /^[\p{Script=Han}]+$/u.test(t) && !GENERIC_ASSET_TOKEN_RE.test(t)) {
            knownCharTokens.add(t);
          }
        }
      }
    }
  }
  const extractEntityTokens = ref => {
    const fileOrRel = String(ref?.file || ref?.rel || '');
    const baseName = path.basename(fileOrRel, path.extname(fileOrRel));
    if (!baseName || NON_PROP_ASSET_RE.test(baseName) || NON_PROP_ASSET_RE.test(fileOrRel)) return [];
    const signalHaystack = `${baseName} ${fileOrRel} ${String(ref?.role || '')}`;
    const hasExplicitPropSignal = PROP_OR_CREATURE_SIGNAL_RE.test(signalHaystack);
    const hasCreatureViewSuffix = /(?:送模四视图|[三四]视图|正背图|单品母版|无字净底|净底母版)/u.test(baseName) && !/CHAR|角色|人物|定妆/iu.test(signalHaystack);
    if (!hasExplicitPropSignal && !hasCreatureViewSuffix) return [];
    let cleaned = baseName
      .replace(/(?:无字净底|净底母版|三视图定版|四视图定版|无獠牙|送模四视图|扩边送模|中性灰送模|单品母版|活兽母版|三视图|四视图|正背图|母版|净底|单品|定版|道具|总成|满载|原版|高清|写实|专属|特制|自制|古法|圆锥|极地|异星巨型|异星|巨型|含鞘|实体|块茎|阶段\d+|候选\d+)/gu, ' ')
      .replace(/[A-Za-z0-9_-]+/gu, ' ');
    for (const charName of knownCharTokens) {
      cleaned = cleaned.replaceAll(charName, ' ');
    }
    const tokens = [];
    for (const seg of cleaned.split(/[\s、，,。；;（()）【】\[\]｜|与和及]+/u)) {
      const t = seg.trim().replace(/^(?:空|新|旧)(?=.{3,})/u, '');
      if (t.length >= 2 && t.length <= 8 && /^[\p{Script=Han}]+$/u.test(t) && !GENERIC_ASSET_TOKEN_RE.test(t) && !knownCharTokens.has(t)) {
        tokens.push(t);
      }
    }
    return [...new Set(tokens)];
  };
  const episodeEntities = new Map();
  for (const it of activeItems) {
    for (const ref of (it?.refs || [])) {
      if (ref?.mediaType !== 'image' || ref.isKeyFrame || /布局参考|构图参考|过程参考/u.test(String(ref?.role || ''))) continue;
      for (const tok of extractEntityTokens(ref)) {
        if (!episodeEntities.has(tok)) episodeEntities.set(tok, ref.file || ref.rel || tok);
      }
    }
  }
  if (episodeEntities.size > 0) {
    for (const it of activeItems) {
      const refs = Array.isArray(it?.refs) ? it.refs : [];
      if (!refs.length) continue;
      const actionText = 剥离参考职责头(stripDialogueQuotes(it?.prompt || ''));
      if (!actionText) continue;
      const boundRefHaystack = refs
        .filter(r => r?.mediaType === 'image')
        .map(r => `${r.file || ''} ${r.rel || ''} ${r.role || ''}`)
        .join(' ');
      const rawMissing = [];
      for (const [entity] of episodeEntities.entries()) {
        if (!actionText.includes(entity)) continue;
        if (boundRefHaystack.includes(entity)) continue;
        const negatedMention = new RegExp(`(?:不拍|不出镜|不入画|无需|避开|无)${entity}|${entity}(?:不出镜|不入画|在画外)`, 'u');
        if (negatedMention.test(actionText)) continue;
        rawMissing.push(entity);
      }
      const missingEntities = rawMissing.filter(e => !rawMissing.some(other => other !== e && other.includes(e)));
      if (missingEntities.length > 0) {
        warnings.push(
          `[疑似漏挂道具/生物参考] ${it.seg} 画面提及「${missingEntities.join('、')}」，同集已有参考图但本镜未绑定（若拍到死尸亦须挂原母版并显式锁死双目紧闭僵垂静止态）`,
        );
      }
    }
  }

  return {
    errors,
    warnings,
    metrics: baseMetrics,
  };
}

const GENERIC_SPEAKER_PRONOUN_RE = /^(?:他|她|它|其|二人|两人|三人|众人|大家|人群|青年|少年|少女|男子|女子|男人|女人|老者|老人|老汉|老妇|小姑娘|孩童|女孩|男孩|女声|男声|童声|人声|声音|嗓音|画外|画内|耳畔|耳边|心底|心中|心里|脑海|苍穹|夜空|天际|空地|洞内|屋内|客厅|林中|此时|随即|随后|接着|紧接着|突然|猛地|缓缓|轻轻|画面|镜头)$/u;

const BUILTIN_ROLE_SYNONYMS = [
  ['系统', '提示音', '系统音', '系统播报'],
];

function discoverProjectRoleAliases(projectDir, syncPolicy = {}) {
  const merged = {};
  const addGroup = (names) => {
    const clean = [...new Set(names.map(s => String(s || '').trim()).filter(s => s && s.length <= 16))];
    if (clean.length < 2) return;
    for (const n of clean) {
      if (!merged[n]) merged[n] = new Set();
      for (const other of clean) if (other !== n) merged[n].add(other);
    }
  };
  const custom = syncPolicy?.speakerAliases;
  if (custom && typeof custom === 'object') {
    for (const [k, v] of Object.entries(custom)) {
      const vals = Array.isArray(v) ? v : [v];
      addGroup([k, ...vals]);
    }
  }
  if (projectDir && fs.existsSync(projectDir)) {
    const matDir = path.join(projectDir, '制作资料');
    if (fs.existsSync(matDir)) {
      try {
        for (const ent of fs.readdirSync(matDir, { withFileTypes: true })) {
          if (!ent.isFile() || !/专属制作补充\.md$/u.test(ent.name)) continue;
          const text = fs.readFileSync(path.join(matDir, ent.name), 'utf8');
          // 提取 `角色A（别名B、别名C）` / `` `角色A`（`别名B`、`别名C`） `` 形式的角色称谓对照
          for (const m of text.matchAll(/`?([\u4e00-\u9fa5A-Za-z]{2,8})`?[（(]([^）)\n]{2,40})[）)]/gu)) {
            const head = m[1].trim();
            const rawInner = m[2].replace(/`/gu, '').split(/[；;。]/u)[0];
            if (/^[\u4e00-\u9fa5A-Za-z、，,/\s]{2,24}$/u.test(rawInner)) {
              const parts = rawInner.split(/[、，,/\s]+/u).map(s => s.trim()).filter(s => s.length >= 2 && s.length <= 8);
              if (parts.length > 0) addGroup([head, ...parts]);
            }
          }
        }
      } catch { /* ignore */ }
    }
  }
  const out = {};
  for (const [k, set] of Object.entries(merged)) out[k] = [...set];
  return out;
}

const GENERIC_ROLE_SUFFIX_2CHAR_RE =
  /^(?:干事|守卫|士兵|战士|队长|部长|专家|侍卫|长老|护卫|队员|人员|主持|代表|官员|记者|医生|护士|保镖|助理|秘书|店员|掌柜|弟子)$/u;

function buildSpeakerAliases(rawSpeaker, customAliases = {}) {
  const clean = String(rawSpeaker || '').trim();
  const aliases = new Set();
  if (!clean) return aliases;
  aliases.add(clean);
  const baseParts = clean.split(/[（()）·・/\s]+/u).map(s => s.trim()).filter(Boolean);
  for (const part of baseParts) aliases.add(part);
  // 先基于完整角色词匹配内置与自定义同义词组，避免切出“干事/守卫”通用职务尾词后跨角色串染（如男干事串进女干事）
  for (const group of BUILTIN_ROLE_SYNONYMS) {
    if (group.some(g => aliases.has(g) || (!GENERIC_ROLE_SUFFIX_2CHAR_RE.test(g) && clean.includes(g)))) {
      for (const g of group) aliases.add(g);
    }
  }
  if (customAliases && typeof customAliases === 'object') {
    for (const [k, vals] of Object.entries(customAliases)) {
      const group = [k, ...(Array.isArray(vals) ? vals : [])].map(s => String(s || '').trim()).filter(Boolean);
      if (group.some(g => aliases.has(g) || (!GENERIC_ROLE_SUFFIX_2CHAR_RE.test(g) && clean.includes(g)))) {
        for (const g of group) aliases.add(g);
      }
    }
  }
  for (const part of baseParts) {
    if (part.length >= 4) {
      aliases.add(part.slice(-3));
      const tail2 = part.slice(-2);
      if (!GENERIC_ROLE_SUFFIX_2CHAR_RE.test(tail2)) aliases.add(tail2);
    }
  }
  return aliases;
}

function isVisualOnlyQuoteContext(beforeClause, afterSlice) {
  const hasSpeechCue = /(?:播报|提示音|响起|回荡|传出|传来|念道|念出|宣判|宣读|开口|张嘴|闭口|默念|心声|\bOS\b|画内|画外|女声|男声|童声|嗓音|语音|低语|暴喝|厉喝|高喝|喝令|笑唤|欢呼|哽咽|发颤|大笑|说|道|问|答|喊|喝|叹|骂|@音频\d+)/iu.test(beforeClause);
  if (hasSpeechCue) return false;
  const visualPrefix = /(?:(?:写着|印着|刻着|写有|标有|标出|显示着?|呈现着?|悬浮着?|现出)(?:[^，。；\n“"「『]{0,8}(?:文字|大字|红字|小字|字样|标题|标语|提示|内容|字))?|(?:光幕|面板|字卡|屏幕|界面|牌匾|标牌|木牌|纸条|字条|标题)[^，。；\n]{0,14}(?:展开|浮现|亮起|定格|打出|写着|印着|显示)|(?:展开|浮现|亮起)[^，。；\n]{0,10}(?:光幕|面板|字卡))[—\-–：:\s]*$/iu.test(beforeClause);
  const visualSuffix = /^\s*(?:的?(?:纸条|字条|便条|书信|信件|木牌|石碑|标牌|牌匾|面板|光幕|字卡|字样|大字|正楷大字|标题|标签|词条|按钮|徽章))(?!\s*(?:声|音|播报|响起))/u.test(afterSlice);
  return visualPrefix || visualSuffix;
}

function extractExplicitQuoteSpeaker(beforeText, knownSpeakers = []) {
  const clause = String(beforeText || '').split(/[。！？!；;\n]/u).at(-1) || '';
  const cleaned = clause
    .replace(/\{\{\s*ref\s+\d+\s*\}\}/giu, ' ')
    .replace(/@(?:图片|音频|视频)\d+/gu, ' ')
    .replace(/\[[^\]]+\]/gu, ' ')
    .replace(/\d+(?:\.\d+)?\s*[—\-–~至]\s*\d+(?:\.\d+)?\s*(?:秒|s)[，,：:\s]*/giu, ' ')
    .trim();
  if (!cleaned) return null;

  const stripTargetObjects = s => s.replace(
    /(?:望向|看向|凝视|瞥向|瞪向|转向|朝向|面向|背对|背向|对着|朝着|冲着|向着|递给|交给|扔给|抛给|指向|指着|扶住|护住|按住|扣住|抓住)(?:了)?\s*(?:画左|画右|前景|中景|后景|远处|近处|对面|身旁|身后|面前|一侧|另一侧)?(?:的)?\s*[\p{Script=Han}A-Za-z0-9]{1,8}/gu,
    ' ',
  );
  const subParts = cleaned.split(/[，,]/u).map(s => s.trim()).filter(Boolean);
  const tail = subParts.at(-1) || cleaned;

  const findLastKnownIn = segment => {
    let bestKnown = null;
    let bestPos = -1;
    for (const sp of knownSpeakers) {
      if (!sp) continue;
      const idx = segment.lastIndexOf(sp);
      if (idx >= 0 && idx + sp.length >= bestPos) {
        bestPos = idx + sp.length;
        bestKnown = sp;
      }
    }
    return bestKnown;
  };

  // 1) 优先在紧邻引号的尾分句（剥离“望向某人”宾语后）查找说话主语；若尾分句省略主语，再回溯前序主语分句
  const tailSubject = findLastKnownIn(stripTargetObjects(tail));
  if (tailSubject) {
    // “甲朝乙喊”里乙是受话人。只处理两侧都有已知人名且紧接发声动作的单字介词。
    const pos = tail.lastIndexOf(tailSubject);
    const prefix = tail.slice(0, pos).trimEnd();
    const suffix = tail.slice(pos + tailSubject.length).trimStart();
    if (/[朝向]$/u.test(prefix) && /^(?:开口|张口|低声|高声|轻声|喊|说|问|答|道)/u.test(suffix)) {
      const speaker = findLastKnownIn(stripTargetObjects(prefix.slice(0, -1)));
      if (speaker) return speaker;
    }
    return tailSubject;
  }
  const clauseSubject = findLastKnownIn(stripTargetObjects(cleaned));
  if (clauseSubject) return clauseSubject;

  // 只在未命中已知角色时排除完整的无主语发声短语，避免把“朝阳”等姓名截短。
  const action = tail.replace(/^[他她它]?(?:随即|随后|接着|此时|突然|猛地)?(?:抬眼|抬眸)?/u, '')
    .replace(/^(?:朝着?|对着|向着|冲着)(?:窗口|门口|[\p{Script=Han}]{1,5}(?:内|外|里|边|侧|处|门))/u, '');
  if (/^(?:开口|张口|心里|心中|在心里|(?:闭口)?心声)?(?:逐字|低声|高声|轻声)?(?:说|喊|问|答|道)道?[：:\s]*$/u.test(action)) return null;

  // 2) 提取发声动词紧邻的显式主语（如“丙开口说：”“苏璃低声道：”，排除“停顿半拍继续张口说”等动作衔接副词）
  const NON_SPEAKER_ACTION_HINT_RE = /(?:停顿|半拍|继续|再次|接着|随即|紧接|顿了|片刻|一拍|两秒|半秒|喘息|深吸|吸气|呼气|上前|退后|转身|回头|低头|抬头|握紧|攥紧|按住|扣紧|举起|放下|发声|出声)/u;
  const m = tail.match(/^(?:此时|随即|随后|接着|突然|猛地|只见|画面中|镜头里|画左|画右|前景|后景)?\s*([\p{Script=Han}A-Za-z0-9]{1,8}?)(?:双唇紧闭|微侧头|抬头|低头|转身|俯视|微笑|含泪|沉气|放声|低声|沉声|轻声|高声|冷声|急声|温声|清脆|威严|宏大|贴耳|张嘴|张口|闭口)?(?:开口说|开口道|张嘴说|张口说|暴喝|厉喝|喝令|高喝|笑唤|欢呼|哽咽道|大笑道|大笑说|宣判|播报|默念道?|说道|问道|答道|喊道|喝道|叹道|骂道|说|道|问|答|喊|喝)(?:中文|普通话)?[：:\s]*$/u);
  if (m && m[1]) {
    const cand = m[1].replace(/^(?:的|了|着|与|和)/u, '').trim();
    if (cand && !GENERIC_SPEAKER_PRONOUN_RE.test(cand) && !NON_SPEAKER_ACTION_HINT_RE.test(cand)) return cand;
  }
  return null;
}

function extractExplicitShotSceneCode(it) {
  if (typeof it?.rawData?.sceneCode === 'string' && it.rawData.sceneCode.trim()) {
    const code = it.rawData.sceneCode.trim().toUpperCase().replace(/^0+(?=\d)/u, '');
    return { num: parseInt(code, 10) || null, code, hasLetter: /[A-Z]$/u.test(code) };
  }
  if (Number.isInteger(it?.rawData?.sceneIndex) && it.rawData.sceneIndex > 0) {
    return { num: it.rawData.sceneIndex, code: String(it.rawData.sceneIndex), hasLetter: false };
  }
  const label = `${it?.seg || ''} ${it?.title || ''}`;
  const m = label.match(/(?:^|[_\-\s|｜【\[])(?:SC|场)\s*0*(\d+[A-Za-z]?)(?=$|[_\-\s|｜】\]])/iu);
  if (!m) return null;
  const code = String(m[1]).toUpperCase();
  return { num: parseInt(code, 10), code, hasLetter: /[A-Z]$/u.test(code) };
}

function isShotSceneCompatible(shotScene, dlg) {
  if (!shotScene) return true;
  const dlgCode = String(dlg.sceneCode || dlg.sceneNum || dlg.sceneIndex || '').toUpperCase();
  const dlgNum = Number.isFinite(dlg.sceneNum) ? dlg.sceneNum : dlg.sceneIndex;
  if (shotScene.hasLetter) return shotScene.code === dlgCode;
  return shotScene.num === dlgNum || shotScene.code === dlgCode;
}

function consumeNormSpan(remaining, normDlg) {
  if (!remaining) return '';
  if (remaining.includes(normDlg)) {
    return remaining.replace(normDlg, ' ').trim();
  }
  // 剥离最长连续公共前缀/子串，保留同引号内尚未匹配的下半句文本（防止两句合写一引号时被整串清空）
  let bestLen = 0;
  let bestStart = -1;
  for (let i = 0; i < normDlg.length; i++) {
    for (let len = Math.min(normDlg.length - i, remaining.length); len >= 3; len--) {
      const sub = normDlg.slice(i, i + len);
      const pos = remaining.indexOf(sub);
      if (pos >= 0 && len > bestLen) {
        bestLen = len;
        bestStart = pos;
        break;
      }
    }
  }
  if (bestStart >= 0 && bestLen >= 3) {
    return `${remaining.slice(0, bestStart)} ${remaining.slice(bestStart + bestLen)}`.trim();
  }
  return '';
}

function isNegatedVoiceUse(before) {
  const tail = before.slice(-24).replace(/[ \t　]/gu, '');
  return /(?:不(?:能|得|可以?|要|应该?|建议|必)?|未|没有|无需|勿|禁|避免|禁止)(?:再|再次|直接|继续|擅自){0,2}(?:采|使|选|借|沿|套|提|参考|绑定|用|以|取){0,3}$/u.test(tail);
}

// 用已核对的剧本角色回查每句实绑。不同槽可指向同一母版，文件名本身只能提供线索。
function auditVoiceBindings(items, shotIndex, aliases) {
  const voiceBindingErrors = new Set();
  const voiceBindingWarnings = new Set();
  const isSameRole = (a, b) => a === b || aliases.get(a)?.has(b) || aliases.get(b)?.has(a);
  for (const sh of shotIndex) {
    const it = items[sh.shotOrder];
    const plan = String(it.audioPlan || it.rawData?.audio_plan || it.rawData?.audioPlan || '').trim();
    if (sh.collapsed || plan === 'zero_ref_post_tts') continue;
    const refs = Array.isArray(it.refs) ? it.refs : [];
    const audios = refs.filter(r => r.mediaType === 'audio');
    if (!audios.length) continue; // 无实绑清单的旧文本不推断；零音频由单镜检查负责。
    const speakers = [];
    const assigned = new Map();
    let conflict = false;
    for (const q of sh.taggedQuotes) {
      const speaker = q.matchedSpeaker;
      if (!speaker) continue;
      if (!speakers.some(s => isSameRole(s, speaker))) speakers.push(speaker);
      const slots = new Set();
      const prefix = normalizeSlotTags(q.beforeText);
      for (const m of prefix.matchAll(/@音频(\d+)|\{\{\s*ref\s+(\d+)\s*\}\}/gu)) {
        const ref = m[1] ? audios[Number(m[1]) - 1] : refs[Number(m[2]) - 1];
        const beforeSlot = prefix.slice(0, m.index);
        if (ref?.mediaType !== 'audio' || isNegatedVoiceUse(beforeSlot)) continue;
        const afterSlot = prefix.slice(m.index + m[0].length);
        // 同句的环境音不代表角色声线。只认明确取音色或槽号直接修饰声态标签。
        const directive = /(?:以|用|取|绑定|参考)\s*$/u.test(beforeSlot);
        const namesVoice = directive && /^\s*(?:的\s*)?(?:音色|声线|嗓音)/u.test(afterSlot);
        const broadcast = directive && /^\s*播报(?:的)?\s*\[画外(?:系统|公告|广播)\]/u.test(afterSlot);
        // Toonflow 的通用槽可能只是动作段的尾注。紧接角色名或指派词才足以认定声线归属。
        const directSlot = m[1] || directive || (q.speakerHint && beforeSlot.trimEnd().endsWith(q.speakerHint));
        const nextToMode = directSlot && VOICE_SLOT_TO_MODE_AFTER_RE.test(afterSlot)
          && !/(?:伴随|音效|配乐|背景音|环境音|环境声|音乐|拟音)[^，,；;]{0,8}$/u.test(beforeSlot);
        if (namesVoice || broadcast || nextToMode) slots.add(ref);
      }
      if (slots.size !== 1) continue;
      const [ref] = slots;
      const keys = [ref];
      if (/^[a-f0-9]{64}$/iu.test(ref.sha256 || '')) keys.push('sha:' + ref.sha256.toLowerCase());
      // 单个资产版本可包含多份附件，按实绑路径、远端地址或内容核对。
      const file = typeof ref.file === 'string' ? ref.file.trim().replaceAll('\\', '/') : '';
      for (const p of [ref.absPath, ref.rel, ref.path, file.includes('/') ? file : null]) {
        if (typeof p === 'string' && p.trim()) keys.push('path:' + path.posix.normalize(p.replaceAll('\\', '/')));
      }
      if (ref.uri) keys.push('uri:' + ref.uri);
      const asset = ref.asset_id || ref.assetId;
      if (keys.length === 1 && asset && ref.version) {
        keys.push((file ? 'attachment:' : 'unknown:') + JSON.stringify([asset, ref.version, file]));
      }
      for (const key of keys) {
        const prior = assigned.get(key);
        if (!prior) assigned.set(key, speaker);
        else if (!isSameRole(prior, speaker)) {
          if (typeof key === 'string' && key.startsWith('unknown:')) {
            voiceBindingWarnings.add('[音色归属待核] ' + sh.seg + '「' + prior + '」与「' + speaker + '」同版未标明音频附件，请核对实绑');
            continue;
          }
          conflict = true;
          voiceBindingErrors.add('[同源音色冲突P0] ' + sh.seg + '「' + prior + '」与「' + speaker + '」明确指定同一音色来源，请逐句核对音频槽与角色');
        }
      }
      const tokens = path.basename(ref.file || ref.absPath || '').split(/[_.\s-]+/u);
      const labels = [...aliases].filter(([, names]) => tokens.some(tok => tok.length >= 2 && names.has(tok)));
      if (labels.length === 1 && !isSameRole(speaker, labels[0][0])) {
        voiceBindingWarnings.add('[音色归属待核] ' + sh.seg + '「' + speaker + '」对应的音频文件名指向「' + labels[0][0] + '」，请核对实绑母版');
      }
    }
    if (!conflict && speakers.length > audios.length) {
      voiceBindingWarnings.add('[音色归属待核] ' + sh.seg + ' 说话人「' + speakers.join('、') + '」实绑仅 ' + audios.length + ' 条音频，请逐人确认');
    }
  }
  return { voiceBindingErrors: [...voiceBindingErrors], voiceBindingWarnings: [...voiceBindingWarnings] };
}

/**
 * 剧本 ⇄ 分镜台词与发声模式消耗式对账：
 * 核验场次、说话人、声源模式与逐句一对一消耗；画面道具文字与无引号动作描述仅作提示，不冒充已拍台词。
 */
export function reconcileScriptWithStoryboard(scriptText, items, syncPolicy = {}, preParsedScript = null) {
  const parsed = preParsedScript || parseScreenplayMarkdown(scriptText, { syncPolicy });
  const allDialogues = parsed.scenes.flatMap(sc => sc.dialogues.map(d => ({
    ...d,
    sceneIndex: sc.index,
    sceneNum: sc.sceneNum ?? sc.index,
    sceneCode: sc.sceneCode || String(sc.sceneNum ?? sc.index),
    sceneHeading: sc.heading,
  })));

  const customSpeakerAliases = syncPolicy?.speakerAliases || {};
  const aliasMapBySpeaker = new Map();
  const allKnownAliasTokens = new Set();
  for (const d of allDialogues) {
    if (!aliasMapBySpeaker.has(d.speaker)) {
      const set = buildSpeakerAliases(d.speaker, customSpeakerAliases);
      aliasMapBySpeaker.set(d.speaker, set);
      for (const tok of set) allKnownAliasTokens.add(tok);
    }
  }
  const knownSpeakerList = [...allKnownAliasTokens].sort((a, b) => b.length - a.length);

  // 预先为每个分镜构建归一化台词库与发声模式标记（按距离当前引号最近的标签判定，不跨前一句引文串染）
  const TAG_MODE_PATTERNS = [
    ['闭口心声', /\[闭口心声\]|\[闭口\s*OS\]|\[OS\]|闭口心声|贴耳心声|心中默念|双唇紧闭[^。！？\n]{0,12}默念|默念道?|内心独白/giu],
    ['画内开口', /\[画内开口\]|(?<!闭口|无声|心中|心底|脑海|默念|画外)(?:张嘴(?:开口)?说|张口说|开口说|开口道|(?:沉声|低声|冷声|厉声|高声|放声|咬牙|冷笑|怒|微笑|哽咽|大笑)?(?:开口)?(?:说道|问道|答道|喊道|喝道|叹道|骂道|怒喝|冷喝|暴喝|厉喝)|放声暴喝|清晰喝令)/gu],
    ['画外系统', /\[画外系统\]|系统[^。！？\n]{0,8}(?:播报|提示音)/gu],
    ['画外公告', /\[画外公告\]|广播公告/gu],
    ['画外声源', /\[画外(?:声源|广播|无线电|通话)?\]|演播室[^。！？\n]{0,10}声|无线电|对讲机/gu],
  ];

  const shotIndex = items.map((it, shotOrder) => {
    const rawPrompt = normalizeVoiceTags(剥离参考职责头(normalizeLF(it.prompt || '')));
    const summarySections = [...rawPrompt.matchAll(/(?:^|\n)\s*(?:【(?:声音|配音|音效)】[\s\S]*?(?=\n\s*【|$)|(?:声音|音效|同期声总结)[：:][^\n]*)/gu)];
    const cleanedForAllMatch = rawPrompt
      .replace(/\{\{\s*ref\s+\d+\s*\}\}/giu, ' ')
      .replace(/@(?:图片|音频|视频)\d+/gu, ' ');
    const normAll = normalizeSpokenForMatch(cleanedForAllMatch);
    const explicitScene = extractExplicitShotSceneCode(it);
    const taggedQuotes = [];
    const visualQuotes = [];
    let lastQuoteEnd = 0;
    for (const qm of rawPrompt.matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」|『([^』]+)』|(?<!\{)\{(?!\s*ref\b)([^{}\n]+)\}(?!\})|‘([^’\n]+)’/giu)) {
      const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? qm[5] ?? qm[6] ?? '').trim();
      const quoteStart = qm.index;
      const quoteEnd = quoteStart + qm[0].length;
      const sliceStart = Math.max(0, lastQuoteEnd, quoteStart - 60);
      const normInner = normalizeSpokenForMatch(inner);
      if (!normInner) continue;
      const rawBefore = rawPrompt.slice(sliceStart, quoteStart);
      const before = rawBefore.split(/[。！？!；;\n]/u).at(-1) || '';
      if (qm[6] && !/(?:开口|心声|默念|说|喊|问|答|道|播报|画外音|\bOS)[\]】〕：:\s]*$/iu.test(before)) continue;
      lastQuoteEnd = quoteEnd;
      const after = rawPrompt.slice(quoteEnd, Math.min(rawPrompt.length, quoteEnd + 16));
      if (isVisualOnlyQuoteContext(before, after)) {
        visualQuotes.push({ normInner, raw: inner });
        continue;
      }
      let tagMode = 'unknown';
      let nearestEnd = -1;
      for (const [mode, re] of TAG_MODE_PATTERNS) {
        for (const tm of before.matchAll(re)) {
          const endPos = tm.index + tm[0].length;
          if (endPos > nearestEnd) {
            nearestEnd = endPos;
            tagMode = mode;
          }
        }
      }
      const speakerHint = extractExplicitQuoteSpeaker(rawBefore, knownSpeakerList);
      // 声音小结重复引用正文时不再算一次。单列的独有画外声仍可对账。
      const isSummary = summarySections.some(s => quoteStart >= s.index && quoteStart < s.index + s[0].length);
      if (isSummary && taggedQuotes.some(q => !q.isSummary && q.normInner === normInner
        && (!q.speakerHint || !speakerHint || q.speakerHint === speakerHint)
        && (q.tagMode === 'unknown' || tagMode === 'unknown' || q.tagMode === tagMode))) continue;
      taggedQuotes.push({
        isSummary,
        quoteIdx: taggedQuotes.length,
        normInner,
        remainingNorm: normInner,
        tagMode,
        speakerHint,
        beforeText: before,
        raw: inner,
      });
    }
    const explicitMuteNoQuote = taggedQuotes.length === 0 && /全程无对白|全程无人声|纯默片|无任何人声/u.test(rawPrompt);
    return {
      shotOrder,
      seg: it.seg,
      collapsed: Boolean(it.collapsed),
      explicitScene,
      normAll,
      taggedQuotes,
      visualQuotes,
      explicitMuteNoQuote,
    };
  });

  const matched = [];
  const missing = [];
  const secrecyErrors = [];
  const modeSwitchWarnings = [];
  const bodyOnlyHints = [];
  const speakerMismatchHints = [];

  for (const d of allDialogues) {
    const normDlg = normalizeSpokenForMatch(d.spoken);
    if (!normDlg) continue;
    const expectedAliases = aliasMapBySpeaker.get(d.speaker) || buildSpeakerAliases(d.speaker, customSpeakerAliases);
    let best = null;
    let sawSpeakerMismatch = null;

    for (const sh of shotIndex) {
      // 显式标了场号（含 5A/5B 子场码）且与剧本台词场号不兼容 -> 禁止跨场错认
      if (!isShotSceneCompatible(sh.explicitScene, d)) {
        continue;
      }
      for (const tq of sh.taggedQuotes) {
        if (!tq.remainingNorm) continue;
        const rawScore = bigramOverlap(normDlg, tq.remainingNorm);
        if (rawScore < 0.5) continue;

        // 核验说话人兼容性：画外系统/画外公告在镜头画面出现真人角色时属正常画外叠加；其余若分镜明确写出另一角色说话，直接拒绝错认
        const isExplicitOffscreenSystemMatch = (d.category === '画外系统' && tq.tagMode === '画外系统')
          || (d.category === '画外公告' && tq.tagMode === '画外公告');
        let speakerMatched = false;
        if (isExplicitOffscreenSystemMatch) {
          speakerMatched = true;
        } else if (tq.speakerHint) {
          const hint = tq.speakerHint;
          speakerMatched = [...expectedAliases].some(al =>
            al === hint
            || (al.length >= 2 && hint.includes(al))
            || (hint.length >= 2 && al.includes(hint)),
          );
          if (!speakerMatched && !GENERIC_SPEAKER_PRONOUN_RE.test(hint)) {
            if (!sawSpeakerMismatch || rawScore > sawSpeakerMismatch.score) {
              sawSpeakerMismatch = { seg: sh.seg, quoteSpeaker: hint, score: rawScore };
            }
            continue;
          }
        } else {
          speakerMatched = [...expectedAliases].some(al => al.length >= 2 && tq.beforeText.includes(al));
        }

        // 系统/公告画外播报不得被普通角色 [画内开口] 冒领
        if ((d.category === '画外系统' || d.category === '画外公告') && tq.tagMode === '画内开口' && !speakerMatched) {
          continue;
        }

        const bonus = (speakerMatched ? 0.04 : 0) + (tq.tagMode === d.category ? 0.02 : 0);
        const rankScore = rawScore + bonus;
        if (!best || rankScore > best.rankScore) {
          best = {
            sh,
            tq,
            tq2: null,
            seg: sh.seg,
            collapsed: sh.collapsed,
            score: rawScore,
            rankScore,
            hitTagMode: tq.tagMode,
            speakerMatched,
          };
        }
      }

      // 兼容同镜内单句台词因气口/动作停顿拆成相邻 2～3 段引文
      for (let span = 2; span <= 3; span++) {
        for (let qi = 0; qi + span <= sh.taggedQuotes.length; qi++) {
          const sliceQuotes = sh.taggedQuotes.slice(qi, qi + span);
          if (sliceQuotes.some(q => !q.remainingNorm)) continue;
          const combinedNorm = sliceQuotes.map(q => q.remainingNorm).join('');
          const pairScore = bigramOverlap(normDlg, combinedNorm);
          if (pairScore < 0.68) continue;
          const checkHintOk = hint => !hint || GENERIC_SPEAKER_PRONOUN_RE.test(hint) || [...expectedAliases].some(al =>
            al === hint || (al.length >= 2 && hint.includes(al)) || (hint.length >= 2 && al.includes(hint)),
          );
          if (!sliceQuotes.every(q => checkHintOk(q.speakerHint))) continue;
          const speakerMatched = sliceQuotes.some(q => Boolean(q.speakerHint));
          const hasOpenMouth = sliceQuotes.some(q => q.tagMode === '画内开口');
          const firstKnownMode = sliceQuotes.find(q => q.tagMode !== 'unknown')?.tagMode || 'unknown';
          const hitTagMode = hasOpenMouth
            ? (d.category === '闭口心声' ? '画内开口' : firstKnownMode)
            : firstKnownMode;
          const rankScore = pairScore + (speakerMatched ? 0.04 : 0) + (hitTagMode === d.category ? 0.02 : 0);
          if (!best || rankScore > best.rankScore) {
            best = {
              sh,
              tq: sliceQuotes[0],
              extraTqs: sliceQuotes.slice(1),
              seg: sh.seg,
              collapsed: sh.collapsed,
              score: pairScore,
              rankScore,
              hitTagMode,
              speakerMatched,
            };
          }
        }
      }
    }

    // 兼容电影级快节奏跨镜拆句（如 S01 说前半句、紧邻 S02 切反应反打说后半句）
    if ((!best || best.score < (normDlg.length <= 4 ? 0.85 : 0.68)) && normDlg.length >= 8) {
      const checkHintOk = hint => !hint || GENERIC_SPEAKER_PRONOUN_RE.test(hint) || [...expectedAliases].some(al =>
        al === hint || (al.length >= 2 && hint.includes(al)) || (hint.length >= 2 && al.includes(hint)),
      );
      for (let si = 0; si + 1 < shotIndex.length; si++) {
        const shA = shotIndex[si];
        const shB = shotIndex[si + 1];
        if (!joinsInSequence(items[si],items[si+1])) continue;
        if (!isShotSceneCompatible(shA.explicitScene, d) || !isShotSceneCompatible(shB.explicitScene, d)) continue;
        const qA = shA.taggedQuotes.at(-1);
        const qB = shB.taggedQuotes[0];
        if (!qA?.remainingNorm || !qB?.remainingNorm) continue;
        if (!checkHintOk(qA.speakerHint) || !checkHintOk(qB.speakerHint)) continue;
        const partCovA = bigramOverlap(qA.remainingNorm, normDlg);
        const partCovB = bigramOverlap(qB.remainingNorm, normDlg);
        if (partCovA < 0.6 || partCovB < 0.6) continue;
        const crossScore = bigramOverlap(normDlg, `${qA.remainingNorm}${qB.remainingNorm}`);
        if (crossScore < 0.72) continue;
        const hasOpenMouth = qA.tagMode === '画内开口' || qB.tagMode === '画内开口';
        const firstKnownMode = qA.tagMode !== 'unknown' ? qA.tagMode : qB.tagMode;
        const hitTagMode = hasOpenMouth
          ? (d.category === '闭口心声' ? '画内开口' : firstKnownMode)
          : firstKnownMode;
        const speakerMatched = Boolean(qA.speakerHint || qB.speakerHint);
        const rankScore = crossScore + (speakerMatched ? 0.04 : 0) + (hitTagMode === d.category ? 0.02 : 0);
        if (!best || rankScore > best.rankScore) {
          best = {
            sh: shA,
            tq: qA,
            extraTqs: [qB],
            seg: `${shA.seg}+${shB.seg}`,
            collapsed: shA.collapsed && shB.collapsed,
            score: crossScore,
            rankScore,
            hitTagMode,
            speakerMatched,
          };
        }
      }
    }

    const threshold = normDlg.length <= 4 ? 0.85 : 0.68;
    if (best && best.score >= threshold) {
      // 消耗本次已匹配的台词片段，防止重复同文台词白嫖同一处分镜台词
      const usedQuotes = [best.tq, ...(best.extraTqs || [])];
      if (best.extraTqs?.length) {
        // 合并引文精确命中时，只扣除命中的区间。模糊拆句沿用整段消耗，防止重复认领。
        let offset = usedQuotes.map(q => q.remainingNorm).join('').indexOf(normDlg);
        const exact = offset >= 0;
        for (const q of usedQuotes) {
          const text = q.remainingNorm;
          q.remainingNorm = exact
            ? (text.slice(0, Math.max(0, offset)) + ' ' + text.slice(Math.max(0, offset + normDlg.length))).trim()
            : '';
          offset -= text.length;
        }
      } else {
        best.tq.remainingNorm = consumeNormSpan(best.tq.remainingNorm, normDlg);
      }
      if (best.speakerMatched && best.score >= 0.85) {
        for (const q of usedQuotes) q.matchedSpeaker = d.speaker;
      }
      matched.push({
        ...d,
        matchedSeg: best.seg,
        score: Number(best.score.toFixed(2)),
        hitTagMode: best.hitTagMode,
        speakerVerified: Boolean(best.speakerMatched),
      });
      if (!best.collapsed && d.category === '闭口心声' && best.hitTagMode === '画内开口') {
        secrecyErrors.push(
          `[闭口OS误改开口P0] 剧本 L${d.lineNo}「${d.speaker}〔${d.mode}〕${d.spoken}」在分镜 ${best.seg} 中被标为 [画内开口]（极易导致角色错误张嘴并向公播泄密！）`,
        );
      } else if (!best.collapsed && d.category === '画内开口' && best.hitTagMode === '闭口心声') {
        modeSwitchWarnings.push(
          `[开口改闭口提醒] 剧本 L${d.lineNo}「${d.speaker}〔${d.mode}〕${d.spoken}」在分镜 ${best.seg} 中改为 [闭口心声]（如为远景/独处防糊嘴有意调整可忽略）`,
        );
      }
    } else {
      let bodyHintSeg = null;
      if (normDlg.length >= 4) {
        for (const sh of shotIndex) {
          const hitVisual = sh.visualQuotes.some(vq => bigramOverlap(normDlg, vq.normInner) >= threshold);
          const hitBody = !sh.explicitMuteNoQuote && bigramOverlap(normDlg, sh.normAll) >= Math.max(0.75, threshold);
          if (hitVisual || hitBody) {
            bodyHintSeg = sh.seg;
            break;
          }
        }
      }
      if (sawSpeakerMismatch && sawSpeakerMismatch.score >= threshold) {
        speakerMismatchHints.push({
          lineNo: d.lineNo,
          expectedSpeaker: d.speaker,
          actualSpeaker: sawSpeakerMismatch.quoteSpeaker,
          seg: sawSpeakerMismatch.seg,
          spoken: d.spoken,
        });
      } else if (bodyHintSeg) {
        bodyOnlyHints.push({
          lineNo: d.lineNo,
          speaker: d.speaker,
          seg: bodyHintSeg,
          spoken: d.spoken,
        });
      }
      missing.push({
        lineNo: d.lineNo,
        scene: `场 ${d.sceneIndex}`,
        speaker: d.speaker,
        category: d.category,
        spoken: d.spoken,
        ...(sawSpeakerMismatch && sawSpeakerMismatch.score >= threshold
          ? { mismatchNote: `分镜 ${sawSpeakerMismatch.seg} 由「${sawSpeakerMismatch.quoteSpeaker}」说出` }
          : (bodyHintSeg ? { bodyOnlyNote: `仅出现在 ${bodyHintSeg} 画面文字或动作描述中` } : {})),
      });
    }
  }

  const total = allDialogues.length;
  const hasScriptDialogues = total > 0;
  const coveragePct = total > 0 ? Number(((matched.length / total) * 100).toFixed(1)) : 100;
  const actionReview = reviewScriptBeats(parsed, items, (i, scene) =>
    isShotSceneCompatible(shotIndex[i].explicitScene, { sceneIndex: scene.index, sceneCode: scene.sceneCode, sceneNum: scene.sceneNum }), matched);
  const contactByLine = new Map((actionReview.contacts || []).map(c => [c.line, c]));
  const unlocatedDesc = (actionReview.unlocatedLines || []).map(lineNo => {
    const c = contactByLine.get(lineNo);
    return c?.seg ? `L${lineNo}（连看 ${c.seg}）` : `L${lineNo}`;
  });
  const unlocatedTail = unlocatedDesc.length
    ? `；剧本 ${unlocatedDesc.join('、')} 默演未定位，无片先核文字安排`
    : '';
  const coverageSummary = total > 0
    ? `正场台词 ${matched.length}/${total}（${coveragePct}%）${unlocatedTail}`
    : `无正场台词（0/0），核受力与动作先后${unlocatedTail}`;
  return {
    scriptTitle: parsed.title,
    baseSha256: parsed.baseSha256,
    totalScriptDialogues: total,
    hasScriptDialogues,
    spokenChars: parsed.totals.spokenChars,
    voicedDanmakuCount: parsed.totals.voicedDanmakuCount,
    voicedDanmakuChars: parsed.totals.voicedDanmakuChars,
    matchedCount: matched.length,
    missingCount: missing.length,
    coveragePct,
    coverageSummary,
    coverageScope:'只计正场台词，默演与动作另核',
    missingDialogues: missing,
    actionReview,
    bodyOnlyHints,
    speakerMismatchHints,
    ...auditVoiceBindings(items, shotIndex, aliasMapBySpeaker),
    danmakuIntrusionLines: parsed.danmakuIntrusionLines || [],
    secrecyErrors,
    modeSwitchWarnings,
  };
}

function parsePartialReshootExemptionManifest(rawInput, projectDir) {
  if (!rawInput) return null;
  let obj = rawInput;
  if (typeof rawInput === 'string') {
    const abs = path.isAbsolute(rawInput) ? rawInput : resolvePath(projectDir, rawInput, '--豁免清单');
    if (!fs.existsSync(abs)) throw Error(`找不到局部补拍豁免清单文件：${abs}`);
    const content = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/u, '').trim();
    if (abs.endsWith('.json') || content.startsWith('{')) {
      obj = JSON.parse(content);
    } else {
      const retainedShots = [...content.matchAll(/(?:留用镜头|复用镜头|retainedShots)[^\n]*?[：:]\s*([^\n]+)/giu)]
        .flatMap(m => m[1].split(/[,，、;；\s`]+/u).map(s => s.trim()).filter(Boolean));
      const exemptDialogues = [...content.matchAll(/(?:留用台词|豁免台词|exemptDialogues)[^\n]*?[：:]\s*([^\n]+)/giu)]
        .flatMap(m => m[1].split(/[;；]/u).map(s => s.trim()).filter(Boolean));
      obj = { retainedShots, exemptDialogues };
    }
  }
  if (!obj || typeof obj !== 'object') {
    return { valid: false, reason: '豁免清单格式无效（须为包含留用镜头与留用台词的 JSON 或 Markdown）' };
  }
  const retainedShots = (obj.retainedShots ?? obj.留用镜头 ?? []).map(s => String(s ?? '').trim()).filter(Boolean);
  const rawExempt = obj.exemptDialogues ?? obj.留用台词 ?? obj.豁免台词 ?? [];
  const exemptList = Array.isArray(rawExempt) ? rawExempt : [];
  if (retainedShots.length === 0 || exemptList.length === 0) {
    return {
      valid: false,
      reason: '局部补拍豁免清单必须同时明确列出非空的「留用镜头 (retainedShots)」与「留用台词 (exemptDialogues)」',
    };
  }
  const exemptLineNos = new Set();
  const exemptLineShotMap = new Map();
  const exemptSpokenNorms = [];
  const normDlg = s => normalizeSpokenForMatch(s);
  for (const item of exemptList) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      exemptLineNos.add(item);
    } else if (typeof item === 'string') {
      const arrowHit = item.trim().match(/^L?(\d+)\s*(?:->|=>|→|[：:])\s*([A-Za-z0-9_-]+)$/iu);
      const lm = item.trim().match(/^L?(\d+)$/iu);
      if (arrowHit) {
        const ln = Number(arrowHit[1]);
        const sh = arrowHit[2].trim();
        exemptLineNos.add(ln);
        exemptLineShotMap.set(ln, sh);
        if (!retainedShots.includes(sh)) retainedShots.push(sh);
      } else if (lm) {
        exemptLineNos.add(Number(lm[1]));
      } else if (normDlg(item)) {
        exemptSpokenNorms.push({ norm: normDlg(item), retainedShot: null });
      }
    } else if (item && typeof item === 'object') {
      const sh = item.retainedShot ? String(item.retainedShot).trim() : null;
      if (sh && !retainedShots.includes(sh)) {
        retainedShots.push(sh);
      }
      if (Number.isFinite(Number(item.lineNo))) {
        const ln = Number(item.lineNo);
        exemptLineNos.add(ln);
        if (sh) exemptLineShotMap.set(ln, sh);
      }
      if (item.spoken && normDlg(item.spoken)) {
        exemptSpokenNorms.push({ norm: normDlg(item.spoken), retainedShot: sh });
      }
    }
  }
  if (exemptLineNos.size === 0 && exemptSpokenNorms.length === 0) {
    return { valid: false, reason: '局部补拍豁免清单未解析到任何有效台词行号（如 L12->EP5-S01）或台词原文' };
  }
  return { valid: true, retainedShots, exemptLineNos, exemptLineShotMap, exemptSpokenNorms };
}

function resolveDialogueExemptionProof(missingItem, exemption) {
  if (!exemption?.valid) return null;
  if (exemption.exemptLineNos.has(missingItem.lineNo)) {
    return exemption.exemptLineShotMap?.get(missingItem.lineNo) || exemption.retainedShots[0] || 'retained';
  }
  const norm = normalizeSpokenForMatch(missingItem.spoken);
  if (!norm) return null;
  const hit = exemption.exemptSpokenNorms.find(ex => ex.norm === norm || (ex.norm.length >= 6 && norm.includes(ex.norm)));
  if (!hit) return null;
  return hit.retainedShot || exemption.retainedShots[0] || 'retained';
}

/**
 * 从已采用 EP 冻结快照合并加载双端（OiiOii + Toonflow）全集分镜条目，消除“两头分检各缺一半台词”的盲区。
 */
export function loadAdoptedEpStoryboardItems(ctx, { manifests = null, assetId, version = null, syncPolicy = {}, epFilter = null } = {}) {
  const cleanAssetId = String(assetId ?? '').trim();
  if (!cleanAssetId) throw Error('请通过 --资产 指定已采用的分集资产编号（如 IP004-EP-004）。');
  manifests ??= loadAdoptedEpisodeManifests(ctx,{episodeFilter:epFilter});
  const ep = manifests.episodes.find(e => e.assetId === cleanAssetId);
  if (!ep) {
    throw Error(`未找到已采用的分集资产：${cleanAssetId}（请先通过「质检 采用」采用该 EP 版本）`);
  }
  if (version && String(version).trim() !== ep.version) {
    throw Error(`只能核验当前已采用版本（${cleanAssetId} 当前采用 ${ep.version}，请求版本 ${version}）`);
  }
  // HUD 和镜头标注只供导演体检。按已验证的版本取回，不把它写入通用派生清单。
  const frozen = 精确版本(ctx, ep.assetId, ep.version).body;
  const sourceRefs = new Map((frozen.refs ?? []).map(ref => [ref.asset_id + '@' + ref.version, ref]));
  const toonsDir = discoverToonflowWorkspace(ctx.dir) || path.join(ctx.dir, '生产过程', '制作准备', 'Toonflow工作区');
  const items = [];
  const bySeg=new Map((frozen.data?.shots??[]).map(r=>[shotSegment(r),r]));
  const storyboard = ep.shots.filter(sh=>!ep.scope.repair||ep.scope.pending.includes(sh.seg)).map(sh=>[sh,bySeg.get(sh.seg)]);
  for (const [i, waiting] of (ep.scope.repair?[]:ep.serialTailShots).entries()) {
    const pos = storyboard.findIndex(([s]) => s.seg === waiting.refs[0].from);
    storyboard.splice(pos + 1, 0, [waiting, frozen.data.serialTailShots[i]]);
  }
  for (const [adoptedShot, inline] of storyboard) {
    if (epFilter && !matchesEpisodeFilter(adoptedShot.seg, ep.episode || '', epFilter)) continue;
    const ref = sourceRefs.get(adoptedShot.ownerTag);
    const inlineSeg = shotSegment(inline);
    const shotSnap = ref ? 精确版本(ctx, ref.asset_id, ref.version) : null;
    const source = shotSnap ? shotSnap.body.data
      : adoptedShot.ownerTag === ep.ownerTag && inlineSeg === adoptedShot.seg ? inline : null;
    const mediaRefs = shotSnap ? resolveShotAssetMediaRefs(ctx, shotSnap, source) : resolveInlineShotMediaRefs(ctx, source);
    const { hud, directing, overlays } = source ?? {};
    const sh = prepareEpisodeShotVideoTarget(adoptedShot, syncPolicy);
    const route = sh.videoRoute;
    const isOi = route.platform === 'oiioii';
    let modelTuple = route.model;
    if (typeof modelTuple === 'string') {
      try { modelTuple = JSON.parse(modelTuple); } catch { /* keep */ }
    }
    const unpackedModel = Array.isArray(modelTuple) ? (modelTuple[1] || modelTuple[0] || '') : String(modelTuple || '');
    const modelFamily = canonicalizeVideoModelFamily(unpackedModel);
    const isHappyWan = isOi && (/^happywan/iu.test(modelFamily) || (!unpackedModel && isHappyWanOiioiiPolicy(syncPolicy)));
    const displayModel = isHappyWan
      ? (route.modelId === 91 || modelFamily === 'happywanprime' ? 'HappyWan Prime' : 'HappyWan')
      : (modelFamily === 'magi2' ? 'Magi-2' : (isOi && !unpackedModel ? 'HappyWan' : (modelFamily === 'seedance25' || !unpackedModel ? 'Seedance 2.5' : unpackedModel)));
    const counts = { image: 0, audio: 0, video: 0 };
    const refs = (sh.refs || []).map((ref, idx) => {
      const mt = ref.mediaType || 'image';
      counts[mt] = (counts[mt] || 0) + 1;
      const tag = isOi
        ? (mt === 'audio' ? `@音频${counts[mt]}` : mt === 'video' ? `@视频${counts[mt]}` : `@图片${counts[mt]}`)
        : `{{ref ${idx + 1}}}`;
      const rel = ref.rel || '';
      const abs = rel ? (path.isAbsolute(rel) ? rel : path.resolve(toonsDir, rel)) : null;
      let audioSec = null;
      let bytes = null;
      if (abs && fs.existsSync(abs)) {
        try { bytes = fs.statSync(abs).size; } catch { /* ignore */ }
      }
      if (mt === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
        try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
      }
      const refRole = String(ref.role || '').trim();
      const inferredKf = inferRefIsKeyFrame({
        role: refRole,
        rel,
        mode: sh.mode,
        isKeyFrame: ref.isKeyFrame,
        mediaType: mt,
      });
      return {
        tag,
        mediaType: mt,
        ...(ref.role ? { role: ref.role } : {}),
        ...(ref.from ? {from:ref.from} : {}),
        ...(ref.stateIntent ? {stateIntent:ref.stateIntent} : {}),
        ...(ref.comparisonSha256 ? {comparisonSha256:ref.comparisonSha256} : {}),
        ...(ref.characterIds ? { characterIds: ref.characterIds } : {}),
        ...(typeof ref.hasCharacter === 'boolean' ? { hasCharacter: ref.hasCharacter } : {}),
        ...(Array.isArray(mediaRefs?.[ref.slot - 1]?.fields)
          ? { fields:mediaRefs[ref.slot - 1].fields } : {}),
        file: rel ? path.basename(rel) : '',
        rel,
        absPath: abs,
        sha256: ref.sha256 || null,
        assetId: ref.asset_id || ref.assetId || null,
        version: ref.version || null,
        bytes,
        isClear4View: mt === 'image' && isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns),
        isWebp: mt === 'image' && /\.webp$/iu.test(rel),
        isKeyFrame: inferredKf,
        audioSec,
      };
    });

    items.push({
      sourceKind: isOi ? 'oiioii_composition' : 'toonflow_canvas',
      seg: sh.seg,
      title: sh.title ? `${sh.seg}｜${sh.title}` : sh.seg,
      channel: isOi ? (isHappyWan ? 'oiioii_happywan' : `oiioii_${modelFamily || 'happywan'}`) : 'toonflow_seedance25',
      modelLabel: `${isOi ? 'OiiOii' : 'Toonflow'} ${displayModel}`,
      routePlatform: route.platform,
      routeReason: route.reason,
      duration: sh.duration,
      ratio: sh.ratio,
      resolution: route.resolution,
      ...(sh.mode != null ? { mode: sh.mode } : {}),
      slotSyntax: isOi ? '@图片k/@音频m' : '{{ref k}}',
      status: 'empty',
      allowShortSeedance: Boolean(sh.allowShortInToonflow),
      audioPlan: sh.audioPlan || null,
      postTtsReason: sh.postTtsReason || null,
      collapsed: false,
      refs,
      prompt: normalizeLF(isOi ? sh.oiioiiPrompt : sh.toonflowPrompt).trim(),
      rawData: {
        ep: ep.episode,
        ownerTag: ep.ownerTag,
        ...(ep.scope.repair ? {partialBoard:true}:{}),
        ...(planRate(frozen.data)!=null ? {fps:planRate(frozen.data)} : {}),
        targetChannel: sh.targetChannel,
        ...(sh.mode != null ? { mode: sh.mode } : {}),
        ...(source?.editSec != null ? { editSec: source.editSec } : {}),
        ...(source?.editFrames!=null ? {editFrames:source.editFrames} : {}),
        ...(source?.take!=null ? {take:source.take} : {}),
        ...(sh.contentProfile ? { contentProfile: sh.contentProfile } : {}),
        ...(hud !== undefined ? { hud } : {}),
        ...(overlays !== undefined ? { overlays } : {}),
        ...(directing !== undefined ? { directing } : {}),
        ...(sh.chapter !== undefined ? { chapter: sh.chapter } : {}),
        ...(sh.chRange !== undefined ? { chRange: sh.chRange } : {}),
        ...(sh.flashback !== undefined ? { flashback: sh.flashback } : {}),
        ...(sh.adoptedVersion !== undefined ? { adoptedVersion: sh.adoptedVersion } : {}),
        ...(sh.adoptedAssets !== undefined ? { adoptedAssets: sh.adoptedAssets } : {}),
        ...(sh.audioPlan !== undefined ? { audioPlan: sh.audioPlan } : {}),
        ...(sh.postTtsReason !== undefined ? { postTtsReason: sh.postTtsReason } : {}),
      },
    });
  }
  return {
    sourceKind: 'adopted_ep',
    sourceLabel: ep.ownerTag,
    sourceHint: ep.canvasFile || ep.episode || ep.ownerTag,
    scriptRel: ep.script?.path || null,
    upstreamDialogue: ep.scope.speech?.上游行?.length ? {sha256:ep.script?.sha256,lines:ep.scope.speech.上游行} : null,
    bindingErrors: ep.bindingErrors || [],
    items,
  };
}

/**
 * 核心导演分镜体检入口（支持 实送净稿目录 / Toonflow 画布 JSON / OiiOii composition JSON / 已采用 EP 快照合并核验，并联立剧本对账）。
 */
export function auditStoryboardDirecting({
  projectDir,
  sourceAbs = null,
  scriptAbs = null,
  requireScript = false,
  exemptions = null,
  epFilter = null,
  onlyPending = false,
  upstreamDialogue = null,
  preloadedItems = null,
  preloadedSourceKind = null,
  sourceLabel = null,
  sourceHint = null,
  extraErrors = [],
} = {}) {
  const syncPolicy = projectDir ? loadProjectSyncPolicy(projectDir) : {};
  const loaded = preloadedItems
    ? { sourceKind: preloadedSourceKind || 'adopted_ep', items: preloadedItems }
    : loadStoryboardItems(projectDir || path.dirname(sourceAbs), sourceAbs, {
      集: epFilter,
      仅待生成: onlyPending,
    });
  const { sourceKind, items } = loaded;

  const errors = [...extraErrors];
  const warnings = [];
  const shotReports = [];

  if (items.length === 0) {
    errors.push(`[空分镜来源] 未在来源中解析到任何待检分镜条目（请检查目录、画布视频节点或 --集 过滤参数）`);
  }

  if (requireScript && !scriptAbs) {
    errors.push('[缺少对账剧本P0] 整集与送前分镜体检必须通过 --剧本 <定稿分场剧本.md> 强制对账台词 100% 覆盖率，严禁无剧本裸检放行');
  }

  let parsedExemption = null;
  if (exemptions) {
    parsedExemption = parsePartialReshootExemptionManifest(exemptions, projectDir || process.cwd());
    if (!parsedExemption.valid) {
      errors.push(`[局部补拍豁免清单无效P0] ${parsedExemption.reason}`);
    } else {
      const pendingActiveSegs = new Set(
        items
          .filter(it => !it.collapsed && (it.status === 'empty' || sourceKind === 'txt_dir'))
          .map(it => extractCanonicalShotKey(it.seg) || String(it.seg || '').toUpperCase()),
      );
      const conflictRetained = parsedExemption.retainedShots.filter(rs => {
        const key = extractCanonicalShotKey(rs) || String(rs || '').toUpperCase();
        return items.some(it => !it.collapsed && String(it.seg || '').toUpperCase() === String(rs || '').toUpperCase() && (it.status === 'empty' || sourceKind === 'txt_dir'))
          || (sourceKind === 'txt_dir' && pendingActiveSegs.has(key) && !/[_\-]V\d+$/iu.test(rs));
      });
      if (conflictRetained.length > 0) {
        errors.push(`[局部补拍豁免冲突P0] 豁免清单声明留用的镜头「${conflictRetained.join('、')}」正处于当前待重拍队列中，不能自我豁免漏拍台词`);
      }
    }
  }

  // txt_dir 模式下检测同镜新旧版本并存混读（如 EP5-S03 与 EP5-S03_V3 同时留在实送净稿目录）
  if (sourceKind === 'txt_dir' && items.length > 1) {
    const byCanon = new Map();
    for (const it of items) {
      const canon = extractCanonicalShotKey(it.seg);
      if (!canon) continue;
      if (!byCanon.has(canon)) byCanon.set(canon, []);
      byCanon.get(canon).push(it.seg);
    }
    for (const [canon, segList] of byCanon.entries()) {
      if (segList.length > 1) {
        warnings.push(`[净稿新旧版本混放预警] 实送净稿目录同时存在同一镜号 ${canon} 的多个版本（${segList.join('、')}），易虚增总时长并掩盖新版漏拍台词 → 建议将淘汰旧版迁入历史归档`);
      }
    }
  }

  const effectiveSourceName = sourceAbs ? path.basename(sourceAbs) : (sourceHint || sourceLabel || '');
  let scriptText = scriptAbs && fs.existsSync(scriptAbs) ? fs.readFileSync(scriptAbs, 'utf8') : '';
  if(scriptText && upstreamDialogue?.lines?.length) {
    if(文件摘要(scriptAbs).sha256!==upstreamDialogue.sha256) errors.push('[执行稿已变] 上游台词范围待重核');
    else {
      const excluded=new Set(upstreamDialogue.lines);
      scriptText=scriptText.split(/\r?\n/u).map((line,i)=>excluded.has(i+1)?'':line).join('\n');
      warnings.push('[返修对稿范围] 仅排除已回上游的执行稿 L'+[...excluded].join('、L')+'，不代表实听通过');
    }
  }
  const baseStageCtx = inferEpisodeAndChapterContext({
    scriptText,
    epHint: epFilter || '',
    canvasFile: effectiveSourceName,
  });
  const stageAssetRules = Array.isArray(syncPolicy.stageAssetRules) ? syncPolicy.stageAssetRules : [];
  const parsedScriptForScenes = scriptText ? parseScreenplayMarkdown(scriptText, { syncPolicy }) : null;
  const sceneChMap = new Map();
  if (parsedScriptForScenes?.scenes) {
    for (const sc of parsedScriptForScenes.scenes) {
      const scRanges = extractChapterRanges(`${sc.heading || ''} ${sc.eyeAndIrony || ''}`, { stripNegated: true });
      if (scRanges.length > 0) {
        const chSpan = [Math.min(...scRanges.map(([s]) => s)), Math.max(...scRanges.map(([, e]) => e))];
        if (sc.sceneCode) sceneChMap.set(String(sc.sceneCode).toUpperCase(), chSpan);
        if (Number.isFinite(sc.sceneNum) && !sceneChMap.has(String(sc.sceneNum))) {
          sceneChMap.set(String(sc.sceneNum), chSpan);
        }
      }
    }
  }

  for (const it of items) {
    if (it.collapsed) {
      shotReports.push({ seg: it.seg, collapsed: true, duration: it.duration, errors: [], warnings: [], tags: [] });
      continue;
    }
    const rep = analyzeShotDirectingRisks(it, { syncPolicy });
    const shotMeta = extractShotStageMetadata({
      seg: it.seg,
      title: it.title,
      prompt: it.prompt,
      data: it.rawData,
      canvasFile: effectiveSourceName,
    });
    let sceneCh = null;
    if (!shotMeta.hasExplicitShotChapter && sceneChMap.size > 0) {
      const scInfo = extractExplicitShotSceneCode(it);
      if (scInfo) {
        sceneCh = sceneChMap.get(scInfo.code) || sceneChMap.get(String(scInfo.num)) || null;
      }
    }

    if (Array.isArray(it.refs)) {
      const shotCtx = {
        epNum: shotMeta.epNum ?? baseStageCtx.epNum,
        minCh: shotMeta.minCh ?? (sceneCh ? sceneCh[0] : baseStageCtx.minCh),
        maxCh: shotMeta.maxCh ?? (sceneCh ? sceneCh[1] : baseStageCtx.maxCh),
        adoptedVersion: shotMeta.adoptedVersion,
        adoptedAssets: shotMeta.adoptedAssets,
        isFlashbackShot: shotMeta.isFlashbackShot,
      };
      for (const ref of it.refs) {
        if (ref.mediaType !== 'image') continue;
        const refTarget = ref.rel || ref.file || '';
        if (isHeadlessMannequinAsset(refTarget)) {
          rep.errors.push(`[无头人台送模阻断P0] ${it.seg} 误绑无头空气人台/衣架服装图「${ref.file || refTarget}」（仅供静态换装，严禁送视频模型）`);
        }
        if (stageAssetRules.length > 0) {
          const vios = evaluateStageAssetRules(refTarget, shotCtx, stageAssetRules, {
            seg: it.seg,
            isFlashbackShot: shotMeta.isFlashbackShot,
            flashbackShots: syncPolicy.flashbackShots,
          });
          for (const v of vios) {
            rep.errors.push(`[阶段资产穿帮P0] ${it.seg} (${v.currentContext}) 误绑跨阶段资产「${ref.file}」（${v.reason}）`);
          }
        }
      }
    }
    errors.push(...rep.errors);
    warnings.push(...rep.warnings);
    shotReports.push(rep);
  }

  const retainedShotSet = parsedExemption?.valid
    ? new Set(parsedExemption.retainedShots.map(s => String(s || '').toUpperCase()))
    : null;
  const seq = auditSequenceDirecting(shotReports, items, { retainedShotSet, syncPolicy });
  errors.push(...(seq.errors || []));
  warnings.push(...seq.warnings);
  const activeOmniItems = [];
  const activeOmniReports = [];
  items.forEach((it, idx) => {
    if (!it?.collapsed && !shotReports[idx]?.collapsed) {
      activeOmniItems.push(it);
      activeOmniReports.push(shotReports[idx]);
    }
  });
  const omniRes = auditOmniReferenceWarnings(activeOmniItems);
  for (const entry of omniRes.entries || []) {
    const repIdx = Number.isInteger(entry.itemIndex)
      ? entry.itemIndex
      : activeOmniItems.findIndex(it => String(it?.seg || it?.id || 'SHOT').trim() === entry.seg);
    if (repIdx >= 0 && activeOmniReports[repIdx]?.warnings) {
      activeOmniReports[repIdx].warnings.push(entry.message);
    }
    warnings.push(entry.message);
  }

  let scriptReconcile = null;
  if (scriptAbs) {
    if (!fs.existsSync(scriptAbs)) throw Error(`找不到对账分场剧本：${scriptAbs}`);
    const enrichedSyncPolicy = {
      ...syncPolicy,
      speakerAliases: discoverProjectRoleAliases(projectDir, syncPolicy),
    };
    scriptReconcile = reconcileScriptWithStoryboard(scriptText, items, enrichedSyncPolicy, parsedScriptForScenes);
    errors.push(...scriptReconcile.secrecyErrors, ...scriptReconcile.voiceBindingErrors);
    warnings.push(...scriptReconcile.voiceBindingWarnings, ...scriptReconcile.actionReview.warnings);
    if (Array.isArray(scriptReconcile.modeSwitchWarnings) && scriptReconcile.modeSwitchWarnings.length > 0) {
      warnings.push(...scriptReconcile.modeSwitchWarnings);
    }
    if (scriptReconcile.danmakuIntrusionLines?.length > 0) {
      for (const dm of scriptReconcile.danmakuIntrusionLines) {
        errors.push(
          `[弹幕混入正场P0] 剧本 L${dm.lineNo}（场 ${dm.sceneIndex}）将公播弹幕角色「${dm.speaker}〔${dm.mode}〕」直接写进正场对白，必须迁入 \`> **后期公播弹幕层**\` 防污染音色盘点与漏拍对账`,
        );
      }
    }
    if (scriptReconcile.bodyOnlyHints?.length > 0) {
      for (const bh of scriptReconcile.bodyOnlyHints) {
        warnings.push(
          `[台词仅现于画面文字/动作提示] 剧本 L${bh.lineNo}（${bh.speaker}：「${bh.spoken.slice(0, 18)}」）仅出现在分镜 ${bh.seg} 的画面文字或动作描述中，未计入已拍发声台词`,
        );
      }
    }
    if (scriptReconcile.speakerMismatchHints?.length > 0) {
      for (const sm of scriptReconcile.speakerMismatchHints) {
        errors.push(
          `[台词说话人错配P0] 剧本 L${sm.lineNo} 原说话人「${sm.expectedSpeaker}」的台词在分镜 ${sm.seg} 中被错写为由「${sm.actualSpeaker}」说出`,
        );
      }
    }
    if (scriptReconcile.missingCount > 0) {
      const exemptHits = [];
      const unexemptMissing = [];
      for (const m of scriptReconcile.missingDialogues) {
        const proofShot = parsedExemption?.valid ? resolveDialogueExemptionProof(m, parsedExemption) : null;
        if (proofShot) {
          exemptHits.push({ ...m, retainedShot: proofShot });
        } else {
          unexemptMissing.push(m);
        }
      }
      scriptReconcile.exemptCount = exemptHits.length;
      scriptReconcile.exemptProofs = exemptHits.map(h => ({ lineNo: h.lineNo, speaker: h.speaker, retainedShot: h.retainedShot }));
      scriptReconcile.unexemptMissingCount = unexemptMissing.length;
      scriptReconcile.unexemptMissingDialogues = unexemptMissing.map(m => ({
        lineNo: m.lineNo,
        scene: m.scene,
        speaker: m.speaker,
        category: m.category,
        spoken: m.spoken,
      }));
      const totalDlg = scriptReconcile.totalScriptDialogues || 0;
      const effectiveMatched = scriptReconcile.matchedCount + exemptHits.length;
      const effectiveCoveragePct = totalDlg > 0 ? Number(((effectiveMatched / totalDlg) * 100).toFixed(1)) : 100;
      scriptReconcile.effectiveCoveragePct = effectiveCoveragePct;
      if (parsedExemption?.valid) {
        scriptReconcile.retainedShots = parsedExemption.retainedShots;
      }
      if (unexemptMissing.length > 0) {
        const preview = unexemptMissing
          .slice(0, 5)
          .map(m => `L${m.lineNo}(${m.speaker}/${m.category}：「${m.spoken.slice(0, 14)}」)`)
          .join('；');
        const more = unexemptMissing.length > 5 ? ` 等共 ${unexemptMissing.length} 句` : '';
        if (requireScript) {
          errors.push(
            `[剧本台词覆盖不足P0] 整集分镜有效台词覆盖率 ${effectiveCoveragePct}% < 100%（未核销漏拍 ${unexemptMissing.length}/${totalDlg} 句）：${preview}${more}（严禁漏拍定稿剧本台词；若属局部补拍留用老片，必须通过 --豁免清单 提供留用镜号证明）`,
          );
        } else {
          warnings.push(
            `[剧本台词差异提醒] 剧本台词覆盖率 ${scriptReconcile.coveragePct}%（未逐字匹配 ${unexemptMissing.length}/${totalDlg} 句）：${preview}${more}（若系口语微调或局部试算请核对无遗漏）`,
          );
        }
      } else if (exemptHits.length > 0) {
        warnings.push(
          `[局部补拍留用豁免] 本批未重拍的 ${exemptHits.length} 句剧本台词已由豁免清单声明留用老片（留用镜头：${parsedExemption.retainedShots.join('、')}）`,
        );
      }
    }
  }

  const activeReports = shotReports.filter(r => !r.collapsed);
  const happyWanCount = activeReports.filter(r => /happywan/iu.test(r.modelLabel || r.channel || '')).length;
  const magiCount = activeReports.filter(r => r.isMagi).length;
  const seedanceCount = activeReports.length - happyWanCount - magiCount;

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    来源类型: sourceKind,
    来源路径: sourceLabel || (projectDir && sourceAbs ? path.relative(projectDir, sourceAbs).replace(/\\/g, '/') : (sourceAbs || '')),
    统计: {
      总镜数: items.length,
      待检镜数: activeReports.length,
      总时长秒: seq.metrics.totalDurationSec ?? 0,
      通道分布: { HappyWan: happyWanCount, Magi2短镜: magiCount, Seedance长段或其他: seedanceCount },
      景别分布: seq.metrics.shotSizeDistribution || {},
      调度覆盖: seq.metrics.coverage,
      P0硬阻断数: errors.length,
      P1导演预警数: warnings.length,
    },
    错误: errors,
    警告: warnings,
    ...(scriptReconcile ? { 剧本对账: scriptReconcile } : {}),
    高危试排建议: recommendRoughPass(items,scriptReconcile?.actionReview),
    逐镜明细: activeReports.map(r => ({
      seg: r.seg,
      duration: r.duration,
      channel: r.channel,
      modelLabel: r.modelLabel,
      ...(r.routeReason ? { routeReason: r.routeReason } : {}),
      resolution: r.resolution,
      promptChars: r.promptChars,
      spokenChars: r.spokenChars,
      overallRate: r.overallRate,
      peakSubWindow: r.peakSubWindow,
      editSec: r.editSec,
      shotSize: r.shotSize,
      cameraMove: r.cameraMove,
      changeCount: r.changeCount,
      primaryHits: r.primaryHits,
      uiRefCount: r.uiRefCount,
      errors: r.errors,
      warnings: r.warnings,
    })),
  };
}

function formatDirectorAuditMarkdown(report) {
  const lines = [
    `# 导演分镜自动化体检报告｜${report.来源路径}`,
    '',
    `- **结论**：\`${report.状态}\` ｜ 待检 **${report.统计.待检镜数}** 镜（总长 **${report.统计.总时长秒}s**）｜ P0 硬阻断 **${report.统计.P0硬阻断数}** ｜ P1 导演预警 **${report.统计.P1导演预警数}**`,
    `- **模型分布**：HappyWan ${report.统计.通道分布.HappyWan} 条 ｜ Magi-2 ${report.统计.通道分布.Magi2短镜} 条 ｜ Seedance/其他 ${report.统计.通道分布.Seedance长段或其他} 条`,
    '',
  ];
  const c = report.统计.调度覆盖;
  if (c) lines.push(`- 共 ${report.统计.待检镜数} 镜，计划用时 ${c.planned} 镜、主体标注 ${c.subject} 镜、景别 ${c.shotSize} 镜、运镜 ${c.cameraMove} 镜、核心变化 ${c.load} 镜有正文线索或标注，正时长反应 ${c.reactions} 处。缺项未核，生成秒数只用于制作预算。`, '');
  if (report.错误.length) {
    lines.push('## P0 硬阻断（必改，否则禁止送模）', '');
    for (const e of report.错误) lines.push(`- ❌ ${e}`);
    lines.push('');
  }
  if (report.警告.length) {
    lines.push('## P1 导演级优化预警', '');
    for (const w of report.警告) lines.push(`- ⚠️ ${w}`);
    lines.push('');
  }
  if (report.剧本对账) {
    const sr = report.剧本对账;
    if (sr.totalScriptDialogues === 0) {
      lines.push('## 剧本 ⇄ 分镜对账（无正场台词｜按默演与受力核对）', '', `- **对账摘要**：${sr.coverageSummary}`, '');
    } else {
      lines.push(`## 剧本 ⇄ 分镜台词对账（覆盖率 ${sr.coveragePct}%｜${sr.matchedCount}/${sr.totalScriptDialogues}）`, '');
      if (sr.actionReview?.unlocatedLines?.length > 0 && sr.coverageSummary) {
        lines.push(`- **对账摘要**：${sr.coverageSummary}`, '');
      }
    }
    const review = sr.actionReview;
    if (review?.silentLines.length || review?.markedLines.length) {
      const refs = lines => lines.map(n => 'L' + n).join('、') || '无';
      lines.push('### 默演和表演接点（独立于台词覆盖率）', '',
        '- 剧本默演共 ' + review.silentLines.length + ' 行。分镜标注明确且找到画面词的正文行 ' + refs(review.markedLines),
        '- 仅发现相似画面词的默演行 ' + refs(review.candidateLines),
        '- 暂未定位的默演行 ' + refs(review.unlocatedLines),
        ...(review.contacts?.length ? ['- 需连看的接点线索：' + review.contacts.map(c => `剧本 L${c.line} → ${c.seg}（${c.why}）`).join('；')] : []),
        '同义改写、跨镜接续和有意省略由导演核实。词序相符不能证明表演已完成。', '');
    }
    if (sr.missingDialogues.length) {
      lines.push('| 行号 | 场次 | 说话人 | 声域 | 未匹配台词原文 |', '| :-: | :-: | :--- | :---: | :--- |');
      for (const m of sr.missingDialogues) {
        lines.push(`| L${m.lineNo} | ${m.scene} | ${m.speaker} | ${m.category} | ${m.spoken.replace(/\|/g, '｜')} |`);
      }
      lines.push('');
    }
  }
  lines.push('## 逐镜指标速览', '', '| 段号 | 模型与分流依据 | 生成 / 计划取用 | 字数 | 台词/均速 | 子窗峰值 | 景别/运镜 | P0/P1 |', '| :--- | :--- | :-: | :-: | :-: | :-: | :---: | :-: |');
  for (const s of report.逐镜明细) {
    const pk = s.peakSubWindow ? `${s.peakSubWindow.range} (${s.peakSubWindow.rate})` : '—';
    const routeLabel = [s.modelLabel, s.routeReason].filter(Boolean).join(' · ').replace(/\|/g, '｜') || '—';
    lines.push(`| ${s.seg} | ${routeLabel} | ${s.duration ?? '?'}s / ${s.editSec ? s.editSec + 's' : '未核'} | ${s.promptChars} | ${s.spokenChars}字 / ${s.overallRate ?? '—'} | ${pk} | ${s.shotSize || '—'} / ${s.cameraMove || '—'} | ${s.errors.length} / ${s.warnings.length} |`);
  }
  return lines.join('\n').trimEnd() + '\n';
}

/**
 * CLI 入口能力：`质检 分镜工程`（支持 `--来源` 单端核验，或 `--资产 <已采用EP编号>` 双端整集合并核验）
 */
export function 检查分镜工程(ctx, r = {}) {
  const hasSource = Boolean(r.来源);
  const hasAsset = Boolean(r.资产);
  if (!hasSource && !hasAsset) {
    throw Error('请通过 --来源 <画布/目录/composition> 或 --资产 <已采用EP编号> 指定分镜来源。');
  }
  if (hasSource && hasAsset) {
    throw Error('--来源 与 --资产 不能同时指定，请二选一。');
  }

  let report;
  if (hasAsset) {
    if (r.仅待生成) {
      throw Error('--仅待生成 仅适用于 --来源（磁盘画布或 OiiOii 清单）；--资产 模式固定对已采用 EP 的全集双端镜头做完整体检。');
    }
    const syncPolicy = loadProjectSyncPolicy(ctx.dir);
    const loaded = loadAdoptedEpStoryboardItems(ctx, {
      assetId: r.资产,
      version: r.版本 || null,
      syncPolicy,
      epFilter: r.集 || null,
    });
    const scriptAbs = r.剧本
      ? resolvePath(ctx.dir, r.剧本, '--剧本')
      : (loaded.scriptRel ? resolvePath(ctx.dir, loaded.scriptRel, 'EP绑定剧本') : null);
    report = auditStoryboardDirecting({
      projectDir: ctx.dir,
      sourceAbs: null,
      scriptAbs,
      requireScript: true,
      exemptions: r.豁免清单 || null,
      epFilter: r.集 || null,
      onlyPending: Boolean(r.仅待生成),
      upstreamDialogue: loaded.upstreamDialogue,
      preloadedItems: loaded.items,
      preloadedSourceKind: loaded.sourceKind,
      sourceLabel: loaded.sourceLabel,
      sourceHint: loaded.sourceHint,
      extraErrors: loaded.bindingErrors.map(msg => `[EP快照绑定失败P0] ${msg}`),
    });
  } else {
    const sourceAbs = resolvePath(ctx.dir, r.来源, '--来源');
    if (!fs.existsSync(sourceAbs)) throw Error(`找不到分镜来源路径：${sourceAbs}`);
    const scriptAbs = r.剧本 ? resolvePath(ctx.dir, r.剧本, '--剧本') : null;

    report = auditStoryboardDirecting({
      projectDir: ctx.dir,
      sourceAbs,
      scriptAbs,
      requireScript: true,
      exemptions: r.豁免清单 || null,
      epFilter: r.集 || null,
      onlyPending: Boolean(r.仅待生成),
    });
  }

  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    写入派生文稿(outAbs, formatDirectorAuditMarkdown(report));
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    项目编号: ctx.id,
    ...report,
    ...(outRel ? { 报告文件: outRel } : {}),
  };
}
