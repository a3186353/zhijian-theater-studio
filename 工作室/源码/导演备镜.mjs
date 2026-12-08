import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import { discoverToonflowWorkspace, probeAudioDurationSeconds } from './同步检查.mjs';
import { isClear4ViewPath, MAX_REF_AUDIO_SECONDS } from './verify_all_sync.mjs';
import { DEFAULT_PROMPT_POLICY } from './镜头正文.mjs';
import { 提取按需知识卡 } from './编剧备稿.mjs';
import { countPureSpokenChars, loadProjectSyncPolicy, normalizeLF, parseDialogueLine } from './盲审打包与回填.mjs';
import {
  filterStageValidImages,
  inferEpisodeAndChapterContext,
  isDanmakuSpeaker,
  isPrivateVoiceMode,
  loadAdoptedStateLedger,
  naturalCompare,
  resolvePrevEpisodeFromLedger,
} from './连戏与批处理门禁.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const FOOTER_H2_RE = /^(?:[一二三四五六七八九十]+[、.．]\s*)?(?:后期公播弹幕层|(?:2D\s*)?(?:飘字)?弹幕(?:层|清单|表)?|集末状态|原著.*对照|知识库挑卡)/u;
const NON_SCENE_H2_RE = /^(?:[一二三四五六七八九十]+[、.．]\s*)?(?:改编总览|全集总览|本集总览|本集信息|人物关系|角色列表|登场人物|场次总表|分场总表|背景设定|设定说明|制作说明|创作说明|附录|备注)/u;
const H3_SCENE_RE = /^###\s+(?:【?\s*场\s*\d+|第\s*\d+\s*场)/u;
const SILENT_ACTION_RE = /\[动作默演约\s*(\d+(?:\.\d+)?)(?:\s*[—\-–~至]\s*(\d+(?:\.\d+)?))?\s*s\]/giu;
const DRAMA_TAG_RE = /\[(视觉锚点|情感锚点|视觉倒计时|上帝视角\/信息差|伏笔特写|伏笔回收|跨界余震|原著金句回归)[^\]]*\]/gu;

const UI_SIGNBOARD_RE = /光幕|全息|面板|鉴别(?:框|面板|字卡|光幕|结果|界面)|识别(?:框|面板|字卡|光幕|结果|界面)|牌匾|大匾|标牌|字样|大字|结算|抽奖|提示框|字幕卡/u;
const FINE_HAND_PROP_RE = /执筷|夹起(?:菜|肉|鱼|饭|冷饭|饺|筷|丸|块|片|粒|豆|花生|果|炭|火炭|余烬)|夹菜|递上名片|递名片|签字|写字|藤扣|鞋带|解扣|(?:塞进|捏碎|按入|翻开|揭开|推过|推回|拨进|按住|压住)[^，。；\n]{0,8}(?:票|卡|纸|信|单|册|账|页|盒|瓶|盖|扣|栓|针|线|匙|钥匙|戒指|玉佩|徽章|芯片|引信|火折|竹签|药丸|果核)/u;
const VFX_CUE_RE = /扫光|光柱|双螺旋|声呐|涟漪|波纹|流光|金幕|星环|法阵|预警微光|微光掠过|能量|星尘|闪电|火光暴涨/u;
const CROWD_CHEER_RE = /欢呼|呐喊|相拥|沸腾|齐声|人群|官兵.*喊|群众|鼓掌/u;
const B_TRACK_CUE_RE = /搏杀|智杀|猎杀|绝杀|高潮|对决|生死|爆发|奇观|闪回|断章|决裂|牺牲|反杀|核弹|重击|催泪|泪点|摊牌|情感锚点|诀别|离别|认亲|重逢|团聚|守夜|忍泪|暗涌|试探|博弈|抉择|两难|撕心|哭喊|生离死别|剥离|崩溃|狂欢|破万|授匾|敬礼|功臣|泪崩|嘶吼/u;

const IGNORE_ASSET_DIRS = new Set(['02_回片', '已完结画布', '回收站', '.pipeline-cache', '废片', '备份', '淘汰', 'node_modules']);

function classifyDialogueMode(speaker, mode) {
  const sp = String(speaker || '');
  const md = String(mode || '');
  if (/宇宙意志|法则|公告/u.test(sp)) return '画外公告';
  if (/系统|向导|提示/u.test(sp)) return '画外系统';
  if (isPrivateVoiceMode(md)) return '闭口心声';
  if (/画外|广播/u.test(md)) return '画外声源';
  return '画内开口';
}

function extractSpeechPolicy() {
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

/**
 * 解析纯戏剧分场剧本，产出导演案头拆解结构（场次、戏眼、必拍因果、台词硬时长账、4 红线与片内直出预判）。
 */
export function parseScriptForDirector(scriptText, syncPolicy = {}) {
  const lf = normalizeLF(scriptText);
  const lines = lf.split('\n');
  const speechPolicy = extractSpeechPolicy();

  let title = '';
  const topNotes = [];
  const scenes = [];
  const danmakuLayerLines = [];
  const danmakuIntrusionLines = [];
  const endStateLines = [];

  let curScene = null;
  let sectionMode = 'header'; // header | scene | danmaku | end_state | footer_other
  let inInlineDanmaku = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!title && /^#\s+(.+)$/u.test(trimmed)) {
      title = trimmed.replace(/^#\s+/u, '').trim();
      continue;
    }

    const h2 = trimmed.match(/^##\s+(.+)$/u);
    const h3Scene = !h2 && H3_SCENE_RE.test(trimmed) ? trimmed.replace(/^###\s+/u, '').trim() : null;
    if (h2 || h3Scene) {
      inInlineDanmaku = false;
      const heading = h2 ? h2[1].trim() : h3Scene;
      if (h2 && /^(?:[一二三四五六七八九十]+[、.．]\s*)?后期公播弹幕层/u.test(heading)) {
        sectionMode = 'danmaku';
        curScene = null;
      } else if (h2 && /^(?:[一二三四五六七八九十]+[、.．]\s*)?集末状态/u.test(heading)) {
        sectionMode = 'end_state';
        curScene = null;
      } else if (h2 && (FOOTER_H2_RE.test(heading) || NON_SCENE_H2_RE.test(heading))) {
        sectionMode = scenes.length === 0 ? 'header' : 'footer_other';
        curScene = null;
      } else if (h2 && /^分场正文|^正剧正文|^剧本正文/u.test(heading)) {
        sectionMode = 'header';
        curScene = null;
      } else {
        sectionMode = 'scene';
        curScene = {
          index: scenes.length + 1,
          heading,
          eyeAndIrony: '',
          causalChain: '',
          dramaAnchors: '',
          tags: [],
          dialogues: [],
          silentActionMarks: [],
          silentActionSec: 0,
          bodyLines: [],
        };
        scenes.push(curScene);
      }
      continue;
    }

    if (sectionMode === 'header') {
      if (trimmed.startsWith('>')) topNotes.push(trimmed.replace(/^>\s*/u, '').trim());
      continue;
    }
    if (sectionMode === 'danmaku') {
      if (trimmed) danmakuLayerLines.push(trimmed);
      continue;
    }
    if (sectionMode === 'end_state') {
      if (trimmed) endStateLines.push(trimmed);
      continue;
    }
    if (sectionMode !== 'scene' || !curScene) continue;

    // 场内嵌套引用块形式的后期公播弹幕层（标准分场剧本模板写法）
    if (inInlineDanmaku) {
      if (!trimmed) {
        inInlineDanmaku = false;
        continue;
      }
      if (trimmed.startsWith('>')) {
        const inner = trimmed.replace(/^>\s*/u, '').trim();
        if (inner) danmakuLayerLines.push(`[场 ${curScene.index}] ${inner}`);
        continue;
      }
      inInlineDanmaku = false;
    }

    // 场头元信息与场内弹幕头
    const metaMatch = trimmed.match(/^>\s*\*\*([^*]+)\*\*[：:\s]*(.*)$/u);
    if (metaMatch) {
      const k = metaMatch[1].trim();
      const v = metaMatch[2].trim();
      if (/后期公播弹幕层/u.test(k)) {
        inInlineDanmaku = true;
        if (v) danmakuLayerLines.push(`[场 ${curScene.index}] ${v}`);
        continue;
      }
      if (/戏眼|认知差/u.test(k)) curScene.eyeAndIrony = curScene.eyeAndIrony ? `${curScene.eyeAndIrony}；${v}` : v;
      else if (/必拍因果/u.test(k)) curScene.causalChain = curScene.causalChain ? `${curScene.causalChain}；${v}` : v;
      else if (/戏剧锚点/u.test(k)) curScene.dramaAnchors = curScene.dramaAnchors ? `${curScene.dramaAnchors}；${v}` : v;
      for (const tm of v.matchAll(DRAMA_TAG_RE)) {
        if (!curScene.tags.includes(tm[0])) curScene.tags.push(tm[0]);
      }
      continue;
    }

    // 兼容无标题直写 `> - 无声滚动/有声...` 的场内弹幕行，避免污染场次正文红线
    if (/^>\s*-\s*(?:无声(?:滚动)?|有声(?:[\s`：:（(\[【]|弹幕))/u.test(trimmed)) {
      const inner = trimmed.replace(/^>\s*/u, '').trim();
      if (inner) danmakuLayerLines.push(`[场 ${curScene.index}] ${inner}`);
      continue;
    }

    if (!trimmed) continue;
    curScene.bodyLines.push(trimmed);

    for (const tm of trimmed.matchAll(DRAMA_TAG_RE)) {
      if (!curScene.tags.includes(tm[0])) curScene.tags.push(tm[0]);
    }
    for (const sm of trimmed.matchAll(SILENT_ACTION_RE)) {
      const a = Number(sm[1]);
      const b = sm[2] !== undefined ? Number(sm[2]) : a;
      const mid = Number(((a + b) / 2).toFixed(2));
      curScene.silentActionMarks.push({ lineNo: i + 1, raw: sm[0], sec: mid });
      curScene.silentActionSec = Number((curScene.silentActionSec + mid).toFixed(2));
    }

    const dlg = parseDialogueLine(trimmed);
    if (dlg && dlg.spoken) {
      if (isDanmakuSpeaker(dlg.speaker, dlg.mode, syncPolicy)) {
        danmakuIntrusionLines.push({
          lineNo: i + 1,
          sceneIndex: curScene.index,
          speaker: dlg.speaker,
          mode: dlg.mode,
          spoken: dlg.spoken,
        });
        danmakuLayerLines.push(`[场 ${curScene.index} · ⚠️正场混入待迁弹幕 L${i + 1}] **${dlg.speaker}〔${dlg.mode}〕**「${dlg.spoken}」`);
        continue;
      }
      const pureChars = countPureSpokenChars(dlg.spoken);
      const category = classifyDialogueMode(dlg.speaker, dlg.mode);
      const isOffCam = category !== '画内开口';
      const maxBreath = isOffCam ? speechPolicy.offCamMaxChars : speechPolicy.onCamMaxChars;
      curScene.dialogues.push({
        lineNo: i + 1,
        speaker: dlg.speaker,
        mode: dlg.mode,
        category,
        spoken: dlg.spoken,
        pureChars,
        minSecNormal: Number((pureChars / speechPolicy.normalCps).toFixed(2)),
        minSecSlow: Number((pureChars / speechPolicy.slowCps).toFixed(2)),
        breathExceeded: pureChars > maxBreath,
        breathLimit: maxBreath,
      });
    }
  }

  // 逐场推导导演预判（A/B 轨、4 条拆短红线、片内四要素直出）
  const speakerStats = new Map();
  let totalDialogues = 0;
  let totalSpokenChars = 0;
  let totalSilentActionSec = 0;
  let totalMinSpeechSec = 0;

  const analyzedScenes = scenes.map(sc => {
    const fullText = [sc.heading, sc.eyeAndIrony, sc.causalChain, sc.dramaAnchors, ...sc.bodyLines].join('\n');
    const bodyOnly = sc.bodyLines.join('\n');
    const sceneSpokenChars = sc.dialogues.reduce((s, d) => s + d.pureChars, 0);
    const sceneMinSpeechSec = Number(sc.dialogues.reduce((s, d) => s + d.minSecNormal, 0).toFixed(2));
    const onCamDialogues = sc.dialogues.filter(d => d.category === '画内开口');
    const onCamSpeakers = [...new Set(onCamDialogues.map(d => d.speaker))];

    const redlines = [];
    if (/[×↔→]/u.test(sc.heading)) redlines.push('红线①跨异地切场（分场地拆 <20s 短镜）');
    if (FINE_HAND_PROP_RE.test(bodyOnly)) redlines.push('红线②精细手部/小道具交互（单拆 4–7s 稳镜）');
    if (UI_SIGNBOARD_RE.test(bodyOnly)) redlines.push('红线③汉字牌匾或带字 3D UI（单卡稳镜，禁双 UI 塞同镜）');
    if (onCamSpeakers.length >= 3 || onCamDialogues.length >= 4) {
      redlines.push(`红线④高频多角交替口型（${onCamSpeakers.length} 角 / ${onCamDialogues.length} 句画内开口，近景/特写吃重口型镜宜拆短保 ≤30°）`);
    }

    const directIo = [];
    if (UI_SIGNBOARD_RE.test(bodyOnly)) directIo.push('片内 UI/牌匾带字直出');
    if (VFX_CUE_RE.test(bodyOnly)) directIo.push('片内原生特效直出');
    if (sc.dialogues.some(d => d.category === '画外系统')) directIo.push('系统提示音直出');
    if (sc.dialogues.some(d => d.category === '闭口心声')) directIo.push('主角闭口 OS 直出');
    if (sc.dialogues.some(d => d.category === '画外公告')) directIo.push('宇宙意志/宏大公告直出');
    if (CROWD_CHEER_RE.test(bodyOnly)) directIo.push('群众中文欢呼（必写具体中文短句＋锁国人同性音色）');

    const suggestedTrack = B_TRACK_CUE_RE.test(fullText) ? 'B 轨（高光反差）' : 'A 轨（快爽稳态）';
    const recommendedCards = [];
    if (sc.index === 1) recommendedCards.push('卡51');
    if (/巨兽|凶兽|怪兽|巨蟒|巨熊|妖兽|兽潮|庞然(?:大物|巨兽|黑牙)|(?:体长|身高)逾?[两三四五六七八九十\d]+\s*米|(?:千斤|百千克|七百千克)[^。！？\n]{0,12}(?:兽|猪|熊|蟒|鳄|鹰|狼|怪)/u.test(fullText)) {
      recommendedCards.push('卡41', '卡42');
    }
    if (/突刺|挥砍|搏杀|猎杀|反杀|撞断|对决|绝杀/u.test(fullText)) recommendedCards.push('卡40', '卡43');
    if (/对峙|谈判|试探|摊牌|逼选|博弈/u.test(fullText)) recommendedCards.push('卡13');
    if (/搜身|卸武|包扎|止血|窄舱|窄岩|贴耳|呼吸拂过|呼吸压迫|眼神拉丝|扣住手?腕/u.test(fullText)) recommendedCards.push('卡50');
    if (/倒计时|分钟内|时限|截标/u.test(fullText)) recommendedCards.push('卡46');
    if (/饥饿|挨饿|断粮|让粮|让食|空碗|半块干粮/u.test(fullText)) recommendedCards.push('卡32');
    else if (/遗物|旧照|信物|情感锚点|忍泪|相拥而泣/u.test(fullText)) recommendedCards.push('卡48');
    if (redlines.length > 0 || directIo.length > 0) recommendedCards.push('卡53');
    const uniqueRecCards = [...new Set(recommendedCards)];
    const estSceneMinSec = Number((sceneMinSpeechSec + sc.silentActionSec + sc.dialogues.length * 0.45).toFixed(1));
    const estSceneMaxSec = Number((sceneMinSpeechSec * 1.25 + sc.silentActionSec + sc.dialogues.length * 0.75 + 2).toFixed(1));

    for (const d of sc.dialogues) {
      const prev = speakerStats.get(d.speaker) || { speaker: d.speaker, lines: 0, chars: 0, categories: new Set() };
      prev.lines++;
      prev.chars += d.pureChars;
      prev.categories.add(d.category);
      speakerStats.set(d.speaker, prev);
    }

    totalDialogues += sc.dialogues.length;
    totalSpokenChars += sceneSpokenChars;
    totalSilentActionSec = Number((totalSilentActionSec + sc.silentActionSec).toFixed(2));
    totalMinSpeechSec = Number((totalMinSpeechSec + sceneMinSpeechSec).toFixed(2));

    return {
      ...sc,
      spokenChars: sceneSpokenChars,
      minSpeechSec: sceneMinSpeechSec,
      estRangeSec: [estSceneMinSec, estSceneMaxSec],
      onCamSpeakers,
      redlines,
      directIo,
      suggestedTrack,
      recommendedCards: uniqueRecCards,
    };
  });

  const speakers = [...speakerStats.values()]
    .map(s => ({ ...s, categories: [...s.categories] }))
    .sort((a, b) => b.chars - a.chars);

  let voicedDanmakuChars = 0;
  let voicedDanmakuCount = 0;
  for (const dmLine of danmakuLayerLines) {
    if (!/(?:^|\]\s*|-\s*)有声/u.test(dmLine) && !/有声(?:弹幕)?/u.test(dmLine)) continue;
    for (const qm of dmLine.matchAll(/「([^」]+)」|“([^”]+)”|"([^"]+)"/gu)) {
      const q = (qm[1] ?? qm[2] ?? qm[3] ?? '').trim();
      if (q) {
        voicedDanmakuChars += countPureSpokenChars(q);
        voicedDanmakuCount++;
      }
    }
  }
  const estDanmakuSec = voicedDanmakuChars > 0
    ? Number(((voicedDanmakuChars / speechPolicy.normalCps) + voicedDanmakuCount * 0.25).toFixed(2))
    : 0;
  // 有声弹幕须在无台词动作空窗独立单核接力（扣除约 35% 与已有动作默演重叠部分）
  const netDanmakuAddSec = Number((estDanmakuSec * 0.65).toFixed(2));

  const estTotalMinSec = Number((totalMinSpeechSec + totalSilentActionSec + netDanmakuAddSec + totalDialogues * 0.45).toFixed(1));
  const estTotalMaxSec = Number((totalMinSpeechSec * 1.25 + totalSilentActionSec + estDanmakuSec + totalDialogues * 0.75 + analyzedScenes.length * 2).toFixed(1));

  return {
    title: title || '未命名分场剧本',
    speechPolicy,
    topNotes,
    scenes: analyzedScenes,
    speakers,
    danmakuLayerLines,
    danmakuIntrusionLines,
    endStateLines,
    totals: {
      sceneCount: analyzedScenes.length,
      dialogueCount: totalDialogues,
      spokenChars: totalSpokenChars,
      voicedDanmakuCount,
      voicedDanmakuChars,
      silentActionSec: totalSilentActionSec,
      minSpeechSec: totalMinSpeechSec,
      estEpisodeSecRange: [estTotalMinSec, estTotalMaxSec],
      breathExceededCount: analyzedScenes.reduce((s, sc) => s + sc.dialogues.filter(d => d.breathExceeded).length, 0),
    },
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
  // 去掉通用中文职务/声域前缀保留核心称谓（零特定剧目硬编码，不做盲目 2 字切片防目录串匹）
  const stripped = baseNoParen.replace(/^(?:系统|广播|现场|播报|青年|老年|年轻|中年|画外)/u, '').trim();
  if (stripped.length >= 2) tokens.add(stripped);
  return [...tokens].filter(t => t.length >= 2);
}

/**
 * 通用扫描项目本地角色卡、视觉拆分单图/送模四视图与精裁音色母版（零特定剧目硬编码）。
 */
export function scanProjectDirectorAssets(projectDir, speakers = [], explicitWorkspace = null, stageContext = {}) {
  const syncPolicy = loadProjectSyncPolicy(projectDir);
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
    const allFiles = walkFilesFiltered(workspaceDir, 6);
    for (const abs of allFiles) {
      const ext = path.extname(abs).toLowerCase();
      const rel = path.relative(workspaceDir, abs).replace(/\\/g, '/');
      const base = path.basename(abs);
      if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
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
    const cardHit = roleCards.find(f => matchBy(f, baseTokens)) || null;
    const tokens = [...baseTokens];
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
    const onlyClear4v = matchedImgs.length > 0 && rawSafeImgs.length === 0 && matchedImgs.some(f => f.isClear4v);
    const onlyWrongStage = rawSafeImgs.length > 0 && safeImgs.length === 0 && blockedByStage.length > 0;
    const matchedAudios = audioFiles.filter(f => matchName(f.base) || matchParentDir(f.rel));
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

    const gaps = [];
    if (!isOffscreenVoiceOnly && safeImgs.length === 0) {
      if (onlyWrongStage) {
        gaps.push(`缺当前阶段合规造型图（已拦截跨阶段旧/未来定妆：${blockedByStage.map(b => b.file).slice(0, 2).join('、')}）`);
      } else {
        gaps.push(onlyClear4v ? '仅有未拆清晰四视图（须跑 制作送模四视图.mjs --split）' : '缺可用角色参考图');
      }
    }
    if (!preferredAudio) gaps.push('缺音色母版（如走原生直出须先精裁 ≤15s 样音）');
    if (audioOverLimit) gaps.push(`音色样音超限 (${preferredAudio.sec}s > ${MAX_REF_AUDIO_SECONDS}s)`);

    return {
      speaker: sp.speaker,
      lines: sp.lines,
      chars: sp.chars,
      categories: sp.categories,
      roleCard: cardHit,
      visualCount: safeImgs.length,
      faceRef: splitFace ? splitFace.base : (safeImgs[0]?.base || null),
      audioRef: preferredAudio ? `${preferredAudio.base}${preferredAudio.sec !== null ? ` (${preferredAudio.sec}s)` : ''}` : null,
      ready: gaps.length === 0,
      gaps,
    };
  });

  return {
    workspaceRel: workspaceDir ? path.relative(projectDir, workspaceDir).replace(/\\/g, '/') : null,
    totalImages: imageFiles.length,
    totalAudios: audioFiles.length,
    totalUiAssets: uiFiles.length,
    speakerReadiness,
  };
}

/**
 * CLI 入口能力：`导演 备镜包` —— 从纯戏剧分场剧本一键生成导演案头拆解、硬时长账、4 红线预判与资产就绪盘点包。
 */
export function 生成导演备镜包(ctx, r = {}) {
  const scriptAbs = 解析项目输入路径(ctx.dir, r.剧本, '请通过 --剧本 指定纯戏剧分场剧本文件路径。');
  if (!fs.existsSync(scriptAbs)) throw Error(`找不到分场剧本文件：${scriptAbs}`);
  const scriptRel = path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/');
  const scriptText = fs.readFileSync(scriptAbs, 'utf8');

  const outAbs = r.输出 ? 安全输出路径(ctx.dir, r.输出) : null;
  const pickedKb = r.挑卡 ? 提取按需知识卡(ctx.dir, r.挑卡, outAbs ? path.dirname(outAbs) : ctx.dir, { strict: true }) : { picked: [], missing: [], sections: [] };

  const syncPolicy = loadProjectSyncPolicy(ctx.dir);
  const stageContext = inferEpisodeAndChapterContext({ scriptText, epHint: scriptRel });
  const parsed = parseScriptForDirector(scriptText, syncPolicy);
  const assets = scanProjectDirectorAssets(ctx.dir, parsed.speakers, r.工作区 || null, stageContext);
  const stateBundle = loadAdoptedStateLedger(ctx, { allowLegacyCompact: true });
  const prevStateResolved = resolvePrevEpisodeFromLedger(stateBundle, {
    prevEpHint: r.上集 ?? null,
    currentEpNum: stageContext.epNum,
    minCh: stageContext.minCh,
  });
  const prevState = prevStateResolved.matchedRow ? prevStateResolved.matchedRow.raw.trim() : null;
  const prevStateLabel = prevStateResolved.targetHint || r.上集 || '';
  const allRecommendedCards = [...new Set(parsed.scenes.flatMap(sc => sc.recommendedCards || []))];

  const spPol = parsed.speechPolicy;
  const lines = [
    `# ${ctx.id} 导演案头备镜包｜${parsed.title}`,
    '',
    `- **依据剧本**：\`${scriptRel}\``,
    `- **场次与体量**：共 **${parsed.totals.sceneCount}** 场 ｜ 正场有声台词 **${parsed.totals.dialogueCount}** 句 / **${parsed.totals.spokenChars}** 纯汉字 ｜ 默演标记累计 **${parsed.totals.silentActionSec}s**`,
    `- **硬时长容量预估**：说话最低净窗 **${parsed.totals.minSpeechSec}s**（按策略常态中值 ${spPol.normalCps} 字/秒）＋ 默演与呼吸余量 ➔ 建议总成片落位 **${parsed.totals.estEpisodeSecRange[0]}–${parsed.totals.estEpisodeSecRange[1]}s**`,
    `- **本地资产扫描**：工作区 \`${assets.workspaceRel || '未发现 Toonflow 工作区'}\`（图 ${assets.totalImages} / 音 ${assets.totalAudios} / UI ${assets.totalUiAssets}）｜待补资产角色 **${assets.speakerReadiness.filter(s => !s.ready).length}** 位`,
    ...(allRecommendedCards.length > 0 ? [`- **外置知识卡按需路由**：推荐 \`--挑卡 ${allRecommendedCards.map(c => c.replace(/^卡/u, '')).join(',')}\`（已调取：${pickedKb.picked.length ? pickedKb.picked.join('、') : '未显式传入'}）`] : []),
    ...(parsed.totals.breathExceededCount > 0 ? [`- **⚠️ 气口预警**：剧本含 **${parsed.totals.breathExceededCount}** 句超气口长句（画内 >${spPol.onCamMaxChars} 字或画外/OS >${spPol.offCamMaxChars} 字），拆镜时须留气口或拆子拍防爆窗`] : []),
    ...(parsed.danmakuIntrusionLines.length > 0 ? [`- **⚠️ 弹幕格式纠偏**：检测到 **${parsed.danmakuIntrusionLines.length}** 句公播弹幕角色误写进正场对白（已自动隔离至第四节弹幕清单，请挪回剧本 \`> **后期公播弹幕层**\` 块）`] : []),
    ...(prevState ? [`- **上集 STATE 结余（${prevStateLabel}｜来源：\`${prevStateResolved.entry?.name || 'STATE'}\`）**：${prevState}`] : []),
    '',
    '---',
    '',
    '## 一、逐场导演拆解与双端分流预判',
    '',
    '| 场次 | 建议轨别 | 台词（句/字/净窗） | 默演 | 建议时长 | 片内直出四要素 | 4 条拆短红线预判 |',
    '| :-: | :---: | :---: | :-: | :---: | :--- | :--- |',
  ];

  for (const sc of parsed.scenes) {
    lines.push(
      `| 场 ${sc.index} | ${sc.suggestedTrack} | ${sc.dialogues.length}句 / ${sc.spokenChars}字 / ${sc.minSpeechSec}s | ${sc.silentActionSec}s | ${sc.estRangeSec[0]}–${sc.estRangeSec[1]}s | ${sc.directIo.length ? sc.directIo.join('；') : '常规同期声'} | ${sc.redlines.length ? sc.redlines.join('；') : '可评估打包 20–30s Seedance'} |`,
    );
  }

  lines.push('', '## 二、逐场戏眼、必拍因果与台词净窗明细', '');
  for (const sc of parsed.scenes) {
    lines.push(`### 场 ${sc.index}｜${sc.heading}`);
    if (sc.eyeAndIrony) lines.push(`- **戏眼与认知差**：${sc.eyeAndIrony}`);
    if (sc.causalChain) lines.push(`- **必拍因果链**：${sc.causalChain}`);
    if (sc.dramaAnchors) lines.push(`- **专属戏剧锚点**：${sc.dramaAnchors}`);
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

  lines.push('## 三、出场角色视觉图与直出音色母版就绪盘点', '');
  if (assets.speakerReadiness.length) {
    lines.push('| 说话人 | 台词量 | 声域 | 角色卡 | 视觉安全参考 | 音色样音（≤15.0s） | 就绪状态 |', '| :--- | :---: | :--- | :--- | :--- | :--- | :--- |');
    for (const sr of assets.speakerReadiness) {
      lines.push(
        `| ${sr.speaker} | ${sr.lines}句/${sr.chars}字 | ${sr.categories.join('/')} | ${sr.roleCard || '—'} | ${sr.faceRef ? `${sr.faceRef} (共${sr.visualCount}张)` : '—'} | ${sr.audioRef || '—'} | ${sr.ready ? '✅ 就绪' : `⚠️ ${sr.gaps.join('；')}`} |`,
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
    '## 六、导演案头待填骨架（动笔写词前先填完）',
    '',
    '### 6.1 单集视觉弧线与色彩脚本（4–6 段，确立唯一主峰）',
    '| 场次 / 色段 | 视觉强度 | 主色 → 辅色 | 物理光源与光比 | 换段触发动作 |',
    '| :--- | :---: | :--- | :--- | :--- |',
    ...parsed.scenes.map(sc => `| 场 ${sc.index} | 待定 | | | |`),
    '',
    '### 6.2 分场空间平面与 180° 轴线契约',
    '| 场次 | 画左固定地标 | 中景动线 | 画右目标/地标 | 主光来向 | 站位型（I/L/A/O）与观察侧 |',
    '| :-: | :--- | :--- | :--- | :---: | :--- |',
    ...parsed.scenes.map(sc => `| 场 ${sc.index} | | | | | |`),
    '',
    '### 6.3 写完实送提示词后必跑自动化体检',
    '```powershell',
    `node 工作室/入口/工作室.mjs 质检 分镜工程 --项目 ${ctx.id} --来源 <实送净稿目录或画布> --剧本 "${scriptRel}"`,
    '```',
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
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, markdown, 'utf8');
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
    资产盘点: {
      工作区: assets.workspaceRel,
      就绪说话人数: assets.speakerReadiness.filter(s => s.ready).length,
      待补说话人数: assets.speakerReadiness.filter(s => !s.ready).length,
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
      拆短红线: sc.redlines,
      推荐挑卡: sc.recommendedCards,
    })),
    输出文件: outRel,
    ...(outRel ? {} : { 备镜包正文: markdown }),
  };
}
