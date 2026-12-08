import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  extractSegFromLabel,
  isNodeNonEmptyOrSubmitted,
  isPlaceholderOiioiiUri,
  orderIncomingEdges,
  resolveSourceOutput,
  runOiioii,
} from './build_oiioii_workspace.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 格式化分段超限明细 } from './镜头正文.mjs';
import {
  evaluateStageAssetRules,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  naturalCompare,
  parseEpisodeNumber,
} from './连戏与批处理门禁.mjs';
import {
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';
import {
  inspectToonflowNodeLifecycle,
  isOiioiiActiveTaskStatus,
  isOiioiiGeneratedEntry,
  isOiioiiPendingEntry,
  isOiioiiRetiredEmptyStatus,
  isOiioiiRetiredStatus,
  routeVideoShotPlatform,
  SHORT_SHOT_THRESHOLD_SEC,
} from './分集派生与核验.mjs';

/** 单节点参考音频（音色样音）总长上限，唯一真源：配置/提示词策略.json 「参考音频总长上限秒」。 */
export const MAX_REF_AUDIO_SECONDS = Number(DEFAULT_PROMPT_POLICY.参考音频总长上限秒) || 15.0;

export const PROMPT_LENGTH_LIMITS = Object.freeze({
  创作硬顶: DEFAULT_PROMPT_POLICY.创作硬顶 ?? 4000,
  目标长度上限: DEFAULT_PROMPT_POLICY.目标长度上限 ?? 4500,
  本地长度上限: DEFAULT_PROMPT_POLICY.本地长度上限 ?? 5000,
});

export function validatePromptLength(label, promptText, errors, warnings, limits = PROMPT_LENGTH_LIMITS, tips = null) {
  const text = String(promptText ?? '');
  if (!text.trim()) return;
  const report = 统计提示词分段预算(text, limits);
  const totalLen = Math.max(report.长度.正文UTF16, report.长度.JSON字段UTF16);
  const creationCap = limits.创作硬顶 ?? 4000;
  if (report.状态 === 'blocked') {
    errors.push(格式化分段超限明细(report, label));
  } else if (totalLen > creationCap) {
    warnings.push(`${label} 提示词长度 ${totalLen} 字（正文 ${report.长度.正文UTF16} / JSON ${report.长度.JSON字段UTF16}）超出创作硬顶 ${creationCap} 字。`);
  }
  if (Array.isArray(tips) && Array.isArray(report.优化建议) && report.优化建议.length) {
    for (const tip of report.优化建议) tips.push(`${label}: ${tip}`);
  }
}

const BUILTIN_LEAKED_META_WORDS = Object.freeze([
  '后期安全区', '后期贴图', '后期合成', '后期叠', '后期压字', '后期配音', '后期剪辑', '剪辑拼接', '安全区留白', '字幕安全区',
  'LIVE角标', '台标角标', '直播角标', '观众字幕', '付费语音', '画外观众', '直播画外', '色彩校正', '畸变校正', '旧标题残留',
  '旧版提示词', '旧版设定', '样音', '台词复读', '不生字幕', '仅取音色', '左栏面特', '正侧背定体态', '确保字迹',
  '严禁生成', '严禁出现', '绝不生成', '切勿生成', '禁止生成', '防污染', '干净底图', '实心白块', '黑条边栏',
  '直播蓝框', '眼部自发光', '蜡像感', '塑料蜡像', '起势预载', '发力逼近', '接触释放', '余力传导', '制动收势', '制动接招',
]);

const escapeRegexLiteral = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 通用泄露元词表唯一真源：配置/提示词策略.json 「通用泄露元词表」；缺失时回退内置表。 */
export const LEAKED_META_WORDS = Object.freeze(
  (Array.isArray(DEFAULT_PROMPT_POLICY.通用泄露元词表) && DEFAULT_PROMPT_POLICY.通用泄露元词表.length
    ? DEFAULT_PROMPT_POLICY.通用泄露元词表
    : BUILTIN_LEAKED_META_WORDS).map(s => String(s).trim()).filter(Boolean),
);

// 结构型元词（含上下文判定，无法用纯词表表达）：2D 飘字、无任何字幕/水印/UI、画面无任何文字、留安全区、严禁穿模/变形等、不生成X、作为段落标签的「空当/强调」。
const STRUCTURAL_LEAKED_META_SOURCE = String.raw`2D\s*飘字|(?:留|留出|预留|顶部|底部|四周|边缘|角落)[^，。；\n]{0,6}安全区|(?:严禁|禁止|切勿|绝不)(?:穿模|变形|崩坏|崩脸|多手|多指|乱切|切镜|叠字|字幕|水印|角标|UI|贴图)|无任何(?:字幕|水印|角标|台标|UI|贴片|边框|画外)|(?:画面|屏幕|四周|顶底|边缘|角落|镜头|全片)[^，。；\n]{0,8}无任何文字|不生成(?:字幕|文字|UI|角标|音效|BGM)|(?:[【\[（(]\s*(?:[^】\]）)\r\n]{0,16}[|｜\s·\-—])?(?:空当|强调)\s*[】\]）)]|[|｜]\s*(?:空当|强调)(?:\s*[|｜:：—\-】\]）)\r\n]|$)|(?:^|[\r\n;；。\s【\[（(]|(?:\d+|[①②③④⑤⑥⑦])[.)、．\s]*)(?:\*{1,2})?(?:空当|强调)(?:\*{1,2})?\s*[:：|｜])`;

export const DEFAULT_LEAKED_META_RE = new RegExp(
  `${LEAKED_META_WORDS.map(escapeRegexLiteral).join('|')}|${STRUCTURAL_LEAKED_META_SOURCE}`,
  'u',
);

const FRAGMENT_RANGE_SOURCE = typeof DEFAULT_PROMPT_POLICY.碎秒表正则 === 'string' && DEFAULT_PROMPT_POLICY.碎秒表正则
  ? DEFAULT_PROMPT_POLICY.碎秒表正则
  : String.raw`(\d+(?:\.\d+)?)\s*[–—~～\-]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)`;
const FRAGMENT_MIN_SPAN = Number(DEFAULT_PROMPT_POLICY.碎秒最小跨度秒) || 1;

/**
 * 找出提示词中跨度 < 最小跨度（默认 1s）的按秒碎时间段（如 `0–0.4s`）。
 * 规则来自 配置/提示词策略.json 「碎秒表正则」「碎秒最小跨度秒」；返回命中原文数组。
 */
export function findFragmentSecondRanges(text, { source = FRAGMENT_RANGE_SOURCE, minSpan = FRAGMENT_MIN_SPAN } = {}) {
  const seen = new Set();
  const hits = [];
  const cleaned = stripDialogueQuotes(String(text ?? ''))
    .replace(/(?:持续|定格|维持|悬停|停留|微顿|停顿|喘息|屏息|凝滞|静默|留白|约|大约|精剪取|裁取|截取)\s*\d+(?:\.\d+)?\s*[–—~～\-]\s*\d+(?:\.\d+)?\s*(?:s|秒)/gu, ' ');
  const re = new RegExp(source, 'gu');
  for (const m of cleaned.matchAll(re)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && end - start < minSpan) {
      const hit = m[0].trim();
      if (!seen.has(hit)) {
        seen.add(hit);
        hits.push(hit);
      }
    }
  }
  return hits;
}

export const DEFAULT_CLEAR_4VIEW_REGEX = /清晰四视图/u;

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
  if (!baseRegex) return null;
  const extras = (extraPatterns || []).map(s => String(s || '').trim()).filter(Boolean);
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
  if (/_(?:脸部特写|正面全身|侧面全身|背面全身|face|front|side|back)(?:_面部模糊)?\.(?:png|jpe?g|webp)$/iu.test(base)) {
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
        const refFiles = [];
        let edgeError = null;
        try {
          const ordered = orderIncomingEdges(n, cv.edges || []);
          for (const edge of ordered) {
            const src = nodeMap.get(edge.source);
            const slot = resolveSourceOutput(src, edge, label);
            if (slot.mediaType !== 'text') {
              const abs = path.resolve(toonsDir, slot.rel);
              if (!fs.existsSync(abs)) {
                throw new Error(`Missing source file: ${slot.rel}`);
              }
              refFiles.push({ mediaType: slot.mediaType, rel: slot.rel });
              if (slot.mediaType === 'audio') {
                audSum += durationReader(abs);
              }
            }
          }
          const refNums = [...new Set([...prompt.matchAll(/\{\{ref\s+(\d+)\}\}/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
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
        if (isHeadlessMannequinAsset(promptNoDlg)) {
          errors.push(`${jf} ${seg} [无头服装人台禁送模拦截]: 提示词引用无头空气人台/衣架服装图（仅供静态换装，严禁送入视频模型）`);
        }
        for (const rf of refFiles) {
          if (rf.mediaType !== 'image') continue;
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
          const resErr = validateModelResolution(`${jf} ${seg}`, modelId, rawResolution);
          if (resErr) errors.push(resErr);
          validatePromptLength(`${jf} ${seg}`, prompt, errors, warnings, { ...PROMPT_LENGTH_LIMITS, durationSec: dur }, tips);
          const fragHits = findFragmentSecondRanges(prompt);
          if (fragHits.length) {
            errors.push(`${jf} ${seg} 包含跨度 < 1s 的碎秒表时间段（按动作节拍合并）: ${fragHits.join(',')}`);
          }
          const class1Hits = scanClass1SpecialSubjects(prompt, class1ExemptTerms);
          if (class1Hits.length) {
            errors.push(`${jf} ${seg} 触犯一类特殊题材现实标识（防提级阻断）: ${class1Hits.join(',')}`);
          }
          const deadlineHits = [...scanConcreteVisualDeadlines(promptNoDlg), ...scanConcreteTextDeadlines(prompt)];
          if (deadlineHits.length) {
            errors.push(`${jf} ${seg} 触犯具体画面/文本死线: ${[...new Set(deadlineHits)].join(',')}`);
          }
        }
        const allowShortInToonflow = Boolean(n.data?.allowShortSeedance || n.data?.allowShortInToonflow);
        vgDetails.push({
          canvas: jf,
          nodeId: n.id,
          seg,
          epNum: canvasEpNum,
          duration: dur,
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
} = {}) {
  const effectiveOffline = offline !== undefined ? Boolean(offline) : (!requireLiveRemote && liveAssets == null);
  const effectiveMetaRegex = buildLeakedMetaRegex(leakedMetaRegex, extraLeakedMetaPatterns);
  const bannedHudUriRegex = buildLeakedMetaRegex(/user_uploaded/i, bannedHudUriPatterns);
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
      if (!Number.isFinite(d) || d < 4 || d > 30) {
        errors.push(`${label}: OiiOii node duration=${entry.duration}s out of supported range [4, 30]s.`);
      } else if (isOiioiiPendingEntry(entry) && routeVideoShotPlatform({ duration: d, enableOiioii: true }) !== 'oiioii') {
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
      if (liveById && live && (live.status !== 'empty' || live.uri)) {
        errors.push(`Retired empty node ${segLabel} (${entry.oiioiiAssetId}) unexpectedly changed: status=${live.status}`);
      }
      segDetails.push({
        seg: segLabel,
        assetId: entry.oiioiiAssetId,
        status: entry.status,
        duration: entry.duration,
        refUrisCount: (entry.refUris || []).length,
        matched: !liveById || !live || (live.status === 'empty' && !live.uri),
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
    const compRes = String(compNode.generation_config?.resolution || entry.resolution || '').trim();
    const compModel = compNode.generation_config?.model_version || compNode.generation_config?.mcp_method_name || entry.model || '';
    const resErr = validateModelResolution(segLabel, compModel, compRes);
    if (resErr) errors.push(resErr);
    const entryDur = Number(entry.duration);
    if (compDur !== entryDur) {
      errors.push(`${segLabel}: drafts_result duration=${entryDur} != composition duration=${compDur}`);
    }

    const expectedRefs = Array.isArray(entry.refUris) ? entry.refUris : [];
    const compRefs = (compNode.references || []).map(r => r.uri);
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
      if (expectedRefs.every(u => reverseUploadCache.has(u))) {
        effectiveLocalPaths = expectedRefs.map(u => reverseUploadCache.get(u));
      } else {
        errors.push(`${segLabel}: drafts_result entry missing refLocalPaths (and uploadCache has no local path mapping) for ${expectedRefs.length} bound reference(s)`);
      }
    }
    if (Array.isArray(effectiveLocalPaths)) {
      if (effectiveLocalPaths.length !== expectedRefs.length) {
        errors.push(`${segLabel}: refLocalPaths count ${effectiveLocalPaths.length} != refUris count ${expectedRefs.length}`);
      }
      for (let i = 0; i < effectiveLocalPaths.length; i++) {
        const rel = effectiveLocalPaths[i];
        const uri = expectedRefs[i];
        if (uploadCache && Object.keys(uploadCache).length > 0 && uploadCache[rel] !== uri) {
          errors.push(`${segLabel}: upload cache mismatch for ${rel} (${uploadCache[rel]} != ${uri})`);
        }
        if (toonsDir) {
          const abs = path.resolve(toonsDir, rel);
          if (!fs.existsSync(abs)) {
            errors.push(`${segLabel}: missing local reference file ${rel}`);
          } else if (uri?.startsWith('hogi://audio/')) {
            audSum += durationReader(abs);
          }
        }
        if (!uri || uri.startsWith('hogi://image/')) {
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

    const canonicalPrompt = compileOiiOiiPromptTags(compNode.prompt, expectedRefs);
    const expectedPromptHash = sha256Text(canonicalPrompt);
    validatePromptLength(segLabel, canonicalPrompt, errors, warnings);
    const fragHits = findFragmentSecondRanges(canonicalPrompt);
    if (fragHits.length) {
      errors.push(`${segLabel}: 包含跨度 < 1s 的碎秒表时间段（按动作节拍合并）: ${fragHits.join(',')}`);
    }

    const promptNoDlg = stripDialogueQuotes(canonicalPrompt);
    if (effectiveMetaRegex && effectiveMetaRegex.test(promptNoDlg)) {
      const hits = promptNoDlg.match(new RegExp(effectiveMetaRegex.source, 'gu')) || [];
      errors.push(`${segLabel}: leaked meta/negative terms in prompt: ${hits.join(',')}`);
    }
    const oiioiiClass1Hits = scanClass1SpecialSubjects(canonicalPrompt, class1ExemptTerms);
    if (oiioiiClass1Hits.length) {
      errors.push(`${segLabel}: 触犯一类特殊题材现实标识（防提级阻断）: ${oiioiiClass1Hits.join(',')}`);
    }
    const oiioiiDeadlineHits = [...scanConcreteVisualDeadlines(promptNoDlg), ...scanConcreteTextDeadlines(canonicalPrompt)];
    if (oiioiiDeadlineHits.length) {
      errors.push(`${segLabel}: 触犯具体画面/文本死线: ${[...new Set(oiioiiDeadlineHits)].join(',')}`);
    }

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
    let remoteMatched = true;
    if (liveById) {
      if (!live) {
        errors.push(`Remote OiiOii workspace missing empty node ${segLabel} (${entry.oiioiiAssetId})`);
        remoteMatched = false;
      } else {
        const remoteState = isNodeNonEmptyOrSubmitted(live);
        if (live.status !== 'empty' && remoteState.nonEmpty) {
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
      if (rStatus === 'empty' && rPrompt.length > 0) {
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

export function verifyAllSync({
  toonsDir,
  oiioiiDir = null,
  enableOiioii = undefined,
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
} = {}) {
  const actualOiioiiDir = oiioiiDir || path.join(toonsDir, 'OiiOii短段手点入口');
  const resolvedActiveOiioii = path.resolve(actualOiioiiDir);
  const siblingManifestDirs = [];
  if (toonsDir && fs.existsSync(toonsDir)) {
    for (const ent of fs.readdirSync(toonsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (/(?:归档|历史|旧版|退役|备份)/u.test(ent.name)) continue;
      if (/^(?:OiiOii|Magi)/iu.test(ent.name)) {
        const candidate = path.join(toonsDir, ent.name);
        if (path.resolve(candidate) !== resolvedActiveOiioii) {
          siblingManifestDirs.push(candidate);
        }
      }
    }
  }
  siblingManifestDirs.sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));

  const primaryDirShouldCheck = enableOiioii !== undefined
    ? (Boolean(enableOiioii) && (Boolean(oiioiiDir) || fs.existsSync(actualOiioiiDir) || siblingManifestDirs.length === 0))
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
    const mdNames = fs.existsSync(dir) ? pickOiioiiChecklistMarkdowns(fs.readdirSync(dir)) : [];
    const mdText = mdNames.length ? fs.readFileSync(path.join(dir, mdNames[0]), 'utf8') : null;
    return { dir, isSibling, labelPrefix, draftsResult: dr, composition: comp, uploadCache: cache, checklistMarkdown: mdText, parseFailed };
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
    if (!vg.hasGenerated && (!Number.isFinite(vg.duration) || vg.duration < 4 || vg.duration > 30)) {
      duplicateErrors.push(
        `${vg.canvas} ${vg.seg}: duration=${vg.duration}s out of supported range [4, 30]s.`,
      );
    } else if (!vg.hasGenerated && routeVideoShotPlatform({
      duration: vg.duration,
      targetChannel: vg.targetChannel,
      allowShortInToonflow: vg.allowShortInToonflow,
      enableOiioii: shouldCheckOiioii,
    }) === 'oiioii') {
      duplicateErrors.push(
        `${vg.canvas} ${vg.seg}: Toonflow pending node duration=${vg.duration}s < ${SHORT_SHOT_THRESHOLD_SEC}s (<${SHORT_SHOT_THRESHOLD_SEC}s short clips must be routed to OiiOii Magi-2 1080p; set data.allowShortSeedance=true only for intentional Toonflow exceptions).`,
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
      });
      combinedErrors.push(...singleRes.errors);
      combinedWarnings.push(...singleRes.warnings);
      combinedPasses.push(...singleRes.passes.map(p => (bundle.labelPrefix ? `${bundle.labelPrefix}${p}` : p)));
      combinedSegDetails.push(...singleRes.segDetails);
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

  const result = {
    状态: ok ? 'checked' : 'blocked',
    允许手点: ok,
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

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'toons-dir': { type: 'string' },
      'oiioii-dir': { type: 'string' },
      offline: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values['toons-dir']) {
    console.log('Usage: node 工作室/源码/verify_all_sync.mjs --toons-dir <dir> [--oiioii-dir <dir>] [--offline] [--json]');
    process.exit(values.help ? 0 : 1);
  }
  const report = verifyAllSync({
    toonsDir: path.resolve(values['toons-dir']),
    oiioiiDir: values['oiioii-dir'] ? path.resolve(values['oiioii-dir']) : null,
    offline: values.offline,
  });
  if (values.json) {
    process.stdout.write(JSON.stringify(report) + '\n');
  } else {
    for (const p of report.通过项) console.log('[PASS]', p);
    for (const e of report.错误) console.error('[FAIL]', e);
    console.log(report.允许手点 ? 'ALL SYNC CHECKS PASSED (ALLOW CLICK)' : `SYNC BLOCKED WITH ${report.错误.length} ERROR(S)`);
  }
  if (!report.允许手点) process.exit(1);
}
