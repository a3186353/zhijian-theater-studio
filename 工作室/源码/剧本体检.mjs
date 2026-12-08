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
import { isPrivateVoiceMode } from './连戏与批处理门禁.mjs';
import {
  scanAlgorithmThrottleTags,
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';

// AI 书面翻译腔与网文空泛心理总结词（不挂 /g 标志，防 .test() 有状态 lastIndex 跨调用污染）
const DIALOGUE_AI_SLOP_RE =
  /看来[^。！？!\n]{0,16}比(?:我们|我|大家)?想象(?:中|的)?更|竟然如此(?:严苛|恐怖|强大|棘手|复杂|可怕|惊人)|不得不说|毫无疑问|显而易见|众所周知|总而言之|从某种(?:意义|程度)上(?:来说|讲)?|严格意义上(?:来说|讲)?/u;

const ACTION_PSYCH_SLOP_RE =
  /眼神(?:中|里)?闪过一丝|眼中闪过一抹|眸中闪过一丝|嘴角勾起一抹(?:弧度|冷笑|邪笑|玩味)|心中暗自?想道|心里(?:飞快)?盘算着|内心深处明白|思绪万千|心中五味杂陈|在心里默默告诉自己|不禁陷入了?沉思|倒吸了一?口凉气|浑身散发着[^，。；\n]{1,10}气场/u;

// 系统/向导越界下主观胜算结论或保姆令（不挂 /g 标志）
const SYSTEM_NANNY_RE =
  /建议宿主|请宿主(?:立刻|马上|尽快)|你不是(?:它|他|她|对方)的对手|胜算(?:为零|不足|渺茫)|快逃|赶紧撤退|切勿轻举妄动/u;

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

  const class1Exempt = Array.isArray(syncPolicy.class1ExemptTerms) ? syncPolicy.class1ExemptTerms : [];
  const titleDeadlines = [...scanConcreteTextDeadlines(parsed.title || ''), ...scanConcreteVisualDeadlines(parsed.title || '')];
  if (titleDeadlines.length > 0) {
    errors.push(`[具体合规死线P0] 剧本标题触碰具体文本/物理死线：${titleDeadlines.join('、')}`);
  }
  const titleClass1 = scanClass1SpecialSubjects(parsed.title || '', class1Exempt);
  if (titleClass1.length > 0) {
    errors.push(`[一类特殊题材提级风险P0] 剧本标题含现实涉政/军警/司法/民族/宗教标识「${titleClass1.join('、')}」→ 须转译为三类架空设定`);
  }

  for (const nf of parsed.nonFullwidthHeadLines) {
    errors.push(
      `[台词标签非全角P0] L${nf.lineNo}（场 ${nf.sceneIndex}）台词头未使用全角六角括号 \`〔开口 / 闭口 OS / 画外〕\`：${nf.raw.slice(0, 28)}`,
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

      const class1Hits = scanClass1SpecialSubjects(rawText, class1Exempt);
      if (class1Hits.length > 0) {
        errors.push(
          `[一类特殊题材提级风险P0] L${lineNo}（场 ${sc.index}）出现现实涉政/军警/司法/民族/宗教一类题材设定「${class1Hits.join('、')}」→ 须剥离并转译为架空科幻/异界求生/奇幻探险专名（锁死 <30万元 三类自审快车道）`,
        );
      }

      const concreteHits = [...scanConcreteVisualDeadlines(rawText), ...scanConcreteTextDeadlines(rawText)];
      if (concreteHits.length > 0) {
        errors.push(
          `[具体合规死线P0] L${lineNo}（场 ${sc.index}）触碰具体物理/文本死线「${concreteHits.join('、')}」（仅拦露点走光/恶俗偷窥/鲜红人血/开膛破肚与5项文本死线，高级荷尔蒙曲线与异兽非红体液放行）`,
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

  const explicitTarget = targetSec !== null && targetSec !== undefined && targetSec !== '' && Number.isFinite(Number(targetSec))
    ? Number(targetSec)
    : null;
  if (explicitTarget && explicitTarget > 0 && parsed.totals.spokenChars / explicitTarget > 6.0) {
    errors.push(
      `[时长容量爆窗P0] 正场纯有声 ${parsed.totals.spokenChars} 字 / 目标 ${explicitTarget}s = ${(parsed.totals.spokenChars / explicitTarget).toFixed(2)} 字/秒 > 6.0 字/秒物理极限`,
    );
  }

  // === 2. 开局结构阻断（不考关键词分，仅拦坐桌静态开会与纯长旁白说明书） ===
  const sc1 = parsed.scenes[0];
  const sc1BodyEvents = sc1.events.filter(e => e.kind === 'action' || e.kind === 'dialogue');
  const openActions = sc1BodyEvents.filter(e => e.kind === 'action').slice(0, 2);
  const openDlgs = sc1BodyEvents.filter(e => e.kind === 'dialogue').slice(0, 2);
  const firstActionText = openActions.map(e => e.text).join('\n');
  const firstDlg = openDlgs[0]?.dlg || null;
  const openBodyWindow = [firstActionText, firstDlg?.spoken || ''].join('\n');

  if (TABLE_MEETING_OPEN_RE.test(firstActionText) && !/撞开|扫翻|掀翻|破门|坍塌/u.test(openBodyWindow)) {
    errors.push('[首屏坐桌开会P0] 场 1 开局直落长桌/会议桌围坐静态开会，观众无法在前 3 秒看见什么变了、谁马上要付代价');
  }
  if (
    sc1BodyEvents[0]?.kind === 'dialogue'
    && /旁白|解说|字幕|背景/u.test(sc1BodyEvents[0].dlg.speaker)
    && countPureSpokenChars(sc1BodyEvents[0].dlg.spoken) > 28
  ) {
    errors.push(`[首屏说明书开局P0] L${sc1BodyEvents[0].lineNo} 开场首拍即为 ${countPureSpokenChars(sc1BodyEvents[0].dlg.spoken)} 字长旁白/字幕卡科普，严禁纯说明书开局`);
  }

  const crossLocParts = sc1.heading.split(/[×↔→]/u).map(s => s.trim()).filter(Boolean);
  if (crossLocParts.length > 3) {
    warnings.push(`[首15s跨空跳切过密] 场 1 标题跨 ${crossLocParts.length} 处场地（${sc1.heading}），前 15 秒跳切 > 2 次易致路人空间迷失`);
  }
  if (firstDlg && FILLER_GREETING_RE.test(firstDlg.spoken)) {
    warnings.push(`[首句寒暄废戏] L${openDlgs[0].lineNo} 开篇首句台词为低张力寒暄「${firstDlg.spoken.slice(0, 18)}」，建议直给变局与代价`);
  }
  const throttleWindow = [parsed.title || '', ...parsed.preSceneLines, sc1.heading || '', openBodyWindow].join('\n');
  const throttleHits = scanAlgorithmThrottleTags(throttleWindow);
  if (throttleHits.length > 0) {
    warnings.push(
      `[算法限流套路词预警] 剧名/简介或开篇前3秒含平台算法降权标签「${throttleHits.join('、')}」→ 转向生死倒计时危机、稀缺资源博弈或巨物/异星高反差奇观`,
    );
  }

  // === 3. 可计算的台词净窗与口语纯净度核查（不设固定句均字数与每三句塞动作机械规则） ===
  let slopHitCount = 0;
  let echoHitCount = 0;

  for (const d of parsed.dialogueLines) {
    const dlgSlops = collectUniqueMatches(d.spoken, DIALOGUE_AI_SLOP_RE);
    if (dlgSlops.length > 0) {
      slopHitCount += dlgSlops.length;
      warnings.push(`[AI书面翻译腔] L${d.lineNo} ${d.speaker}台词含书面套话「${dlgSlops.join('、')}」→ 建议按角色口癖改为自然口语`);
    }
    if (d.category === '画外系统' || /系统|向导/u.test(d.speaker)) {
      const nannyHits = collectUniqueMatches(d.spoken, SYSTEM_NANNY_RE);
      if (nannyHits.length > 0) {
        warnings.push(`[系统越界保姆令] L${d.lineNo} ${d.speaker}出现主观胜算/指挥词「${nannyHits.join('、')}」→ 系统只准报客观硬指标`);
      }
    }
    if (d.breathExceeded) {
      warnings.push(`[单句超气口上限] L${d.lineNo} ${d.speaker}（${d.category}）单句 ${d.pureChars} 字 > ${d.breathLimit} 字气口上限，建议按气口断句`);
    }
  }

  const allActionTextParts = [];
  for (const sc of parsed.scenes) {
    const evs = sc.events.filter(e => e.kind === 'action' || e.kind === 'dialogue');
    for (let k = 0; k < evs.length; k++) {
      const cur = evs[k];
      const prev = k > 0 ? evs[k - 1] : null;
      if (cur.kind === 'action') {
        allActionTextParts.push(cur.text);
        const psychHits = collectUniqueMatches(cur.text, ACTION_PSYCH_SLOP_RE);
        if (psychHits.length > 0) {
          slopHitCount += psychHits.length;
          warnings.push(`[不可拍心理套话] L${cur.lineNo}（场 ${sc.index}）含网文套话「${psychHits.join('、')}」→ 改写为具体视线落点与物理动作`);
        }
      } else if (cur.kind === 'dialogue') {
        const sp = cur.dlg.speaker;
        // 连续空想〔闭口 OS〕独白墙拦截：不可拍心理独白须 100% 转译为战术配合/工具陷阱交互/单镜物理动作
        if (
          prev
          && prev.kind === 'dialogue'
          && isPrivateVoiceMode(cur.dlg.mode)
          && isPrivateVoiceMode(prev.dlg.mode)
          && cur.dlg.speaker === prev.dlg.speaker
        ) {
          slopHitCount++;
          warnings.push(
            `[空想闭口OS独白墙] L${cur.lineNo}（场 ${sc.index}）「${sp}」连续多句闭口心理独白无物理动作承托 → 须 100% 转译为战术配合、精密工具/陷阱交互或单镜物理动作`,
          );
        }

        // 系统/公告紧邻下一句 OS/开口同义复读检测
        if (prev && prev.kind === 'dialogue' && /系统|向导|宇宙意志|公告/u.test(prev.dlg.speaker) && !/系统|向导|宇宙意志|公告/u.test(sp)) {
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

  if (parsed.totals.estEpisodeSecRange[0] >= 65 && parsed.totals.silentActionSec === 0) {
    warnings.push('[缺动作默演时长账] 全集预估 ≥65s 但未标任何 `[动作默演约 Xs]`，易导致导演排镜时听觉塞满台词缺呼吸留白');
  }
  if (parsed.endStateLines.length === 0) {
    warnings.push('[缺集末状态结余] 文末缺少 `## 集末状态` 区块（需登记定妆号、C3 单品道具、账本余额与下集悬念钩子）');
  }
  const lastSc = parsed.scenes.at(-1);
  const lastScEvents = (lastSc?.events || []).filter(e => e.kind === 'action' || e.kind === 'dialogue');
  const tailWindowText = lastScEvents.slice(-2).map(e => e.text || '').join('\n');
  if (
    tailWindowText
    && /(?:安然入睡|安心睡下|平静地睡去|一切恢复了?平静|圆满结束|开心地笑了|各自回房休息)[。！!”"']?$/u.test(tailWindowText.trim())
  ) {
    warnings.push('[集末缺反转或新危机悬念] 尾场落在平淡日常收束 → 单集结尾必落高信息差反转或新危机悬念（参 `--挑卡 02`）');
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
      超气口句数: parsed.totals.breathExceededCount,
      AI书面腔命中数: slopHitCount,
      复读嘴替命中数: echoHitCount,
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
