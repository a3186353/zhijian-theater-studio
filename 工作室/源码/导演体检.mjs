import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectUniqueMatches, 安全输出路径, 文件摘要, 解析项目输入路径 } from './存储.mjs';
import {
  buildLeakedMetaRegex,
  DEFAULT_LEAKED_META_RE,
  findFragmentSecondRanges,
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
  loadAdoptedEpisodeManifests,
  MAX_SHOT_DURATION_SEC,
  MIN_SHOT_DURATION_SEC,
  prepareEpisodeShotVideoTarget,
  resolveOiioiiConfigModelFamily,
} from './分集派生与核验.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 剥离参考职责头, 扫描镜头导演信号 } from './镜头正文.mjs';
import {
  analyzePromptSpeechRate,
  arabicNumberToChineseReading,
  loadProjectSyncPolicy,
  loadStoryboardItems,
  normalizeLF,
  resolveBlindReviewRedactions,
} from './盲审打包与回填.mjs';
import { parseScreenplayMarkdown } from './剧本解析.mjs';
import {
  evaluateStageAssetRules,
  extractCanonicalShotKey,
  extractChapterRanges,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  matchesEpisodeFilter,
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
  ['TRACK', /跟拍|横移|侧跟|跟冲|平稳跟|带移/u],
  ['PAN_TILT', /上摇|下摇|横摇|摇镜|摇臂|仰扫|俯扫|(?:镜头|机位|画面)(?:微抬|微仰|下俯)/u],
  ['ORBIT', /环绕/u],
  ['WHIP', /甩镜|急甩/u],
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

function detectShotSize(promptNoDlg) {
  const body = 剥离参考职责头(promptNoDlg);
  // 优先识别开场建立段（前 180 字）的主景别，避免多拍长镜末尾局部特写覆盖建立全景/中景
  const leadHit = findEarliestShotSizeInSlice(body.slice(0, 180));
  if (leadHit) return leadHit;
  return findEarliestShotSizeInSlice(body);
}

function detectCameraMove(promptNoDlg) {
  const body = 剥离参考职责头(promptNoDlg);
  if (EXPLICIT_STATIC_CAM_RE.test(body) && !EXPLICIT_CAM_MOVE_RE.test(body)) {
    return 'STATIC';
  }
  for (const [code, re] of CAMERA_MOVE_PATTERNS) {
    if (re.test(body)) return code;
  }
  return null;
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

/**
 * 分析单条视频分镜提示词的全部导演级质量风险（零磁盘写操作，供 导演体检 与 盲审导出 共同复用）。
 */
export function analyzeShotDirectingRisks(item, { syncPolicy = {} } = {}) {
  const seg = item.seg || 'UNKNOWN';
  const prompt = normalizeLF(item.prompt || '').trim();
  const promptNoDlg = stripDialogueQuotes(prompt);
  const dur = (item.duration !== null && item.duration !== undefined && item.duration !== '' && Number.isFinite(Number(item.duration)))
    ? Number(item.duration)
    : null;
  const refs = Array.isArray(item.refs) ? item.refs : [];
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, syncPolicy.extraLeakedMetaPatterns || []);

  const errors = [];
  const warnings = [];
  const tags = []; // 短标签汇总，供盲审打包预检提示复用

  const speech = analyzePromptSpeechRate(prompt, dur);
  const budget = 统计提示词分段预算(prompt, { ...DEFAULT_PROMPT_POLICY, durationSec: dur ?? undefined });
  const maxLen = Math.max(budget.长度.正文UTF16, budget.长度.JSON字段UTF16);
  const audioSumSec = Number(refs.reduce((s, r) => s + (r.audioSec || 0), 0).toFixed(3));
  const shotSize = detectShotSize(promptNoDlg);
  const cameraMove = detectCameraMove(promptNoDlg);
  const oiConfig = item.sourceKind === 'oiioii_composition' ? item.rawData?.generation_config : null;
  const oiModel = oiConfig && resolveOiioiiConfigModelFamily(oiConfig.mcp_method_name, oiConfig.model_version);
  const happyWanInComposition = /^happywan/iu.test(oiModel || '');
  const channel = happyWanInComposition ? 'oiioii_happywan' : item.channel;
  const modelLabel = happyWanInComposition
    ? (oiModel === 'happywanprime' ? 'OiiOii HappyWan Prime' : 'OiiOii HappyWan')
    : item.modelLabel;

  // === A. P0 硬阻断项 ===
  const resErr = validateModelResolution(seg, modelLabel || channel, item.resolution);
  if (resErr) {
    errors.push(`[分辨率违例] ${resErr}`);
    tags.push(`[分辨率违例:${item.resolution}]`);
  }
  const isToonflow = /^toonflow/iu.test(channel || '');
  const happyWanMode = !isToonflow && (
    /happywan|\bwan\b/iu.test(`${modelLabel || ''} ${channel || ''} ${path.basename(item.filePath || '')}`)
    || (channel === 'standalone_txt' && isHappyWanOiioiiPolicy(syncPolicy))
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
  if (/oiioii/iu.test(channel || '') && !happyWanMode && dur !== null && dur >= 20) {
    errors.push(`[双端分流违例] ${seg} 走 OiiOii 通道但时长 ${dur}s >= 20s（≥20s 须走 Toonflow Seedance 2.5，或切 HappyWan 45s 主力通道）`);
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
    if (r.mediaType === 'image' && Number.isFinite(r.bytes) && r.bytes >= 10 * 1024 * 1024) {
      errors.push(`[参考图超体积上限P0] ${seg} 参考图「${r.file || r.rel}」体积 ${(r.bytes / (1024 * 1024)).toFixed(2)} MiB >= 10 MiB 网关上限`);
    }
    if (r.mediaType === 'image' && r.absPath) {
      const dims = readImageDimensionsFast(r.absPath);
      if (dims && Math.max(dims.width, dims.height) >= 32 && Math.min(dims.width, dims.height) < 300) {
        errors.push(`[参考图过窄阻断P0] ${seg} 参考图「${r.file || r.rel}」像素尺寸 ${dims.width}x${dims.height} 存在 < 300px 窄边（严禁喂入视频模型，请改用 ≥300px 独立高清立绘）`);
      }
    }
  }
  if (budget.状态 === 'blocked') {
    errors.push(`[长度超硬限] ${seg} 提示词 ${maxLen} 字超本地硬限 ${budget.长度.上限} 字`);
  }
  const fragHits = findFragmentSecondRanges(prompt);
  if (fragHits.length >= 3) {
    warnings.push(`[碎秒拍提醒] ${seg} 动作段包含 ${fragHits.length} 处 < 0.8s 碎秒时间段：${fragHits.join('、')}（建议合并为连贯动作节拍）`);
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
  const firstPromptLine = prompt.split('\n')[0] || '';
  if (dur !== null) {
    const headDurMatch = firstPromptLine.match(/^\s*(\d+(?:\.\d+)?)\s*(?:s(?![a-z0-9_])|秒(?:钟)?)(?!\s*(?:后|时|处|内|起|至|[-–—~～]))/iu);
    if (headDurMatch && Math.abs(Number(headDurMatch[1]) - dur) >= 0.5) {
      errors.push(`[首行秒数不一致P0] ${seg} 首行声明 ${headDurMatch[1]}s 与节点配置时长 ${dur}s 不一致`);
    }
    const bodyForTimeScan = 剥离参考职责头(promptNoDlg);
    const overRanges = [];
    for (const tm of bodyForTimeScan.matchAll(/(\d+(?:\.\d+)?)\s*[—\-–~～至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/giu)) {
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
  if (expectedRatio === '16:9' && /\b9\s*:\s*16\b/u.test(firstPromptLine)) {
    errors.push(`[画幅错配P0] ${seg} 首行声明 9:16 竖屏，与当前剧目主画幅 16:9 冲突`);
  } else if (expectedRatio === '9:16' && /\b16\s*:\s*9\b/u.test(firstPromptLine)) {
    errors.push(`[画幅错配P0] ${seg} 首行声明 16:9 横屏，与当前剧目主画幅 9:16 冲突`);
  }
  // 分镜画内开口私域词公播泄密核查
  const redactions = resolveBlindReviewRedactions(syncPolicy);
  if (redactions.privateSystemLeakRe) {
    for (const qm of prompt.matchAll(/“([^”\n]+)”|"([^"\n]+)"|「([^」\n]+)」|『([^』\n]+)』/gu)) {
      const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? '').trim();
      if (!inner || !redactions.privateSystemLeakRe.test(inner)) continue;
      const before = (prompt.slice(Math.max(0, (qm.index ?? 0) - 64), qm.index ?? 0).split(/[。！？!；;\n]/u).at(-1) || '');
      const isPrivateOrSys = /\[(?:闭口心声|闭口\s*OS|OS|画外系统|画外公告)\]|闭口|默念|心声|\bOS\b|系统|向导|提示音|宇宙意志/iu.test(before);
      const isExplicitOpenMouth = /\[画内开口\]|(?<!闭口|无声)(?:张嘴|张口|开口说|开口道|沉声说道|低声说道|高声喊道|怒喝|暴喝)/u.test(before);
      if (!isPrivateOrSys && isExplicitOpenMouth) {
        const leakHits = collectMatches(inner, redactions.privateSystemLeakRe);
        errors.push(`[分镜公播泄密P0] ${seg} 画内开口台词泄露私域系统词：${leakHits.join('、')}`);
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
  const hasMustache = /\{\{ref\s+\d+\}\}/u.test(prompt);
  const hasAtTag = /@(?:图片|音频|视频)\d+/u.test(prompt);
  if (hasMustache && hasAtTag) {
    errors.push(`[槽位语法混用] ${seg} 同时混用 {{ref k}} 与 @图片/@音频 标签`);
    tags.push('[槽位混用P0]');
  }
  const hasStructuralRefs = refs.length > 0 || item.sourceKind === 'toonflow_canvas' || item.sourceKind === 'oiioii_composition';
  if (hasStructuralRefs) {
    const imgCount = refs.filter(r => r.mediaType === 'image').length;
    const audCount = refs.filter(r => r.mediaType === 'audio').length;
    const vidCount = refs.filter(r => r.mediaType === 'video').length;
    if (hasAtTag) {
      const usedImgs = [...new Set([...prompt.matchAll(/@图片(\d+)/gu)].map(m => Number(m[1])))];
      const usedAuds = [...new Set([...prompt.matchAll(/@音频(\d+)/gu)].map(m => Number(m[1])))];
      const usedVids = [...new Set([...prompt.matchAll(/@视频(\d+)/gu)].map(m => Number(m[1])))];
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
    if (hasMustache) {
      const usedRefs = [...new Set([...prompt.matchAll(/\{\{\s*ref\s+(\d+)\s*\}\}/gu)].map(m => Number(m[1])))];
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
    const audioPlan = String(item.audioPlan || item.rawData?.audio_plan || item.rawData?.audioPlan || '').trim();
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
  if (speech.overallRate !== null && speech.totalSpokenChars >= 10 && speech.overallRate > speechBurstLimit) {
    errors.push(`[全镜物理爆窗P0] ${seg} 开口净字数 ${speech.totalSpokenChars} 字 / ${dur}s = ${speech.overallRate} 字/秒 > ${speechBurstLimit} 字/秒（须加秒或拆镜，禁砍金句）`);
  } else if (speech.overallRate !== null && speech.overallRate > speechWarnLimit) {
    warnings.push(`[全镜语速偏快提醒] ${seg} 开口净字数 ${speech.totalSpokenChars} 字 / ${dur}s = ${speech.overallRate} 字/秒（> ${speechWarnLimit} 字/秒，请核听节奏）`);
  }
  if (speech.peakSubWindow && speech.peakSubWindow.rate > speechWarnLimit) {
    warnings.push(`[局部子窗偏快提醒] ${seg} 子窗 ${speech.peakSubWindow.range} 达 ${speech.peakSubWindow.chars}字/${speech.peakSubWindow.windowSec}s = ${speech.peakSubWindow.rate} 字/秒（若时间戳为起音点可忽略）`);
  }

  // === B. P1 导演级视听与 AI 防崩预警 ===
  const creativeCap = Number(DEFAULT_PROMPT_POLICY.创作硬顶) || 4000;
  const targetJsonCap = Number(DEFAULT_PROMPT_POLICY.目标长度上限) || 4500;
  const longSweetMax = Number(DEFAULT_PROMPT_POLICY.长镜推荐甜区?.[1]) || 1600;
  const rawChars = budget.长度.正文UTF16;
  const jsonChars = budget.长度.JSON字段UTF16;
  if (budget.状态 !== 'blocked' && jsonChars > targetJsonCap) {
    warnings.push(`[超序列化目标上限] ${seg} 展开/JSON 长度 ${jsonChars} 字符（正文 ${rawChars} 字）> 目标上限 ${targetJsonCap}（硬阻断 ${budget.长度.上限}），建议精简拆镜`);
  } else if (budget.状态 !== 'blocked' && rawChars > creativeCap) {
    warnings.push(`[超创作目标上限] ${seg} 正文 ${rawChars} 字（JSON ${jsonChars} 字符）> 创作目标上限 ${creativeCap} 字（展开预警 ${targetJsonCap} / 本地硬阻断 ${budget.长度.上限}），建议精简拆镜`);
  } else if (dur !== null && dur >= 20 && rawChars > longSweetMax + 300) {
    warnings.push(`[长段信息偏载预警] ${seg} (${dur}s) 正文 ${rawChars} 字超出长段推荐甜区上限 ${longSweetMax} 字，易导致后半拍动作退化或切拍过密`);
  }

  // B1–B4. 复用共享单镜导演信号扫描（视听虚词、结果表演词、激光眼/坐标/否定词、多UI、男女声、4红线、Magi-2 规范）
  const signals = 扫描镜头导演信号({
    seg,
    prompt,
    promptNoDlg,
    refs,
    duration: dur,
    channel: channel || '',
    modelLabel: modelLabel || '',
    spokenChars: speech.totalSpokenChars,
  });
  warnings.push(...signals.warnings);
  tags.push(...signals.tags);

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
export function auditSequenceDirecting(shotReports, items, { retainedShotSet = null } = {}) {
  const errors = [];
  const warnings = [];
  const active = shotReports.filter((_, idx) => !items[idx]?.collapsed);
  const sizeCounts = { W: 0, M: 0, MS: 0, CU: 0, ECU: 0 };
  let sizedTotal = 0;
  for (const s of active) {
    if (s.shotSize && Object.hasOwn(sizeCounts, s.shotSize)) {
      sizeCounts[s.shotSize]++;
      sizedTotal++;
    }
  }
  const baseMetrics = {
    activeCount: active.length,
    totalDurationSec: Number(active.reduce((s, x) => s + (x.duration || 0), 0).toFixed(2)),
    shotSizeDistribution: sizeCounts,
  };
  if (active.length < 2) return { errors, warnings, metrics: baseMetrics };

  // 1. 机械连推复读检测（连续 ≥3 镜缓推 PUSH）
  let pushStreak = [];
  for (let sIdx = 0; sIdx < active.length; sIdx++) {
    const s = active[sIdx];
    if (s.cameraMove === 'PUSH') {
      pushStreak.push(s.seg);
    } else {
      if (pushStreak.length >= 3) {
        warnings.push(`[缓推复读预警] 连续 ${pushStreak.length} 镜采用缓推（${pushStreak.join(' → ')}）→ 建议穿插固定三脚架、横移或切景别，打破 AI 缓推套路`);
      }
      pushStreak = [];
    }
  }
  if (pushStreak.length >= 3) {
    warnings.push(`[缓推复读预警] 连续 ${pushStreak.length} 镜采用缓推（${pushStreak.join(' → ')}）→ 建议穿插固定三脚架、横移或切景别，打破 AI 缓推套路`);
  }

  // 2. 时长均分平推检测（连续 ≥5 镜完全等时长）
  let durStreak = [];
  let lastDur = null;
  for (const s of active) {
    if (s.duration !== null && s.duration === lastDur) {
      durStreak.push(s.seg);
    } else {
      if (durStreak.length >= 5) {
        warnings.push(`[节奏均分平推预警] 连续 ${durStreak.length} 镜均为 ${lastDur}s（${durStreak.join('、')}）→ 建议建立镜拉长、逼近缩短、收势放缓，构建非均分剪辑密度曲线`);
      }
      durStreak = s.duration !== null ? [s.seg] : [];
      lastDur = s.duration;
    }
  }
  if (durStreak.length >= 5) {
    warnings.push(`[节奏均分平推预警] 连续 ${durStreak.length} 镜均为 ${lastDur}s（${durStreak.join('、')}）→ 建议建立镜拉长、逼近缩短、收势放缓，构建非均分剪辑密度曲线`);
  }

  // 3. 景别分布失衡（≥5 镜时核全景与近景比例）
  if (sizedTotal >= 5) {
    if (sizeCounts.W === 0 && sizeCounts.M === 0) {
      warnings.push(`[缺乏建立空间镜] 本批 ${sizedTotal} 条已识别景别镜头中无全景/中景建立镜（全为中近景/特写），易导致观众空间迷失与大头贴疲劳`);
    } else if ((sizeCounts.MS + sizeCounts.CU + sizeCounts.ECU) / sizedTotal > 0.80) {
      warnings.push(`[景别偏挤预警] 中近景/特写占比 ${Math.round(((sizeCounts.MS + sizeCounts.CU + sizeCounts.ECU) / sizedTotal) * 100)}%（${sizedTotal} 镜中仅 ${sizeCounts.W + sizeCounts.M} 镜远/中景），建议补全空间呼吸镜与 ECU 细节插入镜`);
    }
  }

  const activeItems = items.filter(it => !it.collapsed);
  // 4. 首镜 0–3s 慢热黑屏淡入预警 & 跨镜微表演套话高频复读检测
  const firstPromptBody = 剥离参考职责头(stripDialogueQuotes(activeItems[0]?.prompt || ''));
  if (/黑屏渐显|从黑屏(?:缓缓)?淡入|缓慢淡入|画面(?:慢慢|渐渐)亮起/u.test(firstPromptBody.slice(0, 120))) {
    warnings.push(`[首镜0–3s慢热起幅预警] ${active[0].seg} 开篇采用黑屏渐显/缓慢淡入，易损失前 3 秒留存 → 建议首帧直落危险、反常物证或事中动作`);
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
      warnings.push(`[微表演套话复读预警] 本批共有 ${hitSegs.length} 条镜头重复「${label}」（${hitSegs.join('、')}）→ 建议查《02_微表演信号与声气词典》替换差异化躯体动作`);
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
  const extractPrimaryKfIdentity = (it) => {
    for (const img of (it?.refs || []).filter(r => r.mediaType === 'image')) {
      const refKey = img?.rel || img?.file || '';
      if (!refKey && !img?.isKeyFrame && !img?.assetId && !img?.asset_id && !img?.sha256 && !img?.uri) continue;
      if (img.isKeyFrame || isKfFilename(refKey)) {
        const label = path.basename(refKey || img?.assetId || img?.asset_id || img?.uri || 'KF');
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
      }
    }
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
        const kfMsg = `${prevIt.seg} → ${curIt.seg} 实绑完全相同的首帧参考${displayRef}，切镜时人物姿态与火光/环境必硬复位跳切 → 须改抽前镜实末帧续接或换 ≥30° 异角新首帧`;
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
  const hasSpeechCue = /(?:播报|提示音|响起|回荡|传出|传来|念道|念出|宣判|宣读|开口|张嘴|闭口|默念|心声|\bOS\b|画内|画外|女声|男声|童声|嗓音|语音|低语|暴喝|厉喝|高喝|喝令|笑唤|欢呼|哽咽|发颤|大笑|说|道|问|答|喊|喝|叹|骂|@音频\d+|\{\{\s*ref\s+\d+\s*\}\})/iu.test(beforeClause);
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
  if (tailSubject) return tailSubject;
  const clauseSubject = findLastKnownIn(stripTargetObjects(cleaned));
  if (clauseSubject) return clauseSubject;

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
    ['画外系统', /\[画外系统\]|系统[^。！？\n]{0,8}(?:播报|提示音)|小向导[^。！？\n]{0,8}(?:播报|声)/gu],
    ['画外公告', /\[画外公告\]|宏大[^。！？\n]{0,8}(?:公告|宣判|女声)|宇宙意志/gu],
    ['画外声源', /\[画外(?:声源|广播|无线电|通话)?\]|演播室[^。！？\n]{0,10}声|无线电|对讲机/gu],
  ];

  const shotIndex = items.map((it, shotOrder) => {
    const rawPrompt = normalizeLF(it.prompt || '');
    const cleanedForAllMatch = rawPrompt
      .replace(/\{\{\s*ref\s+\d+\s*\}\}/giu, ' ')
      .replace(/@(?:图片|音频|视频)\d+/gu, ' ');
    const normAll = normalizeSpokenForMatch(cleanedForAllMatch);
    const explicitScene = extractExplicitShotSceneCode(it);
    const taggedQuotes = [];
    const visualQuotes = [];
    let lastQuoteEnd = 0;
    for (const qm of rawPrompt.matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」|『([^』]+)』|(?<!\{)\{(?!\s*ref\b)([^{}\n]+)\}(?!\})/giu)) {
      const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? qm[5] ?? '').trim();
      const quoteStart = qm.index;
      const quoteEnd = quoteStart + qm[0].length;
      const sliceStart = Math.max(0, lastQuoteEnd, quoteStart - 60);
      lastQuoteEnd = quoteEnd;
      const normInner = normalizeSpokenForMatch(inner);
      if (!normInner) continue;
      const rawBefore = rawPrompt.slice(sliceStart, quoteStart);
      const before = rawBefore.split(/[。！？!；;\n]/u).at(-1) || '';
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
      taggedQuotes.push({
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

        // 系统/宇宙意志画外播报不得被普通角色 [画内开口] 冒领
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
      if (best.extraTqs?.length) {
        best.tq.remainingNorm = '';
        for (const eq of best.extraTqs) eq.remainingNorm = '';
      } else {
        best.tq.remainingNorm = consumeNormSpan(best.tq.remainingNorm, normDlg);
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
  const coveragePct = total > 0 ? Number(((matched.length / total) * 100).toFixed(1)) : 100;
  return {
    scriptTitle: parsed.title,
    baseSha256: parsed.baseSha256,
    totalScriptDialogues: total,
    spokenChars: parsed.totals.spokenChars,
    voicedDanmakuCount: parsed.totals.voicedDanmakuCount,
    voicedDanmakuChars: parsed.totals.voicedDanmakuChars,
    matchedCount: matched.length,
    missingCount: missing.length,
    coveragePct,
    missingDialogues: missing,
    bodyOnlyHints,
    speakerMismatchHints,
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
export function loadAdoptedEpStoryboardItems(ctx, { assetId, version = null, syncPolicy = {}, epFilter = null } = {}) {
  const cleanAssetId = String(assetId ?? '').trim();
  if (!cleanAssetId) throw Error('请通过 --资产 指定已采用的分集资产编号（如 IP004-EP-004）。');
  const manifests = loadAdoptedEpisodeManifests(ctx);
  const ep = manifests.episodes.find(e => e.assetId === cleanAssetId);
  if (!ep) {
    throw Error(`未找到已采用的分集资产：${cleanAssetId}（请先通过「质检 采用」采用该 EP 版本）`);
  }
  if (version && String(version).trim() !== ep.version) {
    throw Error(`只能核验当前已采用版本（${cleanAssetId} 当前采用 ${ep.version}，请求版本 ${version}）`);
  }
  const toonsDir = discoverToonflowWorkspace(ctx.dir) || path.join(ctx.dir, '生产过程', '制作准备', 'Toonflow工作区');
  const items = [];
  for (const adoptedShot of ep.shots) {
    if (epFilter && !matchesEpisodeFilter(adoptedShot.seg, ep.episode || '', epFilter)) continue;
    const sh = prepareEpisodeShotVideoTarget(adoptedShot, syncPolicy);
    const route = sh.videoRoute;
    const isOi = route.platform === 'oiioii';
    let modelTuple = route.model;
    if (typeof modelTuple === 'string') {
      try { modelTuple = JSON.parse(modelTuple); } catch { /* keep */ }
    }
    const unpackedModel = Array.isArray(modelTuple) ? (modelTuple[1] || modelTuple[0] || '') : String(modelTuple || '');
    const modelFamily = canonicalizeVideoModelFamily(unpackedModel);
    const isHappyWan = isOi && /^happywan/iu.test(modelFamily);
    const displayModel = isHappyWan
      ? (route.modelId === 91 || modelFamily === 'happywanprime' ? 'HappyWan Prime' : 'HappyWan')
      : (modelFamily === 'magi2' ? 'Magi-2' : (modelFamily === 'seedance25' || !unpackedModel ? 'Seedance 2.5' : unpackedModel));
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
      return {
        tag,
        mediaType: mt,
        file: rel ? path.basename(rel) : '',
        rel,
        absPath: abs,
        sha256: ref.sha256 || null,
        assetId: ref.asset_id || ref.assetId || null,
        version: ref.version || null,
        bytes,
        isClear4View: mt === 'image' && isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns),
        isWebp: mt === 'image' && /\.webp$/iu.test(rel),
        isKeyFrame: Boolean(ref.isKeyFrame || /(?:^|[_-])(?:KF|IF)\d*(?:[_.-]|$)|(?:首帧|起始帧|定帧)/iu.test(path.basename(rel))),
        audioSec,
      };
    });

    items.push({
      sourceKind: isOi ? 'oiioii_composition' : 'toonflow_canvas',
      seg: sh.seg,
      title: sh.title ? `${sh.seg}｜${sh.title}` : sh.seg,
      channel: isOi ? (isHappyWan ? 'oiioii_happywan' : `oiioii_${modelFamily}`) : 'toonflow_seedance25',
      modelLabel: `${isOi ? 'OiiOii' : 'Toonflow'} ${displayModel}`,
      routePlatform: route.platform,
      routeReason: route.reason,
      duration: sh.duration,
      resolution: route.resolution,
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
        targetChannel: sh.targetChannel,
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
  const scriptText = scriptAbs && fs.existsSync(scriptAbs) ? fs.readFileSync(scriptAbs, 'utf8') : '';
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
  const seq = auditSequenceDirecting(shotReports, items, { retainedShotSet });
  errors.push(...(seq.errors || []));
  warnings.push(...seq.warnings);

  let scriptReconcile = null;
  if (scriptAbs) {
    if (!fs.existsSync(scriptAbs)) throw Error(`找不到对账分场剧本：${scriptAbs}`);
    const enrichedSyncPolicy = {
      ...syncPolicy,
      speakerAliases: discoverProjectRoleAliases(projectDir, syncPolicy),
    };
    scriptReconcile = reconcileScriptWithStoryboard(scriptText, items, enrichedSyncPolicy, parsedScriptForScenes);
    errors.push(...scriptReconcile.secrecyErrors);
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
      P0硬阻断数: errors.length,
      P1导演预警数: warnings.length,
    },
    错误: errors,
    警告: warnings,
    ...(scriptReconcile ? { 剧本对账: scriptReconcile } : {}),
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
      shotSize: r.shotSize,
      cameraMove: r.cameraMove,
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
    lines.push(`## 剧本 ⇄ 分镜台词对账（覆盖率 ${sr.coveragePct}%｜${sr.matchedCount}/${sr.totalScriptDialogues}）`, '');
    if (sr.missingDialogues.length) {
      lines.push('| 行号 | 场次 | 说话人 | 声域 | 未匹配台词原文 |', '| :-: | :-: | :--- | :---: | :--- |');
      for (const m of sr.missingDialogues) {
        lines.push(`| L${m.lineNo} | ${m.scene} | ${m.speaker} | ${m.category} | ${m.spoken.replace(/\|/g, '｜')} |`);
      }
      lines.push('');
    }
  }
  lines.push('## 逐镜指标速览', '', '| 段号 | 模型与分流依据 | 时长 | 字数 | 台词/均速 | 子窗峰值 | 景别/运镜 | P0/P1 |', '| :--- | :--- | :-: | :-: | :-: | :-: | :---: | :-: |');
  for (const s of report.逐镜明细) {
    const pk = s.peakSubWindow ? `${s.peakSubWindow.range} (${s.peakSubWindow.rate})` : '—';
    const routeLabel = [s.modelLabel, s.routeReason].filter(Boolean).join(' · ').replace(/\|/g, '｜') || '—';
    lines.push(`| ${s.seg} | ${routeLabel} | ${s.duration ?? '?'}s | ${s.promptChars} | ${s.spokenChars}字 / ${s.overallRate ?? '—'} | ${pk} | ${s.shotSize || '—'} / ${s.cameraMove || '—'} | ${s.errors.length} / ${s.warnings.length} |`);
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
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, formatDirectorAuditMarkdown(report), 'utf8');
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    项目编号: ctx.id,
    ...report,
    ...(outRel ? { 报告文件: outRel } : {}),
  };
}
