import fs from 'node:fs';
import path from 'node:path';
import { 写入派生文稿, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import { discoverToonflowWorkspace, probeAudioDurationSeconds } from './同步检查.mjs';
import { isClear4ViewPath, MAX_REF_AUDIO_SECONDS } from './同步检查.mjs';
import { 提取按需知识卡, 提取上集剧本末态 } from './编剧备稿.mjs';
import { loadProjectSyncPolicy } from './盲审打包与回填.mjs';
import { parseDialogueLine, parseScreenplayMarkdown } from './剧本解析.mjs';
import { describeEffectiveEpisodeRouting, isHappyWanOiioiiPolicy } from './分集派生与核验.mjs';
import {
  extractChapterRanges,
  filterStageValidImages,
  inferEpisodeAndChapterContext,
  loadAdoptedStateLedger,
  naturalCompare,
  resolvePrevEpisodeFromLedger,
} from './连戏与批处理门禁.mjs';

const UI_SIGNBOARD_RE = /光幕|全息|面板|鉴别(?:框|面板|字卡|光幕|结果|界面)|识别(?:框|面板|字卡|光幕|结果|界面)|牌匾|大匾|标牌|字样|大字|结算|抽奖|提示框|字幕卡/u;
const FINE_HAND_PROP_RE = /执筷|夹起(?:菜|肉|鱼|饭|冷饭|饺|筷|丸|块|片|粒|豆|花生|果|炭|火炭|余烬)|夹菜|递上名片|递名片|签字|写字|藤扣|鞋带|解扣|(?:塞进|捏碎|按入|翻开|揭开|推过|推回|拨进|按住|压住)[^，。；\n]{0,8}(?:票|卡|纸|信|单|册|账|页|盒|瓶|盖|扣|栓|针|线|匙|钥匙|戒指|玉佩|徽章|芯片|引信|火折|竹签|药丸|果核)/u;
const RIGID_WEAPON_IMPACT_RE = /(?:刺入|捅入|扎进|扎入|穿透|贯穿|劈断|撞断|崩断|折断|卡死在|卡滞在)[^。！？\n]{0,18}(?:咽喉|胸膛|肩胛|后臀|躯干|树干|岩壁|护盾|骨|甲|肉)|(?:硬木尖|枪尖|刀刃|剑刃)[^。！？\n]{0,12}(?:刺入|折断|崩断|贯穿)|拼刀|多回合搏杀/u;
const VFX_CUE_RE = /扫光|光柱|双螺旋|声呐|涟漪|波纹|流光|金幕|星环|法阵|预警微光|微光掠过|能量|星尘|闪电|火光暴涨/u;
const CROWD_CHEER_RE = /欢呼|呐喊|相拥|沸腾|齐声|人群|官兵.*喊|群众|鼓掌/u;
const B_TRACK_CUE_RE = /搏杀|智杀|猎杀|绝杀|高潮|对决|生死|爆发|奇观|闪回|断章|决裂|牺牲|反杀|核弹|重击|催泪|泪点|摊牌|情感锚点|诀别|离别|认亲|重逢|团聚|守夜|忍泪|暗涌|试探|博弈|抉择|两难|撕心|哭喊|生离死别|剥离|崩溃|狂欢|泪崩|嘶吼/u;
const YANYI_SCENE_RE = /颜艺|翻白眼|石化|瞳孔地震|下巴脱臼|风火轮|崩颜|老六|破功|夸张.*表情|梦游/u;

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
    .split(/[\n，。；！？]/u)
    .map(part => part.trim())
    .filter(part => part && !NEGATED_CLAUSE_RE.test(part))
    .join('\n');
}

/**
 * 基于唯一剧本解析器产出导演案头拆解结构（场次、戏眼、必拍因果、台词硬时长账、4 红线与片内直出预判）。
 */
export function parseScriptForDirector(scriptText, syncPolicy = {}) {
  const base = parseScreenplayMarkdown(scriptText, { syncPolicy });
  const speakerStats = new Map();

  const analyzedScenes = base.scenes.map(sc => {
    const signalText = extractSceneActionSignalText(sc);
    const bodyOnly = sc.bodyLines.join('\n');
    const sceneSpokenChars = sc.dialogues.reduce((s, d) => s + d.pureChars, 0);
    const sceneMinSpeechSec = Number(sc.dialogues.reduce((s, d) => s + d.minSecNormal, 0).toFixed(2));
    const onCamDialogues = sc.dialogues.filter(d => d.category === '画内开口');
    const onCamSpeakers = [...new Set(onCamDialogues.map(d => d.speaker))];

    const redlines = [];
    const longShotFit = [];
    const hardSplitPoints = [];
    const isScreenOrHolo = /演播室|曲面屏|三联屏|主屏|大屏|全息|连线/u.test(`${sc.heading}\n${bodyOnly}`);
    const hudCardHits = bodyOnly.match(/鉴别(?:卡|框|面板)|鉴定(?:卡|框|面板)|识别(?:框|面板)|结算(?:卡|面板)|属性面板|扫描卡/gu) || [];
    const hasPhysicalPlaque = /牌匾|大匾|标牌/u.test(bodyOnly);
    const hasFineHand = FINE_HAND_PROP_RE.test(bodyOnly);
    const hasRigidImpact = RIGID_WEAPON_IMPACT_RE.test(bodyOnly);

    if (/[×↔→]/u.test(sc.heading)) {
      redlines.push(
        isScreenOrHolo
          ? '红线①跨异地切场（演播室/全息优先用 HappyWan 喂齐双边参考直出「向屏直推＋硬切全屏同向快切，单子拍≥3–5s禁morph变形」；若≥4角防串脸分拍须标后期叠画）'
          : '红线①跨异地切场（HappyWan 可喂齐参考走动势硬切原生多镜；Seedance/旧通道或≥4角混战宜分场地拆短）',
      );
      if (isScreenOrHolo && onCamSpeakers.length <= 2) {
        longShotFit.push('演播室向屏直推快切/全息跨场同镜 12–22s');
      }
    }
    if (hasFineHand) {
      redlines.push('红线②精细手部/小道具交互（单拆 4–7s 稳镜）');
      hardSplitPoints.push('精细手部交互(4–7s)');
    }
    if (UI_SIGNBOARD_RE.test(bodyOnly)) {
      redlines.push('红线③汉字牌匾或带字 3D UI（单卡稳镜，禁双 UI 塞同镜）');
      if (hasPhysicalPlaque || hudCardHits.length >= 2) {
        hardSplitPoints.push('实体牌匾或多张带字UI(逐张单拆)');
      } else if (!hasRigidImpact && onCamSpeakers.length <= 1) {
        longShotFit.push('动作→单卡HUD亮3–5s柔收→主角决断一镜连拍 12–20s');
      }
    }
    if (onCamSpeakers.length >= 3 || onCamDialogues.length >= 4) {
      redlines.push(`红线④高频多角交替口型（${onCamSpeakers.length} 角 / ${onCamDialogues.length} 句画内开口，近景/特写吃重口型镜宜拆短保 ≤30°）`);
      if (onCamSpeakers.length >= 3) hardSplitPoints.push(`${onCamSpeakers.length}角开口防串音(拆≤2人镜)`);
    }
    if (onCamSpeakers.length >= 1 && onCamSpeakers.length <= 2 && onCamDialogues.length >= 2 && !hasRigidImpact && !hasFineHand) {
      longShotFit.push(`≤2角异声线交锋/正反打原生多镜 14–28s`);
    }
    if (hasRigidImpact) {
      redlines.push('红线⑤刚体接触（走位按场面分流，关键接触拆 3–5s 首尾帧双锁）');
      hardSplitPoints.push('刚体刺入/折断(拆3–5s FLF2V)');
    }
    if (!longShotFit.length && !hardSplitPoints.length) {
      longShotFit.push('同场连戏动作与呼吸留白 12–25s');
    }
    const hasYanYiWindow = YANYI_SCENE_RE.test(signalText);

    const directIo = [];
    if (UI_SIGNBOARD_RE.test(bodyOnly)) directIo.push('片内 UI/牌匾带字直出');
    if (VFX_CUE_RE.test(bodyOnly)) directIo.push('片内原生特效直出');
    if (sc.dialogues.some(d => d.category === '画外系统')) directIo.push('系统提示音直出');
    if (sc.dialogues.some(d => d.category === '闭口心声')) directIo.push('主角闭口 OS 直出');
    if (sc.dialogues.some(d => d.category === '画外公告')) directIo.push('世界广播/宏大公告直出');
    if (CROWD_CHEER_RE.test(bodyOnly)) directIo.push('群众中文欢呼/群戏现场人声直出（需中文台词时写明前景短句）');

    const suggestedTrack = B_TRACK_CUE_RE.test(signalText) ? 'B 轨（高光反差）' : 'A 轨（快爽稳态）';
    const recommendedCards = [];
    if (sc.index === 1) recommendedCards.push('卡51');
    if (CONTINUITY_HANDOFF_RE.test(signalText)) recommendedCards.push('卡61');
    if (/巨兽|凶兽|怪兽|巨蟒|巨熊|妖兽|兽潮|庞然(?:大物|巨兽)|(?:体长|身高)逾?[两三四五六七八九十\d]+\s*米|(?:千斤|百千克)[^。！？\n]{0,12}(?:兽|熊|蟒|鳄|鹰|狼|怪)/u.test(signalText)) {
      recommendedCards.push('卡41', '卡42');
    }
    if (/突刺|挥砍|搏杀|猎杀|反杀|撞断|对决|绝杀|追杀|空袭|围攻|混战/u.test(signalText)) recommendedCards.push('卡40', '卡43');
    if (/对峙|谈判|试探|摊牌|逼选|博弈/u.test(signalText)) recommendedCards.push('卡13');
    if (/搜身|卸武|包扎|止血|窄舱|窄岩|贴耳|呼吸拂过|呼吸压迫|眼神拉丝|扣住手?腕/u.test(signalText)) recommendedCards.push('卡50');
    if (/倒计时|分钟内|时限|截标/u.test(signalText)) recommendedCards.push('卡46');
    if (/饥饿|挨饿|断粮|让粮|让食|空碗|半块干粮/u.test(signalText)) recommendedCards.push('卡32');
    else if (/遗物|旧照|信物|情感锚点|忍泪|相拥而泣/u.test(signalText)) recommendedCards.push('卡48');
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

    return {
      ...sc,
      spokenChars: sceneSpokenChars,
      minSpeechSec: sceneMinSpeechSec,
      estRangeSec: [estSceneMinSec, estSceneMaxSec],
      onCamSpeakers,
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
    const blurredBody = safeImgs.find(f => /正面全身_(?:面部模糊|无五官|无脸)/iu.test(f.base))
      || safeImgs.find(f => /侧面全身_(?:面部模糊|无五官|无脸)/iu.test(f.base))
      || safeImgs.find(f => /正面全身|单人净底/iu.test(f.base))
      || safeImgs.find(f => /侧面全身/iu.test(f.base))
      || safeImgs.find(f => /背面全身/iu.test(f.base))
      || null;
    let firstChapter = null;
    let badgeRole = null;
    let cardDisplayName = null;
    if (cardHit) {
      try {
        const cardTxt = fs.readFileSync(path.join(roleCardsDir, cardHit), 'utf8');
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
            .replace(/^\d{3,4}\s*年(?:蓝星)?\s*/u, '')
            .replace(/^\d+\+?\s*岁.*?(?=(?:资深|首席|官方|国家|龙国|海东区|星旗|北熊))/u, '')
            .trim();
          if (cleanedRole.length > 16) cleanedRole = cleanedRole.slice(0, 16).trim();
          badgeRole = cleanedRole || null;
        }
      } catch { /* ignore unreadable role card */ }
    }
    const isEpisodeDebut = Boolean(
      firstChapter !== null
      && Number.isFinite(stageContext?.minCh)
      && firstChapter >= stageContext.minCh
      && firstChapter <= (Number.isFinite(stageContext?.maxCh) ? stageContext.maxCh : stageContext.minCh),
    );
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
      bodyRef: blurredBody ? blurredBody.base : null,
      firstChapter,
      isEpisodeDebut,
      suggestedCharBadge: (!isOffscreenVoiceOnly && badgeRole)
        ? { name: cardDisplayName || sp.speaker, role: badgeRole }
        : null,
      audioRef: preferredAudio ? `${preferredAudio.base}${preferredAudio.sec !== null ? ` (${preferredAudio.sec}s)` : ''}` : null,
      ready: gaps.length === 0,
      gaps,
    };
  });

  const bgAssets = imageFiles.filter(f => /(?:空景|场景|BG|LOC)/iu.test(f.base) || /场景|空景/u.test(f.rel));
  const propAssets = imageFiles.filter(f => /(?:道具|净底|单品|PROP|武器|怪物|巨兽)/iu.test(f.base) || /道具|怪物/u.test(f.rel));
  const kfAssets = imageFiles.filter(f => /(?:^|[_-])(?:KF|IF)\d*[_-]/iu.test(f.base));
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
 * CLI 入口能力：`导演 备镜包` —— 从纯戏剧分场剧本一键生成导演案头拆解、硬时长账、4 红线预判与资产就绪盘点包。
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
  const assets = scanProjectDirectorAssets(ctx.dir, parsed.speakers, r.工作区 || null, stageContext);
  let prevState = null;
  let prevStateLabel = r.上集 || '';
  let prevStateSource = 'STATE';
  if (r.上集剧本) {
    const prevScript = 提取上集剧本末态(ctx.dir, r.上集剧本);
    prevState = prevScript.markdown.replace(/\s*\n+\s*/gu, ' ； ');
    prevStateLabel = r.上集 || prevScript.title;
    prevStateSource = `${prevScript.rel}（并行只读集末状态）`;
  } else {
    const stateBundle = loadAdoptedStateLedger(ctx, { allowLegacyCompact: true });
    const prevStateResolved = resolvePrevEpisodeFromLedger(stateBundle, {
      prevEpHint: r.上集 ?? null,
      currentEpNum: stageContext.epNum,
      minCh: stageContext.minCh,
    });
    prevState = prevStateResolved.matchedRow ? prevStateResolved.matchedRow.raw.trim() : null;
    prevStateLabel = prevStateResolved.targetHint || r.上集 || '';
    prevStateSource = prevStateResolved.entry?.name || 'STATE';
  }
  const allRecommendedCards = [...new Set(parsed.scenes.flatMap(sc => sc.recommendedCards || []))];

  const primaryCard = allRecommendedCards.find(c => c !== '卡51') || allRecommendedCards[0];
  const spPol = parsed.speechPolicy;
  const useContentRouting = syncPolicy.enableOiiOii !== false && isHappyWanOiioiiPolicy(syncPolicy);
  const debutBadges = assets.speakerReadiness
    .filter(sr => sr.isEpisodeDebut && sr.suggestedCharBadge)
    .map(sr => sr.suggestedCharBadge);
  const yanyiScenes = parsed.scenes.filter(sc => sc.hasYanYiWindow);
  const lines = [
    `# ${ctx.id} 导演案头备镜包｜${parsed.title}`,
    '',
    `- **依据剧本**：\`${scriptRel}\``,
    `- **选模** ${describeEffectiveEpisodeRouting(syncPolicy)}`,
    `- **场次与体量**：共 **${parsed.totals.sceneCount}** 场 ｜ 正场有声台词 **${parsed.totals.dialogueCount}** 句 / **${parsed.totals.spokenChars}** 纯汉字 ｜ 有声公播弹幕 **${parsed.totals.voicedDanmakuCount}** 句 / **${parsed.totals.voicedDanmakuChars}** 纯汉字 ｜ 默演标记累计 **${parsed.totals.silentActionSec}s**`,
    `- **硬时长容量预估**：说话最低净窗 **${parsed.totals.minSpeechSec}s**（按策略常态中值 ${spPol.normalCps} 字/秒）＋ 默演与呼吸余量 ➔ 建议总成片落位 **${parsed.totals.estEpisodeSecRange[0]}–${parsed.totals.estEpisodeSecRange[1]}s**`,
    `- **本地资产扫描**：工作区 \`${assets.workspaceRel || '未发现 Toonflow 工作区'}\`（图 ${assets.totalImages}［空景 ${assets.bgAssetCount} / 道具怪物 ${assets.propAssetCount} / 关键帧 ${assets.kfAssetCount}］ / 音 ${assets.totalAudios} / UI ${assets.totalUiAssets} / 既有回片 ${assets.reusableVideoCount}）｜待补资产角色 **${assets.speakerReadiness.filter(s => !s.ready).length}** 位`,
    ...(debutBadges.length > 0 ? [`- **🏷️ 本集新登场首秀人物铭牌（后期 \`char_badge\` 必挂）**：${debutBadges.map(b => `\`${b.name}｜${b.role}\``).join('、')}`] : []),
    ...(yanyiScenes.length > 0 ? [`- **💡 颜艺×有声弹幕黄金咬合位**：${yanyiScenes.map(sc => `场 ${sc.index}`).join('、')} 含颜艺/反差喜剧高光（走无遮挡「重眨眼+抿唇清嗓/呼白气」收放自如弹性回正，破功 \`+0.3s\` 切入 \`8–16\` 字活人反差有声弹幕托平收功）`] : []),
    ...(primaryCard ? [`- **外置知识卡按需路由**：推荐 \`--挑卡 ${primaryCard.slice(1)}\`（已调取：${pickedKb.picked.length ? pickedKb.picked.join('、') : '未显式传入'}）`] : []),
    ...(parsed.totals.breathExceededCount > 0 ? [`- **⚠️ 气口预警**：剧本含 **${parsed.totals.breathExceededCount}** 句超气口长句（画内 >${spPol.onCamMaxChars} 字或画外/OS >${spPol.offCamMaxChars} 字），拆镜时须留气口或拆子拍防爆窗`] : []),
    ...(parsed.danmakuIntrusionLines.length > 0 ? [`- **⚠️ 弹幕格式纠偏**：检测到 **${parsed.danmakuIntrusionLines.length}** 句公播弹幕角色误写进正场对白（已自动隔离至第四节弹幕清单，请挪回剧本 \`> **后期公播弹幕层**\` 块）`] : []),
    ...(prevState ? [`- **上集 STATE 结余（${prevStateLabel}｜来源：\`${prevStateSource}\`）**：${prevState}`] : []),
    '',
    '---',
    '',
    '## 一、逐场导演拆解与双端分流预判',
    '',
    '| 场次 | 建议轨别 | 台词（句/字/净窗） | 默演 | 建议时长 | 片内直出四要素 | 5 条拆短红线预判 |',
    '| :-: | :---: | :---: | :-: | :---: | :--- | :--- |',
  ];

  for (const sc of parsed.scenes) {
    const regularPlan = useContentRouting ? '按镜头戏眼和参考分流，可评估整场连拍' : '可评估打包 20–30s Seedance';
    lines.push(
      `| 场 ${sc.index} | ${sc.suggestedTrack} | ${sc.dialogues.length}句 / ${sc.spokenChars}字 / ${sc.minSpeechSec}s | ${sc.silentActionSec}s | ${sc.estRangeSec[0]}–${sc.estRangeSec[1]}s | ${sc.directIo.length ? sc.directIo.join('；') : '常规同期声'} | ${sc.redlines.length ? sc.redlines.join('；') : regularPlan} |`,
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
      const visSummary = sr.faceRef
        ? `${sr.faceRef}${sr.bodyRef && sr.bodyRef !== sr.faceRef ? ` + ${sr.bodyRef}` : ''} (共${sr.visualCount}张)`
        : '—';
      const debutTag = sr.isEpisodeDebut && sr.suggestedCharBadge
        ? ` ｜ 🏷️首秀挂牌「${sr.suggestedCharBadge.name}·${sr.suggestedCharBadge.role}」`
        : '';
      lines.push(
        `| ${sr.speaker} | ${sr.lines}句/${sr.chars}字 | ${sr.categories.join('/')} | ${sr.roleCard || '—'} | ${visSummary} | ${sr.audioRef || '—'} | ${sr.ready ? '✅ 就绪' : `⚠️ ${sr.gaps.join('；')}`}${debutTag} |`,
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
    '## 六、导演案头待填骨架（动笔写提示词正文前必先锁死，对齐唯一正式《导演分镜与调度表》）',
    '',
    '### 6.0 分镜焦点与取舍表（唯一正式表：先锁长短合并 15–20 镜与实看库存原图参考，再写正文防返工）',
    '| 段号 | 场次·轨别 | 观众看谁 | 必须看见什么变化 | 交给下一镜什么 | 机位·声源·参考取舍 | 分端与时长 |',
    '| :-: | :-: | :--- | :--- | :--- | :--- | :--- |',
    ...parsed.scenes.map(sc => {
      const planLabel = sc.hardSplitPoints.length === 0
        ? `✨ 优先合拍 12–25s 长镜（${sc.longShotFit[0] || '常规连戏'}）`
        : (sc.longShotFit.length > 0
          ? `主体合拍 12–25s + 仅拆[${sc.hardSplitPoints.join('、')}]`
          : `局部拆短[${sc.hardSplitPoints.join('、')}]`);
      return `| \`S${String(sc.index).padStart(2, '0')}\` | 场 ${sc.index} · ${sc.suggestedTrack.startsWith('B') ? 'B' : 'A'} | 待填 | 待填 | 待填 | 待核实图（露脸同挂脸特+打码全身，道具母版必实查） | ${planLabel} · \`${sc.estRangeSec[0]}–${sc.estRangeSec[1]}s\` |`;
    }),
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
    '### 6.3 镜间连戏与送前合检',
    '- **连戏契约**：同场相邻镜严禁复用同一首帧 `KF`；强连续动作用 `CHAIN_TAIL_FRAME`（抽前镜实末帧），异角并行用 `ANGLE_CUT_REFRAME`（转角 `≥30°` 或跨 2 档景别）。',
    '- **写完并采用后**：先跑双端分镜合检与 `studio sync --check`，再付费手点：',
    '```powershell',
    `node 工作室/入口/工作室.mjs 质检 分镜工程 --项目 ${ctx.id} --资产 <已采用EP编号> --剧本 "${scriptRel}"`,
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
      长视频合拍范式: sc.longShotFit,
      真拆短点: sc.hardSplitPoints,
      推荐挑卡: sc.recommendedCards,
    })),
    输出文件: outRel,
    ...(outRel ? {} : { 备镜包正文: markdown }),
  };
}
