import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { imageHeader } from './图片头.mjs';
import { requestWebFrames } from './网页锁帧核验.mjs';
import { describeScope,handoffPath } from './分集批次.mjs';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { 文件摘要, 本地路径, 读取项目同步规则 } from './存储.mjs';
import { 读取静帧验收记录, 匹配静帧验收, 历史静帧核验, 读取图源限制, 停用图源原因 } from './美术取用.mjs';
import { 精确版本 } from './资产.mjs';
import { resolveMediaTools, imageTooLarge, imageReadiness, auditKeyframeImageGenNodes, buildProjectKfCatalog } from './制作送模四视图.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 格式化分段超限明细 } from './镜头正文.mjs';
import {
  detectShadowSettingFiles,
  evaluateStageAssetRules,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  naturalCompare,
  parseEpisodeNumber,
  validateStateLedgerSchema,
} from './连戏与批处理门禁.mjs';
import {
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';
import {
  canonicalizeVideoModelFamily,
  extractSegFromLabel,
  HAPPYWAN_MAX_DURATION_SEC,
  HAPPYWAN_MIN_DURATION_SEC,
  inspectToonflowNodeLifecycle,
  isHappyWanOiioiiPolicy,
  isNodeNonEmptyOrSubmitted,
  isOiioiiActiveTaskStatus,
  isOiioiiGeneratedEntry,
  isOiioiiPendingEntry,
  isOiioiiRetiredEmptyStatus,
  isOiioiiRetiredStatus,
  isPlaceholderOiioiiUri,
  loadAdoptedEpisodeManifests,
  planOmniBatch,
  MAX_SHOT_DURATION_SEC,
  MIN_SHOT_DURATION_SEC,
  orderIncomingEdges,
  resolveEpisodeShotVideoRoute,
  resolveOiioiiConfigModelFamily,
  resolveSourceOutput,
  routeVideoShotPlatform,
  runOiioii,
  SHORT_SHOT_THRESHOLD_SEC,
  verifyAdoptedShotsAgainstTargets,
  loadHeldDrafts, planRepairBatch, registeredTake,
} from './分集派生与核验.mjs';

export { canonicalizeVideoModelFamily, resolveOiioiiConfigModelFamily };

// === 提示词/画布/OiiOii 全量同步核验（原 verify_all_sync.mjs 合并） ===

/** 单节点参考音频（音色样音）总长上限，唯一真源：配置/提示词策略.json 「参考音频总长上限秒」。 */
export const MAX_REF_AUDIO_SECONDS = Number(DEFAULT_PROMPT_POLICY.参考音频总长上限秒) || 15.0;

export const PROMPT_LENGTH_LIMITS = Object.freeze({
  创作提醒线: DEFAULT_PROMPT_POLICY.创作提醒线 ?? 4000,
  目标长度上限: DEFAULT_PROMPT_POLICY.目标长度上限 ?? 4500,
  本地长度上限: DEFAULT_PROMPT_POLICY.本地长度上限 ?? 5000,
});

export function validatePromptLength(label, promptText, errors, warnings, limits = PROMPT_LENGTH_LIMITS, tips = null) {
  const text = String(promptText ?? '');
  if (!text.trim()) return;
  const report = 统计提示词分段预算(text, limits);
  const rawLen = report.长度.正文UTF16;
  const jsonLen = report.长度.JSON字段UTF16;
  const totalLen = Math.max(rawLen, jsonLen);
  const creationCap = limits.创作提醒线 ?? 4000;
  const targetCap = limits.目标长度上限 ?? 4500;
  if (report.状态 === 'blocked') {
    errors.push(格式化分段超限明细(report, label));
  } else if (totalLen > targetCap) {
    warnings.push(`${label} 提示词序列化长度 ${totalLen} 字符（正文 ${rawLen} 字 / JSON ${jsonLen} 字符）超出序列化目标上限 ${targetCap}（超出创作提醒线 ${creationCap} 字，硬阻断 ${report.长度.上限}）。`);
  } else if (rawLen > creationCap) {
    warnings.push(`${label} 提示词正文长度 ${rawLen} 字（JSON 序列化 ${jsonLen} 字符）超出创作提醒线 ${creationCap} 字。`);
  }
  if (Array.isArray(tips) && Array.isArray(report.优化建议) && report.优化建议.length) {
    for (const tip of report.优化建议) tips.push(`${label}: ${tip}`);
  }
}

function auditSyncPromptText(label, promptText, { effectiveMetaRe, errors, warnings, tips = null, zhLeakMsg = false }) {
  validatePromptLength(label, promptText, errors, warnings, PROMPT_LENGTH_LIMITS, tips);
  const fragHits = findFragmentRun(promptText);
  if (fragHits.length >= 3) {
    warnings.push(
      zhLeakMsg
        ? `${label} 动作段含 ${fragHits.length} 处 < 0.8s 碎秒拍: ${fragHits.join(',')}`
        : `${label}: 动作段含 ${fragHits.length} 处 < 0.8s 碎秒拍（建议按连贯动作合并）: ${fragHits.join(',')}`,
    );
  }
  const promptNoDlg = stripDialogueQuotes(promptText);
  if (effectiveMetaRe && effectiveMetaRe.test(promptNoDlg)) {
    const hits = promptNoDlg.match(new RegExp(effectiveMetaRe.source, 'gu')) || [];
    errors.push(
      zhLeakMsg
        ? `${label} 含泄露元词/否定词: ${[...new Set(hits)].join(',')}`
        : `${label}: leaked meta/negative terms in prompt: ${hits.join(',')}`,
    );
  }
  const hardTextHits = scanConcreteTextDeadlines(promptText);
  if (hardTextHits.length) {
    errors.push(`${label}${zhLeakMsg ? '' : ':'} 触犯极简真违法底线: ${[...new Set(hardTextHits)].join(',')}`);
  }
  const visualWarnHits = scanConcreteVisualDeadlines(promptNoDlg);
  if (visualWarnHits.length) {
    warnings.push(
      zhLeakMsg
        ? `${label} 含视频模型易拒审画面词（建议借位或改写）: ${visualWarnHits.join(',')}`
        : `${label}: 含视频模型易拒审画面词（建议借位或改写防送审失败）: ${visualWarnHits.join(',')}`,
    );
  }
}

const BUILTIN_LEAKED_META_WORDS = Object.freeze([
  '后期安全区', '后期贴图', '后期合成', '后期叠', '后期压字', '后期配音', '后期配乐', '后期剪辑', '剪辑拼接', '字幕安全区', 'UI安全区',
  '角标安全区', 'LIVE角标', '台标角标', '直播角标', '观众字幕', '弹幕空间', '衔接下一镜', '待切下一镜', '色彩校正', '畸变校正', '旧标题残留',
  '旧版提示词', '旧版设定', '参考样音', '音色样音', '台词复读', '不生字幕', '仅取音色', '左栏面特', '正侧背定体态', '确保字迹',
  '严禁生成', '严禁出现', '绝不生成', '切勿生成', '禁止生成', '防污染', '干净底图', '黑条边栏',
  '蜡像感', '塑料蜡像',
]);

const escapeRegexLiteral = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 通用泄露元词表唯一真源：配置/提示词策略.json 「通用泄露元词表」；缺失时回退内置表。 */
export const LEAKED_META_WORDS = Object.freeze(
  (Array.isArray(DEFAULT_PROMPT_POLICY.通用泄露元词表) && DEFAULT_PROMPT_POLICY.通用泄露元词表.length
    ? DEFAULT_PROMPT_POLICY.通用泄露元词表
    : BUILTIN_LEAKED_META_WORDS).map(s => String(s).trim()).filter(Boolean),
);

// 结构型元词（含上下文判定）：仅拦截明确后期/模型工程指令、跨镜备注与否定式动作口语，不误伤末世“临时安全区”、悬疑“漆黑屏幕无任何文字”或科幻“无边框玻璃”。
const STRUCTURAL_LEAKED_META_SOURCE = String.raw`2D\s*飘字|(?:字幕|UI|角标|画幅|后期)安全区|(?:衔接|待切|硬切)下一镜|(?:弹幕|后期|剪辑)空间|给后期.{0,12}(?:配乐|弹幕|音效|贴片)|根本不(?:踹|停|跑|切|动|眨|睁|笑|哭|爬)|(?:严禁|禁止|切勿|绝不)(?:穿模|变形|崩坏|崩脸|多手|多指|乱切|切镜|叠字|字幕|水印|角标|UI|贴图)|无任何(?:字幕|水印|角标|台标|UI|贴片|画外)|不生成(?:字幕|文字|UI|角标|音效|BGM)|\d+(?:\.\d+)?\s*(?:s|秒)[\s，,：:|｜]*接触释放|(?:[【\[（(]\s*(?:[^】\]）)\r\n]{0,16}[|｜\s·\-—])?(?:空当|强调|接触释放)\s*[】\]）)]|[|｜]\s*(?:空当|强调|接触释放)(?:\s*[|｜:：—\-】\]）)\r\n]|$)|(?:^|[\r\n;；。\s【\[（(]|(?:\d+|[①②③④⑤⑥⑦])[.)、．\s]*)(?:\*{1,2})?(?:空当|强调|接触释放)(?:\*{1,2})?\s*[:：|｜])`;

export const DEFAULT_LEAKED_META_RE = new RegExp(
  `${LEAKED_META_WORDS.map(escapeRegexLiteral).join('|')}|${STRUCTURAL_LEAKED_META_SOURCE}`,
  'u',
);

const FRAGMENT_RANGE_SOURCE = typeof DEFAULT_PROMPT_POLICY.碎秒表正则 === 'string' && DEFAULT_PROMPT_POLICY.碎秒表正则
  ? DEFAULT_PROMPT_POLICY.碎秒表正则
  : String.raw`(\d+(?:\.\d+)?)\s*[–—~～\-]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)`;
const FRAGMENT_MIN_SPAN = Number(DEFAULT_PROMPT_POLICY.碎秒最小跨度秒) || 0.8;

function extractVisualActionBody(text) {
  const src = String(text ?? '');
  // 若提示词按【时间线与动作】【摄影机】【声音】分节，仅扫描动作节拍区，避免把【声音】里的 0.6s 拟音/收尾音效误判成碎动作
  const actionBlock = src.match(/【(?:时间线与动作|动作与时间线|分秒动作|画面与动作)】([\s\S]*?)(?=\n\s*【|$)/u);
  if (actionBlock) return actionBlock[1];
  return src.replace(/【(?:声音|配音|音效|摄影机|机位|运镜|光线与风格|终止状态|画面边界|参考资产)】[\s\S]*?(?=\n\s*【|$)/gu, '\n');
}

/**
 * 找出提示词动作段中跨度 < 最小跨度（默认 0.8s）的按秒碎时间段（如 `0–0.4s`）。
 * 自动跳过【声音】/【摄影机】段落与对话引号，避免误伤正常拟音与首尾切点。
 */
export function findFragmentSecondRanges(text, { source = FRAGMENT_RANGE_SOURCE, minSpan = FRAGMENT_MIN_SPAN, consecutive = false } = {}) {
  const seen = new Set();
  const hits = [];
  let previousEnd;
  const cleaned = stripDialogueQuotes(extractVisualActionBody(text))
    .replace(/(?:持续|定格|维持|悬停|停留|微顿|停顿|喘息|屏息|凝滞|静默|留白|约|大约|精剪取|裁取|截取)\s*\d+(?:\.\d+)?\s*[–—~～\-]\s*\d+(?:\.\d+)?\s*(?:s|秒)/gu, ' ');
  const re = new RegExp(source, 'gu');
  for (const m of cleaned.matchAll(re)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (consecutive && previousEnd !== start) {
      if (hits.length >= 3) return hits;
      hits.length = 0;
      seen.clear();
    }
    previousEnd = undefined;
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && Math.round((end - start) * 1000) / 1000 < minSpan) {
      previousEnd = end;
      const hit = m[0].trim();
      if (!seen.has(hit)) {
        seen.add(hit);
        hits.push(hit);
      }
    }
  }
  return consecutive && hits.length < 3 ? [] : hits;
}

export function findFragmentRun(text) {
  return findFragmentSecondRanges(text, { consecutive: true });
}

export const DEFAULT_EPISODE_CANVAS_RE = /^(?!00(?:\s|_|\||｜|$|首屏|预览)|99(?:\s|_|\||｜|$)(?!.*(?:第\s*\d+\s*集|EP\s*\d+)))(?!.*(?:出图台|资产台|定妆|补图|关键帧|固定资产|正剧场景|四视图|审看[｜|]|母版[｜|]|预览\.json))(?:0*[1-9]\d*[A-Z]?[\s_｜|-]+|.*制作[｜|].*(?:正剧|预告|先导|番外|试播|第\s*\d+\s*集|EP\s*\d+)).*\.json$/iu;

const ARCHIVED_CANVAS_STATUS_RE = /^(?:archived|published|completed|retired|已归档|已发布|已完结|已退役)$/iu;

export function isArchivedCanvas(fileName, canvasObj = null) {
  const rel = String(fileName || '').replace(/\\/g, '/');
  if (/(?:^|\/)(?:已完结画布|历史归档|归档|旧版|退役)\//u.test(rel)) return true;
  if (!canvasObj || typeof canvasObj !== 'object') return false;
  if (canvasObj.archived === true) return true;
  const status = String(canvasObj.releaseStatus ?? canvasObj.publishStatus ?? canvasObj.status ?? '').trim();
  return Boolean(status && ARCHIVED_CANVAS_STATUS_RE.test(status));
}

export function isEpisodeOrActiveVideoCanvas(fileName, canvasObj = null, episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE) {
  const rel = String(fileName || '').replace(/\\/g, '/');
  const base = path.posix.basename(rel);
  if (!/\.json$/iu.test(base)) return false;
  if (isArchivedCanvas(rel, canvasObj)) return false;
  if (/^00(?:\s|_|\||｜|$|首屏|预览)/iu.test(base)) return false;
  const is99Overview = /^99(?:\s|_|\||｜|$)/iu.test(base) && !/(?:第\s*\d+\s*集|EP\s*\d+)/iu.test(base);
  if (is99Overview) return false;
  if (episodeCanvasRegex && episodeCanvasRegex.test(base)) return true;
  return Array.isArray(canvasObj?.nodes) && canvasObj.nodes.some(n => n?.type === 'remote-videoGenerationNode');
}

export function buildLeakedMetaRegex(baseRegex = DEFAULT_LEAKED_META_RE, extraPatterns = []) {
  const extras = (extraPatterns || []).map(s => String(s || '').trim()).filter(Boolean);
  if (!baseRegex) {
    if (!extras.length) return null;
    const escaped = extras.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    return new RegExp(escaped, 'u');
  }
  if (!extras.length) return baseRegex;
  const escaped = extras.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return new RegExp(`${baseRegex.source}|${escaped}`, baseRegex.flags.includes('u') ? baseRegex.flags : `${baseRegex.flags}u`);
}

export function isClear4ViewPath(filePath, patterns = DEFAULT_CLEAR_4VIEW_PATTERNS) {
  const s = String(filePath || '').replace(/\\/g, '/');
  if (!s) return false;
  const base = path.posix.basename(s);
  // ① 任何目录下文件名含“清晰四视图”且不含“送模四视图”的未裁母版必拦
  if (base.includes('清晰四视图') && !base.includes('送模四视图')) return true;
  // ② 合规“*_送模四视图”及拆出的四栏单图后缀不限目录名一律放行
  if (/_?送模四视图(?:[_.-][a-z0-9]+)?\.(?:png|jpe?g|webp)$/iu.test(base)) return false;
  if (/_(?:脸部特写|正面全身|侧面全身|背面全身|face|front|side|back)(?:_面部模糊|_无五官(?:素面)?|_无脸(?:素面)?)?(?:_扩边送模|_中性灰送模)?\.(?:png|jpe?g|webp)$/iu.test(base)) {
    return false;
  }
  // ③ 其余按项目 clear4ViewPatterns 匹配
  return (patterns || []).some(p => {
    if (!p) return false;
    const np = String(p).replace(/\\/g, '/');
    return np.includes('/') ? s.includes(np) : base.includes(np);
  });
}

export function stripDialogueQuotes(text) {
  return String(text ?? '').replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』/gu, '');
}

export function validateModelResolution(label, modelId, rawResolution) {
  const res = String(rawResolution || '').trim();
  if (/^480p$/i.test(res)) {
    return `${label}: resolution=${res} is forbidden (480p draft renders are banned; use 1080p or approved 720p).`;
  }
  if (/magi[-_]?2/i.test(String(modelId || '')) && res && !/^1080p$/i.test(res)) {
    return `${label}: Magi-2 must use 1080p (got resolution=${res}).`;
  }
  if (/happywan|\bwan\b/i.test(String(modelId || '')) && res && !/^(1080p|720p)$/i.test(res)) {
    return `${label}: HappyWan must use 1080p or 720p (got resolution=${res}).`;
  }
  return null;
}

export const DEFAULT_CLEAR_4VIEW_PATTERNS = [];

export const DEFAULT_BANNED_HUD_BASENAMES = [];

export const DEFAULT_SINGLE_CARD_BASENAMES = [];

export const DEFAULT_UI_MASTER_BASENAME = '';

/** Compute normalized SHA-256 hex digest for prompts (CRLF -> LF, trimmed). */
export function sha256Text(text) {
  return createHash('sha256').update(String(text ?? '').replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex');
}

/** Pure-JS WAV PCM duration parser (zero external ffprobe dependency). */
export function wavDurationSeconds(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Unsupported audio format (expected WAV RIFF header): ${filePath}`);
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ' && size >= 16) byteRate = buf.readUInt32LE(offset + 16);
    if (id === 'data') {
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!byteRate) throw new Error(`Missing fmt byteRate in WAV: ${filePath}`);
  return dataSize / byteRate;
}

/** Compile `@图片k` / `@音频m` / `@视频n` tags into OiiOii remote `[Image:...]` / `[Audio:...]` canonical form. */
export function compileOiiOiiPromptTags(prompt, refUris = []) {
  const imgs = [];
  const auds = [];
  const vids = [];
  for (const rawUri of refUris) {
    const uri = String(rawUri || '');
    if (uri.startsWith('hogi://image/')) imgs.push(`[Image:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://audio/')) auds.push(`[Audio:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://video/')) vids.push(`[Video:${uri.slice('hogi://'.length)}]`);
  }
  return String(prompt ?? '')
    .replace(/@图片(\d+)/gu, (_, n) => imgs[Number(n) - 1] ?? `@图片${n}`)
    .replace(/@音频(\d+)/gu, (_, n) => auds[Number(n) - 1] ?? `@音频${n}`)
    .replace(/@视频(\d+)/gu, (_, n) => vids[Number(n) - 1] ?? `@视频${n}`);
}

function promptTextFromModel(promptModel) {
  if (!Array.isArray(promptModel)) return '';
  return promptModel.map(row => (Array.isArray(row) ? row.map(x => x?.text ?? '').join('') : '')).join('\n');
}

function parseJsonArraySafe(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function groupUrisByMediaType(uris = []) {
  const imgs = [];
  const auds = [];
  const vids = [];
  const others = [];
  for (const u of uris) {
    const s = String(u || '');
    if (s.startsWith('hogi://image/')) imgs.push(s);
    else if (s.startsWith('hogi://audio/')) auds.push(s);
    else if (s.startsWith('hogi://video/')) vids.push(s);
    else others.push(s);
  }
  return [...imgs, ...auds, ...vids, ...others];
}

function findMatchingRefOrder(expectedUris, actualUris) {
  return JSON.stringify(expectedUris) === JSON.stringify(actualUris);
}

export function discoverToonflowCanvasRelPaths(toonsDir) {
  const results = [];
  const skipDirRe = /^(?:assets|已完结画布|OiiOii.*|Magi.*|\.git|node_modules|历史归档|归档|备份|\.pipeline-cache)$/iu;
  function walk(absDir, relPrefix) {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (skipDirRe.test(ent.name)) continue;
        walk(path.join(absDir, ent.name), relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
      } else if (ent.isFile() && ent.name.endsWith('.json') && ent.name !== 'draft_content.json') {
        results.push(relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
      }
    }
  }
  walk(toonsDir, '');
  return results.sort(naturalCompare);
}

/** Check local Toonflow JSON canvases for broken links, active tasks, {{ref}} ordering, audio duration, and prompt hash sync. */
export function checkToonflowCanvases({
  toonsDir,
  canvasFiles = null,
  clear4ViewPatterns = DEFAULT_CLEAR_4VIEW_PATTERNS,
  bannedHudBasenames = DEFAULT_BANNED_HUD_BASENAMES,
  bannedHudUriPatterns = [],
  leakedMetaRegex = DEFAULT_LEAKED_META_RE,
  extraLeakedMetaPatterns = [],
  class1ExemptTerms = [],
  stageAssetRules = [],
  flashbackShots = null,
  maxAudioSeconds = MAX_REF_AUDIO_SECONDS,
  episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE,
  expectedVgSpecs = null,
  ignoreMissingMediaFiles = new Set(),
  durationReader = wavDurationSeconds,
} = {}) {
  const effectiveMetaRegex = buildLeakedMetaRegex(leakedMetaRegex, extraLeakedMetaPatterns);
  const bannedHudUriRegex = Array.isArray(bannedHudUriPatterns) && bannedHudUriPatterns.length > 0
    ? buildLeakedMetaRegex(null, bannedHudUriPatterns)
    : null;
  const bannedHudBaseSet = new Set((bannedHudBasenames || []).map(b => String(b).trim()).filter(Boolean));
  const ignoredFiles = ignoreMissingMediaFiles instanceof Set
    ? ignoreMissingMediaFiles
    : new Set(ignoreMissingMediaFiles || []);
  const errors = [];
  const warnings = [];
  const tips = [];
  const passes = [];
  const vgDetails = [];

  if (!toonsDir || !fs.existsSync(toonsDir)) {
    errors.push(`Missing Toonflow workspace directory: ${toonsDir}`);
    return { ok: false, errors, warnings, tips, passes, vgDetails };
  }

  const autoDiscovered = !canvasFiles;
  const files = canvasFiles || discoverToonflowCanvasRelPaths(toonsDir);
  let scannedCanvasCount = 0;
  let brokenMedia = 0;
  let brokenText = 0;
  let brokenEdges = 0;
  let activeTasks = 0;
  let clear4vCount = 0;

  for (const jf of files) {
    const absCanvas = path.join(toonsDir, jf);
    let cv;
    try {
      cv = JSON.parse(fs.readFileSync(absCanvas, 'utf8'));
    } catch (err) {
      errors.push(`${jf}: invalid canvas JSON (${err.message})`);
      continue;
    }
    if (autoDiscovered && cv?.toonflowCanvas !== true && !Array.isArray(cv?.nodes)) continue;
    scannedCanvasCount++;
    const nodeMap = new Map((cv.nodes || []).map(n => [n.id, n]));
    const isEpCanvas = isEpisodeOrActiveVideoCanvas(jf, cv, episodeCanvasRegex);
    const skipMediaCheck = ignoredFiles.has(jf) || ignoredFiles.has(path.posix.basename(String(jf).replace(/\\/g, '/')));

    for (const n of cv.nodes || []) {
      const nodeLife = inspectToonflowNodeLifecycle(n);
      if (isEpCanvas && nodeLife.inFlight) {
        activeTasks++;
        errors.push(`${jf} node ${n.id} has active mediaTask: ${nodeLife.rawStatus}`);
      }
      if (!skipMediaCheck) {
        for (const k of ['image', 'video', 'audio']) {
          const u = n.data?.outputs?.[k]?.value?.url;
          if (u && !/^https?:|^hogi:/i.test(u)) {
            const abs = path.isAbsolute(u) ? u : path.join(toonsDir, u);
            if (!fs.existsSync(abs)) {
              brokenMedia++;
              errors.push(`${jf} node ${n.id} (${n.data?.label || ''}) missing ${k}: ${u}`);
            }
            if (isEpCanvas && k === 'image' && isClear4ViewPath(u, clear4ViewPatterns)) {
              clear4vCount++;
              errors.push(`${jf} node ${n.id} still uses clear 4-view: ${u}`);
            }
          }
        }
      }
      if (n.data?.textPath) {
        const absText = path.join(toonsDir, n.data.textPath);
        if (!fs.existsSync(absText)) {
          brokenText++;
          errors.push(`${jf} node ${n.id} missing textPath: ${n.data.textPath}`);
        }
      }

      if (isEpCanvas && n.type === 'remote-videoGenerationNode') {
        const label = String(n.data?.label || n.id);
        const seg = extractSegFromLabel(label);
        const dur = Number(n.data?.duration);
        const prompt = String(n.data?.prompt || '');
        const promptHash = sha256Text(prompt);
        let audSum = 0;
        let imageBytes = 0;
        const refFiles = [];
        let edgeError = null;
        try {
          const ordered = orderIncomingEdges(n, cv.edges || []);
          for (const edge of ordered) {
            const src = nodeMap.get(edge.source);
            const slot = resolveSourceOutput(src, edge, label);
            if (slot.mediaType !== 'text') {
              const pendingImage = slot.mediaType === 'image' && !nodeLife.hasGenerated;
              const abs = pendingImage ? submissionImagePath(toonsDir, slot.rel) : path.resolve(toonsDir, slot.rel);
              if (!fs.existsSync(abs)) {
                throw new Error(`Missing source file: ${slot.rel}`);
              }
              refFiles.push({ mediaType: slot.mediaType, rel: slot.rel });
              if (pendingImage) {
                const image = checkSubmissionImage(errors, `${jf} ${seg} ${slot.rel}`, abs, src.data?.outputs?.image?.value?.mimeType);
                if (image) imageBytes += image.data.byteLength;
              }
              if (slot.mediaType === 'audio') {
                audSum += durationReader(abs);
              }
            }
          }
          const refNums = [...new Set([...prompt.matchAll(/\{\{\s*ref\s+(\d+)\s*\}\}/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
          const expectedNums = Array.from({ length: ordered.length }, (_, i) => i + 1);
          if (JSON.stringify(refNums) !== JSON.stringify(expectedNums)) {
            edgeError = `${jf} ${seg}: {{ref k}} slots ${JSON.stringify(refNums)} != incoming edges ${JSON.stringify(expectedNums)}`;
          }
        } catch (err) {
          edgeError = `${jf} ${seg}: ${err.message}`;
        }
        if (edgeError) errors.push(edgeError);
        if (audSum > maxAudioSeconds) {
          errors.push(`${jf} ${seg} audioSum ${audSum.toFixed(3)}s > ${maxAudioSeconds}s`);
        }
        if (Array.isArray(n.data?.promptModel)) {
          const hasCustom = n.data.promptModel.some(row => Array.isArray(row) && row.some(piece => piece?.type === 'Custom'));
          if (!hasCustom && promptTextFromModel(n.data.promptModel) !== prompt) {
            errors.push(`${jf} ${seg} promptModel out of sync with prompt`);
          }
        }
        const promptNoDlg = stripDialogueQuotes(prompt);
        if (effectiveMetaRegex && effectiveMetaRegex.test(promptNoDlg)) {
          const hits = promptNoDlg.match(new RegExp(effectiveMetaRegex.source, 'gu')) || [];
          errors.push(`${jf} ${seg} leaked meta/negative terms: ${hits.join(',')}`);
        }
        const canvasEpNum = parseEpisodeNumber(seg) ?? parseEpisodeNumber(label) ?? parseEpisodeNumber(jf);
        const shotMeta = extractShotStageMetadata({ seg, title: label, prompt, data: n.data, canvasFile: jf });
        const shotCtx = {
          epNum: shotMeta.epNum ?? canvasEpNum,
          minCh: shotMeta.minCh,
          maxCh: shotMeta.maxCh,
          adoptedVersion: shotMeta.adoptedVersion,
          adoptedAssets: shotMeta.adoptedAssets,
          isFlashbackShot: shotMeta.isFlashbackShot,
        };
        for (const rf of refFiles) {
          if (rf.mediaType !== 'image') continue;
          const rfBase = path.posix.basename(String(rf.rel || '').replace(/\\/g, '/'));
          if (bannedHudBaseSet.has(rfBase) || (bannedHudUriRegex && bannedHudUriRegex.test(String(rf.rel || '')))) {
            errors.push(`${jf} ${seg} [禁用公播HUD底图拦截]: 误绑「${rfBase}」（公播 HUD 顶栏归后期 OpenFilm 叠层，严禁绑入视频生成节点）`);
          }
          if (isHeadlessMannequinAsset(rf.rel)) {
            errors.push(`${jf} ${seg} [无头服装人台禁送模拦截]: 误绑「${path.posix.basename(rf.rel)}」（无头人台仅供静态换装，严禁送视频模型）`);
          }
          if (Array.isArray(stageAssetRules) && stageAssetRules.length > 0) {
            const vios = evaluateStageAssetRules(rf.rel, shotCtx, stageAssetRules, {
              seg,
              isFlashbackShot: shotMeta.isFlashbackShot,
              flashbackShots,
            });
            for (const v of vios) {
              errors.push(`${jf} ${seg} [阶段资产穿帮拦截] (${v.currentContext}): 误绑「${path.posix.basename(rf.rel)}」（${v.reason}）`);
            }
          }
        }
        const scopedSpecKey = canvasEpNum !== null ? `ep${canvasEpNum}::${seg}` : seg;
        const spec = expectedVgSpecs?.[scopedSpecKey] ?? expectedVgSpecs?.[seg];
        if (spec) {
          if (spec.duration !== undefined && dur !== Number(spec.duration)) {
            errors.push(`${jf} ${seg} duration=${dur} != expected ${spec.duration}`);
          }
          if (spec.promptHash && promptHash !== spec.promptHash) {
            errors.push(`${jf} ${seg} promptHash=${promptHash.slice(0, 12)} != expected ${spec.promptHash.slice(0, 12)}`);
          }
          if (Array.isArray(spec.refPaths)) {
            const actualRels = refFiles.map(r => r.rel);
            if (JSON.stringify(actualRels) !== JSON.stringify(spec.refPaths)) {
              errors.push(`${jf} ${seg} refPaths mismatch`);
            }
          }
        }
        const rawResolution = String(n.data?.resolution || '').trim();
        const hasGenerated = nodeLife.hasGenerated;
        let modelTuple = n.data?.model;
        if (typeof modelTuple === 'string') {
          try { modelTuple = JSON.parse(modelTuple); } catch { /* keep string */ }
        }
        const modelId = Array.isArray(modelTuple) ? (modelTuple[1] || modelTuple[0]) : modelTuple;
        if (!hasGenerated) {
          const batchError = imageBatchError(modelTuple, imageBytes);
          if (batchError) errors.push(`${jf} ${seg} ${batchError}`);
          const resErr = validateModelResolution(`${jf} ${seg}`, modelId, rawResolution);
          if (resErr) errors.push(resErr);
          validatePromptLength(`${jf} ${seg}`, prompt, errors, warnings, { ...PROMPT_LENGTH_LIMITS, durationSec: dur }, tips);
          const fragHits = findFragmentRun(prompt);
          if (fragHits.length >= 3) {
            warnings.push(`${jf} ${seg} 动作段含 ${fragHits.length} 处 < 0.8s 碎秒拍（建议按连贯动作合并）: ${fragHits.join(',')}`);
          }
          const hardTextHits = scanConcreteTextDeadlines(prompt);
          if (hardTextHits.length) {
            errors.push(`${jf} ${seg} 触犯极简真违法底线: ${[...new Set(hardTextHits)].join(',')}`);
          }
          const visualWarnHits = scanConcreteVisualDeadlines(promptNoDlg);
          if (visualWarnHits.length) {
            warnings.push(`${jf} ${seg} 含视频模型易拒审画面词（建议借位或改写防送审失败）: ${visualWarnHits.join(',')}`);
          }
        }
        const allowShortInToonflow = Boolean(n.data?.allowShortSeedance || n.data?.allowShortInToonflow);
        vgDetails.push({
          canvas: jf,
          nodeId: n.id,
          seg,
          epNum: canvasEpNum,
          duration: dur,
          ratio: n.data?.ratio ? String(n.data.ratio).trim() : null,
          modelId: modelId ? String(modelId) : null,
          allowShortInToonflow,
          resolution: rawResolution || null,
          targetChannel: n.data?.targetChannel || null,
          hasGenerated,
          promptHash,
          refCount: refFiles.length,
          refPaths: refFiles.map(r => String(r.rel || '').replace(/\\/g, '/')),
          audioSumSeconds: Number(audSum.toFixed(3)),
        });
      }
    }

    for (const e of cv.edges || []) {
      if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) {
        brokenEdges++;
        errors.push(`${jf} broken edge ${e.id}: ${e.source} -> ${e.target}`);
      }
    }
  }

  if (brokenMedia === 0 && brokenText === 0 && brokenEdges === 0 && activeTasks === 0 && clear4vCount === 0) {
    passes.push(`Scanned ${scannedCanvasCount} Toonflow canvas(es): 0 broken media, 0 broken text, 0 broken edges, 0 active tasks.`);
  }
  return { ok: errors.length === 0, errors, warnings, tips, passes, vgDetails };
}

/** Verify OiiOii manifests, upload cache, checklist Markdown, and remote workspace nodes (duration, prompt hash, ref IDs). */
export function checkOiioiiManifestAndRemote({
  toonsDir,
  draftsResult,
  composition,
  uploadCache = {},
  uploadSha256 = {},
  checklistMarkdown = null,
  liveAssets = null,
  knownWorkspaceAssetIds = null,
  labelPrefix = '',
  balancePoints = null,
  expectedBalance = null,
  maxAudioSeconds = 15.0,
  leakedMetaRegex = DEFAULT_LEAKED_META_RE,
  extraLeakedMetaPatterns = [],
  class1ExemptTerms = [],
  clear4ViewPatterns = DEFAULT_CLEAR_4VIEW_PATTERNS,
  bannedHudBasenames = DEFAULT_BANNED_HUD_BASENAMES,
  bannedHudUriPatterns = [],
  singleCardBasenames = DEFAULT_SINGLE_CARD_BASENAMES,
  uiMasterBasename = DEFAULT_UI_MASTER_BASENAME,
  stageAssetRules = [],
  flashbackShots = null,
  durationReader = wavDurationSeconds,
  offline = undefined,
  requireLiveRemote = false,
  remoteCheckAlreadyBlocked = false,
  syncPolicy = {},
} = {}) {
  const effectiveOffline = offline !== undefined ? Boolean(offline) : (!requireLiveRemote && liveAssets == null);
  const effectiveMetaRegex = buildLeakedMetaRegex(leakedMetaRegex, extraLeakedMetaPatterns);
  const bannedHudUriRegex = Array.isArray(bannedHudUriPatterns) && bannedHudUriPatterns.length > 0
    ? buildLeakedMetaRegex(null, bannedHudUriPatterns)
    : null;
  const pfx = labelPrefix ? `${labelPrefix}` : '';
  const fmtSeg = seg => `${pfx}${seg}`;
  const errors = [];
  const warnings = [];
  const passes = [];
  const segDetails = [];

  if (!draftsResult || !Array.isArray(draftsResult.mapping)) {
    errors.push(`${pfx}Missing oiioii_drafts_result.json mapping.`);
    return { ok: false, errors, warnings, passes, segDetails };
  }

  for (let idx = 0; idx < draftsResult.mapping.length; idx++) {
    const entry = draftsResult.mapping[idx];
    if (!entry || typeof entry !== 'object') {
      errors.push(`${pfx}oiioii_drafts_result.json mapping[${idx}] is not an object.`);
      continue;
    }
    const segStr = String(entry.seg || '').trim();
    const label = fmtSeg(segStr || entry.client_id || `mapping[${idx}]`);
    const isRetired = isOiioiiRetiredStatus(entry.status);
    if (!segStr) {
      errors.push(`${label}: oiioii_drafts_result.json entry missing required "seg".`);
    }
    if (!isRetired && !String(entry.client_id || '').trim()) {
      errors.push(`${label}: oiioii_drafts_result.json entry missing required "client_id".`);
    }
    if (!String(entry.status || '').trim()) {
      errors.push(`${label}: oiioii_drafts_result.json entry missing required "status".`);
    }
    if (!isRetired) {
      const d = Number(entry.duration);
      const compNodeForDur = Array.isArray(composition?.nodes)
        ? composition.nodes.find(n => n?.client_id && n.client_id === entry.client_id)
        : null;
      const compModelFamily = compNodeForDur?.generation_config
        ? resolveOiioiiConfigModelFamily(compNodeForDur.generation_config.mcp_method_name, compNodeForDur.generation_config.model_version)
        : '';
      const isHwEntry = /^happywan/iu.test(canonicalizeVideoModelFamily(entry.model || entry.model_name || entry.model_id))
        || /^happywan/iu.test(compModelFamily)
        || [90, 91].includes(Number(entry.model_id))
        || (!entry.model && !entry.model_name && !entry.model_id && !compModelFamily && isHappyWanOiioiiPolicy(syncPolicy || {}, entry.title));
      const minAllowed = isHwEntry ? HAPPYWAN_MIN_DURATION_SEC : MIN_SHOT_DURATION_SEC;
      const maxAllowed = isHwEntry ? HAPPYWAN_MAX_DURATION_SEC : MAX_SHOT_DURATION_SEC;
      if (!Number.isFinite(d) || d < minAllowed || d > maxAllowed) {
        errors.push(`${label}: OiiOii node duration=${entry.duration}s out of supported range [${minAllowed}, ${maxAllowed}]s.`);
      } else if (isOiioiiPendingEntry(entry) && !isHwEntry && routeVideoShotPlatform({ duration: d, enableOiioii: true }) !== 'oiioii') {
        errors.push(`${label}: OiiOii pending node duration=${d}s >= ${SHORT_SHOT_THRESHOLD_SEC}s (>=${SHORT_SHOT_THRESHOLD_SEC}s long clips must be routed to Toonflow, not OiiOii)`);
      }
    }
  }

  if (!composition || !Array.isArray(composition.nodes)) {
    errors.push(`${pfx}Missing oiioii_composition.json nodes.`);
    return { ok: false, errors, warnings, passes, segDetails };
  }

  if (expectedBalance !== null && balancePoints !== null && balancePoints !== expectedBalance) {
    errors.push(`${pfx}OiiOii balance changed: expected ${expectedBalance}, got ${balancePoints}`);
  }

  const compByClient = new Map(composition.nodes.map(n => [n.client_id, n]));
  const liveById = liveAssets ? new Map(liveAssets.map(a => [a.assetId || a.id, a])) : null;
  if (liveById && (liveById.size!==liveAssets.length || [...liveById.keys()].some(id=>!id)))
    errors.push(pfx+'云端节点标识缺失或重复，不能以最后一条认定空稿');
  const normMd = typeof checklistMarkdown === 'string' ? checklistMarkdown.replace(/\r\n/g, '\n') : null;
  const mdByAssetId = new Map();
  if (normMd !== null) {
    for (const sec of normMd.split(/\n(?=### )/u).filter(s => s.startsWith('### '))) {
      const mAsset = sec.match(/\*\*OiiOii Asset ID\*\*[：:]\s*`([A-Za-z0-9_-]+)`/u);
      if (!mAsset) continue;
      const head = sec.split('\n')[0];
      const mDur = head.match(/[（(](\d+)s/u);
      const uris = [...sec.matchAll(/`(hogi:\/\/(?:image|audio|video)\/[^`]+)`/gu)].map(m => m[1]);
      const mCode = sec.match(/```text\n([\s\S]*?)\n```/u);
      mdByAssetId.set(mAsset[1], {
        duration: mDur ? Number(mDur[1]) : null,
        uris,
        promptHash: mCode ? sha256Text(mCode[1]) : null,
      });
    }
  }

  const clearUris = new Set();
  const bannedHudUris = new Set();
  const singleCardUris = new Set();
  let uiMasterUri = null;
  for (const [rel, uri] of Object.entries(uploadCache || {})) {
    if (isClear4ViewPath(rel, clear4ViewPatterns)) clearUris.add(uri);
    const base = path.basename(rel);
    if ((bannedHudBasenames || []).includes(base)) bannedHudUris.add(uri);
    if ((singleCardBasenames || []).includes(base)) singleCardUris.add(uri);
    if (uiMasterBasename && base === uiMasterBasename) uiMasterUri = uri;
  }

  let maxAudSum = 0;
  let maxAudSeg = '';
  let pendingChecked = 0;

  for (const entry of draftsResult.mapping) {
    if (!entry || typeof entry !== 'object') continue;
    const segLabel = fmtSeg(String(entry.seg || '').trim() || entry.client_id || 'unknown_seg');
    const compNode = entry.client_id ? compByClient.get(entry.client_id) : null;
    const live = liveById ? liveById.get(entry.oiioiiAssetId) : null;

    if (isOiioiiRetiredEmptyStatus(entry.status)) {
      const retiredPrompt = entry.routingRetired && String(live?.metadata?.['agentGen.prompt'] || '').trim();
      const changed=live && (live.status!=='empty' || live.uri || isNodeNonEmptyOrSubmitted(live).nonEmpty);
      if (changed) {
        errors.push(`Retired empty node ${segLabel} (${entry.oiioiiAssetId}) unexpectedly changed: status=${live.status}`);
      }
      if (retiredPrompt) {
        errors.push(`改派前的 OiiOii 空草稿 ${segLabel} (${entry.oiioiiAssetId}) 仍有提示词，请先清理旧草稿再手点。`);
      }
      segDetails.push({
        seg: segLabel,
        assetId: entry.oiioiiAssetId,
        status: entry.status,
        duration: entry.duration,
        refUrisCount: (entry.refUris || []).length,
        matched: !changed && !retiredPrompt,
      });
      continue;
    }

    if (isOiioiiRetiredStatus(entry.status)) {
      let segMatched = true;
      if (liveById && live && entry.remoteVideoUri && live.uri !== entry.remoteVideoUri) {
        errors.push(`Protected retired node ${segLabel} remote URI changed: ${live.uri} != ${entry.remoteVideoUri}`);
        segMatched = false;
      }
      segDetails.push({
        seg: segLabel,
        assetId: entry.oiioiiAssetId,
        status: entry.status,
        duration: entry.duration,
        promptHash: compNode?.prompt ? sha256Text(compileOiiOiiPromptTags(compNode.prompt, entry.refUris || [])) : null,
        refUrisCount: (entry.refUris || []).length,
        matched: segMatched,
      });
      continue;
    }

    if (!compNode) {
      errors.push(`${pfx}oiioii_composition.json missing node for ${entry.seg || 'unknown'} (${entry.client_id || 'missing_client_id'})`);
      continue;
    }

    if (!String(compNode.prompt || '').trim()) {
      errors.push(`${segLabel}: empty prompt in oiioii_composition.json`);
    }

    if (isOiioiiActiveTaskStatus(entry.status)) {
      errors.push(`${segLabel}: OiiOii node is in active/in-flight task state (status=${entry.status}); wait for completion before handoff sync`);
      segDetails.push({
        seg: segLabel,
        assetId: entry.oiioiiAssetId,
        status: entry.status,
        duration: entry.duration,
        refUrisCount: (entry.refUris || []).length,
        matched: false,
      });
      continue;
    }

    const isPending = isOiioiiPendingEntry(entry);
    if (!isPending && isOiioiiGeneratedEntry(entry)) {
      let segMatched = true;
      if (liveById && !live) {
        errors.push(`Remote OiiOii missing protected node ${segLabel} (${entry.oiioiiAssetId})`);
        segMatched = false;
      } else if (liveById && live && (live.status === 'empty' || !live.uri)) {
        errors.push(`Protected node ${segLabel} unexpectedly reset to status=${live.status}`);
        segMatched = false;
      } else if (liveById && live && entry.remoteVideoUri && live.uri !== entry.remoteVideoUri) {
        errors.push(`Protected node ${segLabel} remote URI changed: ${live.uri} != ${entry.remoteVideoUri}`);
        segMatched = false;
      }
      segDetails.push({
        seg: segLabel,
        assetId: entry.oiioiiAssetId,
        status: entry.status,
        duration: entry.duration,
        promptHash: sha256Text(compileOiiOiiPromptTags(compNode.prompt, entry.refUris || [])),
        refUrisCount: (entry.refUris || []).length,
        matched: segMatched,
      });
      continue;
    }

    pendingChecked++;
    const compDur = Number(compNode.generation_config?.duration);
    const compResRaw = String(compNode.generation_config?.resolution || '').trim();
    const entryResRaw = String(entry.resolution || '').trim();
    const compRes = compResRaw || entryResRaw;
    const compRatioRaw = String(compNode.generation_config?.ratio || '').trim();
    const entryRatioRaw = String(entry.ratio || '').trim();
    const compMcpRaw = String(compNode.generation_config?.mcp_method_name || '').trim();
    const compVerRaw = String(compNode.generation_config?.model_version || '').trim();
    const compModelFam = resolveOiioiiConfigModelFamily(compMcpRaw, compVerRaw);
    const compModelRaw = compModelFam.startsWith('conflict:') ? compModelFam : (compMcpRaw || compVerRaw);
    const entryModelRaw = String(entry.model || '').trim();
    const compModel = compModelFam || entryModelRaw;
    const resErr = validateModelResolution(segLabel, compModel, compRes);
    if (resErr) errors.push(resErr);
    if (compModelFam.startsWith('conflict:')) {
      errors.push(`${segLabel}: oiioii_composition.json internal model conflict (mcp_method_name=${compMcpRaw} vs model_version=${compVerRaw})`);
    }
    if (entryResRaw && (!compResRaw || compResRaw.toLowerCase() !== entryResRaw.toLowerCase())) {
      errors.push(`${segLabel}: drafts_result resolution=${entryResRaw} != composition resolution=${compResRaw || '缺失'}`);
    }
    if (entryRatioRaw && (!compRatioRaw || compRatioRaw !== entryRatioRaw)) {
      errors.push(`${segLabel}: drafts_result ratio=${entryRatioRaw} != composition ratio=${compRatioRaw || '缺失'}`);
    }
    if (entryModelRaw && (!compModelFam || compModelFam !== canonicalizeVideoModelFamily(entryModelRaw))) {
      errors.push(`${segLabel}: drafts_result model=${entryModelRaw} != composition model=${compModelRaw || '缺失'}`);
    }
    const entryDur = Number(entry.duration);
    if (compDur !== entryDur) {
      errors.push(`${segLabel}: drafts_result duration=${entryDur} != composition duration=${compDur}`);
    }

    const references = Array.isArray(compNode.references) ? compNode.references : [];
    if (compNode.references != null && !Array.isArray(compNode.references)) {
      errors.push(segLabel + '：composition.references 须为数组');
    }
    const workspaceSlots = new Set();
    const expectedRefs = (Array.isArray(entry.refUris) ? entry.refUris : []).map((uri, i) => {
      const ref = references[i];
      // 旧远端合并记录可按工作区资产 ID 绑定，无上传 URI 和本地媒体槽。
      if (ref?.kind === 'workspace_asset' && ref.uri == null && uri == null && entry.refLocalPaths?.[i] == null
          && typeof ref.asset_id === 'string' && ref.asset_id.trim()
          && typeof ref.asset_type === 'string' && ref.asset_type.trim()) {
        workspaceSlots.add(i);
        return uri;
      }
      const kind = typeof uri === 'string' && /^hogi:\/\/(image|audio|video)\/[^/?#\\\s][^\\\s]*$/u.exec(uri)?.[1];
      if (!kind) {
        errors.push(segLabel + '：第 ' + (i + 1) + ' 个参考 URI 无效');
        return '';
      }
      if (ref?.media_type != null && ref.media_type !== kind) {
        errors.push(segLabel + '：第 ' + (i + 1) + ' 个参考 URI 与 media_type 不符');
      }
      return uri;
    });
    const compRefs = references.map(r => r?.uri);
    if (!Array.isArray(entry.refUris) && compRefs.length > 0) {
      errors.push(`${segLabel}: drafts_result entry missing refUris array for ${compRefs.length} bound reference(s)`);
    }
    if (!findMatchingRefOrder(expectedRefs, compRefs)) {
      errors.push(`${segLabel}: drafts_result refUris order/count differs from oiioii_composition.json`);
    }

    let audSum = 0;
    const reverseUploadCache = new Map(Object.entries(uploadCache || {}).map(([rel, uri]) => [uri, rel]));
    let effectiveLocalPaths = null;
    if (Array.isArray(entry.refLocalPaths)) {
      effectiveLocalPaths = entry.refLocalPaths;
    } else if (expectedRefs.length > 0 && toonsDir) {
      effectiveLocalPaths = expectedRefs.map((uri, i) => workspaceSlots.has(i) ? null : reverseUploadCache.get(uri));
    }
    if (Array.isArray(effectiveLocalPaths)) {
      if (effectiveLocalPaths.length !== expectedRefs.length) {
        errors.push(`${segLabel}: refLocalPaths count ${effectiveLocalPaths.length} != refUris count ${expectedRefs.length}`);
      }
      if (entry.refSha256s != null && (!Array.isArray(entry.refSha256s) || entry.refSha256s.length !== expectedRefs.length)) {
        errors.push(segLabel + '：清单 SHA-256 数量与绑定槽位不符');
      }
      for (let i = 0; i < effectiveLocalPaths.length; i++) {
        if (workspaceSlots.has(i)) continue;
        const rel = effectiveLocalPaths[i];
        const uri = expectedRefs[i];
        if (typeof rel !== 'string' || !rel.trim()) {
          errors.push(segLabel + '：第 ' + (i + 1) + ' 个参考路径无效或缺失（refLocalPaths / uploadCache）');
          continue;
        }
        if (uploadCache && Object.keys(uploadCache).length > 0 && uploadCache[rel] !== uri) {
          errors.push(`${segLabel}: upload cache mismatch for ${rel} (${uploadCache[rel]} != ${uri})`);
        }
        if (toonsDir) {
          let abs;
          try { abs = 本地路径(toonsDir, rel); }
          catch (err) {
            errors.push(segLabel + '：参考路径无效，' + err.message);
            continue;
          }
          if (!fs.existsSync(abs)) {
            errors.push(`${segLabel}: missing local reference file ${rel}`);
          } else if (uri?.startsWith('hogi://audio/')) {
            audSum += durationReader(abs);
          } else if (uri?.startsWith('hogi://image/')) {
            const label = segLabel + ' ' + rel;
            const image = checkSubmissionImage(errors, label, abs);
            if (image) checkImageHashes(image.data, entry.refSha256s?.[i], uploadSha256?.[rel], label, errors, warnings);
          }
        }
        if (!uri || uri.startsWith('hogi://image/')) {
          if (!bannedHudUris.has(uri) && bannedHudBasenames?.includes(path.posix.basename(rel.replaceAll('\\', '/')))) {
            errors.push(segLabel + ': binds banned HUD file ' + rel);
          }
          if (!clearUris.has(uri) && isClear4ViewPath(rel, clear4ViewPatterns)) {
            errors.push(segLabel + ': uses clear 4-view: ' + rel);
          }
          if (isHeadlessMannequinAsset(rel)) {
            errors.push(`${segLabel}: [无头服装人台禁送模拦截] 误绑「${path.posix.basename(String(rel).replace(/\\/g, '/'))}」（仅供静态换装，严禁送视频模型）`);
          }
          if (Array.isArray(stageAssetRules) && stageAssetRules.length > 0) {
            const shotMeta = extractShotStageMetadata({
              seg: entry.seg,
              title: entry.title || compNode?.title || '',
              prompt: compNode?.prompt || '',
              data: { ...entry, ...compNode },
              canvasFile: entry.toonflowCanvas || '',
            });
            const entryEpNum = shotMeta.epNum ?? parseEpisodeNumber(entry.seg) ?? parseEpisodeNumber(entry.ep) ?? parseEpisodeNumber(entry.title);
            const shotCtx = {
              epNum: entryEpNum,
              minCh: shotMeta.minCh,
              maxCh: shotMeta.maxCh,
              adoptedVersion: shotMeta.adoptedVersion,
              adoptedAssets: shotMeta.adoptedAssets,
              isFlashbackShot: shotMeta.isFlashbackShot,
            };
            const vios = evaluateStageAssetRules(rel, shotCtx, stageAssetRules, {
              seg: entry.seg,
              isFlashbackShot: shotMeta.isFlashbackShot,
              flashbackShots,
            });
            for (const v of vios) {
              errors.push(`${segLabel}: [阶段资产穿帮拦截] (${v.currentContext}) 误绑「${path.posix.basename(String(rel).replace(/\\/g, '/'))}」（${v.reason}）`);
            }
          }
        }
      }
    }
    if (audSum > maxAudSum) {
      maxAudSum = audSum;
      maxAudSeg = segLabel;
    }
    if (audSum > maxAudioSeconds) {
      errors.push(`${segLabel}: audio duration sum ${audSum.toFixed(3)}s > ${maxAudioSeconds}s`);
    }

    if (normMd !== null) {
      const mdSec = mdByAssetId.get(entry.oiioiiAssetId);
      if (!mdSec) {
        if (!normMd.includes(String(compNode.prompt || '').trim())) {
          errors.push(`${segLabel}: prompt in oiioii_composition.json not found verbatim in checklist Markdown`);
        }
      } else {
        if (mdSec.duration !== null && mdSec.duration !== entryDur) {
          errors.push(`${segLabel}: checklist Markdown duration=${mdSec.duration}s != ${entryDur}s`);
        }
        if (mdSec.uris.length > 0 && !findMatchingRefOrder(expectedRefs, mdSec.uris)) {
          errors.push(`${segLabel}: checklist Markdown reference IDs/order mismatch`);
        }
        if (mdSec.promptHash && mdSec.promptHash !== sha256Text(compNode.prompt)) {
          errors.push(`${segLabel}: checklist Markdown prompt hash differs from oiioii_composition.json`);
        }
      }
    }

    if (/\{\{\s*ref\s+\d+\s*\}\}/u.test(String(compNode.prompt || ''))) {
      errors.push(`${segLabel}: prompt in oiioii_composition.json contains uncompiled Toonflow {{ref k}} tag (must be compiled to @图片k/@音频m)`);
    }
    const canonicalPrompt = compileOiiOiiPromptTags(compNode.prompt, expectedRefs);
    const expectedPromptHash = sha256Text(canonicalPrompt);
    auditSyncPromptText(segLabel, canonicalPrompt, { effectiveMetaRe: effectiveMetaRegex, errors, warnings });

    if (uiMasterUri && expectedRefs.includes(uiMasterUri) && expectedRefs.some(u => singleCardUris.has(u))) {
      errors.push(`${segLabel}: mixes ${uiMasterBasename || 'UI master'} with single-item/points card URI`);
    }
    for (const u of expectedRefs) {
      if (!effectiveOffline && isPlaceholderOiioiiUri(u)) {
        errors.push(`${segLabel}: 包含未上传的本地占位 URI (${u})，请先完成 OiiOii 资源上传与远端同步后再执行在线手点校验`);
      }
      if (clearUris.has(u)) errors.push(`${segLabel}: uses clear 4-view URI ${u}`);
      if (bannedHudUris.has(u) || (bannedHudUriRegex && bannedHudUriRegex.test(u))) {
        errors.push(`${segLabel}: binds banned HUD URI ${u}`);
      }
    }

    let remoteDur = null;
    let remotePromptHash = null;
    let frameNode;
    let remoteMatched = true;
    if (liveById) {
      if (!live) {
        errors.push(`Remote OiiOii workspace missing empty node ${segLabel} (${entry.oiioiiAssetId})`);
        remoteMatched = false;
      } else {
        const remoteState = isNodeNonEmptyOrSubmitted(live);
        if (remoteState.nonEmpty) {
          const outUri = typeof live.uri === 'string' && live.uri.trim() ? ` (${live.uri.trim()})` : '';
          errors.push(
            `Remote ${segLabel} (${entry.oiioiiAssetId}) 已出片或已提交${outUri}，本地 oiioii_drafts_result.json 仍标为 status="empty"，请同步更新台账状态`,
          );
          remoteMatched = false;
        } else {
          if (live.status !== 'empty') {
            errors.push(`Remote ${segLabel} (${entry.oiioiiAssetId}) status=${live.status}, expected empty`);
            remoteMatched = false;
          }
          const md = live.metadata || {};
          remoteDur = Number(md['agentGen.duration']);
          if (remoteDur !== entryDur) {
            errors.push(`Remote ${segLabel} duration=${remoteDur} != local ${entryDur}`);
            remoteMatched = false;
          }
          const remoteRatio = String(md['agentGen.aspectRatio'] ?? md['agentGen.ratio'] ?? '').trim();
          const expectedRatio = compRatioRaw || entryRatioRaw;
          if (remoteRatio && expectedRatio && remoteRatio !== expectedRatio) {
            errors.push(`Remote ${segLabel} ratio=${remoteRatio} != local ${expectedRatio}`);
            remoteMatched = false;
          }
          const remoteRes = String(md['agentGen.resolution'] ?? '').trim();
          if (remoteRes && compRes && remoteRes.toLowerCase() !== compRes.toLowerCase()) {
            errors.push(`Remote ${segLabel} resolution=${remoteRes} != local ${compRes}`);
            remoteMatched = false;
          }
          const remoteModelFam = resolveOiioiiConfigModelFamily(md['agentGen.mcpMethodName'], md['agentGen.modelVersion'] ?? md['agentGen.model']);
          const localExpectedFam = compModelFam || canonicalizeVideoModelFamily(compModel);
          if (remoteModelFam && localExpectedFam && remoteModelFam !== localExpectedFam) {
            errors.push(`Remote ${segLabel} model=${remoteModelFam} != local ${localExpectedFam}`);
            remoteMatched = false;
          }
          const livePrompt = String(md['agentGen.prompt'] || '');
          if (/@图片\d+|@音频\d+|@视频\d+/u.test(livePrompt)) {
            errors.push(`Remote ${segLabel} contains unresolved @图片/@音频/@视频 tag`);
            remoteMatched = false;
          }
          remotePromptHash = sha256Text(livePrompt);
          if (remotePromptHash !== expectedPromptHash) {
            errors.push(`Remote ${segLabel} prompt SHA256=${remotePromptHash.slice(0, 12)} != expected ${expectedPromptHash.slice(0, 12)}`);
            remoteMatched = false;
          }
          const liveImgs = parseJsonArraySafe(md['agentGen.referenceImages']);
          const liveAuds = parseJsonArraySafe(md['agentGen.referenceAudios']);
          const liveVids = parseJsonArraySafe(md['agentGen.referenceVideos']);
          const liveRefs = [...liveImgs, ...liveAuds, ...liveVids];
          if (entry.mode) {
            frameNode = {
              workspace: draftsResult.workspaceId, version: draftsResult.derivedFrom,
              mode: entry.mode, hashes: entry.refSha256s, uris: expectedRefs,
              model: remoteModelFam, ratio: remoteRatio, resolution: remoteRes,
              title: md.title, status: live.status,
            };
          }
          if (!findMatchingRefOrder(groupUrisByMediaType(expectedRefs), liveRefs)) {
            errors.push(`Remote ${segLabel} reference IDs/order mismatch (${liveRefs.length} vs ${expectedRefs.length})`);
            remoteMatched = false;
          }
        }
      }
    }

    segDetails.push({
      seg: segLabel,
      assetId: entry.oiioiiAssetId,
      status: entry.status,
      duration: entryDur,
      remoteDuration: remoteDur,
      promptHash: expectedPromptHash,
      remotePromptHash,
      ...(frameNode ? (['firstframe2Video', 'frame2Video'].includes(entry.mode) ? { frameNode } : { draftNode: frameNode }) : {}),
      refUrisCount: expectedRefs.length,
      audioSumSeconds: Number(audSum.toFixed(3)),
      matched: remoteMatched,
    });
  }

  if (liveById) {
    const knownIds = knownWorkspaceAssetIds instanceof Set
      ? knownWorkspaceAssetIds
      : new Set(draftsResult.mapping.map(m => m?.oiioiiAssetId).filter(Boolean));
    for (const [remoteId, remoteAsset] of liveById.entries()) {
      if (knownIds.has(remoteId)) continue;
      const rStatus = String(remoteAsset.status || '').toLowerCase();
      const rPrompt = String(remoteAsset.metadata?.['agentGen.prompt'] || '').trim();
      if (remoteAsset.type && remoteAsset.type!=='video') continue;
      const completed=['generated','completed','succeeded','success','done'].includes(rStatus) &&
        !!(remoteAsset.uri || remoteAsset.hasVideo || remoteAsset.has_result || remoteAsset.resultUrl || remoteAsset.result_url);
      if (completed) continue;
      if (isNodeNonEmptyOrSubmitted(remoteAsset).nonEmpty) {
        errors.push(`${pfx}Unmanaged remote OiiOii video has task or conflicting status: ${remoteId}`);
      } else if (rPrompt.length > 0) {
        errors.push(`${pfx}Unmanaged remote OiiOii empty node with non-empty prompt: ${remoteId}`);
      }
    }
  }

  if (requireLiveRemote && !effectiveOffline && !liveById && pendingChecked > 0 && !remoteCheckAlreadyBlocked) {
    errors.push(`${pfx}在线同步未核远端阻断：清单含 ${pendingChecked} 条待生成 OiiOii 分段，但未执行 OiiOii 远端核验（本地校验请显式使用 --offline）。`);
  }

  if (errors.length === 0 && (liveById || effectiveOffline || pendingChecked === 0)) {
    const modeTag = liveById
      ? ' against live remote workspace'
      : (effectiveOffline ? ' (offline local check)' : ' (no pending remote check needed)');
    passes.push(
      `Verified ${pendingChecked} pending OiiOii segment(s)`
      + modeTag
      + `; max audioSum=${maxAudSum.toFixed(3)}s (${maxAudSeg || 'n/a'}) <= ${maxAudioSeconds}s.`,
    );
  }
  return { ok: errors.length === 0, errors, warnings, passes, segDetails };
}

/** Run full sync verification across Toonflow canvases, OiiOii manifests/remote, and optional checklist Markdown. */
/**
 * 从 OiiOii 手点入口目录挑出真正的手点清单 .md：排除 README / 说明类文档，优先文件名含「清单」的文件。
 * @param {string[]} names 目录内文件名
 */
export function pickOiioiiChecklistMarkdowns(names) {
  const md = (names || [])
    .filter(f => /\.md$/iu.test(f))
    .filter(f => !/^readme(?:\.|$)/iu.test(f) && !/说明|备注|变更记录|changelog/iu.test(f))
    .sort();
  const preferred = md.filter(f => f.includes('清单'));
  return preferred.length ? [...preferred, ...md.filter(f => !f.includes('清单'))] : md;
}

// 只认经冻结版和回执双重定位的空节点。既不能按镜号豁免，也不能把旧批当作已核候选。
export function matchHeldRemote(item, assets) {
  const matches = assets?.filter(a => (a.assetId || a.id) === item.assetId);
  if (matches?.length !== 1) return false;
  const live = matches[0], md = live.metadata || {};
  const refs = ['Images','Audios','Videos'].flatMap(k => parseJsonArraySafe(md['agentGen.reference' + k]));
  return live.status === 'empty' && !live.uri && !isNodeNonEmptyOrSubmitted(live).nonEmpty &&
    (!live.type || live.type === 'video') && (!live.workspaceId || live.workspaceId === item.workspace) &&
    md.title === item.title && Number(md['agentGen.duration']) === item.duration &&
    (md['agentGen.aspectRatio'] ?? md['agentGen.ratio']) === item.ratio &&
    String(md['agentGen.resolution']).toLowerCase() === item.resolution.toLowerCase() &&
    resolveOiioiiConfigModelFamily(md['agentGen.mcpMethodName'], md['agentGen.modelVersion'] ?? md['agentGen.model']) === item.model &&
    sha256Text(String(md['agentGen.prompt'] || '')) === item.remoteHash &&
    isDeepStrictEqual(groupUrisByMediaType(item.uris), refs);
}

export function verifyAllSync({
  toonsDir,
  heldDrafts = [],
  historicalTake = null,
  oiioiiDir = null,
  enableOiioii = undefined,
  requirePrimaryOiioiiManifest = true,
  episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE,
  offline = false,
  cliJs = undefined,
  oiioii = runOiioii,
  expectedVgSpecs: initialExpectedVgSpecs = null,
  durationReader = wavDurationSeconds,
  clear4ViewPatterns = DEFAULT_CLEAR_4VIEW_PATTERNS,
  bannedHudBasenames = DEFAULT_BANNED_HUD_BASENAMES,
  bannedHudUriPatterns = [],
  singleCardBasenames = DEFAULT_SINGLE_CARD_BASENAMES,
  uiMasterBasename = DEFAULT_UI_MASTER_BASENAME,
  extraLeakedMetaPatterns = [],
  class1ExemptTerms = [],
  stageAssetRules = [],
  flashbackShots = null,
  ignoreMissingMediaFiles = new Set(),
  episodeFilter = null,
  syncPolicy = {},
} = {}) {
  const actualOiioiiDir = oiioiiDir || path.join(toonsDir, 'OiiOii短段手点入口');
  const resolvedActiveOiioii = path.resolve(actualOiioiiDir);
  const filterEpNum = episodeFilter ? parseEpisodeNumber(episodeFilter) : null;
  const siblingManifestDirs = [];
  if (toonsDir && fs.existsSync(toonsDir)) {
    for (const ent of fs.readdirSync(toonsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (/(?:归档|历史|旧版|退役|备份)/u.test(ent.name)) continue;
      if (/^(?:OiiOii|Magi)/iu.test(ent.name)) {
        if (filterEpNum !== null) {
          const dirEpNum = parseEpisodeNumber(ent.name);
          if (dirEpNum !== null && dirEpNum !== filterEpNum) continue;
        }
        const candidate = path.join(toonsDir, ent.name);
        if (path.resolve(candidate) !== resolvedActiveOiioii) {
          siblingManifestDirs.push(candidate);
        }
      }
    }
  }
  siblingManifestDirs.sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));

  const primaryDirShouldCheck = enableOiioii !== undefined
    ? (Boolean(enableOiioii) && (Boolean(oiioiiDir) || fs.existsSync(actualOiioiiDir)
      || (requirePrimaryOiioiiManifest && siblingManifestDirs.length === 0)))
    : (Boolean(oiioiiDir) || fs.existsSync(actualOiioiiDir));
  const shouldCheckOiioii = enableOiioii === false
    ? false
    : (primaryDirShouldCheck || siblingManifestDirs.length > 0);

  const manifestDirs = [];
  if (primaryDirShouldCheck) manifestDirs.push(actualOiioiiDir);
  if (enableOiioii !== false) manifestDirs.push(...siblingManifestDirs);

  const manifestParseErrors = [];
  const loadManifestBundle = (dir, isSibling) => {
    const dirName = path.basename(dir);
    const labelPrefix = isSibling ? `${dirName}/` : '';
    const dPath = path.join(dir, 'oiioii_drafts_result.json');
    const cPath = path.join(dir, 'oiioii_composition.json');
    const uPath = path.join(dir, 'oiioii_upload_cache.json');
    const shaPath = path.join(dir, '.oiioii_upload_sha256.json');
    let dr = null;
    let comp = null;
    let cache = {};
    let parseFailed = false;
    if (fs.existsSync(dPath)) {
      try {
        dr = JSON.parse(fs.readFileSync(dPath, 'utf8'));
      } catch (err) {
        manifestParseErrors.push(`${labelPrefix}Invalid JSON in oiioii_drafts_result.json: ${err.message}`);
        parseFailed = true;
      }
    }
    if (fs.existsSync(cPath)) {
      try {
        comp = JSON.parse(fs.readFileSync(cPath, 'utf8'));
      } catch (err) {
        manifestParseErrors.push(`${labelPrefix}Invalid JSON in oiioii_composition.json: ${err.message}`);
        parseFailed = true;
      }
    }
    if (fs.existsSync(uPath)) {
      try {
        cache = JSON.parse(fs.readFileSync(uPath, 'utf8'));
      } catch (err) {
        manifestParseErrors.push(`${labelPrefix}Invalid JSON in oiioii_upload_cache.json: ${err.message}`);
        parseFailed = true;
      }
    }
    let uploadSha256 = {};
    if (fs.existsSync(shaPath) && Array.isArray(dr?.mapping) && dr.mapping.some(isOiioiiPendingEntry)) {
      try {
        uploadSha256 = JSON.parse(fs.readFileSync(shaPath, 'utf8'));
        if (!uploadSha256 || typeof uploadSha256 !== 'object' || Array.isArray(uploadSha256)) throw Error('需要路径与 SHA-256 对照表');
      } catch (err) {
        manifestParseErrors.push(labelPrefix + 'Invalid JSON in .oiioii_upload_sha256.json: ' + err.message);
        parseFailed = true;
      }
    }
    const mdNames = fs.existsSync(dir) ? pickOiioiiChecklistMarkdowns(fs.readdirSync(dir)) : [];
    const mdText = mdNames.length ? fs.readFileSync(path.join(dir, mdNames[0]), 'utf8') : null;
    return { dir, isSibling, labelPrefix, draftsResult: dr, composition: comp, uploadCache: cache, uploadSha256, checklistMarkdown: mdText, parseFailed };
  };

  const manifestBundles = shouldCheckOiioii
    ? manifestDirs.map(dir => loadManifestBundle(dir, path.resolve(dir) !== resolvedActiveOiioii))
    : [];
  const primaryBundle = manifestBundles.find(b => !b.isSibling) || manifestBundles[0] || null;
  const draftsResult = primaryBundle?.draftsResult || null;

  let expectedVgSpecs = initialExpectedVgSpecs;
  if (shouldCheckOiioii && !expectedVgSpecs && manifestBundles.some(b => b.draftsResult?.toonflowRemainingVgs || b.checklistMarkdown)) {
    expectedVgSpecs = {};
    for (const bundle of manifestBundles) {
      const normMd = typeof bundle.checklistMarkdown === 'string' ? bundle.checklistMarkdown.replace(/\r\n/g, '\n') : '';
      const tfSections = normMd ? normMd.split(/\n(?=### )/u).filter(s => s.startsWith('### ')) : [];
      const vgById = new Map();
      for (const sec of tfSections) {
        const mHead = sec.match(/^###\s+([A-Za-z0-9_-]+)[（(]`?(\d+)s`?｜画布\s*`?\d+`?｜节点\s*`?([0-9a-f-]+)`?[）)]/u);
        const mCode = sec.match(/```text\n([\s\S]*?)\n```/u);
        if (mHead) {
          vgById.set(mHead[3], {
            seg: mHead[1],
            duration: Number(mHead[2]),
            promptHash: mCode ? sha256Text(mCode[1]) : null,
          });
        }
      }
      for (const vg of bundle.draftsResult?.toonflowRemainingVgs || []) {
        const seg = extractSegFromLabel(vg.label || '');
        const fromMd = vgById.get(vg.id);
        if (seg) {
          const vgEp = parseEpisodeNumber(seg) ?? parseEpisodeNumber(vg.label || '') ?? parseEpisodeNumber(vg.canvas || '');
          const key = vgEp !== null ? `ep${vgEp}::${seg}` : seg;
          expectedVgSpecs[key] = {
            duration: Number(vg.dur),
            ...(fromMd?.promptHash ? { promptHash: fromMd.promptHash } : {}),
          };
          if (fromMd && fromMd.duration !== Number(vg.dur)) {
            expectedVgSpecs[key].duration = fromMd.duration; // will cross-fail if canvas != draftsResult
          }
        }
      }
    }
  }

  const canvasCheck = checkToonflowCanvases({
    toonsDir,
    expectedVgSpecs,
    durationReader,
    episodeCanvasRegex,
    clear4ViewPatterns,
    bannedHudBasenames,
    bannedHudUriPatterns,
    extraLeakedMetaPatterns,
    class1ExemptTerms,
    stageAssetRules,
    flashbackShots,
    ignoreMissingMediaFiles,
  });

  // Collect OiiOii/external-platform segment registries across all active manifest bundles.
  // Scope bare segment IDs (like "S01" / "SEG02") by episode number so EP1's S01 never false-collides with EP12's S01.
  const allExternalScopedSegs = new Set();
  const allExternalUnscopedSegs = new Set();
  const allExternalNodeIds = new Set();
  const duplicateErrors = [];
  for (const bundle of manifestBundles) {
    const dr = bundle.draftsResult;
    for (const m of dr?.mapping || []) {
      if (!m || typeof m !== 'object') continue;
      if (isOiioiiRetiredStatus(m.status)) continue;
      const s = String(m.seg || '').trim();
      if (historicalTake?.({seg:s,hasGenerated:isOiioiiGeneratedEntry(m),pending:isOiioiiPendingEntry(m),
        assetId:m.oiioiiAssetId,recordId:m.recordId,status:m.status,downloadedSha256:m.downloadedSha256,
        file:m.adoptedLocalFile||m.downloadedLocalFile||m.localPath,sourceDir:path.basename(bundle.dir),version:dr.derivedFrom})) continue;
      if (s) {
        const mEp = parseEpisodeNumber(s) ?? parseEpisodeNumber(m.ep || '') ?? parseEpisodeNumber(m.toonflowCanvas || '') ?? parseEpisodeNumber(m.client_id || '');
        if (mEp !== null) {
          const scopedKey = `ep${mEp}::${s}`;
          if (allExternalScopedSegs.has(scopedKey)) {
            duplicateErrors.push(`${bundle.labelPrefix}${s}: duplicate OiiOii segment across manifests (${scopedKey}).`);
          }
          allExternalScopedSegs.add(scopedKey);
        } else {
          if (allExternalUnscopedSegs.has(s)) {
            duplicateErrors.push(`${bundle.labelPrefix}${s}: duplicate unscoped OiiOii segment across manifests.`);
          }
          allExternalUnscopedSegs.add(s);
        }
      }
      if (m.toonflowNodeId) allExternalNodeIds.add(m.toonflowNodeId);
    }
  }

  // Zero duplicate generation nodes across Toonflow and OiiOii/external manifests; enforce 4..30s bounds.
  for (const vg of canvasCheck.vgDetails) {
    const scopedMatch = vg.epNum !== null && allExternalScopedSegs.has(`ep${vg.epNum}::${vg.seg}`);
    const unscopedMatch = allExternalUnscopedSegs.has(vg.seg) || (vg.epNum === null && parseEpisodeNumber(vg.seg) !== null && allExternalScopedSegs.has(`ep${parseEpisodeNumber(vg.seg)}::${vg.seg}`));
    if (scopedMatch || unscopedMatch || allExternalNodeIds.has(vg.nodeId)) {
      duplicateErrors.push(
        `Duplicate video generation node for ${vg.seg}: exists in both Toonflow (${vg.canvas} node ${vg.nodeId}) and OiiOii manifest. Remove Toonflow remote-videoGenerationNode and keep only 回片槽位 / remote-videoNode.`,
      );
    }
    if (!vg.hasGenerated && (!Number.isFinite(vg.duration) || vg.duration < MIN_SHOT_DURATION_SEC || vg.duration > MAX_SHOT_DURATION_SEC)) {
      duplicateErrors.push(
        `${vg.canvas} ${vg.seg}: duration=${vg.duration}s out of supported range [${MIN_SHOT_DURATION_SEC}, ${MAX_SHOT_DURATION_SEC}]s.`,
      );
    } else if (!vg.hasGenerated && routeVideoShotPlatform({
      duration: vg.duration,
      targetChannel: vg.targetChannel,
      allowShortInToonflow: vg.allowShortInToonflow,
      enableOiioii: shouldCheckOiioii,
    }) === 'oiioii') {
      duplicateErrors.push(
        `${vg.canvas} ${vg.seg}: Toonflow pending node duration=${vg.duration}s < ${SHORT_SHOT_THRESHOLD_SEC}s (<${SHORT_SHOT_THRESHOLD_SEC}s short clips must be routed to OiiOii; set data.allowShortSeedance=true only for intentional Toonflow exceptions).`,
      );
    }
  }

  let balancePoints = null;
  const remoteErrors = [];
  const liveAssetsByWs = new Map();
  const knownIdsByWs = new Map();
  for (const bundle of manifestBundles) {
    const wsId = bundle.draftsResult?.workspaceId;
    if (!wsId) continue;
    if (!knownIdsByWs.has(wsId)) knownIdsByWs.set(wsId, new Set());
    const idSet = knownIdsByWs.get(wsId);
    for (const m of bundle.draftsResult?.mapping || []) {
      if (m?.oiioiiAssetId) idSet.add(m.oiioiiAssetId);
    }
  }
  if (shouldCheckOiioii && !offline) {
    for (const bundle of manifestBundles) {
      if (bundle.parseFailed || !bundle.draftsResult) continue;
      const wsId = String(bundle.draftsResult?.workspaceId || '').trim();
      const pendingEntries = (bundle.draftsResult?.mapping || []).filter(isOiioiiPendingEntry);
      if (pendingEntries.length > 0 && !wsId) {
        remoteErrors.push(
          `${bundle.labelPrefix}在线同步未核远端阻断：清单含 ${pendingEntries.length} 条待生成 OiiOii 分段，但缺少 workspaceId 远端绑定，未完成 OiiOii 远端核验禁止允许手点（本地校验请显式使用 --offline）。`,
        );
      }
    }
    const uniqueWsIds = [...knownIdsByWs.keys()];
    if (uniqueWsIds.length > 0) {
      try {
        const bal = oiioii(['points', 'balance', '--json'], { cliJs });
        balancePoints = bal.data?.points ?? bal.totalPoints ?? bal.points ?? bal.balance ?? null;
      } catch (err) {
        remoteErrors.push(`OiiOii remote fetch failed: ${err.message}`);
      }
      for (const wsId of uniqueWsIds) {
        try {
          const assetsRes = oiioii(['workspace', 'assets', 'list', wsId, '--json'], { cliJs });
          liveAssetsByWs.set(wsId, assetsRes.data?.assets || assetsRes.data?.items || assetsRes.items || assetsRes.assets || []);
        } catch (err) {
          remoteErrors.push(`OiiOii remote fetch failed (${wsId}): ${err.message}`);
        }
      }
    }
  }

  for (const held of heldDrafts) {
    const ws = knownIdsByWs.get(held.workspace);
    const local = manifestBundles.flatMap(b => (b.draftsResult?.mapping || [])
      .filter(m => m.oiioiiAssetId === held.assetId).map(m => ({ m, doc: b.draftsResult })));
    if (!ws || local.length > 1 || local.some(({ m, doc }) => doc.workspaceId !== held.workspace ||
      doc.derivedFrom !== held.version || m.seg !== held.seg || m.status !== 'empty') ||
      (!offline && !matchHeldRemote(held, liveAssetsByWs.get(held.workspace)))) {
      remoteErrors.push('独立留稿节点丢失、重复、已提交或内容漂移 ' + held.seg);
    } else ws.add(held.assetId);
  }

  let oiioiiCheck;
  if (!shouldCheckOiioii) {
    oiioiiCheck = { ok: true, errors: [], warnings: [], passes: ['已跳过 OiiOii 校验（未启用 OiiOii短段手点入口/）。'], segDetails: [] };
  } else {
    const combinedErrors = [];
    const combinedWarnings = [];
    const combinedPasses = [];
    const combinedSegDetails = [];
    for (const bundle of manifestBundles) {
      if (bundle.parseFailed) continue;
      const wsId = bundle.draftsResult?.workspaceId;
      const singleRes = checkOiioiiManifestAndRemote({
        toonsDir,
        draftsResult: bundle.draftsResult,
        composition: bundle.composition,
        uploadCache: bundle.uploadCache,
        uploadSha256: bundle.uploadSha256,
        checklistMarkdown: bundle.checklistMarkdown,
        liveAssets: wsId && liveAssetsByWs.has(wsId) ? liveAssetsByWs.get(wsId) : null,
        knownWorkspaceAssetIds: wsId ? knownIdsByWs.get(wsId) : null,
        labelPrefix: bundle.labelPrefix,
        balancePoints,
        durationReader,
        clear4ViewPatterns,
        bannedHudBasenames,
        bannedHudUriPatterns,
        singleCardBasenames,
        uiMasterBasename,
        extraLeakedMetaPatterns,
        class1ExemptTerms,
        stageAssetRules,
        flashbackShots,
        offline,
        requireLiveRemote: !offline,
        remoteCheckAlreadyBlocked: remoteErrors.length > 0,
        syncPolicy,
      });
      combinedErrors.push(...singleRes.errors);
      combinedWarnings.push(...singleRes.warnings);
      combinedPasses.push(...singleRes.passes.map(p => (bundle.labelPrefix ? `${bundle.labelPrefix}${p}` : p)));
      combinedSegDetails.push(...singleRes.segDetails.map(row => ({ ...row, sourceDir: path.basename(bundle.dir) })));
    }
    oiioiiCheck = {
      ok: manifestParseErrors.length === 0 && combinedErrors.length === 0,
      errors: combinedErrors,
      warnings: combinedWarnings,
      passes: combinedPasses,
      segDetails: combinedSegDetails,
    };
  }

  const errors = [...canvasCheck.errors, ...manifestParseErrors, ...duplicateErrors, ...remoteErrors, ...oiioiiCheck.errors];
  const warnings = [...(canvasCheck.warnings || []), ...(oiioiiCheck.warnings || [])];
  const tips = [...(canvasCheck.tips || [])];
  const passes = [...canvasCheck.passes, ...oiioiiCheck.passes];
  const ok = errors.length === 0;
  const paidReady = ok && !offline;
  if (ok && offline) {
    tips.push('当前为 --offline 离线模式：仅确认本地派生与配置一致（本地核对通过=true）；远端内容、在途任务、素材链接与积分余额未在线核验，正式付费生成前请去掉 --offline 执行在线检查。');
  }

  const result = {
    状态: ok ? 'checked' : 'blocked',
    本地核对通过: ok,
    技术核验通过: paidReady,
    允许付费手点: false,
    允许手点: false,
    模式: offline ? 'offline' : 'live',
    工作区目录: toonsDir,
    远端空间ID: draftsResult?.workspaceId || null,
    当前积分: balancePoints,
    摘要: {
      通过项数: passes.length,
      警告数: warnings.length,
      错误数: errors.length,
      Toonflow活跃视频段数: canvasCheck.vgDetails.length,
      OiiOii分段数: oiioiiCheck.segDetails.length,
    },
    通过项: passes,
    警告: warnings,
    提示: tips,
    错误: errors,
    Toonflow明细: canvasCheck.vgDetails,
    OiiOii明细: oiioiiCheck.segDetails,
  };
  Object.defineProperty(result, 'warnings', { value: warnings, enumerable: false });
  return result;
}

// === newApiVideo 离线请求预检（原 verify_newapivideo_preflight.mjs 合并） ===

function discoverActiveEpisodeCanvases(workspaceDir, episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  return discoverToonflowCanvasRelPaths(workspaceDir)
    .filter(relPath => {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(workspaceDir, relPath), 'utf8'));
        return isEpisodeOrActiveVideoCanvas(relPath, parsed, episodeCanvasRegex);
      } catch {
        return isEpisodeOrActiveVideoCanvas(relPath, null, episodeCanvasRegex);
      }
    })
    .sort();
}

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 90 * 1024 * 1024;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

export function mimeFromPath(p) {
  return MIME_BY_EXT[path.extname(p).toLowerCase()] || 'application/octet-stream';
}

// Verify the actual container before assigning a MIME type. Pixel/pose review stays separate.
export { imageHeader };

function submissionImagePath(dir, ref) {
  return 本地路径(dir, path.isAbsolute(ref) ? path.relative(dir, ref) : ref);
}

function imageBatchError(modelTuple, bytes) {
  if (Array.isArray(modelTuple) && modelTuple[0] === 'newApiVideo'
      && modelTuple[1] === 'seedance2.5-301010-face' && bytes > 50 * 1024 * 1024) {
    return `参考图整批超过 50 MiB（${bytes} bytes）`;
  }
}

function readSubmissionImage(file, mimeHint, hasGenerated = false) {
  if (/\.webp$/iu.test(file)) throw new Error('.webp image forbidden. Convert to PNG/JPG first.');
  const size = fs.statSync(file).size;
  if (imageTooLarge(size)) throw new Error(`参考图须小于 10 MiB（${size} bytes）`);
  const bytes = fs.readFileSync(file);
  if (hasGenerated) return { data: bytes, mimeType: mimeHint || mimeFromPath(file) };
  const { type, width, height } = imageHeader(bytes) || {};
  if (!type || type !== mimeFromPath(file)) throw new Error('参考图格式不符或不完整，文件内容与扩展名须同为 PNG 或 JPEG。');
  if (imageReadiness(width, height, size).belowMinDim300) {
    throw new Error(`参考图过窄（${width}×${height}），短边须 ≥300px。`);
  }
  const mime = String(mimeHint || '').split(';')[0].trim().toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');
  if (mime && mime !== 'application/octet-stream' && mime !== type) {
    throw new Error(`参考图 MIME 冲突：声明 ${mime}，实际 ${type}`);
  }
  return { data: bytes, mimeType: type };
}

function checkSubmissionImage(errors, label, file, mimeHint) {
  try { return readSubmissionImage(file, mimeHint); }
  catch (err) { errors.push(`${label}：${err.message}`); }
}

function checkImageHashes(bytes, declared, cached, label, errors, warnings) {
  // 派生清单可用 null 标记从冻结版本回查的素材。已登记的两份摘要必须各自匹配。
  if (declared == null && cached === undefined) {
    warnings.push(label + '：未登记图片 SHA-256，无法核实缓存与本地是否一致');
    return;
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  const matches = value => typeof value === 'string' && value.toLowerCase() === actual;
  if (declared != null && !matches(declared)) errors.push(label + '：清单 SHA-256 与本地图片不符');
  if (cached !== undefined && !matches(cached)) errors.push(label + '：上传缓存 SHA-256 与本地图片不符');
}

/**
 * Built-in offline fallback provider replicating Toonflow `newApiVideo` multipart preflight rules
 * when external Toonflow app installation is not present (e.g., CI or unit tests).
 */
export function createOfflineMockProvider() {
  const models = [
    { id: 'seedance2.5-301010-face', name: 'Seedance 2.5 Face' },
    { id: 'seedance2.5-301010-full', name: 'Seedance 2.5 Full' },
    { id: 'seedance2.5-720p-promo', name: 'Seedance 2.5 Promo' },
  ];
  return {
    models,
    async generateVideo(input) {
      if (input.generateAudio) {
        throw new Error('此渠道未声明首尾帧或可选生成音轨');
      }
      const imgs = input.images || [];
      const auds = input.audios || [];
      const order = input.referenceOrder || [
        ...imgs.map((_, index) => ({ type: 'image', index })),
        ...auds.map((_, index) => ({ type: 'audio', index })),
      ];
      const compiledPrompt = String(input.prompt || '').replace(/\{\{\s*ref\s+(\d+)\s*\}\}/g, (_, n) => {
        const slot = order[Number(n) - 1];
        if (!slot) throw new Error(`Unresolved template ref {{ref ${n}}}`);
        if (slot.type === 'image') return `@图片${slot.index + 1}`;
        if (slot.type === 'audio') return `@音频${slot.index + 1}`;
        if (slot.type === 'video') return `@视频${slot.index + 1}`;
        return `@参考${n}`;
      });
      const form = new FormData();
      form.append('model', String(input.model || ''));
      form.append('seconds', String(input.duration ?? ''));
      form.append('ratio', String(input.ratio || '16:9'));
      form.append('resolution', String(input.resolution || '720p'));
      form.append('prompt', compiledPrompt);
      imgs.forEach((img, idx) => form.append('images', new Blob([img.data], { type: img.mimeType }), `image_${idx + 1}.png`));
      auds.forEach((aud, idx) => form.append('audio', new Blob([aud.data], { type: aud.mimeType }), `audio_${idx + 1}.wav`));
      await this.tool.fetch('https://offline.preflight.local/v1/videos', { method: 'POST', body: form });
    },
  };
}

/** Load external provider if explicitly specified/present; otherwise return null. */
export async function loadProviderFromFile(providerPath) {
  if (!providerPath || !fs.existsSync(providerPath)) return null;
  const mod = await import(pathToFileURL(providerPath).href);
  return mod.default;
}

/**
 * Run offline zero-network preflight against Toonflow `remote-videoGenerationNode` entries.
 * Intercepts global/tool fetch so no external HTTP request is ever sent.
 */
export async function runNewApiVideoPreflight({
  workspaceDir,
  canvases = null,
  provider = null,
  providerPath = null,
  maxAudioSeconds = MAX_REF_AUDIO_SECONDS,
  episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE,
  leakedMetaRegex = DEFAULT_LEAKED_META_RE,
  extraLeakedMetaPatterns = [],
  durationReader = null,
  runNegativeCheck = true,
  enableOiioii = true,
} = {}) {
  if (!workspaceDir) throw new Error('runNewApiVideoPreflight requires workspaceDir');
  const readAudioSec = typeof durationReader === 'function'
    ? durationReader
    : (abs) => {
        if (path.extname(abs).toLowerCase() === '.wav') return wavDurationSeconds(abs);
        const { ffprobe } = resolveMediaTools();
        const out = execFileSync(ffprobe, [
          '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', abs,
        ], { encoding: 'utf8', timeout: 15000, windowsHide: true });
        const sec = Number(String(out).trim());
        return Number.isFinite(sec) ? sec : 0;
      };
  const effectiveMetaRegex = buildLeakedMetaRegex(leakedMetaRegex, extraLeakedMetaPatterns);
  const activeProvider = provider
    || (providerPath ? await loadProviderFromFile(providerPath) : null)
    || createOfflineMockProvider();

  const targetCanvases = canvases || discoverActiveEpisodeCanvases(workspaceDir, episodeCanvasRegex);
  const origGlobalFetch = globalThis.fetch;
  let currentCapturer = null;
  globalThis.fetch = async (url, init) => {
    if (!currentCapturer) throw new Error(`Unexpected global fetch: ${url}`);
    return currentCapturer(url, init);
  };

  const results = [];
  let totalNodes = 0;

  const siblingOiioiiScopedSegs = new Set();
  const siblingOiioiiUnscopedSegs = new Set();
  const siblingOiioiiNodeIds = new Set();
  if (enableOiioii !== false && fs.existsSync(workspaceDir)) {
    for (const ent of fs.readdirSync(workspaceDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^(?:oiioii|magi)/iu.test(ent.name)) continue;
      if (/归档|历史|备份|淘汰|废弃|(?:^|[\s._-])(?:bak|backup|old|archive)(?:$|[\s._-])/iu.test(ent.name)) continue;
      const subDir = path.join(workspaceDir, ent.name);
      const drPath = path.join(subDir, 'oiioii_drafts_result.json');
      const compPath = path.join(subDir, 'oiioii_composition.json');
      const cachePath = path.join(subDir, 'oiioii_upload_cache.json');
      const hasAnyManifest = fs.existsSync(drPath) || fs.existsSync(compPath) || fs.existsSync(cachePath);
      if (!hasAnyManifest) continue;

      let dr = null;
      let comp = null;
      if (fs.existsSync(drPath)) {
        try {
          dr = JSON.parse(fs.readFileSync(drPath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_drafts_result.json: Invalid JSON (${err.message})`);
        }
      }
      if (fs.existsSync(compPath)) {
        try {
          comp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_composition.json: Invalid JSON (${err.message})`);
        }
      }
      if (fs.existsSync(cachePath)) {
        try {
          JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_upload_cache.json: Invalid JSON (${err.message})`);
        }
      }
      if (!dr || !Array.isArray(dr.mapping)) {
        throw new Error(`PREFLIGHT BLOCKED on ${ent.name}: Missing oiioii_drafts_result.json mapping.`);
      }
      const compByClient = comp && Array.isArray(comp.nodes)
        ? new Map(comp.nodes.map(n => [n?.client_id, n]))
        : null;
      const dirEp = parseEpisodeNumber(ent.name);
      for (let idx = 0; idx < dr.mapping.length; idx++) {
        const m = dr.mapping[idx];
        if (!m || typeof m !== 'object') {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}: mapping[${idx}] is not an object.`);
        }
        const rawSeg = String(m.seg || '').trim();
        const isRetired = isOiioiiRetiredStatus(m.status);
        if (!rawSeg || !String(m.status || '').trim() || (!isRetired && !String(m.client_id || '').trim())) {
          throw new Error(
            `PREFLIGHT BLOCKED on ${ent.name} :: ${rawSeg || `mapping[${idx}]`}: incomplete OiiOii manifest entry (missing seg, status, or client_id).`,
          );
        }
        if (isRetired) continue;
        if (compByClient) {
          const compNode = compByClient.get(m.client_id);
          if (!compNode || !String(compNode.prompt || '').trim()) {
            throw new Error(
              `PREFLIGHT BLOCKED on ${ent.name} :: ${rawSeg}: missing or empty prompt in oiioii_composition.json for ${m.client_id}.`,
            );
          }
        }
        if (m.toonflowNodeId) siblingOiioiiNodeIds.add(m.toonflowNodeId);
        const mSeg = extractSegFromLabel(rawSeg || m.title || '');
        if (mSeg) {
          const ep = parseEpisodeNumber(mSeg) ?? parseEpisodeNumber(rawSeg) ?? dirEp;
          if (ep !== null) siblingOiioiiScopedSegs.add(`ep${ep}::${mSeg}`);
          else siblingOiioiiUnscopedSegs.add(mSeg);
        }
      }
    }
  }

  try {
    for (const canvasName of targetCanvases) {
      const canvasPath = path.join(workspaceDir, canvasName);
      if (!fs.existsSync(canvasPath)) continue;
      const canvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
      const nodeMap = new Map((canvas.nodes || []).map(n => [n.id, n]));
      const vgNodes = (canvas.nodes || []).filter(n => n.type === 'remote-videoGenerationNode');

      for (const vg of vgNodes) {
        totalNodes++;
        const hasGenerated = Boolean(vg.data?.outputs?.video?.value?.url || vg.data?.mediaTask?.state === 'succeeded');
        const short = extractSegFromLabel(vg.data?.label || vg.label || '');
        const dur = Number(vg.data?.duration);
        let modelTuple = vg.data?.model;
        if (typeof modelTuple === 'string') {
          try { modelTuple = JSON.parse(modelTuple); } catch { /* keep raw model string */ }
        }
        const modelId = Array.isArray(modelTuple) ? modelTuple[1] : modelTuple;

        const incomingEdges = orderIncomingEdges(vg, canvas.edges || []);
        const images = [];
        let imageBytes = 0;
        const audios = [];
        const videos = [];
        const refOrder = [];
        let textCount = 0;
        let skipHistoricalArchiveNode = false;

        for (const edge of incomingEdges) {
          const src = nodeMap.get(edge.source);
          if (!src) {
            if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
            throw new Error(`Broken edge ${edge.id} -> missing source ${edge.source} in ${canvasName}`);
          }
          let handle = edge.sourceHandle || (src.type?.includes('audio') ? 'audio' : src.type?.includes('video') ? 'video' : src.type?.includes('text') ? 'text' : 'image');
          let resolvedFromOut = null;
          if (handle === 'out' || !['audio', 'image', 'video', 'text'].includes(handle)) {
            try {
              resolvedFromOut = resolveSourceOutput(src, edge, vg.data?.label || vg.id);
              handle = resolvedFromOut.mediaType;
            } catch (e) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Unexpected handle ${edge.sourceHandle} on ${vg.data?.label || vg.id}: ${e.message}`);
            }
          }
          if (handle === 'audio') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.audio?.value?.url || src.data?.audio?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Audio node ${src.id} (${src.data?.label || ''}) has no audio path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote audio URL not readable offline (${rel}).`);
            }
            const abs = path.isAbsolute(rel) ? rel : path.join(workspaceDir, rel);
            if (!fs.existsSync(abs)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
            }
            const bytes = new Uint8Array(fs.readFileSync(abs));
            if (bytes.byteLength > MAX_AUDIO_BYTES) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: audio ${rel} exceeds 50 MiB (${bytes.byteLength} bytes).`);
            }
            const durSec = readAudioSec(abs);
            const idx = audios.length;
            audios.push({
              type: 'binary',
              data: bytes,
              mimeType: src.data?.outputs?.audio?.value?.mimeType || mimeFromPath(abs),
              duration: durSec,
            });
            refOrder.push({ type: 'audio', index: idx });
          } else if (handle === 'image') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.image?.value?.url || src.data?.image?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Image node ${src.id} (${src.data?.label || ''}) has no image path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote image URL not readable offline (${rel}).`);
            }
            try {
              const abs = hasGenerated ? path.resolve(workspaceDir, rel) : submissionImagePath(workspaceDir, rel);
              if (hasGenerated && !fs.existsSync(abs)) { skipHistoricalArchiveNode = true; break; }
              const image = readSubmissionImage(abs, src.data?.outputs?.image?.value?.mimeType, hasGenerated);
              imageBytes += image.data.byteLength;
              const batchError = !hasGenerated && imageBatchError(modelTuple, imageBytes);
              if (batchError) throw new Error(batchError);
              images.push({ type: 'binary', ...image });
            } catch (err) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: image ${rel} ${err.message}`);
            }
            const idx = images.length - 1;
            refOrder.push({ type: 'image', index: idx });
          } else if (handle === 'video') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.video?.value?.url || src.data?.video?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Video node ${src.id} (${src.data?.label || ''}) has no video path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote video URL not readable offline (${rel}).`);
            }
            const abs = path.isAbsolute(rel) ? rel : path.join(workspaceDir, rel);
            if (!fs.existsSync(abs) && hasGenerated) { skipHistoricalArchiveNode = true; break; }
            const bytes = new Uint8Array(fs.readFileSync(abs));
            if (bytes.byteLength > MAX_VIDEO_BYTES) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: video ${rel} exceeds 90 MiB (${bytes.byteLength} bytes).`);
            }
            const idx = videos.length;
            videos.push({
              type: 'binary',
              data: bytes,
              mimeType: src.data?.outputs?.video?.value?.mimeType || mimeFromPath(abs),
            });
            refOrder.push({ type: 'video', index: idx });
          } else if (handle === 'text') {
            const idx = textCount++;
            refOrder.push({ type: 'text', index: idx });
          } else {
            throw new Error(`Unexpected handle ${edge.sourceHandle} on ${vg.data?.label || vg.id}`);
          }
        }

        const vgEp = parseEpisodeNumber(short || '') ?? parseEpisodeNumber(vg.data?.label || '') ?? parseEpisodeNumber(canvasName);
        const dupSegHit = short && (
          siblingOiioiiUnscopedSegs.has(short)
          || (vgEp !== null && siblingOiioiiScopedSegs.has(`ep${vgEp}::${short}`))
        );
        if (siblingOiioiiNodeIds.has(vg.id) || dupSegHit) {
          throw new Error(
            `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): duplicate video generation node also exists in OiiOii manifest.`,
          );
        }
        if (skipHistoricalArchiveNode) {
          results.push({
            canvas: path.basename(canvasName).slice(0, 2),
            short,
            id: vg.id,
            duration: vg.data?.duration,
            genAudio: Boolean(vg.data?.generateAudio),
            mode: vg.data?.mode,
            imgs: images.length,
            auds: audios.length,
            audDurSum: 0,
            atImgCount: 0,
            atAudCount: 0,
            submittedModel: String(modelId || ''),
            submittedSeconds: String(vg.data?.duration ?? ''),
            status: 'PASS_GENERATED_ARCHIVED',
          });
          continue;
        }
        const rawResolution = String(vg.data?.resolution || '').trim();
        if (!hasGenerated) {
          const resErr = validateModelResolution(`${canvasName} :: ${short} (${vg.id})`, modelId, rawResolution);
          if (resErr) throw new Error(`PREFLIGHT BLOCKED on ${resErr}`);
          if (!Number.isFinite(dur) || dur < MIN_SHOT_DURATION_SEC || dur > MAX_SHOT_DURATION_SEC) {
            throw new Error(
              `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): duration=${vg.data?.duration}s out of supported range [${MIN_SHOT_DURATION_SEC}, ${MAX_SHOT_DURATION_SEC}]s.`,
            );
          }
        }
        const audDurSum = audios.reduce((s, a) => s + a.duration, 0);
        if (audDurSum > maxAudioSeconds) {
          throw new Error(`${short} audio duration sum ${audDurSum.toFixed(3)}s > ${maxAudioSeconds}s`);
        }

        let captured = null;
        const mockFetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/v1/models/catalog/toonflow-video')) {
            return new Response(JSON.stringify({ data: activeProvider.models }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ data: { version: 'v1.0.0-rc.51+video.13' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (u.endsWith('/v1/videos') && (!init?.method || init.method === 'POST')) {
            const fd = init?.body;
            const summary = { bodyType: fd?.constructor?.name || typeof fd, fields: {}, files: {} };
            let form = null;
            if (fd && typeof fd.entries === 'function') form = fd;
            else if (fd instanceof Blob) form = await new Response(fd, { headers: init.headers }).formData();
            if (form) {
              for (const [k, v] of form.entries()) {
                if (typeof v === 'string') {
                  summary.fields[k] = k === 'prompt' ? `[len=${v.length}]` : v;
                  if (k === 'prompt') summary.promptFull = v;
                } else {
                  summary.files[k] = summary.files[k] || [];
                  summary.files[k].push({ name: v.name, type: v.type, size: v.size });
                }
              }
            }
            captured = summary;
            return new Response(JSON.stringify({ code: 'offline_preflight_intercepted' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          throw new Error(`Blocked unexpected network URL in offline preflight: ${u}`);
        };
        currentCapturer = mockFetch;

        const ctx = {
          models: activeProvider.models,
          config: { apiKey: 'REDACTED-OFFLINE-PREFLIGHT-DUMMY' },
          saveTaskData: async () => {},
          tool: { fetch: mockFetch },
        };

        let realErr = null;
        try {
          await activeProvider.generateVideo.call(ctx, {
            model: modelId,
            prompt: vg.data.prompt || '',
            ratio: vg.data.ratio || '16:9',
            duration: vg.data.duration,
            resolution: vg.data.resolution || '720p',
            images,
            audios,
            videos,
            generateAudio: Boolean(vg.data.generateAudio),
            other: {},
            referenceOrder: refOrder,
          });
        } catch (err) {
          realErr = err;
        }
        if (!captured) {
          throw new Error(`PREFLIGHT FAILED BEFORE SUBMIT on ${canvasName} :: ${short} (${vg.id}): ${realErr?.message}`);
        }

        const unresolvedRef = (captured.promptFull || '').match(/\{\{\s*ref\s+\d+\s*\}\}/g);
        if (unresolvedRef) {
          throw new Error(`${short} has unresolved template refs: ${unresolvedRef.join(', ')}`);
        }
        const atImg = (captured.promptFull || '').match(/@(?:图片|image)\d+/giu) || [];
        const atAud = (captured.promptFull || '').match(/@(?:音频|audio)\d+/giu) || [];
        const fileAuds = (captured.files?.audio || captured.files?.audios || []).length;
        const fileImgs = (captured.files?.image || captured.files?.images || captured.files?.input_reference || []).length;
        if (fileAuds !== audios.length || fileImgs !== images.length) {
          throw new Error(`${short} multipart count mismatch: files=${JSON.stringify(Object.fromEntries(Object.entries(captured.files).map(([k, a]) => [k, a.length])))} != inputs(${images.length}img/${audios.length}aud)`);
        }
        if (audios.length > 0 && atAud.length === 0) {
          throw new Error(`${short} has ${audios.length} audio files but 0 @音频N/@audioN tags in compiled prompt!`);
        }
        const promptNoDlg = stripDialogueQuotes(captured.promptFull || '');
        if (effectiveMetaRegex && effectiveMetaRegex.test(promptNoDlg)) {
          const hits = promptNoDlg.match(new RegExp(effectiveMetaRegex.source, 'gu')) || [];
          throw new Error(
            `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): leaked meta/negative terms: ${hits.map(h => h.trim()).join(', ')}`,
          );
        }

        results.push({
          canvas: canvasName.slice(0, 2),
          short,
          id: vg.id,
          duration: vg.data.duration,
          genAudio: Boolean(vg.data.generateAudio),
          mode: vg.data.mode,
          imgs: fileImgs,
          auds: fileAuds,
          audDurSum: Number(audDurSum.toFixed(3)),
          atImgCount: atImg.length,
          atAudCount: atAud.length,
          submittedModel: captured.fields.model,
          submittedSeconds: captured.fields.seconds,
          status: 'PASS',
        });
      }
    }

    let negativeCheckResult = null;
    if (runNegativeCheck) {
      const sampleCtx = {
        models: activeProvider.models,
        config: { apiKey: 'REDACTED-OFFLINE-PREFLIGHT-DUMMY' },
        saveTaskData: async () => {},
        tool: { fetch: async () => { throw new Error('Should reject before fetch'); } },
      };
      let rejectedGenAudio = null;
      try {
        await activeProvider.generateVideo.call(sampleCtx, {
          model: 'seedance2.5-301010-face',
          prompt: 'test',
          ratio: '16:9',
          duration: 5,
          resolution: '720p',
          images: [{ type: 'binary', data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }],
          audios: [],
          videos: [],
          generateAudio: true,
          other: {},
        });
      } catch (e) {
        rejectedGenAudio = e.message;
      }
      if (!rejectedGenAudio || !rejectedGenAudio.includes('可选生成音轨')) {
        throw new Error(`Expected newApiVideo to reject generateAudio:true, got: ${rejectedGenAudio}`);
      }
      negativeCheckResult = { passed: true, message: rejectedGenAudio };
    }

    return { ok: true, totalNodes, results, negativeCheck: negativeCheckResult };
  } finally {
    globalThis.fetch = origGlobalFetch;
  }
}

// === studio sync --check 统一同步门禁 ===

/** 探测参考音频时长（秒）：.wav 用纯 JS 解析，.mp3/.m4a 调用本机 ffprobe。 */
export function probeAudioDurationSeconds(absPath) {
  if (/\.wav$/iu.test(absPath)) return wavDurationSeconds(absPath);
  const { ffprobe } = resolveMediaTools();
  const out = execFileSync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', absPath,
  ], { encoding: 'utf8', windowsHide: true });
  const sec = Number(String(out).trim());
  if (!Number.isFinite(sec)) throw new Error(`ffprobe 未返回有效时长: ${absPath}`);
  return sec;
}

function walkHandoffMarkdowns(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (/(?:归档|历史|旧版|退役|备份)/u.test(ent.name)) continue;
      out.push(...walkHandoffMarkdowns(abs));
    } else if (ent.isFile() && ent.name.endsWith('.md') && ent.name.includes('手点交接单')) {
      out.push(abs);
    }
  }
  return out.sort();
}

export function checkHandoffSheets(ctx, errors, warnings, passes, syncPolicy = {}, audioDurationReader = probeAudioDurationSeconds, repairEp = null) {
  const scriptDir = path.join(ctx.dir, '制作资料', '剧本');
  const prepDir = path.join(ctx.dir, '生产过程', '制作准备');
  const sheets = repairEp ? [本地路径(ctx.dir,handoffPath(repairEp))].filter(p=>fs.existsSync(p))
    : [...new Set([...walkHandoffMarkdowns(scriptDir), ...walkHandoffMarkdowns(prepDir)])].sort();
  if (!sheets.length) return;
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, syncPolicy.extraLeakedMetaPatterns || []);
  let refsChecked = 0;
  const errorCount = errors.length;
  for (const sheetAbs of sheets) {
    const relSheet = path.relative(ctx.dir, sheetAbs).replace(/\\/g, '/');
    const text = fs.readFileSync(sheetAbs, 'utf8').replace(/```[\s\S]*?```/gu, '');
    for (const m of text.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/gu)) {
      const target = (m[1] ?? m[2]).trim().split('#')[0];
      if (!target || /^(https?:|mailto:|conversation:)/i.test(target)) continue;
      if (!/\.(txt|png|jpe?g|webp|gif|bmp|avif|heic|tiff?|wav|mp3|m4a)$/iu.test(target)) continue;
      let absTarget;
      if (/^file:\/\//i.test(target)) {
        try {
          absTarget = fileURLToPath(target);
        } catch {
          errors.push(`手点交接单链接无效 (${relSheet} -> ${target})`);
          continue;
        }
      } else {
        let decoded = target;
        try { decoded = decodeURIComponent(target); } catch { /* keep raw */ }
        absTarget = path.resolve(path.dirname(sheetAbs), decoded);
      }
      refsChecked++;
      if (!fs.existsSync(absTarget) || fs.statSync(absTarget).size === 0) {
        errors.push(`手点交接单引用缺失或为空 (${relSheet} -> ${target})`);
        continue;
      }
      const ext = path.extname(absTarget).toLowerCase();
      if (ext === '.webp') {
        errors.push(`手点交接单禁用 .webp 参考图 (${relSheet} -> ${target})`);
      } else if (/^\.(?:png|jpe?g|gif|bmp|avif|heic|tiff?)$/u.test(ext)) {
        checkSubmissionImage(errors, `手点交接单 ${relSheet} -> ${target}`, absTarget);
        if (isClear4ViewPath(absTarget, syncPolicy.clear4ViewPatterns)) {
          errors.push(`手点交接单严禁使用清晰四视图原版直出 (${relSheet} -> ${target})`);
        }
        if (isHeadlessMannequinAsset(absTarget)) {
          errors.push(`手点交接单严禁使用无头空气人台/衣架服装图送模 (${relSheet} -> ${target})`);
        }
        if (Array.isArray(syncPolicy.stageAssetRules) && syncPolicy.stageAssetRules.length > 0) {
          const sheetHead = text.split(/\r?\n/u).slice(0, 12).join('\n');
          const sheetCtx = inferEpisodeAndChapterContext({ scriptText: sheetHead, epHint: relSheet });
          const nearIdx = m.index || 0;
          const prevChunk = text.slice(0, nearIdx);
          const secMatches = [...prevChunk.matchAll(/^###\s+([^\n]+)/gmu)];
          const secTitle = secMatches.length ? secMatches[secMatches.length - 1][1] : '';
          const shotMeta = extractShotStageMetadata({ title: secTitle, canvasFile: relSheet });
          const effCtx = {
            epNum: shotMeta.epNum ?? sheetCtx.epNum,
            minCh: shotMeta.minCh ?? sheetCtx.minCh,
            maxCh: shotMeta.maxCh ?? sheetCtx.maxCh,
            adoptedVersion: shotMeta.adoptedVersion,
            adoptedAssets: shotMeta.adoptedAssets,
            isFlashbackShot: shotMeta.isFlashbackShot,
          };
          const vios = evaluateStageAssetRules(absTarget, effCtx, syncPolicy.stageAssetRules, {
            isFlashbackShot: shotMeta.isFlashbackShot,
            flashbackShots: syncPolicy.flashbackShots,
          });
          for (const v of vios) {
            errors.push(`手点交接单阶段资产穿帮拦截 (${relSheet} [${v.currentContext}] -> ${path.basename(absTarget)}): ${v.reason}`);
          }
        }
      } else if (ext === '.txt') {
        const txtContent = fs.readFileSync(absTarget, 'utf8');
        const firstLine = (txtContent.split(/\r?\n/u)[0] || '').trim();
        const isMagi2 = /magi[-_]?2/i.test(absTarget) || /magi[-_]?2/i.test(firstLine);
        const resMatch = firstLine.match(/\b(480p|720p|1080p|2k|4k)\b/i);
        const resErr = validateModelResolution(
          `${relSheet} -> ${path.basename(absTarget)}`,
          isMagi2 ? 'magi-2' : '',
          resMatch ? resMatch[1] : '',
        );
        if (resErr) errors.push(resErr);
        auditSyncPromptText(`${relSheet} -> ${path.basename(absTarget)}`, txtContent, {
          effectiveMetaRe,
          errors,
          warnings,
          zhLeakMsg: true,
        });
      } else if (['.wav', '.mp3', '.m4a'].includes(ext)) {
        let sec;
        try {
          sec = audioDurationReader(absTarget);
        } catch (err) {
          errors.push(`手点交接单参考音频无法探测时长 (${relSheet} -> ${target}): ${err.message}`);
          continue;
        }
        if (sec > MAX_REF_AUDIO_SECONDS) {
          errors.push(`手点交接单参考音频超长 (${relSheet} -> ${target}): ${sec.toFixed(3)}s > ${MAX_REF_AUDIO_SECONDS}s`);
        }
      }
    }
  }
  if (refsChecked > 0 && errors.length === errorCount) {
    passes.push(`独立手点交接单预检通过：核对 ${sheets.length} 份交接单 / ${refsChecked} 条净稿与参考附件。`);
  }
}

/**
 * 独立校验专属制作补充中显式声明的「当前引用」Markdown 链接是否存在（不依赖是否存在手点交接单）。
 */
export function checkSupplementCurrentRefs(ctx, errors) {
  const suppAbs = path.join(ctx.dir, '制作资料', `${ctx.id}专属制作补充.md`);
  if (!fs.existsSync(suppAbs)) return;
  const suppText = fs.readFileSync(suppAbs, 'utf8')
    .replace(/```[\s\S]*?```/gu, '')
    .replace(/`[^`\n]+`/gu, '');
  const headingBlocks = [...suppText.matchAll(/(?:^|\n)(#{1,4})\s*[^\n]*当前引用[^\n]*(?:\n|$)([\s\S]*?)(?=\n#{1,4}\s+|$)/gu)]
    .map(m => m[0]);
  const bulletBlocks = headingBlocks.length === 0
    ? [...suppText.matchAll(/(?:^|\n)[-*]\s*(?:\*\*[^*\n]*当前引用[^*\n]*\*\*|当前引用)[^\n]*(?:\n(?:[ \t]+[-*]|\s{2,})[^\n]*)*/gu)].map(m => m[0])
    : [];
  const pickedBlocks = headingBlocks.length > 0 ? headingBlocks : bulletBlocks;
  const scanSupp = pickedBlocks.length > 0 ? pickedBlocks.join('\n') : suppText;
  for (const m of scanSupp.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/gu)) {
    const target = (m[1] ?? m[2]).trim().split('#')[0];
    if (!target || /^(https?:|mailto:|conversation:)/i.test(target)) continue;
    let absTarget;
    if (/^file:\/\//i.test(target)) {
      try { absTarget = fileURLToPath(target); } catch { errors.push(`专属制作补充链接无效 (${target})`); continue; }
    } else {
      let decoded = target;
      try { decoded = decodeURIComponent(target); } catch { /* keep raw */ }
      absTarget = path.resolve(path.dirname(suppAbs), decoded);
    }
    if (!fs.existsSync(absTarget)) {
      errors.push(`专属制作补充当前引用缺失 (制作资料/${ctx.id}专属制作补充.md -> ${target})`);
    }
  }
}

export function discoverToonflowWorkspace(projectDir, explicitWorkspace) {
  if (explicitWorkspace) {
    return path.isAbsolute(explicitWorkspace) ? explicitWorkspace : 本地路径(projectDir, explicitWorkspace);
  }
  const prepRoot = path.join(projectDir, '生产过程', '制作准备');
  if (!fs.existsSync(prepRoot)) return null;
  const ARCHIVE_DIR_RE = /归档|历史|备份|淘汰|废弃|(?:^|[\s._-])(?:bak|backup|old|archive)(?:$|[\s._-])/iu;
  const dirs = fs.readdirSync(prepRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && !ARCHIVE_DIR_RE.test(d.name));
  const canonical = dirs.find(d => /^Toonflow工作区$/iu.test(d.name));
  if (canonical) return path.join(prepRoot, canonical.name);
  for (const d of dirs) {
    const candidate = path.join(prepRoot, d.name);
    if (/toonflow/iu.test(d.name)) return candidate;
    const files = fs.readdirSync(candidate).filter(f => f.endsWith('.json'));
    const hasToonflowCanvas = files.some(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(candidate, f), 'utf8'))?.toonflowCanvas === true;
      } catch {
        return false;
      }
    });
    if (hasToonflowCanvas) return candidate;
  }
  for (const d of dirs) {
    const candidate = path.join(prepRoot, d.name);
    if (fs.existsSync(path.join(candidate, 'OiiOii短段手点入口'))) return candidate;
  }
  const withJson = dirs.find(d => fs.readdirSync(path.join(prepRoot, d.name)).some(f => f.endsWith('.json')));
  return withJson ? path.join(prepRoot, withJson.name) : null;
}

// 仅签发在线交接时要求每个目标镜头都经过所属采用分集的导演体检。
function liveCoverageError({ episodes, standaloneShots, episodeFilter }, reviewedByEpisode) {
  if (standaloneShots.length) {
    return `导演体检未覆盖独立镜头 ${standaloneShots[0].seg}，请将镜头绑定到采用分集后重新核验。`;
  }
  if (!episodes.length) return '导演体检未覆盖任何采用分集。';
  for (const ep of episodes) {
    const numbers = new Set([parseEpisodeNumber(episodeFilter), ep.epNum, parseEpisodeNumber(ep.episode)].filter(n => n != null));
    for (const { label, numbers: declared } of ep.declarations) {
      for (const n of declared) numbers.add(n);
      if (numbers.size > 1) return `集号冲突 [${ep.ownerTag} :: ${label}]：${[...numbers].join('、')}，请核对分集与镜头归属。`;
    }
    const reviewed = reviewedByEpisode.get(ep.ownerTag);
    const fullBoard = ep.scope?.repair ? ep.shots.filter(s=>ep.scope.pending.includes(s.seg))
      : [...ep.shots, ...(ep.serialTailShots || [])];
    for (const shot of fullBoard) {
      if (shot.epNum != null) numbers.add(shot.epNum);
      if (numbers.size > 1) return `集号冲突 [${ep.ownerTag} :: ${shot.seg}]：${[...numbers].join('、')}，请核对分集与镜头归属。`;
      if (!reviewed?.has(shot.seg)) return `导演体检未覆盖采用镜头 [${ep.ownerTag} :: ${shot.seg}]。`;
    }
    if (reviewed?.size !== fullBoard.length) return `导演体检镜号重复或数量不符 [${ep.ownerTag}]。`;
  }
}

/**
 * Verify SSOT integrity (`项目数据库.sqlite` + `冻结快照/`), then validate one-way compiled artifacts
 * (Toonflow local canvases + OiiOii manifests/remote) for duration, prompt SHA-256 hash, and ref IDs.
 */
export async function 同步检查(ctx, options = {}) {
  const errors = [];
  const warnings = [];
  const ssotPasses = [];

  // 1. SSOT integrity: every adopted asset version must verify cleanly against 冻结快照/ and disk source_file hash.
  const readAdopted = db => db.prepare('SELECT 资产编号, 版本号, 时间UTC FROM 采用 ORDER BY 资产编号').all();
  const adopted = readAdopted(ctx.db);
  const adoptedMap = new Map(adopted.map(r => [r.资产编号, r.版本号]));
  const adoptedSourceFiles = new Map();
  let sourceDriftChecked = 0;
  for (const row of adopted) {
    try {
      const snap = 精确版本(ctx, row.资产编号, row.版本号);
      const isSyncableSetting = snap.body?.data?.format === 'markdown'
        && Boolean(snap.body?.data?.source_file)
        && (!snap.body?.source_kind || snap.body.source_kind === '制作设定');
      if (isSyncableSetting) {
        for (const ref of snap.body?.refs || []) {
          if (!ref?.asset_id || !ref?.version) continue;
          const curUpstreamVer = adoptedMap.get(ref.asset_id);
          if (curUpstreamVer && curUpstreamVer !== ref.version) {
            errors.push(`已采用资产引用过期上游版本 (${row.资产编号}@${row.版本号} 仍锁 ${ref.asset_id}@${ref.version}，当前采用为 ${curUpstreamVer})，请运行 接入 同步设定 级联对齐`);
          }
        }
      }
      const srcRel = snap.body?.data?.source_file;
      const srcSha = snap.body?.data?.sha256;
      if (srcRel) adoptedSourceFiles.set(row.资产编号, srcRel);
      if (srcRel && srcSha) {
        sourceDriftChecked++;
        const diskAbs = 本地路径(ctx.dir, srcRel);
        if (!fs.existsSync(diskAbs)) {
          errors.push(`已采用设定磁盘文件缺失 (${row.资产编号}@${row.版本号}): ${srcRel}`);
        } else {
          const curSha = 文件摘要(diskAbs).sha256;
          if (curSha !== srcSha) {
            errors.push(`已采用设定磁盘与 SQLite 主源漂移 (${row.资产编号}@${row.版本号}): ${srcRel} (${curSha.slice(0, 12)} != ${srcSha.slice(0, 12)})，请先运行 接入 同步设定`);
          }
          if (/-STATE-\d+$/iu.test(row.资产编号) || /^STATE-/iu.test(path.posix.basename(String(srcRel).replace(/\\/g, '/')))) {
            const stateCheck = validateStateLedgerSchema(fs.readFileSync(diskAbs, 'utf8'));
            for (const se of stateCheck.errors) errors.push(`${srcRel}: ${se}`);
          }
        }
      }
    } catch (err) {
      errors.push(`主源冻结快照损坏或缺失 (${row.资产编号}@${row.版本号}): ${err.message}`);
    }
  }
  const shadowErrors = detectShadowSettingFiles(ctx.dir, adoptedSourceFiles, { strictAllGroups: true });
  errors.push(...shadowErrors);

  // Even if STATE-*.md has not yet been adopted into SQLite, validate disk STATE schema so batch runs cannot silently corrupt it
  const settingDirAbs = path.join(ctx.dir, '制作资料', '剧情与设定');
  if (fs.existsSync(settingDirAbs) && ![...adoptedSourceFiles.values()].some(sf => /^STATE-/iu.test(path.posix.basename(String(sf).replace(/\\/g, '/'))))) {
    for (const fname of fs.readdirSync(settingDirAbs).filter(f => /^STATE-.*\.md$/iu.test(f)).sort(naturalCompare)) {
      const stateCheck = validateStateLedgerSchema(fs.readFileSync(path.join(settingDirAbs, fname), 'utf8'));
      for (const se of stateCheck.errors) errors.push(`制作资料/剧情与设定/${fname}: ${se}`);
    }
  }
  if (errors.length === 0) {
    ssotPasses.push(`SSOT 主源核验通过：${adopted.length} 条采用版本与冻结快照一致（含 ${sourceDriftChecked} 份设定磁盘哈希一致）。`);
  }

  const syncPolicy = 读取项目同步规则(ctx.dir, { strict: true });
  const rawDurationReader = options.durationReader || options.audioDurationReader || probeAudioDurationSeconds;
  const audioDurCache = new Map();
  const effectiveDurationReader = (abs) => {
    const key = String(abs || '');
    if (audioDurCache.has(key)) return audioDurCache.get(key);
    const sec = rawDurationReader(abs);
    audioDurCache.set(key, sec);
    return sec;
  };

  // 1b. Independent handoff checklists, standalone Magi-2 clean prompts & project supplement current refs
  const adoptedManifests = loadAdoptedEpisodeManifests(ctx, { episodeFilter: options.集 || null });
  const repair = adoptedManifests.episodes.some(e => e.scope.repair);
  checkHandoffSheets(ctx, errors, warnings, ssotPasses, syncPolicy, effectiveDurationReader,
    repair && options.集 && adoptedManifests.episodes.length===1 ? adoptedManifests.episodes[0] : null);
  checkSupplementCurrentRefs(ctx, errors);

  // 2. Discover Toonflow + OiiOii compilation workspace
  const toonsDir = discoverToonflowWorkspace(ctx.dir, options.工作区);
  if (!toonsDir) {
    errors.push(`未找到项目 ${ctx.id} 下的 Toonflow/OiiOii 生产工作区（可通过 --工作区 指定）。`);
    return {
      状态: 'blocked',
      本地核对通过: false,
      允许付费手点: false,
      允许手点: false,
      送生成交接结论: 'blocked_by_sync',
      项目编号: ctx.id,
      主源规则: '项目数据库.sqlite + 冻结快照 为唯一主源；Toonflow 画布、OiiOii 远端、净稿清单均为单向编译产物',
      通过项: ssotPasses,
      错误: errors,
    };
  }

  // 2b. 待点关键帧（KF）出图台参考图双锁与道具防漏门禁（仅拦截尚未出图的待点 KF 节点，不误伤已出图历史台；传入 --集 时跳过其他集画布）
  {
    let kfCatalog = null;
    let pendingKfChecked = 0;
    const kfErrBefore = errors.length;
    const targetEpNum = options.集 ? parseEpisodeNumber(options.集) : null;
    for (const ent of fs.readdirSync(toonsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      if (/^00(?:\s|_|\||｜|$|首屏|预览)/iu.test(ent.name)) continue;
      if (targetEpNum !== null) {
        const canvasEpNum = parseEpisodeNumber(ent.name);
        if (canvasEpNum !== null && canvasEpNum !== targetEpNum) continue;
      }
      let canvasObj;
      try {
        canvasObj = JSON.parse(fs.readFileSync(path.join(toonsDir, ent.name), 'utf8'));
      } catch {
        continue;
      }
      if (isArchivedCanvas(ent.name, canvasObj)) continue;
      if (!Array.isArray(canvasObj?.nodes) || !canvasObj.nodes.some(n => /imageGenerationNode$/i.test(String(n?.type || '')))) {
        continue;
      }
      kfCatalog ??= buildProjectKfCatalog(ctx.dir);
      const rep = auditKeyframeImageGenNodes({
        ctx, sourceAbs: path.join(toonsDir, ent.name),
        projectDir: ctx.dir,
        canvasObj,
        catalog: kfCatalog,
        onlyPending: true,
      });
      pendingKfChecked += rep.auditedCount;
      for (const e of rep.errors) errors.push(`关键帧出图台 ${ent.name}: ${e}`);
      for (const w of rep.warnings) warnings.push(`关键帧出图台 ${ent.name}: ${w}`);
    }
    if (pendingKfChecked > 0 && errors.length === kfErrBefore) {
      ssotPasses.push(`关键帧出图台参考门禁通过：核对 ${pendingKfChecked} 个待点关键帧节点（人物双锁与道具母版齐全）。`);
    }
  }

  const oiioiiDir = options.OiiOii目录
    ? (path.isAbsolute(options.OiiOii目录) ? options.OiiOii目录 : 本地路径(ctx.dir, options.OiiOii目录))
    : path.join(toonsDir, 'OiiOii短段手点入口');
  const episodeCanvasRegex = syncPolicy.episodeCanvasPattern
    ? new RegExp(syncPolicy.episodeCanvasPattern, 'iu')
    : undefined;

  const effectiveEnableOiioii = options.OiiOii目录 ? true : syncPolicy.enableOiiOii !== false;
  const effectiveSyncPolicy = { ...syncPolicy, enableOiiOii: effectiveEnableOiioii };
  const batch = options.批次 ?? (repair && options.集 ? '返修批' : null);
  const repairPlan = batch === '返修批' ? planRepairBatch(adoptedManifests, effectiveSyncPolicy) : null;
  if (repair && options.豁免清单) throw Error('返修批不可与豁免混用');
  const heldDrafts = loadHeldDrafts(ctx, adoptedManifests, toonsDir, effectiveSyncPolicy,
    (prompt, refs) => sha256Text(compileOiiOiiPromptTags(prompt, refs)));
  let webTicket;
  if (batch === '画布首批' || (repairPlan?.locked.size && !options.offline)) {
    if (options.offline || options.豁免清单 || !effectiveEnableOiioii) {
      throw Error('画布首批只接受 Oii 在线逐镜回读，不能离线或合用豁免');
    }
    const scope = repairPlan || planOmniBatch(adoptedManifests, true, effectiveSyncPolicy);
    webTicket = await requestWebFrames(adoptedManifests.episodes[0], scope.locked, options.readWebFrames);
  }
  const allAdoptedShotsUseToonflow = adoptedManifests.allShots.length > 0
    && adoptedManifests.allShots.every(shot => resolveEpisodeShotVideoRoute(shot, effectiveSyncPolicy).platform === 'toonflow');
  const syncReport = verifyAllSync({
    toonsDir,
    heldDrafts,
    historicalTake:repairPlan?hit=>registeredTake(ctx,toonsDir,adoptedManifests.episodes[0],hit):null,
    oiioiiDir: options.OiiOii目录 ? oiioiiDir : null,
    enableOiioii: effectiveEnableOiioii,
    episodeFilter: options.集 || null,
    syncPolicy: effectiveSyncPolicy,
    requirePrimaryOiioiiManifest: !allAdoptedShotsUseToonflow,
    ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    offline: Boolean(options.offline),
    cliJs: options.cliJs,
    oiioii: options.oiioii,
    durationReader: effectiveDurationReader,
    clear4ViewPatterns: syncPolicy.clear4ViewPatterns || [],
    bannedHudBasenames: syncPolicy.bannedHudBasenames || [],
    bannedHudUriPatterns: syncPolicy.bannedHudUriPatterns || [],
    singleCardBasenames: syncPolicy.singleCardBasenames || [],
    uiMasterBasename: syncPolicy.uiMasterBasename || '',
    extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
    class1ExemptTerms: syncPolicy.class1ExemptTerms || [],
    stageAssetRules: syncPolicy.stageAssetRules || [],
    flashbackShots: syncPolicy.flashbackShots || null,
    ignoreMissingMediaFiles: new Set(syncPolicy.ignoreMissingMediaFiles || []),
  });

  // 3. Run offline newApiVideo preflight on active Toonflow episode canvases (zero network, zero cost)
  let preflight = null;
  try {
    const defaultLocalProvider = process.env.TOONFLOW_NEWAPI_PROVIDER || '';
    const providerPath = options.providerPath ?? (defaultLocalProvider && fs.existsSync(defaultLocalProvider) ? defaultLocalProvider : null);
    preflight = await runNewApiVideoPreflight({
      workspaceDir: toonsDir,
      provider: options.provider || null,
      providerPath,
      durationReader: effectiveDurationReader,
      extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
      enableOiioii: effectiveEnableOiioii,
      ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    });
  } catch (err) {
    errors.push(`Toonflow 预检失败: ${err.message}`);
  }

  // 4. Adopted Episode / Shot Manifest -> Target Destination & Content Verification
  const adoptedShotCheck = verifyAdoptedShotsAgainstTargets({
    ctx,
    totalAdoptedCount: adopted.length,
    manifests: adoptedManifests,
    batch, heldDrafts,
    webTicket,
    toonsDir,
    oiioiiDir,
    syncReport,
    syncPolicy: effectiveSyncPolicy,
  });

  // 4b. 静帧独立审图回执联动：除已有正式签发成片证明可沿用的历史静帧外，所有新图/换图须经独立复审通过（合法结构、无冲突、带审图人与依据）方可进入视频生成；任何明确退回或冲突图一律阻断
  {
    const stillReviews = 读取静帧验收记录(ctx.dir);
    const { limits, configErrors } = 读取图源限制(ctx.dir);
    for (const error of configErrors) errors.push('[静帧验收阻断] ' + error);
    if (stillReviews.error) {
      errors.push(`[静帧验收阻断] ${stillReviews.error}`);
    } else {
      let historical;
      const resolveRefSha = ref => {
        const direct = String(ref.sha256 || '').trim().toLowerCase();
        if (/^[a-f0-9]{64}$/u.test(direct)) return direct;
        // 由冻结 MEDIA 绑定的相对文件也必须核审，路径与采用镜头实物核验一致。
        try { return 文件摘要(本地路径(toonsDir, ref.rel)).sha256; }
        catch { return null; }
      };
      for (const shot of adoptedManifests.allShots) {
        if (repairPlan && !repairPlan.included.has(shot.seg)) continue;
        const seg = shot?.seg || shot?.镜号 || 'SHOT';
        for (const ref of shot?.refs || []) {
          if (ref.mediaType !== 'image') continue;
          const sha = resolveRefSha(ref);
          const name = ref?.rel || (sha ? sha.slice(0, 12) : '未命名图片');
          if (!sha) {
            errors.push(`[静帧验收阻断] ${seg} 引用图片「${name}」无法核对 SHA-256 摘要，禁止送视频生成。`);
            continue;
          }
          const episode = shot.epNum ?? shot.ep;
          const stop = 停用图源原因(stillReviews, limits, sha, episode);
          if (stop) {
            errors.push('[静帧验收阻断] ' + seg + ' 引用图片「' + name + '」' + stop);
            continue;
          }
          const frame = shot.mode === 'frame2Video' ? ['首帧','尾帧'][ref.slot - 1]
            : shot.mode === 'firstframe2Video' && ref.slot === 1 ? '首帧' : '';
          const rec = 匹配静帧验收(stillReviews, sha, { episode, seg, role: ref.role, isKeyFrame: ref.isKeyFrame, frame,
            stateIntent: ref.stateIntent, comparisonSha256: ref.comparisonSha256 });
          if (rec) {
            if (rec.scopeError) {
              errors.push('[静帧验收阻断] ' + seg + ' 引用图片「' + name + '」' + rec.scopeError);
            } else if (rec.conflict) {
              errors.push(`[静帧验收阻断] ${seg} 引用图片「${name}」在 静帧验收记录.json 中存在冲突结论（${rec.conflictDetail}），核清前禁止送视频生成。`);
            } else if (rec.rejected) {
              errors.push(`[静帧验收阻断] ${seg} 引用了独立审图已退回的图片「${name}」（${rec.note || '见静帧验收记录.json'}），请返修复审后再送视频生成。`);
            } else if (rec.approved && !rec.validApproved) {
              errors.push(`[静帧验收阻断] ${seg} 引用图片「${name}」的通过记录缺少审图人或审图依据/意见，补齐前禁止送视频生成。`);
            } else if (!rec.validApproved) {
              errors.push(`[静帧验收阻断] ${seg} 引用图片「${name}」当前状态为待审，须完成独立复审通过后再送视频生成。`);
            }
          } else {
            historical ??= 历史静帧核验(ctx, { offline: Boolean(options.offline), ffprobe: resolveMediaTools().ffprobe, warnings });
            if (historical(shot, sha)) continue;
            errors.push(`[静帧验收阻断] ${seg} 引用了未经独立复审的新静帧「${name}」（摘要 ${sha.slice(0, 12)}），新图或换图须独立复审通过并登记至 生产过程/制作准备/静帧验收记录.json 后方可付费生成。`);
          }
        }
      }
    }
  }

  const waiting = adoptedManifests.episodes.flatMap(ep => ep.scope.waiting.map(s => ({
    镜号: s.seg, 上游: s.refs[0].from, 采用版本: ep.ownerTag, 状态: '待实尾，禁止送出',
  })));
  const allErrors = [...errors, ...syncReport.错误, ...adoptedShotCheck.errors];
  if (waiting.length && options.豁免清单) allErrors.push('串行实尾分批须按完整剧本核对，禁止与补拍豁免混用。');
  if (waiting.length && !batch && syncReport.模式 !== 'offline') {
    allErrors.push('仍有串行实尾待取，不能签发整集。请指定 --集 与 --批次 全能首批 或 --批次 画布首批。');
  }
  const allWarnings = [...new Set([...warnings, ...adoptedManifests.episodes.flatMap(e=>e.priorWarnings||[]), ...(adoptedManifests?.pendingContinuity || []), ...(syncReport.warnings || syncReport.警告 || [])])];
  const allPasses = [
    ...ssotPasses,
    ...syncReport.通过项,
    ...(preflight ? [`Toonflow 预检通过：${preflight.results.length}/${preflight.totalNodes} 节点 ($0 / 0 网络)。`] : []),
    ...(adoptedShotCheck.ok
      ? [`采用镜头清单对账通过：核验版本 [${adoptedShotCheck.verifiedVersions.join(', ')}]，共 ${adoptedShotCheck.verifiedShots.length} 个镜头去向与内容哈希一致。`]
      : []),
  ];

  // 5. 联合导演分镜体检回执（消除“同步绿灯但导演体检 P0 阻断”双回执割裂风险）
  const reviewedByEpisode = new Map();
  let directorSummary = { 状态: 'not_applicable', 已检采用版本: [], P0硬阻断数: 0, P1导演预警数: 0, 阻断预览: [] };
  if (adoptedManifests.episodes.length > 0) {
    try {
      const { auditStoryboardDirecting, loadAdoptedEpStoryboardItems } = await import('./导演体检.mjs');
      const epSummaries = [];
      let totalDirP0 = 0;
      let totalDirP1 = 0;
      const dirErrorPreviews = [];
      const dirWarningPreviews = [];
      const dirMissingDialogues = [];
      for (const ep of adoptedManifests.episodes) {
        const loaded = loadAdoptedEpStoryboardItems(ctx, {
          manifests:adoptedManifests,
          assetId: ep.assetId,
          version: ep.version,
          syncPolicy: effectiveSyncPolicy,
          epFilter: options.集 || null,
        });
        if (loaded.items.length === 0) continue;
        const scriptAbs = loaded.scriptRel ? 本地路径(ctx.dir, loaded.scriptRel) : null;
        const rep = auditStoryboardDirecting({
          projectDir: ctx.dir,
          sourceAbs: null,
          scriptAbs: scriptAbs && fs.existsSync(scriptAbs) ? scriptAbs : null,
          requireScript: true,
          exemptions: options.豁免清单 || null,
          epFilter: options.集 || null,
          upstreamDialogue: loaded.upstreamDialogue,
          preloadedItems: loaded.items,
          preloadedSourceKind: loaded.sourceKind,
          sourceLabel: loaded.sourceLabel,
          sourceHint: loaded.sourceHint,
          extraErrors: (loaded.bindingErrors || []).map(msg => `[EP快照绑定失败P0] ${msg}`),
        });
        epSummaries.push(`${ep.assetId}@${ep.version}`);
        reviewedByEpisode.set(ep.ownerTag, new Set(rep.逐镜明细.map(item => item.seg)));
        totalDirP0 += rep.统计.P0硬阻断数;
        totalDirP1 += rep.统计.P1导演预警数;
        for (const de of rep.错误) {
          if (dirErrorPreviews.length < 20) dirErrorPreviews.push(`${ep.assetId}: ${de}`);
        }
        for (const dw of rep.警告) {
          if (dirWarningPreviews.length < 16) dirWarningPreviews.push(`${ep.assetId}: ${dw}`);
        }
        for (const md of rep.剧本对账?.unexemptMissingDialogues || []) {
          dirMissingDialogues.push({
            assetId: ep.assetId,
            lineNo: md.lineNo,
            scene: md.scene,
            speaker: md.speaker,
            category: md.category,
            spoken: md.spoken,
          });
        }
      }
      if (epSummaries.length > 0) {
        directorSummary = {
          状态: totalDirP0 > 0 ? 'blocked' : 'passed',
          已检采用版本: epSummaries,
          P0硬阻断数: totalDirP0,
          P1导演预警数: totalDirP1,
          阻断预览: dirErrorPreviews,
          ...(dirWarningPreviews.length > 0 ? { 预警预览: dirWarningPreviews } : {}),
          ...(dirMissingDialogues.length > 0 ? { 漏拍台词明细: dirMissingDialogues } : {}),
        };
        if (totalDirP0 > 0) {
          allWarnings.push(
            `[联合导演体检未核销P0] 当前采用分集存在 ${totalDirP0} 条导演分镜体检 P0 阻断（${dirErrorPreviews.slice(0, 2).join('；')}），正式付费生成前须先核销或通过 --豁免清单 提供留用镜台词证明`,
          );
        }
      }
    } catch (dirErr) {
      directorSummary = {
        状态: 'blocked',
        已检采用版本: [],
        P0硬阻断数: 1,
        P1导演预警数: 0,
        阻断预览: [`联合导演体检异常: ${dirErr.message}`],
      };
    }
  }

  const isOffline = syncReport.模式 === 'offline';
  const directorReady = directorSummary.状态 !== 'blocked';
  if (!isOffline && directorReady && !allErrors.length) {
    const issue = liveCoverageError(adoptedManifests, reviewedByEpisode);
    if (issue) allErrors.push(issue);
    else {
      // 原只读事务在 WAL 下仍会读到旧快照，签发前用新连接确认项目与采用版本。
      try {
        const { 运行项目 } = await import('./项目.mjs');
        const unchanged = 运行项目(path.resolve(ctx.dir, '../..'), ctx.id, false, latest =>
          latest.uuid === ctx.uuid && JSON.stringify(readAdopted(latest.db)) === JSON.stringify(adopted));
        if (!unchanged) allErrors.push('同步期间项目或采用版本发生变更，请重新执行在线同步。');
      } catch (err) {
        allErrors.push(`无法复核最新采用版本：${err.message}`);
      }
    }
  }
  const ok = allErrors.length === 0;
  const handoffConclusion = !ok
    ? 'blocked_by_sync'
    : (!directorReady
      ? 'blocked_by_director_qa'
      : (isOffline ? 'local_verified_offline_only' : 'technical_verified'));

  const result = {
    状态: (ok && directorReady) ? 'checked' : 'blocked',
    本地核对通过: ok,
    技术核验通过: handoffConclusion === 'technical_verified',
    过词确认: '待主创核对', 付费授权: false, 实际提交: '未核实',
    允许付费手点: false,
    允许手点: false,
    送生成交接结论: handoffConclusion,
    导演体检摘要: directorSummary,
    ...(waiting.length ? { 串行待取: waiting } : {}),
    ...(repair ? { 分集范围: adoptedManifests.episodes.map(ep => ({ 采用版本: ep.ownerTag, ...describeScope(ep.scope) })) } : {}),
    ...(batch ? {
      批次: batch,
      仅限镜号: ok && directorReady ? adoptedShotCheck.verifiedShots.map(s => s.seg) : [],
      ...(adoptedShotCheck.webFrames ? { 网页锁帧核验: adoptedShotCheck.webFrames } : {}),
      批外锁帧镜头: adoptedShotCheck.excludedLocks || [],
      整集放行: false,
    } : {}),
    项目编号: ctx.id,
    模式: syncReport.模式,
    返修成本: adoptedManifests.episodes.map(ep => ({ 版本:ep.ownerTag, ...ep.attemptCosts })),
    主源规则: '项目数据库.sqlite + 冻结快照 为唯一主源；Toonflow 画布、OiiOii 远端、净稿清单均为单向编译产物，禁止反向写回',
    工作区目录: toonsDir,
    远端空间ID: syncReport.远端空间ID,
    当前积分: syncReport.当前积分,
    核验采用版本: adoptedShotCheck.verifiedVersions,
    已核镜头数: adoptedShotCheck.verifiedShots.length,
    已核镜头: adoptedShotCheck.verifiedShots,
    摘要: {
      采用资产数: adopted.length,
      采用分集数: adoptedManifests.adoptedEpCount,
      采用镜头数: adoptedShotCheck.verifiedShots.length,
      Toonflow活跃视频段数: syncReport.摘要.Toonflow活跃视频段数,
      OiiOii分段数: syncReport.摘要.OiiOii分段数,
      警告数: allWarnings.length,
      错误数: allErrors.length,
    },
    通过项: allPasses,
    警告: allWarnings,
    提示: syncReport.提示 || [],
    错误: allErrors,
    Toonflow明细: syncReport.Toonflow明细,
    OiiOii明细: syncReport.OiiOii明细,
  };
  Object.defineProperty(result, 'warnings', { value: allWarnings, enumerable: false });
  return result;
}
