import { SHA } from './存储.mjs';
import { DEFAULT_PROMPT_POLICY } from './镜头正文.mjs';
import { isDanmakuSpeaker, isPrivateVoiceMode } from './连戏与批处理门禁.mjs';

export const PUNCT_AND_SPACE_RE = /[\s\u3000，,。\.！!？?、；;：:“”"‘’'（）()【】\[\]「」『』《》<>—\-–…·~`]/gu;

const DIALOGUE_LINE_RE = /^\*\*([^*〔\[\(（\n]+?)(?:〔([^〕\n]+)〕\*\*|\*\*\s*〔([^〕\n]+)〕)(?:[：:\s　]*)(.*)$/u;
const ALT_BRACKET_DIALOGUE_RE = /^\*\*([^*〔\[\(（【〈\n]{1,20})(?:\s*(?:\[([^\]\n]{1,14})\]|\(([^)\n]{1,14})\)|（([^）\n]{1,14})）)\*\*|\*\*\s*(?:\[([^\]\n]{1,14})\]|\(([^)\n]{1,14})\)|（([^）\n]{1,14})）))(?:[：:\s　]*)(.*)$/u;
const KNOWN_DLG_MODE_RE = /开口|闭口|OS|内心|心声|画外|贴耳|广播|通话|电话|对讲|电台|旁白|系统|公告|弹幕|画内|自语|独白|播报|低语|耳语|吐槽|急喊|喊/iu;
const NON_FULLWIDTH_DLG_HEAD_RE =
  /^\*\*([^*〔\[\(（【〈\n]{1,20}(?:（[^）\n]{1,12}）|\([^)\n]{1,12}\))?)(?:\s*(?:\[([^\]]{1,14})\]|\(([^)]{1,14})\)|（([^）]{1,14})）|【([^】]{1,14})】|〈([^〉]{1,14})〉)\*\*|\*\*\s*(?:\[([^\]]{1,14})\]|\(([^)]{1,14})\)|（([^）]{1,14})）|【([^】]{1,14})】|〈([^〉]{1,14})〉))(?:[：:\s　]+|(?=[「『“"']))\S/u;
const PROP_TEXT_LABEL_RE = /(?:短信|手机|屏幕|字条|纸条|遗书|信件|信封|牌匾|标牌|告示|公告牌|铭牌|屏幕字|横幅|标题|锦旗|证书|合同|文件|地图|日记|备忘录|提示卡|面板|界面)$/u;
const MISSING_MODE_DLG_HEAD_RE =
  /^\*\*(?!(?:场景|地点|时间|人物|角色|道具|环境|音效|音乐|字幕|画面|镜头|切镜|转场|备注|说明|注意|提示|锚点|戏眼|结余|钩子|背景|摘要|结论|定稿|交付|依据|状态|规则)\*\*)([^*〔\[\(（【〈\n]{1,14})\*\*\s*[：:]\s*[「『“"']\S/u;

const NUMBERED_HEADING = /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?/u.source;
const SOURCE_MAP = /(?:原著|原文).*(?:对照|对应)/u.source;
export const SOURCE_MAP_H2_RE = new RegExp('^##\\s+' + NUMBERED_HEADING.slice(1) + SOURCE_MAP, 'mu');
export const EXCLUDED_BLIND_FOOTER_H2_RE = new RegExp(NUMBERED_HEADING + '(?:' + SOURCE_MAP + '|知识库挑卡)', 'u');
const DANMAKU_TITLE = /后期公播弹幕层|直播弹幕(?:层|清单|表)?(?=$|[\s（(｜：:])|(?:2D\s*)?(?:飘字)?弹幕(?:层|清单|表)?/u.source;
export const DANMAKU_H2_RE = new RegExp(NUMBERED_HEADING + '(?:' + DANMAKU_TITLE + ')', 'u');
const DANMAKU_H2 = DANMAKU_H2_RE;
const END_STATE_H2 = new RegExp(NUMBERED_HEADING + '(?:集末状态|集末物件归属)', 'u');
export const FOOTER_H2_RE = new RegExp(EXCLUDED_BLIND_FOOTER_H2_RE.source + '|' + DANMAKU_H2.source + '|' + END_STATE_H2.source, 'u');
export const NON_SCENE_H2_RE = /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:改编总览|全集总览|全集时序总览|本集总览|本集戏眼|本集信息|交接导演|导演交接|人物关系|角色列表|登场人物|场次总表|分场总表|背景设定|设定说明|制作说明|创作说明|附录|备注)/u;
export const WRAPPER_BODY_H2_RE = /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:按观看顺序)?(?:分场剧本正文|分场正文|正剧正文|剧本正文)/u;
export const H3_SCENE_RE = /^###\s+(?:【?\s*场\s*\d+[A-Za-z]?|第\s*\d+[A-Za-z]?\s*场)/u;
export const SCENE_CODE_RE = /^(?:【?\s*场\s*(\d+[A-Za-z]?)|第\s*(\d+[A-Za-z]?)\s*场)/u;
const SILENT_ACTION_RE = /\[动作默演(?:约)?\s*(\d+(?:\.\d+)?)(?:\s*[—\-–~～至]\s*(\d+(?:\.\d+)?))?\s*(?:s|秒)(?:[；;，,]([^\[\]\r\n]+))?\]/giu;
const DRAMA_TAG_RE = /\[(首屏钩子|视觉锚点|情感锚点|视觉倒计时|上帝视角\/信息差|伏笔特写|伏笔回收|跨界余震|原著金句回归)[^\]]*\]/gu;
const DEFAULT_FOREIGN_DANMAKU_RE = /\[(?:西方|外网|海外)[^\]]*\]|洋腔|塑料中文/u;

const ZH_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const ZH_SMALL_UNITS = ['', '十', '百', '千'];

export function normalizeLF(text) {
  return String(text ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
}

function fourDigitsToZh(num) {
  const n = Math.floor(num);
  if (n === 0) return '零';
  const digits = [Math.floor(n / 1000) % 10, Math.floor(n / 100) % 10, Math.floor(n / 10) % 10, n % 10];
  let out = '';
  let needZero = false;
  for (let i = 0; i < 4; i++) {
    const d = digits[i];
    const unitIdx = 3 - i;
    if (d === 0) {
      if (out) needZero = true;
    } else {
      if (needZero) {
        out += '零';
        needZero = false;
      }
      if (d === 1 && unitIdx === 1 && !out) {
        out += '十';
      } else {
        out += ZH_DIGITS[d] + ZH_SMALL_UNITS[unitIdx];
      }
    }
  }
  return out;
}

function intToChineseReading(intStr) {
  const clean = intStr.replace(/^0+(?=\d)/u, '');
  if (!clean || /^0+$/u.test(clean)) return '零';
  if (clean.length > 12) return clean.replace(/\d/gu, d => ZH_DIGITS[Number(d)]);
  const num = Number(clean);
  if (!Number.isSafeInteger(num)) return clean.replace(/\d/gu, d => ZH_DIGITS[Number(d)]);
  const yi = Math.floor(num / 1e8);
  const wan = Math.floor((num % 1e8) / 1e4);
  const ge = num % 1e4;
  let res = '';
  if (yi > 0) res += `${fourDigitsToZh(yi)}亿`;
  if (wan > 0) {
    if (yi > 0 && wan < 1000) res += '零';
    res += `${fourDigitsToZh(wan)}万`;
  }
  if (ge > 0) {
    if ((yi > 0 || wan > 0) && ge < 1000) res += '零';
    res += fourDigitsToZh(ge);
  }
  return res || '零';
}

export function arabicNumberToChineseReading(text) {
  let working = String(text ?? '')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '')
    .replace(/(?<![\dA-Za-z—\-–~～])-\s*(\d+(?:\.\d+)?)\s*(?:℃|°C)/giu, '零下$1摄氏度')
    .replace(/℃|°C/giu, '摄氏度')
    .replace(/\bkm\/h\b/giu, '公里每小时')
    .replace(/(\d+(?:\.\d+)?)\s*%/gu, '百分之$1')
    .replace(/(?<![\dA-Za-z—\-–~～])-\s*(\d+(?:\.\d+)?)/gu, '负$1');
  return working.replace(/\d+(?:\.\d+)?/gu, (numStr, offset, whole) => {
    const nextChar = whole[offset + numStr.length] ?? '';
    if (!numStr.includes('.') && numStr.length === 4 && nextChar === '年') {
      return [...numStr].map(ch => ZH_DIGITS[Number(ch)]).join('');
    }
    if (!numStr.includes('.') && numStr.length >= 2 && numStr.length <= 4 && numStr.startsWith('0') && !/^0+$/u.test(numStr)) {
      return [...numStr].map(ch => ZH_DIGITS[Number(ch)]).join('');
    }
    if (numStr.includes('.')) {
      const [intPart, decPart] = numStr.split('.');
      const decRead = [...decPart].map(ch => ZH_DIGITS[Number(ch)]).join('');
      return `${intToChineseReading(intPart)}点${decRead}`;
    }
    return intToChineseReading(numStr);
  });
}

export function countPureSpokenChars(text) {
  return arabicNumberToChineseReading(text).replace(PUNCT_AND_SPACE_RE, '').length;
}

export function parseDialogueLine(trimmedLine) {
  const s = String(trimmedLine ?? '').trim()
    .replace(/^\*\*(?:\d+(?:\.\d+)?\s*[-–—~～]\s*\d+(?:\.\d+)?\s*(?:s|秒)|\d+:\d\d(?:\.\d+)?\s*[-–—~～]\s*\d+:\d\d(?:\.\d+)?)\*\*\s*(?=\*\*)/u, '')
    .replace(/^[（(]\s*\d+(?:\.\d+)?\s*[-–—~～]\s*\d+(?:\.\d+)?\s*(?:s|秒)\s*[）)]\s*(?=\*\*)/u, '');
  const m = s.match(DIALOGUE_LINE_RE);
  if (m) {
    const speaker = m[1].trim();
    const mode = (m[2] ?? m[3] ?? '').trim();
    const spoken = (m[4] ?? '').trim();
    if (speaker && mode) return { speaker, mode, spoken, isFullwidth: true };
  }
  const alt = s.match(ALT_BRACKET_DIALOGUE_RE);
  if (alt) {
    const speaker = alt[1].trim();
    const mode = (alt[2] ?? alt[3] ?? alt[4] ?? alt[5] ?? alt[6] ?? alt[7] ?? '').trim();
    const spoken = (alt[8] ?? '').trim();
    if (speaker && mode && KNOWN_DLG_MODE_RE.test(mode)) {
      return { speaker, mode, spoken, isFullwidth: false };
    }
  }
  return null;
}

// 声源由表演标记和项目登记决定。职业、绰号里的字不能改变可见范围。
export function classifyDialogueMode(speaker, mode, policy = {}) {
  const sp = String(speaker || '').trim();
  const md = String(mode || '');
  if (isPrivateVoiceMode(md)) return '闭口心声';
  if (/画内|开口/u.test(md) && !/画外/u.test(md)) return '画内开口';
  if (/系统/u.test(md)) return '画外系统';
  if (/公告/u.test(md)) return '画外公告';
  const registered = key => Array.isArray(policy?.[key]) && policy[key].includes(sp);
  const entries = policy?.characterDebuts?.entries;
  const record = Array.isArray(entries) && entries.find(e=>e?.name===sp || (Array.isArray(e?.aliases) && e.aliases.includes(sp)));
  if (registered('systemSpeakers') || record?.exclude==='属于私域声源' || /^(?:系统|系统音|系统提示音?|系统播报)$/u.test(sp)) return '画外系统';
  if (registered('announcementSpeakers') || record?.exclude==='属于公播声源' || /^(?:世界广播|全服公告|公告|广播)$/u.test(sp)) return '画外公告';
  if (/画外|广播|通话|电话|对讲|电台|无线电/u.test(md)) return '画外声源';
  return '画内开口';
}

// 仅拦明确公开展示。信息受众含糊或被否定时交给看图者，不凭一个名词断言泄密。
export function publicDisplayRisks(text, pattern) {
  const exposed = [], uncertain = [];
  if (pattern) for (const part of String(text).split(/[。！？；;\n]/u)) {
    const leak = part.match(pattern)?.[0];
    if (!leak || !/(?:屏|公播|公示|公告|显示|投影|字幕|公开|HUD|看板|告示|看见)/iu.test(part)) continue;
    const publicCue = /(?:公播|公示|公开|全场(?:可见|看见)|所有人(?:都能)?(?:可见|看见)|直播大屏|公共屏|众人可见|广播屏)/u.test(part);
    const limited = /(?:禁止|别让|不(?:得|再|可|对外|显示|公开|可见)|没有|未曾|未向|仅[^。]{0,8}可见|只给|屏蔽|遮住|隐藏|不入|不可见)/u.test(part);
    if (publicCue && !limited) exposed.push(leak);
    else if (!/(?:私域|仅[^。]{0,8}可见|闭口|禁止|严禁|不入公播)/u.test(part)) uncertain.push(leak);
  }
  return {exposed:[...new Set(exposed)],uncertain:[...new Set(uncertain)]};
}

export function estimateDurationRange({
  minSpeechSec = 0,
  silentActionSec = 0,
  dialogueCount = 0,
  extraMinSec = 0,
  extraMaxSec = 0,
  sceneCount = 1,
} = {}) {
  const minSec = Number((minSpeechSec + silentActionSec + extraMinSec + dialogueCount * 0.45).toFixed(1));
  const maxSec = Number((minSpeechSec * 1.25 + silentActionSec + extraMaxSec + dialogueCount * 0.75 + sceneCount * 2).toFixed(1));
  return [minSec, maxSec];
}

export function extractSpeechPolicy() {
  const speech = DEFAULT_PROMPT_POLICY.语速档位字每秒 || {};
  const breath = DEFAULT_PROMPT_POLICY.对白气口上限 || {};
  const slowMid = Array.isArray(speech.慢抒情) && speech.慢抒情.length >= 2
    ? (Number(speech.慢抒情[0]) + Number(speech.慢抒情[1])) / 2
    : 4.0;
  const normMid = Array.isArray(speech.常态) && speech.常态.length >= 2
    ? (Number(speech.常态[0]) + Number(speech.常态[1])) / 2
    : 4.8;
  return {
    slowCps: Number(slowMid.toFixed(2)),
    normalCps: Number(normMid.toFixed(2)),
    onCamMaxChars: Number(breath.画内开口) || 24,
    offCamMaxChars: Number(breath['画外与OS']) || 30,
  };
}

export function classifyDanmakuBulletContent(innerLine) {
  const clean = String(innerLine ?? '').replace(/^[-*]\s*/u, '').trim();
  if (!clean) return null;
  const firstQuoteIdx = clean.search(/[「“"]/u);
  const headBeforeQuote = firstQuoteIdx >= 0 ? clean.slice(0, firstQuoteIdx) : clean;
  if (/^(?:[^「“"\n]{0,18})无声(?:滚动|刷屏|飘字|弹幕|洪峰|补充)?/u.test(headBeforeQuote) && !/有声/u.test(headBeforeQuote)) {
    return { kind: 'silent', rawInner: clean };
  }
  if (/^(?:[^「“"\n]{0,18})有声(?:\*\*|__)?(?:[\s`：:（(\[【]|弹幕)/u.test(headBeforeQuote)) {
    const quotes = [...clean.matchAll(/「([^」]+)」|“([^”]+)”|"([^"]+)"/gu)]
      .map(m => (m[1] ?? m[2] ?? m[3] ?? '').trim())
      .filter(Boolean);
    return { kind: 'voiced', rawInner: clean, quotes };
  }
  return null;
}

/**
 * 统一判定剧本中的引用行 `> ...` 是否属于公播弹幕（含本地段有声、海外段有声、无声刷屏洪峰等分段前缀）。
 */
export function classifyScreenplayDanmakuQuoteLine(trimmedLine) {
  const t = String(trimmedLine ?? '').trim();
  if (!t.startsWith('>')) return { isDanmaku: false, isVoiced: false };
  const inner = t.replace(/^>\s*/u, '').trim();
  if (!inner) return { isDanmaku: false, isVoiced: false };
  const inlineLayer = inner.match(/^\*\*(?:后期公播弹幕层|直播弹幕层|(?:2D\s*)?(?:飘字)?弹幕(?:层|清单|表)?)[^*]*\*\*[：:\s]*(.*)$/u);
  if (inlineLayer) {
    const rest = (inlineLayer[1] || '').trim();
    if (!rest) return { isDanmaku: false, isVoiced: false };
    const sub = classifyDanmakuBulletContent(rest);
    if (sub) return { isDanmaku: true, isVoiced: sub.kind === 'voiced' };
    const headBeforeQuote = rest.split(/[「“"]/u)[0] || '';
    const isVoiced = /[「“"]/u.test(rest) && !/无声/u.test(headBeforeQuote);
    return { isDanmaku: true, isVoiced };
  }
  const bullet = classifyDanmakuBulletContent(inner);
  if (bullet) {
    return { isDanmaku: true, isVoiced: bullet.kind === 'voiced' };
  }
  return { isDanmaku: false, isVoiced: false };
}

function resolveEffectiveForeignDanmakuRe(syncPolicy, explicitRe) {
  if (explicitRe instanceof RegExp) return explicitRe;
  const patterns = syncPolicy?.blindReviewRedactions?.foreignDanmakuPatterns;
  if (!Array.isArray(patterns) || patterns.length === 0) return DEFAULT_FOREIGN_DANMAKU_RE;
  const parts = [];
  for (const item of patterns) {
    if (typeof item === 'string' && item.trim()) {
      parts.push(item.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    } else if (item && typeof item === 'object' && typeof item.pattern === 'string' && item.pattern.trim()) {
      parts.push(`(?:${item.pattern.trim()})`);
    }
  }
  return parts.length > 0 ? new RegExp(parts.join('|'), 'u') : DEFAULT_FOREIGN_DANMAKU_RE;
}

/**
 * 严格按送审场次 ID（S1 / 场 1 / 第 1 场）或精确完整标题定位场次，禁止前缀猜测。
 */
export function resolveCanonicalSceneTarget(scenes, rawSceneTag) {
  const tag = String(rawSceneTag ?? '').trim();
  if (!tag) {
    throw Error('缺少送审场次标识 scene="..."（须填写 S1 / 场 1 或精确场次完整标题）。');
  }
  const list = Array.isArray(scenes) ? scenes : [];
  const exactIdHits = list.filter(sc => sc.sceneId.toUpperCase() === tag.toUpperCase());
  if (exactIdHits.length === 1) return exactIdHits[0];

  const codeMatch = tag.match(/^(?:【?\s*场\s*(\d+[A-Za-z]?)\s*】?|第\s*(\d+[A-Za-z]?)\s*场)$/u);
  if (codeMatch) {
    const rawCode = String(codeMatch[1] ?? codeMatch[2]).toUpperCase();
    const hasLetter = /[A-Z]$/u.test(rawCode);
    if (hasLetter) {
      const codeHits = list.filter(sc => String(sc.sceneCode || '').toUpperCase() === rawCode);
      if (codeHits.length === 1) return codeHits[0];
      if (codeHits.length > 1) {
        throw Error(`场次标识 "${tag}" 命中 ${codeHits.length} 个相同子场号，请改用唯一 sceneId（如 S1）或精确完整标题。`);
      }
    }
    const targetNum = parseInt(rawCode, 10);
    const numHits = hasLetter ? [] : list.filter(sc => sc.sceneNum === targetNum);
    if (numHits.length === 1) return numHits[0];
    if (numHits.length > 1) {
      throw Error(`场次标识 "${tag}" 命中 ${numHits.length} 个相同场号（如 ${numHits.map(x => `场 ${x.sceneCode || x.sceneNum}`).join(' / ')}），请改用子场号（如 场 5A）或唯一 sceneId（如 S1）。`);
    }
    throw Error(`找不到目标场次 "${tag}"（当前剧本共 ${list.length} 场）。`);
  }

  const exactHeadingHits = list.filter(
    sc => sc.heading.trim() === tag || `## ${sc.heading.trim()}` === tag || `### ${sc.heading.trim()}` === tag,
  );
  if (exactHeadingHits.length === 1) return exactHeadingHits[0];
  if (exactHeadingHits.length > 1) {
    throw Error(`场次标题 "${tag}" 命中多处，请改用唯一 sceneId（如 S1）。`);
  }
  throw Error(`找不到目标场次 "${tag}"（已禁用标题前缀猜测；请使用 S1 / 场 N 或完整精确场次标题）。`);
}

/**
 * 唯一分场剧本 Markdown 解析器：
 * 导演备镜、剧本体检、分镜台词对账与盲审导出统一复用本函数输出的同一份场次、对白与有声/无声公播弹幕记录。
 */
export function parseScreenplayMarkdown(
  scriptText,
  { syncPolicy = {}, foreignDanmakuRe = null, allowHeaderlessSnippet = false } = {},
) {
  const lf = normalizeLF(scriptText);
  const baseSha256 = SHA(Buffer.from(lf, 'utf8'));
  const lines = lf.split('\n');
  const speechPolicy = extractSpeechPolicy();
  const effectiveForeignRe = resolveEffectiveForeignDanmakuRe(syncPolicy, foreignDanmakuRe);

  let title = '';
  const topNotes = [];
  const preSceneLines = [];
  const scenes = [];
  const dialogueLines = [];
  const voicedDanmakuLines = [];
  const silentDanmakuLines = [];
  const unclassifiedDanmakuLines = [];
  const danmakuLayerLines = [];
  const danmakuIntrusionLines = [];
  const endStateLines = [];
  const nonFullwidthHeadLines = [];

  let curScene = null;
  let sectionMode = 'header'; // header | scene | danmaku | end_state | footer_other
  let dlgSeq = 0;
  let dmSeq = 0;

  const recordVoicedDanmaku = (rawLine, rawInner, quotes, lineNo, sc) => {
    const joined = quotes.join('');
    const pureChars = countPureSpokenChars(joined);
    if (pureChars <= 0) {
      unclassifiedDanmakuLines.push({ lineNo, sceneLabel: sc?.shortName || '文末弹幕层', raw: rawLine, text: rawInner });
      return;
    }
    dmSeq += 1;
    const isForeign = effectiveForeignRe.test(rawInner);
    const dmRec = {
      id: `DM${String(dmSeq).padStart(2, '0')}`,
      lineNo,
      sceneIndex: sc ? sc.index : null,
      sceneId: sc ? sc.sceneId : 'FOOTER',
      scene: sc ? sc.shortName : '文末弹幕层',
      text: joined,
      spoken: joined,
      pureChars,
      pureLen: pureChars,
      isForeign,
      raw: rawLine,
    };
    voicedDanmakuLines.push(dmRec);
    if (sc) {
      sc.voicedDanmaku.push(dmRec);
      sc.events.push({ kind: 'voiced_danmaku', lineNo, item: dmRec });
    }
  };

  const recordSilentDanmaku = (rawLine, rawInner, lineNo, sc) => {
    const rec = {
      lineNo,
      sceneIndex: sc ? sc.index : null,
      sceneId: sc ? sc.sceneId : 'FOOTER',
      scene: sc ? sc.shortName : '文末弹幕层',
      raw: rawLine,
      text: rawInner,
    };
    silentDanmakuLines.push(rec);
    if (sc) {
      sc.silentDanmaku.push(rec);
      sc.events.push({ kind: 'silent_danmaku', lineNo, item: rec });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNo = i + 1;

    if (!title && /^#\s+(.+)$/u.test(trimmed)) {
      title = trimmed.replace(/^#\s+/u, '').trim();
      continue;
    }

    const h2 = trimmed.match(/^##\s+(.+)$/u);
    const h3Scene = !h2 && H3_SCENE_RE.test(trimmed) ? trimmed.replace(/^###\s+/u, '').trim() : null;
    if (h2 || h3Scene) {
      if (curScene) curScene.endLineNo = i;
      const heading = h2 ? h2[1].trim() : h3Scene;
      if (h2 && DANMAKU_H2.test(heading)) {
        sectionMode = 'danmaku';
        curScene = null;
      } else if (h2 && END_STATE_H2.test(heading)) {
        sectionMode = 'end_state';
        curScene = null;
      } else if (h2 && (FOOTER_H2_RE.test(heading) || NON_SCENE_H2_RE.test(heading))) {
        sectionMode = scenes.length === 0 ? 'header' : 'footer_other';
        curScene = null;
      } else if (h2 && WRAPPER_BODY_H2_RE.test(heading)) {
        sectionMode = 'header';
        curScene = null;
      } else {
        sectionMode = 'scene';
        const idx = scenes.length + 1;
        const explicitNoMatch = heading.match(SCENE_CODE_RE);
        const rawCode = explicitNoMatch ? String(explicitNoMatch[1] ?? explicitNoMatch[2]).toUpperCase() : String(idx);
        const sceneNum = explicitNoMatch ? parseInt(rawCode, 10) : idx;
        const shortTokens = heading.split(/[\s　｜|]+/u).filter(Boolean);
        const shortName = shortTokens.slice(0, 2).join(' ').trim() || `场 ${rawCode}`;
        curScene = {
          index: idx,
          sceneNum,
          sceneCode: rawCode,
          sceneId: `S${idx}`,
          heading,
          shortName,
          startLineNo: lineNo,
          endLineNo: lines.length,
          eyeAndIrony: '',
          causalChain: '',
          dramaAnchors: '',
          metaLines: [],
          tags: [],
          events: [],
          dialogues: [],
          voicedDanmaku: [],
          silentDanmaku: [],
          silentActionMarks: [],
          silentActionSec: 0,
          bodyLines: [],
        };
        scenes.push(curScene);
      }
      continue;
    }

    if (sectionMode === 'header') {
      if (trimmed) preSceneLines.push(trimmed);
      if (trimmed.startsWith('>')) topNotes.push(trimmed.replace(/^>\s*/u, '').trim());
      continue;
    }

    if (sectionMode === 'danmaku') {
      if (trimmed) {
        danmakuLayerLines.push(trimmed);
        const inner = trimmed.replace(/^>\s*/u, '').trim();
        const dm = classifyDanmakuBulletContent(inner);
        if (dm?.kind === 'voiced') {
          recordVoicedDanmaku(trimmed, dm.rawInner, dm.quotes, lineNo, null);
        } else if (dm?.kind === 'silent') {
          recordSilentDanmaku(trimmed, dm.rawInner, lineNo, null);
        } else if (/^[-*]\s*/u.test(inner) && /[「“"]/u.test(inner)) {
          // 文末 `## 后期公播弹幕层` 下未显式加“无声：”前缀的标准 `- [地区] ID「内容」` 条目默认记为无声滚动弹幕，避免被静默吞成 0
          recordSilentDanmaku(trimmed, inner.replace(/^[-*]\s*/u, '').trim(), lineNo, null);
        } else if (inner && !/^(?:#{1,6}\s|-{3,}$|\|[-:\s|]+\|$)/u.test(inner)) {
          unclassifiedDanmakuLines.push({ lineNo, sceneLabel: '文末弹幕层', raw: trimmed, text: inner });
        }
      }
      continue;
    }

    if (sectionMode === 'end_state') {
      if (trimmed) endStateLines.push(trimmed);
      continue;
    }

    if (sectionMode !== 'scene' || !curScene) continue;

    // 场内引用块：场头元信息 或 后期公播弹幕层（兼容标题块、分段前缀“本地段有声/海外段有声”与跨动作行续弹幕）
    if (trimmed.startsWith('>')) {
      const inner = trimmed.replace(/^>\s*/u, '').trim();
      const metaMatch = trimmed.match(/^>\s*\*\*([^*]+)\*\*[：:\s]*(.*)$/u);
      if (metaMatch) {
        const k = metaMatch[1].trim();
        const v = metaMatch[2].trim();
        if (/后期公播弹幕层|^直播弹幕层/u.test(k)) {
          if (v) {
            danmakuLayerLines.push(`[场 ${curScene.index}] ${v}`);
            const quotes = [...v.matchAll(/「([^」]+)」|“([^”]+)”|"([^"]+)"/gu)]
              .map(m => (m[1] ?? m[2] ?? m[3] ?? '').trim())
              .filter(Boolean);
            if (/无声(?:滚动)?/u.test(v) && !/有声/u.test(v)) {
              recordSilentDanmaku(trimmed, v, lineNo, curScene);
            } else if (quotes.length > 0) {
              recordVoicedDanmaku(trimmed, v, quotes, lineNo, curScene);
            } else {
              unclassifiedDanmakuLines.push({ lineNo, sceneLabel: `场 ${curScene.index}`, raw: trimmed, text: v });
            }
          }
          continue;
        }
        curScene.metaLines.push(trimmed);
        if (/戏眼|认知差/u.test(k)) curScene.eyeAndIrony = curScene.eyeAndIrony ? `${curScene.eyeAndIrony}；${v}` : v;
        else if (/必拍因果/u.test(k)) curScene.causalChain = curScene.causalChain ? `${curScene.causalChain}；${v}` : v;
        else if (/戏剧锚点/u.test(k)) curScene.dramaAnchors = curScene.dramaAnchors ? `${curScene.dramaAnchors}；${v}` : v;
        for (const tm of v.matchAll(DRAMA_TAG_RE)) {
          if (!curScene.tags.includes(tm[0])) curScene.tags.push(tm[0]);
        }
        continue;
      }

      const dm = classifyDanmakuBulletContent(inner);
      if (dm) {
        danmakuLayerLines.push(`[场 ${curScene.index}] ${inner}`);
        if (dm.kind === 'voiced') recordVoicedDanmaku(trimmed, dm.rawInner, dm.quotes, lineNo, curScene);
        else recordSilentDanmaku(trimmed, dm.rawInner, lineNo, curScene);
        continue;
      }

      curScene.metaLines.push(trimmed);
      continue;
    }

    if (!trimmed || /^-{3,}$/u.test(trimmed)) continue;

    curScene.bodyLines.push(trimmed);
    for (const tm of trimmed.matchAll(DRAMA_TAG_RE)) {
      if (!curScene.tags.includes(tm[0])) curScene.tags.push(tm[0]);
    }
    for (const sm of trimmed.matchAll(SILENT_ACTION_RE)) {
      if (sm[3] && /\d:\d\d|[0-9零〇一二三四五六七八九十百千万两半]\s*(?:毫秒|秒|分钟|(?:ms|s|sec(?:ond)?s?|min)(?![a-z]))/iu.test(sm[3].normalize('NFKC'))) continue;
      const a = Number(sm[1]);
      const b = sm[2] !== undefined ? Number(sm[2]) : a;
      const mid = Number(((a + b) / 2).toFixed(2));
      curScene.silentActionMarks.push({ lineNo, raw: sm[0], sec: mid, minSec: Math.min(a, b) });
      curScene.silentActionSec = Number((curScene.silentActionSec + mid).toFixed(2));
    }

    const timedAction = /^\*\*(?:\d+(?:\.\d+)?\s*[-–—~～]\s*\d+(?:\.\d+)?\s*(?:s|秒)|\d+:\d\d(?:\.\d+)?\s*[-–—~～]\s*\d+:\d\d(?:\.\d+)?)[。.:：]?\*\*\s*\[动作默演/u.test(trimmed);
    const inlineDm = trimmed.match(/\*\*[^*〔\n]{1,24}〔(?:有声|无声)弹幕[^〕\n]*〕\*\*.+$/u);
    const main = inlineDm ? trimmed.slice(0, inlineDm.index) : trimmed;
    const dialogue = timedAction ? main.match(/\*\*[^*〔\n]{1,24}〔[^〕\n]+〕\*\*.+$/u)?.[0] : main;
    const dlg = dialogue ? parseDialogueLine(dialogue) : null;
    const missingModeMatch = !dlg ? trimmed.match(MISSING_MODE_DLG_HEAD_RE) : null;
    const isPropTextLabel = missingModeMatch && PROP_TEXT_LABEL_RE.test(String(missingModeMatch[1] || '').trim());
    if (dlg && dlg.isFullwidth === false) {
      nonFullwidthHeadLines.push({ lineNo, sceneIndex: curScene.index, sceneId: curScene.sceneId, raw: trimmed });
    } else if (!timedAction && !dlg && (NON_FULLWIDTH_DLG_HEAD_RE.test(trimmed) || (missingModeMatch && !isPropTextLabel))) {
      const errItem = { lineNo, sceneIndex: curScene.index, sceneId: curScene.sceneId, raw: trimmed };
      nonFullwidthHeadLines.push(errItem);
      curScene.events.push({ kind: 'non_fullwidth_dialogue_head', lineNo, raw: trimmed });
      continue;
    }

    const embedded = inlineDm && parseDialogueLine(inlineDm[0]);
    const isPublic = dlg && isDanmakuSpeaker(dlg.speaker, dlg.mode, syncPolicy);
    for (const publicLine of [embedded, isPublic && dlg]) {
      if (publicLine?.spoken) {
        const dlg = publicLine;
        const intrPureChars = countPureSpokenChars(dlg.spoken);
        const intrForeign = effectiveForeignRe.test(`${dlg.speaker} ${dlg.mode} ${dlg.spoken}`);
        const intr = {
          lineNo,
          sceneIndex: curScene.index,
          sceneId: curScene.sceneId,
          speaker: dlg.speaker,
          mode: dlg.mode,
          spoken: dlg.spoken,
          pureChars: intrPureChars,
          isForeign: intrForeign,
        };
        danmakuIntrusionLines.push(intr);
        danmakuLayerLines.push(`[场 ${curScene.index} · ⚠️正场混入待迁弹幕 L${lineNo}] **${dlg.speaker}〔${dlg.mode}〕**「${dlg.spoken}」`);
        if (/^无声弹幕/u.test(dlg.mode)) recordSilentDanmaku(trimmed, dlg.spoken, lineNo, curScene);
        else recordVoicedDanmaku(trimmed, `${dlg.speaker}〔${dlg.mode}〕${dlg.spoken}`, [dlg.spoken], lineNo, curScene);
      }
    }
    if (isPublic || (embedded && !dlg)) continue;
    if (dlg && dlg.spoken) {
      dlgSeq += 1;
      const pureChars = countPureSpokenChars(dlg.spoken);
      const clauses = String(dlg.spoken || '')
        .split(/[，,。\.！!？?；;…—\-–]+/u)
        .map(seg => countPureSpokenChars(seg))
        .filter(n => n > 0);
      const maxClauseChars = clauses.length ? Math.max(...clauses) : pureChars;
      const category = classifyDialogueMode(dlg.speaker, dlg.mode, syncPolicy);
      const isOffScreen = category !== '画内开口';
      const maxBreath = isOffScreen ? speechPolicy.offCamMaxChars : speechPolicy.onCamMaxChars;
      const dlgRec = {
        id: `DLG${String(dlgSeq).padStart(2, '0')}`,
        lineNo,
        sceneIndex: curScene.index,
        sceneCode: curScene.sceneCode,
        sceneId: curScene.sceneId,
        scene: curScene.shortName,
        speaker: dlg.speaker,
        mode: dlg.mode,
        category,
        isOffScreen,
        spoken: dlg.spoken,
        text: dlg.spoken,
        pureChars,
        pureLen: pureChars,
        maxClauseChars,
        minSecNormal: Number((pureChars / speechPolicy.normalCps).toFixed(2)),
        minSecSlow: Number((pureChars / speechPolicy.slowCps).toFixed(2)),
        breathExceeded: maxClauseChars > maxBreath,
        breathLimit: maxBreath,
      };
      curScene.dialogues.push(dlgRec);
      dialogueLines.push(dlgRec);
      curScene.events.push({ kind: 'dialogue', lineNo, text: dlg.spoken, dlg: dlgRec });
    } else {
      curScene.events.push({ kind: 'action', lineNo, text: trimmed });
    }
  }

    if (scenes.length === 0 && allowHeaderlessSnippet && lf.trim()) {
      const wrapped = parseScreenplayMarkdown(`## 场 1 片段\n${lf}`, {
        syncPolicy,
        foreignDanmakuRe: effectiveForeignRe,
        allowHeaderlessSnippet: false,
      });
      return {
        ...wrapped,
        baseSha256,
        scenes: [],
      };
    }

  const totalDialogues = dialogueLines.length;
  const totalSpokenChars = dialogueLines.reduce((s, d) => s + d.pureChars, 0);
  const totalVoicedDanmakuChars = voicedDanmakuLines.reduce((s, d) => s + d.pureChars, 0);
  const totalSilentActionSec = Number(scenes.reduce((s, sc) => s + sc.silentActionSec, 0).toFixed(2));
  const totalMinSpeechSec = Number(dialogueLines.reduce((s, d) => s + d.minSecNormal, 0).toFixed(2));
  const onCamBreathExceededCount = dialogueLines.filter(d => !d.isOffScreen && d.breathExceeded).length;
  const offCamBreathExceededCount = dialogueLines.filter(d => d.isOffScreen && d.breathExceeded).length;
  const breathExceededCount = onCamBreathExceededCount + offCamBreathExceededCount;

  const estDanmakuSec = totalVoicedDanmakuChars > 0
    ? Number(((totalVoicedDanmakuChars / speechPolicy.normalCps) + voicedDanmakuLines.length * 0.25).toFixed(2))
    : 0;
  const netDanmakuAddSec = Number((estDanmakuSec * 0.65).toFixed(2));
  const [estMinSec, estMaxSec] = estimateDurationRange({
    minSpeechSec: totalMinSpeechSec,
    silentActionSec: totalSilentActionSec,
    dialogueCount: totalDialogues,
    extraMinSec: netDanmakuAddSec,
    extraMaxSec: estDanmakuSec,
    sceneCount: scenes.length,
  });

  return {
    title: title || '未命名分场剧本',
    baseSha256,
    speechPolicy,
    topNotes,
    preSceneLines,
    scenes,
    dialogueLines,
    voicedDanmakuLines,
    silentDanmakuLines,
    unclassifiedDanmakuLines,
    danmakuLayerLines,
    danmakuIntrusionLines,
    endStateLines,
    nonFullwidthHeadLines,
    totals: {
      sceneCount: scenes.length,
      dialogueCount: totalDialogues,
      spokenChars: totalSpokenChars,
      voicedDanmakuCount: voicedDanmakuLines.length,
      voicedDanmakuChars: totalVoicedDanmakuChars,
      silentDanmakuCount: silentDanmakuLines.length,
      spokenTotalChars: totalSpokenChars + totalVoicedDanmakuChars,
      silentActionSec: totalSilentActionSec,
      minSpeechSec: totalMinSpeechSec,
      estEpisodeSecRange: [estMinSec, estMaxSec],
      breathExceededCount,
      onCamBreathExceededCount,
      offCamBreathExceededCount,
    },
  };
}
