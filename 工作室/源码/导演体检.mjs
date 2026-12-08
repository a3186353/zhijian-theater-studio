import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectUniqueMatches, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import {
  buildLeakedMetaRegex,
  DEFAULT_LEAKED_META_RE,
  findFragmentSecondRanges,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  stripDialogueQuotes,
  validateModelResolution,
} from './verify_all_sync.mjs';
import { loadAdoptedEpisodeManifests, routeVideoShotPlatform } from './分集派生与核验.mjs';
import { discoverToonflowWorkspace, probeAudioDurationSeconds } from './同步检查.mjs';
import { DEFAULT_PROMPT_POLICY, 统计提示词分段预算, 剥离参考职责头, 扫描镜头导演信号 } from './镜头正文.mjs';
import {
  analyzePromptSpeechRate,
  arabicNumberToChineseReading,
  loadProjectSyncPolicy,
  loadStoryboardItems,
  normalizeLF,
} from './盲审打包与回填.mjs';
import { parseScreenplayMarkdown } from './剧本解析.mjs';
import {
  evaluateStageAssetRules,
  extractChapterRanges,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  matchesEpisodeFilter,
} from './连戏与批处理门禁.mjs';
import {
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PUNCT_RE = /[\s\u3000，,。\.！!？?、；;：:“”"‘’'（）()【】\[\]「」『』《》<>—\-–…·~`]/gu;

// 景别与运镜识别（供跨镜镜语复读与景别分布诊断）
const SHOT_SIZE_PATTERNS = [
  ['ECU', /大特写|特写|眼部特写|手部特写/u],
  ['CU', /(?<!中)近景/u],
  ['MS', /中近景|胸上|肩后|过肩/u],
  ['M', /(?<!远|全|前|后|画左|画右|画面|左|右)中景(?!处|层|区|里|内|位置)/u],
  ['W', /极远景|大远景|远景|全景|广角/u],
];

const EXPLICIT_STATIC_CAM_RE = /Locked-off|三脚架|固定机位|固定不动|固定(?:极远景|大远景|远景|全景|广角|中景|中近景|近景|大特写|特写|越肩|镜头|画面)|静止稳拍|稳机位|稳住同框|低伏稳住|镜头静止/iu;
const EXPLICIT_CAM_MOVE_RE = /(?:镜头|机位|画面)(?:缓缓推(?:进|近)?|缓推|慢推|微推|推近|推进|急推|缓拉|后拉|拉远|横移|跟拍|上摇|下摇|微抬|微仰|下俯|环绕|甩镜)|推镜头|拉镜头|平稳横移|平稳跟拍|摇镜|摇臂|移焦|拉焦|急甩|甩镜/u;

const CAMERA_MOVE_PATTERNS = [
  ['RACK_FOCUS', /移焦|拉焦/u],
  ['PUSH', /缓缓推(?:进|近)?|缓推|慢推|微推|推近|(?:镜头|机位)推进|急推|推镜头/u],
  ['PULL', /缓拉|后拉|拉远|拉成全景|拉镜头/u],
  ['TRACK', /跟拍|横移|侧跟|跟冲|平稳跟/u],
  ['PAN_TILT', /上摇|下摇|摇镜|摇臂|仰扫|俯扫|(?:镜头|机位|画面)(?:微抬|微仰|下俯)/u],
  ['ORBIT', /环绕/u],
  ['WHIP', /甩镜|急甩/u],
  ['STATIC', EXPLICIT_STATIC_CAM_RE],
];

// 仅真正可合法重建 180° 空间轴线的手法可豁免（正反打 OTS 与双人对望恰须严守 180° 轴线，绝不豁免）
const AXIS_CROSS_EXEMPT_RE = /转身|绕行|绕到|环绕|俯拍|顶拍|鸟瞰|跨轴|过轴|对称构图|中性镜|空景过渡|切至(?:异地|另一)|切回(?:异地|另一|原处)|转场至/u;

const NON_ENTITY_ANCHOR_RE = /^(?:一名|一位|一个|一只|一柄|一把|一块|一张|一道|一阵|一片|这名|那名|这位|那位|这个|那个|另一|前景|中景|后景|背景|画面|镜头|景别|视野|空域|下方|上方|边缘|微光|寒雾|灯光|光影|空气|方向|桌面|地面|空中|身旁|身前|身后|肩后|此时|随即|随后|同时|已经|正在|微微|缓缓|猛地|突然|只见|可见|出现|悬着|立着|站着|坐着|靠着|面容|体态|衣着|服装|神态|表情|身穿|身着|身披|手持|手握|头戴|脚踏|背负|青年|少年|男子|女子|男人|女人|老人|老者|壮汉|孩童|战略|战术|前线|后方)$/u;
const LEADING_QUANTIFIER_RE = /^(?:一名|一位|一个|一只|一柄|一把|一块|一张|一道|一阵|一片|这名|那名|这位|那位|这个|那个|另一名|另一位|左侧|右侧|(?:身穿|身着|身披|穿|披|手持|手握|头戴)[^，。；\s的]{1,10}的|的|\s)+/u;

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

/**
 * 提取镜头中的画左 / 画右核心实体词（用于相邻镜疑似 180° 越轴检测）。
 */
function extractScreenSideAnchors(promptNoDlg) {
  const body = 剥离参考职责头(promptNoDlg);
  const left = new Set();
  const right = new Set();
  const grab = (re, targetSet) => {
    for (const m of body.matchAll(re)) {
      const cleaned = (m[1] || '').trim().replace(LEADING_QUANTIFIER_RE, '');
      const headClause = cleaned.split(/[的与和向朝在将把被从往正微轻缓猛突已]/u)[0] || cleaned;
      const words = headClause.match(/[\p{Script=Han}]{2,4}/gu) || [];
      for (const w of words) {
        if (NON_ENTITY_ANCHOR_RE.test(w)) continue;
        if (/^[一二三四五六七八九十两每这那某][名位个只把张块条道阵片]/u.test(w)) continue;
        targetSet.add(w);
        break; // 只取紧邻画左/画右的首核心实体
      }
    }
  };
  grab(/画(?:面)?左(?:侧|方|边|角|前景|中景|后景)?(?:的|\s)*([\p{Script=Han}0-9]{2,10})/gu, left);
  grab(/画(?:面)?右(?:侧|方|边|角|前景|中景|后景)?(?:的|\s)*([\p{Script=Han}0-9]{2,10})/gu, right);
  grab(/([\p{Script=Han}]{2,4})(?:正|仍|稳)?(?:站|立|坐|蹲|靠|居|位于|处于|守)(?:在|于)?画(?:面)?左(?:侧|方|边|角|前景|中景|后景)?/gu, left);
  grab(/([\p{Script=Han}]{2,4})(?:正|仍|稳)?(?:站|立|坐|蹲|靠|居|位于|处于|守)(?:在|于)?画(?:面)?右(?:侧|方|边|角|前景|中景|后景)?/gu, right);
  return { left: [...left], right: [...right] };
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
  const sideAnchors = extractScreenSideAnchors(promptNoDlg);

  // === A. P0 硬阻断项 ===
  const resErr = validateModelResolution(seg, item.modelLabel || item.channel, item.resolution);
  if (resErr) {
    errors.push(`[分辨率违例] ${resErr}`);
    tags.push(`[分辨率违例:${item.resolution}]`);
  }
  if (dur !== null && (dur < 4 || dur > 30)) {
    errors.push(`[时长越界] ${seg} duration=${dur}s 超出模型合法区间 [4, 30]s`);
  }
  if (/oiioii/iu.test(item.channel || '') && dur !== null && dur >= 20) {
    errors.push(`[双端分流违例] ${seg} 走 OiiOii 通道但时长 ${dur}s >= 20s（≥20s 须走 Toonflow Seedance 2.5，或按 4 红线拆短 <20s）`);
  }
  const allowShortSeedance = Boolean(
    item.allowShortSeedance
    || syncPolicy.enableOiiOii === false
    || syncPolicy.allowShortSeedance
    || (Array.isArray(syncPolicy.allowShortSeedanceSegs) && syncPolicy.allowShortSeedanceSegs.includes(seg)),
  );
  if (item.channel === 'toonflow_seedance25' && dur !== null && dur < 20 && !allowShortSeedance) {
    warnings.push(`[短镜占长段通道预警] ${seg} 时长 ${dur}s < 20s 却走 Toonflow Seedance 2.5 按条通道（常规 <20s 短镜宜走 OiiOii Magi-2 按秒直出 1080p）`);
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
  if (budget.状态 === 'blocked') {
    errors.push(`[长度超硬限] ${seg} 提示词 ${maxLen} 字超本地硬限 ${budget.长度.上限} 字`);
  }
  const fragHits = findFragmentSecondRanges(prompt);
  if (fragHits.length) {
    errors.push(`[碎秒表阻断] ${seg} 包含跨度 < 1s 的碎秒表时间段：${fragHits.join('、')}（须合并为 ≥1s 连贯节拍）`);
    tags.push(`[碎秒表:${fragHits.join(',')}]`);
  }
  if (effectiveMetaRe && effectiveMetaRe.test(promptNoDlg)) {
    const metaHits = collectMatches(promptNoDlg, effectiveMetaRe);
    errors.push(`[违禁元词/否定词] ${seg} 正文命中黑名单元词：${metaHits.join('、')}`);
  }
  const class1Hits = scanClass1SpecialSubjects(prompt, Array.isArray(syncPolicy.class1ExemptTerms) ? syncPolicy.class1ExemptTerms : []);
  if (class1Hits.length > 0) {
    errors.push(`[一类特殊题材提级风险P0] ${seg} 出现现实涉政/军警/司法/民族/宗教一类题材标识：${class1Hits.join('、')}（须转译为三类架空专名）`);
    tags.push('[⚠️一类提级P0]');
  }
  const concreteDeadlines = [...scanConcreteVisualDeadlines(promptNoDlg), ...scanConcreteTextDeadlines(prompt)];
  if (concreteDeadlines.length > 0) {
    errors.push(`[具体物理/文本死线P0] ${seg} 触碰具体死线：${concreteDeadlines.join('、')}（仅拦露点走光/恶俗偷窥/鲜红人血/开膛破肚，异兽非红体液与机能曲线放行）`);
    tags.push('[⚠️具体死线P0]');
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
      const usedRefs = [...new Set([...prompt.matchAll(/\{\{ref\s+(\d+)\}\}/gu)].map(m => Number(m[1])))];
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
  }
  // 局部/全镜语速 P0 爆窗（阈值读取唯一真源 提示词策略.json）
  const speechNormLow = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[0]) || 4.5;
  const speechNormHigh = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[1]) || 5.5;
  const speechBurstLimit = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 6.0;
  if (speech.overallRate !== null && speech.overallRate > speechBurstLimit) {
    errors.push(`[全镜物理爆窗P0] ${seg} 开口净字数 ${speech.totalSpokenChars} 字 / ${dur}s = ${speech.overallRate} 字/秒 > ${speechBurstLimit} 字/秒（须加秒或拆镜，禁砍金句）`);
  }
  if (speech.peakSubWindow && speech.peakSubWindow.rate > speechBurstLimit) {
    errors.push(`[局部子窗物理爆窗P0] ${seg} 子窗 ${speech.peakSubWindow.range} 达 ${speech.peakSubWindow.chars}字/${speech.peakSubWindow.windowSec}s = ${speech.peakSubWindow.rate} 字/秒 > ${speechBurstLimit} 字/秒`);
  }

  // === B. P1 导演级视听与 AI 防崩预警 ===
  const creativeCap = Number(DEFAULT_PROMPT_POLICY.创作硬顶) || 4000;
  if (budget.状态 !== 'blocked' && maxLen > creativeCap) {
    warnings.push(`[超创作硬顶] ${seg} 当前 ${maxLen} 字 > ${creativeCap} 字，建议精简拆镜`);
  }
  if (speech.overallRate !== null && speech.overallRate > speechNormHigh && speech.overallRate <= speechBurstLimit) {
    warnings.push(`[语速偏快预警] ${seg} 全镜均速 ${speech.overallRate} 字/秒（常态甜区 ${speechNormLow}–${speechNormHigh} 字/秒）`);
  }
  if (speech.peakSubWindow && speech.peakSubWindow.rate > speechNormHigh && speech.peakSubWindow.rate <= speechBurstLimit) {
    warnings.push(`[子窗偏快预警] ${seg} 子窗 ${speech.peakSubWindow.range} 达 ${speech.peakSubWindow.rate} 字/秒（建议微扩子窗留气口）`);
  }

  // B1–B4. 复用共享单镜导演信号扫描（视听虚词、结果表演词、激光眼/坐标/否定词、多UI、男女声、4红线、Magi-2 规范）
  const signals = 扫描镜头导演信号({
    seg,
    prompt,
    promptNoDlg,
    refs,
    duration: dur,
    channel: item.channel || '',
    modelLabel: item.modelLabel || '',
    spokenChars: speech.totalSpokenChars,
  });
  warnings.push(...signals.warnings);
  tags.push(...signals.tags);

  return {
    seg,
    duration: dur,
    channel: item.channel,
    resolution: item.resolution,
    promptChars: prompt.length,
    spokenChars: speech.totalSpokenChars,
    overallRate: speech.overallRate,
    peakSubWindow: speech.peakSubWindow,
    audioSumSec,
    shotSize,
    cameraMove,
    sideAnchors,
    uiRefCount: signals.uiRefCount,
    isMagi: signals.isMagi,
    errors,
    warnings,
    tags,
  };
}

/**
 * 整集/多镜序列级导演诊断：机械运镜复读、时长均分平推、景别失衡、相邻疑似 180° 越轴。
 */
export function auditSequenceDirecting(shotReports, items) {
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
  if (active.length < 2) return { warnings, metrics: baseMetrics };

  // 1. 机械运镜复读检测（连续 ≥3 镜相同「景别+运镜」非UI镜、连续 ≥3 镜缓推 PUSH、或连续 ≥4 镜纯固定站桩）
  let pushStreak = [];
  let staticStreak = [];
  let comboStreak = [];
  let lastCombo = null;
  const isStagnantStaticStreak = streak => {
    if (streak.length < 4) return false;
    const distinctSizes = new Set(streak.map(x => x.shotSize).filter(Boolean));
    const otsCount = streak.filter(x => x.isOts).length;
    if (otsCount >= Math.ceil(streak.length / 2) && distinctSizes.size >= 2) {
      let adjSame = false;
      for (let k = 1; k < streak.length; k++) {
        if (streak[k].shotSize && streak[k].shotSize === streak[k - 1].shotSize && !streak[k].isOts) {
          adjSame = true;
          break;
        }
      }
      if (!adjSame) return false;
    }
    if (distinctSizes.size < 4) return true;
    for (let k = 1; k < streak.length; k++) {
      if (streak[k].shotSize && streak[k].shotSize === streak[k - 1].shotSize) return true;
    }
    return false;
  };
  const activeItemsList = items.filter(it => !it.collapsed);
  for (let sIdx = 0; sIdx < active.length; sIdx++) {
    const s = active[sIdx];
    const rawNoDlg = stripDialogueQuotes(activeItemsList[sIdx]?.prompt || '');
    const isOts = /过肩|肩后|正反打|反打/u.test(rawNoDlg);
    if (s.cameraMove === 'PUSH') {
      pushStreak.push(s.seg);
    } else {
      if (pushStreak.length >= 3) {
        warnings.push(`[缓推复读预警] 连续 ${pushStreak.length} 镜采用缓推（${pushStreak.join(' → ')}）→ 建议穿插固定三脚架、横移或切景别，打破 AI 缓推套路`);
      }
      pushStreak = [];
    }
    if (s.cameraMove === 'STATIC' && s.uiRefCount === 0) {
      staticStreak.push({ seg: s.seg, shotSize: s.shotSize, isOts });
    } else {
      if (isStagnantStaticStreak(staticStreak)) {
        warnings.push(`[连续站桩稳镜预警] 连续 ${staticStreak.length} 镜为乏景别跳跃的固定机位（${staticStreak.map(x => x.seg).join(' → ')}）→ 建议按 30° 铁律拉大景别跳跃或结合人物动因补移焦/横移`);
      }
      staticStreak = [];
    }
    const combo = s.shotSize && s.cameraMove && s.uiRefCount === 0 ? `${s.shotSize}+${s.cameraMove}` : null;
    if (combo && combo === lastCombo) {
      comboStreak.push(s.seg);
    } else {
      if (comboStreak.length >= 3 && lastCombo && !lastCombo.endsWith('+PUSH')) {
        warnings.push(`[镜语单调预警] 连续 ${comboStreak.length} 镜重复同一「景别+运镜」(${lastCombo}：${comboStreak.join(' → ')}) → 建议按 30° 景别跳跃铁律换景别或移机动因`);
      }
      comboStreak = combo ? [s.seg] : [];
      lastCombo = combo;
    }
  }
  if (pushStreak.length >= 3) {
    warnings.push(`[缓推复读预警] 连续 ${pushStreak.length} 镜采用缓推（${pushStreak.join(' → ')}）→ 建议穿插固定三脚架、横移或切景别，打破 AI 缓推套路`);
  }
  if (isStagnantStaticStreak(staticStreak)) {
    warnings.push(`[连续站桩稳镜预警] 连续 ${staticStreak.length} 镜为乏景别跳跃的固定机位（${staticStreak.map(x => x.seg).join(' → ')}）→ 建议按 30° 铁律拉大景别跳跃或结合人物动因补移焦/横移`);
  }
  if (comboStreak.length >= 3 && lastCombo && !lastCombo.endsWith('+PUSH')) {
    warnings.push(`[镜语单调预警] 连续 ${comboStreak.length} 镜重复同一「景别+运镜」(${lastCombo}：${comboStreak.join(' → ')}) → 建议按 30° 景别跳跃铁律换景别或移机动因`);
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
    } else if ((sizeCounts.MS + sizeCounts.CU + sizeCounts.ECU) / sizedTotal > 0.88) {
      warnings.push(`[景别偏挤预警] 中近景/特写占比 ${Math.round(((sizeCounts.MS + sizeCounts.CU + sizeCounts.ECU) / sizedTotal) * 100)}%（${sizedTotal} 镜中仅 ${sizeCounts.W + sizeCounts.M} 镜远/中景），建议补全空间呼吸镜`);
    }
  }

  // 4. 相邻镜疑似 180° 越轴检测（按前 2 字专名词干匹配，排除泛称与「田家/战略」双字非人名误撞）
  const GENERIC_2CHAR_STEM_RE = /^(?:田家|林家|陈家|周家|王家|李家|赵家|张家|刘家|国家|龙国|星旗|北熊|海东|战略|战术|基地|营地|指挥|大厅|木屋|雪林|冻林|冰河|山洞|洞口|桌面|屏幕|全息|光幕|火堆|篝火|男人|女人|男子|女子|青年|少年|老者|壮汉|身影|众人|群众|士兵|官兵|观众|画面|镜头)$/u;
  const activeItems = items.filter(it => !it.collapsed);
  const matchEntityStem = (a, b) => {
    if (!a || !b) return null;
    let stem = null;
    if (a === b || a.includes(b) || b.includes(a)) {
      stem = a.length <= b.length ? a : b;
    } else {
      const pa = a.slice(0, 2);
      const pb = b.slice(0, 2);
      if (pa.length === 2 && pa === pb && !GENERIC_2CHAR_STEM_RE.test(pa)) stem = pa;
    }
    if (!stem || stem.length < 2 || NON_ENTITY_ANCHOR_RE.test(stem) || GENERIC_2CHAR_STEM_RE.test(stem)) return null;
    return stem;
  };
  const appearsOnBothSides = (anchors, stem) =>
    anchors.left.some(x => matchEntityStem(x, stem)) && anchors.right.some(x => matchEntityStem(x, stem));
  for (let i = 1; i < active.length; i++) {
    const prev = active[i - 1];
    const cur = active[i];
    const curPromptNoDlg = stripDialogueQuotes(activeItems[i]?.prompt || '');
    if (AXIS_CROSS_EXEMPT_RE.test(curPromptNoDlg)) continue;
    const flipped = [];
    for (const ent of prev.sideAnchors.left) {
      for (const r of cur.sideAnchors.right) {
        const stem = matchEntityStem(ent, r);
        if (stem && !appearsOnBothSides(prev.sideAnchors, stem) && !appearsOnBothSides(cur.sideAnchors, stem)) {
          flipped.push(`「${stem}」画左→画右`);
          break;
        }
      }
    }
    for (const ent of prev.sideAnchors.right) {
      for (const l of cur.sideAnchors.left) {
        const stem = matchEntityStem(ent, l);
        if (stem && !appearsOnBothSides(prev.sideAnchors, stem) && !appearsOnBothSides(cur.sideAnchors, stem)) {
          flipped.push(`「${stem}」画右→画左`);
          break;
        }
      }
    }
    if (flipped.length) {
      warnings.push(`[疑似180°越轴预警] ${prev.seg} → ${cur.seg} 实体占位左右翻面（${flipped.join('、')}）且未见跨轴重建动作 → 请核对空间轴线契约`);
    }
  }

  // 5. 首镜 0–3s 慢热黑屏淡入预警 & 跨镜微表演套话高频复读检测
  const firstPromptBody = 剥离参考职责头(stripDialogueQuotes(activeItems[0]?.prompt || ''));
  if (/黑屏渐显|从黑屏(?:缓缓)?淡入|缓慢淡入|画面(?:慢慢|渐渐)亮起/u.test(firstPromptBody.slice(0, 120))) {
    warnings.push(`[首镜0–3s慢热起幅预警] ${active[0].seg} 开篇采用黑屏渐显/缓慢淡入，易损失前 3 秒留存 → 建议首帧直落危险、反常物证或事中动作`);
  }
  const SEQ_CLICHE_PATTERNS = [
    ['下睑水膜', /下睑[^，。；\n]{0,6}水膜/u],
    ['喉结滚动/吞咽', /喉结(?:一动|微动|滚动|上下滚动|吞咽)/u],
    ['指节泛白', /指节(?:泛白|发白)/u],
    ['瞳孔骤缩', /瞳孔(?:骤缩|猛缩|微缩)/u],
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

  return {
    warnings,
    metrics: baseMetrics,
  };
}

/**
 * 剧本 ⇄ 分镜台词与发声模式自动对账：揪出漏拍台词与闭口 OS 误写开口泄密。
 */
export function reconcileScriptWithStoryboard(scriptText, items, syncPolicy = {}, preParsedScript = null) {
  const parsed = preParsedScript || parseScreenplayMarkdown(scriptText, { syncPolicy });
  const allDialogues = parsed.scenes.flatMap(sc => sc.dialogues.map(d => ({ ...d, sceneIndex: sc.index, sceneHeading: sc.heading })));

  // 预先为每个分镜构建归一化台词库与发声模式标记（按距离当前引号最近的标签判定，不跨前一句引文串染）
  const TAG_MODE_PATTERNS = [
    ['闭口心声', /\[闭口心声\]|\[闭口\s*OS\]|\[OS\]|闭口心声|贴耳心声|心中默念|默念/giu],
    ['画内开口', /\[画内开口\]|张嘴(?:开口)?说|张口说|开口说|开口道/gu],
    ['画外系统', /\[画外系统\]|系统[^。！？\n]{0,6}播报/gu],
    ['画外公告', /\[画外公告\]|宏大公告|宇宙意志/gu],
  ];
  const shotIndex = items.map(it => {
    const rawPrompt = normalizeLF(it.prompt || '');
    const cleanedForAllMatch = rawPrompt
      .replace(/\{\{\s*ref\s+\d+\s*\}\}/giu, ' ')
      .replace(/@(?:图片|音频|视频)\d+/gu, ' ');
    const normAll = normalizeSpokenForMatch(cleanedForAllMatch);
    const taggedQuotes = [];
    let lastQuoteEnd = 0;
    for (const qm of rawPrompt.matchAll(/“([^”]+)”|"([^"]+)"|「([^」]+)」|『([^』]+)』|(?<!\{)\{(?!\s*ref\b)([^{}\n]+)\}(?!\})/giu)) {
      const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? qm[5] ?? '').trim();
      const quoteStart = qm.index;
      const quoteEnd = quoteStart + qm[0].length;
      const sliceStart = Math.max(0, lastQuoteEnd, quoteStart - 45);
      lastQuoteEnd = quoteEnd;
      const normInner = normalizeSpokenForMatch(inner);
      if (!normInner) continue;
      const rawBefore = rawPrompt.slice(sliceStart, quoteStart);
      const before = rawBefore.split(/[。！？!；;\n]/u).at(-1) || '';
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
      taggedQuotes.push({ normInner, tagMode, raw: inner });
    }
    const explicitMuteNoQuote = taggedQuotes.length === 0 && /全程无对白|全程无人声|纯默片|无任何人声/u.test(rawPrompt);
    return { seg: it.seg, collapsed: Boolean(it.collapsed), normAll, taggedQuotes, explicitMuteNoQuote };
  });

  const matched = [];
  const missing = [];
  const secrecyErrors = [];

  for (const d of allDialogues) {
    const normDlg = normalizeSpokenForMatch(d.spoken);
    if (!normDlg) continue;
    let best = null;
    for (const sh of shotIndex) {
      let score = 0;
      let hitTagMode = 'unknown';
      for (const tq of sh.taggedQuotes) {
        const s = bigramOverlap(normDlg, tq.normInner);
        if (s > score) {
          score = s;
          hitTagMode = tq.tagMode;
        }
      }
      // 仅 ≥6 字较长台词且非显式无对白镜才允许回退匹配未加引号正文，杜绝「走！/小心！/快走！」撞上动作词误判已拍
      if (score < 0.72 && normDlg.length >= 6 && !sh.explicitMuteNoQuote) {
        const fallbackScore = bigramOverlap(normDlg, sh.normAll);
        if (fallbackScore > score) {
          score = fallbackScore;
          const partHit = sh.taggedQuotes.find(tq =>
            tq.tagMode !== 'unknown'
            && tq.normInner.length >= 3
            && (normDlg.includes(tq.normInner) || bigramOverlap(tq.normInner, normDlg) >= 0.55),
          );
          hitTagMode = partHit ? partHit.tagMode : 'unknown';
        }
      }
      if (!best || score > best.score) best = { seg: sh.seg, collapsed: sh.collapsed, score, hitTagMode };
    }

    const threshold = normDlg.length <= 4 ? 0.85 : 0.68;
    if (best && best.score >= threshold) {
      matched.push({ ...d, matchedSeg: best.seg, score: Number(best.score.toFixed(2)), hitTagMode: best.hitTagMode });
      if (!best.collapsed && d.category === '闭口心声' && best.hitTagMode === '画内开口') {
        secrecyErrors.push(
          `[闭口OS误改开口P0] 剧本 L${d.lineNo}「${d.speaker}〔${d.mode}〕${d.spoken}」在分镜 ${best.seg} 中被标为 [画内开口]（极易导致角色错误张嘴并向公播泄密！）`,
        );
      }
    } else {
      missing.push({
        lineNo: d.lineNo,
        scene: `场 ${d.sceneIndex}`,
        speaker: d.speaker,
        category: d.category,
        spoken: d.spoken,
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
    danmakuIntrusionLines: parsed.danmakuIntrusionLines || [],
    secrecyErrors,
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
  const exemptSpokenNorms = [];
  const normDlg = s => String(s ?? '').replace(PUNCT_RE, '').toLowerCase();
  for (const item of exemptList) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      exemptLineNos.add(item);
    } else if (typeof item === 'string') {
      const lm = item.trim().match(/^L?(\d+)$/iu);
      if (lm) exemptLineNos.add(Number(lm[1]));
      else if (normDlg(item)) exemptSpokenNorms.push(normDlg(item));
    } else if (item && typeof item === 'object') {
      if (item.retainedShot && !retainedShots.includes(String(item.retainedShot).trim())) {
        retainedShots.push(String(item.retainedShot).trim());
      }
      if (Number.isFinite(Number(item.lineNo))) exemptLineNos.add(Number(item.lineNo));
      if (item.spoken && normDlg(item.spoken)) exemptSpokenNorms.push(normDlg(item.spoken));
    }
  }
  if (exemptLineNos.size === 0 && exemptSpokenNorms.length === 0) {
    return { valid: false, reason: '局部补拍豁免清单未解析到任何有效台词行号（如 L12）或台词原文' };
  }
  return { valid: true, retainedShots, exemptLineNos, exemptSpokenNorms };
}

function isDialogueExemptByManifest(missingItem, exemption) {
  if (!exemption?.valid) return false;
  if (exemption.exemptLineNos.has(missingItem.lineNo)) return true;
  const norm = String(missingItem.spoken ?? '').replace(PUNCT_RE, '').toLowerCase();
  if (!norm) return false;
  return exemption.exemptSpokenNorms.some(ex => ex === norm || (ex.length >= 6 && norm.includes(ex)));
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
  const enableOiioii = syncPolicy.enableOiiOii !== false;
  const items = [];
  for (const sh of ep.shots) {
    if (epFilter && !matchesEpisodeFilter(sh.seg, ep.episode || '', epFilter)) continue;
    const dest = routeVideoShotPlatform({
      duration: sh.duration,
      targetChannel: sh.targetChannel,
      allowShortInToonflow: sh.allowShortInToonflow,
      enableOiioii,
    });
    const isOi = dest === 'oiioii';
    let modelTuple = sh.model;
    if (typeof modelTuple === 'string') {
      try { modelTuple = JSON.parse(modelTuple); } catch { /* keep */ }
    }
    const unpackedModel = Array.isArray(modelTuple) ? (modelTuple[1] || modelTuple[0] || '') : String(modelTuple || '');
    const isMagi = isOi && (
      /^1080p$/iu.test(String(sh.resolution || '').trim())
      || /magi[-_]?2/iu.test(`${unpackedModel} ${sh.targetChannel || ''}`)
    );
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
      if (mt === 'audio' && abs && fs.existsSync(abs) && /\.(?:wav|mp3|m4a)$/iu.test(abs)) {
        try { audioSec = probeAudioDurationSeconds(abs); } catch { /* ignore */ }
      }
      return {
        tag,
        mediaType: mt,
        file: rel ? path.basename(rel) : '',
        rel,
        isClear4View: mt === 'image' && isClear4ViewPath(rel, syncPolicy.clear4ViewPatterns),
        isWebp: mt === 'image' && /\.webp$/iu.test(rel),
        isKeyFrame: /(?:^|[_-])KF[_-]/iu.test(path.basename(rel)),
        audioSec,
      };
    });

    items.push({
      sourceKind: isOi ? 'oiioii_composition' : 'toonflow_canvas',
      seg: sh.seg,
      title: sh.title ? `${sh.seg}｜${sh.title}` : sh.seg,
      channel: isOi ? (isMagi ? 'oiioii_magi2' : 'oiioii_seedance25') : 'toonflow_seedance25',
      modelLabel: isOi ? (isMagi ? 'OiiOii Magi-2' : 'OiiOii Seedance 2.5') : `Toonflow ${unpackedModel || 'Seedance 2.5'}`,
      duration: sh.duration,
      resolution: sh.resolution,
      slotSyntax: isOi ? '@图片k/@音频m' : '{{ref k}}',
      status: 'empty',
      allowShortSeedance: Boolean(sh.allowShortInToonflow),
      collapsed: false,
      refs,
      prompt: normalizeLF(isOi ? sh.oiioiiPrompt : sh.toonflowPrompt).trim(),
      rawData: { ep: ep.episode, ownerTag: ep.ownerTag, targetChannel: sh.targetChannel },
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
        sceneChMap.set(sc.index, [Math.min(...scRanges.map(([s]) => s)), Math.max(...scRanges.map(([, e]) => e))]);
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
      const scHit = `${it.seg || ''} ${it.title || ''}`.match(/(?:^|[_\-\s|｜【\[])(?:SC|场)\s*0*(\d+)(?=$|[_\-\s|｜】\]])/iu);
      if (scHit && sceneChMap.has(Number(scHit[1]))) {
        sceneCh = sceneChMap.get(Number(scHit[1]));
      }
    }

    if (isHeadlessMannequinAsset(stripDialogueQuotes(it.prompt || ''))) {
      rep.errors.push(`[无头人台送模阻断P0] ${it.seg} 提示词引用了仅供静态换装叠图的无头空气人台/衣架服装图，严禁直接送入视频模型`);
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

  const seq = auditSequenceDirecting(shotReports, items);
  warnings.push(...seq.warnings);

  let scriptReconcile = null;
  if (scriptAbs) {
    if (!fs.existsSync(scriptAbs)) throw Error(`找不到对账分场剧本：${scriptAbs}`);
    scriptReconcile = reconcileScriptWithStoryboard(scriptText, items, syncPolicy, parsedScriptForScenes);
    errors.push(...scriptReconcile.secrecyErrors);
    if (scriptReconcile.danmakuIntrusionLines?.length > 0) {
      for (const dm of scriptReconcile.danmakuIntrusionLines) {
        errors.push(
          `[弹幕混入正场P0] 剧本 L${dm.lineNo}（场 ${dm.sceneIndex}）将公播弹幕角色「${dm.speaker}〔${dm.mode}〕」直接写进正场对白，必须迁入 \`> **后期公播弹幕层**\` 防污染音色盘点与漏拍对账`,
        );
      }
    }
    if (scriptReconcile.missingCount > 0) {
      const exemptHits = [];
      const unexemptMissing = [];
      for (const m of scriptReconcile.missingDialogues) {
        if (parsedExemption?.valid && isDialogueExemptByManifest(m, parsedExemption)) {
          exemptHits.push(m);
        } else {
          unexemptMissing.push(m);
        }
      }
      scriptReconcile.exemptCount = exemptHits.length;
      scriptReconcile.unexemptMissingCount = unexemptMissing.length;
      if (parsedExemption?.valid) {
        scriptReconcile.retainedShots = parsedExemption.retainedShots;
      }
      if (unexemptMissing.length > 0) {
        const preview = unexemptMissing
          .slice(0, 5)
          .map(m => `L${m.lineNo}(${m.speaker}/${m.category}：「${m.spoken.slice(0, 14)}」)`)
          .join('；');
        const more = unexemptMissing.length > 5 ? ` 等共 ${unexemptMissing.length} 句` : '';
        errors.push(
          `[剧本台词漏拍阻断P0] 剧本台词覆盖率 ${scriptReconcile.coveragePct}%（未匹配 ${unexemptMissing.length}/${scriptReconcile.totalScriptDialogues} 句）：${preview}${more}（整集必须 100% 覆盖；局部补拍须通过 --豁免清单 提供明确的留用镜头与台词清单）`,
        );
      } else if (exemptHits.length > 0) {
        warnings.push(
          `[局部补拍留用豁免] 本批未重拍的 ${exemptHits.length} 句剧本台词已由豁免清单声明留用老片（留用镜头：${parsedExemption.retainedShots.join('、')}）`,
        );
      }
    }
  }

  const activeReports = shotReports.filter(r => !r.collapsed);
  const magiCount = activeReports.filter(r => r.isMagi).length;
  const seedanceCount = activeReports.length - magiCount;

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    来源类型: sourceKind,
    来源路径: sourceLabel || (projectDir && sourceAbs ? path.relative(projectDir, sourceAbs).replace(/\\/g, '/') : (sourceAbs || '')),
    统计: {
      总镜数: items.length,
      待检镜数: activeReports.length,
      总时长秒: seq.metrics.totalDurationSec ?? 0,
      通道分布: { Magi2短镜: magiCount, Seedance长段或其他: seedanceCount },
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
    `- **双端分布**：Magi-2 短镜 ${report.统计.通道分布.Magi2短镜} 条 ｜ Seedance/其他 ${report.统计.通道分布.Seedance长段或其他} 条`,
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
  lines.push('## 逐镜指标速览', '', '| 段号 | 时长 | 字数 | 台词/均速 | 子窗峰值 | 景别/运镜 | P0/P1 |', '| :--- | :-: | :-: | :-: | :-: | :---: | :-: |');
  for (const s of report.逐镜明细) {
    const pk = s.peakSubWindow ? `${s.peakSubWindow.range} (${s.peakSubWindow.rate})` : '—';
    lines.push(`| ${s.seg} | ${s.duration ?? '?'}s | ${s.promptChars} | ${s.spokenChars}字 / ${s.overallRate ?? '—'} | ${pk} | ${s.shotSize || '—'} / ${s.cameraMove || '—'} | ${s.errors.length} / ${s.warnings.length} |`);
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
