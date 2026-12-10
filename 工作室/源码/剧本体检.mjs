import fs from 'node:fs';
import path from 'node:path';
import { collectUniqueMatches, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import {
  arabicNumberToChineseReading,
  countPureSpokenChars,
  normalizeLF,
  parseScreenplayMarkdown,
  PUNCT_AND_SPACE_RE,
} from './剧本解析.mjs';
import {
  loadProjectSyncPolicy,
  resolveBlindReviewRedactions,
  SCRIPT_ENGINEERING_LEAK_RE,
} from './盲审打包与回填.mjs';
import { DEFAULT_PROMPT_POLICY } from './镜头正文.mjs';
import { isPrivateVoiceMode } from './连戏与批处理门禁.mjs';
import { scanConcreteTextDeadlines } from './合规刻度2026.mjs';

// AI 书面翻译腔、公文红头文件腔与网文空泛心理总结词（不挂 /g 标志，防 .test() 有状态 lastIndex 跨调用污染）
const DIALOGUE_AI_SLOP_RE =
  /看来[^。！？!\n]{0,16}比(?:我们|我|大家)?想象(?:中|的)?更|竟然如此(?:严苛|恐怖|强大|棘手|复杂|可怕|惊人)|不得不说|毫无疑问|显而易见|众所周知|总而言之|从某种(?:意义|程度)上(?:来说|讲)?|严格意义上(?:来说|讲)?|屡立奇功|统筹配发|特此表彰|切实保障|务必落实|高度重视|抓紧落实/u;

const ACTION_PSYCH_SLOP_RE =
  /眼神(?:中|里)?闪过一丝|眼中闪过一抹|眸中闪过一丝|嘴角勾起一抹(?:弧度|冷笑|邪笑|玩味)|心中暗自?想道|心里(?:飞快)?盘算着|内心深处明白|思绪万千|心中五味杂陈|在心里默默告诉自己|不禁陷入了?沉思|倒吸了一?口凉气|浑身散发着[^，。；\n]{1,10}气场/u;

// 系统/向导越界下主观胜算结论或保姆令（不挂 /g 标志）
const SYSTEM_NANNY_RE =
  /建议宿主|请宿主(?:立刻|马上|尽快)|你不是(?:它|他|她|对方)的对手|胜算(?:为零|不足|渺茫)|快逃|赶紧撤退|切勿轻举妄动/u;

const FILLER_GREETING_RE = /^(?:你好|早上好|下午好|晚上好|好久不见|大家都在啊|吃了吗|今天天气真)/u;
const TABLE_MEETING_OPEN_RE = /(?:围坐|分坐|端坐|正坐|列坐)(?:在|于)?[^。！？\n]{0,16}(?:长桌|会议桌|圆桌|议事桌|会议室|议事厅)/u;

export const MICRO_ACT_CLICHE_PATTERNS = [
  ['喉结滚动/吞咽', /喉结[^，。；\n]{0,4}(?:一动|微动|滚动|上下滚动|吞咽|咽|滚)/gu],
  ['指节泛白/攥紧', /指节(?:泛白|发白|攥得发白)|攥紧(?:拳头|双拳|掌心|衣角)|握紧(?:拳头|双拳)/gu],
  ['瞳孔骤缩', /瞳孔(?:骤缩|猛缩|微缩|急缩)/gu],
  ['下睑水膜', /下睑[^，。；\n]{0,6}水膜/gu],
  ['嘴角微勾', /嘴角(?:微勾|勾起|微微扬起)/gu],
  ['咬紧牙关', /咬紧(?:牙关|后槽牙)/gu],
  ['眉头紧锁', /眉头(?:紧锁|深锁|紧皱)/gu],
];

function resolveScriptPath(projectDir, inputPath) {
  return 解析项目输入路径(projectDir, inputPath, '请通过 --剧本 指定纯戏剧分场剧本文件路径。');
}

function normalizeForEcho(text) {
  return arabicNumberToChineseReading(String(text || ''))
    .replace(/\d+/gu, '')
    .replace(PUNCT_AND_SPACE_RE, '')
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
 * 基于唯一剧本解析器确定性检查纯戏剧工程隔离、合规死线与可计算的台词净窗（零磁盘写操作；不含首屏关键词考分与脱水率评分）。
 */
export function auditScreenplayQuality(scriptText, { syncPolicy = {}, targetSec = null } = {}) {
  const lf = normalizeLF(scriptText);
  const parsed = parseScreenplayMarkdown(lf, { syncPolicy });
  const redactions = resolveBlindReviewRedactions(syncPolicy);

  const errors = [];
  const warnings = [];

  if (parsed.scenes.length === 0) {
    errors.push('[无有效场次P0] 未解析到任何 `## 场 N` 正场段落，请按 `comic-studio/assets/分场剧本.md` 模板组织场次');
    return {
      状态: 'blocked',
      剧本标题: parsed.title,
      指标: {
        场次数: 0,
        台词总句数: 0,
        纯汉字总数: 0,
        有声弹幕句数: 0,
        有声弹幕字数: 0,
        说话最低净窗秒: 0,
        默演累计秒: 0,
        预估成片时长秒: [0, 0],
        超气口句数: 0,
        AI书面腔命中数: 0,
        复读嘴替命中数: 0,
      },
      错误: errors,
      警告: warnings,
    };
  }

  const titleDeadlines = scanConcreteTextDeadlines(parsed.title || '');
  if (titleDeadlines.length > 0) {
    errors.push(`[极简真违法底线P0] 剧本标题触碰硬底线：${titleDeadlines.join('、')}`);
  }

  for (const nf of parsed.nonFullwidthHeadLines) {
    warnings.push(
      `[台词标签格式建议] L${nf.lineNo}（场 ${nf.sceneIndex}）建议统一使用全角六角括号 \`〔开口 / 闭口 OS / 画外〕\`：${nf.raw.slice(0, 28)}`,
    );
  }

  for (const sc of parsed.scenes) {
    for (const ev of sc.events) {
      if (ev.kind !== 'action' && ev.kind !== 'dialogue' && ev.kind !== 'non_fullwidth_dialogue_head') continue;
      const rawText = ev.kind === 'dialogue'
        ? `**${ev.dlg.speaker}〔${ev.dlg.mode}〕** ${ev.dlg.spoken}`
        : (ev.raw || ev.text || '');
      const lineNo = ev.lineNo;

      const engHits = collectUniqueMatches(rawText, SCRIPT_ENGINEERING_LEAK_RE);
      if (engHits.length > 0) {
        errors.push(`[工程参数越界P0] L${lineNo}（场 ${sc.index}）戏剧正文混入镜头/后期工程词：${engHits.join('、')}`);
      }

      if (redactions.rawSensitiveOriginRe && redactions.rawSensitiveOriginRe.test(rawText)) {
        const sensHits = collectUniqueMatches(rawText, redactions.rawSensitiveOriginRe);
        errors.push(`[敏感原词未脱敏P0] L${lineNo}（场 ${sc.index}）出现未脱敏原词：${sensHits.join('、')}`);
      }

      const concreteHits = scanConcreteTextDeadlines(rawText);
      if (concreteHits.length > 0) {
        errors.push(
          `[极简真违法底线P0] L${lineNo}（场 ${sc.index}）触碰硬底线「${concreteHits.join('、')}」`,
        );
      }

      if (ev.kind === 'dialogue') {
        const dlg = ev.dlg;
        if (
          redactions.privateSystemLeakRe
          && !isPrivateVoiceMode(dlg.mode)
          && !/系统|向导/u.test(dlg.speaker)
          && !redactions.publicExemptSet.has(dlg.speaker)
          && redactions.privateSystemLeakRe.test(dlg.spoken)
        ) {
          const leakHits = collectUniqueMatches(dlg.spoken, redactions.privateSystemLeakRe);
          errors.push(`[私域底牌泄密P0] L${lineNo}（场 ${sc.index}）公播台词「${dlg.speaker}〔${dlg.mode}〕」泄露私域词：${leakHits.join('、')}`);
        }
      }
    }
  }

  for (const dm of parsed.danmakuIntrusionLines) {
    errors.push(
      `[弹幕混入正场P0] L${dm.lineNo}（场 ${dm.sceneIndex}）公播弹幕角色「${dm.speaker}〔${dm.mode}〕」误写进正场对白，须迁入 \`> **后期公播弹幕层**\``,
    );
  }

  // 公播弹幕层（有声+无声+未分类自由格式弹幕行）全量合规、脱敏、私域防泄密与涉外字数核查
  const coveredDmLines = new Set([
    ...parsed.voicedDanmakuLines.map(d => d.lineNo),
    ...parsed.silentDanmakuLines.map(d => d.lineNo),
  ]);
  const allDanmakuRecords = [
    ...parsed.voicedDanmakuLines.map(d => ({ lineNo: d.lineNo, sceneLabel: d.scene || '文末弹幕层', raw: d.raw || d.text || '', spoken: d.spoken || d.text || '', isForeign: Boolean(d.isForeign), pureChars: d.pureChars || 0, isVoiced: true })),
    ...parsed.silentDanmakuLines.map(d => ({ lineNo: d.lineNo, sceneLabel: d.scene || '文末弹幕层', raw: d.raw || d.text || '', spoken: d.text || d.raw || '', isForeign: false, pureChars: 0, isVoiced: false })),
    ...(parsed.unclassifiedDanmakuLines || [])
      .filter(d => d && !coveredDmLines.has(d.lineNo))
      .map(d => ({ lineNo: d.lineNo, sceneLabel: d.sceneLabel || '文末弹幕层', raw: d.raw || d.text || '', spoken: d.text || d.raw || '', isForeign: false, pureChars: 0, isVoiced: false })),
  ];
  for (const dmRec of allDanmakuRecords) {
    if (redactions.privateSystemLeakRe && redactions.privateSystemLeakRe.test(dmRec.spoken)) {
      const leakHits = collectUniqueMatches(dmRec.spoken, redactions.privateSystemLeakRe);
      errors.push(`[私域底牌泄密P0] L${dmRec.lineNo}（${dmRec.sceneLabel}）公播弹幕泄露主角私域系统词：${leakHits.join('、')}`);
    }
    if (redactions.rawSensitiveOriginRe && redactions.rawSensitiveOriginRe.test(dmRec.raw)) {
      const sensHits = collectUniqueMatches(dmRec.raw, redactions.rawSensitiveOriginRe);
      errors.push(`[敏感原词未脱敏P0] L${dmRec.lineNo}（${dmRec.sceneLabel}）公播弹幕出现未脱敏原词：${sensHits.join('、')}`);
    }
    const dmConcrete = scanConcreteTextDeadlines(dmRec.raw);
    if (dmConcrete.length > 0) {
      errors.push(`[极简真违法底线P0] L${dmRec.lineNo}（${dmRec.sceneLabel}）公播弹幕触碰硬底线：${dmConcrete.join('、')}`);
    }
    if (syncPolicy.hasPublicLivestreamShell === true && dmRec.isVoiced && dmRec.isForeign && dmRec.pureChars > 20) {
      warnings.push(`[涉外有声弹幕超长] L${dmRec.lineNo}（${dmRec.sceneLabel}）涉外有声弹幕 ${dmRec.pureChars} 字 > 20 字，易拖慢快剪反应节奏`);
    }
  }

  const explicitTarget = targetSec !== null && targetSec !== undefined && targetSec !== '' && Number.isFinite(Number(targetSec))
    ? Number(targetSec)
    : null;
  const totalAudibleChars = parsed.totals.spokenChars + (parsed.totals.voicedDanmakuChars || 0);
  const hardSpeechCps = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 7.5;
  const warnSpeechCps = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.偏快提醒) || 6.0;
  if (explicitTarget && explicitTarget > 0) {
    const breathReserveSec = Number((parsed.totals.dialogueCount * 0.35).toFixed(2));
    const effectiveSpeechWindow = Number((explicitTarget - (parsed.totals.silentActionSec || 0) - breathReserveSec).toFixed(2));
    const effectiveCps = effectiveSpeechWindow > 0 ? totalAudibleChars / effectiveSpeechWindow : Infinity;
    if (totalAudibleChars >= 10 && (effectiveSpeechWindow <= 0 || effectiveCps > hardSpeechCps || totalAudibleChars / explicitTarget > hardSpeechCps)) {
      const rateDisplay = Number.isFinite(effectiveCps) ? `${effectiveCps.toFixed(2)} 字/秒` : '净窗≤0s';
      errors.push(
        `[时长容量爆窗P0] 正场+有声弹幕纯有声 ${totalAudibleChars} 字 / 扣除默演(${parsed.totals.silentActionSec}s)与换气(${breathReserveSec}s)后有效说话净窗 ${effectiveSpeechWindow}s（目标总长 ${explicitTarget}s）= ${rateDisplay} > ${hardSpeechCps} 字/秒物理极限`,
      );
    } else if (totalAudibleChars > 0 && (effectiveCps > warnSpeechCps || totalAudibleChars / explicitTarget > warnSpeechCps)) {
      warnings.push(
        `[语速偏快提醒] 有效说话净窗语速 ${effectiveCps.toFixed(2)} 字/秒（> ${warnSpeechCps} 字/秒），请核听气口或适当放宽目标时长`,
      );
    }
  }
  const estMin = parsed.totals.estEpisodeSecRange?.[0] ?? 0;
  const estMax = parsed.totals.estEpisodeSecRange?.[1] ?? 0;
  const approvedMaxSec = Number(syncPolicy?.approvedMaxDurationSec) || null;
  if (approvedMaxSec && estMin > approvedMaxSec) {
    warnings.push(`[集长超单剧上限预警] 预估成片时长 ${estMin}–${estMax}s 超出单剧设定上限 ${approvedMaxSec}s → 建议压实过场前置`);
  } else if (explicitTarget && explicitTarget > 0 && estMin > explicitTarget * 1.15) {
    warnings.push(`[集长超目标时长预警] 预估最低成片时长 ${estMin}–${estMax}s 超出目标时长 ${explicitTarget}s 达 15% 以上 → 建议压缩前置说明或冗余台词`);
  }

  // === 2. 开局节奏提醒（降级为创作提醒，不再用机械关键词做 P0 硬阻断） ===
  const sc1 = parsed.scenes[0];
  const sc1BodyEvents = sc1.events.filter(e => e.kind === 'action' || e.kind === 'dialogue');
  const openActions = sc1BodyEvents.filter(e => e.kind === 'action').slice(0, 2);
  const openDlgs = sc1BodyEvents.filter(e => e.kind === 'dialogue').slice(0, 2);
  const firstActionText = openActions.map(e => e.text).join('\n');
  const firstDlg = openDlgs[0]?.dlg || null;
  const openBodyWindow = [firstActionText, firstDlg?.spoken || ''].join('\n');

  if (TABLE_MEETING_OPEN_RE.test(firstActionText) && !/撞开|扫翻|掀翻|破门|坍塌|炸裂|炸弹|暴毙|枪|血|毒/u.test(openBodyWindow)) {
    warnings.push('[首屏坐桌开会提醒] 场 1 开局落于长桌/会议桌围坐，请确认前 5 秒已呈现明确危机变局或代价');
  }
  const firstDlgIdx = sc1BodyEvents.findIndex(e => e.kind === 'dialogue');
  if (firstDlgIdx >= 0 && firstDlgIdx <= 2) {
    const preDlgText = sc1BodyEvents.slice(0, firstDlgIdx).map(e => e.text || '').join('\n');
    const preSilentMatches = [...preDlgText.matchAll(/\[动作默演(?:约)?\s*(\d+(?:\.\d+)?)/giu)];
    const preSilentSec = preSilentMatches.reduce((s, m) => s + Number(m[1]), 0);
    const d0 = sc1BodyEvents[firstDlgIdx].dlg;
    if (
      preSilentSec < 8
      && preDlgText.replace(/\[[^\]]*\]/gu, '').trim().length < 80
      && (/^(?:旁白|解说|字幕卡?)$/u.test(d0.speaker) || /旁白|解说/u.test(d0.mode))
      && countPureSpokenChars(d0.spoken) > 28
    ) {
      warnings.push(`[首屏长旁白提醒] L${sc1BodyEvents[firstDlgIdx].lineNo} 开场首段即为 ${countPureSpokenChars(d0.spoken)} 字长旁白/解说，请确认画面本身已抓人`);
    }
  }

  const crossLocParts = sc1.heading.split(/[×↔→]/u).map(s => s.trim()).filter(Boolean);
  if (crossLocParts.length > 3) {
    warnings.push(`[首15s跨空跳切过密] 场 1 标题跨 ${crossLocParts.length} 处场地（${sc1.heading}），前 15 秒跳切 > 2 次易致路人空间迷失`);
  }
  if (firstDlg && FILLER_GREETING_RE.test(firstDlg.spoken)) {
    warnings.push(`[首句寒暄废戏] L${openDlgs[0].lineNo} 开篇首句台词为低张力寒暄「${firstDlg.spoken.slice(0, 18)}」，建议直给变局与代价`);
  }

  // === 3. 可计算的台词净窗与口语纯净度核查 ===
  let slopHitCount = 0;
  let echoHitCount = 0;
  let effectiveBreathExceededCount = 0;

  for (const d of parsed.dialogueLines) {
    const dlgSlops = collectUniqueMatches(d.spoken, DIALOGUE_AI_SLOP_RE);
    if (dlgSlops.length > 0) {
      slopHitCount += dlgSlops.length;
      warnings.push(`[AI书面翻译腔] L${d.lineNo} ${d.speaker}台词含书面套话「${dlgSlops.join('、')}」→ 建议按角色口癖改为自然口语`);
    }
    if (/系统|向导|提示/u.test(d.speaker)) {
      const nannyHits = collectUniqueMatches(d.spoken, SYSTEM_NANNY_RE);
      if (nannyHits.length > 0) {
        warnings.push(`[系统越界保姆令] L${d.lineNo} ${d.speaker}含主观胜算结论或指令「${nannyHits.join('、')}」→ 系统只报客观硬指标，抉择归主角`);
      }
    }
    // 仅检测无标点停顿的连续一口气子句长度（允许整行用句号/感叹号/破折号自然换气，避免在正常多句对话上刷屏）
    const maxClause = d.maxClauseChars ?? d.pureChars;
    if (maxClause > d.breathLimit) {
      effectiveBreathExceededCount += 1;
      warnings.push(`[单句超气口上限] L${d.lineNo} ${d.speaker}（${d.category}）最长无停顿连气子句 ${maxClause} 字 > ${d.breathLimit} 字上限，建议按气口断句`);
    }
  }

  const osChainLimit = Number(DEFAULT_PROMPT_POLICY.对白气口上限?.闭口心声连写) || 45;
  const allActionTextParts = [];
  for (const sc of parsed.scenes) {
    const evs = sc.events.filter(e => e.kind === 'action' || e.kind === 'dialogue');
    let osRunSpeaker = null;
    let osRunChars = 0;
    let osRunCount = 0;
    let osRunText = '';
    let osRunWarned = false;
    for (let k = 0; k < evs.length; k++) {
      const cur = evs[k];
      const prev = k > 0 ? evs[k - 1] : null;
      if (cur.kind === 'action') {
        osRunSpeaker = null;
        osRunChars = 0;
        osRunCount = 0;
        osRunText = '';
        osRunWarned = false;
        allActionTextParts.push(cur.text);
        const psychHits = collectUniqueMatches(cur.text, ACTION_PSYCH_SLOP_RE);
        if (psychHits.length > 0) {
          slopHitCount += psychHits.length;
          warnings.push(`[不可拍心理套话] L${cur.lineNo}（场 ${sc.index}）含网文套话「${psychHits.join('、')}」→ 改写为具体视线落点与物理动作`);
        }
      } else if (cur.kind === 'dialogue') {
        const sp = cur.dlg.speaker;
        // 连续空想〔闭口 OS〕独白墙拦截：整串连续同人 OS 累计 > osChainLimit(45) 字无动作承托，或含空想盘算/忍耐水独白均触发警告
        if (isPrivateVoiceMode(cur.dlg.mode)) {
          if (osRunSpeaker === sp) {
            osRunChars += cur.dlg.pureChars;
            osRunCount += 1;
            osRunText += cur.dlg.spoken;
          } else {
            osRunSpeaker = sp;
            osRunChars = cur.dlg.pureChars;
            osRunCount = 1;
            osRunText = cur.dlg.spoken;
            osRunWarned = false;
          }
          const passiveBroodingOs = osRunCount >= 2 && /心里|盘算|暗想|心想|不如先|先忍耐|先看看/u.test(osRunText);
          if (!osRunWarned && osRunCount >= 2 && (osRunChars > osChainLimit || passiveBroodingOs)) {
            osRunWarned = true;
            slopHitCount++;
            warnings.push(
              `[空想闭口OS独白墙] L${cur.lineNo}（场 ${sc.index}）「${sp}」连续 ${osRunCount} 句闭口心声（共 ${osRunChars} 字 > 连写上限 ${osChainLimit} 字或含空想套话）无动作承托 → 建议精简水独白或插入具体博弈/物理动作`,
            );
          }
        } else {
          osRunSpeaker = null;
          osRunChars = 0;
          osRunCount = 0;
          osRunText = '';
          osRunWarned = false;
        }

        // 系统/公告紧邻下一句 OS/开口同义复读检测（允许中间隔 1 条 ≤45 字纯生理/微表情短反应行）
        let nearSysEvt = null;
        if (prev && prev.kind === 'dialogue' && /系统|向导|宇宙意志|公告/u.test(prev.dlg.speaker)) {
          nearSysEvt = prev;
        } else if (
          k >= 2
          && prev?.kind === 'action'
          && String(prev.text || '').replace(/\[动作默演[^\]]*\]/gu, '').trim().length <= 45
          && evs[k - 2]?.kind === 'dialogue'
          && /系统|向导|宇宙意志|公告/u.test(evs[k - 2].dlg.speaker)
        ) {
          nearSysEvt = evs[k - 2];
        }
        if (nearSysEvt && !/系统|向导|宇宙意志|公告/u.test(sp)) {
          const normSys = normalizeForEcho(nearSysEvt.text);
          const normCur = normalizeForEcho(cur.text);
          if (Math.min(normSys.length, normCur.length) >= 6) {
            const ov = simpsonBigramOverlap(normSys, normCur);
            if (ov >= 0.56) {
              echoHitCount++;
              warnings.push(`[系统台词同义复读] L${cur.lineNo} ${sp}紧邻系统播报（L${nearSysEvt.lineNo}）重复已知字面信息（重合度 ${Math.round(ov * 100)}%）→ 只写下一步算计或直接行动`);
            }
          }
        }
        // 动作行已演完紧邻真人角色台词又用嘴复述一遍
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
  }

  const fullActionCorpus = allActionTextParts.join('\n');
  for (const [label, re] of MICRO_ACT_CLICHE_PATTERNS) {
    const count = [...fullActionCorpus.matchAll(re)].length;
    if (count >= 4) {
      warnings.push(`[微动作套话复读] 全集重复「${label}」达 ${count} 次 → 建议查《02_微表演信号与声气词典》按角色换差异化生理细节`);
    }
  }

  if (parsed.endStateLines.length === 0) {
    warnings.push('[缺集末状态结余] 文末缺少 `## 集末状态` 区块（需登记定妆号、C3 单品道具、账本余额与下集悬念钩子）');
  }
  const lastSc = parsed.scenes.at(-1);
  const lastScEvents = (lastSc?.events || []).filter(e => e.kind === 'action' || e.kind === 'dialogue');
  const tailWindowText = lastScEvents
    .slice(-2)
    .map(e => e.text || '')
    .join('\n')
    .replace(/\[动作默演[^\]]*\]/giu, '')
    .replace(/[。！!”"'」』….\s]+$/gu, '')
    .trim();
  if (
    tailWindowText
    && /(?:安然入睡|安心睡下|平静地睡去|一切恢复了?平静|圆满结束|开心地笑了|各自回房休息|先(?:去|回)[^。！!\n]{0,10}(?:找点吃的|歇息|休息|看看)|背影(?:缓缓)?(?:消失|走入|没入)(?:在)?(?:林雾|夜色|远方))$/u.test(tailWindowText)
  ) {
    warnings.push('[集末缺反转或新危机悬念] 尾场落在平淡日常或软性转场收束 → 单集结尾必落高信息差反转或新危机悬念（参 `--挑卡 02`）');
  }

  // 非侵入式说话人声口分布与零积分可拍性提醒（不污染纯戏剧正文）
  const speakerStats = {};
  for (const d of parsed.dialogueLines) {
    if (!speakerStats[d.speaker]) speakerStats[d.speaker] = { count: 0, chars: 0, osCount: 0 };
    speakerStats[d.speaker].count += 1;
    speakerStats[d.speaker].chars += d.pureChars;
    if (d.category === '闭口心声') speakerStats[d.speaker].osCount += 1;
  }
  const soloSpeakers = new Set(
    (Array.isArray(syncPolicy?.soloProtagonistSpeakers) ? syncPolicy.soloProtagonistSpeakers : [])
      .map(s => String(s || '').trim())
      .filter(Boolean),
  );
  const defaultOsRatioThreshold = Number(syncPolicy?.osRatioWarnThreshold) > 0
    ? Number(syncPolicy.osRatioWarnThreshold)
    : 0.65;
  for (const [sp, st] of Object.entries(speakerStats)) {
    const threshold = soloSpeakers.has(sp) ? Math.max(defaultOsRatioThreshold, 0.92) : defaultOsRatioThreshold;
    if (st.count >= 8 && st.osCount / st.count >= threshold && !/系统|向导|宇宙意志/u.test(sp)) {
      warnings.push(`[高比例报幕OS预警] 角色「${sp}」本集 ${st.osCount}/${st.count} 句（${Math.round(st.osCount / st.count * 100)}%）为闭口心声，建议区分“信息差算计/情感刀子”与“流水账动作播报”，砍掉后者`);
    }
  }
  for (const sc of parsed.scenes) {
    const scSpeakers = new Set(sc.dialogues.filter(d => d.category === '画内开口').map(d => d.speaker));
    if (scSpeakers.size >= 4) {
      warnings.push(`[可拍性预提醒] 场 ${sc.index}（${sc.shortName}）含 ${scSpeakers.size} 名画内开口角色，下游分镜须按红线④拆为 ≤2 人短镜防口型互串`);
    }
  }

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    剧本标题: parsed.title,
    底稿哈希: parsed.baseSha256,
    指标: {
      场次数: parsed.totals.sceneCount,
      台词总句数: parsed.totals.dialogueCount,
      纯汉字总数: parsed.totals.spokenChars,
      有声弹幕句数: parsed.totals.voicedDanmakuCount,
      有声弹幕字数: parsed.totals.voicedDanmakuChars,
      说话最低净窗秒: parsed.totals.minSpeechSec,
      默演累计秒: parsed.totals.silentActionSec,
      预估成片时长秒: parsed.totals.estEpisodeSecRange,
      超气口句数: effectiveBreathExceededCount,
      AI书面腔命中数: slopHitCount,
      复读嘴替命中数: echoHitCount,
      说话人分布: speakerStats,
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
    `- **结论**：\`${report.状态}\` ｜ 场次 **${m.场次数}** 场 ｜ 正场台词 **${m.台词总句数}** 句 / **${m.纯汉字总数}** 字 ｜ 有声弹幕 **${m.有声弹幕句数}** 句 / **${m.有声弹幕字数}** 字`,
    `- **可计算台词净窗**：说话最低净窗 **${m.说话最低净窗秒}s** ＋ 默演 **${m.默演累计秒}s** ➔ 预估总长 **${m.预估成片时长秒?.[0] ?? 0}–${m.预估成片时长秒?.[1] ?? 0}s**（超气口 **${m.超气口句数}** 句 ｜ AI 腔 **${m.AI书面腔命中数}** ｜ 复读嘴替 **${m.复读嘴替命中数}**）`,
    '- **前 3 秒人工审视锚点**：只审观众能不能一眼看懂「**什么变了、谁马上要付代价**」（已取消关键词考分与脱水率评分）',
    '',
  ];
  if (report.错误.length > 0) {
    lines.push('## P0 硬阻断（必改，否则禁止移交导演备镜）', '');
    for (const e of report.错误) lines.push(`- ❌ ${e}`);
    lines.push('');
  }
  if (report.警告.length > 0) {
    lines.push('## P1 净窗与留存优化建议', '');
    for (const w of report.警告) lines.push(`- ⚠️ ${w}`);
    lines.push('');
  }
  if (report.错误.length === 0 && report.警告.length === 0) {
    lines.push('- ✅ 台词净窗合理、纯戏剧工程隔离零违规，可直接进入 `导演 备镜包`。', '');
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
