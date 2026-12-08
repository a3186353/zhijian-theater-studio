import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 本地路径, 解析项目输入路径, 读取项目同步规则 } from './存储.mjs';
import { inspectToonflowNodeLifecycle, isOiioiiActiveTaskStatus, isOiioiiRetiredStatus } from './分集派生与核验.mjs';
import { 解析主源设定文件列表 } from './编剧备稿.mjs';
import {
  arabicNumberToChineseReading,
  classifyScreenplayDanmakuQuoteLine,
  countPureSpokenChars,
  normalizeLF,
  parseDialogueLine,
  parseScreenplayMarkdown,
  PUNCT_AND_SPACE_RE,
  resolveCanonicalSceneTarget,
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
  findFragmentSecondRanges,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  sha256Text,
  stripDialogueQuotes,
  validateModelResolution,
  wavDurationSeconds,
} from './verify_all_sync.mjs';
import { extractSegFromLabel, orderIncomingEdges, resolveSourceOutput } from './build_oiioii_workspace.mjs';
import { probeAudioDurationSeconds } from './同步检查.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 扫描镜头导演信号 } from './镜头正文.mjs';
import {
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';
import {
  containsFutureChapterRef,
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
  '这是本集漫剧的视频分镜提示词草稿，请使用漫剧分镜质检助手帮我核查优化：重点检查 20 秒双端分工、说话语速窗口、参考素材槽位、画面构图留白与表述纯净度，并按约定格式输出可回填的 <<<SHOT_PATCH>>> 修订块。';

export const SCRIPT_ENGINEERING_LEAK_RE =
  /(?:(?:焦距|焦段|等效|镜头|切至?|推至?|拉至?)\s*(?:14|16|18|24|28|35|50|65|85|105|135)\s*mm\b(?![\s　]*(?:螺|钢|铁|管|绳|板|钉|扳手|口径|机炮|炮|弹|刃|刀))|\b(?:14|16|18|24|28|35|50|65|85|105|135)\s*mm\s*(?:镜头|焦段|焦距|广角|定焦|长焦|微距|(?:大|极|中|超)?(?:特写|远景|全景|中景|近景)|缓推|急推|跟拍|环绕|固定|切))|\b(?:EP\d+-(?:SEG|NEW|SUP|S)\d+[A-Z]{0,2}|SC\d{2,}|SEG\d{2,}|MEDIA-\d+|UI_M\d+|OpenFilm|BreezeBlue|Magi-?2|Seedance|ov_live_hud|live_hud|loc_badge|sys_bar|track_vo_\w+|timeline\.json|film\.html)\b|@(?:图片|音频|视频)\d+|\{\{\s*ref\s+\d+\s*\}\}|防穿模|衣面洁净如初/iu;

const DEFAULT_FOREIGN_DANMAKU_RE = /\[(?:西方|外网|海外|星旗|海东|北熊|西半岛|南亚)[^\]]*\]|洋腔|塑料中文/u;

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
  /^\s*(?:六角框|字样|大字|按钮|牌匾|图标|光框|面板|标签|字条|功能栏|提示框|徽章|彩框|红点|双条|四字|两字|三字|标牌|光幕|框|声(?:响|轻响|爆响|闷响|脆响)?\b)/u;

const ONOMATOPOEIA_ONLY_RE =
  /^(?:嘀|啪|轰|咔嚓|嗤|咚|嗒|呼|嗷哼|沙沙|咕噜|当啷|滋|嗡|砰|哗啦|噼啪|嘶|哼|咔|嘭|哒|嗖|唰|咚咚|呼呼)+$/u;

const SPOKEN_QUOTE_PREFIX_RE =
  /(?:说|道|问|答|回答|低语|喝|喊|唤|播报|续播|播完|开口|回应|直授|快答|笑唤|欢呼|冷嘲|劝阻|急说|低问|画内开口|画外|贴耳|@音频\d+|\{\{ref\s+\d+\}\}|女声|男声|提示音|语音|嗓音|低声|沉声|轻声|高声|嘶吼|怒吼|咆哮|厉喝|暴喝|自语|吐槽|念道|宣读|播道|开口道|喊道|笑道|叹道|骂道)[^。！？!\n]{0,18}$/iu;

const TIMED_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[—\-–~至]\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))|(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))(?:\s*起)?/giu;

function detectEol(raw) {
  return String(raw ?? '').includes('\r\n') ? '\r\n' : '\n';
}

function restoreEol(lfText, eol) {
  return eol === '\r\n' ? lfText.replace(/\n/g, '\r\n') : lfText;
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
    const h2 = trimmed.match(/^##\s+(.+)$/u);
    if (h2) {
      seenFirstScene = true;
      inKeptFooter = /^集末状态|^原著.*对照|^知识库挑卡/u.test(h2[1]);
      continue;
    }
    if (inKeptFooter) continue;
    if (!seenFirstScene && trimmed.startsWith('>')) {
      rawClauses.push(trimmed.replace(/^>\s*/u, ''));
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

const SCENE_META_RE = /^>\s*\*\*(戏眼|项目专属戏剧锚点|本场戏眼|戏剧锚点|必拍因果(?:链)?)/u;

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
      if (/^##\s+/u.test(trimmed)) {
        seenFirstScene = true;
      } else {
        // 剥离 H1 与第一个场次标题之间的编剧说明引用块及多余分隔线
        if (trimmed.startsWith('>') || /^-{3,}$/u.test(trimmed) || !trimmed) continue;
      }
    }

    const h2 = trimmed.match(/^##\s+(.+)$/u);
    if (h2) {
      if (/^原著.*对照|^知识库挑卡/u.test(h2[1])) {
        inExcludedFooter = true;
        inKeptFooter = false;
        while (out.length && (!out.at(-1).trim() || /^-{3,}$/u.test(out.at(-1).trim()))) {
          out.pop();
        }
        continue;
      }
      if (/^集末状态/u.test(h2[1])) {
        inExcludedFooter = false;
        inKeptFooter = true;
      } else {
        inExcludedFooter = false;
        inKeptFooter = false;
      }
      out.push(rawLine);
      continue;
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
    if (dm.isForeign && dm.pureLen > 10) {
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

function parseLineRangeSpecs(scriptText, explicitSpec) {
  const specs = [];
  if (explicitSpec && String(explicitSpec).trim()) {
    for (const rawPart of String(explicitSpec).trim().split(/[,，;；]+/u)) {
      const part = rawPart.trim();
      if (!part) continue;
      const bareRange = part.match(/^L?(\d+)\s*[—\-–~至]\s*L?(\d+)$/iu);
      if (bareRange) {
        const autoSpecs = parseLineRangeSpecs(scriptText, null);
        if (autoSpecs.length === 1) {
          specs.push({
            chapterNo: autoSpecs[0].chapterNo,
            reqStart: Number(bareRange[1]),
            reqEnd: Number(bareRange[2]),
          });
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

  // 自动从剧本顶部引用块（前 15 行）识别原著章号与行号区间
  const headText = normalizeLF(scriptText).split('\n').slice(0, 15).join('\n');
  const seen = new Set();
  const pushSpec = (chNo, s, e) => {
    const key = `${chNo}:${s ?? '*'}-${e ?? '*'}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ chapterNo: chNo, reqStart: s, reqEnd: e });
  };

  // 模式 1A：Markdown 链接 Ch004.md)（L550–L733） 或 Ch004.md（L550–L733）
  for (const m of headText.matchAll(/Ch0*(\d+)\.md\s*\)?\s*[（(]\s*L?(\d+)\s*[—\-–~至]\s*L?(\d+)\s*[）)]/giu)) {
    pushSpec(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  // 模式 1B：第 4 章 / 第十五章《...》](...)（L550–L733）
  const zhSpecWithLinesRe = new RegExp(
    `第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章(?:\\s*《[^》\\n]+》)?(?:\\]\\([^)\\n]+\\))?\\s*[（(]\\s*L?(\\d+)\\s*[—\\-–~至]\\s*L?(\\d+)\\s*[）)]`,
    'giu',
  );
  for (const m of headText.matchAll(zhSpecWithLinesRe)) {
    const ch = parseZhOrArabicInt(m[1]);
    if (ch !== null) pushSpec(ch, Number(m[2]), Number(m[3]));
  }
  if (specs.length > 0) return specs;

  // 模式 2：纯提及 Ch004.md 或 原著第 4–5 章 / 第十五—十六章
  for (const m of headText.matchAll(/Ch0*(\d+)\.md/giu)) {
    pushSpec(Number(m[1]), null, null);
  }
  if (specs.length > 0) return specs;

  const zhOrigRangeRe = new RegExp(`原著\\s*第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})(?:\\s*[—\\-–~至]\\s*(${ZH_OR_ARABIC_NUM_PATTERN}))?\\s*章`, 'gu');
  for (const m of headText.matchAll(zhOrigRangeRe)) {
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
export function extractOriginalSlices(projectDir, scriptText, explicitLineSpec = null, sanitizationPairs = [], extraReplacements = []) {
  const specs = parseLineRangeSpecs(scriptText, explicitLineSpec);
  const warnings = [];
  if (!specs.length) {
    warnings.push('未能从剧本头部自动识别原著章号/行号，已跳过原著切片（可通过 --行号 显式指定，如 4:550-733,5:734-937）。');
    return { specs: [], slices: [], totalChars: 0, warnings };
  }

  const bodyDir = path.join(projectDir, '制作资料', '原著分章', '正文');
  const slices = [];
  let totalChars = 0;
  let lastMatchedMeta = null;

  for (const sp of specs) {
    const chFileName = `Ch${String(sp.chapterNo).padStart(3, '0')}.md`;
    const chAbs = path.join(bodyDir, chFileName);
    if (!fs.existsSync(chAbs)) {
      warnings.push(`找不到原著分章文件：制作资料/原著分章/正文/${chFileName}（请先运行 接入 导出分章）。`);
      continue;
    }
    const parsed = parseChapterMarkdown(chAbs);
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

function extractRoleVoiceAnchors(projectDir, blindScriptBody, dialogueLines = [], maxCh = Infinity, redactions = {}) {
  const roleSnippetReplacements = redactions?.roleSnippetReplacements || [];
  const hasPrivateSystemTerms = Boolean(redactions?.privateSystemLeakTerms?.length);
  const roleDir = path.join(projectDir, '制作资料', '剧情与设定', '角色');
  const anchors = [];
  const coveredSpeakers = new Set();

  if (fs.existsSync(roleDir)) {
    const files = fs.readdirSync(roleDir).filter(f => f.endsWith('.md')).sort();
    for (const fileName of files) {
      const raw = normalizeLF(fs.readFileSync(path.join(roleDir, fileName), 'utf8'));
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
  const m = base.match(/(?:_|v)(\d+\.\d+\.\d+)$/iu);
  return m ? m[1] : null;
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
  );
  const maxSliceCh = specs.length ? Math.max(...specs.map(s => s.chapterNo)) : Infinity;
  const roleAnchors = extractRoleVoiceAnchors(ctx.dir, blindScriptBody, capacity.dialogueLines, maxSliceCh, redactions);

  const avgRateStr = targetSec && targetSec > 0
    ? `${(capacity.spokenTotal / targetSec).toFixed(2)} 字/秒（目标 ${targetSec}s）`
    : `常规 90–140s 参考均值 ${(capacity.spokenTotal / 120).toFixed(2)} 字/秒`;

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

  const sceneIdSummary = capacity.scenes.map(sc => `${sc.sceneId}=场 ${sc.sceneNum}`).join('、');
  const microEnvelopeLines = [
    '## 一、【剧集微封】（本地代码确定性统计，请优先采信本区数字）',
    `- **集数与定位**：${epLabel}（${epType}）｜ 画幅：**${aspectRatio}** ｜ 目标时长：${targetSec ? `**${targetSec} 秒**` : '按剧本估时（常规 90–140s / 高潮上限 150s）'}`,
    `- **底稿核验锚点**：\`base_sha256=${baseSha256}\`${baseVersion ? ` ｜ \`base_version=${baseVersion}\`` : ''}${sceneIdSummary ? ` ｜ 送审场次ID：${sceneIdSummary}` : ''}`,
    `- **本地实测容量**：全集纯有声净字数 **${capacity.spokenTotal} 字**（已折算数字读音；正场台词 ${capacity.dialogueChars} 字 / ${capacity.dialogueLines.length} 句 ＋ 有声弹幕 ${capacity.danmakuChars} 字 / ${capacity.voicedDanmakuLines.length} 条；另有无声滚动弹幕 ${capacity.silentDanmakuLines} 条）｜ 仅纯念词约 ${estSpeakMin}–${estSpeakMax}s（按 4.5–5.5 字/秒）｜ 全集均速：${avgRateStr}`,
    `- **气口参考提示（仅作换气参考，自然顺口即过）**：镜头前〔开口〕超 24 字：${formatLineList(capacity.onCamLongLines)} ｜ 画外/系统/闭口 OS 超 30 字：${formatLineList(capacity.offScreenLongLines)} ｜ 涉外有声弹幕超 10 字：${foreignWarnBrief}`,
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
    const outAbs = path.isAbsolute(r.输出) ? r.输出 : 本地路径(ctx.dir, r.输出);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, markdown, 'utf8');
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  let attachBundle = null;
  if (r.拆附件目录) {
    const attachDirAbs = path.isAbsolute(r.拆附件目录) ? r.拆附件目录 : 本地路径(ctx.dir, r.拆附件目录);
    fs.mkdirSync(attachDirAbs, { recursive: true });
    const safePrefix = String(epLabel).replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/gu, '').slice(0, 40) || 'EP';
    const promptPath = path.join(attachDirAbs, `${safePrefix}_00_极简审校指令.txt`);
    const scriptAttachPath = path.join(attachDirAbs, `${safePrefix}_01_剧集微封与剧本正文.md`);
    const scriptAttachMd = [...microEnvelopeLines, '', '---', '', ...scriptSectionLines].join('\n').trimEnd() + '\n';
    fs.writeFileSync(scriptAttachPath, scriptAttachMd, 'utf8');
    const attachmentPaths = [scriptAttachPath];
    let novelAttachPath = null;
    if (novelSectionLines.length > 0) {
      novelAttachPath = path.join(attachDirAbs, `${safePrefix}_02_原著参考片段.md`);
      fs.writeFileSync(novelAttachPath, novelSectionLines.join('\n').trimEnd() + '\n', 'utf8');
      attachmentPaths.push(novelAttachPath);
    }
    const shortPrompt = [
      SCRIPT_ATTACHMENT_OPENING,
      '',
      `本集定位：${epLabel}（${epType}｜${aspectRatio}${targetSec ? `｜目标 ${targetSec} 秒` : ''}｜本地统计纯有声 ${capacity.spokenTotal} 字）。`,
      `附件列表：1) ${path.basename(scriptAttachPath)}${novelAttachPath ? `；2) ${path.basename(novelAttachPath)}` : ''}。`,
    ].join('\n') + '\n';
    fs.writeFileSync(promptPath, shortPrompt, 'utf8');
    attachBundle = {
      附件目录: path.relative(ctx.dir, attachDirAbs).replace(/\\/g, '/'),
      极简提示文件: path.relative(ctx.dir, promptPath).replace(/\\/g, '/'),
      附件文件列表: attachmentPaths.map(p => path.relative(ctx.dir, p).replace(/\\/g, '/')),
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
    涉外弹幕超10字预警数: capacity.foreignDanmakuWarnings.length,
    原著切片章数: slices.filter(s => !s.isHookLookahead).length,
    含跨章钩子核对窗: slices.some(s => s.isHookLookahead),
    原著切片总字数: origChars,
    导出总字符数: markdown.length,
    警告: sliceWarnings,
    输出文件: outRel,
    ...(attachBundle ? { 附件包: attachBundle } : {}),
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

function parseScriptReplyEnvelope(replyText) {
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

  return { patches, verdict };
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
  if (/^(?:##\s*)?集末状态/u.test(cleanTag)) {
    const lines = scriptLF.split('\n');
    const idx = lines.findIndex(l => /^##\s+(?:[一二三四五六七八九十]+[、.．]\s*)?集末状态/u.test(l.trim()));
    if (idx === -1) throw Error(`找不到目标区块 "${cleanTag}"`);
    let endIdx = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^##\s+/u.test(lines[i].trim())) {
        endIdx = i;
        break;
      }
    }
    return { kind: 'end_state', startLineNo: idx + 1, endLineNo: endIdx };
  }
  const targetScene = resolveCanonicalSceneTarget(parsed.scenes, cleanTag);
  return { kind: 'scene', scene: targetScene, startLineNo: targetScene.startLineNo, endLineNo: targetScene.endLineNo };
}

function replaceScriptSceneBlock(scriptLF, sceneName, newSceneContent, syncPolicy = {}) {
  const lines = scriptLF.split('\n');
  const parsed = parseScreenplayMarkdown(scriptLF, { syncPolicy });
  const targetScene = resolveCanonicalSceneTarget(parsed.scenes, sceneName);
  const startIdx = targetScene.startLineNo - 1;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/u.test(lines[i])) {
      endIdx = i;
      break;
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
  let headIdx = replacementLines.findIndex(l => /^##\s+/u.test(l.trim()));
  if (headIdx === -1 && oldSceneLines[0] && /^##\s+/u.test(oldSceneLines[0].trim())) {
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

function validateScriptPatchSafety(origLF, nextLF, appliedDiffs, redactions = {}) {
  const errors = [];
  const warnings = [];
  const publicExemptSet = redactions?.publicExemptSet || new Set();
  const privateSystemLeakRe = redactions?.privateSystemLeakRe || null;
  const rawSensitiveOriginRe = redactions?.rawSensitiveOriginRe || null;

  // 1. 必保文末台账结构不得丢失
  if (/^##\s+集末状态/mu.test(origLF) && !/^##\s+集末状态/mu.test(nextLF)) {
    errors.push('结构破坏拦截：回填后丢失了「## 集末状态、数值与道具结余」章节。');
  }
  if (/^##\s+原著.*对照/mu.test(origLF) && !/^##\s+原著.*对照/mu.test(nextLF)) {
    errors.push('结构破坏拦截：回填后丢失了「## 原著逐段对照与删改清单」章节。');
  }

  // 2. 格式防洗坏：检测把全角〔...〕洗成半角(...)或全角（...）
  const nextLines = nextLF.split('\n');
  for (let i = 0; i < nextLines.length; i++) {
    const t = nextLines[i].trim();
    if (/^\*\*[^*\n]+[（(](?:开口|闭口|OS|内心(?:声)?|画外|贴耳|广播)[^）)\n]*[）)]\*\*/u.test(t)
      || /^\*\*[^*\n]+\*\*\s*[（(](?:开口|闭口|OS|内心(?:声)?|画外|贴耳|广播)[^）)\n]*[）)]/u.test(t)) {
      errors.push(`格式破坏拦截（第 ${i + 1} 行）：发声标签被洗为普通括号，必须保留全角六角括号〔...〕：${t.slice(0, 60)}`);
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

  for (const d of appliedDiffs) {
    const oldLines = d.before.split('\n');
    const newLines = d.after.split('\n');
    const oldClosedParsed = oldLines.map(l => parseDialogueLine(l.trim())).filter(p => p && isPrivateVoiceMode(p.mode));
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

    const closedContentLeakedToPublic = oldClosedParsed.some(cp => {
      const core = normSpoken(cp.spoken);
      return core.length >= 4 && addedOpenNorms.some(pub => pub.includes(core) || core.includes(pub));
    });

    if ((oldClosedCount > 0 && newClosedCount < oldClosedCount && addedOpenLines.length > 0) || closedContentLeakedToPublic) {
      errors.push(`双向保密拦截（${d.label}）：检测到原有〔闭口/内心〕保密台词被改为非保密公播台词或有声弹幕，严禁向公播直播间泄密！`);
    }

    // 方向 B：新增/修改的任何非保密台词（含〔开口 / 画外 / 广播 / 情绪动作标签〕）及公播弹幕严禁泄露私域系统底牌
    if (privateSystemLeakRe) {
      const addedPublicLines = newLines
        .map(l => l.trim())
        .filter(t => !oldLines.some(ol => ol.trim() === t))
        .map(t => ({ raw: t, parsed: parseDialogueLine(t) }))
        .filter(({ parsed }) => parsed && parsed.spoken && !isPrivateModeStr(parsed.mode) && !publicExemptSet.has(parsed.speaker));
      for (const { raw: pubLine, parsed } of addedPublicLines) {
        const hit = parsed.spoken.match(privateSystemLeakRe);
        if (hit) {
          errors.push(`双向保密拦截（${d.label}）：公播台词「${parsed.speaker}〔${parsed.mode}〕」疑似泄露私域系统底牌关键词「${hit[0]}」：${pubLine.slice(0, 80)}`);
        }
      }
      for (const rawLine of newLines) {
        const t = rawLine.trim();
        if (!isDanmakuQuoteLine(t) && !t.startsWith('|')) continue;
        if (oldLines.some(ol => ol.trim() === t)) continue;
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
        const class1Hits = scanClass1SpecialSubjects(t, redactions?.class1ExemptTerms || []);
        if (class1Hits.length) {
          errors.push(`防提级安全区拦截（${d.label}）：新增/修改内容引入一类特殊题材现实标识「${class1Hits.join('、')}」，须改为三类微短剧架空设定：${t.slice(0, 70)}`);
        }
        const concreteDeadlineHits = [...scanConcreteVisualDeadlines(t), ...scanConcreteTextDeadlines(t)];
        if (concreteDeadlineHits.length) {
          errors.push(`具体死线拦截（${d.label}）：新增/修改内容触犯具体画面/文本死线「${[...new Set(concreteDeadlineHits)].join('、')}」：${t.slice(0, 70)}`);
        }
      }
    }
  }

  if (
    errors.length === 0
    && appliedDiffs.length > 1
    && ((totalOldClosed > 0 && totalNewClosed < totalOldClosed && allAddedOpenNorms.length > 0)
      || allOldClosedParsed.some(cp => {
        const core = normSpoken(cp.spoken);
        return core.length >= 4 && allAddedOpenNorms.some(pub => pub.includes(core) || core.includes(pub));
      }))
  ) {
    errors.push('双向保密拦截（跨块复合变更）：检测到原有〔闭口/内心〕保密台词在多段修订中被洗为非保密公播台词或有声弹幕！');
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
    envelope = parseScriptReplyEnvelope(replyRaw);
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

  const safety = validateScriptPatchSafety(origLF, currentLF, appliedDiffs, redactions);
  errors.push(...safety.errors);

  const beforeCap = analyzeScriptCapacity(origLF, redactions, syncPolicy);
  const afterCap = analyzeScriptCapacity(currentLF, redactions, syncPolicy);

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
  const lf = normalizeLF(promptText);
  // 若存在【时间线与动作】段落，仅扫描该段，避免【声音】段二次复述造成台词双倍计算
  let scanArea = lf;
  const timelineMatch = lf.match(/【时间线与动作】\s*\n([\s\S]*?)(?=\n【[^】]+】|\s*$)/u);
  if (timelineMatch) {
    scanArea = timelineMatch[1];
  } else {
    // 无八段标题时，剔除【参考资产】等非表演段，以及自然导演段末尾的“声音：/音效：/环境音：”总结复述句，避免台词双算
    scanArea = lf
      .replace(/【(?:参考资产|场景与起始状态|摄影机|光线与风格|终止状态|画面与终止状态|画面边界|声音)】[\s\S]*?(?=\n【|$)/gu, '')
      .replace(/(?:^|\n)\s*(?:声音|音效|声效|环境音|配乐|同期声总结)\s*[：:][^\n]*/gu, '');
  }

  const dur = Number(durationSec);
  const allTokens = [...scanArea.matchAll(TIMED_TOKEN_RE)].map(m => {
    if (m[1] !== undefined && m[2] !== undefined) {
      const start = Number(m[1]);
      const end = Number(m[2]);
      return { kind: 'range', index: m.index, endIndex: m.index + m[0].length, start, end, sec: Number((end - start).toFixed(3)) };
    }
    const pt = Number(m[3]);
    return { kind: 'point', index: m.index, endIndex: m.index + m[0].length, start: pt, end: null, sec: null };
  });

  let totalSpokenChars = 0;
  const spokenItems = [];
  const windowAgg = new Map(); // rangeKey -> { range, start, end, windowSec, chars, quotes[] }

  for (const qm of scanArea.matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」/gu)) {
    const fullQuote = qm[0];
    const inner = (qm[1] ?? qm[2] ?? qm[3] ?? '').trim();
    if (!inner) continue;
    const pureLen = countPureSpokenChars(inner);
    if (pureLen === 0) continue;

    const lineStart = scanArea.lastIndexOf('\n', qm.index) + 1;
    const prefix = scanArea.slice(Math.max(lineStart, qm.index - 32), qm.index);
    const localClausePrefix = prefix.split(/[，,。；;！!？?]/u).at(-1) || '';
    const suffix = scanArea.slice(qm.index + fullQuote.length, qm.index + fullQuote.length + 12);
    const isCornerQuote = fullQuote.startsWith('「');

    const hasExplicitVoiceTag =
      /\[(?:画内开口|闭口心声|闭口\s*OS|画外系统|画外公告)\]/iu.test(localClausePrefix)
      || (
        /@音频\d+/u.test(localClausePrefix)
        && /(?:说|道|问|答|回答|低语|喝|喊|唤|播报|续播|播完|开口|回应|快答|笑唤|欢呼|冷嘲|劝阻|急说|低问|画内开口|画外|贴耳|女声|男声|提示音|语音|嗓音|低声|沉声|轻声|高声|嘶吼|怒吼|咆哮|厉喝|暴喝|自语|吐槽|念道|宣读|播道|开口道|喊道|笑道|叹道|骂道|心声|OS|旁白)[^。！？!\n]{0,18}$/iu.test(localClausePrefix)
      );

    if (ONOMATOPOEIA_ONLY_RE.test(inner.replace(PUNCT_AND_SPACE_RE, ''))) continue;
    if (!hasExplicitVoiceTag) {
      if (NON_SPOKEN_QUOTE_SUFFIX_RE.test(suffix)) continue;
      if (NON_SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
      if (/(?:发出|响起|传来)[^。！？!\n]{0,8}$/u.test(localClausePrefix) && pureLen <= 4 && !SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
      if (isCornerQuote && !SPOKEN_QUOTE_PREFIX_RE.test(localClausePrefix)) continue;
    }
    // 跳过纯英文运镜词或编号标签
    if (/^[A-Za-z0-9\s+./:_-]+$/u.test(inner)) continue;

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

    totalSpokenChars += pureLen;
    spokenItems.push({
      text: inner,
      pureLen,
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
  const speechBurstLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 6.0;
  const warnings = [];
  if (overallRate !== null && overallRate > speechBurstLimit) warnings.push(`[全镜物理爆窗P0 ${overallRate}字/秒]`);
  else if (overallRate !== null && overallRate > speechNormalHigh) warnings.push(`[全镜超窗预警 ${overallRate}字/秒]`);

  if (peakSubWindow && peakSubWindow.rate > speechBurstLimit) {
    warnings.push(`[局部子窗物理爆窗P0 ${peakSubWindow.range} ${peakSubWindow.chars}字/${peakSubWindow.windowSec}s=${peakSubWindow.rate}字/秒]`);
  } else if (peakSubWindow && peakSubWindow.rate > speechNormalHigh) {
    warnings.push(`[局部子窗超窗预警 ${peakSubWindow.range} ${peakSubWindow.chars}字/${peakSubWindow.windowSec}s=${peakSubWindow.rate}字/秒]`);
  }

  return {
    totalSpokenChars,
    overallRate,
    spokenItems,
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
  const mdFiles = fs.readdirSync(parentDir)
    .filter(f => f.endsWith('.md') && /手点交接单|交接单|清单/u.test(f))
    .sort();
  // 优先读取正文中引用当前净稿目录名（如 实送净稿_3.0.0）的交接单，避免多版本同目录时误取旧版参考
  const scored = mdFiles.map(f => {
    const raw = normalizeLF(fs.readFileSync(path.join(parentDir, f), 'utf8'));
    const hitsDir = txtDirBase && (raw.includes(`${txtDirBase}/`) || raw.includes(`${encodeURIComponent(txtDirBase)}/`));
    return { f, raw, hitsDir };
  });
  const ordered = [
    ...scored.filter(x => x.hitsDir),
    ...scored.filter(x => !x.hitsDir),
  ];
  const refRe = /`(\s*@(?:图片|音频|视频)\d+)`[：:]\s*\[([^\]]+)\]\((?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))\)/gu;
  for (const { raw } of ordered) {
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
          target = path.resolve(parentDir, decoded);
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
    // 形态 C：独立实送净稿目录 (*.txt)
    const handoffRefs = parseHandoffRefsForTxtDir(sourceAbs);
    const txts = fs.readdirSync(sourceAbs).filter(f => f.endsWith('.txt')).sort(naturalCompare);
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
      const resolution = resM ? resM[1].toLowerCase() : (isSeedanceName && duration && duration >= 20 ? '720p' : '1080p');
      const isMagi = /magi[-_]?2/iu.test(name) || /magi[-_]?2/iu.test(firstLine);
      const modelLabel = isMagi ? 'OiiOii Magi-2' : (isSeedanceName || (duration && duration >= 20) ? 'Toonflow Seedance 2.5' : 'OiiOii 短段');
      const slotSyntax = /\{\{ref\s+\d+\}\}/u.test(prompt) ? '{{ref k}}' : '@图片k/@音频m';
      const boundRefs = (handoffRefs.get(seg) || []).map(ref => {
        let audioSec = null;
        if (ref.mediaType === 'audio' && ref.absPath && fs.existsSync(ref.absPath) && /\.(?:wav|mp3|m4a)$/iu.test(ref.absPath)) {
          try { audioSec = probeAudioDurationSeconds(ref.absPath); } catch { /* ignore */ }
        }
        return {
          tag: ref.tag,
          mediaType: ref.mediaType,
          file: ref.name,
          isClear4View: ref.mediaType === 'image' && isClear4ViewPath(ref.absPath || ref.name, syncPolicy.clear4ViewPatterns),
          isWebp: ref.mediaType === 'image' && /\.webp$/iu.test(ref.name),
          isKeyFrame: /(?:^|[_-])KF[_-]/iu.test(ref.name),
          audioSec,
        };
      });
      items.push({
        sourceKind: 'txt_dir',
        filePath: fullAbs,
        seg,
        title: name.replace(/\.txt$/u, ''),
        channel: isMagi ? 'oiioii_magi2' : (isSeedanceName ? 'toonflow_seedance25' : 'standalone_txt'),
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
      try {
        const ordered = orderIncomingEdges(n, parsed.edges || []);
        ordered.forEach((edge, idx) => {
          const src = nodeMap.get(edge.source);
          const slot = resolveSourceOutput(src, edge, label);
          const abs = slot.rel ? path.resolve(toonsDir, slot.rel) : null;
          let audioSec = null;
          if (slot.mediaType === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
            try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
          }
          refs.push({
            tag: `{{ref ${idx + 1}}}`,
            mediaType: slot.mediaType,
            file: slot.rel ? path.basename(slot.rel) : slot.sourceLabel,
            rel: slot.rel,
            isClear4View: slot.mediaType === 'image' && isClear4ViewPath(slot.rel || '', syncPolicy.clear4ViewPatterns),
            isWebp: slot.mediaType === 'image' && /\.webp$/iu.test(slot.rel || ''),
            isKeyFrame: /(?:^|[_-])KF[_-]/iu.test(path.basename(slot.rel || '')),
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
    let toonsDir = path.dirname(dir);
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
      const modelVer = String(cfg.model_version || cfg.mcp_method_name || m?.model || '');
      const isMagi = /magi|generate_video_magi2|^2$/iu.test(modelVer);
      const refs = [];
      const counts = { image: 0, audio: 0, video: 0 };
      const localPaths = Array.isArray(m?.refLocalPaths) ? m.refLocalPaths : [];
      const rawRefs = Array.isArray(node.references) ? node.references : [];
      rawRefs.forEach((ref, idx) => {
        const mt = ref.media_type || (String(ref.uri || '').startsWith('hogi://audio/') ? 'audio' : 'image');
        counts[mt] = (counts[mt] || 0) + 1;
        const tag = mt === 'audio' ? `@音频${counts[mt]}` : mt === 'video' ? `@视频${counts[mt]}` : `@图片${counts[mt]}`;
        const rel = localPaths[idx] || ref.uri || '';
        const abs = localPaths[idx] ? path.resolve(toonsDir, localPaths[idx]) : null;
        let audioSec = null;
        if (mt === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
          try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
        }
        refs.push({
          tag,
          mediaType: mt,
          file: path.basename(rel),
          rel,
          isClear4View: mt === 'image' && isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns),
          isWebp: mt === 'image' && /\.webp$/iu.test(rel),
          isKeyFrame: /(?:^|[_-])KF[_-]/iu.test(path.basename(rel)),
          audioSec,
        });
      });

      items.push({
        sourceKind: 'oiioii_composition',
        clientId: node.client_id,
        seg,
        title: node.title || seg,
        channel: isMagi ? 'oiioii_magi2' : 'oiioii_seedance25',
        modelLabel: isMagi ? 'OiiOii Magi-2' : `OiiOii ${modelVer || 'Seedance 2.5'}`,
        duration,
        resolution,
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
  const canonical = (items || []).map(it => ({
    seg: it.seg,
    duration: it.duration ?? null,
    resolution: it.resolution || '',
    promptSha256: sha256Text(normalizeLF(it.prompt || '').trim()),
  }));
  return sha256Text(JSON.stringify(canonical));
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

  const { sourceKind, items } = loadStoryboardItems(ctx.dir, sourceAbs, {
    集: r.集,
    仅待生成: r.仅待生成,
  });
  const baseSha256 = computeStoryboardItemsSha256(items);
  const baseVersion = inferBaseVersionFromPath(sourceAbs, r.底稿版本);

  const redactionParts = [];
  if (redactions.privateSystemLeakTerms.length) {
    redactionParts.push(`公播对白禁泄私域词（${redactions.privateSystemLeakTerms.join('、')}）`);
  }
  if (redactions.rawSensitiveOriginTerms.length || redactions.novelSliceReplacements.length) {
    redactionParts.push(`已启用剧目敏感原词隔离规则（${redactions.rawSensitiveOriginTerms.length} 项禁回流 / ${redactions.novelSliceReplacements.length} 条脱敏映射）`);
  }

  const lines = [
    STORYBOARD_REVIEW_OPENING,
    '',
    '## 制片基准声明',
    `- **底稿核验锚点**：\`base_sha256=${baseSha256}\`${baseVersion ? ` ｜ \`base_version=${baseVersion}\`` : ''} ｜ 送审段号：${items.filter(x => !x.collapsed).map(x => x.seg).join('、') || '无'}`,
    `- **画幅比例**：**${aspectRatio}** ｜ **音频时序模式**：${audioLocked ? '**【干声已锁模式】**（总秒数守恒，改台词须标 `[⚠️需重跑本句BreezeBlue补音]`）' : '**【C1 原生同期声直出优先】**（主角开口/闭口心声、系统音与现场群声一律交模型原生直出；允许在模型合法时长内调秒数、拆镜或做跨镜 J/L-Cut，仅在原生声槽无法承载时降级后期 `BreezeBlue` 局部补音）'}`,
    `- **双端分流**：OiiOii \`Magi-2\`（\`< 20s\` 按秒直出 \`1080p\`）＋ Toonflow \`Seedance 2.5 / 即梦 2.5\`（\`20–30s\` 按条计费 \`720p\`＋Topaz 超分）；不使用 \`480p\``,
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
    if (budget.长度.正文UTF16 > (DEFAULT_PROMPT_POLICY.创作硬顶 ?? 4000)) preAlerts.push(`[提示词超创作硬顶 ${budget.长度.正文UTF16}字]`);
    if (leakedHits.length) preAlerts.push(`[命中黑名单元词：${leakedHits.join(',')}]`);
    const fragHits = findFragmentSecondRanges(it.prompt);
    if (fragHits.length) preAlerts.push(`[碎秒表阻断：${fragHits.join(',')}]`);
    const resErr = validateModelResolution(it.seg, it.modelLabel, it.resolution);
    if (resErr) preAlerts.push(`[分辨率违例：${it.resolution}]`);
    const dirSig = 扫描镜头导演信号({
      seg: it.seg,
      prompt: it.prompt,
      promptNoDlg,
      refs: it.refs,
      duration: it.duration,
      channel: it.channel,
      modelLabel: it.modelLabel,
      spokenChars: speech.totalSpokenChars,
    });
    for (const tag of dirSig.tags) {
      if (!preAlerts.includes(tag)) preAlerts.push(tag);
    }
    totalPrecheckAlerts += preAlerts.length;

    const refDesc = it.refs.length
      ? it.refs
        .map(x => `${x.tag}(${x.mediaType}${x.isKeyFrame ? '/首帧KF' : ''}${x.audioSec !== null ? `/${x.audioSec.toFixed(2)}s` : ''}): ${x.file}`)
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
  let outRel = null;
  if (r.输出) {
    const outAbs = path.isAbsolute(r.输出) ? r.输出 : 本地路径(ctx.dir, r.输出);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, markdown, 'utf8');
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    状态: 'ready',
    项目编号: ctx.id,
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

function parseShotReplyEnvelope(replyText) {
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

  return { patches, verdict };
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
  const fragHits = findFragmentSecondRanges(nextPrompt);
  if (fragHits.length) {
    errors.push(`${seg} 提示词包含跨度 < 1s 的碎秒表时间段（sync --check 硬拦截）：${fragHits.join('、')}`);
  }

  // 2. 长度预算核查（4000 预警 / 5000 阻断）
  const budget = 统计提示词分段预算(nextPrompt, { ...DEFAULT_PROMPT_POLICY, durationSec: duration ?? undefined });
  const maxLen = Math.max(budget.长度.正文UTF16, budget.长度.JSON字段UTF16);
  if (budget.状态 === 'blocked') {
    errors.push(`${seg} 提示词超本地硬限 5000 字（当前 ${maxLen} 字）。`);
  } else if (maxLen > (DEFAULT_PROMPT_POLICY.创作硬顶 ?? 4000)) {
    warnings.push(`${seg} 提示词超创作硬顶 4000 字（当前 ${maxLen} 字）。`);
  }

  // 3. 模型分辨率与时长门禁
  if (duration !== null && duration !== undefined) {
    if (!Number.isFinite(duration) || duration < 4 || duration > 30) {
      errors.push(`${seg} duration=${duration}s 超出合法区间 [4, 30]s。`);
    }
    if (/oiioii/i.test(channel) && duration >= 20) {
      errors.push(`${seg} OiiOii 通道时长 ${duration}s >= 20s（>=20s 须走 Toonflow Seedance 2.5）。`);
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
      const origRefs = [...new Set([...origPrompt.matchAll(/\{\{ref\s+(\d+)\}\}/gu)].map(m => Number(m[1])))].sort((a, b) => a - b);
      const nextRefs = [...new Set([...nextPrompt.matchAll(/\{\{ref\s+(\d+)\}\}/gu)].map(m => Number(m[1])))].sort((a, b) => a - b);
      if (JSON.stringify(origRefs) !== JSON.stringify(nextRefs)) {
        errors.push(`${seg} {{ref k}} 槽位变化：原 ${JSON.stringify(origRefs)} -> 新 ${JSON.stringify(nextRefs)}（若确需改连线请显式声明 ref_change）。`);
      }
    }
  } else {
    if (/\{\{ref\s+\d+\}\}/u.test(nextPrompt)) {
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
  const newClass1Hits = scanClass1SpecialSubjects(nextPromptStr, redactions.class1ExemptTerms || [])
    .filter(h => !origPromptStr.includes(h));
  if (newClass1Hits.length) {
    errors.push(`防提级安全区拦截（${seg}）：分镜提示词新增一类特殊题材现实标识「${newClass1Hits.join('、')}」，须改为架空设定。`);
  }
  const nextPromptNoDlg = stripDialogueQuotes(nextPromptStr);
  const newConcreteHits = [
    ...scanConcreteVisualDeadlines(nextPromptNoDlg),
    ...scanConcreteTextDeadlines(nextPromptStr),
  ].filter(h => !origPromptStr.includes(h));
  if (newConcreteHits.length) {
    errors.push(`具体死线拦截（${seg}）：分镜提示词新增具体画面/文本死线词「${[...new Set(newConcreteHits)].join('、')}」。`);
  }
  const extractTaggedQuotes = (txt, modeRe) => {
    const res = [];
    for (const m of String(txt || '').matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』/gu)) {
      const q = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (!q) continue;
      const before = String(txt || '').slice(Math.max(0, m.index - 52), m.index);
      if (modeRe.test(before)) res.push({ quote: q, before });
    }
    return res;
  };
  if (origPrompt) {
    const origClosedQuotes = extractTaggedQuotes(origPrompt, /\[(?:闭口|闭口心声|闭口\s*OS|内心\s*OS|心声|OS)\]|贴耳心声|闭口心声/iu);
    const nextOpenQuotes = extractTaggedQuotes(nextPrompt, /\[画内开口\]|开口(?:道|说|喊)/u);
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
    const openQuotes = extractTaggedQuotes(nextPrompt, /\[画内开口\]|开口(?:道|说|喊)|暴喝|高喊|欢呼/u);
    for (const oq of openQuotes) {
      if (/闭口|心声|内心|OS|贴耳/iu.test(oq.before)) continue;
      if (redactions.publicExemptSpeakers.some(sp => sp && oq.before.includes(sp))) continue;
      const leakHit = oq.quote.match(redactions.privateSystemLeakRe);
      if (leakHit && !(origPrompt && String(origPrompt).includes(oq.quote))) {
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
  const targetAbs = resolveUserPath(ctx.dir, r.目标, '--目标');
  const replyAbs = resolveUserPath(ctx.dir, r.回执, '--回执');
  const dryRun = Boolean(r.演练);
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);

  const { sourceKind, items } = loadStoryboardItems(ctx.dir, targetAbs, {});
  const actualBaseSha256 = computeStoryboardItemsSha256(items);
  const actualBaseVersion = inferBaseVersionFromPath(targetAbs, r.底稿版本);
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
    shotEnvelope = parseShotReplyEnvelope(replyRaw);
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
  const warnings = [];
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
          channel: part.channel || 'oiioii_magi2',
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
      audioPlanNotes.push(`${seg}: 网页建议切换为「0 音净轨闭口拍 + 后期 BreezeBlue 补音 / L-Cut」（请在画布/OiiOii 中解绑 @音频 参考，勿写入提示词正文）`);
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
