import { MAX_WEB_ATTACHMENTS_PER_BATCH, MAX_WEB_SINGLE_FILE_BYTES, MAX_WEB_VIDEO_SECONDS_PER_BATCH } from './红队网页桥/附件预算.mjs';
import { auditReviewReply, auditSceneChange, isDanmakuFooterTag, isEndStateTag, readFirstLook } from './红队网页桥/回执核验.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { SHA, 文件摘要, 本地路径, 写入派生文稿, 安全输出路径, 解析项目输入路径, 读取项目同步规则 } from './存储.mjs';
import { resolveMediaBinaries } from './后期/环境与锁.mjs';
import { shotMode, inferRefIsKeyFrame, frameUse, framePosition, layoutLockConflict, extractLayoutStem, refCharacterIds } from './参考图用途.mjs';
import { evidenceContract, reviewEvidence, evidenceHandoff, reviewHandoff, handoffNotes, observation } from './审片交接核验.mjs';
import { repairReason } from './返修决策.mjs';
import {
  describeEffectiveEpisodeRouting,
  inspectToonflowNodeLifecycle,
  isHappyWanOiioiiPolicy,
  isLegacyMagi2OiioiiPolicy,
  isOiioiiActiveTaskStatus,
  isOiioiiRetiredStatus,
  resolveEpisodeShotVideoRoute,
} from './分集派生与核验.mjs';
import { 解析主源设定文件列表 } from './编剧备稿.mjs';
import { 分章复核器 } from './原文.mjs';
import {
  arabicNumberToChineseReading,
  classifyScreenplayDanmakuQuoteLine,
  countPureSpokenChars,
  DANMAKU_H2_RE,
  FOOTER_H2_RE,
  SOURCE_MAP_H2_RE,
  EXCLUDED_BLIND_FOOTER_H2_RE,
  H3_SCENE_RE,
  NON_SCENE_H2_RE,
  normalizeLF,
  parseDialogueLine,
  parseScreenplayMarkdown,
  publicDisplayRisks, classifyDialogueMode,
  PUNCT_AND_SPACE_RE,
  resolveCanonicalSceneTarget,
  WRAPPER_BODY_H2_RE,
} from './剧本解析.mjs';

export {
  arabicNumberToChineseReading,
  countPureSpokenChars,
  normalizeLF,
  parseDialogueLine,
  PUNCT_AND_SPACE_RE,
};
import {
  buildLeakedMetaRegex,
  compileOiiOiiPromptTags,
  DEFAULT_LEAKED_META_RE,
  findFragmentRun,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  PROMPT_LENGTH_LIMITS,
  probeAudioDurationSeconds,
  resolveOiioiiConfigModelFamily,
  sha256Text,
  stripDialogueQuotes,
  validateModelResolution,
  validatePromptLength,
  wavDurationSeconds,
} from './同步检查.mjs';
import { extractSegFromLabel, orderIncomingEdges, resolveSourceOutput } from './分集派生与核验.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 剥离参考职责头, 扫描镜头导演信号 } from './镜头正文.mjs';
import {
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';
import {
  containsFutureChapterRef, episodeTiming,
  isPreFilledUnshotStateRow,
  isPrivateVoiceMode,
  loadAdoptedStateLedger,
  matchesEpisodeBoundary,
  matchesEpisodeFilter,
  naturalCompare,
  parseZhOrArabicInt,
  ZH_OR_ARABIC_NUM_PATTERN,
} from './连戏与批处理门禁.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const SCRIPT_REVIEW_OPENING =
  '这是本集漫剧的分场剧本草稿，请使用漫剧剧本审校助手帮我审校并润色台词：先按两步审阅法独立审阅剧本正文，再核对原著参考片段，最后按约定格式输出修订 Patch 块。';

export const SCRIPT_ATTACHMENT_OPENING =
  '附件中已上传本集漫剧的【剧集微封与待审剧本正文】和【原著参考片段】。请使用漫剧剧本审校助手按两步审阅法审校：先独立阅读剧本附件评估节奏、逻辑与台词口语化，再对照原著参考附件核对精彩对白与亮点还原，最后按约定格式输出可回填的 <<<SCRIPT_PATCH>>> 修订块。';

export const STORYBOARD_REVIEW_OPENING =
  '这是本集漫剧的视频分镜提示词草稿，请使用漫剧分镜质检助手帮我核查优化：重点检查按场戏内容分流（HappyWan / Seedance 2.5）、说话语速窗口、参考素材槽位、画面构图留白与表述纯净度，并按约定格式输出可回填的 <<<SHOT_PATCH>>> 修订块。';

export const SCRIPT_ENGINEERING_LEAK_RE =
  /(?:(?:焦距|焦段|等效|镜头)\s*(?:14|16|18|24|28|35|50|65|85|105|135)\s*mm\b(?![\s　]*(?:螺|钢|铁|管|绳|板|钉|扳手|口径|机炮|炮|弹|刃|刀))|\b(?:14|16|18|24|28|35|50|65|85|105|135)\s*mm\s*(?:镜头|焦段|焦距|广角|定焦|长焦|微距|(?:大|极|中|超)?(?:特写|远景|全景|中景|近景)|缓推|急推|跟拍|环绕|固定|切))|\b(?:EP\d+-(?:SEG|NEW|SUP|S)\d+[A-Z]{0,2}|SEG\d{2,}|MEDIA-\d+|UI_M\d+|OpenFilm|BreezeBlue|HappyWan|Magi-?2|Seedance|ov_live_hud|live_hud|loc_badge|sys_bar|track_vo_\w+|timeline\.json|film\.html)\b|@(?:图片|音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\}|防穿模/iu;

const DEFAULT_FOREIGN_DANMAKU_RE = /\[(?:西方|外网|海外)[^\]]*\]|洋腔|塑料中文/u;

const DEFAULT_COSTUME_LOCK_KEYWORDS = ['衣装', '服装锁定', '造型', '禁换装'];
const DEFAULT_AUDIT_REDLINE_KEYWORDS = ['禁鲜红人血', '禁开膛破肚', '禁露点走光', '严禁提前', '遮挡', '借位'];

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLiteralUnionRegex(terms, flags = 'u') {
  const unique = [...new Set((terms || []).map(s => String(s ?? '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!unique.length) return null;
  return new RegExp(unique.map(escapeRegExp).join('|'), flags);
}

function buildMixedPatternRegex(entries, fallbackRe = null, flags = 'u') {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return fallbackRe;
  const parts = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (clean) parts.push(escapeRegExp(clean));
    } else if (item && typeof item === 'object' && typeof item.pattern === 'string' && item.pattern.trim()) {
      parts.push(`(?:${item.pattern.trim()})`);
    }
  }
  return parts.length ? new RegExp(parts.join('|'), flags) : fallbackRe;
}

export function resolveBlindReviewRedactions(syncPolicy = {}) {
  const raw = syncPolicy?.blindReviewRedactions && typeof syncPolicy.blindReviewRedactions === 'object'
    ? syncPolicy.blindReviewRedactions
    : {};
  const normalizeList = val => (Array.isArray(val) ? val.map(x => String(x ?? '').trim()).filter(Boolean) : []);

  const privateSystemLeakTerms = normalizeList(raw.privateSystemLeakTerms);
  const publicExemptSpeakers = normalizeList(raw.publicExemptSpeakers);
  const rawSensitiveOriginTerms = normalizeList(raw.rawSensitiveOriginTerms);
  const foreignDanmakuPatterns = Array.isArray(raw.foreignDanmakuPatterns) ? raw.foreignDanmakuPatterns : [];
  const foreignDanmakuDisplayTerms = normalizeList(raw.foreignDanmakuDisplayTerms).length
    ? normalizeList(raw.foreignDanmakuDisplayTerms)
    : foreignDanmakuPatterns.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean);
  const costumeLockKeywords = normalizeList(raw.costumeLockKeywords);
  const auditRedlineKeywords = normalizeList(raw.auditRedlineKeywords);

  const effectiveCostumeKeywords = costumeLockKeywords.length ? costumeLockKeywords : DEFAULT_COSTUME_LOCK_KEYWORDS;
  const effectiveAuditKeywords = auditRedlineKeywords.length ? auditRedlineKeywords : DEFAULT_AUDIT_REDLINE_KEYWORDS;

  const objectiveLockReplacements = Array.isArray(raw.objectiveLockReplacements)
    ? raw.objectiveLockReplacements
      .filter(p => (Array.isArray(p) && p[0]) || (p && typeof p === 'object' && p.source))
      .map(p => (Array.isArray(p) ? [String(p[0]), String(p[1] ?? '')] : [String(p.source), String(p.target ?? p.replace ?? '')]))
    : [];

  const worldFallbackPairs = Array.isArray(raw.worldFallbackPairs)
    ? raw.worldFallbackPairs
      .filter(p => p && typeof p === 'object' && p.source && p.target)
      .map(p => ({ source: String(p.source), target: String(p.target) }))
    : [];

  const novelSliceReplacements = Array.isArray(raw.novelSliceReplacements)
    ? raw.novelSliceReplacements
      .filter(p => (Array.isArray(p) && p[0]) || (p && typeof p === 'object' && p.source))
      .map(p => (Array.isArray(p) ? [String(p[0]), String(p[1] ?? '')] : [String(p.source), String(p.target ?? p.replace ?? '')]))
    : [];

  const roleSnippetReplacements = Array.isArray(raw.roleSnippetReplacements)
    ? raw.roleSnippetReplacements.filter(r => r && typeof r === 'object' && (r.pattern || r.source))
    : [];

  const futureArcGuards = Array.isArray(raw.futureArcGuards)
    ? raw.futureArcGuards
      .filter(g => g && typeof g === 'object' && Number.isFinite(Number(g.beforeChapter)) && typeof g.pattern === 'string' && g.pattern.trim())
      .map(g => ({
        beforeChapter: Number(g.beforeChapter),
        re: new RegExp(g.pattern.trim(), g.flags || 'u'),
      }))
    : [];

  return {
    configured: Boolean(syncPolicy?.blindReviewRedactions && typeof syncPolicy.blindReviewRedactions === 'object'),
    privateSystemLeakTerms,
    privateSystemLeakRe: buildLiteralUnionRegex(privateSystemLeakTerms),
    publicExemptSpeakers,
    publicExemptSet: new Set(publicExemptSpeakers),
    rawSensitiveOriginTerms,
    rawSensitiveOriginRe: buildLiteralUnionRegex(rawSensitiveOriginTerms),
    foreignDanmakuPatterns,
    foreignDanmakuDisplayTerms,
    foreignDanmakuRe: buildMixedPatternRegex(foreignDanmakuPatterns, DEFAULT_FOREIGN_DANMAKU_RE),
    costumeLockKeywords: effectiveCostumeKeywords,
    costumeLockRe: buildLiteralUnionRegex(effectiveCostumeKeywords),
    auditRedlineKeywords: effectiveAuditKeywords,
    auditRedlineRe: buildLiteralUnionRegex(effectiveAuditKeywords),
    objectiveLockReplacements,
    worldFallbackPairs,
    novelSliceReplacements,
    roleSnippetReplacements,
    futureArcGuards,
    class1ExemptTerms: normalizeList(syncPolicy?.class1ExemptTerms),
  };
}

const NON_SPOKEN_QUOTE_PREFIX_RE =
  /(?:显示|悬浮|呈现|写着|字样|牌匾|顶栏|标题|红点|卡片|光幕|面板|标牌|字幕|标识|徽章|授匾|授牌|挂牌|原厂|印着|刻着|标出|亮起|浮现|打出|写有|文字|状态条|进度条|名称|编号|词条|轻响|爆响|闷响|咬木|吹气|轻叩|挂断|来电|嘶响|脆响|摩擦|咔嚓|啪嗒|闭口|默念|心声|OS|内心|无台词|无对白|不出声|静默)[^。！？!\n]{0,14}$/iu;

const NON_SPOKEN_QUOTE_SUFFIX_RE =
  /^[^。！？!\n“"「『‘]{0,16}(?:六角框|字样|大字|按钮|牌匾|图标|光框|面板|标签|字条|功能栏|提示框|徽章|彩框|红点|双条|四字|两字|三字|标牌|光幕|全息面板|字卡|状态栏|鉴别卡|鉴定卡|印章|框|声(?:响|轻响|爆响|闷响|脆响)?\b)/u;

const ONOMATOPOEIA_ONLY_RE =
  /^(?:嘀|啪|轰|咔嚓|嗤|咚|嗒|呼|嗷哼|沙沙|咕噜|当啷|滋|嗡|砰|哗啦|噼啪|嘶|哼|咔|嘭|哒|嗖|唰|咚咚|呼呼|噗通|哐当|咔哒|哐|叮咚|叮当|咯吱|嘎吱|咯噔|砰砰|唰唰)+$/u;

const SPOKEN_QUOTE_PREFIX_RE =
  /(?:说道|问道|答道|喊道|喝道|低道|冷道|笑道|叹道|骂道|念道|播道|开口道|说|问|答|回答|低语|喝|喊|唤|播报|续播|播完|开口|回应|直授|快答|笑唤|欢呼|冷嘲|劝阻|急说|低问|画内开口|画外|贴耳|@音频\d+|\{\{\s*ref\s+\d+\s*\}\}|女声|男声|提示音|语音|嗓音|低声|沉声|轻声|高声|嘶吼|怒吼|咆哮|厉喝|暴喝|自语|吐槽|宣读)[^。！？!\n]{0,18}$/iu;

const TIMED_TOKEN_RE =
  /(?<!静默\s*|默演\s*|停顿\s*|定格\s*|持续\s*)(?:(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[—\-–~～至]\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))|(?:最后|末)\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))|(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))(?:\s*起)?)/giu;

function detectEol(raw) {
  return String(raw ?? '').includes('\r\n') ? '\r\n' : '\n';
}

function restoreEol(lfText, eol) {
  return eol === '\r\n' ? lfText.replace(/\n/g, '\r\n') : lfText;
}

const KEPT_END_STATE_H2_RE = /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?集末状态/u;

function isRealSceneHeadingTrimmed(trimmed) {
  if (H3_SCENE_RE.test(trimmed)) return true;
  const h2 = trimmed.match(/^##\s+(.+)$/u);
  if (!h2) return false;
  const title = h2[1].trim();
  return !NON_SCENE_H2_RE.test(title) && !WRAPPER_BODY_H2_RE.test(title) && !FOOTER_H2_RE.test(title);
}

/**
 * 从本地底稿场头【戏剧锚点】与顶部导语中提炼客观的服装硬锁与平台具体物理审核借位红线（供导入微封，防外部盲审按原著误改回）。
 */
export function extractObjectiveScriptLocks(scriptText, sanitizationPairs = [], redactions = {}) {
  const resolvedRedactions = redactions?.costumeLockRe ? redactions : resolveBlindReviewRedactions({ blindReviewRedactions: redactions });
  const lines = normalizeLF(scriptText).split('\n');
  const rawClauses = [];
  let seenFirstScene = false;
  let inKeptFooter = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!seenFirstScene && isRealSceneHeadingTrimmed(trimmed)) {
      seenFirstScene = true;
      inKeptFooter = false;
      continue;
    }
    const h2 = trimmed.match(/^##\s+(.+)$/u);
    if (h2 && seenFirstScene) {
      const h2Title = h2[1].trim();
      inKeptFooter = FOOTER_H2_RE.test(h2Title) || NON_SCENE_H2_RE.test(h2Title);
      continue;
    }
    if (inKeptFooter) continue;
    if (!seenFirstScene && (trimmed.startsWith('>') || /^[-*]\s+\*\*/u.test(trimmed))) {
      rawClauses.push(trimmed.replace(/^(?:>\s*|[-*]\s+)/u, ''));
      continue;
    }
    if (/^>\s*\*\*(?:项目专属戏剧锚点|戏剧锚点)/u.test(trimmed)) {
      rawClauses.push(trimmed.replace(/^>\s*\*\*[^*]+\*\*[：:\s]*/u, ''));
    }
  }

  const picked = [];
  const seen = new Set();
  for (const block of rawClauses) {
    const cleanedBlock = block
      .replace(/交接标签[＝=][^；;\n]*/gu, '')
      .replace(/分镜(?:硬约束|预警)[＝=][^；;\n]*/gu, '')
      .replace(/蒙太奇省略[＝=][^；;\n]*/gu, '')
      .replace(/本稿正文为纯戏剧分场稿[^。\n]*[。]?/gu, '')
      .replace(/[（(][^）)\n]*(?:OpenFilm|BreezeBlue|SEG|\d+@|\d+\.\d+\.\d+|参考图|分镜提示词|分镜阶段|后期精贴|文字层)[^）)\n]*[）)]/giu, '');
    const rawParts = cleanedBlock.split(/[；;。\n]/u).flatMap(seg => {
      if (!/(?:准则[：:]|，\s*场\s*\d)/u.test(seg) && !(/(?:蒙太奇|机位|OpenFilm|BreezeBlue|分镜)/iu.test(seg) && /[，,]/u.test(seg))) {
        return [seg];
      }
      return seg.replace(/^.*?准则[：:]\s*/u, '').split(/[，,]/u);
    });
    for (const part of rawParts) {
      let piece = part
        .replace(/^[①②③④⑤⑥\s]+/u, '')
        .replace(/^衣装[＝=]/u, '服装锁定：')
        .replace(/\*\*([^*\n]+)\*\*/gu, '$1')
        .replace(/`([^`\n]+)`/gu, '$1')
        .trim();
      if (!piece || piece.length < 6) continue;
      if (/(?:OpenFilm|BreezeBlue|交接标签|视觉锚点|情感锚点|蒙太奇省略|\d+@|分镜|机位|远景|背影|景别)/iu.test(piece)) continue;
      if (/\*\*/.test(piece) || /^\s*[—\-–]/.test(piece)) {
        piece = piece.replace(/^[—\-–\s]+/u, '');
      }
      const isCostumeLock = resolvedRedactions.costumeLockRe ? resolvedRedactions.costumeLockRe.test(piece) : false;
      const isAuditRedline = resolvedRedactions.auditRedlineRe ? resolvedRedactions.auditRedlineRe.test(piece) : false;
      if (!isCostumeLock && !isAuditRedline) continue;
      piece = piece.replace(/^严守\s*#\d+\s*[^：:]+核心底座[—\-–\s]+/u, '');
      piece = sanitizeNovelSliceText(piece, sanitizationPairs, resolvedRedactions.novelSliceReplacements);
      for (const [src, dst] of resolvedRedactions.objectiveLockReplacements) {
        piece = piece.split(src).join(dst);
      }
      if (!seen.has(piece)) {
        seen.add(piece);
        picked.push(piece);
      }
    }
  }
  return picked;
}

const SCENE_META_RE = /^(?:>\s*\*\*|>\s*(?=(?:戏眼|项目专属戏剧锚点|本场戏眼|戏剧锚点|必拍因果(?:链)?)[^*〔\[（(\n]{0,16}\s*[：:|｜])|\*\*(?=(?:戏眼|项目专属戏剧锚点|本场戏眼|戏剧锚点|必拍因果(?:链)?)[^*〔\[（(\n]{0,16}\*\*\s*[：:|｜]))(戏眼|项目专属戏剧锚点|本场戏眼|戏剧锚点|必拍因果(?:链)?)/u;

/**
 * 剥离本地底稿中的版本号/审校背书、顶部说明、场头元信息、对照表及挑卡复盘，生成纯净盲审稿副本（绝不修改磁盘底稿）。
 */
export function stripScriptForBlindReview(scriptText) {
  const lines = normalizeLF(scriptText).split('\n');
  const out = [];
  let seenFirstScene = false;
  let inExcludedFooter = false;
  let inKeptFooter = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!seenFirstScene) {
      const h1 = trimmed.match(/^#\s+(.+)$/u);
      if (h1) {
        const cleanedTitle = h1[1]
          .replace(/[（(][^）)\n]*(?:\d+\.\d+|定稿|红队|终审|收净|审校|盲审)[^）)\n]*[）)]\s*$/u, '')
          .trim();
        out.push(`# ${cleanedTitle}`);
        continue;
      }
      if (isRealSceneHeadingTrimmed(trimmed)) {
        seenFirstScene = true;
      } else {
        // 剥离 H1 与第一个真实场次标题之间的所有导语列表、戏眼总览章节与包裹层标题，防首遍盲审泄露答案
        continue;
      }
    }

    const h2 = trimmed.match(/^##\s+(.+)$/u);
    if (h2) {
      const h2Title = h2[1].trim();
      if (EXCLUDED_BLIND_FOOTER_H2_RE.test(h2Title) || NON_SCENE_H2_RE.test(h2Title) || WRAPPER_BODY_H2_RE.test(h2Title)) {
        inExcludedFooter = true;
        inKeptFooter = false;
        while (out.length && (!out.at(-1).trim() || /^-{3,}$/u.test(out.at(-1).trim()))) {
          out.pop();
        }
        continue;
      }
      if (KEPT_END_STATE_H2_RE.test(h2Title)) {
        inExcludedFooter = false;
        inKeptFooter = true;
      } else {
        inExcludedFooter = false;
        inKeptFooter = false;
      }
      out.push(rawLine);
      continue;
    }
    if (H3_SCENE_RE.test(trimmed)) {
      inExcludedFooter = false;
      inKeptFooter = false;
    }

    if (inExcludedFooter) continue;
    if (!inKeptFooter && SCENE_META_RE.test(trimmed)) {
      continue;
    }

    out.push(rawLine);
  }

  return out
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trimEnd() + '\n';
}

export function loadProjectSyncPolicy(projectDir) {
  return 读取项目同步规则(projectDir, { strict: true });
}

function resolveUserPath(projectDir, inputPath, label = '文件路径') {
  return 解析项目输入路径(projectDir, inputPath, `请提供 ${label}。`);
}

function resolveStudioRoot(projectDir) {
  return path.resolve(projectDir, '..', '..');
}

function writeBackupFile(projectDir, origAbs, tag = 'backup') {
  const backupDir = path.join(resolveStudioRoot(projectDir), '工作室', '缓存', '临时文件', '盲审备份');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeBase = path.basename(origAbs).replace(/[^\p{L}\p{N}._-]/gu, '_');
  const dest = path.join(backupDir, `${stamp}_${tag}_${safeBase}`);
  fs.copyFileSync(origAbs, dest);
  return path.relative(resolveStudioRoot(projectDir), dest).replace(/\\/g, '/');
}

/**
 * 基于唯一剧本解析器统计本地纯戏剧分场剧本的有声台词与弹幕容量。
 */
export function analyzeScriptCapacity(scriptText, redactions = {}, syncPolicy = {}) {
  const foreignDanmakuRe = redactions?.foreignDanmakuRe || null;
  const parsed = parseScreenplayMarkdown(scriptText, {
    syncPolicy,
    foreignDanmakuRe,
    allowHeaderlessSnippet: true,
  });

  const dialogueLines = parsed.dialogueLines;
  const voicedDanmakuLines = parsed.voicedDanmakuLines;
  const onCamLongLines = dialogueLines.filter(d => !d.isOffScreen && d.breathExceeded);
  const offScreenLongLines = dialogueLines.filter(d => d.isOffScreen && d.breathExceeded);
  const longLines = [...onCamLongLines, ...offScreenLongLines];
  const foreignDanmakuWarnings = [];

  for (const dm of voicedDanmakuLines) {
    if (dm.isForeign && dm.pureLen > 16) {
      foreignDanmakuWarnings.push(dm);
    } else if (!dm.isForeign && dm.pureLen > 30) {
      const dmItem = { ...dm, speaker: '有声弹幕', mode: '弹幕', isOffScreen: true };
      offScreenLongLines.push(dmItem);
      longLines.push(dmItem);
    }
  }

  return {
    baseSha256: parsed.baseSha256,
    scenes: parsed.scenes,
    spokenTotal: parsed.totals.spokenTotalChars,
    dialogueChars: parsed.totals.spokenChars,
    danmakuChars: parsed.totals.voicedDanmakuChars,
    spokenSentenceCount: dialogueLines.length + voicedDanmakuLines.length,
    dialogueLines,
    voicedDanmakuLines,
    silentDanmakuLines: parsed.totals.silentDanmakuCount,
    longLines,
    onCamLongLines,
    offScreenLongLines,
    foreignDanmakuWarnings,
  };
}

function parseChapterMarkdown(fileAbs) {
  const raw = normalizeLF(fs.readFileSync(fileAbs, 'utf8'));
  const rawLines = raw.split('\n');
  const markerIdx = rawLines.findIndex(l => l.trim() === '<!-- ORIGINAL_BODY_START -->');
  if (markerIdx === -1) throw Error(`分章文件缺少 ORIGINAL_BODY_START 标记：${fileAbs}`);
  const meta = {};
  for (let i = 0; i < markerIdx; i++) {
    const m = rawLines[i].match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/u);
    if (!m) continue;
    let val = m[2].trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
    } else if (/^\d+$/u.test(val)) {
      val = Number(val);
    }
    meta[m[1]] = val;
  }
  const bodyStartFileLine = markerIdx + 2; // 1-based file line of first body line
  const bodyLines = rawLines.slice(markerIdx + 1);
  return { meta, rawLines, bodyLines, bodyStartFileLine };
}

function readChapterLineBounds(chAbs) {
  const fd = fs.openSync(chAbs, 'r');
  let head = '';
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    head = buf.subarray(0, n).toString('utf8').replace(/\r\n?/gu, '\n');
  } finally {
    fs.closeSync(fd);
  }
  const markerIdx = head.indexOf('<!-- ORIGINAL_BODY_START -->');
  const headerText = markerIdx >= 0 ? head.slice(0, markerIdx) : head;
  let startLine = null;
  let endLine = null;
  for (const line of headerText.split('\n')) {
    const m = line.match(/^(start_line|end_line)\s*:\s*(\d+)\s*$/u);
    if (!m) continue;
    if (m[1] === 'start_line') startLine = Number(m[2]);
    if (m[1] === 'end_line') endLine = Number(m[2]);
  }
  if (Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) && endLine >= startLine) {
    return { startLine, endLine };
  }
  const parsed = parseChapterMarkdown(chAbs);
  const gStart = Number(parsed.meta.start_line ?? 1);
  const gEnd = Number(parsed.meta.end_line ?? (gStart + parsed.bodyLines.length - 1));
  return { startLine: gStart, endLine: gEnd };
}

function resolveGlobalLineSpecsFromChapters(bodyDir, globalRanges) {
  if (!bodyDir || !fs.existsSync(bodyDir) || !globalRanges.length) return [];
  const chapters = [];
  for (const name of fs.readdirSync(bodyDir)) {
    const m = name.match(/^Ch0*(\d+)\.md$/iu);
    if (!m) continue;
    const chNo = Number(m[1]);
    try {
      const bounds = readChapterLineBounds(path.join(bodyDir, name));
      chapters.push({ chapterNo: chNo, ...bounds });
    } catch { /* skip unreadable chapter */ }
  }
  chapters.sort((a, b) => a.chapterNo - b.chapterNo);
  const specs = [];
  const seen = new Set();
  for (const { reqStart, reqEnd } of globalRanges) {
    const lo = Math.min(reqStart, reqEnd);
    const hi = Math.max(reqStart, reqEnd);
    for (const ch of chapters) {
      if (ch.endLine < lo || ch.startLine > hi) continue;
      const s = Math.max(lo, ch.startLine);
      const e = Math.min(hi, ch.endLine);
      const key = `${ch.chapterNo}:${s}-${e}`;
      if (seen.has(key)) continue;
      seen.add(key);
      specs.push({ chapterNo: ch.chapterNo, reqStart: s, reqEnd: e });
    }
  }
  return specs;
}

export function parseLineRangeSpecs(scriptText, explicitSpec, { bodyDir = null } = {}) {
  const specs = [];
  if (explicitSpec && String(explicitSpec).trim()) {
    for (const rawPart of String(explicitSpec).trim().split(/[,，;；]+/u)) {
      const part = rawPart.trim();
      if (!part) continue;
      const bareRange = part.match(/^L?(\d+)\s*[—\-–~至]\s*L?(\d+)$/iu);
      if (bareRange) {
        const bStart = Number(bareRange[1]);
        const bEnd = Number(bareRange[2]);
        const autoSpecs = parseLineRangeSpecs(scriptText, null, { bodyDir });
        if (autoSpecs.length === 1) {
          const singleCh = autoSpecs[0].chapterNo;
          const chAbs = bodyDir ? path.join(bodyDir, `Ch${String(singleCh).padStart(3, '0')}.md`) : null;
          let crossesOutOfSingleChapter = false;
          if (chAbs && fs.existsSync(chAbs)) {
            try {
              const bounds = readChapterLineBounds(chAbs);
              if (bStart >= bounds.startLine && bEnd > bounds.endLine) crossesOutOfSingleChapter = true;
            } catch { /* fallback to single chapter */ }
          }
          if (!crossesOutOfSingleChapter) {
            specs.push({ chapterNo: singleCh, reqStart: bStart, reqEnd: bEnd });
            continue;
          }
        }
        const mapped = resolveGlobalLineSpecsFromChapters(bodyDir, [{ reqStart: bStart, reqEnd: bEnd }]);
        if (mapped.length > 0) {
          specs.push(...mapped);
          continue;
        }
        if (autoSpecs.length === 1) {
          specs.push({ chapterNo: autoSpecs[0].chapterNo, reqStart: bStart, reqEnd: bEnd });
          continue;
        }
      }
      const m = part.match(/^(?:Ch|第)?\s*0*(\d+)\s*章?(?:\s*[:：]\s*L?(\d+)\s*[—\-–~至]\s*L?(\d+))?$/iu);
      if (!m) throw Error(`无效的 --行号 规格 "${part}"，示例："4:550-733,5:734-937" 或 "4,5"`);
      specs.push({
        chapterNo: Number(m[1]),
        reqStart: m[2] !== undefined ? Number(m[2]) : null,
        reqEnd: m[3] !== undefined ? Number(m[3]) : null,
      });
    }
    return specs;
  }

  // 自动从剧本顶部导语（前 25 行）识别原著章号与行号区间（预剥离 Markdown 链接外壳以支持跨多章链接）
  const headText = normalizeLF(scriptText).split('\n').slice(0, 25).join('\n');
  const headUnlinked = headText.replace(/\[([^\]\n]+)\]\([^)\n]+\)/gu, '$1');
  const seen = new Set();
  const pushSpec = (chNo, s, e) => {
    const key = `${chNo}:${s ?? '*'}-${e ?? '*'}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ chapterNo: chNo, reqStart: s, reqEnd: e });
  };

  // 模式 1A：Markdown 链接 Ch004.md)（L550–L733） 或 Ch004.md（L550–L733）
  for (const m of headText.matchAll(/Ch0*(\d+)\.md\s*\)?\s*[（(]\s*L?(\d+)\s*[—\-–~～至]\s*L?(\d+)\s*[）)]/giu)) {
    pushSpec(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  // 模式 1B：第 4 章 / 第十五章《...》](...)（L550–L733）
  const zhSpecWithLinesRe = new RegExp(
    `第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章(?:\\s*《[^》\\n]+》)?\\s*[（(]\\s*L?(\\d+)\\s*[—\\-–~～至]\\s*L?(\\d+)\\s*[）)]`,
    'giu',
  );
  for (const m of headUnlinked.matchAll(zhSpecWithLinesRe)) {
    const ch = parseZhOrArabicInt(m[1]);
    if (ch !== null) pushSpec(ch, Number(m[2]), Number(m[3]));
  }
  if (specs.length > 0) return specs;

  // 模式 2：题头声明原著起止行号（如「> 原著起止行号：L2292–L2577」，含与纯章号分行书写时优先按精确行号切片防整章剧透）
  const globalRanges = [];
  for (const line of headUnlinked.split('\n')) {
    const hm = line.match(/(?:原著(?:(?:章段|对应|范围|区间)?(?:起止)?行号?)|起止行号)\s*[：:=]\s*([^\n]+)/u);
    if (!hm) continue;
    const lineField = hm[1].split(/[｜|;；]/u)[0];
    for (const rm of lineField.matchAll(/L?(\d+)\s*[—\-–~～至]\s*L?(\d+)(?!\s*(?:s|秒)\b)/giu)) {
      const s = Number(rm[1]);
      const e = Number(rm[2]);
      if (Number.isSafeInteger(s) && Number.isSafeInteger(e) && s >= 1 && e >= s) {
        globalRanges.push({ reqStart: s, reqEnd: e });
      }
    }
  }
  if (globalRanges.length > 0 && bodyDir) {
    const mapped = resolveGlobalLineSpecsFromChapters(bodyDir, globalRanges);
    if (mapped.length > 0) return mapped;
  }

  // 模式 3：纯提及 Ch004.md 或 原著第 4–5 章 / 第十五—十六章（无精确行号时整章兜底）
  for (const m of headText.matchAll(/Ch0*(\d+)\.md/giu)) {
    pushSpec(Number(m[1]), null, null);
  }
  if (specs.length > 0) return specs;

  const zhOrigRangeRe = new RegExp(`(?:原著\\s*)?第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})(?:\\s*[—\\-–~～至]\\s*(${ZH_OR_ARABIC_NUM_PATTERN}))?\\s*章`, 'gu');
  for (const m of headUnlinked.matchAll(zhOrigRangeRe)) {
    const s = parseZhOrArabicInt(m[1]);
    const e = m[2] !== undefined ? parseZhOrArabicInt(m[2]) : s;
    if (s !== null && e !== null && e >= s) {
      for (let c = s; c <= e; c++) pushSpec(c, null, null);
    }
  }
  return specs;
}

export function sanitizeNovelSliceText(text, worldPairs = [], extraReplacements = []) {
  let out = String(text ?? '');
  const dynamicPairs = [...worldPairs]
    .filter(p => p.source && p.target)
    .sort((a, b) => b.source.length - a.source.length);
  for (const p of dynamicPairs) {
    out = out.split(p.source).join(p.target);
  }
  // 剧目配置注入的额外低敏化替换（绝不改写原著分章磁盘文件）
  for (const item of extraReplacements || []) {
    const src = Array.isArray(item) ? item[0] : item?.source;
    const dst = Array.isArray(item) ? (item[1] ?? '') : (item?.target ?? item?.replace ?? '');
    if (src) out = out.split(String(src)).join(String(dst));
  }
  return out;
}

/**
 * 精确截取本集对应的原著原文切片（严格按章号与起止行号，自动内存脱敏，末尾触及章尾时附带下章开头跨章钩子核对区）。
 */
export function extractOriginalSlices(projectDir, scriptText, explicitLineSpec = null, sanitizationPairs = [], extraReplacements = [], ctx = null) {
  const bodyDir = path.join(projectDir, '制作资料', '原著分章', '正文');
  const specs = parseLineRangeSpecs(scriptText, explicitLineSpec, { bodyDir });
  const warnings = [];
  if (!specs.length) {
    warnings.push('未能从剧本头部自动识别原著章号/行号，已跳过原著切片（可通过 --行号 显式指定，如 4:550-733,5:734-937）。');
    return { specs: [], slices: [], totalChars: 0, warnings };
  }

  const slices = [];
  let totalChars = 0;
  let lastMatchedMeta = null;
  const verify=分章复核器(ctx);

  for (const sp of specs) {
    const chFileName = `Ch${String(sp.chapterNo).padStart(3, '0')}.md`;
    const chAbs = path.join(bodyDir, chFileName);
    if (!fs.existsSync(chAbs)) {
      warnings.push(`找不到原著分章文件：制作资料/原著分章/正文/${chFileName}（请先运行 接入 导出分章）。`);
      continue;
    }
    const parsed = parseChapterMarkdown(chAbs);
    if(!verify(sp.chapterNo,parsed.meta,parsed.bodyLines.join('\n')) && ctx)warnings.push('第 '+sp.chapterNo+' 章未登记，仅作线索，来源待核');
    const gStart = Number(parsed.meta.start_line ?? 1);
    const gEnd = Number(parsed.meta.end_line ?? (gStart + parsed.bodyLines.length - 1));

    const numbered = [];
    let mode = 'full_chapter';
    let actualRangeLabel = `L${gStart}–L${gEnd}`;
    let touchedEnd = false;

    if (sp.reqStart === null || sp.reqEnd === null) {
      touchedEnd = true;
      for (let idx = 0; idx < parsed.bodyLines.length; idx++) {
        const line = parsed.bodyLines[idx];
        if (line.trim()) numbered.push(`[L${gStart + idx}] ${line}`);
      }
    } else if (sp.reqStart >= gStart && sp.reqStart <= gEnd) {
      // 全书绝对行号区间
      mode = 'global_lines';
      const clampEnd = Math.min(sp.reqEnd, gEnd);
      touchedEnd = clampEnd >= gEnd - 2;
      actualRangeLabel = `L${sp.reqStart}–L${clampEnd}`;
      for (let idx = 0; idx < parsed.bodyLines.length; idx++) {
        const gLine = gStart + idx;
        if (gLine < sp.reqStart || gLine > clampEnd) continue;
        const line = parsed.bodyLines[idx];
        if (line.trim()) numbered.push(`[L${gLine}] ${line}`);
      }
    } else {
      // 分章文件内相对行号（兼容新第1集 L17–L190 / Ch002 L23–L67 等写法）
      mode = 'chapter_file_lines';
      const fromFileLine = Math.max(sp.reqStart, parsed.bodyStartFileLine);
      const toFileLine = Math.min(sp.reqEnd, parsed.rawLines.length);
      touchedEnd = toFileLine >= parsed.rawLines.length - 2;
      const mappedGStart = gStart + (fromFileLine - parsed.bodyStartFileLine);
      const mappedGEnd = gStart + Math.max(0, toFileLine - parsed.bodyStartFileLine);
      actualRangeLabel = `分章行 L${sp.reqStart}–L${sp.reqEnd}（全书约 L${mappedGStart}–L${mappedGEnd}）`;
      for (let fLine = fromFileLine; fLine <= toFileLine; fLine++) {
        const line = parsed.rawLines[fLine - 1] ?? '';
        const gLine = gStart + (fLine - parsed.bodyStartFileLine);
        if (line.trim()) numbered.push(`[L${gLine}] ${line}`);
      }
    }

    const content = sanitizeNovelSliceText(numbered.join('\n'), sanitizationPairs, extraReplacements);
    totalChars += content.length;
    slices.push({
      chapterNo: sp.chapterNo,
      title: parsed.meta.title || `第${sp.chapterNo}章`,
      file: `制作资料/原著分章/正文/${chFileName}`,
      mode,
      rangeLabel: actualRangeLabel,
      lineCount: numbered.length,
      chars: content.length,
      isHookLookahead: false,
      content,
    });
    lastMatchedMeta = { chapterNo: sp.chapterNo, touchedEnd };
  }

  // 若末尾切片触及本章末尾，自动附带下一章开头前 12 行作跨章钩子核对窗（防盲区同时严防剧透）
  if (lastMatchedMeta?.touchedEnd) {
    const nextChNo = lastMatchedMeta.chapterNo + 1;
    const nextFileName = `Ch${String(nextChNo).padStart(3, '0')}.md`;
    const nextAbs = path.join(bodyDir, nextFileName);
    if (fs.existsSync(nextAbs)) {
      const nextParsed = parseChapterMarkdown(nextAbs);
      verify(nextChNo,nextParsed.meta,nextParsed.bodyLines.join('\n'));
      const nextGStart = Number(nextParsed.meta.start_line ?? 1);
      const hookLines = [];
      let skippedHeader = false;
      for (let idx = 0; idx < nextParsed.bodyLines.length; idx++) {
        const t = nextParsed.bodyLines[idx].trim();
        if (!t) continue;
        if (!skippedHeader && /^第\s*\d+\s*章(?:\s|$)/u.test(t)) {
          skippedHeader = true;
          continue;
        }
        if (/^章节更新时间[：:]/u.test(t)) continue;
        hookLines.push(`[L${nextGStart + idx}] ${nextParsed.bodyLines[idx]}`);
        if (hookLines.length >= 12) break;
      }
      if (hookLines.length > 0) {
        const hookContent = sanitizeNovelSliceText(hookLines.join('\n'), sanitizationPairs, extraReplacements);
        totalChars += hookContent.length;
        slices.push({
          chapterNo: nextChNo,
          title: nextParsed.meta.title || `第${nextChNo}章`,
          file: `制作资料/原著分章/正文/${nextFileName}`,
          mode: 'hook_lookahead',
          rangeLabel: `开头前 ${hookLines.length} 行（跨章钩子核对窗）`,
          lineCount: hookLines.length,
          chars: hookContent.length,
          isHookLookahead: true,
          content: hookContent,
        });
      }
    }
  }

  return { specs, slices, totalChars, warnings };
}

function cleanStateCellText(cell) {
  return String(cell ?? '')
    .replace(/\*\*/gu, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .trim();
}

function extractPrevStateSummary(projectDir, prevEpHint, currentEpHint) {
  const bundle = loadAdoptedStateLedger(projectDir, { allowLegacyCompact: true });
  if (!bundle.found || !bundle.entries.length) {
    return '（暂缺 STATE-*.md，建议在头部手动补充上集结尾卡点）';
  }
  const rows = bundle.entries[0].parsed.rows;
  let searchHint = prevEpHint ? String(prevEpHint).trim() : '';
  if (!searchHint && currentEpHint) {
    const cm = String(currentEpHint).match(/(?:第|EP)\s*0*(\d+)/iu);
    if (cm && Number(cm[1]) > 1) {
      searchHint = `第 ${Number(cm[1]) - 1} 集`;
    }
  }

  let hitRowObj = null;
  if (searchHint) {
    const matchedRows = rows.filter(r => matchesEpisodeBoundary(r.cells[0] ?? '', searchHint));
    if (matchedRows.length > 1) {
      throw Error(`STATE 台账异常：上集「${searchHint}」存在 ${matchedRows.length} 条重复状态行，请先清理重复集号后再导出盲审包。`);
    }
    hitRowObj = matchedRows[0] ?? null;
    if (!hitRowObj) {
      return `⚠️ 未在 STATE 表中精确匹配到「${searchHint}」（为防串集已拒绝静默兜底末行，请核对 --上集 参数或 STATE-*.md）`;
    }
    if (hitRowObj.isPreFilled) {
      throw Error(`上集「${searchHint}」在 STATE 台账中仍处于「规划预填态/尚未开拍」，严禁在未定稿前作为后续集连续性基准！`);
    }
  } else {
    const isEp1 = /(?:^|[^\d])(?:第\s*0*1\s*集|EP\s*0*1)(?!\d)/iu.test(String(currentEpHint ?? ''));
    if (isEp1) return '本集为开篇第 1 集，无前集 STATE 结余。';
    return '⚠️ 未提供上集线索且非第 1 集（为防串集已拒绝静默兜底 STATE 末行，请传入 --上集 参数）';
  }

  const cells = hitRowObj.cells.map(cleanStateCellText);
  const compact = [
    cells[0] ? `承接节点：${cells[0]}` : '',
    cells[3] ? `上集收口：${cells[3]}` : '',
    cells[5] ? `数值结余：${cells[5]}` : '',
    cells[6] ? `外观/禁剧透红线：${cells[6]}` : '',
  ].filter(Boolean);
  return compact.join(' ｜ ') || hitRowObj.raw;
}

function cleanRoleSnippet(text, roleSnippetReplacements = []) {
  let out = String(text ?? '')
    .replace(/<br\s*\/?>/gi, '；')
    .replace(/\*\*/gu, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/[（(]\s*(?:原著\s*)?(?:第\s*\d+[^）)]*章|Ch\s*\d+[^）)]*|后续与|见第\s*\d+)[^）)]*[）)]/giu, '');
  for (const rule of roleSnippetReplacements || []) {
    if (rule?.pattern) {
      out = out.replace(new RegExp(rule.pattern, rule.flags || 'gu'), String(rule.replace ?? ''));
    } else if (rule?.source) {
      out = out.split(String(rule.source)).join(String(rule.replace ?? ''));
    }
  }
  return out
    .replace(/；{2,}/gu, '；')
    .replace(/^；|；$/gu, '')
    .trim();
}

function stripFutureSentences(text, maxCh, futureArcGuards = []) {
  if (!Number.isFinite(maxCh)) return text;
  const parts = String(text ?? '').split(/([；;。])/u);
  const kept = [];
  for (let i = 0; i < parts.length; i += 2) {
    const seg = parts[i] ?? '';
    const sep = parts[i + 1] ?? '';
    if (!seg.trim()) continue;
    let isFuture = false;
    for (const g of futureArcGuards || []) {
      if (maxCh < g.beforeChapter && g.re.test(seg)) {
        isFuture = true;
        break;
      }
    }
    if (!isFuture && containsFutureChapterRef(seg, maxCh)) {
      isFuture = true;
    }
    if (!isFuture) kept.push(seg.trim() + sep);
  }
  return kept.join('').replace(/[；;]+$/u, '').trim();
}

function extractRoleVoiceAnchors(ctxOrDir, blindScriptBody, dialogueLines = [], maxCh = Infinity, redactions = {}) {
  const isCtx = Boolean(ctxOrDir && typeof ctxOrDir === 'object' && ctxOrDir.dir);
  const projectDir = isCtx ? ctxOrDir.dir : String(ctxOrDir);
  const roleSnippetReplacements = redactions?.roleSnippetReplacements || [];
  const hasPrivateSystemTerms = Boolean(redactions?.privateSystemLeakTerms?.length);
  const roleDir = path.join(projectDir, '制作资料', '剧情与设定', '角色');
  const anchors = [];
  const coveredSpeakers = new Set();

  const ssotRoleEntries = fs.existsSync(roleDir)
    ? 解析主源设定文件列表(ctxOrDir, roleDir, 'CHAR', /\.md$/iu)
    : [];
  const roleFilesToRead = ssotRoleEntries.length
    ? ssotRoleEntries.map(e => ({ fileName: e.name, raw: normalizeLF(e.content || '') }))
    : (fs.existsSync(roleDir)
      ? fs.readdirSync(roleDir).filter(f => f.endsWith('.md')).sort().map(f => ({
        fileName: f,
        raw: normalizeLF(fs.readFileSync(path.join(roleDir, f), 'utf8')),
      }))
      : []);

  if (roleFilesToRead.length) {
    for (const { fileName, raw } of roleFilesToRead) {
      const hasVoiceField = /\|\s*\*\*(?:说话习惯|语言指纹|口癖|口吻|绝不说|打死不说)/u.test(raw);
      const isCreatureCard = /^#\s+[^\n]*生物静态卡/mu.test(raw) || /\|\s*\*\*生物定位\*\*/u.test(raw);
      if (isCreatureCard && !hasVoiceField) continue;

      const aliases = new Set();
      const base = fileName.replace(/\.md$/u, '').replace(/^\d+_/u, '');
      for (const p of base.split('_')) if (p.trim()) aliases.add(p.trim());
      const fm = raw.match(/^---\n([\s\S]*?)\n---/u);
      if (fm) {
        const fmCh = fm[1].match(/^first_chapter\s*:\s*(\d+)\s*$/mu);
        if (fmCh && Number.isFinite(maxCh) && Number(fmCh[1]) > maxCh) continue;
        for (const l of fm[1].split('\n')) {
          const m = l.match(/^(?:name|aliases)\s*:\s*(.+)$/u);
          if (!m) continue;
          for (const p of m[1].replace(/^\[|\]$/gu, '').split(/[,，、/]/u)) {
            const clean = p.trim().replace(/^["']|["']$/gu, '');
            if (clean) aliases.add(clean);
          }
        }
      }
      const nameList = [...aliases];
      const primary = nameList[0] || base;
      const inScript = nameList.some(a => a.length >= 2 && blindScriptBody.includes(a));
      const inDialogue = dialogueLines.some(d => nameList.some(a => a === d.speaker || d.speaker.includes(a)));
      if (!inScript && !inDialogue) continue;

      for (const d of dialogueLines) {
        if (nameList.some(a => a === d.speaker || d.speaker.includes(a))) {
          coveredSpeakers.add(d.speaker);
        }
      }

      let identity = '';
      let voiceHabit = '';
      let neverSay = '';
      for (const l of raw.split('\n')) {
        if (!l.trim().startsWith('|')) continue;
        const cells = l.split('|').slice(1, -1).map(c => c.trim());
        if (cells.length < 2) continue;
        const fieldName = cells[0].replace(/\*\*/gu, '').trim();
        if (/身份定位/u.test(fieldName)) {
          identity = stripFutureSentences(cleanRoleSnippet(cells[1], roleSnippetReplacements), maxCh, redactions?.futureArcGuards);
        } else if (/定妆|声线\s*ID/iu.test(fieldName)) {
          continue;
        } else if (/说话习惯|语言指纹|口癖|口吻/u.test(fieldName) && !voiceHabit) {
          voiceHabit = stripFutureSentences(cleanRoleSnippet(cells[1], roleSnippetReplacements), maxCh, redactions?.futureArcGuards);
        } else if (/^(?:绝不说|打死不说|禁句)/u.test(fieldName) && !neverSay) {
          neverSay = stripFutureSentences(cleanRoleSnippet(cells[1], roleSnippetReplacements), maxCh, redactions?.futureArcGuards);
        }
      }
      const voiceStyleParts = [];
      if (voiceHabit) voiceStyleParts.push(voiceHabit);
      if (neverSay && (!voiceHabit || !voiceHabit.includes(neverSay))) {
        voiceStyleParts.push(/^(?:绝不|打死不)/u.test(neverSay) ? neverSay : `绝不说的话：${neverSay}`);
      }
      const voiceStyle = voiceStyleParts.join('；');
      anchors.push(`- **${primary}**：${identity || '本集出场角色'}${voiceStyle ? `｜口吻与红线：${voiceStyle}` : ''}`);
    }
  }

  // 自动补齐本集有开口台词但未建独立卡的配角（防止口吻与红线失管）
  for (const d of dialogueLines) {
    if (!d.speaker || coveredSpeakers.has(d.speaker)) continue;
    coveredSpeakers.add(d.speaker);
    anchors.push(
      `- **${d.speaker}（本集未建独立卡配角）**：贴合职业家常自然口吻｜红线：禁喊宣传口号或擅自许诺原著未载特权${hasPrivateSystemTerms ? '（亦禁泄露私域系统信息）' : ''}。`,
    );
  }

  return anchors;
}

function extractWorldMapping(ctxOrDir) {
  const isCtx = Boolean(ctxOrDir && typeof ctxOrDir === 'object' && ctxOrDir.dir);
  const projectDir = isCtx ? ctxOrDir.dir : String(ctxOrDir);
  const settingDir = path.join(projectDir, '制作资料', '剧情与设定');
  const adoptedWorlds = 解析主源设定文件列表(ctxOrDir, settingDir, 'WORLD', /^WORLD-.*\.md$/iu);
  if (!adoptedWorlds.length) return { pairs: [], targetListText: '' };
  const raw = normalizeLF(adoptedWorlds[0].content || '');
  const pairs = [];
  const targets = [];
  let inTable = false;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (t.startsWith('|') && /原著称谓/u.test(t) && /架空称谓/u.test(t)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (!t.startsWith('|')) break;
    const cells = t.split('|').slice(1, -1).map(c => c.replace(/\*\*/gu, '').trim());
    if (cells.length >= 2 && !cells.every(c => /^:?-{2,}:?$/u.test(c))) {
      const srcParts = cells[0].split('/').map(s => s.trim()).filter(Boolean);
      const dstParts = cells[1].split('/').map(s => s.trim()).filter(Boolean);
      for (let i = 0; i < srcParts.length; i++) {
        const dst = dstParts[i] ?? dstParts[0];
        if (srcParts[i] && dst) pairs.push({ source: srcParts[i], target: dst });
      }
      for (const d of dstParts) {
        if (d && !targets.includes(d)) targets.push(d);
      }
    }
  }
  return {
    pairs,
    targetListText: targets.length ? `${targets.join('、')}（全剧统一架空称谓，禁用现实涉外国名与地域蔑称）` : '',
  };
}

function inferBaseVersionFromPath(fileAbs, explicitVer = null) {
  if (explicitVer && String(explicitVer).trim()) return String(explicitVer).trim();
  const base = path.basename(String(fileAbs || ''), path.extname(String(fileAbs || '')));
  const m = base.match(/(?:_|v)(\d+\.\d+\.\d+)(?:(?=[^\d.])|$)/iu);
  if (m) return m[1];
  if (/^oiioii_composition$/iu.test(base)) {
    const dirBase = path.basename(path.dirname(String(fileAbs || '')));
    const dm = dirBase.match(/(?:_|v)(\d+\.\d+\.\d+)(?:(?=[^\d.])|$)/iu);
    if (dm) return dm[1];
  }
  return null;
}

/**
 * 能力 1：导出【剧本送审数据包】（干净盲审正文：剥离版本背书/戏眼/对照清单 + 内存脱敏原著切片 + 跨章钩子核对区）。
 */
export function 导出剧本盲审包(ctx, r = {}) {
  const scriptAbs = resolveUserPath(ctx.dir, r.剧本, '--剧本');
  const origRaw = fs.readFileSync(scriptAbs, 'utf8');
  const origLF = normalizeLF(origRaw);
  const scriptRaw = origLF.trim();
  const blindScriptBody = stripScriptForBlindReview(scriptRaw).trim();
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);
  const redactions = resolveBlindReviewRedactions(syncPolicy);
  const aspectRatio = syncPolicy.aspectRatio || '16:9';
  const capacity = analyzeScriptCapacity(origLF, redactions, syncPolicy);
  const baseSha256 = capacity.baseSha256;
  const baseVersion = inferBaseVersionFromPath(scriptAbs, r.底稿版本);
  const targetSec = r.目标时长 ? Number(r.目标时长) : null;
  const epType = r.类型 || '连载追更集';
  const epLabel = r.集 || (blindScriptBody.match(/^#\s+([^\n]+)/u)?.[1]?.trim() ?? path.basename(scriptAbs, '.md'));
  const prevEpSummary = extractPrevStateSummary(ctx, r.上集, epLabel);
  const worldMap = extractWorldMapping(ctx);
  const objectiveLocks = extractObjectiveScriptLocks(scriptRaw, worldMap.pairs, redactions);
  const worldPairs = [...worldMap.pairs];
  for (const fb of redactions.worldFallbackPairs) {
    if (!worldPairs.some(p => p.source === fb.source)) worldPairs.push(fb);
  }
  const { specs, slices, totalChars: origChars, warnings: sliceWarnings } = extractOriginalSlices(
    ctx.dir,
    scriptRaw,
    r.行号,
    worldPairs,
    redactions.novelSliceReplacements,
    ctx,
  );
  const maxSliceCh = specs.length ? Math.max(...specs.map(s => s.chapterNo)) : Infinity;
  const roleAnchors = extractRoleVoiceAnchors(ctx, blindScriptBody, capacity.dialogueLines, maxSliceCh, redactions);

  const {regular,climax,minSec,maxSec}=episodeTiming(syncPolicy,epLabel);
  const durationGuide=[regular && '常规建议 '+regular.join('–')+'s',climax && '高潮建议 '+climax.join('–')+'s',
    minSec && '发行底线 '+minSec+'s',maxSec && '发行上限 '+maxSec+'s'].filter(Boolean).join(' / ');
  const avgRateStr = targetSec && targetSec > 0
    ? (capacity.spokenTotal / targetSec).toFixed(2)+' 字/秒（目标 '+targetSec+'s）'
    : regular ? '按常规区间中点估计 '+(2*capacity.spokenTotal/(regular[0]+regular[1])).toFixed(2)+' 字/秒' : '未给目标，留待临读';

  const estSpeakMin = (capacity.spokenTotal / 5.5).toFixed(0);
  const estSpeakMax = (capacity.spokenTotal / 4.5).toFixed(0);

  const formatLineList = arr => (
    arr.length
      ? arr.slice(0, 8).map(x => `L${x.lineNo}[${x.speaker}/${x.pureLen}字]`).join('、') + (arr.length > 8 ? ` 等共 ${arr.length} 句` : '')
      : '无'
  );

  const foreignWarnBrief = capacity.foreignDanmakuWarnings.length
    ? capacity.foreignDanmakuWarnings.map(x => `L${x.lineNo}[${x.pureLen}字]「${x.text}」`).join('、')
    : '无';

  const approvedEpRange = syncPolicy?.episodeApprovedDurations?.[epLabel]
    || syncPolicy?.approvedDurationRangeText
    || null;
  const sceneIdSummary = capacity.scenes.map(sc => `${sc.sceneId}=场 ${sc.sceneNum}`).join('、');
  const microEnvelopeLines = [
    '## 一、【剧集微封】（本地代码确定性统计，请优先采信本区数字）',
    '- **集数与定位**　'+epLabel+'（'+epType+'）｜画幅 **'+aspectRatio+'** ｜目标时长 '+(targetSec?'**'+targetSec+' 秒**':'按剧本估时'),
    ...(durationGuide ? ['- '+durationGuide] : []),
    ...(approvedEpRange ? [`- **本集已批准时长与结构特例（高于通用阈值）**：${approvedEpRange}`] : []),
    `- **底稿核验锚点**：\`base_sha256=${baseSha256}\`${baseVersion ? ` ｜ \`base_version=${baseVersion}\`` : ''}${sceneIdSummary ? ` ｜ 送审场次ID：${sceneIdSummary}` : ''}`,
    `- **本地实测容量**：全集纯有声净字数 **${capacity.spokenTotal} 字**（已折算数字读音；正场台词 ${capacity.dialogueChars} 字 / ${capacity.dialogueLines.length} 句 ＋ 有声弹幕 ${capacity.danmakuChars} 字 / ${capacity.voicedDanmakuLines.length} 条；另有无声滚动弹幕 ${capacity.silentDanmakuLines} 条）｜ 仅纯念词约 ${estSpeakMin}–${estSpeakMax}s（按 4.5–5.5 字/秒）｜ 全集均速：${avgRateStr}`,
    `- **气口参考提示（仅作换气参考，自然顺口即过）**：镜头前〔开口〕超 24 字：${formatLineList(capacity.onCamLongLines)} ｜ 画外/系统/闭口 OS 超 30 字：${formatLineList(capacity.offScreenLongLines)} ｜ 涉外有声弹幕超 16 字：${foreignWarnBrief}`,
    `- **前情末态与衔接**：${prevEpSummary}`,
  ];

  if (objectiveLocks.length) {
    microEnvelopeLines.push(`- **本集锁定服装与审核借位红线（改编硬约束，勿按原著改回）**：${objectiveLocks.join('；')}`);
  }

  if (syncPolicy.dualMetrics?.length || worldMap.targetListText) {
    microEnvelopeLines.push(
      `- **设定隔离与统一称谓**：${syncPolicy.dualMetrics?.length ? `双数值保持公私隔离（${syncPolicy.dualMetrics.join(' vs ')}），主角唤私域能力保持〔闭口 OS / 闭口内心声〕且公播〔开口〕不透露私域设定细节；` : ''}${worldMap.targetListText ? `统一架空称谓保持一致：${worldMap.targetListText}` : ''}`,
    );
  }

  const redactionNoticeParts = [];
  if (redactions.privateSystemLeakTerms.length) {
    const exemptNote = redactions.publicExemptSpeakers.length
      ? `（仅 ${redactions.publicExemptSpeakers.join('、')} 除外）`
      : '';
    redactionNoticeParts.push(`公播〔开口/画外〕禁泄私域词：${redactions.privateSystemLeakTerms.join('、')}${exemptNote}`);
  }
  if (redactions.rawSensitiveOriginTerms.length) {
    redactionNoticeParts.push(`敏感原词防回流守卫：已启用 ${redactions.rawSensitiveOriginTerms.length} 项本地回填拦截（禁改回敏感原词）`);
  }
  if (redactions.foreignDanmakuDisplayTerms.length) {
    redactionNoticeParts.push(`涉外弹幕标记词：${redactions.foreignDanmakuDisplayTerms.join('、')}`);
  }
  if (redactions.novelSliceReplacements.length) {
    redactionNoticeParts.push(`原著切片内存脱敏规则：${redactions.novelSliceReplacements.length} 条`);
  }
  if (redactionNoticeParts.length) {
    microEnvelopeLines.push(`- **剧目脱敏与防泄密微封（读取自 配置/同步规则.json）**：${redactionNoticeParts.join(' ｜ ')}`);
  }

  microEnvelopeLines.push('', '### 本集出场角色声纹与人设边界');
  if (roleAnchors.length) {
    microEnvelopeLines.push(...roleAnchors);
  } else {
    microEnvelopeLines.push('- （未自动匹配到角色静态卡，请以剧本上下文人设为准）');
  }

  const firstBody=blindScriptBody.split('\n');
  const footer=firstBody.findIndex(line=>KEPT_END_STATE_H2_RE.test(line.match(/^##\s+(.+)$/u)?.[1]?.trim() || ''));
  const firstRead=['先读这份正文。用自己的话说谁想守住什么、发生了什么变化，没看懂的地方标原句。','',
    ...firstBody.slice(0,footer<0?undefined:footer).filter(line=>!/^#\s/u.test(line))].join('\n').trimEnd()+'\n';
  const scriptSectionLines = [
    '## 二、【待审改编剧本正文】（第一步：请先以普通观众视角独立审阅本区）',
    '',
    blindScriptBody,
  ];

  const novelSectionLines = [];
  if (slices.length > 0) {
    novelSectionLines.push(
      '## 三、【原著参考片段】（第二步对照核对用；含末章跨章钩子核对窗，未解锁下章新规与道具严禁超前引入）',
      '',
    );
    for (const s of slices) {
      if (s.isHookLookahead) {
        novelSectionLines.push(
          `### 【下章开头跨章钩子核对区｜仅供核对集尾钩子原词，严禁超前引入后续新规与道具】（第 ${s.chapterNo} 章 ${s.title}｜${s.rangeLabel}）`,
          '',
          s.content,
          '',
        );
      } else {
        novelSectionLines.push(`### 第 ${s.chapterNo} 章｜${s.title}（${s.rangeLabel}｜${s.chars} 字）`, '', s.content, '');
      }
    }
  }

  const lines = [
    SCRIPT_REVIEW_OPENING,
    '',
    ...microEnvelopeLines,
    '',
    '---',
    '',
    ...scriptSectionLines,
  ];

  if (novelSectionLines.length > 0) {
    lines.push('', '---', '', ...novelSectionLines);
  }

  const markdown = lines.join('\n').trimEnd() + '\n';
  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    写入派生文稿(outAbs, markdown);
    if(!r.拆附件目录) 写入派生文稿(安全输出路径(ctx.dir,r.输出+'.首看.md'),firstRead);
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  let attachBundle = null;
  if (r.拆附件目录) {
    const attachDirAbs = 安全输出路径(ctx.dir, r.拆附件目录);
    fs.mkdirSync(attachDirAbs, { recursive: true });
    const safePrefix = String(epLabel).replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/gu, '').slice(0, 40) || 'EP';
    const promptPath = path.join(attachDirAbs, `${safePrefix}_00_极简审校指令.txt`);
    const scriptAttachPath = path.join(attachDirAbs, `${safePrefix}_01_剧集微封与剧本正文.md`);
    const scriptAttachMd = [...microEnvelopeLines, '', '---', '', ...scriptSectionLines].join('\n').trimEnd() + '\n';
    写入派生文稿(scriptAttachPath, scriptAttachMd);

    // 真·两阶段物理隔离盲审产物：Pass 1 纯路人盲读（零设定/零原著/零微封）+ 按说话人聚合的 Voice Strip 蒙眼声口对照表
    const pass1Path = path.join(attachDirAbs, `${safePrefix}_Pass1_纯路人盲读正文.md`);
    写入派生文稿(pass1Path, firstRead);

    const bySpeaker = new Map();
    for (const d of capacity.dialogueLines || []) {
      if (!bySpeaker.has(d.speaker)) bySpeaker.set(d.speaker, []);
      bySpeaker.get(d.speaker).push(`L${d.lineNo}[${d.mode}] ${d.spoken}`);
    }
    const voiceStripLines = ['## 附：按说话人聚合台词（Voice Strip 声口辨识度复核）', ''];
    for (const [sp, items] of bySpeaker.entries()) {
      voiceStripLines.push(`### ${sp}（共 ${items.length} 句）`, ...items.map(x => `- ${x}`), '');
    }
    const voiceStripPath = path.join(attachDirAbs, `${safePrefix}_VoiceStrip_声口蒙眼复核.md`);
    写入派生文稿(voiceStripPath, voiceStripLines.join('\n').trimEnd() + '\n');

    const attachmentPaths = [scriptAttachPath];
    let novelAttachPath = null;
    if (novelSectionLines.length > 0) {
      novelAttachPath = path.join(attachDirAbs, `${safePrefix}_02_原著参考片段.md`);
      写入派生文稿(novelAttachPath, novelSectionLines.join('\n').trimEnd() + '\n');
      attachmentPaths.push(novelAttachPath);
    }
    const shortPrompt = [
      SCRIPT_ATTACHMENT_OPENING,
      '',
      `本集定位：${epLabel}（${epType}｜${aspectRatio}${targetSec ? `｜目标 ${targetSec} 秒` : ''}｜本地统计纯有声 ${capacity.spokenTotal} 字）。`,
      `附件列表：1) ${path.basename(scriptAttachPath)}${novelAttachPath ? `；2) ${path.basename(novelAttachPath)}` : ''}（已有首看可沿用，否则先单独看 ${path.basename(pass1Path)}，第二轮再附微封、${path.basename(voiceStripPath)} 与原著切片）。`,
    ].join('\n') + '\n';
    写入派生文稿(promptPath, shortPrompt);
    attachBundle = {
      附件目录: path.relative(ctx.dir, attachDirAbs).replace(/\\/g, '/'),
      极简提示文件: path.relative(ctx.dir, promptPath).replace(/\\/g, '/'),
      附件文件列表: attachmentPaths.map(p => path.relative(ctx.dir, p).replace(/\\/g, '/')),
      纯盲读文件: path.relative(ctx.dir, pass1Path).replace(/\\/g, '/'),
      声口复核文件: path.relative(ctx.dir, voiceStripPath).replace(/\\/g, '/'),
    };
  }

  return {
    状态: 'ready',
    项目编号: ctx.id,
    剧本来源: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
    底稿哈希: baseSha256,
    底稿版本: baseVersion,
    画幅: aspectRatio,
    纯有声总字数: capacity.spokenTotal,
    正场台词句数: capacity.dialogueLines.length,
    正场台词字数: capacity.dialogueChars,
    有声弹幕句数: capacity.voicedDanmakuLines.length,
    有声弹幕字数: capacity.danmakuChars,
    两档气口长句数: capacity.longLines.length,
    画内超24字长句数: capacity.onCamLongLines.length,
    画外超30字长句数: capacity.offScreenLongLines.length,
    超28字长句数: capacity.longLines.length,
    涉外弹幕超16字预警数: capacity.foreignDanmakuWarnings.length,
    原著切片章数: slices.filter(s => !s.isHookLookahead).length,
    含跨章钩子核对窗: slices.some(s => s.isHookLookahead),
    原著切片总字数: origChars,
    导出总字符数: markdown.length,
    警告: sliceWarnings,
    输出文件: outRel,
    首看摘要:SHA(firstRead),
    ...(attachBundle ? { 附件包: attachBundle, 首看文件:attachBundle.纯盲读文件 } :
      outRel ? {首看文件:outRel+'.首看.md'} : {首看正文:firstRead}),
    ...(outRel || attachBundle ? {} : { 盲审包正文: markdown }),
  };
}

function parseTagAttrs(attrStr) {
  const attrs = {};
  for (const m of String(attrStr || '').matchAll(/([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gu)) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

function matchesSha256Anchor(declared, actual) {
  const clean = String(declared || '').trim().toLowerCase();
  const full = String(actual || '').trim().toLowerCase();
  if (!clean) return true;
  if (!/^[a-f0-9]{12,64}$/u.test(clean)) return false;
  return full === clean || full.startsWith(clean);
}

export function parseSearchReplacePairs(body) {
  const lfBody = normalizeLF(body);
  if (/<<<\s*(?:END_)?(?:SCRIPT_PATCH|SCRIPT_VERDICT|SHOT_PATCH|SHOT_VERDICT|PROMPT_BODY|MEDIA_AUDIT_JSON)\b/u.test(lfBody)) {
    throw Error('SEARCH/REPLACE 块内混入外层未闭合机器标记（疑似前块截断），已硬阻断。');
  }
  const openSearchCount = (lfBody.match(/<<<SEARCH>>>/gu) || []).length;
  const openReplaceCount = (lfBody.match(/<<<REPLACE>>>/gu) || []).length;
  if (openSearchCount !== openReplaceCount) {
    throw Error(`SEARCH/REPLACE 块截断或不成对（SEARCH=${openSearchCount}, REPLACE=${openReplaceCount}）。`);
  }
  const pairs = [];
  const re = /<<<SEARCH>>>\n([\s\S]*?)\n<<<REPLACE>>>(?:\n([\s\S]*?))?(?=\n<<<SEARCH>>>|$)/gu;
  for (const m of lfBody.matchAll(re)) {
    const search = m[1];
    const replace = m[2] ?? '';
    if (/<<<[A-Z_]{2,}/u.test(search) || /<<<[A-Z_]{2,}/u.test(replace)) {
      throw Error('SEARCH/REPLACE 文本内部包含未闭合机器标记（疑似前块截断），已硬阻断。');
    }
    pairs.push({ search, replace });
  }
  if (pairs.length !== openSearchCount) {
    throw Error('SEARCH/REPLACE 块结构损坏或截断（标记须独占一行）。');
  }
  const residual = lfBody.replace(re, '');
  if (/<<<\s*(?:SEARCH|REPLACE)|<<<[A-Z_]{2,}/u.test(residual)) {
    throw Error('SEARCH/REPLACE 块内部残留未闭合或截断的机器标记。');
  }
  return pairs;
}

function parseScriptReplyEnvelope(replyText, baseSha256, scenes, original) {
  const lf = normalizeLF(replyText);
  if (!lf.trim()) {
    throw Error('剧本盲审回执为空，严禁空回执放行。');
  }
  const openPatchCount = (lf.match(/<<<SCRIPT_PATCH\b/gu) || []).length;
  const closePatchCount = (lf.match(/<<<END_SCRIPT_PATCH>>>/gu) || []).length;
  if (openPatchCount !== closePatchCount) {
    throw Error(`剧本盲审回执存在截断或未闭合的 <<<SCRIPT_PATCH>>> 标记（open=${openPatchCount}, close=${closePatchCount}），已硬阻断。`);
  }
  const patches = [];
  const blockRe = /<<<SCRIPT_PATCH\b([^>]*)>>>\n([\s\S]*?)\n<<<END_SCRIPT_PATCH>>>/gu;
  for (const m of lf.matchAll(blockRe)) {
    const attrs = parseTagAttrs(m[1]);
    const mode = (attrs.mode || 'replace').toLowerCase();
    const scene = String(attrs.scene || '').trim();
    if (!scene) {
      throw Error('SCRIPT_PATCH 缺少必需的送审场次标识 scene="..."（严禁无目标场次模糊回填）。');
    }
    const baseSha256 = String(attrs.base_sha256 || '').trim();
    const baseVersion = String(attrs.base_version || '').trim();
    const body = m[2];
    if (/<<<\s*(?:END_)?(?:SCRIPT_PATCH|SCRIPT_VERDICT|SHOT_PATCH|SHOT_VERDICT|MEDIA_AUDIT_JSON)\b/u.test(body)) {
      throw Error(`SCRIPT_PATCH (scene="${scene}") 内部混入未闭合外层机器标记（疑似前块截断），已硬阻断。`);
    }
    if (mode === 'replace') {
      const pairs = parseSearchReplacePairs(body);
      if (!pairs.length) {
        throw Error(`SCRIPT_PATCH (scene="${scene}") 未找到合法的 <<<SEARCH>>>...<<<REPLACE>>> 成对块。`);
      }
      patches.push({ mode: 'replace', scene, baseSha256, baseVersion, pairs });
    } else if (mode === 'scene') {
      if (/<<<\s*(?:SEARCH|REPLACE)|<<<[A-Z_]{2,}/u.test(body)) {
        throw Error(`SCRIPT_PATCH (mode="scene", scene="${scene}") 内含非法或截断标记。`);
      }
      if (!body.trim()) {
        throw Error(`SCRIPT_PATCH (mode="scene", scene="${scene}") 场次替换正文不能为空。`);
      }
      patches.push({ mode: 'scene', scene, baseSha256, baseVersion, content: body.trim() });
    } else {
      throw Error(`不支持的 SCRIPT_PATCH mode="${mode}"（仅支持 replace 或 scene）。`);
    }
  }
  if (patches.length !== openPatchCount) {
    throw Error('剧本盲审回执存在截断或结构损坏的 <<<SCRIPT_PATCH>>> 块，已硬阻断。');
  }

  let verdict = null;
  const verdictRe = /<<<SCRIPT_VERDICT\b([^>]*?)\/?>>>/gu;
  const verdictMatches = [...lf.matchAll(verdictRe)];
  if (verdictMatches.length > 1) {
    throw Error('剧本盲审回执包含多个 <<<SCRIPT_VERDICT>>> 结论块，单份回执只允许唯一机器结论。');
  }
  for (const vm of verdictMatches) {
    const vAttrs = parseTagAttrs(vm[1]);
    const v = String(vAttrs.verdict || '').trim().toUpperCase();
    if (!['PASS', 'REJECT'].includes(v)) {
      throw Error(`无效的 SCRIPT_VERDICT verdict="${vAttrs.verdict}"（仅支持 PASS 或 REJECT）。`);
    }
    verdict = {
      verdict: v,
      baseSha256: String(vAttrs.base_sha256 || '').trim(),
      baseVersion: String(vAttrs.base_version || '').trim(),
      summary: String(vAttrs.summary || '').trim(),
    };
  }

  const residual = lf.replace(blockRe, '').replace(verdictRe, '');
  if (/<<<\s*(?:END_)?(?:SCRIPT_PATCH|SCRIPT_VERDICT|SEARCH|REPLACE|SHOT_PATCH|MEDIA_AUDIT_JSON)|<<<[A-Z_]{2,}/u.test(residual)) {
    throw Error('剧本盲审回执存在截断或未闭合的 <<<SCRIPT_PATCH>>> 标记，已硬阻断。');
  }

  const audit = baseSha256 ? auditReviewReply(lf, blockRe, patches, '剧本', baseSha256, scenes, original) : null;
  return { patches, verdict, audit };
}

/**
 * 解析网页 Skill 1 返回的 SCRIPT_PATCH 块（拦截截断块、空回执与无场次标识块）。
 */
export function parseScriptPatches(replyText) {
  return parseScriptReplyEnvelope(replyText).patches;
}

/**
 * 精确替换：仅允许严格匹配或行尾空白（CRLF/剪贴板尾空格）归一唯一命中；已删除空行折叠模糊猜测。
 */
export function applyTolerantSearchReplace(sourceLF, searchLF, replaceLF, contextLabel = '') {
  const firstIdx = sourceLF.indexOf(searchLF);
  if (firstIdx !== -1) {
    const secondIdx = sourceLF.indexOf(searchLF, firstIdx + 1);
    if (secondIdx !== -1) {
      throw Error(`${contextLabel} SEARCH 命中多处，请扩大上下文保证唯一匹配：${searchLF.slice(0, 60)}`);
    }
    const startLineNo = sourceLF.slice(0, firstIdx).split('\n').length;
    const endLineNo = startLineNo + searchLF.split('\n').length - 1;
    return {
      text: sourceLF.slice(0, firstIdx) + replaceLF + sourceLF.slice(firstIdx + searchLF.length),
      matchType: 'exact',
      startLineNo,
      endLineNo,
    };
  }

  // 行尾空白归一匹配（仅消除行尾空格/Tab，不折叠空行、不跨段猜测）
  const srcLines = sourceLF.split('\n');
  const schLines = searchLF.split('\n');
  const normSrc = srcLines.map(l => l.replace(/[ \t]+$/u, ''));
  const normSch = schLines.map(l => l.replace(/[ \t]+$/u, ''));
  const hits = [];
  for (let i = 0; i <= normSrc.length - normSch.length; i++) {
    let ok = true;
    for (let j = 0; j < normSch.length; j++) {
      if (normSrc[i + j] !== normSch[j]) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  if (hits.length === 0) {
    throw Error(`${contextLabel} 未找到匹配的 SEARCH 原文：${searchLF.slice(0, 80)}`);
  }
  if (hits.length > 1) {
    throw Error(`${contextLabel} SEARCH（行尾空白归一后）命中 ${hits.length} 处，请扩大上下文：${searchLF.slice(0, 60)}`);
  }
  const startLine = hits[0];
  const repLines = replaceLF.split('\n');
  const nextLines = [...srcLines.slice(0, startLine), ...repLines, ...srcLines.slice(startLine + schLines.length)];
  return {
    text: nextLines.join('\n'),
    matchType: 'trimmed_line_end',
    startLineNo: startLine + 1,
    endLineNo: startLine + schLines.length,
  };
}

function resolveScriptPatchTargetSpan(scriptLF, sceneTag, syncPolicy = {}) {
  const parsed = parseScreenplayMarkdown(scriptLF, { syncPolicy });
  const cleanTag = String(sceneTag || '').trim();
  if (isEndStateTag(cleanTag) || isDanmakuFooterTag(cleanTag)) {
    const isDanmaku = !isEndStateTag(cleanTag);
    const lines = scriptLF.split('\n');
    const idx = lines.findIndex(l => {
      const t = l.trim();
      if (!/^##\s+/u.test(t)) return false;
      const title = t.replace(/^##\s+/u, '').trim();
      return isDanmaku ? DANMAKU_H2_RE.test(title) : /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?集末状态/u.test(title);
    });
    if (idx === -1) throw Error(`找不到目标区块 "${cleanTag}"`);
    let endIdx = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^##\s+/u.test(lines[i].trim())) {
        endIdx = i;
        break;
      }
    }
    return { kind: isDanmaku ? 'danmaku_footer' : 'end_state', startLineNo: idx + 1, endLineNo: endIdx };
  }
  const targetScene = resolveCanonicalSceneTarget(parsed.scenes, cleanTag);
  return { kind: 'scene', scene: targetScene, startLineNo: targetScene.startLineNo, endLineNo: targetScene.endLineNo };
}

function replaceScriptSceneBlock(scriptLF, sceneName, newSceneContent, syncPolicy = {}) {
  const lines = scriptLF.split('\n');
  const isFooterTarget = isEndStateTag(sceneName) || isDanmakuFooterTag(sceneName);
  let startIdx;
  let endIdx = lines.length;
  if (isFooterTarget) {
    const span = resolveScriptPatchTargetSpan(scriptLF, sceneName, syncPolicy);
    startIdx = span.startLineNo - 1;
    endIdx = span.endLineNo;
  } else {
    const parsed = parseScreenplayMarkdown(scriptLF, { syncPolicy });
    const targetScene = resolveCanonicalSceneTarget(parsed.scenes, sceneName);
    startIdx = targetScene.startLineNo - 1;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (/^##\s+/u.test(t) || H3_SCENE_RE.test(t)) {
        endIdx = i;
        break;
      }
    }
  }

  // 兼容最后一场与 ## 集末状态 之间有或无 `---` 分隔线的情况
  let preserveTrailingSep = '';
  let bodyEndIdx = endIdx;
  let probe = endIdx - 1;
  while (probe > startIdx && lines[probe].trim() === '') probe--;
  if (probe > startIdx && /^-{3,}$/u.test(lines[probe].trim())) {
    preserveTrailingSep = '\n\n---\n\n';
    bodyEndIdx = probe;
  } else if (endIdx < lines.length) {
    preserveTrailingSep = '\n\n';
  }

  let cleanReplacement = newSceneContent.trim();
  cleanReplacement = cleanReplacement.replace(/^(?:-{3,}\s*\n)+/u, '').replace(/\n*-{3,}\s*$/u, '').trim();

  // 盲审净稿已剥离场头元信息，回填时按原序合并保留底稿场头元信息并确保与正文空行隔离。
  const normMetaKind = k => (k.includes('戏眼') ? '戏眼' : k.includes('锚点') ? '戏剧锚点' : k.includes('必拍因果') ? '必拍因果链' : k);
  const oldSceneText = lines.slice(startIdx, bodyEndIdx).join('\n').trimEnd();
  const collectHeaderMetas = (lineArr, fromIdx) => {
    const metas = [];
    let idx = fromIdx;
    while (idx < lineArr.length) {
      const raw = lineArr[idx];
      const t = raw.trim();
      if (!t) {
        idx++;
        continue;
      }
      const m = SCENE_META_RE.exec(t);
      if (!m) break;
      metas.push({ kind: normMetaKind(m[1]), line: raw });
      idx++;
    }
    return { metas, bodyStartIdx: idx };
  };
  const oldSceneLines = oldSceneText.split('\n');
  const { metas: oldHeaderMetas } = collectHeaderMetas(oldSceneLines, 1);
  const replacementLines = cleanReplacement.split('\n');
  const isSceneHeadLine = l => /^##\s+/u.test(l.trim()) || H3_SCENE_RE.test(l.trim());
  let headIdx = replacementLines.findIndex(isSceneHeadLine);
  if (headIdx === -1 && oldSceneLines[0] && isSceneHeadLine(oldSceneLines[0])) {
    replacementLines.unshift(oldSceneLines[0]);
    headIdx = 0;
  }
  if (headIdx !== -1 && oldHeaderMetas.length > 0) {
    const { metas: newHeaderMetas, bodyStartIdx } = collectHeaderMetas(replacementLines, headIdx + 1);
    const newMetaGroups = new Map();
    for (const item of newHeaderMetas) {
      if (!newMetaGroups.has(item.kind)) newMetaGroups.set(item.kind, []);
      newMetaGroups.get(item.kind).push(item.line);
    }
    const mergedMetaLines = [];
    const emittedKinds = new Set();
    for (const item of oldHeaderMetas) {
      if (newMetaGroups.has(item.kind)) {
        if (!emittedKinds.has(item.kind)) {
          mergedMetaLines.push(...newMetaGroups.get(item.kind));
          emittedKinds.add(item.kind);
        }
      } else {
        mergedMetaLines.push(item.line);
      }
    }
    for (const item of newHeaderMetas) {
      if (!emittedKinds.has(item.kind)) {
        mergedMetaLines.push(...newMetaGroups.get(item.kind));
        emittedKinds.add(item.kind);
      }
    }
    const hasBody = bodyStartIdx < replacementLines.length;
    const insertBlock = hasBody ? ['', ...mergedMetaLines, ''] : ['', ...mergedMetaLines];
    replacementLines.splice(headIdx + 1, bodyStartIdx - (headIdx + 1), ...insertBlock);
    cleanReplacement = replacementLines.join('\n').replace(/\n{3,}/gu, '\n\n');
  } else {
    cleanReplacement = replacementLines.join('\n').replace(/\n{3,}/gu, '\n\n');
  }

  const before = lines.slice(0, startIdx).join('\n');
  const after = lines.slice(endIdx).join('\n');
  const prefix = before ? before.trimEnd() + '\n\n' : '';
  const suffix = after ? preserveTrailingSep + after.replace(/^\n+/u, '') : '\n';
  return {
    oldScene: oldSceneText,
    nextText: prefix + cleanReplacement + suffix,
  };
}

function validateScriptPatchSafety(origLF, nextLF, appliedDiffs, redactions = {}, syncPolicy = {}) {
  const errors = [];
  const warnings = [];
  const publicExemptSet = redactions?.publicExemptSet || new Set();
  const privateSystemLeakRe = redactions?.privateSystemLeakRe || null;
  const rawSensitiveOriginRe = redactions?.rawSensitiveOriginRe || null;

  // 1. 必保文末台账结构与总场次数不得丢失（兼容「## 四、集末状态」与「### 【场 1】」包裹层级）
  const endStateRe = /^##\s+(?:[一二三四五六七八九十\d]+[、.．]\s*)?集末状态/mu;
  if (endStateRe.test(origLF) && !endStateRe.test(nextLF)) {
    errors.push('结构破坏拦截：回填后丢失了「## 集末状态、数值与道具结余」章节。');
  }
  const hasDanmakuH2 = lf => lf.split('\n').some(l => /^##\s+/u.test(l.trim()) && isDanmakuFooterTag(l));
  if (hasDanmakuH2(origLF) && !hasDanmakuH2(nextLF)) {
    errors.push('结构破坏拦截：回填后丢失了「## 后期公播弹幕层」章节。');
  }
  if (SOURCE_MAP_H2_RE.test(origLF) && !SOURCE_MAP_H2_RE.test(nextLF)) {
    errors.push('结构破坏拦截：回填后丢失了「## 原著逐段对照与删改清单」章节。');
  }
  const origSceneCount = parseScreenplayMarkdown(origLF).scenes.length;
  const nextSceneCount = parseScreenplayMarkdown(nextLF).scenes.length;
  if (origSceneCount > 0 && nextSceneCount === 0) {
    errors.push(`结构破坏拦截：回填后所有场次标题丢失（原 ${origSceneCount} 场 -> 新 0 场），已阻断落盘。`);
  } else if (origSceneCount > 0 && nextSceneCount !== origSceneCount) {
    warnings.push(`场次数变动提醒：回填前后场次数由 ${origSceneCount} 场变为 ${nextSceneCount} 场（合场或拆分 5A/5B 属正常，请确认未误删后续场次）。`);
  }

  // 2. 格式提醒：若把全角〔...〕洗成普通括号给出提醒（解析器已兼容，不再硬阻断）
  const nextLines = nextLF.split('\n');
  for (let i = 0; i < nextLines.length; i++) {
    const t = nextLines[i].trim();
    if (/^\*\*[^*\n]+[（(](?:开口|闭口|OS|内心(?:声)?|画外|贴耳|广播)[^）)\n]*[）)]\*\*/u.test(t)
      || /^\*\*[^*\n]+\*\*\s*[（(](?:开口|闭口|OS|内心(?:声)?|画外|贴耳|广播)[^）)\n]*[）)]/u.test(t)) {
      warnings.push(`格式建议（第 ${i + 1} 行）：发声标签建议统一使用全角六角括号〔...〕：${t.slice(0, 60)}`);
    }
  }

  // 3. 双向保密校验（兼容 **角色〔模式〕** 与 **角色**〔模式〕：台词 两种写法，统一识别 闭口/贴耳/内心/心声/独立OS）
  // 方向 A：不得把原有〔闭口/内心/OS〕洗成任何非保密公播发声或有声弹幕（同时检查单块与跨 SEARCH 块总净变化）
  const isPrivateModeStr = m => isPrivateVoiceMode(m);
  const isClosedMode = t => {
    const parsed = parseDialogueLine(t);
    return Boolean(parsed && isPrivateVoiceMode(parsed.mode));
  };
  const isDanmakuQuoteLine = t => classifyScreenplayDanmakuQuoteLine(t).isDanmaku;
  const isPublicOutMode = t => {
    if (classifyScreenplayDanmakuQuoteLine(t).isVoiced) return true;
    const parsed = parseDialogueLine(t);
    return Boolean(parsed && !isPrivateModeStr(parsed.mode));
  };
  const normSpoken = s => String(s || '').replace(PUNCT_AND_SPACE_RE, '');

  let totalOldClosed = 0;
  let totalNewClosed = 0;
  const allOldClosedParsed = [];
  const allAddedOpenNorms = [];

  const hasClosedLeakOverlap = (core, pub) => {
    if (!core || !pub || core.length < 4 || pub.length < 4) return false;
    if (pub.includes(core) || core.includes(pub)) return true;
    // 共享连续 >=4 字词干（例如原闭口“才两三公斤，不够一百抽奖”被改成开口“才两三公斤，全烤了吧”），但不误杀完全无关的两句台词
    for (let i = 0; i <= core.length - 4; i++) {
      if (pub.includes(core.slice(i, i + 4))) return true;
    }
    return false;
  };

  for (const d of appliedDiffs) {
    const oldLines = d.before.split('\n');
    const newLines = d.after.split('\n');
    const oldNonEmpty = oldLines.map(l => l.trim()).filter(Boolean);
    const newNonEmpty = newLines.map(l => l.trim()).filter(Boolean);
    const newTrimSet = new Set(newLines.map(l => l.trim()));
    const oldClosedParsed = oldLines
      .map(l => l.trim())
      .filter(t => !newTrimSet.has(t))
      .map(t => parseDialogueLine(t))
      .filter(p => p && isPrivateVoiceMode(p.mode));
    const oldClosedCount = oldClosedParsed.length;
    const newClosedCount = newLines.filter(l => isClosedMode(l.trim())).length;
    totalOldClosed += oldClosedCount;
    totalNewClosed += newClosedCount;
    allOldClosedParsed.push(...oldClosedParsed);

    const oldOpenLines = new Set(oldLines.map(l => l.trim()).filter(isPublicOutMode));
    const addedOpenLines = newLines
      .map(l => l.trim())
      .filter(t => isPublicOutMode(t) && !oldOpenLines.has(t));

    const addedOpenNorms = addedOpenLines.map(t => {
      const p = parseDialogueLine(t);
      return normSpoken(p ? p.spoken : t);
    }).filter(Boolean);
    allAddedOpenNorms.push(...addedOpenNorms);

    const directSingleLineSwap = oldNonEmpty.length === 1 && newNonEmpty.length === 1 && oldClosedCount === 1 && newClosedCount === 0 && addedOpenLines.length === 1;
    const closedContentLeakedToPublic = directSingleLineSwap || oldClosedParsed.some(cp => {
      const core = normSpoken(cp.spoken);
      return addedOpenNorms.some(pub => hasClosedLeakOverlap(core, pub));
    });

    if (closedContentLeakedToPublic) {
      errors.push(`双向保密拦截（${d.label}）：检测到原有〔闭口/内心〕保密台词内容被直接改为非保密公播台词或有声弹幕，严禁向公播泄密！`);
    }

    // 方向 B：新增/修改的任何非保密台词（含〔开口 / 画外 / 广播 / 情绪动作标签〕）及公播弹幕严禁泄露私域系统底牌
    if (privateSystemLeakRe) {
      const addedPublicLines = newLines
        .map(l => l.trim())
        .filter(t => !oldLines.some(ol => ol.trim() === t))
        .map(t => ({ raw: t, parsed: parseDialogueLine(t) }))
        .filter(({ parsed }) => parsed && parsed.spoken && !isPrivateModeStr(parsed.mode) && !(['画外系统','画外声源'].includes(classifyDialogueMode(parsed.speaker,parsed.mode,syncPolicy)) && publicExemptSet.has(parsed.speaker)));
      for (const { raw: pubLine, parsed } of addedPublicLines) {
        const hit = parsed.spoken.match(privateSystemLeakRe);
        if (hit) {
          errors.push(`双向保密拦截（${d.label}）：公播台词「${parsed.speaker}〔${parsed.mode}〕」疑似泄露私域系统底牌关键词「${hit[0]}」：${pubLine.slice(0, 80)}`);
        }
      }
      for (const rawLine of newLines) {
        const t = rawLine.trim();
        if (oldLines.some(ol => ol.trim() === t)) continue;
        const display=publicDisplayRisks(t,privateSystemLeakRe);
        if (display.exposed.length) errors.push('双向保密拦截（'+d.label+'）画面公开展示 '+display.exposed.join('、'));
        if (!isDanmakuQuoteLine(t) && !t.startsWith('|')) continue;
        const hit = t.match(privateSystemLeakRe);
        if (hit) {
          errors.push(`双向保密拦截（${d.label}）：公播弹幕/表格行疑似泄露私域系统底牌关键词「${hit[0]}」：${t.slice(0, 80)}`);
        }
      }
    }

    // 4. 纯戏剧正文防泄露工程词 & 防敏感原词回流（排除戏眼/锚点/后期公播弹幕层等元引用块）
    for (const rawLine of newLines) {
      const t = rawLine.trim();
      if (!t || t.startsWith('#')) continue;
      if (oldLines.some(ol => ol.trim() === t)) continue;
      if (!t.startsWith('>') && !t.startsWith('|')) {
        const engHit = t.match(SCRIPT_ENGINEERING_LEAK_RE);
        if (engHit) {
          errors.push(`纯戏剧边界拦截（${d.label}）：剧本正文混入后期/机位工程词「${engHit[0]}」：${t.slice(0, 70)}`);
        }
      }
      const isMetaHeader = t.startsWith('>') && !isDanmakuQuoteLine(t);
      if (!isMetaHeader) {
        if (rawSensitiveOriginRe) {
          const rawSensHit = t.match(rawSensitiveOriginRe);
          if (rawSensHit) {
            errors.push(`合规称谓拦截（${d.label}）：新增/修改内容包含未架空敏感原词「${rawSensHit[0]}」，须改用统一架空称谓：${t.slice(0, 70)}`);
          }
        }
        const hardTextHits = scanConcreteTextDeadlines(t);
        if (hardTextHits.length) {
          errors.push(`极简真违法底线拦截（${d.label}）：新增/修改内容触犯硬底线「${[...new Set(hardTextHits)].join('、')}」：${t.slice(0, 70)}`);
        }
      }
    }
  }

  if (
    errors.length === 0
    && appliedDiffs.length > 1
    && allOldClosedParsed.some(cp => {
      const core = normSpoken(cp.spoken);
      return allAddedOpenNorms.some(pub => hasClosedLeakOverlap(core, pub));
    })
  ) {
    errors.push('双向保密拦截（跨块复合变更）：检测到原有〔闭口/内心〕保密台词内容在多段修订中被洗为非保密公播台词或有声弹幕！');
  }

  return { errors, warnings };
}

/**
 * 能力 2：回填网页 Skill 1 返回的剧本 Patch 包（支持多组 SEARCH/REPLACE、同场多块叠加、双向保密校验与 --演练）。
 */
export function 回填剧本Patch(ctx, r = {}) {
  const scriptAbs = resolveUserPath(ctx.dir, r.剧本, '--剧本');
  const replyAbs = resolveUserPath(ctx.dir, r.回执, '--回执');
  const dryRun = Boolean(r.演练);
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);
  const redactions = resolveBlindReviewRedactions(syncPolicy);

  const origRaw = fs.readFileSync(scriptAbs, 'utf8');
  const eol = detectEol(origRaw);
  const origLF = normalizeLF(origRaw);
  const replyRaw = fs.readFileSync(replyAbs, 'utf8');

  const origParsed = parseScreenplayMarkdown(origLF, { syncPolicy });
  const actualBaseSha256 = origParsed.baseSha256;
  const actualBaseVersion = inferBaseVersionFromPath(scriptAbs, r.底稿版本);
  const expectedShaArg = r.底稿哈希 ? String(r.底稿哈希).trim() : '';
  if (expectedShaArg && !matchesSha256Anchor(expectedShaArg, actualBaseSha256)) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
      解析Patch块数: 0,
      错误: [`底稿指纹核验失败：期望 base_sha256="${expectedShaArg}"，实际剧本为 "${actualBaseSha256}"`],
      警告: [],
    };
  }

  let envelope;
  try {
    envelope = parseScriptReplyEnvelope(replyRaw, actualBaseSha256, origParsed.scenes, origLF);
  } catch (err) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
      解析Patch块数: 0,
      错误: [err.message],
      警告: [],
    };
  }

  const { patches, verdict } = envelope;
  const explicitVerArg = r.底稿版本 ? String(r.底稿版本).trim() : '';
  const verifyReplyAnchor = (item, label) => {
    if (expectedShaArg && !item.baseSha256) {
      return `${label} 缺少 base_sha256 属性（当前已显式要求核对底稿指纹 "${expectedShaArg}"）`;
    }
    if (explicitVerArg && !item.baseVersion) {
      return `${label} 缺少 base_version 属性（当前已显式要求核对底稿版本 "${explicitVerArg}"）`;
    }
    if (item.baseSha256 && !matchesSha256Anchor(item.baseSha256, actualBaseSha256)) {
      return `${label} 底稿指纹不匹配：回执声明 base_sha256="${item.baseSha256}"，当前底稿为 "${actualBaseSha256}"`;
    }
    if (item.baseVersion && actualBaseVersion && item.baseVersion !== actualBaseVersion) {
      return `${label} 底稿版本不匹配：回执声明 base_version="${item.baseVersion}"，当前底稿为 "${actualBaseVersion}"`;
    }
    return null;
  };

  if (verdict) {
    const vAnchorErr = verifyReplyAnchor(verdict, 'SCRIPT_VERDICT');
    if (vAnchorErr || verdict.verdict !== 'PASS') {
      return {
        状态: 'blocked',
        演练: dryRun,
        已写入: false,
        剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
        解析Patch块数: patches.length,
        错误: [vAnchorErr || `SCRIPT_VERDICT 结论为 ${verdict.verdict}${verdict.summary ? `（${verdict.summary}）` : ''}（硬伤打回，禁止回填改稿）`],
        警告: [],
      };
    }
    if (patches.length > 0) {
      return {
        状态: 'blocked',
        演练: dryRun,
        已写入: false,
        剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
        解析Patch块数: patches.length,
        错误: ['回执同时包含 SCRIPT_VERDICT verdict="PASS"（零修改结论）与 SCRIPT_PATCH 修订块，结论冲突已阻断。'],
        警告: [],
      };
    }
    return {
      状态: 'checked',
      演练: dryRun,
      已写入: false,
      应用Patch数: 0,
      底稿哈希: actualBaseSha256,
      结论: verdict.verdict,
      警告: envelope.audit.warnings,
      提示: '机器回执 <<<SCRIPT_VERDICT verdict="PASS">>> 核验通过，无需改稿。',
    };
  }

  if (!patches.length) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
      解析Patch块数: 0,
      错误: ['回执未包含任何 <<<SCRIPT_PATCH>>> 修订块或 <<<SCRIPT_VERDICT verdict="PASS">>> 机器结论，严禁空回执放行。'],
      警告: [],
    };
  }

  let currentLF = origLF;
  const appliedDiffs = [];
  const errors = [];

  for (let idx = 0; idx < patches.length; idx++) {
    const p = patches[idx];
    const label = `Patch#${idx + 1}(${p.mode}${p.scene ? `:${p.scene}` : ''})`;
    const anchorErr = verifyReplyAnchor(p, label);
    if (anchorErr) {
      errors.push(anchorErr);
      continue;
    }
    try {
      if (p.mode === 'replace') {
        for (let j = 0; j < p.pairs.length; j++) {
          const span = resolveScriptPatchTargetSpan(currentLF, p.scene, syncPolicy);
          const pair = p.pairs[j];
          const res = applyTolerantSearchReplace(currentLF, pair.search, pair.replace, `${label}[${j + 1}]`);
          if (res.startLineNo < span.startLineNo || res.endLineNo > span.endLineNo) {
            throw Error(
              `${label}[${j + 1}] SEARCH 命中位置（L${res.startLineNo}–L${res.endLineNo}）不在声明场次 "${p.scene}"（L${span.startLineNo}–L${span.endLineNo}）范围内`,
            );
          }
          currentLF = res.text;
          appliedDiffs.push({
            label: `${label}[${j + 1}]`,
            mode: 'replace',
            matchType: res.matchType,
            before: pair.search,
            after: pair.replace,
          });
        }
      } else if (p.mode === 'scene') {
        const res = replaceScriptSceneBlock(currentLF, p.scene, p.content, syncPolicy);
        currentLF = res.nextText;
        appliedDiffs.push({
          label,
          mode: 'scene',
          matchType: 'scene_heading',
          before: res.oldScene,
          after: p.content,
        });
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  const safety = validateScriptPatchSafety(origLF, currentLF, appliedDiffs, redactions, syncPolicy);
  errors.push(...safety.errors);

  const beforeCap = analyzeScriptCapacity(origLF, redactions, syncPolicy);
  const afterCap = analyzeScriptCapacity(currentLF, redactions, syncPolicy);
  const { warnings, statedChange, batched } = envelope.audit;
  safety.warnings.push(...warnings);
  if (!errors.length && !batched && statedChange !== undefined && statedChange !== afterCap.spokenTotal - beforeCap.spokenTotal) {
    safety.warnings.push('净字数变化与本地纯有声字数净差不一致，请核对统计口径');
  }
  if (!errors.length && beforeCap.scenes.length === afterCap.scenes.length) {
    const targets = new Map();
    for (const p of patches) {
      let scene;
      try { scene = resolveCanonicalSceneTarget(beforeCap.scenes, p.scene); }
      catch { continue; } // 集末状态或仅在前一块修改后才成立的场名
      targets.set(scene, targets.get(scene) || p.mode === 'scene');
    }
    for (const [scene, wholeScene] of targets) {
      const note = auditSceneChange(scene, afterCap.scenes[scene.index - 1], wholeScene);
      if (note) safety.warnings.push(note);
    }
  }

  if (errors.length > 0) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
      解析Patch块数: patches.length,
      错误: errors,
      警告: safety.warnings,
    };
  }

  let backupFile = null;
  if (!dryRun) {
    backupFile = writeBackupFile(ctx.dir, scriptAbs, 'script');
    fs.writeFileSync(scriptAbs, restoreEol(currentLF, eol), 'utf8');
  }

  return {
    状态: 'checked',
    演练: dryRun,
    已写入: !dryRun,
    剧本文件: path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/'),
    备份文件: backupFile,
    应用替换项数: appliedDiffs.length,
    字数变化: {
      改前纯有声字数: beforeCap.spokenTotal,
      改后纯有声字数: afterCap.spokenTotal,
      净差值: afterCap.spokenTotal - beforeCap.spokenTotal,
    },
    变更摘要: appliedDiffs.map(d => ({
      项: d.label,
      匹配方式: d.matchType,
      改前预览: d.before.slice(0, 70),
      改后预览: d.after.slice(0, 70),
    })),
    警告: safety.warnings,
  };
}

/**
 * 提取视频提示词的直出有声台词字速（避开八段式【声音】复述双算，精准统计显式标注的画内开口/闭口心声/画外系统与公告，剔除无标签默念与牌匾/UI 引文，并计算分秒子区间局部峰值字速）。
 */
export function analyzePromptSpeechRate(promptText, durationSec) {
  const lf = normalizeLF(剥离参考职责头(promptText))
    .replace(/〔(画内开口|开口|闭口心声|闭口\s*OS|OS|画外系统|画外公告|画外声源|画外)〕|\[开口\]/giu,
      (_, m) => '[' + (!m || m === '开口' ? '画内开口' : m) + ']');
  // 若存在【时间线与动作】段落，仅扫描该段，避免【声音】段二次复述造成台词双倍计算
  let scanArea = lf;
  const timelineMatch = lf.match(/【时间线与动作】\s*\n([\s\S]*?)(?=\n【[^】]+】|\s*$)/u);
  if (timelineMatch) {
    scanArea = timelineMatch[1];
  } else {
    // 无八段标题时，剔除【参考资产】等非表演段，以及自然导演段顶部的“参考素材职责：”与末尾的“声音：/音效：/环境音：”总结复述句，避免台词双算或误算资产说明引文
    scanArea = lf
      .replace(/【(?:参考资产|场景与起始状态|摄影机|光线与风格|终止状态|画面与终止状态|画面边界|声音)】[\s\S]*?(?=\n【|$)/gu, '')
      .replace(/(?:^|\n)\s*(?:声音|音效|声效|环境音|配乐|同期声总结)\s*[：:][^\n]*/gu, '');
  }
  scanArea = scanArea.replace(/(?:^|\n)\s*(?:参考素材职责|参考分配|参考绑定)\s*[：:][^\n]*/gu, '');

  const dur = Number(durationSec);
  const allTokens = [...scanArea.matchAll(TIMED_TOKEN_RE)].map(m => {
    if (m[1] !== undefined && m[2] !== undefined) {
      const start = Number(m[1]);
      const end = Number(m[2]);
      return { kind: 'range', index: m.index, endIndex: m.index + m[0].length, start, end, sec: Number((end - start).toFixed(3)) };
    }
    if (m[3] !== undefined) {
      const tailSec = Number(m[3]);
      const end = Number.isFinite(dur) && dur > 0 ? dur : tailSec;
      const start = Number.isFinite(dur) && dur > tailSec ? Number((dur - tailSec).toFixed(3)) : 0;
      return { kind: 'range', index: m.index, endIndex: m.index + m[0].length, start, end, sec: Number(Math.max(0.1, end - start).toFixed(3)) };
    }
    const pt = Number(m[4]);
    return { kind: 'point', index: m.index, endIndex: m.index + m[0].length, start: pt, end: null, sec: null };
  });

  let totalSpokenChars = 0;
  const spokenItems = [];
  const performanceQuotes = [];
  const windowAgg = new Map(); // rangeKey -> { range, start, end, windowSec, chars, quotes[] }

  for (const qm of scanArea.matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」|『([^』]+)』|‘([^’\n]+)’/gu)) {
    const fullQuote = qm[0];
    const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? qm[5] ?? '').trim();
    if (!inner) continue;
    const pureLen = countPureSpokenChars(inner);
    if (pureLen === 0) continue;

    const lineStart = scanArea.lastIndexOf('\n', qm.index) + 1;
    const fullLinePrefix = scanArea.slice(lineStart, qm.index);
    const sentencePrefix = fullLinePrefix.split(/[。；;！!？?]/u).at(-1) || '';
    if (qm[5] && !/(?:开口|心声|默念|说|喊|问|答|道|播报|画外音|\bOS)[\]】〕：:\s]*$/iu.test(sentencePrefix)) continue;
    const prefix = scanArea.slice(Math.max(lineStart, qm.index - 40), qm.index);
    const localClausePrefix = prefix.split(/[，,。；;！!？?]/u).at(-1) || '';
    const suffix = scanArea.slice(qm.index + fullQuote.length, qm.index + fullQuote.length + 20);
    const isCornerQuote = fullQuote.startsWith('「') || fullQuote.startsWith('『');
    // 只剔除明确的落字/重音提示。真正的重复呼喊仍逐次计字。
    if (!/\]\s*[：:]?\s*$/u.test(localClausePrefix) &&
        (/(?:重音(?:轻)?落在|重读|咬住|说到|念到|读到|唱到|喊到|尾音落在|强调)\s*$/u.test(localClausePrefix) ||
         /^\s*(?:[这两三四]个?)?字(?:落|收|说|音|时|后|前|上|瞥|抬|转|压|停|[，,。])/u.test(suffix))) {
      performanceQuotes.push(inner);
      continue;
    }

    const hasExplicitVoiceTag =
      /\[(?:画内开口|闭口心声|闭口\s*OS|\bOS\b|画外[^\]]*)\]/iu.test(sentencePrefix)
      || (
        /(?:@音频\d+|\{\{\s*ref\s+\d+\s*\}\})/u.test(sentencePrefix)
        && /(?:说|道|问|答|回答|低语|喝|喊|唤|播报|续播|播完|开口|回应|快答|笑唤|欢呼|冷嘲|劝阻|急说|低问|画内开口|画外|贴耳|女声|男声|童声|提示音|语音|嗓音|低声|沉声|轻声|高声|嘶吼|怒吼|咆哮|厉喝|暴喝|自语|吐槽|念道|宣读|播道|开口道|喊道|笑道|叹道|骂道|内心独白|独白|心声|\bOS\b|旁白|响起|落下|传来|传出)[^。！？!\n]{0,24}$/iu.test(sentencePrefix)
      )
      || /(?:男声|女声|童声|嗓音|画外|脑海|耳畔)[^。！？!\n]{0,24}(?:内心独白|独白|心声|\bOS\b|提示音|播报|响起|落下|传来|传出)[^。！？!\n]{0,18}$/iu.test(sentencePrefix);

    if (ONOMATOPOEIA_ONLY_RE.test(inner.replace(PUNCT_AND_SPACE_RE, ''))) continue;
    if (!hasExplicitVoiceTag) {
      if (/(?:路牌|门牌|招牌)\s*[：:]\s*$/u.test(localClausePrefix)) continue;
      if (NON_SPOKEN_QUOTE_SUFFIX_RE.test(suffix)) continue;
      if (NON_SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
      // 跳过带 `/` 或 `+/-数字` 的界面面板字样（如“入账 +12,850 / 余额 12,910 / 力量 +20%”），防止纯 UI 字卡误算真人语速
      if (/(?:获得奖励|入账|余额|结算|解锁|积分|属性|力量|耐力|敏捷|体质|攻击|防御|生命|能量|冷却|经验|等级)[^”"\n]{0,24}(?:[+\-]\s*\d|\/)/u.test(inner)) continue;
      if (/[+\-]\s*\d/.test(inner) && /\//.test(inner)) continue;
      if (
        /(?:面板|光幕|字卡|提示卡|结算卡|浮现|显示|弹出|标有|印着|刻着|写着|呈现)[^。！？!\n]{0,24}$/u.test(localClausePrefix)
        && !SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)
      ) continue;
      if (/(?:发出|响起|传来)[^。！？!\n]{0,8}$/u.test(localClausePrefix) && pureLen <= 4 && !SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
      if (isCornerQuote && !SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
    }
    // 跳过纯英文运镜词或编号标签
    if (!hasExplicitVoiceTag && /^[A-Za-z0-9\s+./:_-]+$/u.test(inner)) continue;

    // 定位离该引文最近的前置时间标记（支持区间 1.3—4.2 秒 与自然段单点 3.0 秒起 → 同段后续时间点或全镜尾秒）
    const paraBreakBefore = scanArea.lastIndexOf('\n\n', qm.index);
    const paraStart = paraBreakBefore === -1 ? 0 : paraBreakBefore + 2;
    const paraBreakAfter = scanArea.indexOf('\n\n', qm.index);
    const paraEnd = paraBreakAfter === -1 ? scanArea.length : paraBreakAfter;

    let prevToken = null;
    let nextInPara = null;
    let nextAcross = null;
    for (const tk of allTokens) {
      if (tk.index <= qm.index) {
        if (tk.index >= paraStart) prevToken = tk;
      } else if (prevToken && tk.start > prevToken.start) {
        if (tk.index < paraEnd && !nextInPara) nextInPara = tk;
        if (!nextAcross) nextAcross = tk;
      }
    }

    let matchedWin = null;
    if (prevToken) {
      if (prevToken.kind === 'range' && prevToken.sec > 0) {
        matchedWin = { start: prevToken.start, end: prevToken.end, sec: prevToken.sec };
      } else if (prevToken.kind === 'point') {
        const endSec = nextInPara
          ? nextInPara.start
          : (Number.isFinite(dur) && dur > prevToken.start ? dur : nextAcross?.start ?? null);
        if (endSec !== null && endSec > prevToken.start) {
          matchedWin = { start: prevToken.start, end: endSec, sec: Number((endSec - prevToken.start).toFixed(3)) };
        }
      }
    }

    const lastQuoteClose = Math.max(
      scanArea.lastIndexOf('”', qm.index - 1),
      scanArea.lastIndexOf('」', qm.index - 1),
      scanArea.lastIndexOf('』', qm.index - 1),
      scanArea.lastIndexOf('’', qm.index - 1),
      scanArea.lastIndexOf('"', qm.index - 1),
    );
    const tailPrefix = scanArea.slice(Math.max(lineStart, qm.index - 56, lastQuoteClose + 1), qm.index);
    const isExplicitOnCam = /[\[〔](?:画内开口|开口)[\]〕]/u.test(tailPrefix);
    const isOffCamOrOs = !isExplicitOnCam && /[\[〔](?:闭口心声|闭口\s*OS|\bOS\b|画外[^\]〕]*)[\]〕]|(?:闭口心声|闭口\s*OS|内心独白|心声|\bOS\b|画外(?:系统|公告|声源|广播|无线电|通话)?|旁白|系统播报|系统提示|无线电|广播)/iu.test(tailPrefix);
    const isOnCam = !isOffCamOrOs;
    const innerForPause = inner.replace(/^(?:……|\.{3,}|——|—{2,})+/u, '').replace(/(?:……|\.{3,}|——|—{2,})+$/u, '');
    const pauseMarks = (innerForPause.match(/(?:……|\.{3,}|——|—{2,})/gu) || []).length;
    const endsWithCommaCut = /[，,、]\s*$/u.test(inner);

    totalSpokenChars += pureLen;
    spokenItems.push({
      text: inner,
      pureLen,
      isOnCam,
      pauseMarks,
      endsWithCommaCut,
      window: matchedWin ? `${matchedWin.start}-${matchedWin.end}s` : null,
    });

    if (matchedWin) {
      const key = `${matchedWin.start}-${matchedWin.end}`;
      const prev = windowAgg.get(key) || {
        range: `${matchedWin.start}-${matchedWin.end}s`,
        start: matchedWin.start,
        end: matchedWin.end,
        windowSec: matchedWin.sec,
        chars: 0,
        quotes: [],
      };
      prev.chars += pureLen;
      prev.quotes.push(inner);
      windowAgg.set(key, prev);
    }
  }

  const overallRate = Number.isFinite(dur) && dur > 0 ? Number((totalSpokenChars / dur).toFixed(2)) : null;

  const timedWindows = [...windowAgg.values()].map(w => ({
    range: w.range,
    windowSec: w.windowSec,
    chars: w.chars,
    rate: Number((w.chars / w.windowSec).toFixed(2)),
  }));

  let peakSubWindow = null;
  for (const w of timedWindows) {
    if (!peakSubWindow || w.rate > peakSubWindow.rate) peakSubWindow = w;
  }

  const speechNormalHigh = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[1]) || 5.5;
  const speechWarnLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.偏快提醒) || 6.0;
  const speechBurstLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 7.5;
  const tailGuard = DEFAULT_PROMPT_POLICY.单镜发声护尾 || {};
  const leadInSec = Number(tailGuard.前摇秒) || 0.4;
  const closeMarginSec = Number(tailGuard.闭口余量秒) || 0.6;
  const pausePerMarkSec = Number(tailGuard.停顿标点折算秒) || 0.35;
  const onCamRateLimit = Number(tailGuard.画内有效语速提醒) || 6.5;

  const hasOnCam = spokenItems.some(x => x.isOnCam);
  const onCamSpokenChars = spokenItems.reduce((s, x) => s + (x.isOnCam ? x.pureLen : 0), 0);
  const pauseMarksCount = spokenItems.reduce((s, x) => s + (x.isOnCam ? (x.pauseMarks || 0) : 0), 0);
  const pauseSec = Number((pauseMarksCount * pausePerMarkSec).toFixed(2));
  const reserveSec = hasOnCam ? Number((leadInSec + closeMarginSec).toFixed(2)) : 0;
  const effectiveWindowSec = Number.isFinite(dur) && dur > 0 && hasOnCam
    ? Number((dur - reserveSec - pauseSec).toFixed(2))
    : null;
  const effectiveOnCamRate = hasOnCam && onCamSpokenChars >= 10 && Number.isFinite(dur) && dur > 0
    ? (effectiveWindowSec > 0 ? Number((onCamSpokenChars / effectiveWindowSec).toFixed(2)) : Infinity)
    : null;
  const endsWithCommaCut = Boolean(spokenItems.length > 0 && spokenItems.at(-1).endsWithCommaCut);

  const warnings = [];
  const hitBurstP0 = overallRate !== null && totalSpokenChars >= 10 && overallRate > speechBurstLimit;
  const hitOnCamTail = !hitBurstP0 && effectiveOnCamRate !== null && effectiveOnCamRate > onCamRateLimit;
  if (hitBurstP0) warnings.push(`[全镜物理爆窗P0 ${overallRate}字/秒]`);
  else if (hitOnCamTail) {
    const rateLabel = Number.isFinite(effectiveOnCamRate) ? `${effectiveOnCamRate}字/秒` : '净窗≤0s';
    warnings.push(`[画内净窗吞尾提醒 有效${effectiveWindowSec}s=${rateLabel}]`);
  } else if (overallRate !== null && overallRate > speechWarnLimit) {
    warnings.push(`[全镜偏快提醒 ${overallRate}字/秒]`);
  }
  if (endsWithCommaCut) {
    warnings.push('[跨镜悬空断句提醒]');
  }

  if (peakSubWindow && peakSubWindow.rate > speechWarnLimit) {
    warnings.push(`[局部子窗偏快提醒 ${peakSubWindow.range} ${peakSubWindow.chars}字/${peakSubWindow.windowSec}s=${peakSubWindow.rate}字/秒]`);
  }

  return {
    totalSpokenChars,
    onCamSpokenChars,
    overallRate,
    pauseMarksCount,
    pauseSec,
    effectiveWindowSec,
    effectiveOnCamRate,
    endsWithCommaCut,
    spokenItems, performanceQuotes,
    timedWindows,
    peakSubWindow,
    warnings,
  };
}

export function parseHandoffRefsForTxtDir(txtDirAbs) {
  const parentDir = path.dirname(txtDirAbs);
  const txtDirBase = path.basename(txtDirAbs);
  const map = new Map(); // seg -> refs[]
  if (!fs.existsSync(parentDir)) return map;
  const collectMdCandidates = (dirAbs, fromArchive = false) => {
    if (!fs.existsSync(dirAbs)) return [];
    return fs.readdirSync(dirAbs)
      .filter(f => f.endsWith('.md') && /手点交接单|交接单|清单/u.test(f))
      .sort()
      .map(f => {
        const raw = normalizeLF(fs.readFileSync(path.join(dirAbs, f), 'utf8'));
        const hitsDir = Boolean(txtDirBase && (raw.includes(`${txtDirBase}/`) || raw.includes(`${encodeURIComponent(txtDirBase)}/`)));
        return { f, baseDir: dirAbs, raw, hitsDir, fromArchive };
      });
  };
  // 优先读取当前目录中引用当前净稿目录名（如 实送净稿_3.0.0）的交接单，其次当前目录交接单，最后兜底 历史归档/
  const scored = [
    ...collectMdCandidates(parentDir, false),
    ...collectMdCandidates(path.join(parentDir, '历史归档'), true),
  ];
  const ordered = [
    ...scored.filter(x => x.hitsDir && !x.fromArchive),
    ...scored.filter(x => x.hitsDir && x.fromArchive),
    ...scored.filter(x => !x.hitsDir && !x.fromArchive),
    ...scored.filter(x => !x.hitsDir && x.fromArchive),
  ];
  const refRe = /`(\s*@(?:图片|音频|视频)\d+)`[：:]\s*\[([^\]]+)\]\((?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))\)/gu;
  for (const { raw, baseDir } of ordered) {
    for (const sec of raw.split(/\n(?=###\s+)/u)) {
      const hm = sec.match(/^###\s+(?:\d+\.\s*)?`?([A-Za-z0-9_-]+)`?/u);
      if (!hm) continue;
      const seg = hm[1].trim();
      const refs = [];
      for (const rm of sec.matchAll(refRe)) {
        const tag = rm[1].trim();
        const name = rm[2].trim();
        let target = (rm[3] ?? rm[4] ?? '').trim().split('#')[0];
        if (!target) continue;
        if (/^file:\/\//i.test(target)) {
          try { target = fileURLToPath(target); } catch { /* keep */ }
        } else {
          let decoded = target;
          try { decoded = decodeURIComponent(target); } catch { /* keep raw */ }
          const resolvedFromBase = path.resolve(baseDir, decoded);
          target = fs.existsSync(resolvedFromBase) ? resolvedFromBase : path.resolve(parentDir, decoded);
        }
        const mediaType = tag.startsWith('@音频') ? 'audio' : tag.startsWith('@视频') ? 'video' : 'image';
        refs.push({ tag, mediaType, name, absPath: target });
      }
      if (refs.length && !map.has(seg)) map.set(seg, refs);
    }
  }
  return map;
}

function extractEndingSummary(promptText) {
  const lf = normalizeLF(promptText);
  const m = lf.match(/【(?:终止状态|画面与终止状态)】\s*\n([^\n]+)/u);
  if (m) return m[1].trim().slice(0, 140);
  const nonEmpty = lf.split('\n').map(l => l.trim()).filter(Boolean);
  return (nonEmpty.at(-1) || '').slice(0, 120);
}

export function loadStoryboardItems(projectDir, sourceAbs, options = {}) {
  const stat = fs.statSync(sourceAbs);
  const syncPolicy = loadProjectSyncPolicy(projectDir);
  const epFilter = options.集 ? String(options.集).trim() : null;
  const onlyPending = Boolean(options.仅待生成);
  const items = [];

  if (stat.isDirectory()) {
    // 形态 C：独立实送净稿目录 (*.txt)；若传入的是 OiiOii 派生目录（无 .txt 但含 oiioii_composition.json），自动识别其清单文件
    const txts = fs.readdirSync(sourceAbs).filter(f => f.endsWith('.txt')).sort(naturalCompare);
    const oiCompCandidate = path.join(sourceAbs, 'oiioii_composition.json');
    if (txts.length === 0 && fs.existsSync(oiCompCandidate)) {
      return {
        ...loadStoryboardItems(projectDir, oiCompCandidate, options),
        resolvedSourceAbs: oiCompCandidate,
      };
    }
    const handoffRefs = parseHandoffRefsForTxtDir(sourceAbs);
    for (const name of txts) {
      const fullAbs = path.join(sourceAbs, name);
      const prompt = normalizeLF(fs.readFileSync(fullAbs, 'utf8')).trim();
      const firstLine = (prompt.split('\n')[0] || '').trim();
      const segMatch = name.match(/^([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*?)(?=_(?:[^\x00-\x7F]|\d+s)|\.(?:txt)$)/iu);
      const seg = (segMatch ? segMatch[1] : name.split('_')[0]).trim();
      if (epFilter && !matchesEpisodeFilter(seg, '', epFilter)) continue;
      const durM = firstLine.match(/^(\d+(?:\.\d+)?)\s*秒/u)
        || name.match(/_(\d+)s(?:_|\.txt)/iu)
        || name.match(/(\d+)s(?:整段|长段)/iu)
        || seg.match(/(\d+)S$/iu);
      let duration = durM ? Number(durM[1]) : null;
      if (duration === null) {
        let maxEnd = 0;
        for (const tm of prompt.matchAll(/(?:^|\n)\s*\d+(?:\.\d+)?\s*[—\-–~至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/gu)) {
          const endVal = Number(tm[1]);
          if (Number.isFinite(endVal) && endVal > maxEnd) maxEnd = endVal;
        }
        if (maxEnd > 0) duration = maxEnd;
      }
      const resM = firstLine.match(/\b(480p|720p|1080p|2k|4k)\b/iu) || name.match(/_(480p|720p|1080p)(?:_|\.txt)/iu);
      const isSeedanceName = /seedance|即梦/iu.test(name);
      const isHappyWanName = /happywan/iu.test(name) || /happywan/iu.test(firstLine);
      const isHappyWanPrime = /happywan[-_\s]?prime/iu.test(name) || /happywan[-_\s]?prime/iu.test(firstLine);
      const isMagi = /magi[-_]?2/iu.test(name) || /magi[-_]?2/iu.test(firstLine);
      const slotSyntax = /\{\{ref\s+\d+\}\}/u.test(prompt) ? '{{ref k}}' : '@图片k/@音频m';
      const inferredRoute = resolveEpisodeShotVideoRoute({
        duration: duration || 8,
        prompt,
        title: name,
        model: isMagi ? 'magi-2' : (isSeedanceName ? 'seedance2.5' : (isHappyWanPrime ? 'happywan-prime' : (isHappyWanName ? 'happywan' : undefined))),
        targetChannel: slotSyntax === '{{ref k}}' || isSeedanceName ? 'toonflow' : undefined,
      }, syncPolicy);
      const resolution = resM ? resM[1].toLowerCase() : (inferredRoute.resolution || '1080p');
      const modelLabel = isHappyWanName
        ? (isHappyWanPrime ? 'OiiOii HappyWan Prime' : 'OiiOii HappyWan')
        : (isMagi
          ? 'OiiOii Magi-2'
          : (inferredRoute.platform === 'toonflow'
            ? 'Toonflow Seedance 2.5'
            : (/prime/iu.test(String(inferredRoute.model || '')) ? 'OiiOii HappyWan Prime' : (isHappyWanOiioiiPolicy(syncPolicy) ? 'OiiOii HappyWan' : 'OiiOii Magi-2'))));
      const boundRefs = (handoffRefs.get(seg) || []).map(ref => {
        let audioSec = null;
        let bytes = null;
        if (ref.absPath && fs.existsSync(ref.absPath)) {
          try { bytes = fs.statSync(ref.absPath).size; } catch { /* ignore */ }
        }
        if (ref.mediaType === 'audio' && ref.absPath && fs.existsSync(ref.absPath) && /\.(?:wav|mp3|m4a)$/iu.test(ref.absPath)) {
          try { audioSec = probeAudioDurationSeconds(ref.absPath); } catch { /* ignore */ }
        }
        return {
          tag: ref.tag,
          mediaType: ref.mediaType,
          file: ref.name,
          rel: ref.rel || ref.name,
          absPath: ref.absPath || null,
          bytes,
          isClear4View: ref.mediaType === 'image' && isClear4ViewPath(ref.absPath || ref.name, syncPolicy.clear4ViewPatterns),
          isWebp: ref.mediaType === 'image' && /\.webp$/iu.test(ref.name),
          isKeyFrame: inferRefIsKeyFrame({ file: ref.name, mediaType: ref.mediaType }),
          audioSec,
        };
      });
      items.push({
        sourceKind: 'txt_dir',
        filePath: fullAbs,
        seg,
        title: name.replace(/\.txt$/u, ''),
        channel: isHappyWanName ? 'oiioii_happywan' : (isMagi ? 'oiioii_magi2' : (isSeedanceName ? 'toonflow_seedance25' : 'standalone_txt')),
        modelLabel,
        duration,
        resolution,
        slotSyntax,
        status: 'empty',
        refs: boundRefs,
        prompt,
      });
    }
    return { sourceKind: 'txt_dir', items };
  }

  const parsed = JSON.parse(fs.readFileSync(sourceAbs, 'utf8').replace(/^\uFEFF/u, ''));
  if (parsed.toonflowCanvas === true) {
    // 形态 A：Toonflow 画布 JSON（兼容位于 已完结画布/旧分集遗留 等子目录内的画布，向上定位工作区根）
    let toonsDir = path.dirname(sourceAbs);
    let probeDir = toonsDir;
    for (let depth = 0; depth < 4; depth++) {
      if (fs.existsSync(path.join(probeDir, '04_声音')) || fs.existsSync(path.join(probeDir, '03_资产'))) {
        toonsDir = probeDir;
        break;
      }
      const up = path.dirname(probeDir);
      if (up === probeDir) break;
      probeDir = up;
    }
    const nodeMap = new Map((parsed.nodes || []).map(n => [n.id, n]));
    for (const n of parsed.nodes || []) {
      if (n.type !== 'remote-videoGenerationNode') continue;
      const label = String(n.data?.label || n.id);
      const seg = extractSegFromLabel(label);
      if (epFilter && !matchesEpisodeFilter(seg, path.basename(sourceAbs), epFilter)) continue;
      const life = inspectToonflowNodeLifecycle(n);
      const status = life.inFlight ? life.state : (life.hasGenerated ? 'generated' : 'empty');
      const prompt = normalizeLF(n.data?.prompt || '').trim();
      const duration = Number(n.data?.duration || 0) || null;
      const resolution = String(n.data?.resolution || '720p').trim();
      let modelTuple = n.data?.model;
      if (typeof modelTuple === 'string') {
        try { modelTuple = JSON.parse(modelTuple); } catch { /* keep */ }
      }
      const modelId = Array.isArray(modelTuple) ? (modelTuple[1] || modelTuple[0]) : String(modelTuple || 'Seedance 2.5');
      const refs = [];
      const rawVideoMode = shotMode({ rawData: n.data });
      try {
        const ordered = orderIncomingEdges(n, parsed.edges || []);
        ordered.forEach((edge, idx) => {
          const src = nodeMap.get(edge.source);
          const slot = resolveSourceOutput(src, edge, label);
          const abs = slot.rel ? path.resolve(toonsDir, slot.rel) : null;
          let audioSec = null;
          let bytes = null;
          if (abs && fs.existsSync(abs)) {
            try { bytes = fs.statSync(abs).size; } catch { /* ignore */ }
          }
          if (slot.mediaType === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
            try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
          }
          const characterIds = refCharacterIds({ characterIds: n.data?.refCharacterIds?.[idx] });
          const refRole = Array.isArray(n.data?.refRoles) ? String(n.data.refRoles[idx] || '').trim() : '';
          const refHasCharacter = Array.isArray(n.data?.refHasCharacters) && typeof n.data.refHasCharacters[idx] === 'boolean'
            ? n.data.refHasCharacters[idx]
            : undefined;

          const isKeyFrame = inferRefIsKeyFrame({
            role: refRole,
            rel: slot.rel,
            mode: rawVideoMode,
            mediaType: slot.mediaType,
          });
          refs.push({
            tag: `{{ref ${idx + 1}}}`,
            mediaType: slot.mediaType,
            ...(refRole ? { role: refRole } : {}),
            ...(characterIds.length ? { characterIds } : {}),
            ...(typeof refHasCharacter === 'boolean' ? { hasCharacter: refHasCharacter } : {}),
            file: slot.rel ? path.basename(slot.rel) : slot.sourceLabel,
            rel: slot.rel,
            sourceId: slot.sourceId,
            ...(slot.mediaType === 'text' ? { textSha256: sha256Text(slot.text || '') } : {}),
            absPath: abs,
            bytes,
            isClear4View: slot.mediaType === 'image' && isClear4ViewPath(slot.rel || '', syncPolicy.clear4ViewPatterns),
            isWebp: slot.mediaType === 'image' && /\.webp$/iu.test(slot.rel || ''),
            isKeyFrame,
            audioSec,
          });
        });
      } catch { /* keep partial */ }

      items.push({
        sourceKind: 'toonflow_canvas',
        nodeId: n.id,
        seg,
        title: label,
        channel: 'toonflow_seedance25',
        modelLabel: `Toonflow ${modelId}`,
        duration,
        resolution,
        ...(rawVideoMode ? { mode: rawVideoMode } : {}),
        ...(n.data?.contentProfile ? { contentProfile: n.data.contentProfile } : {}),
        slotSyntax: '{{ref k}}',
        status,
        inFlight: life.inFlight,
        allowShortSeedance: Boolean(n.data?.allowShortSeedance || n.data?.allowShortInToonflow),
        collapsed: onlyPending && status !== 'empty',
        refs,
        prompt,
        rawData: n.data || null,
      });
    }
    return { sourceKind: 'toonflow_canvas', items };
  }

  if (Array.isArray(parsed.nodes)) {
    // 形态 B：OiiOii oiioii_composition.json（支持多层子目录向上定位工作区根）
    const dir = path.dirname(sourceAbs);
    let toonsDir = path.resolve(projectDir) === dir ? dir : path.dirname(dir);
    let probeDir = dir;
    for (let depth = 0; depth < 5; depth++) {
      if (fs.existsSync(path.join(probeDir, '04_声音')) || fs.existsSync(path.join(probeDir, '03_资产'))) {
        toonsDir = probeDir;
        break;
      }
      const up = path.dirname(probeDir);
      if (up === probeDir) break;
      probeDir = up;
    }
    const draftsPath = path.join(dir, 'oiioii_drafts_result.json');
    const drafts = fs.existsSync(draftsPath) ? JSON.parse(fs.readFileSync(draftsPath, 'utf8').replace(/^\uFEFF/u, '')) : null;
    const mapByClient = new Map((drafts?.mapping || []).map(m => [m.client_id, m]));

    for (const node of parsed.nodes) {
      const m = mapByClient.get(node.client_id);
      const seg = m?.seg || extractSegFromLabel(node.title || node.client_id);
      if (epFilter && !matchesEpisodeFilter(seg, String(m?.ep || ''), epFilter)) continue;
      const status = m?.status || 'empty';
      if (isOiioiiRetiredStatus(status)) continue;
      const cfg = node.generation_config || {};
      const duration = Number(cfg.duration ?? m?.duration ?? 0) || null;
      const resolution = String(cfg.resolution || m?.resolution || '1080p');
      const modelVer = String(
        cfg.model_version
        || cfg.mcp_method_name
        || cfg.model
        || node.expected_model
        || node.expectedModel
        || parsed.expectedModel
        || m?.model
        || '',
      ).trim();
      const oiFamily = resolveOiioiiConfigModelFamily(cfg.mcp_method_name, modelVer);
      const isExplicitSeedance = oiFamily === 'seedance25' || /seedance/iu.test(modelVer);
      const isMagi = !isExplicitSeedance && (
        oiFamily === 'magi2'
        || /magi|generate_video_magi2|^2(?:\.0)?$/iu.test(modelVer)
        || (!modelVer && !oiFamily && isLegacyMagi2OiioiiPolicy(syncPolicy))
      );
      const isHappyWan = !isExplicitSeedance && !isMagi && (
        oiFamily === 'happywan'
        || oiFamily === 'happywanprime'
        || /happywan|generate_video_wan/iu.test(modelVer)
        || (!modelVer && !oiFamily && isHappyWanOiioiiPolicy(syncPolicy))
      );
      const refs = [];
      const counts = { image: 0, audio: 0, video: 0 };
      const mode = shotMode({ mode: m?.mode, rawData: node }) || null;
      const localPaths = Array.isArray(m?.refLocalPaths) ? m.refLocalPaths : [];
      const rawRefs = Array.isArray(node.references) ? node.references : [];
      rawRefs.forEach((ref, idx) => {
        const mt = ref.media_type || (String(ref.uri || '').startsWith('hogi://audio/') ? 'audio' : 'image');
        counts[mt] = (counts[mt] || 0) + 1;
        const tag = mt === 'audio' ? `@音频${counts[mt]}` : mt === 'video' ? `@视频${counts[mt]}` : `@图片${counts[mt]}`;
        const rel = localPaths[idx] || ref.uri || '';
        const abs = localPaths[idx] ? path.resolve(toonsDir, localPaths[idx]) : null;
        let audioSec = null;
        let bytes = null;
        if (abs && fs.existsSync(abs)) {
          try { bytes = fs.statSync(abs).size; } catch { /* ignore */ }
        }
        if (mt === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
          try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
        }
        const refRole = String(m?.refRoles?.[idx] || ref.role || '').trim();
        const characterIds = refCharacterIds({ ...ref, characterIds: m?.refCharacterIds?.[idx] ?? ref.characterIds });
        const refHasCharacter = Array.isArray(m?.refHasCharacters) && typeof m.refHasCharacters[idx] === 'boolean'
          ? m.refHasCharacters[idx]
          : (typeof ref.hasCharacter === 'boolean' ? ref.hasCharacter : undefined);
        const isKeyFrame = inferRefIsKeyFrame({
          role: refRole,
          rel,
          mode,
          mediaType: mt,
        });
        refs.push({
          tag,
          mediaType: mt,
          ...(refRole ? { role: refRole } : {}),
          ...(characterIds.length ? { characterIds } : {}),
          sourceRole: String(ref.role || '').trim(),
          sha256: m?.refSha256s?.[idx] || ref.sha256 || null,
          ...(typeof refHasCharacter === 'boolean' ? { hasCharacter: refHasCharacter } : {}),
          file: path.basename(rel),
          rel,
          uri: ref.uri || '',
          absPath: abs,
          bytes,
          isClear4View: mt === 'image' && isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns),
          isWebp: mt === 'image' && /\.webp$/iu.test(rel),
          isKeyFrame,
          audioSec,
        });
      });

      items.push({
        sourceKind: 'oiioii_composition',
        clientId: node.client_id,
        seg,
        title: node.title || seg,
        channel: isHappyWan ? 'oiioii_happywan' : (isMagi ? 'oiioii_magi2' : (isExplicitSeedance ? 'oiioii_seedance25' : 'oiioii_happywan')),
        modelLabel: isHappyWan
          ? ((oiFamily === 'happywanprime' || /prime/iu.test(`${modelVer} ${syncPolicy?.oiioiiPrimaryModel || ''}`)) ? 'OiiOii HappyWan Prime' : 'OiiOii HappyWan')
          : (isMagi ? 'OiiOii Magi-2' : (isExplicitSeedance ? 'OiiOii Seedance 2.5' : `OiiOii ${modelVer || 'HappyWan'}`)),
        duration,
        resolution,
        mode,
        ...(m?.contentProfile ? { contentProfile: m.contentProfile } : {}),
        slotSyntax: '@图片k/@音频m',
        status,
        inFlight: isOiioiiActiveTaskStatus(status),
        collapsed: onlyPending && status !== 'empty',
        refs,
        prompt: normalizeLF(node.prompt || '').trim(),
        rawData: { ...(m || {}), ...(node || {}) },
      });
    }
    return { sourceKind: 'oiioii_composition', items };
  }

  throw Error(`无法识别的分镜来源文件格式：${sourceAbs}`);
}

function computeStoryboardItemsSha256(items) {
  // 每次导出或回填独立读盘，同一参考只读一次。不要把本地绝对目录或文件正文写进盲审包。
  const hashes = new Map();
  const reference = ref => {
    const file = ref.absPath;
    if (file && !hashes.has(file)) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      hashes.set(file, stat?.isFile() ? 文件摘要(file).sha256 : null);
    }
    return {
      tag: ref.tag, type: ref.mediaType, role: ref.role || '', file: ref.rel || ref.file || '',
      sourceId: ref.sourceId || '', sourceRole: ref.sourceRole || '',
      uri: ref.uri || '', declared: ref.sha256 || '', content: ref.textSha256 || hashes.get(file) || null,
      hasCharacter: ref.hasCharacter ?? null, characterIds: ref.characterIds || [],
    };
  };
  const canonical = (items || []).map(it => ({
    seg: it.seg,
    duration: it.duration ?? null,
    resolution: it.resolution || '',
    promptSha256: sha256Text(normalizeLF(it.prompt || '').trim()),
    channel: it.channel, model: it.modelLabel, mode: it.mode || '', profile: it.contentProfile || '',
    configuredMode: shotMode({ rawData: it.rawData }),
    refs: (it.refs || []).map(reference),
  }));
  return sha256Text(JSON.stringify({ schema: 2, shots: canonical }));
}

function storyboardRefTag(ref) {
  if (ref.mediaType !== 'image') return '';
  const use = frameUse(ref.role);
  if (layoutLockConflict(ref) || use.conflict) return '/用途冲突待核';
  if (use.position === 'start') return '/首帧KF';
  if (use.position === 'end') return '/尾帧KF';
  if (use.isLayout || extractLayoutStem(ref.file)) return '/布局参考';
  if (use.position === 'reference') return '/过程参考';
  if (!ref.isKeyFrame) return '';
  const pos = framePosition(ref.file);
  return pos === 'end' ? '/尾帧KF' : pos === 'start' ? '/首帧KF' : '/关键帧待核';
}

/**
 * 能力 3：导出【分镜提示词送审数据包】（本地发往网页 Skill 2，零原著正文，纯 Prompt 用 <<<PROMPT_BODY>>> 物理隔离）。
 */
export function 导出分镜盲审包(ctx, r = {}) {
  const sourceAbs = resolveUserPath(ctx.dir, r.来源, '--来源');
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);
  const redactions = resolveBlindReviewRedactions(syncPolicy);
  const aspectRatio = syncPolicy.aspectRatio || '16:9';
  const extraBanned = syncPolicy.extraLeakedMetaPatterns || [];
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, extraBanned);
  const audioLocked = Boolean(r.干声已锁);

  const { sourceKind, items, resolvedSourceAbs } = loadStoryboardItems(ctx.dir, sourceAbs, {
    集: r.集,
    仅待生成: r.仅待生成,
  });
  const baseSha256 = computeStoryboardItemsSha256(items);
  const baseVersion = inferBaseVersionFromPath(resolvedSourceAbs || sourceAbs, r.底稿版本) || inferBaseVersionFromPath(sourceAbs, r.底稿版本);

  const redactionParts = [];
  if (redactions.privateSystemLeakTerms.length) {
    redactionParts.push(`公播对白禁泄私域词（${redactions.privateSystemLeakTerms.join('、')}）`);
  }
  if (redactions.rawSensitiveOriginTerms.length || redactions.novelSliceReplacements.length) {
    redactionParts.push(`已启用剧目敏感原词隔离规则（${redactions.rawSensitiveOriginTerms.length} 项禁回流 / ${redactions.novelSliceReplacements.length} 条脱敏映射）`);
  }

  const effectiveRoutingText = describeEffectiveEpisodeRouting(syncPolicy);
  const lines = [
    STORYBOARD_REVIEW_OPENING,
    '',
    '## 制片基准声明',
    `- **底稿核验锚点**：\`base_sha256=${baseSha256}\`${baseVersion ? ` ｜ \`base_version=${baseVersion}\`` : ''} ｜ 送审段号：${items.filter(x => !x.collapsed).map(x => x.seg).join('、') || '无'}`,
    `- **画幅比例**：**${aspectRatio}** ｜ **音频时序模式**：${audioLocked ? '**【干声已锁模式】**（总秒数守恒，改台词须标 `[⚠️需重跑本句BreezeBlue补音]`）' : '**【C1 原生同期声直出优先】**（主角开口/闭口心声、系统音与现场群声默认交模型原生直出；确需例外转 0 音净轨后期补音时，必须在 SHOT_PATCH 同步提供 `post_tts_reason` 说明局部补音窗口原因，严禁无故静默改为默片）'}`,
    `- **本集有效路由（由项目 配置/同步规则.json 动态生成）**：${effectiveRoutingText}`,
    `- **【项目需规避表述】**：${extraBanned.length ? extraBanned.join('、') : '无额外项'}（同时避免在画面描述中出现工程元词与否定词）`,
    ...(redactionParts.length ? [`- **【剧目微封脱敏与防泄密规则】**：${redactionParts.join('；')}`] : []),
    '',
    '---',
    '',
    `## 逐镜结构化送审清单（共 ${items.length} 段｜来源类型：${sourceKind}）`,
    '',
  ];

  let activeCount = 0;
  let collapsedCount = 0;
  let totalPrecheckAlerts = 0;
  const itemSummaries = [];

  for (const it of items) {
    if (it.collapsed) {
      collapsedCount++;
      lines.push(
        `### [已回片连戏参考] ${it.seg}（${it.duration ?? '?'}s｜${it.modelLabel}｜status=${it.status}）`,
        `- 末态衔接摘要：${extractEndingSummary(it.prompt)}`,
        '',
      );
      continue;
    }

    activeCount++;
    const speech = analyzePromptSpeechRate(it.prompt, it.duration);
    const budget = 统计提示词分段预算(it.prompt, { ...DEFAULT_PROMPT_POLICY, durationSec: it.duration });
    const promptNoDlg = stripDialogueQuotes(it.prompt);
    const leakedHits = effectiveMetaRe ? [...new Set(promptNoDlg.match(new RegExp(effectiveMetaRe.source, 'gu')) || [])] : [];
    const audioSumSec = Number(it.refs.reduce((s, x) => s + (x.audioSec || 0), 0).toFixed(3));

    const preAlerts = [...speech.warnings];
    if (audioSumSec > MAX_REF_AUDIO_SECONDS) preAlerts.push(`[参考音频超限 ${audioSumSec}s > ${MAX_REF_AUDIO_SECONDS}s]`);
    if (it.refs.some(x => x.isClear4View)) preAlerts.push('[⚠️误绑清晰四视图原版]');
    if (it.refs.some(x => x.isWebp)) preAlerts.push('[⚠️禁用.webp参考图]');
    if (budget.长度.正文UTF16 > (DEFAULT_PROMPT_POLICY.创作提醒线 ?? 4000)) preAlerts.push(`[提示词超创作提醒线 ${budget.长度.正文UTF16}字]`);
    if (leakedHits.length) preAlerts.push(`[命中黑名单元词：${leakedHits.join(',')}]`);
    const fragHits = findFragmentRun(it.prompt);
    if (fragHits.length >= 3) preAlerts.push(`[短拍碎秒提醒：${fragHits.join(',')}]`);
    const resErr = validateModelResolution(it.seg, it.modelLabel, it.resolution);
    if (resErr) preAlerts.push(`[分辨率违例：${it.resolution}]`);
    const dirSig = 扫描镜头导演信号({
      seg: it.seg,
      prompt: it.prompt,
      promptNoDlg,
      refs: it.refs,
      mode: it.mode,
      duration: it.duration,
      channel: it.channel,
      modelLabel: it.modelLabel,
      spokenChars: speech.totalSpokenChars,
      resolution: it.resolution || '',
    });
    for (const tag of dirSig.tags) {
      if (!preAlerts.includes(tag)) preAlerts.push(tag);
    }
    totalPrecheckAlerts += preAlerts.length;

    const refDesc = it.refs.length
      ? it.refs
        .map(x => {
          const refTag = storyboardRefTag(x);
          return `${x.tag}(${x.mediaType}${refTag}${x.audioSec !== null ? `/${x.audioSec.toFixed(2)}s` : ''}): ${x.file}`;
        })
        .join('；')
      : '（未自动解析到独立参考表，请核对正文内标签）';

    const peakStr = speech.peakSubWindow
      ? `｜子窗峰值 ${speech.peakSubWindow.range}=${speech.peakSubWindow.chars}字/${speech.peakSubWindow.windowSec}s=${speech.peakSubWindow.rate}字/秒`
      : '';

    lines.push(
      `### ${it.seg}｜${it.title}`,
      `- **【规格】**：\`${it.seg}\` ｜ 通道/模型：\`${it.channel}\`（${it.modelLabel}） ｜ 生成秒数 & 分辨率：**${it.duration ?? '?'}s / ${it.resolution}** ｜ 槽位语法：\`${it.slotSyntax}\``,
      `- **【实绑参考清单】**：${refDesc}（音频参考总时长：${audioSumSec.toFixed(2)}s / ≤${MAX_REF_AUDIO_SECONDS}s）`,
      `- **【本地预计算字速与预算】**：开口净字数 ${speech.totalSpokenChars} 字 ÷ ${it.duration ?? '?'}s = **${speech.overallRate ?? 'N/A'} 字/秒**${peakStr} ｜ 提示词长度：${budget.长度.正文UTF16} 字 ｜ 预检提示：${preAlerts.length ? preAlerts.join(' ') : '无'}`,
      '【镜头提示词正文】',
      it.prompt,
      '【镜头提示词正文结束】',
      '',
    );

    itemSummaries.push({
      seg: it.seg,
      duration: it.duration,
      resolution: it.resolution,
      promptChars: budget.长度.正文UTF16,
      spokenChars: speech.totalSpokenChars,
      overallRate: speech.overallRate,
      peakSubWindow: speech.peakSubWindow,
      audioSumSec,
      preAlerts,
    });
  }

  const markdown = lines.join('\n').trimEnd() + '\n';
  // 首看只给物料索引。文件名和目标说明由备料者留在对稿侧，不把引用文字当作已看实图。
  const firstSlots=items.map(it=>({seg:it.seg,slots:it.refs.map((ref,i)=>{
    let actual;
    try {if(ref.absPath && ref.bytes)actual=文件摘要(ref.absPath).sha256;}catch{}
    const matched=actual && (!ref.sha256 || actual===ref.sha256);
    return {slot:i+1,kind:ref.mediaType,sha256:matched?actual:null,...(!matched ? {待核:actual?'内容有变':'无实物'} : {})};
  })}));
  const firstRead=JSON.stringify({用途:'只按顺序展示已有图音或试排。未附实物只核文字，缺图待核。',镜头:firstSlots},null,2)+'\n';
  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    写入派生文稿(outAbs, markdown);
    写入派生文稿(安全输出路径(ctx.dir,r.输出+'.首看.txt'),firstRead);
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    状态: 'ready',
    项目编号: ctx.id,
    首看摘要:SHA(firstRead), ...(outRel ? {首看文件:outRel+'.首看.txt'} : {首看索引:firstSlots}),
    来源类型: sourceKind,
    来源路径: path.relative(ctx.dir, sourceAbs).replace(/\\/g, '/'),
    底稿哈希: baseSha256,
    底稿版本: baseVersion,
    画幅: aspectRatio,
    待审镜数: activeCount,
    已折旧镜数: collapsedCount,
    预检预警总数: totalPrecheckAlerts,
    导出总字符数: markdown.length,
    明细: itemSummaries,
    输出文件: outRel,
    ...(outRel ? {} : { 盲审包正文: markdown }),
  };
}

function parseShotReplyEnvelope(replyText, baseSha256) {
  const lf = normalizeLF(replyText);
  if (!lf.trim()) {
    throw Error('分镜盲审回执为空，严禁空回执放行。');
  }
  const openPatchCount = (lf.match(/<<<SHOT_PATCH\b/gu) || []).length;
  const closePatchCount = (lf.match(/<<<END_SHOT_PATCH>>>/gu) || []).length;
  if (openPatchCount !== closePatchCount) {
    throw Error(`分镜盲审回执存在截断或未闭合的 <<<SHOT_PATCH>>> 标记（open=${openPatchCount}, close=${closePatchCount}），已硬阻断。`);
  }
  const patches = [];
  const blockRe = /<<<SHOT_PATCH\b([^>]*)>>>\n([\s\S]*?)\n<<<END_SHOT_PATCH>>>/gu;
  for (const m of lf.matchAll(blockRe)) {
    const attrs = parseTagAttrs(m[1]);
    const seg = (attrs.seg || '').trim();
    if (!seg) throw Error('SHOT_PATCH 缺少必需属性 seg="..."。');
    const mode = (attrs.mode || 'update').toLowerCase();
    const audioPlan = (attrs.audio_plan || 'keep').toLowerCase();
    if (!['keep', 'zero_ref_post_tts'].includes(audioPlan)) {
      throw Error(`SHOT_PATCH (${seg}) 无效的 audio_plan="${audioPlan}"（仅支持 keep 或 zero_ref_post_tts）。`);
    }
    const body = m[2];
    if (/<<<\s*(?:END_)?(?:SHOT_PATCH|SHOT_VERDICT|SCRIPT_PATCH|SCRIPT_VERDICT|MEDIA_AUDIT_JSON)\b/u.test(body)) {
      throw Error(`SHOT_PATCH (${seg}) 内部混入未闭合外层机器标记（疑似前块截断），已硬阻断。`);
    }
    const base = {
      seg,
      mode,
      channel: attrs.channel || '',
      duration: attrs.duration ? Number(attrs.duration) : null,
      resolution: attrs.resolution || '',
      refChange: attrs.ref_change || 'none',
      audioPlan,
      postTtsReason: String(attrs.post_tts_reason || attrs.tts_scope || '').trim(),
      baseSha256: String(attrs.base_sha256 || '').trim(),
      baseVersion: String(attrs.base_version || '').trim(),
    };

    if (mode === 'replace') {
      const pairs = parseSearchReplacePairs(body);
      if (!pairs.length) {
        throw Error(`SHOT_PATCH (${seg}, mode="replace") 未找到合法的 <<<SEARCH>>>...<<<REPLACE>>> 成对块。`);
      }
      patches.push({ ...base, pairs });
    } else if (mode === 'update') {
      const hasOpenPrompt = /<<<PROMPT_BODY>>>/u.test(body);
      const hasClosePrompt = /<<<END_PROMPT_BODY>>>/u.test(body);
      if (hasOpenPrompt !== hasClosePrompt) {
        throw Error(`SHOT_PATCH (${seg}, mode="update") PROMPT_BODY 标记截断或未成对闭合。`);
      }
      const unwrapped = body.replace(/^<<<PROMPT_BODY>>>\n?/u, '').replace(/\n?<<<END_PROMPT_BODY>>>\s*$/u, '').trim();
      if (/<<<[A-Z_]{2,}/u.test(unwrapped)) {
        throw Error(`SHOT_PATCH (${seg}, mode="update") 正文内残留截断的机器标记。`);
      }
      if (!unwrapped) throw Error(`SHOT_PATCH (${seg}, mode="update") 提示词正文不能为空。`);
      patches.push({ ...base, prompt: unwrapped });
    } else if (mode === 'split') {
      const splitInto = (attrs.split_into || '').split(/[,，\s]+/u).map(s => s.trim()).filter(Boolean);
      const parts = [];
      const partRe = /^---\s*PART\s+([A-Za-z0-9_-]+)\s*(?:\|([^\n]*))?---\n([\s\S]*?)(?=\n---\s*PART\s+|\s*$)/gmu;
      for (const pm of body.matchAll(partRe)) {
        const pAttrs = parseTagAttrs((pm[2] || '').replace(/\|/g, ' '));
        parts.push({
          seg: pm[1].trim(),
          channel: pAttrs.channel || base.channel,
          duration: pAttrs.duration ? Number(pAttrs.duration) : null,
          resolution: pAttrs.resolution || base.resolution || '1080p',
          refs: pAttrs.refs || '',
          audioPlan: (pAttrs.audio_plan || base.audioPlan || 'keep').toLowerCase(),
          prompt: pm[3].trim(),
        });
      }
      if (!parts.length) {
        throw Error(`SHOT_PATCH (${seg}, mode="split") 未解析到任何 "--- PART <段号> ---" 子镜块。`);
      }
      patches.push({ ...base, splitInto: splitInto.length ? splitInto : parts.map(p => p.seg), parts });
    } else {
      throw Error(`SHOT_PATCH (${seg}) 不支持的 mode="${mode}"（仅支持 replace / update / split）。`);
    }
  }
  if (patches.length !== openPatchCount) {
    throw Error('分镜盲审回执存在截断或结构损坏的 <<<SHOT_PATCH>>> 块，已硬阻断。');
  }

  let verdict = null;
  const verdictRe = /<<<SHOT_VERDICT\b([^>]*?)\/?>>>/gu;
  const verdictMatches = [...lf.matchAll(verdictRe)];
  if (verdictMatches.length > 1) {
    throw Error('分镜盲审回执包含多个 <<<SHOT_VERDICT>>> 结论块，单份回执只允许唯一机器结论。');
  }
  for (const vm of verdictMatches) {
    const vAttrs = parseTagAttrs(vm[1]);
    const v = String(vAttrs.verdict || '').trim().toUpperCase();
    if (!['PASS', 'REJECT'].includes(v)) {
      throw Error(`无效的 SHOT_VERDICT verdict="${vAttrs.verdict}"（仅支持 PASS 或 REJECT）。`);
    }
    verdict = {
      verdict: v,
      baseSha256: String(vAttrs.base_sha256 || '').trim(),
      baseVersion: String(vAttrs.base_version || '').trim(),
      summary: String(vAttrs.summary || '').trim(),
    };
  }

  const residual = lf.replace(blockRe, '').replace(verdictRe, '');
  if (/<<<\s*(?:END_)?(?:SHOT_PATCH|SHOT_VERDICT|PROMPT_BODY|SEARCH|REPLACE|SCRIPT_PATCH|MEDIA_AUDIT_JSON)|<<<[A-Z_]{2,}/u.test(residual)) {
    throw Error('分镜盲审回执存在截断或未闭合的 <<<SHOT_PATCH>>> 标记，已硬阻断。');
  }

  const audit = baseSha256 ? auditReviewReply(lf, blockRe, patches, '分镜', baseSha256) : null;
  return { patches, verdict, audit };
}

/**
 * 解析网页 Skill 2 返回的 SHOT_PATCH 块（支持单块多组 SEARCH/REPLACE、同 seg 多块叠加与截断拦截）。
 */
export function parseShotPatches(replyText) {
  return parseShotReplyEnvelope(replyText).patches;
}

function validateShotPromptGuardrails({
  seg,
  origPrompt,
  nextPrompt,
  slotSyntax,
  duration,
  resolution,
  channel,
  refChange,
  syncPolicy,
}) {
  const errors = [];
  const warnings = [];
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, syncPolicy.extraLeakedMetaPatterns || []);

  // 1. 黑名单元词与否定词（与 verify_all_sync.mjs 完全一致的引号剥离逻辑）+ 碎秒表阻断
  const promptNoDlg = stripDialogueQuotes(nextPrompt);
  if (effectiveMetaRe && effectiveMetaRe.test(promptNoDlg)) {
    const hits = [...new Set(promptNoDlg.match(new RegExp(effectiveMetaRe.source, 'gu')) || [])];
    errors.push(`${seg} 提示词命中违禁元词/否定词（sync --check 硬拦截）：${hits.map(h => h.trim()).join('、')}`);
  }
  const fragHits = findFragmentRun(nextPrompt);
  if (fragHits.length >= 3) {
    warnings.push(`${seg} 提示词动作段含 ${fragHits.length} 处 < 0.8s 碎秒拍（建议按连贯动作合并）：${fragHits.join('、')}`);
  }

  // 2. 长度预算核查（复用单源 validatePromptLength：4000 创作提醒线 / 4500 展开预警 / 5000 本地硬阻断）
  validatePromptLength(seg, nextPrompt, errors, warnings, { ...PROMPT_LENGTH_LIMITS, durationSec: duration ?? undefined });

  // 3. 模型分辨率与时长门禁（原生支持 OiiOii HappyWan 2–45s，兼容旧 Magi-2 <20s 与 Seedance 4–30s）
  const isToonflowPatch = /toonflow|seedance|veo/i.test(`${channel || ''}`);
  const isExplicitLegacyMagi2Patch = !isToonflowPatch && isLegacyMagi2OiioiiPolicy(syncPolicy, `${channel || ''} ${seg || ''}`);
  const isHappyWanPatch = !isToonflowPatch && !isExplicitLegacyMagi2Patch && (
    /happywan|\bwan\b/i.test(`${channel || ''} ${seg || ''}`)
    || (/oiioii/i.test(channel || '') && isHappyWanOiioiiPolicy(syncPolicy, `${channel || ''} ${seg || ''}`))
  );
  if (duration !== null && duration !== undefined) {
    const minD = isHappyWanPatch
      ? Math.max(2, Number(syncPolicy.oiioiiMinDurationSec) || 2)
      : 4;
    const maxD = isHappyWanPatch
      ? Math.min(45, Number(syncPolicy.oiioiiMaxDurationSec) || 45)
      : 30;
    if (!Number.isFinite(duration) || duration < minD || duration > maxD) {
      errors.push(`${seg} duration=${duration}s 超出合法区间 [${minD}, ${maxD}]s。`);
    }
    if (/oiioii/i.test(channel) && !isHappyWanPatch && duration >= 20) {
      errors.push(`${seg} OiiOii 通道时长 ${duration}s >= 20s（>=20s 须走 HappyWan 45s 通道或 Toonflow Seedance 2.5）。`);
    }
    const patchSpeech = analyzePromptSpeechRate(剥离参考职责头(nextPrompt), duration);
    const burstLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 7.5;
    if (patchSpeech.overallRate !== null && patchSpeech.totalSpokenChars >= 10 && patchSpeech.overallRate > burstLimit) {
      errors.push(`${seg} [全镜物理爆窗P0] 开口净字数 ${patchSpeech.totalSpokenChars} 字 / ${duration}s = ${patchSpeech.overallRate} 字/秒 > ${burstLimit} 字/秒`);
    }
  }
  const modelHint = /magi/i.test(channel) ? 'magi-2' : channel;
  const resErr = validateModelResolution(seg, modelHint, resolution);
  if (resErr) errors.push(resErr);

  // 4. 槽位语法完整性（严禁混写或悄悄洗丢槽号）
  const hasRefChange = refChange && !/^(none|无|不变)$/iu.test(refChange.trim());
  if (slotSyntax === '{{ref k}}') {
    if (/@(?:图片|音频|视频)\d+/u.test(nextPrompt)) {
      errors.push(`${seg} 属 Toonflow {{ref k}} 体系，禁止混入 @图片/@音频 标签。`);
    }
    if (origPrompt && !hasRefChange) {
      const origRefs = [...new Set([...origPrompt.matchAll(/\{\{\s*ref\s+(\d+)\s*\}\}/gu)].map(m => Number(m[1])))].sort((a, b) => a - b);
      const nextRefs = [...new Set([...nextPrompt.matchAll(/\{\{\s*ref\s+(\d+)\s*\}\}/gu)].map(m => Number(m[1])))].sort((a, b) => a - b);
      if (JSON.stringify(origRefs) !== JSON.stringify(nextRefs)) {
        errors.push(`${seg} {{ref k}} 槽位变化：原 ${JSON.stringify(origRefs)} -> 新 ${JSON.stringify(nextRefs)}（若确需改连线请显式声明 ref_change）。`);
      }
    }
  } else {
    if (/\{\{\s*ref\s+\d+\s*\}\}/u.test(nextPrompt)) {
      errors.push(`${seg} 属 OiiOii/净稿 @图片k/@音频m 体系，禁止混入 {{ref k}} 标签。`);
    }
    if (origPrompt && !hasRefChange) {
      const origTags = [...new Set([...origPrompt.matchAll(/@(?:图片|音频|视频)\d+/gu)].map(m => m[0]))].sort();
      const nextTags = [...new Set([...nextPrompt.matchAll(/@(?:图片|音频|视频)\d+/gu)].map(m => m[0]))].sort();
      const missing = origTags.filter(t => !nextTags.includes(t));
      const added = nextTags.filter(t => !origTags.includes(t));
      if (missing.length || added.length) {
        errors.push(`${seg} 参考标签与原绑定不一致（缺：${missing.join(',') || '无'}；多出：${added.join(',') || '无'}；若需调参考请声明 ref_change）。`);
      }
    }
  }

  // 5. 分镜回填双向保密与敏感原词护栏（防止盲审把闭口心声洗成画内开口，或在公播台词中注入私域词/未架空国名）
  const redactions = resolveBlindReviewRedactions(syncPolicy);
  const origPromptStr = String(origPrompt || '');
  const nextPromptStr = String(nextPrompt || '');
  if (redactions.rawSensitiveOriginRe) {
    const sensHit = nextPromptStr.match(redactions.rawSensitiveOriginRe);
    if (sensHit && !(origPrompt && origPromptStr.includes(sensHit[0]))) {
      errors.push(`合规称谓拦截（${seg}）：分镜提示词新增未架空敏感原词「${sensHit[0]}」，须改用统一架空称谓。`);
    }
  }
  const nextPromptNoDlg = stripDialogueQuotes(nextPromptStr);
  const newHardTextHits = scanConcreteTextDeadlines(nextPromptStr).filter(h => !origPromptStr.includes(h));
  if (newHardTextHits.length) {
    errors.push(`极简真违法底线拦截（${seg}）：分镜提示词新增硬底线词「${[...new Set(newHardTextHits)].join('、')}」。`);
  }
  const newVisualWarnHits = scanConcreteVisualDeadlines(nextPromptNoDlg).filter(h => !origPromptStr.includes(h));
  if (newVisualWarnHits.length) {
    warnings.push(`送模拒审词提醒（${seg}）：分镜提示词新增视频平台易拒审画面词「${[...new Set(newVisualWarnHits)].join('、')}」，建议借位或改写。`);
  }
  const CLOSED_TAG_RE = /\[(?:闭口|闭口心声|闭口\s*OS|内心\s*OS|心声|OS)\]|贴耳心声|闭口心声/giu;
  const OPEN_TAG_RE = /\[画内开口\]|开口(?:道|说|喊)|暴喝|高喊|欢呼|说道|喊道|大喊|低声道|喝道|冷声道|厉声道/gu;
  const lastMatchEnd = (text, re) => {
    let end = -1;
    for (const hit of text.matchAll(re)) end = hit.index + hit[0].length;
    return end;
  };
  const extractTaggedQuotes = (txt, modeRe, oppositeRe = null) => {
    const src = String(txt || '');
    const res = [];
    let lastQuoteEnd = 0;
    for (const m of src.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/gu)) {
      const q = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
      const thisEnd = m.index + m[0].length;
      if (!q) {
        lastQuoteEnd = thisEnd;
        continue;
      }
      const winStart = Math.max(0, lastQuoteEnd, m.index - 52);
      lastQuoteEnd = thisEnd;
      let before = src.slice(winStart, m.index);
      // 仅在上一句闭合引号或换行之后的当前从句内识别声道标签，防止前一句 [闭口心声] 跨句串台误伤紧随的 [画内开口]
      const prevBoundary = Math.max(before.lastIndexOf('”'), before.lastIndexOf('」'), before.lastIndexOf('』'), before.lastIndexOf('"'), before.lastIndexOf('\n'));
      if (prevBoundary >= 0) before = before.slice(prevBoundary + 1);
      if (!modeRe.test(before)) continue;
      if (oppositeRe) {
        const modePos = lastMatchEnd(before, new RegExp(modeRe.source, modeRe.flags.includes('g') ? modeRe.flags : modeRe.flags + 'g'));
        const oppPos = lastMatchEnd(before, oppositeRe);
        if (oppPos > modePos) continue;
      }
      res.push({ quote: q, before });
    }
    return res;
  };
  const OPEN_TAG_TEST_RE = new RegExp(OPEN_TAG_RE.source, 'u');
  const CLOSED_TAG_TEST_RE = new RegExp(CLOSED_TAG_RE.source, 'iu');
  if (origPrompt) {
    const origClosedQuotes = extractTaggedQuotes(origPrompt, CLOSED_TAG_TEST_RE, OPEN_TAG_RE);
    const nextOpenQuotes = extractTaggedQuotes(nextPrompt, OPEN_TAG_TEST_RE, CLOSED_TAG_RE);
    for (const cq of origClosedQuotes) {
      const core = cq.quote.replace(PUNCT_AND_SPACE_RE, '');
      if (core.length >= 4 && nextOpenQuotes.some(oq => {
        const oc = oq.quote.replace(PUNCT_AND_SPACE_RE, '');
        return oc.includes(core) || core.includes(oc);
      })) {
        errors.push(`双向保密拦截（${seg}）：检测到原〔闭口心声〕被改为〔画内开口〕公播对白（"${cq.quote.slice(0, 24)}"）。`);
        break;
      }
    }
  }
  if (redactions.privateSystemLeakRe) {
    const display = publicDisplayRisks(nextPrompt,redactions.privateSystemLeakRe);
    if (display.exposed.length) errors.push('双向保密拦截（'+seg+'）画面公开展示 '+display.exposed.join('、'));
    const openQuotes = extractTaggedQuotes(nextPrompt, OPEN_TAG_TEST_RE, CLOSED_TAG_RE);
    const origOpenQuotes = origPrompt ? extractTaggedQuotes(origPrompt, OPEN_TAG_TEST_RE, CLOSED_TAG_RE) : [];
    for (const oq of openQuotes) {
      const leakHit = oq.quote.match(redactions.privateSystemLeakRe);
      const alreadyPublicInOrig = origOpenQuotes.some(oo => oo.quote === oq.quote);
      if (leakHit && !alreadyPublicInOrig) {
        errors.push(`双向保密拦截（${seg}）：画内开口对白疑似泄露私域系统底牌词「${leakHit[0]}」（"${oq.quote.slice(0, 32)}"）。`);
      }
    }
  }

  return { errors, warnings };
}

export function validateSplitChildName(parentSeg, childSeg) {
  // 一级拆镜严格要求「父段号 + 1 位大写 A-Z」（如 EP5-SEG02 -> EP5-SEG02A）；当父段已是拆镜子段（以大写字母结尾如 EP5-S04B）时允许追加 1 位大写字母或 1-9 数字（如 S15BA / EP5-S04B1）
  const parent = String(parentSeg || '').trim();
  const child = String(childSeg || '').trim();
  const suffix = parent && child.startsWith(parent) ? child.slice(parent.length) : '';
  const parentAlreadySplit = /[A-Z]$/u.test(parent);
  const okSuffix = parentAlreadySplit ? /^[A-Z1-9]$/u.test(suffix) : /^[A-Z]$/u.test(suffix);
  if (!parent || !child || !child.startsWith(parent) || !okSuffix) {
    return `拆镜段号 "${childSeg}" 不符合单字母后缀规范（必须严格为「${parent}」后追加 1 位大写字母，如 ${parent}A / ${parent}B，避免破坏 OpenFilm 起稿解析）。`;
  }
  return null;
}

function findHandoffFilesReferencingName(txtDirAbs, oldBaseName) {
  const parentDir = path.dirname(txtDirAbs);
  if (!fs.existsSync(parentDir)) return [];
  const hits = [];
  for (const f of fs.readdirSync(parentDir)) {
    if (!f.endsWith('.md')) continue;
    const abs = path.join(parentDir, f);
    const content = fs.readFileSync(abs, 'utf8');
    if (content.includes(oldBaseName)) hits.push(f);
  }
  return hits;
}

/**
 * 能力 4：回填网页 Skill 2 返回的分镜 Patch 包（硬门禁预检 + 秒数与哈希联动 + 安全拆镜落地）。
 */
export function 回填分镜Patch(ctx, r = {}) {
  const rawTargetAbs = resolveUserPath(ctx.dir, r.目标, '--目标');
  const replyAbs = resolveUserPath(ctx.dir, r.回执, '--回执');
  const dryRun = Boolean(r.演练);
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);

  const { sourceKind, items, resolvedSourceAbs } = loadStoryboardItems(ctx.dir, rawTargetAbs, {});
  const targetAbs = resolvedSourceAbs || rawTargetAbs;
  const actualBaseSha256 = computeStoryboardItemsSha256(items);
  const actualBaseVersion = inferBaseVersionFromPath(targetAbs, r.底稿版本) || inferBaseVersionFromPath(rawTargetAbs, r.底稿版本);
  const expectedShaArg = r.底稿哈希 ? String(r.底稿哈希).trim() : '';
  if (expectedShaArg && !matchesSha256Anchor(expectedShaArg, actualBaseSha256)) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      来源类型: sourceKind,
      错误: [`分镜底稿指纹核验失败：期望 base_sha256="${expectedShaArg}"，实际目标为 "${actualBaseSha256}"`],
      警告: [],
    };
  }

  const replyRaw = fs.readFileSync(replyAbs, 'utf8');
  let shotEnvelope;
  try {
    shotEnvelope = parseShotReplyEnvelope(replyRaw, actualBaseSha256);
  } catch (err) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      来源类型: sourceKind,
      错误: [err.message],
      警告: [],
    };
  }
  const { patches, verdict } = shotEnvelope;
  const explicitVerArg = r.底稿版本 ? String(r.底稿版本).trim() : '';
  const verifyShotAnchor = (item, label) => {
    if (expectedShaArg && !item.baseSha256) {
      return `${label} 缺少 base_sha256 属性（当前已显式要求核对分镜底稿指纹 "${expectedShaArg}"）`;
    }
    if (explicitVerArg && !item.baseVersion) {
      return `${label} 缺少 base_version 属性（当前已显式要求核对分镜底稿版本 "${explicitVerArg}"）`;
    }
    if (item.baseSha256 && !matchesSha256Anchor(item.baseSha256, actualBaseSha256)) {
      return `${label} 分镜底稿指纹不匹配：回执声明 base_sha256="${item.baseSha256}"，当前目标为 "${actualBaseSha256}"`;
    }
    if (item.baseVersion && actualBaseVersion && item.baseVersion !== actualBaseVersion) {
      return `${label} 分镜底稿版本不匹配：回执声明 base_version="${item.baseVersion}"，当前目标为 "${actualBaseVersion}"`;
    }
    return null;
  };

  if (verdict) {
    const vAnchorErr = verifyShotAnchor(verdict, 'SHOT_VERDICT');
    if (vAnchorErr || verdict.verdict !== 'PASS') {
      return {
        状态: 'blocked',
        演练: dryRun,
        已写入: false,
        来源类型: sourceKind,
        错误: [vAnchorErr || `SHOT_VERDICT 结论为 ${verdict.verdict}${verdict.summary ? `（${verdict.summary}）` : ''}（硬伤打回，禁止回填分镜）`],
        警告: [],
      };
    }
    if (patches.length > 0) {
      return {
        状态: 'blocked',
        演练: dryRun,
        已写入: false,
        来源类型: sourceKind,
        错误: ['回执同时包含 SHOT_VERDICT verdict="PASS"（零修改结论）与 SHOT_PATCH 修订块，结论冲突已阻断。'],
        警告: [],
      };
    }
    return {
      状态: 'checked',
      演练: dryRun,
      已写入: false,
      应用Patch数: 0,
      底稿哈希: actualBaseSha256,
      结论: verdict.verdict,
      警告: shotEnvelope.audit.warnings,
      提示: '机器回执 <<<SHOT_VERDICT verdict="PASS">>> 核验通过，无需修改分镜。',
    };
  }

  if (!patches.length) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      来源类型: sourceKind,
      错误: ['回执未包含任何 <<<SHOT_PATCH>>> 修订块或 <<<SHOT_VERDICT verdict="PASS">>> 机器结论，严禁空回执放行。'],
      警告: [],
    };
  }

  const bySeg = new Map(items.map(it => [it.seg, it]));
  // 支持同一 seg 多个 PATCH 块按顺序叠加：维护每镜工作态副本
  const workingState = new Map(items.map(it => [it.seg, {
    origPrompt: it.prompt,
    prompt: it.prompt,
    duration: it.duration,
    resolution: it.resolution,
    channel: it.channel,
    slotSyntax: it.slotSyntax,
    audioPlan: 'keep',
    refChange: 'none',
    touched: false,
    ops: [],
  }]));

  const errors = [];
  const warnings = shotEnvelope.audit.warnings;
  const splitDrafts = [];

  for (let idx = 0; idx < patches.length; idx++) {
    const p = patches[idx];
    const anchorErr = verifyShotAnchor(p, `Patch#${idx + 1}(${p.seg})`);
    if (anchorErr) {
      errors.push(anchorErr);
      continue;
    }
    const st = workingState.get(p.seg);
    const item = bySeg.get(p.seg);
    if (!st || !item) {
      errors.push(`Patch#${idx + 1} 找不到目标段号 "${p.seg}"。`);
      continue;
    }
    if (item.inFlight && p.mode !== 'split') {
      errors.push(
        `在途生成保护拦截：${p.seg} 当前处于在途生成状态 "${item.status}"，绝对禁止盲审 Patch 覆写（请等待该任务结束后再处理）。`,
      );
      continue;
    }
    if (item.status && item.status !== 'empty' && !r.允许改已出片 && p.mode !== 'split') {
      errors.push(
        `已出片保护拦截：${p.seg} 当前状态为 "${item.status}"（非 empty），禁止盲审 Patch 直接覆盖已生成节点（如需重抽请新建节点或显式传 --允许改已出片）。`,
      );
      continue;
    }

    if (p.mode === 'split') {
      for (const part of p.parts) {
        const nameErr = validateSplitChildName(p.seg, part.seg);
        if (nameErr) errors.push(nameErr);
        const g = validateShotPromptGuardrails({
          seg: part.seg,
          origPrompt: null,
          nextPrompt: part.prompt,
          slotSyntax: /\{\{ref\s+\d+\}\}/u.test(part.prompt) ? '{{ref k}}' : '@图片k/@音频m',
          duration: part.duration,
          resolution: part.resolution,
          channel: part.channel || item.channel || (isHappyWanOiioiiPolicy(syncPolicy) ? 'oiioii_happywan' : 'oiioii_magi2'),
          refChange: 'split',
          syncPolicy,
        });
        errors.push(...g.errors);
        warnings.push(...g.warnings);
      }
      splitDrafts.push({
        parentSeg: p.seg,
        splitInto: p.splitInto,
        parts: p.parts,
      });
      continue;
    }

    if (p.mode === 'replace') {
      for (let j = 0; j < p.pairs.length; j++) {
        try {
          const res = applyTolerantSearchReplace(st.prompt, p.pairs[j].search, p.pairs[j].replace, `${p.seg}[${j + 1}]`);
          st.prompt = res.text;
          st.touched = true;
          st.ops.push({ mode: 'replace', matchType: res.matchType });
        } catch (err) {
          errors.push(err.message);
        }
      }
    } else if (p.mode === 'update') {
      st.prompt = p.prompt;
      st.touched = true;
      st.ops.push({ mode: 'update' });
    }

    if (p.duration !== null) st.duration = p.duration;
    if (p.resolution) st.resolution = p.resolution;
    if (p.channel) st.channel = p.channel;
    if (p.audioPlan && p.audioPlan !== 'keep') st.audioPlan = p.audioPlan;
    if (p.postTtsReason) st.postTtsReason = p.postTtsReason;
    if (p.refChange && p.refChange !== 'none') st.refChange = p.refChange;
  }

  // 对所有修改过的镜头统一跑一次最终门禁检验
  const touchedSegs = [];
  for (const [seg, st] of workingState.entries()) {
    if (!st.touched) continue;
    touchedSegs.push(seg);
    const g = validateShotPromptGuardrails({
      seg,
      origPrompt: st.origPrompt,
      nextPrompt: st.prompt,
      slotSyntax: st.slotSyntax,
      duration: st.duration,
      resolution: st.resolution,
      channel: st.channel,
      refChange: st.refChange,
      syncPolicy,
    });
    errors.push(...g.errors);
    warnings.push(...g.warnings);

    // 首行秒数一致性提醒
    const firstLineDur = st.prompt.split('\n')[0]?.match(/^(\d+(?:\.\d+)?)\s*秒/u);
    if (firstLineDur && st.duration !== null && Number(firstLineDur[1]) !== st.duration) {
      warnings.push(`${seg} 提示词首行写 "${firstLineDur[1]} 秒"，但 Patch duration="${st.duration}"，请确认两者一致。`);
    }
  }

  if (errors.length > 0) {
    return {
      状态: 'blocked',
      演练: dryRun,
      已写入: false,
      来源类型: sourceKind,
      错误: errors,
      警告: warnings,
    };
  }

  const actions = [];
  const renameNotices = [];
  const audioPlanNotes = [];
  const backupFiles = [];

  for (const seg of touchedSegs) {
    const st = workingState.get(seg);
    if (st.audioPlan === 'zero_ref_post_tts') {
      const scopeHint = st.postTtsReason
        ? `（局部补音窗口/原因：${st.postTtsReason}）`
        : '（⚠️未附 post_tts_reason 局部补音窗口说明，入剪前须核准例外窗口以防误掐片内系统音/声场）';
      audioPlanNotes.push(`${seg}: 切换为「0 音净轨 + 后期局部受控补音 / L-Cut」${scopeHint}`);
      if (!st.postTtsReason) {
        warnings.push(`[零样音后配边界待核] ${seg} 使用了 audio_plan="zero_ref_post_tts"，但未携带 post_tts_reason 局部窗口原因说明，混音前须人工确认原声保护区间`);
      }
    }
  }

  if (sourceKind === 'txt_dir') {
    for (const seg of touchedSegs) {
      const it = bySeg.get(seg);
      const st = workingState.get(seg);
      const oldBase = path.basename(it.filePath);
      let nextPath = it.filePath;
      let renamedFrom = null;

      if (st.duration !== null && it.duration !== null && st.duration !== it.duration) {
        const replaced = oldBase.replace(/_(\d+)s([_.])/iu, `_${st.duration}s$2`);
        if (replaced !== oldBase) {
          const candidatePath = path.join(path.dirname(it.filePath), replaced);
          if (candidatePath !== it.filePath && fs.existsSync(candidatePath)) {
            throw Error(`文件名秒数联动冲突：目标文件 "${replaced}" 已存在，拒绝静默覆盖。`);
          }
          nextPath = candidatePath;
          renamedFrom = oldBase;
          const refSheets = findHandoffFilesReferencingName(targetAbs, oldBase);
          const note = `文件名秒数联动：${oldBase} -> ${replaced}` +
            (refSheets.length ? `（⚠️ 以下交接单仍引用旧文件名，请同步更新防 sync --check 报错：${refSheets.join('、')}）` : '');
          renameNotices.push(note);
          warnings.push(note);
        }
      }

      if (!dryRun) {
        backupFiles.push(writeBackupFile(ctx.dir, it.filePath, seg));
        const eol = detectEol(fs.readFileSync(it.filePath, 'utf8'));
        fs.writeFileSync(nextPath, restoreEol(st.prompt, eol), 'utf8');
        if (renamedFrom && nextPath !== it.filePath && fs.existsSync(it.filePath)) {
          fs.unlinkSync(it.filePath);
        }
      }

      actions.push({
        seg,
        file: path.relative(ctx.dir, nextPath).replace(/\\/g, '/'),
        renamedFrom,
        durationBefore: it.duration,
        durationAfter: st.duration,
        audioPlan: st.audioPlan,
        promptSha256: sha256Text(st.prompt),
      });
    }
  } else if (sourceKind === 'oiioii_composition') {
    const compRaw = fs.readFileSync(targetAbs, 'utf8');
    const comp = JSON.parse(compRaw.replace(/^\uFEFF/u, ''));
    const dir = path.dirname(targetAbs);
    const draftsPath = path.join(dir, 'oiioii_drafts_result.json');
    const drafts = fs.existsSync(draftsPath) ? JSON.parse(fs.readFileSync(draftsPath, 'utf8').replace(/^\uFEFF/u, '')) : null;
    const compByClient = new Map((comp.nodes || []).map(n => [n.client_id, n]));
    const draftByClient = new Map((drafts?.mapping || []).map(m => [m.client_id, m]));

    for (const seg of touchedSegs) {
      const it = bySeg.get(seg);
      const st = workingState.get(seg);
      const cNode = compByClient.get(it.clientId);
      const dEntry = draftByClient.get(it.clientId);
      if (cNode) {
        cNode.prompt = st.prompt;
        if (st.duration !== null) {
          cNode.generation_config = cNode.generation_config || {};
          cNode.generation_config.duration = st.duration;
        }
        if (st.resolution) {
          cNode.generation_config = cNode.generation_config || {};
          cNode.generation_config.resolution = st.resolution;
        }
      }
      let nextHash = sha256Text(st.prompt);
      if (dEntry) {
        if (st.duration !== null) dEntry.duration = st.duration;
        if (st.resolution) dEntry.resolution = st.resolution;
        nextHash = sha256Text(compileOiiOiiPromptTags(st.prompt, dEntry.refUris || []));
        dEntry.promptSha256 = nextHash;
      }
      actions.push({
        seg,
        clientId: it.clientId,
        durationBefore: it.duration,
        durationAfter: st.duration,
        audioPlan: st.audioPlan,
        promptSha256: nextHash,
      });
    }

    const mdChecklists = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
    if (mdChecklists.length && touchedSegs.length) {
      warnings.push(`OiiOii 编排与 drafts_result 已更新；同目录存在手点清单 ${mdChecklists.join('、')}，请同步刷新清单与远端工作区后再跑 studio sync --check。`);
    }

    if (!dryRun && touchedSegs.length) {
      backupFiles.push(writeBackupFile(ctx.dir, targetAbs, 'oiioii_comp'));
      fs.writeFileSync(targetAbs, JSON.stringify(comp, null, 2) + '\n', 'utf8');
      if (drafts) {
        backupFiles.push(writeBackupFile(ctx.dir, draftsPath, 'oiioii_drafts'));
        fs.writeFileSync(draftsPath, JSON.stringify(drafts, null, 2) + '\n', 'utf8');
      }
    }
  } else if (sourceKind === 'toonflow_canvas') {
    // Toonflow 画布含 promptModel 富文本芯片与桌面内存态：绝不盲改 JSON，输出净稿草稿与写前校验清单
    const rootDir = resolveStudioRoot(ctx.dir);
    const outDir = path.join(rootDir, '工作室', '缓存', '临时文件', 'Toonflow待同步净稿');
    for (const seg of touchedSegs) {
      const it = bySeg.get(seg);
      const st = workingState.get(seg);
      const draftFile = path.join(outDir, `${seg}_${st.duration ?? it.duration ?? 'X'}s_已审净稿.txt`);
      if (!dryRun) {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(draftFile, st.prompt + '\n', 'utf8');
      }
      actions.push({
        seg,
        nodeId: it.nodeId,
        draftFile: path.relative(rootDir, draftFile).replace(/\\/g, '/'),
        durationBefore: it.duration,
        durationAfter: st.duration,
        audioPlan: st.audioPlan,
        提示: '请先运行 Toonflow写前校验.mjs 后通过 Toonflow MCP 写入节点，保证 promptModel 与内存画布同步。',
      });
    }
  }

  // 处理拆镜草案（统一输出至 拆镜草稿/ 目录，不擅自破坏画布节点拓扑）
  const splitOutputs = [];
  if (splitDrafts.length) {
    const splitDir = sourceKind === 'txt_dir'
      ? path.join(targetAbs, '拆镜草稿')
      : path.join(path.dirname(targetAbs), '拆镜草稿');
    for (const sp of splitDrafts) {
      const childFiles = [];
      for (const part of sp.parts) {
        const fname = `${part.seg}_${part.duration ?? 'X'}s_${part.resolution || '1080p'}.txt`;
        const full = path.join(splitDir, fname);
        if (!dryRun) {
          fs.mkdirSync(splitDir, { recursive: true });
          fs.writeFileSync(full, part.prompt + '\n', 'utf8');
        }
        childFiles.push({
          seg: part.seg,
          duration: part.duration,
          channel: part.channel,
          refs: part.refs,
          audioPlan: part.audioPlan,
          draftFile: path.relative(ctx.dir, full).replace(/\\/g, '/'),
        });
      }
      splitOutputs.push({ parentSeg: sp.parentSeg, splitInto: sp.splitInto, children: childFiles });
    }
    warnings.push(`存在 ${splitDrafts.length} 组拆镜建议（mode="split"），已生成独立子镜净稿草稿；请人工补齐新节点参考连线并移除旧节点后跑 studio sync --check。`);
  }

  return {
    状态: 'checked',
    演练: dryRun,
    已写入: !dryRun && (touchedSegs.length > 0 || splitDrafts.length > 0),
    来源类型: sourceKind,
    目标路径: path.relative(ctx.dir, targetAbs).replace(/\\/g, '/'),
    备份文件: backupFiles,
    更新镜数: touchedSegs.length,
    拆镜组数: splitDrafts.length,
    更新明细: actions,
    拆镜明细: splitOutputs,
    文件名联动提醒: renameNotices,
    音频方案提醒: audioPlanNotes,
    警告: warnings,
  };
}

// === 网页端多模态看片初筛打包、六档回执解析与 Flow 备料（原 看片初筛打包与解析.mjs 合并） ===

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm)$/iu;

export const MEDIA_CHECKS = Object.freeze([
  'face_outfit_prop', 'causal_setup', 'axis_hand', 'lip_sync_os',
  'artifacts_extra', 'usable_window', 'text_ui_clean',
]);

export const MEDIA_AUDIT_OPENING =
  '附件包含本集漫剧分镜对应的镜头高清接触表与本地硬指标体检表，用于常规画面连戏、构图稳定性与剪辑入出点质检。请使用漫剧成片初筛助手按 Checklist 逐镜核查并严格输出 <<<MEDIA_AUDIT_JSON>>> 六档返修分流结果。';

const HIGH_RISK_VISUAL_RULES = Object.freeze([
  { tag: 'fire_ember', re: /焚烧|爆燃|纵火|烈火焚|火药爆炸/gu },
  { tag: 'blade_weapon', re: /刺入要害|捅穿|斩首|削断|利刃穿刺/gu },
  { tag: 'blood_wound', re: /血泊|鲜血喷溅|大出血|流血不止|血肉模糊|血腥/gu },
  { tag: 'smoke_blast', re: /轰炸|剧烈爆炸|炸碎|自爆/gu },
  { tag: 'alien_fluid_combat', re: /异兽体液|兽浆|爆浆|荧光冰?蓝体液|暗绿(?:体液|浆液)|紫黑(?:体液|兽血)/gu },
]);

/**
 * 本地轻量正则预筛高误报视觉元素（明火/炭灰、管状物装填、刀具冷兵器、血迹伤痕、烟雾爆炸），
 * 便于提前采取“客观剧情锚点 + 多镜头混排稀释”或“直接转本地多模态模型初筛”策略。
 */
export function classifyMediaRisk(clipName, objectiveDesc = '', sceneDesc = '') {
  const combined = [clipName, objectiveDesc, sceneDesc].filter(Boolean).join(' ');
  const matchedTags = [];
  const matchedKeywords = new Set();
  for (const rule of HIGH_RISK_VISUAL_RULES) {
    const hits = combined.match(rule.re);
    if (hits && hits.length) {
      matchedTags.push(rule.tag);
      for (const h of hits) matchedKeywords.add(h);
    }
  }
  const highRisk = matchedTags.length > 0;
  return {
    highRisk,
    matchedTags,
    matchedKeywords: [...matchedKeywords],
    recommendedRoute: highRisk ? 'web_mixed_with_context' : 'normal_web',
  };
}

export const SIX_TIER_META = Object.freeze({
  '1_keep': { order: 1, label: '1. 保留沿用', severity: 'Note', zeroCost: true, route: '保留为 OpenFilm 候选' },
  '2_trim': { order: 2, label: '2. 裁切避让', severity: 'Minor', zeroCost: true, route: 'OpenFilm / FFmpeg 裁切可用入出点' },
  '3_post_fix': { order: 3, label: '3. 后期修补', severity: 'Minor', zeroCost: true, route: 'OpenFilm 音频微移/追色/遮挡 或 Google Flow 局修' },
  '4_optional_reroll': { order: 4, label: '4. 建议重抽（可豁免）', severity: 'Major', zeroCost: false, route: '人工拍板队列（豁免/遮挡/局部重抽）' },
  '5_must_reroll': { order: 5, label: '5. 必须重抽（阻断）', severity: 'Blocker', zeroCost: false, route: '退回分镜/参考图改写后单镜补拍' },
  '6_edit_recover': { order: 6, label: '6. 剪辑补回（成片专审）', severity: 'Blocker', zeroCost: true, route: '0 生成积分：回改 timeline.json 切点/字幕/混音' },
});

const VALID_VERDICTS = new Set(['PASS', 'PROVISIONAL', 'REVISE', 'REJECT']);
export const VALID_MEDIA_AUDIT_ROOT_CAUSES = Object.freeze([
  'ref_dirty',
  'prompt_overload',
  'axis_conflict',
  'causal_missing',
  'direct_io_missing',
  'text_blur',
]);
const VALID_ROOT_CAUSE_SET = new Set(VALID_MEDIA_AUDIT_ROOT_CAUSES);
const AUDIO_LIP_CHECK_KEY_RE = /(?:^|[_-])(?:lip|lipsync|mouth|voice|voiceover|audio|sound|silence_drop|jl_bridge|jl_cut|closed_mouth|os_mouth)|口型|唇同步|声桥|抽静|音画|人声|闭口/iu;
const UNVERIFIED_VALUES = ['warn', 'na', 'unverified'];
const BRIDGE_CHECK_KEY_RE = /^(?:audio_bridge|jl_bridge|silence_drop|声桥|抽静)$/iu;
const failedCheck = value => value === false || (typeof value === 'string' && /^(?:fail(?:ed)?|false|失败|不通过)$/iu.test(value.trim()));
function checkValue(cell, strictKey = '', clipId = '') {
  if (!cell || typeof cell !== 'object') return cell;
  const values = [cell.status, cell.result, cell.verdict, cell.pass].filter(v => v != null);
  if (strictKey && values.length > 1) {
    const normalize = value => {
      if (!['string', 'boolean'].includes(typeof value)) throw Error(clipId + ' 看片检查项状态无效：' + strictKey);
      const s = String(value).trim().toLowerCase();
      if (['pass', 'passed', 'ok', 'true', 'verified', '通过', '正常'].includes(s)) return 'pass';
      if (['fail', 'failed', 'false', '失败', '不通过'].includes(s)) return 'fail';
      if (strictKey !== 'lip_sync_os' && ['na', 'n/a', '不适用'].includes(s)) return 'na';
      return s;
    };
    if (new Set(values.map(normalize)).size > 1) throw Error(clipId + ' 看片检查项状态冲突：' + strictKey);
  }
  return values[0];
}
const CHECK_CLAIMED_PASS_RE = /^(?:(?:pass|passed|ok|true|verified)(?:$|[\s(（:：,，;；.。!！])|通过|合格|正常|已核实|无误)/iu;

const hasContinuousVideo = capability => capability?.sentContinuousVideo === true
  && (capability.reviewStage === undefined || capability.reviewStage === 'continuous_video_pre_screen');
const validMissingAudio = ids => ids === undefined
  || (Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.trim()));
const hasFullAudio = caps => caps.sentAudioStream === true
  && validMissingAudio(caps.missingAudioClips) && !caps.missingAudioClips?.length;

const REROLL_SCOPE = Object.freeze({ full:'整条重抽', local:'局部补拍', split:'降维拆短' });
const FLOW_ROUNDS = Object.freeze([1,2]);
const rerollTier = tier => tier === '4_optional_reroll' || tier === '5_must_reroll';
const longClip = seconds => Number.isFinite(seconds) && seconds >= 15 && seconds <= 45;

// 每项只取本镜已声明的连续失败数、拟重抽范围及拟局修轮次；不按文件名或自由文字推算。
function repairDecision(item, clip, tier, flowHint, duration) {
  const { b_track_attempts: history, reroll_scope: scope, flow_round: round } = item;
  let streak = item.b_track_failure_streak;
  const result = {};
  if (history !== undefined) {
    if (!Array.isArray(history) || !history.length) throw Error(clip + ' b_track_attempts 须为本镜按先后排列的非空记录');
    let count = 0;
    result.b_track_attempts = history.map(entry => {
      const id = typeof entry?.plan_id === 'string' && entry.plan_id.trim();
      if (!id || !['failed','passed'].includes(entry.result)) throw Error(clip + ' b_track_attempts 缺方案编号或结果');
      count = entry.result === 'failed' ? count + 1 : 0;
      return { plan_id:id, result:entry.result };
    });
    if (streak !== undefined && streak !== count) throw Error(clip + ' b_track_failure_streak 与本镜方案记录不一致');
    streak = count;
  }
  if (streak !== undefined) {
    if (!Number.isSafeInteger(streak) || streak < 0) throw Error(clip + ' b_track_failure_streak 须为非负整数');
    if (streak >= 2 && rerollTier(tier) && scope !== 'split') throw Error(clip + ' B 轨同镜已连续失败至少两次，重拍须降维拆短');
    result.b_track_failure_streak = streak;
  }
  if (scope !== undefined) {
    if (!rerollTier(tier) || typeof scope !== 'string' || !Object.hasOwn(REROLL_SCOPE,scope)) {
      throw Error(clip + ' reroll_scope 仅用于重抽档，取 full、local 或 split');
    }
    if (scope === 'full' && (item.repair_in_sec != null || item.repair_out_sec != null)) {
      const { repair_in_sec:start, repair_out_sec:end } = item;
      if (![start,end,duration].every(Number.isFinite)) throw Error(clip + ' 核验整条重抽须有数值返修窗和原片画面时长');
      if (longClip(duration) && (start > 0 || end < duration)) throw Error(clip + ' 长段只标了局部返修窗，禁止整条重抽');
    }
    result.reroll_scope = scope;
  }
  if (round !== undefined) {
    if (tier !== '3_post_fix' || !flowHint || !FLOW_ROUNDS.includes(round)) throw Error(clip + ' flow_round 仅限 Flow 局修第 1 或第 2 轮');
    result.flow_round = round;
  }
  if (rerollTier(tier) || flowHint) {
    const pending = [];
    if (!repairReason(item.openfilm_limit)) pending.push('先用 OpenFilm 保画、保声或绕剪，仍失败再定位');
    if (rerollTier(tier) && (!history || !scope)) pending.push('查原片与条次，历史未知不计零次');
    if (scope==='full' && !repairReason(item.all_unusable)) pending.push('缺整条不可用理由');
    if (!Number.isFinite(item.repair_in_sec) || !Number.isFinite(item.repair_out_sec)) {
      if (scope !== 'full') pending.push('补坏窗');
    } else if (scope === 'full' && (item.repair_in_sec > 0 || item.repair_out_sec < duration)) {
      pending.push('仅局部损坏，保好段，禁止整抽');
    } else if (scope==='local' && item.repair_in_sec===0 && item.repair_out_sec>=duration) {
      pending.push('局改范围覆盖整条，核实坏窗或改为拆短');
    }
    result.repairReview = { first:'OpenFilm', pending, paidAuthorized:false,
      remaining:item.openfilm_limit || '', allUnusable:item.all_unusable || '' };
  }
  return result;
}

export function mediaReviewContract(capability = {}, { repair = false, evidence = false } = {}) {
  const canVerify = hasContinuousVideo(capability) && hasFullAudio(capability) && capability.finalSignoffEligible !== true
    && capability.canVerifyLipSyncAndVoiceover === true && capability.canVerifySilenceDropAndAudioBridge === true;
  return {
    verdict: [...VALID_VERDICTS].filter(v => v !== 'PASS' || canVerify),
    tier: Object.keys(SIX_TIER_META),
    ...(repair ? { optionalRepair: {
      reroll_scope: Object.keys(REROLL_SCOPE), flow_round: FLOW_ROUNDS,
      openfilm_limit:'绕剪、保画或保声后仍存在的问题', all_unusable:'仅整条不可用时说明',
      b_track_failure_streak: {type:'integer', minimum:0},
      b_track_attempts: {order:'oldest_first', items:{plan_id:'string',result:['failed','passed']}},
    } } : {}),
    severity: Object.fromEntries(Object.entries(SIX_TIER_META).map(([name, meta]) => [name, meta.severity])),
    requiredByTier: { '2_trim': ['in_sec', 'out_sec'], '3_post_fix/3B': ['repair_in_sec', 'repair_out_sec', 'flow_pack_hint'], '5_must_reroll': ['root_cause', 'action'] },
    checkStatus: ['pass', 'warn', 'fail', 'na', 'unverified'], usable_window: ['pass', 'trim', 'warn', 'fail', 'na', 'unverified'],
    requiredChecks: MEDIA_CHECKS,
    ...(evidence ? { optionalEvidence:evidenceContract } : {}),
    ...(!canVerify ? { lip_sync_os: UNVERIFIED_VALUES } : {}),
  };
}

function resolveInputPath(projectDir, rawPath, label) {
  if (!rawPath || !String(rawPath).trim()) {
    throw new Error(`请通过 --${label} 指定路径。`);
  }
  const abs = 解析项目输入路径(projectDir, rawPath, `请通过 --${label} 指定路径。`);
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到${label}路径: ${abs}`);
  }
  return abs;
}

function parseFrameRate(rawRate) {
  const s = String(rawRate || '').trim();
  if (!s || s === '0/0') return null;
  if (s.includes('/')) {
    const [num, den] = s.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

function flowVideoDuration(stream) {
  const seconds = Number(stream?.duration);
  if (Number.isFinite(seconds) && seconds > 0) return seconds;
  // Matroska 常将画面时长写在视频流的 DURATION 标签里，容器时长可能包含更长的音轨。
  const tag = stream?.tags?.DURATION ?? stream?.tags?.duration;
  const clock = typeof tag === 'string' && /^(\d{2,}):([0-5]\d):([0-5]\d(?:\.\d{1,9})?)$/u.exec(tag.trim());
  return clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : 0;
}

function probeVideoStreamInfo(ffprobeBin, videoAbs, execEnv, { strictVideoDuration = false } = {}) {
  const stdout = execFileSync(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', videoAbs],
    { encoding: 'utf8', env: execEnv, windowsHide: true },
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find(s => s.codec_type === 'video') || null;
  const aStream = streams.find(s => s.codec_type === 'audio') || null;
  const rawDur = Number(parsed?.format?.duration ?? vStream?.duration ?? 0);
  const rawVidDur = flowVideoDuration(vStream);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Number(rawDur.toFixed(3)) : 0;
  const videoDurationSec = Number.isFinite(rawVidDur) && rawVidDur > 0
    ? Number(rawVidDur.toFixed(3))
    : (strictVideoDuration || !vStream || aStream ? 0 : durationSec);
  const sizeBytes = fs.statSync(videoAbs).size;
  return {
    durationSec,
    videoDurationSec,
    width: Number(vStream?.width || 0) || null,
    height: Number(vStream?.height || 0) || null,
    fps: parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate),
    hasAudio: Boolean(aStream),
    sizeBytes,
  };
}

function probeAudioMetrics(ffmpegBin, videoAbs, execEnv, durationSec = 0) {
  const res = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-nostats', '-i', videoAbs, '-af', 'ebur128=peak=true,silencedetect=n=-60dB:d=0.45', '-f', 'null', '-'],
    { encoding: 'utf8', env: execEnv, windowsHide: true },
  );
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const parsed = parseAudioFilterLog(combined, durationSec);
  if (res.status !== 0 && parsed.integratedLufs === null && parsed.silenceGaps.length === 0) {
    return {
      integratedLufs: null,
      truePeakDbtp: null,
      silenceGaps: [],
      audioProbeError: res.error?.message || `音轨检测失败 (exit=${res.status})`,
    };
  }
  return parsed;
}

function parseAudioFilterLog(logText, totalDurationSec = 0) {
  const text = String(logText || '');
  let integratedLufs = null;
  let truePeakDbtp = null;
  const lufsMatches = [...text.matchAll(/\bI:\s*(-inf|nan|-?\d+(?:\.\d+)?)\s*LUFS\b/giu)];
  if (lufsMatches.length) {
    const rawLufs = lufsMatches[lufsMatches.length - 1][1].toLowerCase();
    const val = rawLufs === '-inf' ? -70 : Number(rawLufs);
    integratedLufs = Number.isFinite(val) ? val : null;
  }
  const peakMatches = [...text.matchAll(/\bTrue peak:\s*[\r\n\s]*Peak:\s*(-inf|nan|-?\d+(?:\.\d+)?)\s*dBFS\b/giu)];
  if (peakMatches.length) {
    const rawPeak = peakMatches[peakMatches.length - 1][1].toLowerCase();
    const val = rawPeak === '-inf' ? -70 : Number(rawPeak);
    truePeakDbtp = Number.isFinite(val) ? val : null;
  }
  const silenceGaps = [];
  let pendingSilenceStart = null;
  for (const line of text.split(/\r?\n/u)) {
    const ms = line.match(/silence_start:\s*(\d+(?:\.\d+)?)/iu);
    if (ms) pendingSilenceStart = Number(ms[1]);
    const me = line.match(/silence_end:\s*(\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?)/iu);
    if (me) {
      const end = Number(me[1]);
      const dur = Number(me[2]);
      if (Number.isFinite(end) && Number.isFinite(dur)) {
        silenceGaps.push({
          startSec: Number(Math.max(0, end - dur).toFixed(3)),
          endSec: Number(end.toFixed(3)),
          durationSec: Number(dur.toFixed(3)),
        });
      }
      pendingSilenceStart = null;
    }
  }
  if (pendingSilenceStart !== null && Number.isFinite(totalDurationSec) && totalDurationSec - pendingSilenceStart >= 0.45) {
    const tailDur = totalDurationSec - pendingSilenceStart;
    silenceGaps.push({
      startSec: Number(Math.max(0, pendingSilenceStart).toFixed(3)),
      endSec: Number(totalDurationSec.toFixed(3)),
      durationSec: Number(tailDur.toFixed(3)),
    });
  }
  return { integratedLufs, truePeakDbtp, silenceGaps, audioProbeError: null };
}

function computeTileGrid(framesPerSheet) {
  const count = Math.max(4, Math.min(36, Math.round(Number(framesPerSheet) || 24)));
  const cols = count <= 9 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(count / cols));
  return { cols, rows, framesPerSheet: cols * rows };
}

function probeVideoDynamicMetrics(ffmpegBin, videoAbs, execEnv, videoDurationSec = 0) {
  const res = spawnSync(
    ffmpegBin,
    [
      '-hide_banner', '-nostats',
      '-i', videoAbs,
      '-vf', 'freezedetect=n=-45dB:d=0.55,fps=12,signalstats,metadata=mode=print:file=-',
      '-an', '-f', 'null', '-',
    ],
    { encoding: 'utf8', env: execEnv, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
  );
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const freezeSpans = [];
  let pendingStart = null;
  for (const line of combined.split(/\r?\n/u)) {
    const ms = line.match(/freeze_start:\s*(\d+(?:\.\d+)?)/iu);
    if (ms) pendingStart = Number(ms[1]);
    const me = line.match(/freeze_end:\s*(\d+(?:\.\d+)?)/iu);
    const md = line.match(/freeze_duration:\s*(\d+(?:\.\d+)?)/iu);
    if (md) {
      const dur = Number(md[1]);
      const end = me ? Number(me[1]) : (pendingStart !== null ? pendingStart + dur : dur);
      const start = pendingStart !== null ? pendingStart : Math.max(0, end - dur);
      if (Number.isFinite(dur) && dur >= 0.55) {
        freezeSpans.push({
          startSec: Number(start.toFixed(2)),
          endSec: Number(end.toFixed(2)),
          durationSec: Number(dur.toFixed(2)),
        });
      }
      pendingStart = null;
    }
  }
  // 闭合延续到文件末尾（EOF 未输出 freeze_end）的尾部死帧卡死区间
  if (pendingStart !== null && Number.isFinite(videoDurationSec) && videoDurationSec - pendingStart >= 0.55) {
    const tailDur = videoDurationSec - pendingStart;
    freezeSpans.push({
      startSec: Number(pendingStart.toFixed(2)),
      endSec: Number(videoDurationSec.toFixed(2)),
      durationSec: Number(tailDur.toFixed(2)),
    });
  }
  const ySamples = [];
  let curPts = 0;
  for (const line of combined.split(/\r?\n/u)) {
    const pm = line.match(/pts_time:(\d+(?:\.\d+)?)/u);
    if (pm) curPts = Number(pm[1]);
    const ym = line.match(/lavfi\.signalstats\.YAVG=([0-9.]+)/u);
    if (ym) ySamples.push({ t: curPts, y: Number(ym[1]) });
  }
  let maxLumaJump = 0;
  const flickerTimes = [];
  for (let i = 1; i < ySamples.length; i++) {
    const diff = Math.abs(ySamples[i].y - ySamples[i - 1].y);
    if (diff > maxLumaJump) maxLumaJump = diff;
    if (diff >= 42) {
      flickerTimes.push(Number(ySamples[i].t.toFixed(2)));
    }
  }
  const dynamicProbeError = (res.error || (res.status !== 0 && ySamples.length === 0))
    ? (res.error?.message || `动态检测异常 (exit=${res.status})`)
    : null;
  return {
    freezeSpans,
    maxLumaJump: Number(maxLumaJump.toFixed(1)),
    flickerTimes: flickerTimes.slice(0, 6),
    ...(dynamicProbeError ? { dynamicProbeError } : {}),
  };
}

function extractHdKeyFrames(ffmpegBin, videoAbs, hdDir, stem, durationSec, execEnv, fps = 24) {
  fs.mkdirSync(hdDir, { recursive: true });
  const dur = Math.max(0.2, Number(durationSec) || 1);
  const frameStep = 1 / Math.max(12, Number(fps) || 24);
  const points = [
    { tag: 'start', at: Math.min(0.12, dur * 0.1) },
    { tag: 'mid', at: dur * 0.5 },
    { tag: 'end', at: Math.max(0.02, dur - Math.max(frameStep * 1.5, 0.08)) },
  ];
  const out = {};
  for (const pt of points) {
    const dst = path.join(hdDir, `${stem}_hd_${pt.tag}.jpg`);
    try {
      execFileSync(
        ffmpegBin,
        ['-y', '-hide_banner', '-loglevel', 'error', '-ss', pt.at.toFixed(3), '-i', videoAbs, '-frames:v', '1', '-q:v', '2', dst],
        { encoding: 'utf8', env: execEnv, windowsHide: true, timeout: 15000, stdio: 'pipe' },
      );
      if ((!fs.existsSync(dst) || fs.statSync(dst).size === 0) && pt.tag === 'end') {
        execFileSync(
          ffmpegBin,
          ['-y', '-hide_banner', '-loglevel', 'error', '-sseof', '-0.12', '-i', videoAbs, '-frames:v', '1', '-q:v', '2', dst],
          { encoding: 'utf8', env: execEnv, windowsHide: true, timeout: 15000, stdio: 'pipe' },
        );
      }
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
        out[pt.tag] = dst;
      }
    } catch { /* best-effort native keyframe */ }
  }
  return out;
}

function buildContinuityStrips(ffmpegBin, metrics, contDir, execEnv) {
  if (!Array.isArray(metrics) || metrics.length < 2) return [];
  fs.mkdirSync(contDir, { recursive: true });
  const strips = [];
  for (let i = 0; i < metrics.length - 1; i++) {
    const prevEnd = metrics[i].hdFrames?.end;
    const curStart = metrics[i + 1].hdFrames?.start;
    if (!prevEnd || !curStart || !fs.existsSync(prevEnd) || !fs.existsSync(curStart)) continue;
    const dst = path.join(contDir, `continuity_${String(i + 1).padStart(2, '0')}_to_${String(i + 2).padStart(2, '0')}.jpg`);
    try {
      execFileSync(
        ffmpegBin,
        [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-i', prevEnd, '-i', curStart,
          '-filter_complex', '[0:v]scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2:color=black[l];[1:v]scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2:color=black[r];[l][r]hstack=inputs=2[out]',
          '-map', '[out]', '-frames:v', '1', '-q:v', '2', dst,
        ],
        { encoding: 'utf8', env: execEnv, windowsHide: true, timeout: 15000 },
      );
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) strips.push(dst);
    } catch { /* best-effort continuity strip */ }
  }
  return strips;
}

export function inspectSubmittedStream(clipId, source, { includeVideo, includeProxyVideo, proxyInfo }) {
  if (!includeVideo && !includeProxyVideo) return null;
  const selected = includeVideo ? source : proxyInfo;
  if (!selected) throw Error(clipId + ' 代理视频生成失败，不能按连续视频送审');
  if (!(selected.width > 0 && selected.height > 0 && selected.videoDurationSec > 0 && selected.durationSec > 0)) {
    throw Error(clipId + ' 未取得有效画面或时长');
  }
  if (!includeVideo && source.videoDurationSec - selected.videoDurationSec > 1 / (source.fps || 24) + 0.001) {
    throw Error(clipId + ' 代理画面截断，请重新导出');
  }
  return selected;
}

function generateProxyVideo(ffmpegBin, videoAbs, proxyDir, stem, execEnv) {
  fs.mkdirSync(proxyDir, { recursive: true });
  const dst = path.join(proxyDir, `${stem}_proxy480p.mp4`);
  try {
    execFileSync(
      ffmpegBin,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', videoAbs,
        '-vf', 'scale=-2:480:flags=lanczos',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
        dst,
      ],
      { encoding: 'utf8', env: execEnv, windowsHide: true, timeout: 60000 },
    );
    return fs.existsSync(dst) && fs.statSync(dst).size > 0 ? dst : null;
  } catch {
    return null;
  }
}

function generateContactSheets(ffmpegBin, videoAbs, outDir, stem, { intervalSec, cols, rows, durationSec = 0 }, execEnv) {
  const outPattern = path.join(outDir, `${stem}_sheet_%02d.jpg`);
  const escapedTsFont = fs.existsSync('C:\\Windows\\Fonts\\arial.ttf')
    ? 'C\\:/Windows/Fonts/arial.ttf'
    : null;
  // 升级至 960px 宽高清缩略格 + -q:v 2，确保清晰辨认人脸/手部/穿模/文字
  const baseFilter = `fps=1/${intervalSec},scale=960:-2:flags=lanczos`;
  // 首看和对稿共用无剧情说明的拼板，只烧时间码。
  const tsTileFilter = escapedTsFont
    ? `${baseFilter},drawtext=fontfile='${escapedTsFont}':text='%{pts\\:hms}':x=12:y=12:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=5,tile=${cols}x${rows}`
    : `${baseFilter},tile=${cols}x${rows}`;
  const plainFilter = `${baseFilter},tile=${cols}x${rows}`;
  const cellsPerSheet = Math.max(1, (Number(cols) || 4) * (Number(rows) || 3));
  const estSheets = Number(durationSec) > 0
    ? Math.ceil((Number(durationSec) / Math.max(0.1, Number(intervalSec) || 0.5)) / cellsPerSheet) + 2
    : 20;
  const maxSheets = String(Math.max(20, Math.min(120, estSheets)));

  const runFfmpegSheet = vf => {
    execFileSync(
      ffmpegBin,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoAbs, '-vf', vf, '-frames:v', maxSheets, '-q:v', '2', outPattern],
      { encoding: 'utf8', env: execEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  };

  try {
    runFfmpegSheet(tsTileFilter);
  } catch {
    runFfmpegSheet(plainFilter);
  }

  const prefix = `${stem}_sheet_`;
  return fs.readdirSync(outDir)
    .filter(name => name.startsWith(prefix) && /^\d+\.jpg$/u.test(name.slice(prefix.length)))
    .sort()
    .map(name => path.join(outDir, name));
}

function summarizePromptLine(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^\uFEFF/u, '')
    .replace(/^(?:\d+\s*秒|16:9|9:16|1080p|720p|24fps|30fps)[，,\s。；;]*/giu, '')
    .replace(/\{\{ref\s+\d+\}\}|@(?:图片|音频|视频)\d+/giu, '')
    .replace(/[#>*`]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const firstSentence = cleaned.split(/[。\n]/u).find(s => s.trim().length >= 6) || cleaned;
  return firstSentence.trim().slice(0, 80);
}

function extractClipObjectiveDescriptions(storyboardAbs, clipIds) {
  const map = new Map();
  if (!storyboardAbs || !fs.existsSync(storyboardAbs)) return map;

  const entries = [];
  if (fs.statSync(storyboardAbs).isFile()) {
    const raw = fs.readFileSync(storyboardAbs, 'utf8').replace(/^\uFEFF/u, '');
    const blocks = raw.split(/(?=^#{1,4}\s+)/gmu).filter(b => b.trim());
    for (const blk of blocks) {
      const firstLine = blk.split(/\r?\n/u)[0] || '';
      const body = blk.slice(firstLine.length).trim();
      entries.push({ key: firstLine.replace(/^#+\s*/u, '').trim(), text: summarizePromptLine(body || firstLine) });
    }
  } else {
    const files = fs.readdirSync(storyboardAbs, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(md|txt)$/iu.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of files) {
      const raw = fs.readFileSync(path.join(storyboardAbs, name), 'utf8').replace(/^\uFEFF/u, '');
      entries.push({ key: name, text: summarizePromptLine(raw) });
    }
  }

  for (const clipId of clipIds) {
    const stem = path.basename(clipId, path.extname(clipId));
    const segMatch = stem.match(/(?:EP\d+[-_])?(?:SEG|EM|NEW|SUP|S)\d+[A-Z]{0,2}(?=$|[-_])/iu);
    const segToken = segMatch ? segMatch[0].toLowerCase().replace(/_/g, '-') : stem.toLowerCase();
    const escSeg = segToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const segTokenRe = new RegExp(`(?:^|[-_\\s｜|])${escSeg}(?=$|[-_.\\s｜|])`, 'iu');
    const hit = entries.find(e => {
      const k = e.key.toLowerCase().replace(/_/g, '-');
      return segTokenRe.test(k) || stem.toLowerCase().includes(k.replace(/\.(md|txt)$/i, ''));
    });
    if (hit && hit.text) {
      map.set(clipId, hit.text);
    }
  }
  return map;
}

function interleaveHighRiskWithNormal(itemAttachments) {
  const high = itemAttachments.filter(it => it.risk?.highRisk);
  const normal = itemAttachments.filter(it => !it.risk?.highRisk);
  if (!high.length || !normal.length) return itemAttachments;
  // 按“每 2-3 个常规镜头穿插 1 个高敏特写”顺序混排，稀释单一高敏视觉信号
  const mixed = [];
  let nIdx = 0;
  let hIdx = 0;
  while (nIdx < normal.length || hIdx < high.length) {
    if (nIdx < normal.length) mixed.push(normal[nIdx++]);
    if (hIdx < high.length) mixed.push(high[hIdx++]);
    if (nIdx < normal.length) mixed.push(normal[nIdx++]);
    if (nIdx < normal.length && hIdx < high.length) mixed.push(normal[nIdx++]);
  }
  return mixed;
}

function buildStoryboardSummaryMarkdown(storyboardAbs) {
  const sections = [];
  if (fs.statSync(storyboardAbs).isFile()) {
    const raw = fs.readFileSync(storyboardAbs, 'utf8').replace(/^\uFEFF/u, '').trim();
    sections.push(`### ${path.basename(storyboardAbs)}\n\n${raw.slice(0, 6000)}`);
  } else {
    const files = fs.readdirSync(storyboardAbs, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(md|txt)$/iu.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of files.slice(0, 40)) {
      const raw = fs.readFileSync(path.join(storyboardAbs, name), 'utf8').replace(/^\uFEFF/u, '').trim();
      sections.push(`### ${name}\n\n${raw.slice(0, 1200)}`);
    }
  }
  return ['# 分镜对照摘要（供网页端看片初筛核对）', '', ...sections].join('\n\n') + '\n';
}

function packWebAttachmentBatches(commonFiles, itemAttachments) {
  const baseBytes = commonFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  if (commonFiles.length >= MAX_WEB_ATTACHMENTS_PER_BATCH) {
    throw new Error(`公共附件已达 ${commonFiles.length} 个，无法为媒体留出槽位（单次上限 ${MAX_WEB_ATTACHMENTS_PER_BATCH} 个）。`);
  }
  const indexMap = new Map(itemAttachments.map((it, idx) => [it.clipId, idx]));
  const filesByClip = new Map(itemAttachments.map(it => [it.clipId, it.files]));
  const ordered = interleaveHighRiskWithNormal(itemAttachments);
  const batches = [];
  let curFiles = [...commonFiles];
  let curBytes = baseBytes;
  let curVideoSec = 0;
  let curClips = [];
  let curHighRisk = [];
  let curNormal = [];

  const flushBatch = () => {
    if (!curClips.length) return;
    // 在满足同批混排稀释后，批内严格恢复原始时间线连戏先后顺序，避免打乱前后镜因果与连戏审看
    const sortedClips = [...curClips].sort((a, b) => (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0));
    const commonSet = new Set(commonFiles);
    const nonCommonSet = new Set(curFiles.filter(f => !commonSet.has(f)));
    const reorderedFiles = [...commonFiles];
    for (const cid of sortedClips) {
      for (const fObj of filesByClip.get(cid) || []) {
        if (nonCommonSet.has(fObj.abs) && !reorderedFiles.includes(fObj.abs)) {
          reorderedFiles.push(fObj.abs);
        }
      }
    }
    for (const f of curFiles) {
      if (!reorderedFiles.includes(f)) reorderedFiles.push(f);
    }
    const mixDiluted = curHighRisk.length > 0 && curNormal.length >= 2;
    const dilutionWarning = curHighRisk.length > 0 && curNormal.length < 2
      ? `本批含高敏视觉片段（${curHighRisk.join('、')}）且常规镜头不足 2 条，存在多模态安全误判风险；建议混入同场 2–3 条常规镜头或改走本地多模态模型初筛。`
      : '';
    batches.push({
      files: reorderedFiles,
      totalBytes: curBytes,
      totalVideoSec: Number(curVideoSec.toFixed(3)),
      clips: sortedClips,
      highRiskClips: [...curHighRisk].sort((a, b) => (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0)),
      normalClips: [...curNormal].sort((a, b) => (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0)),
      preservedChronologicalOrder: true,
      mixDiluted,
      ...(dilutionWarning ? { dilutionWarning } : {}),
    });
    curFiles = [...commonFiles];
    curBytes = baseBytes;
    curVideoSec = 0;
    curClips = [];
    curHighRisk = [];
    curNormal = [];
  };

  for (const item of ordered) {
    for (const f of item.files) {
      const fSize = fs.statSync(f.abs).size;
      if (fSize > MAX_WEB_SINGLE_FILE_BYTES) {
        throw new Error(`附件 ${f.abs} 体积 ${(fSize / (1024 ** 3)).toFixed(2)} GiB 超过网页端单文件 2 GiB 上限。`);
      }
    }
    const itemFileCount = item.files.length;
    const itemBytes = item.files.reduce((s, f) => s + fs.statSync(f.abs).size, 0);
    const itemVideoSec = item.includedVideoSec || 0;
    const isHigh = Boolean(item.risk?.highRisk);
    const exceedsCount = curFiles.length + itemFileCount > MAX_WEB_ATTACHMENTS_PER_BATCH;
    const exceedsVideoDur = curClips.length > 0 && (curVideoSec + itemVideoSec > MAX_WEB_VIDEO_SECONDS_PER_BATCH);
    const exceedsHighRiskPerBatch = isHigh && curHighRisk.length >= 1 && curNormal.length >= 2;

    if (curClips.length > 0 && (exceedsCount || exceedsVideoDur || exceedsHighRiskPerBatch)) {
      flushBatch();
    }

    if (curFiles.length + itemFileCount > MAX_WEB_ATTACHMENTS_PER_BATCH) {
      // 单镜附件 + 公共指标表超过网页端单轮 10 附件上限时，绝不把同一 clip_id 拆进两个批次产生重复冲突；
      // 优先保留接触表拼板与代理/视频文件装满当前独立批次，避免跨批分裂。
      const availSlots = Math.max(1, MAX_WEB_ATTACHMENTS_PER_BATCH - curFiles.length);
      const prioritized = [...item.files].sort((a, b) => {
        const score = f => ((f.videoSec || 0) > 0 ? 0 : (/sheets[\\/]/iu.test(f.abs) ? 1 : (/continuity[\\/]/iu.test(f.abs) ? 2 : 3)));
        return score(a) - score(b);
      }).slice(0, availSlots);
      for (const f of prioritized) {
        curFiles.push(f.abs);
        curBytes += fs.statSync(f.abs).size;
        curVideoSec += f.videoSec || 0;
      }
      curClips.push(item.clipId);
      if (isHigh) curHighRisk.push(item.clipId);
      else curNormal.push(item.clipId);
      flushBatch();
    } else {
      for (const f of item.files) curFiles.push(f.abs);
      curBytes += itemBytes;
      curVideoSec += itemVideoSec;
      curClips.push(item.clipId);
      if (isHigh) curHighRisk.push(item.clipId);
      else curNormal.push(item.clipId);
    }
  }
  flushBatch();
  return batches;
}

/**
 * 导出看片初筛打包（高清接触表 + 本地硬指标体检表 + 分批上传清单）。
 */
function firstMedia(kind,materialSha256,media) {
  return {kind,materialSha256,media,instruction:'首看只展示图音，复述动作与变化。静帧不能判断运动和声音。'};
}
function compareMedia(key,body) {
  return '对稿单。顶层回传 material_sha256='+key+'，first_look 沿用独立首看原话，无首看填空。\n'+body;
}
export function mediaScopeDigest(dir,base,batch,clips,kind,media,capability,scope) {
  if(!Array.isArray(media) || !media.length || !['static','original','proxy'].includes(kind))throw Error('初筛材料缺件或类型未核');
  const fingerprint=file=>文件摘要(resolveInputPath(dir,file,'初筛附件')).sha256;
  const contents=media.map(fingerprint);
  const source=clips.map(id=>[id,scope.clipPathMap[id],scope.clipSha256Map[id],scope.clipDurationSecMap[id]]);
  return SHA(JSON.stringify([scope.projectId,base,batch,source,kind,media,contents,capability,scope.requiredChecks,
    scope.commonFiles.map(fingerprint),fingerprint(scope.promptFile)]));
}

export function 导出看片盲审包(ctx, r = {}) {
  const videoInputAbs = resolveInputPath(ctx.dir, r.视频, '视频');
  const videoStat = fs.statSync(videoInputAbs);
  const videoFiles = videoStat.isDirectory()
    ? fs.readdirSync(videoInputAbs, { withFileTypes: true })
      .filter(e => e.isFile() && !e.name.startsWith('.') && VIDEO_EXT_RE.test(e.name))
      .map(e => path.join(videoInputAbs, e.name))
      .sort((a, b) => naturalCompare(path.basename(a), path.basename(b)))
    : [videoInputAbs];

  if (!videoFiles.length) {
    throw new Error(`在目录中未找到支持的视频文件 (.mp4/.mov/.mkv/.webm): ${videoInputAbs}`);
  }

  const outRel = String(r.输出 ?? '').trim() || '生产过程/制作准备/盲审包/看片初筛包';
  const base = 安全输出路径(ctx.dir, outRel);
  // 原目录可能有手写意见、唯一回片或以前的签发证据，已有内容时隔离到全新批次。
  fs.mkdirSync(base, { recursive: true });
  const outAbs = fs.readdirSync(base).length ? fs.mkdtempSync(path.join(base, '新批-')) : base;
  const sheetDir = path.join(outAbs, 'sheets');
  fs.mkdirSync(sheetDir);

  const includeVideo = Boolean(r.包含视频);
  const includeProxyVideo = Boolean(r.代理视频);
  const routeHighRiskLocal = Boolean(r.高敏转本地);
  const hdFrameDir = path.join(outAbs, 'hd_frames');
  const continuityDir = path.join(outAbs, 'continuity');
  const proxyDir = path.join(outAbs, 'proxies');
  const sceneDesc = r.场次说明 ? String(r.场次说明).trim() : '';
  const explicitInterval = r.间隔 !== undefined && String(r.间隔).trim() !== '' ? Number(r.间隔) : null;
  if (explicitInterval !== null && (!Number.isFinite(explicitInterval) || explicitInterval <= 0)) {
    throw new Error(`无效的抽帧间隔 --间隔: ${r.间隔}`);
  }
  const grid = computeTileGrid(r.单页帧数);
  const bins = resolveMediaBinaries();

  const localDivertAbs = path.join(outAbs, '04_建议转本地初筛清单.md');

  const sbAbs = r.分镜 ? resolveInputPath(ctx.dir, r.分镜, '分镜') : null;
  const clipIdsAll = videoFiles.map(vf => path.basename(vf));
  const clipObjectiveMap = extractClipObjectiveDescriptions(sbAbs, clipIdsAll);

  const stemKey = s => s.normalize('NFC').toUpperCase();
  const stemCounts = new Map();
  for (const vf of videoFiles) {
    const key = stemKey(path.basename(vf, path.extname(vf)));
    stemCounts.set(key, (stemCounts.get(key) || 0) + 1);
  }
  const allocated = new Set();
  const stems = new Map();
  for (const vf of videoFiles) {
    const ext = path.extname(vf);
    const raw = path.basename(vf, ext);
    const base = (stemCounts.get(stemKey(raw)) > 1 ? raw+'_'+ext.slice(1).toLowerCase() : raw).replaceAll('%','_');
    let stem = base;
    for (let n=2; allocated.has(stemKey(stem)) || (stemKey(stem) !== stemKey(raw) && stemCounts.has(stemKey(stem))); n++) {
      stem = base+'_'+n;
    }
    allocated.add(stemKey(stem));
    stems.set(vf, stem);
  }

  const metrics = [];
  const allItemAttachments = [];
  let totalSheets = 0;

  for (const vf of videoFiles) {
    const clipId = path.basename(vf);
    const stem = stems.get(vf);
    const objectiveDesc = clipObjectiveMap.get(clipId) || '';
    // 多镜头批次中 --场次说明 是整场标题，只对单镜批次参与风险判定，避免把同场常规镜头一并误标为高敏
    const risk = classifyMediaRisk(clipId, objectiveDesc, videoFiles.length === 1 ? sceneDesc : '');

    const vInfo = probeVideoStreamInfo(bins.ffprobe, vf, bins.env);
    if (!vInfo.videoDurationSec) throw Error(clipId + ' 无法核实画面时长，请检查视频流');
    if ((includeVideo || includeProxyVideo) && vInfo.durationSec > MAX_WEB_VIDEO_SECONDS_PER_BATCH) {
      throw new Error(`单个视频 ${clipId} 时长 ${vInfo.durationSec}s 超过网页端 60 分钟上限，请仅传高清接触表或分段后再审。`);
    }
    const aInfo = vInfo.hasAudio
      ? probeAudioMetrics(bins.ffmpeg, vf, bins.env, vInfo.durationSec)
      : { integratedLufs: null, truePeakDbtp: null, silenceGaps: [], audioProbeError: null };
    const vidDur = vInfo.videoDurationSec;
    const dynInfo = probeVideoDynamicMetrics(bins.ffmpeg, vf, bins.env, vidDur);
    const intervalSec = explicitInterval ?? (vInfo.durationSec > 25 ? 1.0 : 0.5);
    const sheets = generateContactSheets(
      bins.ffmpeg,
      vf,
      sheetDir,
      stem,
      { intervalSec, ...grid, durationSec: vidDur },
      bins.env,
    );
    const hdFrames = extractHdKeyFrames(bins.ffmpeg, vf, hdFrameDir, stem, vidDur, bins.env, vInfo.fps || 24);
    if (Object.keys(hdFrames).length < 2) throw Error(clipId + ' 原尺寸关键帧不足两张，不能仅凭缩略图送审');
    const proxyPath = includeProxyVideo && !includeVideo
      ? generateProxyVideo(bins.ffmpeg, vf, proxyDir, stem, bins.env)
      : null;
    const submitted = inspectSubmittedStream(clipId, vInfo, {
      includeVideo, includeProxyVideo, proxyInfo: proxyPath ? probeVideoStreamInfo(bins.ffprobe, proxyPath, bins.env) : null,
    });
    totalSheets += sheets.length;

    const fileSha256 = 文件摘要(vf).sha256;
    metrics.push({
      clipId,
      path: vf,
      sha256: fileSha256,
      intervalSec,
      sheetCount: sheets.length,
      sheets,
      hdFrames,
      ...(proxyPath ? { proxyPath } : {}),
      submittedHasAudio: submitted?.hasAudio === true && vInfo.hasAudio,
      submittedVideo: submitted !== null,
      objectiveDesc,
      risk,
      ...vInfo,
      ...aInfo,
      ...dynInfo,
    });

    const includedVideoSec = submitted?.durationSec ?? 0;
    if (includedVideoSec > MAX_WEB_VIDEO_SECONDS_PER_BATCH) throw Error(clipId + ' 代理视频超过 60 分钟');
    const filesForItem = sheets.map(s => ({ abs: s, videoSec: 0 }));
    if (includeVideo) filesForItem.push({ abs: vf, videoSec: vInfo.durationSec });
    else if (proxyPath) filesForItem.push({ abs: proxyPath, videoSec: includedVideoSec });
    allItemAttachments.push({
      clipId,
      files: filesForItem,
      includedVideoSec,
      objectiveDesc,
      risk,
    });
  }

  const continuityStrips = buildContinuityStrips(bins.ffmpeg, metrics, continuityDir, bins.env);

  // 若开启 --高敏转本地 且本批无法满足“每条高敏至少配 2 条常规镜头稀释”，将高敏片段分流至本地队列
  const normalCountTotal = allItemAttachments.filter(it => !it.risk.highRisk).length;
  const highCountTotal = allItemAttachments.filter(it => it.risk.highRisk).length;
  const localDivertedItems = [];
  const webItemAttachments = [];
  for (const it of allItemAttachments) {
    if (routeHighRiskLocal && it.risk.highRisk && normalCountTotal < highCountTotal * 2) {
      localDivertedItems.push(it);
    } else {
      webItemAttachments.push(it);
    }
  }

  let localDivertRel = null;
  if (localDivertedItems.length) {
    const divertLines = [
      `# ${ctx.id} 高误报风险片段｜建议转本地多模态模型初筛清单`,
      '',
      '> 以下片段命中高误报视觉元素且当前批次缺少足够的常规镜头做混排稀释，已按 `--高敏转本地` 提前从网页队列分流，建议直接交本地多模态独立子代理（`Model: inherit / pro`）看片初筛，避免拖垮整批网页请求。',
      '',
      ...localDivertedItems.map(it =>
        `- **\`${it.clipId}\`**｜命中标签：\`${it.risk.matchedTags.join(', ')}\`（关键词：${it.risk.matchedKeywords.join('、')}）｜接触表：${it.files.map(f => `\`${path.basename(f.abs)}\``).join('、')}`
      ),
      '',
    ];
    fs.writeFileSync(localDivertAbs, divertLines.join('\n'), 'utf8');
    localDivertRel = path.relative(ctx.dir, localDivertAbs).replace(/\\/g, '/');
  }

  // 生成客观中性的看片指令（含场次锚点与逐镜动作说明，零防御性免责话术）
  const anchorLines = [];
  const baseVersion = r.底稿版本 ? String(r.底稿版本).trim() : null;
  const baseSha256 = SHA(
    Buffer.from(
      JSON.stringify({
        projectId: ctx.id,
        baseVersion,
        clips: metrics.map(m => ({ clipId: m.clipId, durationSec: m.durationSec, sizeBytes: m.sizeBytes, sha256: m.sha256 })),
      }),
      'utf8',
    ),
  );
  anchorLines.push(`送审核验锚点（必须在 MEDIA_AUDIT_JSON 顶层原样回传）：base_sha256=${baseSha256}${baseVersion ? ` ｜ base_version=${baseVersion}` : ''}`);
  if (sceneDesc) anchorLines.push(`本批场次客观说明：${sceneDesc}`);
  for (const m of metrics) {
    if (m.objectiveDesc) {
      anchorLines.push(`- ${m.clipId} 动作说明：${m.objectiveDesc}`);
    }
  }
  const hasSentVideoOrProxy = metrics.length > 0 && metrics.every(m => m.submittedVideo);
  const hasAllAudioStreams = metrics.every(m => m.submittedHasAudio);
  const inspectedCapabilities = {
    reviewStage: hasSentVideoOrProxy ? 'continuous_video_pre_screen' : 'contact_sheet_static_pre_screen',
    sentContinuousVideo: hasSentVideoOrProxy,
    sentAudioStream: hasSentVideoOrProxy && hasAllAudioStreams,
    missingAudioClips: metrics.filter(m => !m.submittedHasAudio).map(m => m.clipId),
    canVerifyStylingAndUiText: true,
    canVerifyLipSyncAndVoiceover: hasSentVideoOrProxy && hasAllAudioStreams,
    canVerifySilenceDropAndAudioBridge: hasSentVideoOrProxy && hasAllAudioStreams,
    finalSignoffEligible: false,
    boundaryNotice: hasSentVideoOrProxy && !hasAllAudioStreams
      ? '本批缺少完整音轨，只能检查画面，不得签收口型或声桥'
      : hasSentVideoOrProxy ? '本次携带连续视频，可初筛动态与声画；最终成片三遍盲审签收仍须绑定定稿导出包执行'
      : '本次仅携带静帧接触表（缺连续画面与音轨），仅可核查造型、字卡与构图初筛，严禁代签口型、闭口 OS、抽静与声桥终审',
  };

  anchorLines.push(JSON.stringify(mediaReviewContract(inspectedCapabilities, { repair:true, evidence:true })));
  const promptBody = anchorLines.length
    ? `${anchorLines.join('\n')}\n\n${MEDIA_AUDIT_OPENING}`
    : MEDIA_AUDIT_OPENING;
  const promptFileAbs = path.join(outAbs, '00_看片指令.txt');
  fs.writeFileSync(promptFileAbs, promptBody + '\n', 'utf8');

  const commonFiles = [];
  let storyboardFileAbs = null;
  if (sbAbs) {
    storyboardFileAbs = path.join(outAbs, '01_分镜对照摘要.md');
    fs.writeFileSync(storyboardFileAbs, buildStoryboardSummaryMarkdown(sbAbs), 'utf8');
    commonFiles.push(storyboardFileAbs);
  }

  const metricRows = metrics.map(m => {
    const res = m.width && m.height ? `${m.width}x${m.height}` : '-';
    const fps = m.fps ? `${m.fps}fps` : '-';
    const mb = `${(m.sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
    const lufs = m.integratedLufs !== null ? `${m.integratedLufs.toFixed(1)} LUFS` : (m.hasAudio ? '待核' : '无音轨');
    const peak = m.truePeakDbtp !== null ? `${m.truePeakDbtp.toFixed(1)} dBTP` : '-';
    const audioWarnFlags = [];
    if (m.hasAudio) {
      if (m.truePeakDbtp !== null && m.truePeakDbtp > -1.0) audioWarnFlags.push('⚠真峰超限削波');
      if (m.integratedLufs !== null && m.integratedLufs <= -35) audioWarnFlags.push('⚠极低声/静音轨');
    }
    const audioCol = `${lufs} / ${peak}${audioWarnFlags.length ? ` (${audioWarnFlags.join(',')})` : ''}`;
    const gapText = m.silenceGaps.length
      ? m.silenceGaps.map(g => `${g.startSec}–${g.endSec}s(${g.durationSec}s)`).join('; ')
      : '无(>=0.45s)';
    const dynAlerts = [];
    if (m.dynamicProbeError) {
      dynAlerts.push('检测异常待复核');
    }
    if (m.freezeSpans?.length) {
      dynAlerts.push(`冻帧:${m.freezeSpans.map(f => `${f.startSec}-${f.endSec}s`).join(',')}`);
    }
    if (m.flickerTimes?.length) {
      dynAlerts.push(`频闪ΔY=${m.maxLumaJump}@${m.flickerTimes.slice(0, 3).join('/')}s`);
    }
    const dynText = dynAlerts.length ? dynAlerts.join('；') : `正常(ΔY≤${m.maxLumaJump ?? 0})`;
    const riskNote = m.risk.highRisk ? `高敏(${m.risk.matchedTags.join('/')})` : '常规';
    const descCell = (m.objectiveDesc || sceneDesc || '常规镜头').replace(/\|/g, '/');
    return `| \`${m.clipId}\` | ${m.durationSec}s | ${res} @ ${fps} | ${mb} | ${audioCol} | ${gapText} | ${dynText} | ${m.intervalSec}s/帧 (${m.sheetCount}张·960px) | ${riskNote} · ${descCell} |`;
  });

  const metricDoc = [
    `# ${ctx.id} 本地硬指标体检表（ffmpeg/ffprobe 确定性实测）`,
    '',
    `- **生成时间**：${new Date().toISOString()}`,
    ...(sceneDesc ? [`- **场次客观说明**：${sceneDesc}`] : []),
    `- **视频条数**：${metrics.length}｜**高清接触表(960px)**：${totalSheets}｜**1:1 原分辨关键帧**：${metrics.reduce((s, m) => s + Object.keys(m.hdFrames || {}).length, 0)} 张｜**跨镜连戏拼接条**：${continuityStrips.length} 张｜**携带视频/代理**：${includeVideo ? '原片' : (includeProxyVideo ? '480p代理' : '否')}｜**高敏转本地数**：${localDivertedItems.length}`,
    '',
    '| 片段标识 | 时长 | 分辨率/帧率 | 体积 | 响度 / 真峰 | 静音黑洞预警 (<-60dB) | 动态质检（冻帧/频闪） | 接触表抽帧 | 预筛与客观动作说明 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...metricRows,
    '',
  ].join('\n');
  const metricFileAbs = path.join(outAbs, '02_本地硬指标体检表.md');
  fs.writeFileSync(metricFileAbs, metricDoc, 'utf8');
  commonFiles.push(metricFileAbs);

  const psDq = v => `"${String(v ?? '').replace(/`/g, '``').replace(/\$/g, '`$').replace(/"/g, '`"')}"`;
  const batches = webItemAttachments.length ? packWebAttachmentBatches(commonFiles, webItemAttachments) : [];
  // 在不拆散既有批次的前提下，利用每批剩余附件空位自动补入同批跨镜连戏拼接条与 1:1 原分辨中心关键帧，防连戏条与高清帧躺盘闲置
  const metricsByClip = new Map(metrics.map(m => [m.clipId, m]));
  const clipOrderIdx = new Map(metrics.map((m, i) => [m.clipId, i]));
  for (const b of batches) {
    const extras = [];
    const batchClipSet = new Set(b.clips);
    for (let i = 0; i < metrics.length - 1; i++) {
      if (batchClipSet.has(metrics[i].clipId) && batchClipSet.has(metrics[i + 1].clipId)) {
        const stripCandidate = path.join(continuityDir, `continuity_${String(i + 1).padStart(2, '0')}_to_${String(i + 2).padStart(2, '0')}.jpg`);
        if (fs.existsSync(stripCandidate)) extras.push(stripCandidate);
      }
    }
    for (const cid of b.clips) {
      const m = metricsByClip.get(cid);
      if (m?.hdFrames?.mid && fs.existsSync(m.hdFrames.mid)) extras.push(m.hdFrames.mid);
    }
    for (const exAbs of extras) {
      if (b.files.length >= MAX_WEB_ATTACHMENTS_PER_BATCH) break;
      if (b.files.includes(exAbs)) continue;
      const sz = fs.statSync(exAbs).size;
      if (sz > 0 && sz <= MAX_WEB_SINGLE_FILE_BYTES) {
        b.files.push(exAbs);
        b.totalBytes += sz;
      }
    }
  }
  void clipOrderIdx;
  const dilutionWarnings = batches.map(b => b.dilutionWarning).filter(Boolean);
  const neutralArg = sceneDesc ? ` --中性说明 ${psDq(sceneDesc.replace(/"/g, ''))}` : '';
  const sourceScope={
    projectId:ctx.id,promptFile:promptFileAbs,requiredChecks:MEDIA_CHECKS,
    clipDurationSecMap: Object.fromEntries(metrics.map(m => [m.clipId, m.videoDurationSec])),
    clipPathMap: Object.fromEntries(metrics.map(m => [m.clipId, m.path])),
    clipSha256Map: Object.fromEntries(metrics.map(m => [m.clipId, m.sha256])),
  };
  const batchCommands = batches.map((b, idx) => {
    const batchNum = idx + 1;
    const receiptPath = path.join(outAbs, `网页看片回执_batch${batchNum}.md`);
    const clipLabel = b.clips.join(',');
    const kind=includeVideo ? 'original' : includeProxyVideo ? 'proxy' : 'static';
    const media=b.files.filter(f=>!commonFiles.includes(f));
    const materialSha256=mediaScopeDigest(ctx.dir,baseSha256,batchNum,b.clips,kind,media,inspectedCapabilities,{...sourceScope,commonFiles});
    const firstFile=path.join(outAbs,'review_first_'+batchNum+'.json');
    const compareFile=path.join(outAbs,'review_compare_'+batchNum+'.txt');
    const firstReceipt = path.join(outAbs, '网页首看回执_batch' + batchNum + '.md');
    const review = 'node 工作室/源码/红队网页桥/控制与调用.mjs review';
    const attachments = files => files.map(file => ' --附件 ' + psDq(file)).join('');
    const firstCommand = review + ' --提示文件 ' + psDq(firstFile) + attachments(media) +
      ' --期望标记 "<<<FIRST_LOOK_JSON>>>" --输出 ' + psDq(firstReceipt);
    const compareCommand = review + ' --提示文件 ' + psDq(compareFile) + attachments(b.files) +
      ' --首看回执 ' + psDq(firstReceipt) + ' --期望标记 "<<<MEDIA_AUDIT_JSON>>>" --片段标识 ' +
      psDq(clipLabel) + ' --遇阻跳过' + neutralArg + ' --输出 ' + psDq(receiptPath);
    fs.writeFileSync(firstFile,JSON.stringify(firstMedia(kind,materialSha256,media),null,2)+'\n','utf8');
    fs.writeFileSync(compareFile,compareMedia(materialSha256,promptBody+'\n'),'utf8');
    return {
      batch: batchNum, kind, materialSha256, firstFile, compareFile, media,
      clips: b.clips,
      highRiskClips: b.highRiskClips,
      mixDiluted: b.mixDiluted,
      preservedChronologicalOrder: Boolean(b.preservedChronologicalOrder),
      ...(b.dilutionWarning ? { dilutionWarning: b.dilutionWarning } : {}),
      fileCount: b.files.length,
      totalBytes: b.totalBytes,
      totalVideoSec: b.totalVideoSec,
      files: b.files,
      firstReceipt, firstCommand, compareCommand, recommendedCommand: firstCommand,
    };
  });

  const manifestAbs = path.join(outAbs, '03_附件发送清单.json');
  fs.writeFileSync(
    manifestAbs,
    JSON.stringify({
      ...sourceScope,
      generatedAt: new Date().toISOString(),
      baseVersion,
      baseSha256,
      sceneDesc: sceneDesc || null,
      scopeVersion:3, timelineOrder: metrics.map(m => m.clipId),
      inspectedCapabilities,
      limits: {
        maxAttachmentsPerBatch: MAX_WEB_ATTACHMENTS_PER_BATCH,
        maxSingleFileBytes: MAX_WEB_SINGLE_FILE_BYTES,
        maxVideoSecondsPerBatch: MAX_WEB_VIDEO_SECONDS_PER_BATCH,
      },
      metricsFile: metricFileAbs,
      storyboardFile: storyboardFileAbs,
      hdFrameDir,
      continuityStrips,
      localDivertFile: localDivertedItems.length ? localDivertAbs : null,
      localDivertedClips: localDivertedItems.map(it => it.clipId),
      dilutionWarnings,
      batches: batchCommands,
    }, null, 2) + '\n',
    'utf8',
  );

  return {
    状态: 'ok',
    项目编号: ctx.id,
    底稿版本: baseVersion,
    底稿哈希: baseSha256,
    输出目录: path.relative(ctx.dir, outAbs).replace(/\\/g, '/'),
    视频条数: metrics.length,
    接触表总数: totalSheets,
    高清关键帧数: metrics.reduce((s, m) => s + Object.keys(m.hdFrames || {}).length, 0),
    跨镜连戏条数: continuityStrips.length,
    发送批次数: batchCommands.length,
    高敏转本地数: localDivertedItems.length,
    高敏转本地清单: localDivertRel,
    混排稀释预警: dilutionWarnings,
    附件清单: path.relative(ctx.dir, manifestAbs).replace(/\\/g, '/'),
    推荐命令: batchCommands.map(b => ({批次:b.batch, 首看命令:b.firstCommand, 对稿命令:b.compareCommand})),
    硬指标明细: metrics,
  };
}

function matchesSha256Prefix(declared, expected) {
  const d = String(declared || '').trim().toLowerCase();
  const e = String(expected || '').trim().toLowerCase();
  if (!d || !e) return true;
  if (!/^[a-f0-9]{12,64}$/u.test(d)) return false;
  return e === d || e.startsWith(d);
}

function buildSafetySkipResult(skipObj) {
  const clipIds = String(skipObj.clip_id || 'unknown')
    .split(/[,，;；]+/u)
    .map(s => s.trim())
    .filter(Boolean);
  return {
    verdict: 'MANUAL_CHECK_SAFETY_BLOCKED',
    skipped: true,
    summary: `网页端经断链换新窗重试仍被拦截（${skipObj.reason || skipObj.code || 'safety_blocked'}），已自动标记 manual_check_safety_blocked 跳过，请转本地多模态模型初筛。`,
    blockedInfo: {
      status: 'manual_check_safety_blocked',
      clipIds: clipIds.length ? clipIds : ['unknown'],
      code: String(skipObj.code || ''),
      reason: String(skipObj.reason || ''),
      blockedLogPath: String(skipObj.blockedLogPath || ''),
      lastReply: String(skipObj.lastReply || ''),
    },
    items: [],
  };
}

/**
 * 解析网页端返回的唯一机器格式 <<<MEDIA_AUDIT_JSON>>> 六档初筛看片 JSON（按送审条目 ID 与底稿版本核验，拦截空条目与截断块）。
 */
export function parseMediaAuditReply(
  replyText,
  {
    expectedClipIds = null,
    expectedBaseVersion = null,
    expectedBaseSha256 = null,
    inspectedCapabilities = {},
    requireChecks = false,
    clipDurationSecMap = null,
  } = {},
) {
  const raw = String(replyText ?? '').replace(/^\uFEFF/u, '').trim();
  if (!raw) throw new Error('看片回执内容为空。');

  let jsonCandidate = '';
  const openCount = (raw.match(/<<<MEDIA_AUDIT_JSON>>>/gu) || []).length;
  const closeCount = (raw.match(/<<<END_MEDIA_AUDIT_JSON>>>/gu) || []).length;
  if (openCount !== closeCount) {
    throw new Error(`看片回执 <<<MEDIA_AUDIT_JSON>>> 标记截断或未成对闭合（open=${openCount}, close=${closeCount}）。`);
  }
  const markerMatches = [...raw.matchAll(/<<<MEDIA_AUDIT_JSON>>>\s*([\s\S]*?)\s*<<<END_MEDIA_AUDIT_JSON>>>/gu)];
  if (markerMatches.length > 1) {
    throw new Error('看片回执包含多个 <<<MEDIA_AUDIT_JSON>>> 块，单份回执只允许唯一机器结论块。');
  }
  if (markerMatches.length === 1) {
    const residual = raw.replace(/<<<MEDIA_AUDIT_JSON>>>\s*[\s\S]*?\s*<<<END_MEDIA_AUDIT_JSON>>>/gu, '');
    if (/<<<\s*(?:END_)?MEDIA_AUDIT_JSON|<<<[A-Z_]{2,}/u.test(residual)) {
      throw new Error('看片回执 <<<MEDIA_AUDIT_JSON>>> 外部残留截断或未闭合的机器标记。');
    }
    jsonCandidate = markerMatches[0][1].trim();
  } else {
    if (/<<<\s*(?:END_)?MEDIA_AUDIT_JSON|<<<[A-Z_]{2,}/u.test(raw)) {
      throw new Error('看片回执 <<<MEDIA_AUDIT_JSON>>> 标记截断或缺少 <<<END_MEDIA_AUDIT_JSON>>> 闭合标记。');
    }
    const fencedBlocks = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)].map(m => m[1].trim());
    const foundSkip = fencedBlocks.find(b => b.includes('"manual_check_safety_blocked"'))
      || (raw.startsWith('{') && raw.includes('"manual_check_safety_blocked"') ? raw : '');
    if (foundSkip) {
      let skipObj;
      try {
        skipObj = JSON.parse(foundSkip);
      } catch (err) {
        throw new Error(`遇阻跳过回执 JSON 语法解析失败: ${err.message}`);
      }
      if (skipObj?.status === 'manual_check_safety_blocked') {
        return buildSafetySkipResult(skipObj);
      }
    }
    throw new Error('回执中未找到唯一合法机器格式 <<<MEDIA_AUDIT_JSON>>> ... <<<END_MEDIA_AUDIT_JSON>>> 结构化块（已禁用裸 JSON 代码块回退）。');
  }

  jsonCandidate = jsonCandidate.replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch (err) {
    throw new Error(`看片回执 JSON 语法解析失败: ${err.message}`);
  }

  if (parsed?.status === 'manual_check_safety_blocked') {
    return buildSafetySkipResult(parsed);
  }

  const requireTextFields = (obj, keys) => {
    if (!requireChecks) return;
    for (const k of keys) {
      if (obj?.[k] != null && typeof obj[k] !== 'string') throw Error('看片回执 ' + k + ' 必须为文字');
    }
  };
  requireTextFields(parsed, ['verdict', 'base_sha256', 'base_version']);
  if (requireChecks && expectedBaseVersion != null && (typeof expectedBaseVersion !== 'string' || !expectedBaseVersion.trim())) {
    throw Error('期望底稿版本必须为非空文字');
  }
  if (requireChecks && expectedBaseSha256 != null && typeof expectedBaseSha256 !== 'string') {
    throw Error('期望底稿指纹必须为文字');
  }
  const verdict = String(parsed?.verdict || '').trim().toUpperCase();
  if (!VALID_VERDICTS.has(verdict)) {
    throw new Error(`无效的全局看片结论 verdict="${parsed?.verdict}"，须为 PASS / PROVISIONAL / REVISE / REJECT。`);
  }
  if (!Array.isArray(parsed?.items)) {
    throw new Error('看片回执 JSON 缺少 items 数组。');
  }
  if (parsed.items.length === 0) {
    throw new Error('看片回执 items 不能为空数组（严禁 PASS 加空条目或空清单放行）。');
  }

  const enforceWindows = requireChecks && clipDurationSecMap != null;
  const declaredBaseVer = parsed?.base_version ? String(parsed.base_version).trim() : '';
  const declaredBaseSha = parsed?.base_sha256 ? String(parsed.base_sha256).trim() : '';
  if (expectedBaseVersion) {
    if (!declaredBaseVer) {
      throw new Error(`看片回执缺少 base_version 字段（期望 "${expectedBaseVersion}"）。`);
    }
    if (declaredBaseVer !== String(expectedBaseVersion).trim()) {
      throw new Error(`看片回执底稿版本不匹配：回执 base_version="${declaredBaseVer}"，期望 "${expectedBaseVersion}"。`);
    }
  }
  if (expectedBaseSha256) {
    if (!declaredBaseSha) {
      throw new Error(`看片回执缺少 base_sha256 字段（期望 "${expectedBaseSha256}"）。`);
    }
    if (!matchesSha256Prefix(declaredBaseSha, expectedBaseSha256)
      || (enforceWindows && declaredBaseSha.toLowerCase() !== String(expectedBaseSha256).trim().toLowerCase())) {
      throw new Error(`看片回执底稿指纹不匹配：回执 base_sha256="${declaredBaseSha}"，期望 "${expectedBaseSha256}"。`);
    }
  }

  const toFiniteOrNull = v => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  const seenClipIds = new Set();
  const items = parsed.items.map((it, idx) => {
    requireTextFields(it, ['clip_id', 'tier', 'action', 'root_cause']);
    const clipId = String(it?.clip_id || '').trim();
    const tier = String(it?.tier || '').trim();
    if (!clipId) throw new Error(`items[${idx}] 缺少 clip_id。`);
    if (seenClipIds.has(clipId)) {
      throw new Error(`看片回执包含重复的送审条目 clip_id="${clipId}"。`);
    }
    seenClipIds.add(clipId);
    if (!Object.hasOwn(SIX_TIER_META, tier)) {
      throw new Error(`items[${idx}] (${clipId}) 包含未知分流档位 tier="${tier}"。`);
    }
    const meta = SIX_TIER_META[tier];
    if (enforceWindows) {
      for (const field of ['in_sec', 'out_sec', 'repair_in_sec', 'repair_out_sec']) {
        if (it[field] != null && !Number.isFinite(it[field])) throw Error(clipId + ' ' + field + ' 必须为数值');
      }
      if (it.severity != null && it.severity !== meta.severity) throw Error(clipId + ' 严重度与档位不符，期望 ' + meta.severity);
      if (verdict === 'PROVISIONAL' && meta.order >= 4) throw Error(clipId + ' ' + tier + ' 不允许签为 PROVISIONAL');
      if (it.flow_pack_hint != null && typeof it.flow_pack_hint !== 'string') throw Error(clipId + ' 备料提示必须为文字');
    }
    const inSec = toFiniteOrNull(it?.in_sec);
    const outSec = toFiniteOrNull(it?.out_sec);
    const repairInSec = toFiniteOrNull(it?.repair_in_sec);
    const repairOutSec = toFiniteOrNull(it?.repair_out_sec);
    const rootCause = String(it?.root_cause || '').trim();
    const rawAction = String(it?.action || '').trim();
    const flowPackHint = String(it?.flow_pack_hint || '').trim();
    const summaryText = String(it?.summary || '').trim();

    if (inSec !== null && inSec < 0) {
      throw new Error(`items[${idx}] (${clipId}) in_sec=${inSec} 不能为负数。`);
    }
    if (outSec !== null && outSec <= 0) {
      throw new Error(`items[${idx}] (${clipId}) out_sec=${outSec} 必须大于 0。`);
    }
    if (inSec !== null && outSec !== null && outSec <= inSec) {
      throw new Error(`items[${idx}] (${clipId}) 裁切区间非法：in_sec=${inSec} >= out_sec=${outSec}。`);
    }
    if (repairInSec !== null || repairOutSec !== null) {
      if (repairInSec === null || repairOutSec === null || repairInSec < 0 || repairOutSec <= repairInSec) {
        throw new Error(`items[${idx}] (${clipId}) 局修区间非法：repair_in_sec=${it?.repair_in_sec} / repair_out_sec=${it?.repair_out_sec}（须满足 0 <= repair_in_sec < repair_out_sec）。`);
      }
    }
    if (clipDurationSecMap !== null) {
      const end = Object.hasOwn(clipDurationSecMap, clipId) ? clipDurationSecMap[clipId] : null;
      if (!Number.isFinite(end) || end <= 0) throw Error(clipId + ' 缺少有效的原片画面时长');
      if (inSec >= end || outSec > end || repairOutSec > end) throw Error(clipId + ' 取用或局修区间超过画面时长 ' + end + 's');
    }
    if (tier === '2_trim') {
      if (inSec === null || outSec === null || inSec < 0 || outSec <= inSec) {
        throw new Error(`items[${idx}] (${clipId}) tier="2_trim" 必须提供合法起止秒 in_sec 与 out_sec（0 <= in_sec < out_sec）。`);
      }
    }
    if (tier === '3_post_fix') {
      const isFlow3B = Boolean(flowPackHint) || /(?:^|\b)(?:3B|Google\s*Flow|Flow\s*局修)(?:\b|$)|局修|局部重绘/iu.test(rawAction);
      if (isFlow3B) {
        if (!flowPackHint) {
          throw new Error(`items[${idx}] (${clipId}) tier="3_post_fix" (3B Flow 局修) 必须填写非空 flow_pack_hint 备料提示。`);
        }
        if (enforceWindows && (repairInSec === null || repairOutSec === null)) {
          throw Error(clipId + ' 3B 局修必须提供 repair_in_sec 和 repair_out_sec 数值');
        }
        if (enforceWindows) checkFlowWindow(clipId, repairInSec, repairOutSec, clipDurationSecMap[clipId]);
        const windowSource = `${flowPackHint} ${summaryText}`;
        const rangeMatch = windowSource.match(/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[—\-–~～至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/iu);
        if (rangeMatch && Number(rangeMatch[2]) <= Number(rangeMatch[1])) {
          throw new Error(`items[${idx}] (${clipId}) tier="3_post_fix" (3B Flow 局修) 文本区间非法：${rangeMatch[1]}s >= ${rangeMatch[2]}s。`);
        }
        const hasValidRange = Boolean(rangeMatch && Number(rangeMatch[2]) > Number(rangeMatch[1]));
        const hasValidPoint = /(?:第\s*|@\s*)(\d+(?:\.\d+)?)\s*(?:s|秒)/iu.test(windowSource);
        const hasExplicitWindow = (repairInSec !== null && repairOutSec !== null)
          || (inSec !== null && outSec !== null)
          || hasValidRange
          || hasValidPoint;
        if (!hasExplicitWindow) {
          throw new Error(`items[${idx}] (${clipId}) tier="3_post_fix" (3B Flow 局修) 必须提供局修区间（repair_in_sec/repair_out_sec 或明确合法秒数范围）。`);
        }
      }
    }
    if (tier === '5_must_reroll') {
      if (!VALID_ROOT_CAUSE_SET.has(rootCause)) {
        throw new Error(
          `items[${idx}] (${clipId}) tier="5_must_reroll" 必须提供合法根因 root_cause（当前 "${rootCause || '空'}"，允许枚举：${VALID_MEDIA_AUDIT_ROOT_CAUSES.join('/')}）。`,
        );
      }
      if (!rawAction) {
        throw new Error(`items[${idx}] (${clipId}) tier="5_must_reroll" 必须写明实际需重做的范围与处置 action。`);
      }
    }

    return {
      clip_id: clipId,
      tier,
      severity: String(it?.severity || meta.severity).trim(),
      summary: summaryText,
      in_sec: inSec,
      out_sec: outSec,
      repair_in_sec: repairInSec,
      repair_out_sec: repairOutSec,
      ...repairDecision(it, clipId, tier, flowPackHint, clipDurationSecMap?.[clipId]),
      ...reviewEvidence(it, clipId, clipDurationSecMap?.[clipId]),
      ...reviewHandoff(it, clipId),
      root_cause: rootCause,
      action: rawAction || meta.route,
      flow_pack_hint: flowPackHint,
      checks: it?.checks && typeof it.checks === 'object' ? it.checks : {},
    };
  });

  if (Array.isArray(expectedClipIds) && expectedClipIds.length > 0) {
    const expectedSet = new Set(expectedClipIds.map(s => String(s ?? '').trim()).filter(Boolean));
    const missingClips = [...expectedSet].filter(cid => !seenClipIds.has(cid));
    const unexpectedClips = [...seenClipIds].filter(cid => !expectedSet.has(cid));
    if (missingClips.length > 0 || unexpectedClips.length > 0) {
      const parts = [];
      if (missingClips.length) parts.push('漏审条目：' + missingClips.join('、'));
      if (unexpectedClips.length) parts.push('未知条目：' + unexpectedClips.join('、'));
      throw new Error('看片回执与送审清单条目不一致（' + parts.join('；') + '）。');
    }
  }

  if (!inspectedCapabilities || typeof inspectedCapabilities !== 'object' || Array.isArray(inspectedCapabilities)
    || !validMissingAudio(inspectedCapabilities.missingAudioClips)) {
    throw Error('看片回执越权拦截：无效的审片能力声明');
  }
  if (requireChecks && inspectedCapabilities.finalSignoffEligible === true) {
    throw Error('看片回执越权拦截：初筛不能自授终审签收资格');
  }
  {
    const sentVideo = hasContinuousVideo(inspectedCapabilities);
    const sentAudio = requireChecks ? hasFullAudio(inspectedCapabilities) : inspectedCapabilities.sentAudioStream === true;
    const canLip = inspectedCapabilities.canVerifyLipSyncAndVoiceover === true && sentVideo && sentAudio;
    const canBridge = inspectedCapabilities.canVerifySilenceDropAndAudioBridge === true && sentVideo && sentAudio;
    const missingAudioSet = new Set((inspectedCapabilities.missingAudioClips || []).map(s => s.trim()));
    if ((!canLip || !canBridge || items.some(it => missingAudioSet.has(it.clip_id))) && verdict === 'PASS') {
      throw new Error(
        `看片回执越权签发拦截：当前送审包能力为 ${inspectedCapabilities.reviewStage || 'static_or_muted'}（连续视频=${sentVideo}，完整音轨=${sentAudio}），仅允许初筛待复核（最高 verdict="PROVISIONAL"），严禁签发 PASS。`,
      );
    }
    for (const it of items) {
      const clipAudioMissing = missingAudioSet.has(it.clip_id);
      if (!canLip || !canBridge || clipAudioMissing) {
        for (const [ck, cv] of Object.entries(it.checks || {})) {
          if (!AUDIO_LIP_CHECK_KEY_RE.test(ck)) continue;
          const valToTest = checkValue(cv, requireChecks ? ck : '', it.clip_id);
          const claimedPass = valToTest === true || CHECK_CLAIMED_PASS_RE.test(String(valToTest ?? '').trim());
          if (claimedPass || (requireChecks && ck === 'lip_sync_os' && String(valToTest ?? '').trim()
            && !UNVERIFIED_VALUES.includes(String(valToTest).trim().toLowerCase()))) {
            throw new Error(
              `看片回执能力越权拦截：片段 "${it.clip_id}" 未投喂连续视频或有效音轨，严禁将 ${ck} 签为 "${typeof cv === 'object' ? JSON.stringify(cv) : cv}"（仅可标 warn / na / unverified）。`,
            );
          }
        }
      }
    }
  }

  if (verdict === 'PASS') {
    const nonPass = items.filter(it => {
      const meta = SIX_TIER_META[it.tier];
      const itemIsBlocker = /^blocker$/iu.test(String(it.severity || '').trim());
      const requiresFlowRepair = it.tier === '3_post_fix' && Boolean(it.flow_pack_hint);
      return !meta?.zeroCost || meta?.severity === 'Blocker' || itemIsBlocker || requiresFlowRepair || it.tier === '6_edit_recover';
    });
    if (nonPass.length > 0) {
      throw new Error(
        `看片回执 verdict="PASS" 与返修/阻断条目冲突：${nonPass.map(it => `${it.clip_id}(${it.tier}/${it.severity})`).join('、')}。`,
      );
    }
  }

  if (requireChecks) {
    for (const item of items) {
      const directPass = verdict === 'PASS' && item.tier === '1_keep';
      let applicable = false, verified = false;
      const missing = MEDIA_CHECKS.filter(key => {
        const value = checkValue(item.checks?.[key], key, item.clip_id);
        if (directPass && failedCheck(value)) {
          throw Error(item.clip_id + ' 直接采用与失败项冲突：' + key);
        }
        const status = typeof value === 'string' ? value.trim().toLowerCase() : value;
        if (!['na', 'n/a', '不适用'].includes(status)) applicable = true;
        if(status===true || ['pass','passed','ok','true','verified','通过','正常'].includes(status) ||
            (item.tier==='2_trim' && key==='usable_window' && status==='trim')) verified=true;
        if (typeof value !== 'boolean' && (typeof value !== 'string' || !value.trim())) return true;
        if (verdict === 'PASS' && status !== true
          && !['pass', 'passed', 'ok', 'true', 'verified', 'warn', 'na', 'n/a', '通过', '正常', '不适用'].includes(status)
          && !(key === 'usable_window' && status === 'trim' && item.tier === '2_trim')) {
          throw Error(item.clip_id + ' PASS 下检查项未核或状态无效：' + key);
        }
        return false;
      });
      if (missing.length) throw Error(item.clip_id + ' 看片检查项缺失：' + missing.join('、'));
      if (verdict === 'PASS' && !applicable) throw Error(item.clip_id + ' 检查项全部不适用，不能签 PASS');
      if(verdict==='PASS' && !verified)throw Error(item.clip_id+' 只有警告或未核，不能签 PASS');
      if (directPass) {
        for (const [key, cell] of Object.entries(item.checks)) {
          if (BRIDGE_CHECK_KEY_RE.test(key) && failedCheck(checkValue(cell, key, item.clip_id))) {
            throw Error(item.clip_id + ' 直接采用与失败项冲突：' + key);
          }
        }
      }
    }
  }

  return {
    verdict,
    baseVersion: declaredBaseVer || null,
    baseSha256: declaredBaseSha || null,
    materialSha256:parsed?.material_sha256 || null,
    firstLook:typeof parsed?.first_look==='string'?parsed.first_look.trim():'',
    summary: String(parsed?.summary || '').trim(),
    items,
  };
}

function checkFlowWindow(clipId, start, end, duration) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw Error(clipId + ' Flow 局修区间非法');
  }
  if (end > duration) throw Error(clipId + ' Flow 局修区间超过画面时长 ' + duration + 's');
  if (end - start > 15 + 1e-9) throw Error(clipId + ' Flow 局修区间超过 15 秒，需拆段后备料');
}

function padShortRepair(start, end, duration) {
  if (end - start >= 3 - 1e-9 || duration < 3) return [start, end];
  const left = Math.min(start, duration - 3);
  return [left, left + 3];
}

function repairWindowLabel(item, duration) {
  const { repair_in_sec: start, repair_out_sec: end, tier } = item;
  const decision = (item.b_track_failure_streak != null ? ' | B 轨同镜连败 ' + item.b_track_failure_streak + ' 次' : '')
    + (item.reroll_scope ? ' | ' + REROLL_SCOPE[item.reroll_scope] : '')
    + (item.flow_round ? ' | Flow 第 ' + item.flow_round + ' 轮' : '');
  if (start == null || end == null) {
    if (tier === '1_keep' || tier === '2_trim') return decision;
    return decision + ' | 待补返修窗（repair_in_sec / repair_out_sec，精确到 0.1s）';
  }
  const label = decision + ' | 返修窗 ' + start + 's–' + end + 's';
  if (!rerollTier(tier) || !longClip(duration) || (start === 0 && end === duration)) return label;
  if (end - start > 5 + 1e-9) return label + '（超过 5 秒，待确认拆段）';
  const [left, right] = padShortRepair(start, end, duration);
  return label + ' | 局部补拍候选 ' + Number(left.toFixed(3)) + 's–' + Number(right.toFixed(3)) + 's';
}

// 从原片裁切窗两端取原尺寸参考图。只收本次管道输出，避免旧目录里的同名图冒充成功。
function flowReferences(bins, source, dir, start, end, fps) {
  const offset = Math.max(0, end - start - 1.5 / (fps || 24));
  return ['reference_start.jpg', 'reference_end.jpg'].map((file, i) => {
    // 从同一窗起点解码，尾图明确跳过第 0 帧。静镜允许图像字节相同。
    const select = i ? ['-vf', "select='gt(n,0)*gte(t," + offset.toFixed(3) + ")'"] : [];
    const frame = spawnSync(bins.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-ss', start.toFixed(3), '-to', end.toFixed(3), '-i', source,
      '-map', '0:v:0', ...select, '-frames:v', '1', '-q:v', '2', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], { env: bins.env, stdio: 'pipe', windowsHide: true, timeout: 45000, maxBuffer: 32 * 1024 * 1024 });
    if (frame.error) throw frame.error;
    const bytes = frame.stdout;
    if (frame.status !== 0 || !bytes?.length) {
      throw Error('Flow 参考图抽帧失败，返修窗内需两个独立采样点。' + String(frame.stderr || '').slice(0, 240));
    }
    fs.writeFileSync(安全输出路径(null, path.join(dir, file)), bytes, { flag:'wx' });
    return { file, atSec: Number((start + (i ? offset : 0)).toFixed(3)), sha256: SHA(bytes) };
  });
}

/** 局修包包含裁片、原片参考图、双语提示和来源清单。 */
export function prepareFlowFixPack({ item, srcVideoAbs, flowRootDir, bins, usedSegDirs = null, expectedSourceSha256 }) {
  if (!item || !srcVideoAbs || !fs.existsSync(srcVideoAbs)) return null;
  const rawClip = String(item.clip_id || 'clip');
  const sourceSha256 = 文件摘要(srcVideoAbs).sha256;
  if (expectedSourceSha256 !== undefined && sourceSha256 !== String(expectedSourceSha256).toLowerCase()) {
    throw Error(rawClip + ' Flow 备料前源片指纹漂移');
  }
  const vInfo = probeVideoStreamInfo(bins.ffprobe, srcVideoAbs, bins.env, { strictVideoDuration: true });
  const totalDur = vInfo.videoDurationSec;
  if (!(vInfo.width > 0 && vInfo.height > 0 && totalDur > 0)) throw Error('局修源片没有可核实的画面时长');
  if (item.repair_in_sec != null || item.repair_out_sec != null) {
    checkFlowWindow(rawClip, item.repair_in_sec, item.repair_out_sec, totalDur);
  }
  const extSlug = path.extname(rawClip).replace(/^\./u, '').replace(/[^\w-]+/gu, '').toLowerCase();
  const baseSeg = rawClip.replace(/\.[^.]+$/u, '').replace(/[^\w\u4e00-\u9fa5-]+/gu, '_') || 'clip';
  let safeSeg = baseSeg;
  if (usedSegDirs) {
    if (usedSegDirs.has(safeSeg.toLowerCase())) {
      safeSeg = extSlug ? `${baseSeg}_${extSlug}` : `${baseSeg}_2`;
      let seq = 2;
      while (usedSegDirs.has(safeSeg.toLowerCase())) {
        safeSeg = `${baseSeg}_${extSlug || 'dup'}_${++seq}`;
      }
    }
    usedSegDirs.add(safeSeg.toLowerCase());
  }
  const root = 安全输出路径(null, path.resolve(flowRootDir));
  fs.mkdirSync(root, { recursive: true });
  const segDir = fs.mkdtempSync(本地路径(root, safeSeg + '-'));

  let explicitIn = Number.isFinite(item.repair_in_sec) ? item.repair_in_sec : null;
  let explicitOut = Number.isFinite(item.repair_out_sec) ? item.repair_out_sec : null;
  if (explicitIn === null && explicitOut === null) {
    const hintText = `${item.flow_pack_hint || ''} ${item.summary || ''}`;
    const rangeM = hintText.match(/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[—\-–~～至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/iu);
    if (rangeM && Number(rangeM[2]) > Number(rangeM[1])) {
      explicitIn = Number(rangeM[1]);
      explicitOut = Number(rangeM[2]);
    } else {
      const ptM = hintText.match(/(?:第\s*|@\s*)(\d+(?:\.\d+)?)\s*(?:s|秒)/iu);
      if (ptM && Number.isFinite(Number(ptM[1]))) {
        const center = Number(ptM[1]);
        explicitIn = Math.max(0, center - 3);
        explicitOut = Math.min(totalDur, center + 3);
      }
    }
  }
  const rawIn = explicitIn !== null ? explicitIn : item.in_sec;
  const rawOut = explicitOut !== null ? explicitOut : item.out_sec;
  let startSec = Number.isFinite(rawIn)
    ? Math.min(Math.max(0, rawIn), Math.max(0, totalDur - 0.5))
    : 0;
  let endSec = Number.isFinite(rawOut) && rawOut > startSec
    ? Math.min(totalDur, rawOut)
    : Math.min(totalDur, startSec + 15);
  // 旧回执没有明确返修窗时，仍按可用段截取最多 15 秒。
  if (endSec - startSec > 15) endSec = startSec + 15;
  [startSec, endSec] = padShortRepair(startSec, endSec, totalDur);
  if (!(endSec > startSec + 0.1)) {
    startSec = 0;
    endSec = totalDur;
  }
  const trimmedDur = Number((endSec - startSec).toFixed(3));
  const references = flowReferences(bins, srcVideoAbs, segDir, startSec, endSec, vInfo.fps);
  const clipOutAbs = 安全输出路径(null, path.join(segDir, 'source_clip.mp4'));
  execFileSync(
    bins.ffmpeg,
    [
      '-n', '-hide_banner', '-loglevel', 'error',
      '-ss', startSec.toFixed(3), '-to', endSec.toFixed(3),
      '-i', srcVideoAbs,
      '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
      clipOutAbs,
    ],
    { encoding: 'utf8', env: bins.env, windowsHide: true, timeout: 45000 },
  );

  const hint = item.flow_pack_hint || item.action || item.summary || 'Fix localized visual defect while preserving camera motion and character identity.';
  const promptTxt = [
    `# Google Flow Local Repair Pack — ${item.clip_id}`,
    `# Source Master Window: ${startSec.toFixed(2)}s - ${endSec.toFixed(2)}s`,
    `# Trimmed source_clip.mp4 Relative Window: 0.00s - ${trimmedDur.toFixed(2)}s (duration ${trimmedDur.toFixed(2)}s)`,
    '',
    '## 中文局修指令',
    `- 目标问题：${item.summary || '局部画面穿帮/细节瑕疵'}`,
    `- 局部改动要求：${hint}`,
    '- 严禁改动：保持原镜头构图、运镜节奏、人物面容/服装与前后帧光影色调完全一致，不重排动作。',
    '',
    '## English Prompt (Paste into Google Flow / Veo Local Edit)',
    `Keep exact camera motion, lighting, color palette, and character identity unchanged. Apply only this targeted local fix within 0.00s-${trimmedDur.toFixed(2)}s of source_clip.mp4: ${hint}. Seamless temporal consistency across all frames.`,
    '',
  ].join('\n');
  if (文件摘要(srcVideoAbs).sha256 !== sourceSha256) throw Error(rawClip + ' Flow 备料期间源片指纹漂移');
  const promptPath = 安全输出路径(null, path.join(segDir, 'PROMPT.txt'));
  fs.writeFileSync(promptPath, promptTxt, {flag:'wx'});
  fs.writeFileSync(
    安全输出路径(null, path.join(segDir, 'manifest.json')),
    JSON.stringify({
      clipId: item.clip_id,
      sourceVideo: srcVideoAbs,
      sourceSha256,
      references,
      trimmedClip: clipOutAbs,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      summary: item.summary,
      flowPackHint: hint,
    }, null, 2) + '\n',
    {flag:'wx'},
  );
  return { clipId: item.clip_id, dir: segDir, trimmedClip: clipOutAbs, promptPath };
}

/**
 * 读取网页端看片回执，按送审清单核验条目与底稿版本后生成结构化《六档返修交接单.md》（支持自动备料 Google Flow flow_pack）。
 */
export function 解析看片回执(ctx, r = {}) {
  const receiptAbs = resolveInputPath(ctx.dir, r.回执, '回执');
  const raw = fs.readFileSync(receiptAbs, 'utf8');

  let manifest = null;
  if (r.清单) {
    const manifestAbs = resolveInputPath(ctx.dir, r.清单, '清单');
    manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8').replace(/^\uFEFF/u, ''));
  } else {
    const autoManifestAbs = path.join(path.dirname(receiptAbs), '03_附件发送清单.json');
    if (fs.existsSync(autoManifestAbs)) {
      manifest = JSON.parse(fs.readFileSync(autoManifestAbs, 'utf8').replace(/^\uFEFF/u, ''));
    }
  }

  let expectedClipIds = null;
  if (r.期望片段) {
    expectedClipIds = String(r.期望片段).split(/[,，;；]+/u).map(s => s.trim()).filter(Boolean);
  } else if (manifest && Array.isArray(manifest.batches) && manifest.batches.length > 0) {
    const batchMatch = path.basename(receiptAbs).match(/batch[\s_-]*(\d+)/iu);
    if (batchMatch) {
      const hitBatch = manifest.batches.find(b => Number(b.batch) === Number(batchMatch[1]));
      if (!hitBatch || !Array.isArray(hitBatch.clips)) {
        throw new Error(`看片回执批号 batch${batchMatch[1]} 不在送审清单批次中（可用批次：${manifest.batches.map(b => b.batch).join('、')}）。`);
      }
      expectedClipIds = hitBatch.clips;
    } else if (manifest.batches.length === 1 && Array.isArray(manifest.batches[0].clips)) {
      expectedClipIds = manifest.batches[0].clips;
    } else {
      const allBatchClips = manifest.batches.flatMap(b => (Array.isArray(b.clips) ? b.clips : []));
      if (allBatchClips.length > 0) expectedClipIds = allBatchClips;
    }
  }

  const strict = manifest != null && Object.hasOwn(manifest, 'requiredChecks');
  if (manifest?.scopeVersion>=2 && !strict) throw Error('现役清单缺 requiredChecks');
  if (manifest?.projectId && manifest.projectId!==ctx.id)throw Error('送审清单与当前项目不符');
  if (r.备审片证据 !== undefined && typeof r.备审片证据 !== 'boolean') throw Error('备审片证据须为布尔值');
  const prepareEvidence = r.备审片证据 === true;
  if (prepareEvidence && (!r.清单 || !strict || !manifest.clipDurationSecMap || !manifest.clipPathMap)) {
    throw Error('备审片证据必须显式指定含原片路径、时长及指纹的现役 --清单');
  }
  if (prepareEvidence && manifest.projectId !== undefined && manifest.projectId !== ctx.id) {
    throw Error('备审片证据清单与当前项目不符');
  }
  if (strict) {
    const keys = manifest.requiredChecks;
    if (!Array.isArray(keys) || keys.length !== MEDIA_CHECKS.length || !MEDIA_CHECKS.every(key => keys.includes(key))) {
      throw Error('送审清单 requiredChecks 与现役检查项不一致');
    }
    if (typeof manifest.baseSha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(manifest.baseSha256)
      || (r.底稿哈希 != null && String(r.底稿哈希).trim().toLowerCase() !== manifest.baseSha256.toLowerCase())) throw Error('送审清单底稿指纹缺失或不匹配');
    if (manifest.baseVersion != null && r.底稿版本 != null && r.底稿版本 !== manifest.baseVersion) throw Error('送审清单底稿版本不匹配');
    if (Object.hasOwn(manifest, 'clipDurationSecMap') && (!manifest.clipDurationSecMap
      || typeof manifest.clipDurationSecMap !== 'object' || Array.isArray(manifest.clipDurationSecMap))) throw Error('送审清单画面时长映射无效');
  }
  const expectedBaseVersion = r.底稿版本 ?? manifest?.baseVersion ?? null;
  const expectedBaseSha256 = r.底稿哈希 ?? manifest?.baseSha256 ?? null;
  const parsed = parseMediaAuditReply(raw, {
    expectedClipIds,
    expectedBaseVersion,
    expectedBaseSha256,
    inspectedCapabilities: manifest?.inspectedCapabilities ?? {},
    requireChecks: strict,
    clipDurationSecMap: manifest?.clipDurationSecMap ?? null,
  });

  // 无论是否走 Flow 备料，只要送审清单登记了 clipSha256Map，普通回读一律逐条复核本机源片哈希，拦截偷换/覆盖片源
  const videoDirAbs = r.视频 ? resolveInputPath(ctx.dir, r.视频, '视频') : null;
  const resolvedClipPaths = new Map();
  const resolveLocalClipAbs = (clipId) => {
    let srcAbs = manifest?.clipPathMap?.[clipId] || null;
    if (prepareEvidence) {
      if (typeof srcAbs !== 'string' || !path.isAbsolute(srcAbs) || path.basename(srcAbs) !== clipId ||
        !VIDEO_EXT_RE.test(clipId) || 解析项目输入路径(ctx.dir, srcAbs) !== srcAbs) {
        throw Error('仅可从清单已核原片备证');
      }
      return srcAbs;
    }
    if ((!srcAbs || !fs.existsSync(srcAbs)) && videoDirAbs) {
      if (fs.statSync(videoDirAbs).isDirectory()) {
        if (path.isAbsolute(clipId) || /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(clipId)) {
          throw new Error(`看片回执 clip_id 含非法越界路径，拒绝读取目录外视频：${clipId}`);
        }
        const cand = 本地路径(videoDirAbs, clipId);
        if (fs.existsSync(cand)) srcAbs = cand;
      } else if (fs.existsSync(videoDirAbs)) {
        if (parsed.items.length === 1 || path.basename(videoDirAbs) === clipId) {
          srcAbs = videoDirAbs;
        }
      }
    }
    return srcAbs;
  };
  if (!parsed.skipped && manifest) {
    for (const it of parsed.items) {
      const expectedClipSha = manifest.clipSha256Map?.[it.clip_id];
      if (typeof expectedClipSha !== 'string' || !/^[a-f0-9]{64}$/iu.test(expectedClipSha)) {
        throw Error('送审清单的源片指纹不完整：' + it.clip_id);
      }
      const srcAbs = resolveLocalClipAbs(it.clip_id);
      if (!srcAbs || !fs.existsSync(srcAbs)) {
        throw new Error(`看片回执源片核验拦截：找不到送审清单登记的本地源片 "${it.clip_id}"，无法复核 SHA-256 指纹。`);
      }
      const actualSha = 文件摘要(srcAbs).sha256;
      if (!matchesSha256Prefix(expectedClipSha, actualSha)) {
        throw new Error(
          `看片回执源片指纹漂移拦截：片段 "${it.clip_id}" 本地源视频已被覆盖变动（送审 sha256=${expectedClipSha.slice(0, 12)} != 当前=${actualSha.slice(0, 12)}），请先重新导出看片包核对。`,
        );
      }
      resolvedClipPaths.set(it.clip_id, srcAbs);
    }
  }

  const matchedBatch=manifest?.batches?.filter?.(b=>b && b.materialSha256 && b.materialSha256===parsed.materialSha256) ?? [];
  let scope=null;
  if (manifest?.scopeVersion===3 && !parsed.skipped) {
    if (matchedBatch.length!==1)throw Error('回执未绑定本批材料 material_sha256，不能靠文件名或片段列表认批次');
    const b=matchedBatch[0],roster=new Set(parsed.items.map(it=>it.clip_id));
    const read=file=>fs.readFileSync(resolveInputPath(ctx.dir,file,'初筛材料'),'utf8');
    const commonFiles=[manifest.storyboardFile,manifest.metricsFile].filter(Boolean);
    if (!Array.isArray(b.clips) || b.clips.length!==roster.size || new Set(b.clips).size!==roster.size ||
        !b.clips.every(k=>roster.has(k)) || parsed.baseSha256!==manifest.baseSha256 ||
        !Array.isArray(b.media) || b.media.some(f=>!b.files?.includes(f)) ||
        b.clips.some(id=>manifest.clipPathMap?.[id]!==resolvedClipPaths.get(id) || !(manifest.clipDurationSecMap?.[id]>0)) ||
        JSON.stringify([...commonFiles,...b.media])!==JSON.stringify(b.files) ||
        mediaScopeDigest(ctx.dir,manifest.baseSha256,b.batch,b.clips,b.kind,b.media,manifest.inspectedCapabilities,
          {...manifest,commonFiles})!==parsed.materialSha256 ||
        read(b.compareFile)!==compareMedia(parsed.materialSha256,read(manifest.promptFile)) ||
        read(b.firstFile)!==JSON.stringify(firstMedia(b.kind,parsed.materialSha256,b.media),null,2)+'\n')
      throw Error('本批送审附件、能力或片段发生变化，须回到实际审看材料');
    if (b.kind==='static' && hasContinuousVideo(manifest.inspectedCapabilities)) throw Error('静帧包不能声明已看动态');
    if (b.firstReceipt && fs.existsSync(b.firstReceipt) && readFirstLook(read(b.firstReceipt), b.materialSha256) !== parsed.firstLook)
      throw Error('对稿回执 first_look 与本批独立首看原话不符');
    scope=b.kind;
  }
  const handovers=parsed.items.map(it=>{
    const missing=[];
    if(!scope) missing.push('材料未绑定');
    else if(scope!=='original')missing.push(scope==='proxy'?'代理片待核原片':'静帧待核动态和声音');
    if(!observation(parsed.firstLook))missing.push('首看未核');
    if(parsed.verdict!=='PASS' || !['1_keep','2_trim'].includes(it.tier)) missing.push('处置待复查');
    missing.push(...handoffNotes(it).warnings);
    return {片段:it.clip_id,源片摘要:manifest?.clipSha256Map?.[it.clip_id] || null,材料:scope || 'unbound',
      可作剪辑候选:!missing.length,待核:missing};
  });
  const evidence = evidenceHandoff(ctx, parsed.items, manifest, resolvedClipPaths, prepareEvidence);
  const tierCounts = Object.fromEntries(Object.keys(SIX_TIER_META).map(k => [k, 0]));
  let zeroCostCount = 0;
  let flowFixCount = 0;
  let rerollOrReviewCount = 0;
  for (const item of parsed.items) {
    tierCounts[item.tier] += 1;
    const isBlockerNonEdit = item.tier !== '6_edit_recover' && /^blocker$/iu.test(String(item.severity || '').trim());
    const isFlowFix = item.tier === '3_post_fix' && Boolean(item.flow_pack_hint);
    const isRealZeroCost = SIX_TIER_META[item.tier].zeroCost && !isFlowFix && !isBlockerNonEdit;
    if (isRealZeroCost) zeroCostCount += 1;
    else if (isFlowFix && !isBlockerNonEdit) flowFixCount += 1;
    else rerollOrReviewCount += 1;
  }

  const skippedClips = parsed.skipped ? (parsed.blockedInfo?.clipIds || []) : [];
  const lines = [
    `# ${ctx.id} 网页端看片初筛·六档返修交接单`,
    '',
    `- **来源回执**：\`${path.relative(ctx.dir, receiptAbs).replace(/\\/g, '/')}\``,
    `- **全局门禁结论**：\`${parsed.verdict}\``,
    `- **摘要诊断**：${parsed.summary || '（无）'}`,
    `- **条目统计**：共 ${parsed.items.length} 条｜**0 积分消化 ${zeroCostCount} 条**${flowFixCount ? `｜**Flow 局修 ${flowFixCount} 条**` : ''}｜**需拍板或重抽 ${rerollOrReviewCount} 条**${skippedClips.length ? `｜**安全拦截跳过转本地 ${skippedClips.length} 条**` : ''}`,
    '',
    '> 初筛只决定保留与复查。入剪看实际原声和出入点，终审另核签发材料。',
    ...handovers.filter(h=>h.待核.length).map(h=>'- '+h.片段+' 待核 '+h.待核.join('、')),
    '',
  ];

  if (parsed.skipped) {
    const b = parsed.blockedInfo || {};
    lines.push(`## 五、网页端安全拦截跳过，转本地多模态初筛（${skippedClips.length}）`, '');
    for (const cid of skippedClips) {
      lines.push(`- **[\`${cid}\`]** \`manual_check_safety_blocked\` (${b.code || 'SAFETY_BLOCKED'}) — ${b.reason || '经断链重试仍被网页端安全分类器拦截'} → **处置**：改走本地多模态模型初筛或混入同场 2–3 条常规镜头重排。`);
    }
    if (b.blockedLogPath) {
      lines.push('', `- **本地拦截日志**：\`${b.blockedLogPath}\``);
    }
    lines.push('');
  } else {
    const groups = [
      { title: '一、0 积分保留与 OpenFilm 裁切/剪辑追回', tiers: ['1_keep', '2_trim', '6_edit_recover'] },
      { title: '二、后期修补（区分 3A 零积分 OpenFilm 本地修 vs 3B 消耗订阅积分的 Google Flow 局修）', tiers: ['3_post_fix'] },
      { title: '三、建议省钱（可豁免或切镜遮挡，重拍前请拍板）', tiers: ['4_optional_reroll'] },
      { title: '四、必须补（先改分镜或参考图，重拍前请拍板）', tiers: ['5_must_reroll'] },
    ];

    if (manifest?.inspectedCapabilities?.boundaryNotice) {
      lines.push(`> **审片输入能力上限声明**：${manifest.inspectedCapabilities.boundaryNotice}`, '');
    }

    for (const g of groups) {
      const matched = parsed.items.filter(it => g.tiers.includes(it.tier));
      lines.push(`## ${g.title}（${matched.length}）`, '');
      if (!matched.length) {
        lines.push('无。', '');
        continue;
      }
      for (const it of matched) {
        const meta = SIX_TIER_META[it.tier];
        const win = (it.in_sec !== null || it.out_sec !== null)
          ? ` | 可用窗口: ${it.in_sec ?? 0}s–${it.out_sec ?? '尾'}s`
          : '';
        const cause = it.root_cause ? ` | 根因: \`${it.root_cause}\`` : '';
        const usesFlowCredits = it.tier === '3_post_fix' && Boolean(it.flow_pack_hint);
        const costTag = usesFlowCredits
          ? ' | 成本: `消耗 Google Flow 订阅积分 (3B)`'
          : (meta.zeroCost ? ' | 成本: `0 付费积分`' : ' | 成本: `消耗视频生成积分`');
        const flow = it.flow_pack_hint ? ` | Flow局修: ${it.flow_pack_hint}` : '';
        const repair = repairWindowLabel(it, manifest?.clipDurationSecMap?.[it.clip_id]);
        lines.push(`- **[\`${it.clip_id}\`]** \`${meta.label}\` (${it.severity})${costTag}${win}${repair}${cause} — ${it.summary} → **处置**：${it.action}${flow}`);
        const { plan, warnings } = handoffNotes(it);
        if (it.repairReview) {
          lines.push('  - 先剪救，未授权消费。' + (it.repairReview.pending.join('。') || it.repairReview.remaining));
        }
        if (plan) lines.push('  - 交接计划（待核）：' + plan);
        for (const note of warnings) lines.push('  - ' + note);
      }
      lines.push('');
    }
  }

  if (evidence.points.length) {
    lines.push('## 本地复核定位（初筛结论不代表已观看、复听或终审签收）', '');
    for (const { clipId, point, status, missing, reason } of evidence.points) {
      const at = [point.at_sec && point.at_sec + 's', point.script_line && '剧本第' + point.script_line + '行'].filter(Boolean);
      lines.push('- ' + [clipId, point.kind, ...at, status, missing, reason].filter(Boolean).join(' ｜ '));
    }
    if (evidence.file) lines.push('', '本地复核清单 ' + evidence.file);
    else if (evidence.points.some(p => p.missing)) lines.push('', '需本地抽取时显式指定 --清单 并加 --备审片证据。');
    lines.push('');
  }
  const markdown = lines.join('\n');
  let outRel = null;
  let outAbs = null;
  if (r.输出) {
    outAbs = 安全输出路径(ctx.dir, r.输出);
    写入派生文稿(outAbs, markdown);
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  // 只有显式要备料时才处理可追源的 3B。回执文本本身不触发写入。
  const flowPacks = [],flowPending=[];
  const shouldPrepFlow = r.备料Flow===true;
  if (shouldPrepFlow && !parsed.skipped) {
    const bins = resolveMediaBinaries();
    const rawFlowRoot = outAbs
      ? path.join(path.dirname(outAbs), 'exports', 'flow_pack')
      : path.join(path.dirname(receiptAbs), 'exports', 'flow_pack');
    const flowRootDir = 安全输出路径(ctx.dir, rawFlowRoot);
    const usedSegDirs = new Set();
    for (const it of parsed.items) {
      if (it.tier !== '3_post_fix' || !it.flow_pack_hint) continue;
      const waiting=[...(it.repairReview?.pending??['未核 OpenFilm']),...handoffNotes(it).warnings];
      if (!scope || !resolvedClipPaths.has(it.clip_id)) waiting.push('缺本批原片绑定');
      if (waiting.length) {
        flowPending.push({片段:it.clip_id,待核:waiting});
        continue;
      }
      const srcAbs = resolvedClipPaths.get(it.clip_id) || resolveLocalClipAbs(it.clip_id);
      if (srcAbs && fs.existsSync(srcAbs)) {
        const built = prepareFlowFixPack({ item: it, srcVideoAbs: srcAbs, flowRootDir, bins, usedSegDirs,
          expectedSourceSha256: manifest?.clipSha256Map?.[it.clip_id] });
        if (built) {
          flowPacks.push({
            clipId: built.clipId,
            dir: path.relative(ctx.dir, built.dir).replace(/\\/g, '/'),
            trimmedClip: path.relative(ctx.dir, built.trimmedClip).replace(/\\/g, '/'),
            promptPath: path.relative(ctx.dir, built.promptPath).replace(/\\/g, '/'),
          });
        }
      }
    }
  }

  const batchCovered = Boolean(expectedClipIds && expectedClipIds.length > 0 && !parsed.skipped);
  const received = new Set(parsed.items.map(it => it.clip_id));
  const sameRoster = ids => Array.isArray(ids) && ids.length === received.size
    && new Set(ids).size === ids.length && ids.every(id => received.has(id));
  const fullEpisodeCovered = strict && batchCovered && sameRoster(manifest?.timelineOrder)
    && typeof manifest.inspectedCapabilities?.sentContinuousVideo === 'boolean'
    && typeof manifest.inspectedCapabilities?.sentAudioStream === 'boolean'
    && manifest.clipDurationSecMap != null
    && (manifest.localDivertedClips === undefined
      || (Array.isArray(manifest.localDivertedClips) && !manifest.localDivertedClips.length))
    && [manifest.clipPathMap, manifest.clipSha256Map, manifest.clipDurationSecMap].every(map => map === undefined
      || (map !== null && typeof map === 'object' && !Array.isArray(map) && sameRoster(Object.keys(map))))
    && (manifest.batches === undefined || (Array.isArray(manifest.batches)
      && manifest.batches.every(b => Array.isArray(b?.clips) && b.clips.length)
      && sameRoster([...new Set(manifest.batches.flatMap(b => b.clips))])));

  return {
    状态: 'ok',
    安全拦截: Boolean(parsed.skipped),
    项目编号: ctx.id,
    全局结论: parsed.verdict, 初筛材料:scope || 'unbound', 按条交接:handovers,
    已核本批材料:!!scope, 终审签收:false,
    ...(evidence.points.length ? { 本地复核: evidence } : {}),
    审片能力边界: manifest?.inspectedCapabilities || null,
    完整覆盖核验: batchCovered,
    全集完整覆盖: fullEpisodeCovered,
    总条数: parsed.items.length,
    零积分消化数: zeroCostCount,
    Flow局修积分消化数: flowFixCount,
    需拍板或重抽数: rerollOrReviewCount,
    遇阻跳过数: skippedClips.length,
    分档统计: tierCounts,
    Flow备料数: flowPacks.length, Flow待核:flowPending,
    Flow备料明细: flowPacks,
    输出文件: outRel,
    交接单预览: markdown,
  };
}
