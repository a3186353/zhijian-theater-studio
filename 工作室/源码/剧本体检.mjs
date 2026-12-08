import fs from 'node:fs';
import path from 'node:path';
import { collectUniqueMatches, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import { parseScriptForDirector } from './导演备镜.mjs';
import {
  arabicNumberToChineseReading,
  countPureSpokenChars,
  loadProjectSyncPolicy,
  normalizeLF,
  parseDialogueLine,
  resolveBlindReviewRedactions,
  SCRIPT_ENGINEERING_LEAK_RE,
} from './盲审打包与回填.mjs';
import { isDanmakuSpeaker, isPrivateVoiceMode } from './连戏与批处理门禁.mjs';
import {
  scanAlgorithmThrottleTags,
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';

const PUNCT_RE = /[\s\u3000，,。\.！!？?、；;：:“”"‘’'（）()【】\[\]「」『』《》<>—\-–…·~`]/gu;

// 非标半角或圆括号台词头（兼容 **角色[开口]** 与 **角色**[开口] 两种粗体位置，防静默漏统计）
const NON_FULLWIDTH_DLG_HEAD_RE =
  /^\*\*([^*〔\[\(（\n]{1,16})(?:\s*(?:\[([^\]]{1,12})\]|\(([^)]{1,12})\)|（([^）]{1,12})）)\*\*|\*\*\s*(?:\[([^\]]{1,12})\]|\(([^)]{1,12})\)|（([^）]{1,12})）))[：:\s　]+\S/u;

// AI 书面翻译腔与网文空泛心理总结词（不挂 /g 标志，防 .test() 有状态 lastIndex 跨调用污染）
const DIALOGUE_AI_SLOP_RE =
  /看来[^。！？!\n]{0,16}比(?:我们|我|大家)?想象(?:中|的)?更|竟然如此(?:严苛|恐怖|强大|棘手|复杂|可怕|惊人)|不得不说|毫无疑问|显而易见|众所周知|总而言之|从某种(?:意义|程度)上(?:来说|讲)?|严格意义上(?:来说|讲)?/u;

const ACTION_PSYCH_SLOP_RE =
  /眼神(?:中|里)?闪过一丝|眼中闪过一抹|眸中闪过一丝|嘴角勾起一抹(?:弧度|冷笑|邪笑|玩味)|心中暗自?想道|心里(?:飞快)?盘算着|内心深处明白|思绪万千|心中五味杂陈|在心里默默告诉自己|不禁陷入了?沉思|倒吸了一?口凉气|浑身散发着[^，。；\n]{1,10}气场/u;

// 系统/向导越界下主观胜算结论或保姆令（不挂 /g 标志）
const SYSTEM_NANNY_RE =
  /建议宿主|请宿主(?:立刻|马上|尽快)|你不是(?:它|他|她|对方)的对手|胜算(?:为零|不足|渺茫)|快逃|赶紧撤退|切勿轻举妄动/u;

// 首屏 0–3s 五类通用物理变局钩子信号（去单字“血/毒”与单剧专名，覆盖跨题材强动作与悬念物证）
const HOOK_SIGNAL_PATTERNS = [
  ['危险逼近', /追杀|突刺|黑影|竖瞳|巨兽|巨骸|庞然|百米|万米|异星|冰渊|深渊|警报|警笛|坍塌|急刹|枪口|刀锋|撞开|撞门|撞碎|砸穿|扯断|掀翻|踢开|破门|掐住|架在|抵住|爆炸|剧毒|中毒|毒液|毒菌|毒气|毒针|血迹|流血|血泊|吐血|染血|死寂|断电|坠落|烈火|刺骨|凛冽|呼啸|伏低|逼近|窒息|缺氧|供氧|气压|辐射|悬崖|绝境|重伤|裂开|狂奔/u],
  ['反常细节', /居然没|竟然没|反常|连看都没|不翼而飞|空碗|折角|裂纹|异色|微光|暗扣|僵在|顿住|停在半途|藏进|推回|塞进火|烧毁|反锁/u],
  ['匮乏算计', /仅剩|只够|最后半|最后一只|最后一口|不够|配额|分钟内|倒计时|倒数|零点|断粮|断水|挨饿|饥寒|透支|欠费|截止|余额|赎金/u],
  ['落袋变局', /咬下|吞下|入账|体质|积分|返还|掘出|满笼|破水|爆响|激活|解锁|夺过|撬开/u],
  ['认知差暗雷', /浑然不觉|殊不知|毫不知情|暗处|洞外|门外|窗外|树后|草丛里|桌下/u],
];

const SLOW_OPEN_SCENERY_RE = /^(?:清晨的阳光洒在|阳光明媚|微风拂过|万里无云|鸟语花香|平静的一天|宁静的早晨|时间一分一秒过去)/u;
const FILLER_GREETING_RE = /^(?:你好|早上好|下午好|晚上好|好久不见|大家都在啊|吃了吗|今天天气真)/u;
const TABLE_MEETING_OPEN_RE = /围坐(?:在|于)?[^。！？\n]{0,14}(?:长桌|会议桌|圆桌)/u;

const MICRO_ACT_CLICHE_PATTERNS = [
  ['喉结滚动/吞咽', /喉结(?:一动|微动|滚动|上下滚动|吞咽)/gu],
  ['指节泛白/攥紧', /指节(?:泛白|发白|攥得发白)/gu],
  ['瞳孔骤缩', /瞳孔(?:骤缩|猛缩|微缩|急缩)/gu],
  ['下睑水膜', /下睑[^，。；\n]{0,6}水膜/gu],
  ['嘴角微勾', /嘴角(?:微勾|勾起|微微扬起)/gu],
];

function resolveScriptPath(projectDir, inputPath) {
  return 解析项目输入路径(projectDir, inputPath, '请通过 --剧本 指定纯戏剧分场剧本文件路径。');
}

function normalizeForEcho(text) {
  return arabicNumberToChineseReading(String(text || ''))
    .replace(/\d+/gu, '')
    .replace(PUNCT_RE, '')
    .toLowerCase();
}

/** 计算 query 的二元组有多少比例已在 reference 中出现（reference 包含 query 子串时连续返回 1.0）。 */
function directionalBigramCoverage(query, reference) {
  if (!query || !reference || query.length < 4 || reference.length < 4) return 0;
  if (reference.includes(query)) return 1;
  const gramsQ = [];
  for (let i = 0; i < query.length - 1; i++) gramsQ.push(query.slice(i, i + 2));
  const setRef = new Set();
  for (let i = 0; i < reference.length - 1; i++) setRef.add(reference.slice(i, i + 2));
  let hit = 0;
  for (const g of gramsQ) if (setRef.has(g)) hit++;
  return hit / gramsQ.length;
}

/** Szymkiewicz–Simpson 重合系数：任一方为另一方子串时恒为 1.0，数学连续单调。 */
function simpsonBigramOverlap(a, b) {
  if (!a || !b || a.length < 4 || b.length < 4) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return directionalBigramCoverage(shorter, longer);
}

/**
 * 确定性评估纯戏剧分场剧本的「台词脱水率」、「前3秒首屏抓人度」与「纯戏剧工程隔离红线」（零磁盘写操作）。
 */
export function auditScreenplayQuality(scriptText, { syncPolicy = {}, targetSec = null } = {}) {
  const lf = normalizeLF(scriptText);
  const rawLines = lf.split('\n');
  const parsed = parseScriptForDirector(lf, syncPolicy);
  const redactions = resolveBlindReviewRedactions(syncPolicy);

  const errors = [];
  const warnings = [];

  if (parsed.scenes.length === 0) {
    errors.push('[无有效场次P0] 未解析到任何 `## 场 N` 正场段落，请按 `comic-studio/assets/分场剧本.md` 模板组织场次');
    return {
      状态: 'blocked',
      剧本标题: parsed.title,
      指标: { 场次数: 0, 台词总句数: 0, 纯汉字总数: 0, 句均字数: 0, 短句占比: 0, 台词脱水率: 0, 首屏抓人度: 'blocked', 首屏钩子锚点: [] },
      错误: errors,
      警告: warnings,
    };
  }

  let inScene = false;
  let inInlineDanmaku = false;
  let currentSceneIdx = 0;
  const sceneOrderedEvents = new Map();
  const preSceneIntroLines = [];
  const class1Exempt = Array.isArray(syncPolicy.class1ExemptTerms) ? syncPolicy.class1ExemptTerms : [];

  const titleDeadlines = [...scanConcreteTextDeadlines(parsed.title || ''), ...scanConcreteVisualDeadlines(parsed.title || '')];
  if (titleDeadlines.length > 0) {
    errors.push(`[具体合规死线P0] 剧本标题触碰具体文本/物理死线：${titleDeadlines.join('、')}`);
  }
  const titleClass1 = scanClass1SpecialSubjects(parsed.title || '', class1Exempt);
  if (titleClass1.length > 0) {
    errors.push(`[一类特殊题材提级风险P0] 剧本标题含现实涉政/军警/司法/民族/宗教标识「${titleClass1.join('、')}」→ 须转译为三类架空设定`);
  }

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    const h2 = trimmed.match(/^##\s+(.+)$/u);
    const h3Scene = !h2 && /^###\s+(?:【?\s*场\s*\d+|第\s*\d+\s*场)/u.test(trimmed) ? trimmed.replace(/^###\s+/u, '').trim() : null;
    if (h2 || h3Scene) {
      inInlineDanmaku = false;
      const heading = h2 ? h2[1].trim() : h3Scene;
      const isNonScene = h2 && /^(?:[一二三四五六七八九十]+[、.．]\s*)?(?:后期公播弹幕层|(?:2D\s*)?(?:飘字)?弹幕(?:层|清单|表)?|集末状态|原著.*对照|知识库挑卡|改编总览|全集总览|本集总览|本集信息|人物关系|角色列表|登场人物|场次总表|分场总表|背景设定|设定说明|制作说明|创作说明|附录|备注|分场正文|正剧正文|剧本正文)/u.test(heading);
      if (isNonScene) {
        inScene = false;
      } else {
        inScene = true;
        currentSceneIdx++;
        sceneOrderedEvents.set(currentSceneIdx, []);
      }
      continue;
    }
    if (!inScene || !trimmed) {
      if (!inScene && currentSceneIdx === 0 && trimmed && !trimmed.startsWith('#')) {
        preSceneIntroLines.push(trimmed);
      }
      if (!trimmed) inInlineDanmaku = false;
      continue;
    }
    if (inInlineDanmaku) {
      if (trimmed.startsWith('>')) continue;
      inInlineDanmaku = false;
    }
    if (trimmed.startsWith('>')) {
      if (/后期公播弹幕层/u.test(trimmed)) inInlineDanmaku = true;
      continue;
    }

    const engHits = collectUniqueMatches(trimmed, SCRIPT_ENGINEERING_LEAK_RE);
    if (engHits.length > 0) {
      errors.push(`[工程参数越界P0] L${i + 1}（场 ${currentSceneIdx}）戏剧正文混入镜头/后期工程词：${engHits.join('、')}`);
    }

    if (redactions.rawSensitiveOriginRe && redactions.rawSensitiveOriginRe.test(trimmed)) {
      const sensHits = collectUniqueMatches(trimmed, redactions.rawSensitiveOriginRe);
      errors.push(`[敏感原词未脱敏P0] L${i + 1}（场 ${currentSceneIdx}）出现未脱敏原词：${sensHits.join('、')}`);
    }

    const class1Hits = scanClass1SpecialSubjects(trimmed, class1Exempt);
    if (class1Hits.length > 0) {
      errors.push(
        `[一类特殊题材提级风险P0] L${i + 1}（场 ${currentSceneIdx}）出现现实涉政/军警/司法/民族/宗教一类题材设定「${class1Hits.join('、')}」→ 须剥离并转译为架空科幻/异界求生/奇幻探险专名（锁死 <30万元 三类自审快车道）`,
      );
    }

    const concreteHits = [...scanConcreteVisualDeadlines(trimmed), ...scanConcreteTextDeadlines(trimmed)];
    if (concreteHits.length > 0) {
      errors.push(
        `[具体合规死线P0] L${i + 1}（场 ${currentSceneIdx}）触碰具体物理/文本死线「${concreteHits.join('、')}」（仅拦露点走光/恶俗偷窥/鲜红人血/开膛破肚与5项文本死线，高级荷尔蒙曲线与异兽非红体液放行）`,
      );
    }

    if (!parseDialogueLine(trimmed) && NON_FULLWIDTH_DLG_HEAD_RE.test(trimmed)) {
      errors.push(`[台词标签非全角P0] L${i + 1}（场 ${currentSceneIdx}）台词头未使用全角六角括号 \`〔开口 / 闭口 OS / 画外〕\`：${trimmed.slice(0, 28)}`);
      continue;
    }

    const dlg = parseDialogueLine(trimmed);
    if (dlg && dlg.spoken) {
      if (isDanmakuSpeaker(dlg.speaker, dlg.mode, syncPolicy)) continue;
      if (
        redactions.privateSystemLeakRe
        && !isPrivateVoiceMode(dlg.mode)
        && !/系统|向导/u.test(dlg.speaker)
        && !redactions.publicExemptSet.has(dlg.speaker)
        && redactions.privateSystemLeakRe.test(dlg.spoken)
      ) {
        const leakHits = collectUniqueMatches(dlg.spoken, redactions.privateSystemLeakRe);
        errors.push(`[私域底牌泄密P0] L${i + 1}（场 ${currentSceneIdx}）公播台词「${dlg.speaker}〔${dlg.mode}〕」泄露私域词：${leakHits.join('、')}`);
      }
      sceneOrderedEvents.get(currentSceneIdx)?.push({ kind: 'dlg', lineNo: i + 1, text: dlg.spoken, dlg });
    } else if (!/^-{3,}$/u.test(trimmed)) {
      sceneOrderedEvents.get(currentSceneIdx)?.push({ kind: 'action', lineNo: i + 1, text: trimmed });
    }
  }

  for (const dm of parsed.danmakuIntrusionLines) {
    errors.push(
      `[弹幕混入正场P0] L${dm.lineNo}（场 ${dm.sceneIndex}）公播弹幕角色「${dm.speaker}〔${dm.mode}〕」误写进正场对白，须迁入 \`> **后期公播弹幕层**\``,
    );
  }

  const explicitTarget = targetSec !== null && targetSec !== undefined && targetSec !== '' && Number.isFinite(Number(targetSec))
    ? Number(targetSec)
    : null;
  if (explicitTarget && explicitTarget > 0 && parsed.totals.spokenChars / explicitTarget > 6.0) {
    errors.push(
      `[时长容量爆窗P0] 正场纯有声 ${parsed.totals.spokenChars} 字 / 目标 ${explicitTarget}s = ${(parsed.totals.spokenChars / explicitTarget).toFixed(2)} 字/秒 > 6.0 字/秒物理极限`,
    );
  }

  // === 2. 前 3 秒首屏抓人度审计（场 1 开局窗口） ===
  const sc1 = parsed.scenes[0];
  const sc1Events = sceneOrderedEvents.get(1) || [];
  const openActions = sc1Events.filter(e => e.kind === 'action').slice(0, 2);
  const openDlgs = sc1Events.filter(e => e.kind === 'dlg').slice(0, 2);
  const firstActionText = openActions.map(e => e.text).join('\n');
  const firstDlg = openDlgs[0]?.dlg || null;
  const openBodyWindow = [firstActionText, firstDlg?.spoken || ''].join('\n');

  const hookAnchors = [];
  for (const [label, re] of HOOK_SIGNAL_PATTERNS) {
    const m = openBodyWindow.match(re);
    if (m) hookAnchors.push(`${label}(${m[0]})`);
  }

  if (TABLE_MEETING_OPEN_RE.test(firstActionText) && !/分钟内|倒计时|警报|撞开|扫翻/u.test(openBodyWindow)) {
    errors.push('[首屏坐桌开会P0] 场 1 开局直落长桌/会议桌围坐捧哏且无突发变局，极易前 5 秒划走（参 `--挑卡 51` 改事中危险或反常动作切入）');
  }
  if (
    sc1Events[0]?.kind === 'dlg'
    && /旁白|解说|字幕|背景/u.test(sc1Events[0].dlg.speaker)
    && countPureSpokenChars(sc1Events[0].dlg.spoken) > 28
  ) {
    errors.push(`[首屏说明书开局P0] L${sc1Events[0].lineNo} 开场首拍即为 ${countPureSpokenChars(sc1Events[0].dlg.spoken)} 字长旁白/字幕卡科普，严禁纯说明书开局`);
  }

  const crossLocParts = sc1.heading.split(/[×↔→]/u).map(s => s.trim()).filter(Boolean);
  if (crossLocParts.length > 3) {
    warnings.push(`[首15s跨空跳切过密] 场 1 标题跨 ${crossLocParts.length} 处场地（${sc1.heading}），前 15 秒跳切 > 2 次易致路人空间迷失`);
  }
  if (firstDlg && FILLER_GREETING_RE.test(firstDlg.spoken)) {
    warnings.push(`[首句寒暄废戏] L${openDlgs[0].lineNo} 开篇首句台词为低张力寒暄「${firstDlg.spoken.slice(0, 18)}」，建议直给筹码、危机或反常追问`);
  }
  if (hookAnchors.length === 0 || SLOW_OPEN_SCENERY_RE.test(firstActionText)) {
    warnings.push('[首屏0–3s钩子偏弱] 场 1 前两拍未检出明确危险逼近、反常动作、匮乏算计或认知差物证（建议 `--挑卡 51` 强化首屏物理变局）');
  }
  const throttleWindow = [parsed.title || '', ...preSceneIntroLines, sc1.heading || '', sc1.meta || '', openBodyWindow].join('\n');
  const throttleHits = scanAlgorithmThrottleTags(throttleWindow);
  if (throttleHits.length > 0) {
    warnings.push(
      `[算法限流套路词预警] 剧名/简介或开篇前3秒钩子含平台算法降权标签「${throttleHits.join('、')}」→ 强制转向生死倒计时危机、稀缺资源博弈或巨物/异星高反差奇观`,
    );
  }

  // === 3. 台词极限脱水四刀体检 ===
  const allDialogues = parsed.scenes.flatMap(sc => sc.dialogues.map(d => ({ ...d, sceneIndex: sc.index })));
  let slopHitCount = 0;
  let echoHitCount = 0;
  let nannyHitCount = 0;
  let monologueWallCount = 0;

  for (const d of allDialogues) {
    const dlgSlops = collectUniqueMatches(d.spoken, DIALOGUE_AI_SLOP_RE);
    if (dlgSlops.length > 0) {
      slopHitCount += dlgSlops.length;
      warnings.push(`[AI书面翻译腔] L${d.lineNo} ${d.speaker}台词含书面套话「${dlgSlops.join('、')}」→ 建议按角色口癖砍成短促人话（参 \`--挑卡 52\`）`);
    }
    if (d.category === '画外系统' || /系统|向导/u.test(d.speaker)) {
      const nannyHits = collectUniqueMatches(d.spoken, SYSTEM_NANNY_RE);
      if (nannyHits.length > 0) {
        nannyHitCount++;
        warnings.push(`[系统越界保姆令] L${d.lineNo} ${d.speaker}出现主观胜算/指挥词「${nannyHits.join('、')}」→ 系统只准报客观生死硬指标`);
      }
    }
    if (d.breathExceeded) {
      warnings.push(`[单句超气口上限] L${d.lineNo} ${d.speaker}（${d.category}）单句 ${d.pureChars} 字 > ${d.breathLimit} 字上限，建议按气口断句或压掉解释词`);
    }
  }

  const allActionTextParts = [];
  for (const [scIdx, evs] of sceneOrderedEvents.entries()) {
    let sameSpeakerStreak = [];
    let lastSpeaker = null;
    for (let k = 0; k < evs.length; k++) {
      const cur = evs[k];
      const prev = k > 0 ? evs[k - 1] : null;
      if (cur.kind === 'action') {
        allActionTextParts.push(cur.text);
        const psychHits = collectUniqueMatches(cur.text, ACTION_PSYCH_SLOP_RE);
        if (psychHits.length > 0) {
          slopHitCount += psychHits.length;
          warnings.push(`[不可拍心理套话] L${cur.lineNo}（场 ${scIdx}）含网文套话「${psychHits.join('、')}」→ 改写为具体视线落点与手部/重心动作`);
        }
        if (sameSpeakerStreak.length >= 3) {
          monologueWallCount++;
          warnings.push(`[同角连说独白墙] 场 ${scIdx}「${lastSpeaker}」连续 ${sameSpeakerStreak.length} 句（L${sameSpeakerStreak[0]}–L${sameSpeakerStreak.at(-1)}）无动作打断 → 建议穿插手上活或对手反应`);
        }
        sameSpeakerStreak = [];
        lastSpeaker = null;
      } else if (cur.kind === 'dlg') {
        const sp = cur.dlg.speaker;
        if (sp === lastSpeaker) {
          sameSpeakerStreak.push(cur.lineNo);
        } else {
          if (sameSpeakerStreak.length >= 3) {
            monologueWallCount++;
            warnings.push(`[同角连说独白墙] 场 ${scIdx}「${lastSpeaker}」连续 ${sameSpeakerStreak.length} 句（L${sameSpeakerStreak[0]}–L${sameSpeakerStreak.at(-1)}）无动作打断 → 建议穿插手上活或对手反应`);
          }
          sameSpeakerStreak = [cur.lineNo];
          lastSpeaker = sp;
        }

        // 连续空想〔闭口 OS〕独白墙拦截：无金币补贴时代不可拍心理独白须 100% 转译为战术配合/工具陷阱交互/单镜物理动作
        if (
          prev
          && prev.kind === 'dlg'
          && isPrivateVoiceMode(cur.dlg.mode)
          && isPrivateVoiceMode(prev.dlg.mode)
          && cur.dlg.speaker === prev.dlg.speaker
        ) {
          slopHitCount++;
          warnings.push(
            `[空想闭口OS独白墙] L${cur.lineNo}（场 ${scIdx}）「${sp}」连续多句闭口心理独白无物理动作承托 → 须 100% 转译为战术配合、精密工具/陷阱交互或单镜物理动作`,
          );
        }

        // 系统/公告紧邻下一句 OS/开口同义复读检测（Simpson 重合系数：子串照抄半句亦连续返回 100%）
        if (prev && prev.kind === 'dlg' && /系统|向导|宇宙意志|公告/u.test(prev.dlg.speaker) && !/系统|向导|宇宙意志|公告/u.test(sp)) {
          const normSys = normalizeForEcho(prev.text);
          const normCur = normalizeForEcho(cur.text);
          if (Math.min(normSys.length, normCur.length) >= 6) {
            const ov = simpsonBigramOverlap(normSys, normCur);
            if (ov >= 0.62) {
              echoHitCount++;
              warnings.push(`[系统台词同义复读] L${cur.lineNo} ${sp}紧邻系统播报（L${prev.lineNo}）重复已知字面信息（重合度 ${Math.round(ov * 100)}%）→ 只写下一步算计或直接行动`);
            }
          }
        }
        // 动作行已演完紧邻真人角色台词又用嘴复述一遍（豁免 C1「播报词与卡面一致」的系统/公告语音）
        if (prev && prev.kind === 'action' && !/系统|向导|宇宙意志|公告/u.test(sp)) {
          const cleanAct = prev.text.replace(/\[动作默演约[^\]]*\]/gu, '');
          const normAct = normalizeForEcho(cleanAct);
          const normCur = normalizeForEcho(cur.text);
          if (normCur.length >= 8) {
            const cov = directionalBigramCoverage(normCur, normAct);
            if (cov >= 0.65) {
              echoHitCount++;
              warnings.push(`[画面动作复述嘴替] L${cur.lineNo} ${sp}用台词复述紧邻上一行（L${prev.lineNo}）已演出的画面动作 → 建议删嘴替或改潜台词`);
            }
          }
        }
      }
    }
    if (sameSpeakerStreak.length >= 3) {
      monologueWallCount++;
      warnings.push(`[同角连说独白墙] 场 ${scIdx}「${lastSpeaker}」连续 ${sameSpeakerStreak.length} 句（L${sameSpeakerStreak[0]}–L${sameSpeakerStreak.at(-1)}）无动作打断 → 建议穿插手上活或对手反应`);
    }
  }

  const fullActionCorpus = allActionTextParts.join('\n');
  for (const [label, re] of MICRO_ACT_CLICHE_PATTERNS) {
    const count = [...fullActionCorpus.matchAll(re)].length;
    if (count >= 4) {
      warnings.push(`[微动作套话复读] 全集重复「${label}」达 ${count} 次 → 建议查《02_微表演信号与声气词典》按角色换差异化生理细节`);
    }
  }

  const dlgCount = allDialogues.length;
  const avgChars = dlgCount > 0 ? Number((parsed.totals.spokenChars / dlgCount).toFixed(1)) : 0;
  const compactCount = allDialogues.filter(d => d.pureChars <= 16).length;
  const compactPct = dlgCount > 0 ? Number(((compactCount / dlgCount) * 100).toFixed(1)) : 100;
  if (dlgCount >= 5 && avgChars > 17.5) {
    warnings.push(`[台词句均偏肥] 全集句均 ${avgChars} 纯汉字（短促句 ≤16字 仅占 ${compactPct}%，快节奏黄金句均 6–15 字）→ 建议砍去半句解释词，把重音钉在句尾`);
  }
  if (parsed.totals.estEpisodeSecRange[0] >= 65 && parsed.totals.silentActionSec === 0) {
    warnings.push('[缺动作默演时长账] 全集预估 ≥65s 但未标任何 `[动作默演约 Xs]`，易导致导演排镜时听觉塞满台词缺呼吸留白');
  }
  if (parsed.endStateLines.length === 0) {
    warnings.push('[缺集末状态结余] 文末缺少 `## 集末状态` 区块（需登记定妆号、C3 单品道具、账本余额与下集悬念钩子）');
  }
  const lastScIdx = parsed.scenes.length;
  const lastScEvents = sceneOrderedEvents.get(lastScIdx) || [];
  const tailWindowText = lastScEvents.slice(-2).map(e => e.text).join('\n');
  if (
    tailWindowText
    && /(?:安然入睡|安心睡下|平静地睡去|一切恢复了?平静|圆满结束|开心地笑了|各自回房休息)[。！!”"']?$/u.test(tailWindowText.trim())
  ) {
    warnings.push('[集末缺反转或新危机悬念] 尾场落在平淡日常收束 → 无补贴时代单集结尾必落高信息差反转或新危机悬念（参 `--挑卡 02`）');
  }

  const breathOverCount = parsed.totals.breathExceededCount;
  let dehydrationScore = 100;
  dehydrationScore -= slopHitCount * 10;
  dehydrationScore -= echoHitCount * 12;
  dehydrationScore -= nannyHitCount * 8;
  dehydrationScore -= breathOverCount * 6;
  dehydrationScore -= monologueWallCount * 6;
  if (avgChars > 16) dehydrationScore -= Math.min(20, Math.round((avgChars - 16) * 3.5));
  dehydrationScore = Math.max(0, Math.min(100, dehydrationScore));

  let hookLevel = 'strong';
  if (errors.some(e => e.includes('首屏'))) hookLevel = 'blocked';
  else if (hookAnchors.length === 0 || SLOW_OPEN_SCENERY_RE.test(firstActionText)) hookLevel = 'weak';
  else if (hookAnchors.length === 1 && (firstDlg && FILLER_GREETING_RE.test(firstDlg.spoken))) hookLevel = 'medium';

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    剧本标题: parsed.title,
    指标: {
      场次数: parsed.totals.sceneCount,
      台词总句数: dlgCount,
      纯汉字总数: parsed.totals.spokenChars,
      默演累计秒: parsed.totals.silentActionSec,
      预估成片时长秒: parsed.totals.estEpisodeSecRange,
      句均字数: avgChars,
      短句占比: compactPct,
      超气口句数: breathOverCount,
      AI书面腔命中数: slopHitCount,
      复读嘴替命中数: echoHitCount,
      台词脱水率: dehydrationScore,
      首屏抓人度: hookLevel,
      首屏钩子锚点: hookAnchors,
    },
    错误: errors,
    警告: warnings,
  };
}

function formatScreenplayAuditMarkdown(report, scriptRel) {
  const m = report.指标;
  const lines = [
    `# 剧本自动化体检报告｜${scriptRel}`,
    '',
    `- **结论**：\`${report.状态}\` ｜ 场次 **${m.场次数}** 场 ｜ 正场台词 **${m.台词总句数}** 句 / **${m.纯汉字总数}** 字 ｜ 预估时长 **${m.预估成片时长秒?.[0] ?? 0}–${m.预估成片时长秒?.[1] ?? 0}s**`,
    `- **台词脱水率**：**${m.台词脱水率}%**（句均 **${m.句均字数}** 字 ｜ ≤16字紧凑句占比 **${m.短句占比}%** ｜ 超气口 **${m.超气口句数}** 句 ｜ AI 腔 **${m.AI书面腔命中数}** ｜ 复读嘴替 **${m.复读嘴替命中数}**）`,
    `- **前3秒首屏抓人度**：\`${m.首屏抓人度}\`（检出钩子信号：${m.首屏钩子锚点.length ? m.首屏钩子锚点.join('、') : '无'}）`,
    '',
  ];
  if (report.错误.length > 0) {
    lines.push('## P0 硬阻断（必改，否则禁止移交导演备镜）', '');
    for (const e of report.错误) lines.push(`- ❌ ${e}`);
    lines.push('');
  }
  if (report.警告.length > 0) {
    lines.push('## P1 脱水与留存优化建议', '');
    for (const w of report.警告) lines.push(`- ⚠️ ${w}`);
    lines.push('');
  }
  if (report.错误.length === 0 && report.警告.length === 0) {
    lines.push('- ✅ 台词紧凑脱水、首屏 3 秒变局钩子清晰、纯戏剧工程隔离零违规，可直接进入 `导演 备镜包`。', '');
  }
  return lines.join('\n').trimEnd() + '\n';
}

/**
 * CLI 入口能力：`质检 剧本工程`
 */
export function 检查剧本工程(ctx, r = {}) {
  const scriptAbs = resolveScriptPath(ctx.dir, r.剧本);
  if (!fs.existsSync(scriptAbs)) throw Error(`找不到分场剧本文件：${scriptAbs}`);
  const scriptRel = path.relative(ctx.dir, scriptAbs).replace(/\\/g, '/');
  const scriptText = fs.readFileSync(scriptAbs, 'utf8');
  const syncPolicy = loadProjectSyncPolicy(ctx.dir);

  const report = auditScreenplayQuality(scriptText, {
    syncPolicy,
    targetSec: r.目标时长 ?? null,
  });

  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, formatScreenplayAuditMarkdown(report, scriptRel), 'utf8');
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    项目编号: ctx.id,
    剧本路径: scriptRel,
    ...report,
    ...(outRel ? { 报告文件: outRel } : {}),
  };
}
