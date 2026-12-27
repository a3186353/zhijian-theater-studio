import {sourceRange as parseScope} from './取材范围.mjs';
import {adoptedCastIndex} from './编剧备稿.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { collectUniqueMatches, 写入派生文稿, 安全输出路径, 解析项目输入路径, 本地路径, 读JSON } from './存储.mjs';
import {
  arabicNumberToChineseReading,
  countPureSpokenChars,
  normalizeLF,
  parseScreenplayMarkdown,
  publicDisplayRisks,
  PUNCT_AND_SPACE_RE,
  SCENE_CODE_RE,
  SOURCE_MAP_H2_RE,
} from './剧本解析.mjs';
import {
  parseLineRangeSpecs,
  loadProjectSyncPolicy,
  resolveBlindReviewRedactions,
  SCRIPT_ENGINEERING_LEAK_RE,
} from './盲审打包与回填.mjs';
import { DEFAULT_PROMPT_POLICY } from './镜头正文.mjs';
import { isPrivateVoiceMode, parseEpisodeNumber, episodeTiming } from './连戏与批处理门禁.mjs';
import { scanConcreteTextDeadlines } from './合规刻度2026.mjs';

// AI 书面翻译腔、公文红头文件腔与网文空泛心理总结词（不挂 /g 标志，防 .test() 有状态 lastIndex 跨调用污染）
const DIALOGUE_AI_SLOP_RE =
  /看来[^。！？!\n]{0,16}比(?:我们|我|大家)?想象(?:中|的)?更|竟然如此(?:严苛|恐怖|强大|棘手|复杂|可怕|惊人)|不得不说|毫无疑问|显而易见|众所周知|总而言之|从某种(?:意义|程度)上(?:来说|讲)?|严格意义上(?:来说|讲)?|屡立奇功|统筹配发|特此表彰|切实保障|务必落实|高度重视|抓紧落实/u;

const ACTION_PSYCH_SLOP_RE =
  /眼神(?:中|里)?闪过一丝|眼中闪过一抹|眸中闪过一丝|嘴角勾起一抹(?:弧度|冷笑|邪笑|玩味)|心中暗自?想道|心里(?:飞快)?盘算着|内心深处明白|思绪万千|心中五味杂陈|在心里默默告诉自己|不禁陷入了?沉思|倒吸了一?口凉气|浑身散发着[^，。；\n]{1,10}气场/u;

// 系统声源越界下主观胜算结论或保姆令（不挂 /g 标志）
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

const plainField = s => s.normalize('NFKC').replace(/\*\*([^*]+)\*\*|`([^`]+)`/gu, '$1$2').trim();
const unfilled = s => /^(?:待填(?:写)?|待补(?:充)?|〈[^〉]+〉|<[^>]+>)?$/u.test(s.trim().replace(/[。.]$/u, '').trimEnd());
const tableCells = s => s.trim().replace(/^\||\|$/gu, '').split(/(?<!\\)\|/u)
  .map(x => x.trim().replace(/^\*\*([^*]*)\*\*$/u, '$1').trim());

function auditDraftHeader(parsed, warnings, explicitTarget) {
  const ranges = [];
  const notes = parsed.preSceneLines.map(plainField);
  if (/〈集名〉|<集名>/u.test(parsed.title) || (parsed.title === '未命名分场剧本' && notes.length)) {
    warnings.push('[剧本题头] 缺集名');
  }
  for (const note of notes) {
    if (note.includes('原著章段起止行号、目标时长区间与版次')) warnings.push('[剧本题头] 模板未填原著行号、时长和版次');
    for (const field of note.replace(/^>\s*/u, '').split(/[|;]|,(?=\s*(?:原著|目标时长|版次|剧本版本))/u)) {
      const match = field.trim().match(/^(原著(?:(?:章段)?(?:起止)?行号?)?|目标时长(?:区间)?|版次|剧本版本)\s*[:=]\s*(.*)$/u);
      if (!match) continue;
      const [, key, raw] = match;
      const value = raw.replace(/。$/u, '').trim();
      if (unfilled(value)) {
        warnings.push('[剧本题头] ' + key + '未填');
      } else if (key.startsWith('原著')) {
        if (key === '原著' && !/^L/iu.test(value)) continue;
        const span=parseScope(value);
        if (!span) {warnings.push('[剧本题头] 原著范围待核');continue;}
        const [start,end]=span;
        if (start < 1 || end < 1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) warnings.push('[剧本题头] 原著行号无效');
        else if (start > end) warnings.push('[剧本题头] 原著行号逆序');
        else ranges.push([start, end]);
      } else if (key.startsWith('目标时长')) {
        const span = value.match(/^(-?\d+(?:\.\d+)?)\s*(?:秒|s)?(?:\s*[-—–~至]\s*(-?\d+(?:\.\d+)?)\s*(?:秒|s)?)?$/iu);
        if (!span) continue;
        const start = Number(span[1]), end = Number(span[2] ?? span[1]);
        if (start <= 0 || end <= 0) warnings.push('[剧本题头] 目标时长须大于零');
        else if (start > end) warnings.push('[剧本题头] 目标时长逆序');
        else if (explicitTarget && /(?:秒|s)$/iu.test(value) && (explicitTarget < start || explicitTarget > end)) {
          warnings.push('[剧本题头] 目标时长 ' + explicitTarget + 's 超出标注范围 ' + value);
        }
      } else if (/^v?[\d.]+$/iu.test(value) && !/^v?\d+(?:\.\d+)*$/iu.test(value)) {
        warnings.push('[剧本题头] 数字版次格式不完整');
      }
    }
  }
  if(ranges.length>1)warnings.push('[剧本题头] 原著范围不唯一，待核');
  return ranges.length === 1 ? ranges[0] : null;
}

const diagnosticLabels = new Set(['G夺目标','I放/套信息','I放信息','I套信息','L换筹码','W精准刺伤',
  'C逼选择','R改写理解','A触发行动','T推拉','H泄露','Y余震']);
function hasDiagnosticCode(text) {
  for (const tag of text.matchAll(/【([^【】\n]{1,48})】|〔([^〔〕\n]{1,48})〕|\[([^\[\]\n]{1,48})\]/gu)) {
    const label = plainField(tag[1] ?? tag[2] ?? tag[3]).replace(/\s+/gu,'');
    if (diagnosticLabels.has(label) || /^(?:对白)?(?:功能码|诊断码)[:=]?[GILWCRATHY](?:[+/,、][GILWCRATHY])*$/u.test(label)) return true;
  }
  return false;
}

function auditSceneHeads(scenes, warnings) {
  const seen = new Set();
  for (const sc of scenes) {
    if (!SCENE_CODE_RE.test(sc.heading)) continue;
    const code = sc.sceneCode.replace(/^0+(?=\d)/u, '');
    if (seen.has(code)) warnings.push('[场号重复] L' + sc.startLineNo + ' 场 ' + code);
    seen.add(code);
    const head = plainField(sc.heading.replace(SCENE_CODE_RE, '')).replace(/^[】|:\s]+/u, '');
    const fields = new Map();
    for (const row of [head, ...sc.metaLines.map(plainField)]) {
      for (const part of row.replace(/^>\s*/u, '').split(/[;|·]/u)) {
        const field = part.trim().match(/^(地点|时间)\s*:\s*(.*)$/u);
        if (field) fields.set(field[1], field[2]);
      }
    }
    const slots = head.split('·').map(x => x.replace(/[〈〉]/gu, '').trim());
    const missing = ['地点', '时间'].filter((key, i) => {
      if (fields.has(key)) return unfilled(fields.get(key));
      if (head && slots.length === 1) return false; // 自由格式场名不推断缺项
      return unfilled(slots[i] ?? '') || slots[i] === key;
    });
    if (missing.length) warnings.push('[场头待补] L' + sc.startLineNo + ' 场 ' + code + ' 缺' + missing.join('、'));
  }
}

const SOURCE_ACTIONS = ['保留', 'S1删', 'S2剪', 'L1因果修补', 'L2因果修补', 'L1–L2因果修补', 'S3拍板', 'L3拍板'];
const normalizeAction = action => action.replace(/\s/gu, '').replace(/[-—~～至]/gu, '–')
  .toUpperCase().replace(/^L1–2/u, 'L1–L2').replace(/^S2压缩转场$/u,'S2剪').replace(/^L1逻辑微补$/u,'L1因果修补')
  .replace(/^S3(?:删|删除|剪|挪|挪位|跨集挪位|拆合|拍板)?$/u, 'S3拍板')
  .replace(/^L3(?:改|重构|因果重构|设定重构|核心设定|拍板)?$/u, 'L3拍板');
const validSourceAction = action => SOURCE_ACTIONS.includes(normalizeAction(action));
const sourceSpan = /^L([1-9]\d*)\s*(?:[-—–~～至]\s*L?([1-9]\d*))?$/iu;
function rangeKey(m) {
  if (!m) return null;
  const start = Number(m[1]), end = Number(m[2] ?? m[1]);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? start + '-' + end : null;
}

// 只核已标注的改编决定，不从情节推断分级或授权。
function auditAdaptations(entries, rows, final, errors, warnings, sourceRange) {
  if (!Array.isArray(entries)) return errors.push('[改编清单] 需要记录数组');
  const clean = x => plainField(x).replace(/[\s。.!！?？、，,；;]+$/gu,'');
  const filled = x => typeof x === 'string' && /[\p{L}\p{N}]/u.test(clean(x)) && !unfilled(clean(x))
    && !/^(?:无|待定|待复核|待确认|未确认|否|false)$/iu.test(clean(x));
  const cited = x => filled(x) && !/^(?:有|是|已确认|已批准|true|ok|无记录|暂无|无依据|(?:主创)?(?:尚未|未|待|不)(?:获|获得|得到)?(?:主创)?(?:确认|同意|批准|拍板|通过))$/iu.test(clean(x).replace(/\s/gu,''));
  const expected = {S1:['S1删'], S2:['S2剪'], L1:['L1因果修补','L1–L2因果修补']};
  for (const [i, entry] of entries.entries()) {
    const label = '[改编清单] 第 ' + (i+1) + ' 条 ';
    if (!entry || typeof entry.分级 !== 'string' || !/^[SL][123]$/u.test(entry.分级)) {
      errors.push(label+'分级应为 S1–S3 或 L1–L3');
      continue;
    }
    const {行号,分级,改幅百分比,单段快剪秒,方案,确认记录,复核依据} = entry;
    const span = typeof 行号 === 'string' && plainField(行号).match(sourceSpan);
    const key = rangeKey(span);
    if (!key) { errors.push(label+'原著行号无效'); continue; }
    const missing = [];
    if (sourceRange && (+span[1] < sourceRange[0] || +(span[2] ?? span[1]) > sourceRange[1])) missing.push('原著行号超出题头范围');
    if (expected[分级]) {
      const list = rows.get(key) || [];
      if (!list.length) missing.push('原著对照未登记');
      else if (list.length > 1) missing.push('对照行不唯一');
      else {
        const row = list[0];
        if (!expected[分级].includes(normalizeAction(row.action))) missing.push('与对照表 L'+row.line+' 处理不符');
        if (!filled(row.reason)) missing.push('缺理由');
        if (!filled(row.point)) missing.push('缺原著要点');
      }
    }
    if ((分级 === 'S3' || 分级 === 'L3') && rows.has(key)) {
      for (const row of rows.get(key)) {
        const rowAct = normalizeAction(row.action);
        if (rowAct !== '保留' && rowAct !== (分级 + '拍板')) {
          missing.push('与对照表 L' + row.line + ' 处理不符（' + 分级 + ' 不可降级标为 ' + row.action.trim() + '）');
        }
      }
    }
    if (单段快剪秒 !== undefined &&
        (分级 !== 'S2' || !Number.isFinite(单段快剪秒) || 单段快剪秒 <= 0)) {
      missing.push('S2 单段快剪秒数应为正数');
    }
    if (Number.isFinite(单段快剪秒) && 单段快剪秒>0 && (单段快剪秒<3 || 单段快剪秒>12)) warnings.push(label+'快剪超过常用范围，试排确认能读懂且不拖沓');
    if (改幅百分比 !== undefined && (!Number.isFinite(改幅百分比) || 改幅百分比 < 0 || 改幅百分比 > 100)) {
      errors.push(label+'改幅百分比应为 0 到 100 的数字');
    }
    if (分级 === 'L3') {
      const chapters = 复核依据?.后续章;
      const valid = Array.isArray(chapters) && chapters.length>0 &&
        chapters.every((n,k) => Number.isSafeInteger(n) && n > 0 && (k === 0 || n === chapters[k-1]+1));
      if (!cited(复核依据?.总纲) && !valid) missing.push('复核依据缺少总纲定位或获准核对的连续后续章号');
    }
    if (分级 === 'S3' || 分级 === 'L3' || entry.跨集挪位===true || entry.改核心设定===true || entry.删灵魂金句===true) {
      if (!Array.isArray(方案) || new Set(方案.filter(filled).map(clean)).size < 2) missing.push('缺两套不同方案');
      if (!cited(确认记录)) missing.push('缺主创确认记录');
      warnings.push(label+'人工核对复核依据、主创确认及适用版本');
    }
    if (missing.length) (final ? errors : warnings).push(label+行号+' '+分级+' '+missing.join('、'));
  }
}

export function draftScreenplayHandoff(script, syncPolicy = {}) {
  const lf = normalizeLF(script);
  const { scenes } = parseScreenplayMarkdown(lf, { syncPolicy });
  if (!scenes.length) throw Error('无有效场次');
  const 戏眼 = scenes.filter(sc => sc.eyeAndIrony.split(/[；;]/u).every(unfilled))
    .map(sc => ({ 场号: sc.sceneCode || String(sc.index), 场头行: sc.startLineNo }));
  const 处理 = [], 警告 = [];
  auditSourceTable(lf, 警告, null, 处理);
  return { 草稿: { 戏眼, 处理, 可选处理: [...SOURCE_ACTIONS] }, 警告 };
}

function auditSourceTable(text, warnings, sourceRange, unresolved = null, rows = null, finalDraft = false) {
  const vacant=x=>unfilled(x) || /^(?:无|略|同上|待定|待核|待补.*|待填写|不详|暂无|TBD|N\/?A|[.。…\s_—–-]+)$/iu.test(plainField(x)) || !/[\p{L}\p{N}]/u.test(x);
  const lines = text.split('\n');
  const i = lines.findIndex(line => SOURCE_MAP_H2_RE.test(line.trim()));
  if (i < 0) {
    warnings.push('[交接待补] 缺原著对照');
    return;
  }
  let columns = null, bridgeCol = -1, count = 0, content = false, table = false, sawPipe = false, hasNonKeepWithoutBridgeCol = false;
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j].trim();
    if (/^##\s/u.test(line)) break;
    if (line) content = true;
    if (!line.includes('|')) {
      columns = null;
      bridgeCol = -1;
      continue;
    }
    const parts = tableCells(line);
    if (parts.length >= 3 && (line.startsWith('|') || line.endsWith('|'))) sawPipe = true;
    if (!columns || /^\|?\s*:?-+:?\s*\|/u.test(lines[j + 1]?.trim() || '')) {
      for (const [k, cell] of parts.entries()) {
        const value = plainField(cell);
        parts[k] = value;
        if (value === '原著行号') parts[k] = '行号';
        if (value === '要点') parts[k] = '原著要点';
      }
      const keys = ['行号', '原著要点', '处理', '理由'];
      const indices = keys.map(name => parts.indexOf(name));
      if (line.includes('|') && indices.filter(n => n >= 0).length >= 2) {
        const missing = keys.filter((_, k) => indices[k] < 0);
        const duplicate = keys.filter((key, k) => parts.lastIndexOf(key) !== indices[k]);
        if (missing.length) warnings.push('[原著对照] L' + (j + 1) + ' 缺列 ' + missing.join('、'));
        if (duplicate.length) warnings.push('[原著对照] L' + (j + 1) + ' 重复列 ' + duplicate.join('、'));
        columns = missing.length || duplicate.length ? null : indices;
        bridgeCol = columns ? parts.findIndex(name => /补桥落点/u.test(name)) : -1;
        table = true;
      }
      continue;
    }
    if (parts.every(x => /^:?-+:?$/u.test(x))) continue;
    count++;
    const [range, point, action, reason] = columns.map(n => parts[n] ?? '');
    const bridge = bridgeCol >= 0 ? (parts[bridgeCol] ?? '') : null;
    const issues = [];
    const m = range.match(sourceSpan);
    if (rows && rangeKey(m)) {
      const key = rangeKey(m);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push({line:j+1, action, reason, point,bridge});
    }
    if (!m) issues.push('行号需核对');
    else if (m[2] && +m[2] < +m[1]) issues.push('行号逆序');
    else if (sourceRange && (+m[1] < sourceRange[0] || +(m[2] ?? m[1]) > sourceRange[1])) {
      issues.push('行号超出题头 L' + sourceRange.join('–L'));
    }
    if (vacant(point)) issues.push('缺原著要点');
    if (!validSourceAction(action)) {
      issues.push('处理方式需核对');
      unresolved?.push({ 行: j + 1, 列: columns[2] + 1, 理由列: columns[3] + 1, 原处理: action, 原理由: reason });
    } else if (!/^保留$/u.test(action.trim())) {
      if (bridge === null) hasNonKeepWithoutBridgeCol = true;
      else if (vacant(bridge)) issues.push('缺补桥落点');
    }
    if (vacant(reason)) issues.push('缺理由');
    if (issues.length) warnings.push('[原著对照] L' + (j + 1) + ' ' + issues.join('、'));
  }
  if (finalDraft && table && hasNonKeepWithoutBridgeCol) {
    warnings.push('[原著对照] 含删改行但未设「补桥落点」列 → 正式定稿须复用原表补上承接落点');
  }
  if (!content || (table && !count) || (finalDraft && !table && !sawPipe)) warnings.push('[原著对照] 对照表为空');
  if (sawPipe && !table) warnings.push('[原著对照] 未识别表头');
}

function auditEndFields(lines, warnings) {
  const key = /^(?:服装)?定妆号?$|^伤损(?:变化)?$|^(?:核心)?(?:单品)?道具(?:去向|归属)$/u;
  const missing = new Set();
  let columns = null;
  for (const [i, raw] of lines.entries()) {
    const line = plainField(raw);
    if (/^(?:[-*]\s*)?〈[^〉]*定妆[^〉]*伤损[^〉]*道具去向[^〉]*〉$/u.test(line)) {
      warnings.push('[集末明细] 模板未填定妆、伤损和道具去向');
    }
    if (line.startsWith('|')) {
      const parts = tableCells(line);
      if (tableCells(lines[i + 1] ?? '').every(x => /^:?-+:?$/u.test(x))) {
        columns = parts;
        if (columns.some(name => key.test(name)) && !lines[i + 2]?.startsWith('|')) warnings.push('[集末明细] 空表');
      } else if (columns && !parts.every(x => /^:?-+:?$/u.test(x))) {
        columns.forEach((name, index) => {
          if (key.test(name) && unfilled(parts[index] ?? '')) missing.add(name);
        });
      }
      continue;
    }
    columns = null;
    for (const field of line.replace(/^[-*]\s*/u, '').split(/[;|]/u)) {
      const match = field.trim().match(/^([^:]+):\s*(.*)$/u);
      if (match && key.test(match[1].trim()) && unfilled(match[2])) missing.add(match[1].trim());
    }
  }
  if (missing.size) warnings.push('[集末明细] 未填' + [...missing].join('、'));
}

function auditEndBalance(lines, warnings) {
  // 只核对明确的积分/余额加减式。小数先放大为整数，避免浮点舍入。
  for (const raw of lines) {
    const line = plainField(raw).replaceAll('−', '-')
      .replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu, '').replaceAll(/\s/gu, '');
    for (const m of line.matchAll(/(?:积分|余额):?(-?\d+(?:\.\d+)?(?:[+-]\d+(?:\.\d+)?)+)=(-?\d+(?:\.\d+)?)(?=$|[点分。;]|,(?!\d)|(?:积分|余额):?-?\d)/gu)) {
      if (m[0].length > 512) continue;
      const numbers = m[1].match(/[+-]?\d+(?:\.\d+)?/gu);
      const scale = Math.max(...[...numbers, m[2]].map(s => s.split('.')[1]?.length || 0));
      const fixed = s => {
        const [whole, fraction = ''] = s.split('.');
        return BigInt(whole + fraction.padEnd(scale, '0'));
      };
      const total = numbers.reduce((a, v) => a + fixed(v), 0n);
      if (total === fixed(m[2])) continue;
      const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
      const actual = scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits;
      warnings.push('[余额不符] ' + m[0] + '，加减结果为 ' + (total < 0n ? '-' : '') + actual);
    }
  }
}

/**
 * 基于唯一剧本解析器确定性检查纯戏剧工程隔离、合规死线与可计算的台词净窗（零磁盘写操作；不含首屏关键词考分与脱水率评分）。
 */
export function auditScreenplayQuality(scriptText, { syncPolicy = {}, targetSec = null, finalDraft = false, adaptations, cast, scriptPath = null } = {}) {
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
        无声弹幕句数: 0,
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

  for (const scene of parsed.scenes) {
    if (!scene.eyeAndIrony) warnings.push('[交接待补] 场 ' + scene.index + ' 缺戏眼');
  }
  const supplied = targetSec !== null && targetSec !== undefined;
  const seconds = typeof targetSec === 'number' || typeof targetSec === 'string' ? Number(targetSec) : NaN;
  const decimal = typeof targetSec !== 'string' || /^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(targetSec.trim());
  const explicitTarget = supplied && Number.isFinite(seconds) && seconds > 0 && (!finalDraft || decimal) ? seconds : null;
  if (typeof finalDraft !== 'boolean') errors.push('[正式定稿P0] 需传布尔值');
  if (finalDraft === true && !supplied) errors.push('[目标时长P0] 正式定稿必须显式传入目标时长（秒）');
  const sourceRange = auditDraftHeader(parsed, warnings, explicitTarget);
  auditSceneHeads(parsed.scenes, warnings);
  const rows=new Map(),final=finalDraft===true;
  if (adaptations!==undefined || syncPolicy.requireSourceMap===true || final || SOURCE_MAP_H2_RE.test(lf)) {
    const diagnostics=[];
    auditSourceTable(lf,diagnostics,sourceRange,null,rows,final);
    (final?errors:warnings).push(...diagnostics);
    if (final && !sourceRange) errors.push('[原著取材] 题头缺唯一可核的全书行号范围');
    const known=new Set(parsed.scenes.map(c=>String(c.sceneCode || c.index).replace(/^0+/u,'')));
    for(const [key,group] of rows) {
      if(group.length>1) (final?errors:warnings).push('[原著对照] 同一行段重复，合并取舍 '+key);
      for(const row of group) {
        const normAct = normalizeAction(row.action);
        if (normAct === 'S3拍板' || normAct === 'L3拍板') {
          const reqGrade = normAct.slice(0, 2);
          const matchedEntry = Array.isArray(adaptations) && adaptations.find(x =>
            typeof x?.行号 === 'string' && rangeKey(plainField(x.行号).match(sourceSpan)) === key && x.分级 === reqGrade);
          if (!matchedEntry) {
            (final ? errors : warnings).push('[原著对照] L' + row.line + ' 标注 ' + normAct + '，'
              + (final ? '正式定稿须在改编清单提供同区间 ' : '定稿前须在改编清单补齐同区间 ')
              + reqGrade + ' 的两套方案与主创确认记录');
          }
        }
        if (!row.bridge || normAct==='保留') continue;
        const cue=row.bridge.normalize('NFKC');
        const place='[原著对照] L'+row.line+' ';
        const refs=[...cue.matchAll(/(?:场\s*0*(\d+[A-Za-z]?)|第\s*0*(\d+)\s*场)/gu)];
        const cross=/(?:交|移|挪|转|延|推|留|并|挪至|放)(?:到|给|至|入|往|在)?\s*(?:EP\s*\d+|下(?:一)?集|第\s*\d+\s*集)/iu.test(cue);
        if(cross) {
          const entry=Array.isArray(adaptations) && adaptations.find(x=>typeof x?.行号==='string' && rangeKey(plainField(x.行号).match(sourceSpan))===key);
          if (!entry || !(entry.跨集挪位===true || ['S3','L3'].includes(entry.分级))) (final?errors:warnings).push(place+'跨集挪位须关联原行号的两案和主创确认记录');
        } else if (refs.some(m=>!known.has(m[1]||m[2]))) (final?errors:warnings).push(place+'补桥指向不存在的场次');
        else if (/^场\s*(?:X|\d+)[\s。]*$/iu.test(cue)) (final?errors:warnings).push(place+'补桥只写了场号，缺可见动作或原句');
        else if (!refs.length && !/开[场头篇]|集末|结尾|起幅|尾镜|末场|[「“]/u.test(cue)) warnings.push(place+'未定位补桥场句，对稿核承接');
      }
    }
    if (adaptations!==undefined) auditAdaptations(adaptations, rows, final, errors, warnings, sourceRange);
  }
  const endStateLines = parsed.endStateLines.join('\n').replace(/<!--[\s\S]*?-->/gu, '')
    .split('\n').map(line => line.trim()).filter(Boolean);
  auditEndFields(endStateLines, warnings);
  auditEndBalance(endStateLines, warnings);
  const originalLines = lf.replace(/<!--[\s\S]*?-->/gu, s => s.replace(/[^\n]/gu, '')).split('\n');
  for (const scene of parsed.scenes) {
    for (const e of scene.events) {
      if (e.kind !== 'action') continue;
      const counted = scene.silentActionMarks.filter(m => m.lineNo === e.lineNo);
      const pending = counted.reduce((s, mark) => s.replace(mark.raw, '[]'), e.text);
      const durations = pending.matchAll(/(?:连续无声(?:表演)?|无声表演|默演)[，,\s]*(?:约|恰好)?\s*(?:\d+(?:\.\d+)?|[零〇一二三四五六七八九十百两半]+)\s*(?:秒|s)/giu);
      for (const m of durations) {
        if (counted.length && !/(?:\[动作|接着|随后|然后|再|另)\s*$/u.test(pending.slice(0, m.index))) continue;
        warnings.push('[默演未计时] L' + e.lineNo + ' 未计入净窗，核对 [动作默演 Xs]');
        break;
      }
    }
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

      if (ev.kind === 'action') {
        const {exposed,uncertain} = publicDisplayRisks(rawText,redactions.privateSystemLeakRe);
        if (exposed.length) errors.push('[私域画面泄密P0] L'+lineNo+' 公开展示私域词 '+exposed.join('、'));
        if (uncertain.length) warnings.push('[画面受众待核] L'+lineNo+' 核谁能看见 '+uncertain.join('、'));
      }
      const main = originalLines[lineNo-1].split(/\*\*[^*〔\n]{1,24}〔(?:有声|无声)弹幕[^〕\n]*〕\*\*/u,1)[0];
      if (hasDiagnosticCode(main)) errors.push('[诊断标记P0] L'+lineNo+' 正文残留写后功能码');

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
          && !(['画外系统','画外声源'].includes(dlg.category) && redactions.publicExemptSet.has(dlg.speaker))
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
  }

  if (supplied && !explicitTarget) errors.push('[目标时长P0] 目标时长必须为大于零的秒数');
  const totalAudibleChars = parsed.totals.spokenChars + (parsed.totals.voicedDanmakuChars || 0);
  const hardSpeechCps = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.爆窗阻断) || 7.5;
  const warnSpeechCps = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.偏快提醒) || 6.0;
  if (explicitTarget && explicitTarget > 0) {
    const breathReserveSec = Number((parsed.totals.dialogueCount * 0.35).toFixed(2));
    const minSilent = Number(parsed.scenes.reduce((t, s) => t + s.silentActionMarks.reduce((n, m) => n + m.minSec, 0), 0).toFixed(6));
    const effectiveSpeechWindow = Number((explicitTarget - minSilent - breathReserveSec).toFixed(6));
    const effectiveCps = effectiveSpeechWindow > 0 ? totalAudibleChars / effectiveSpeechWindow : Infinity;
    if (minSilent > explicitTarget || (totalAudibleChars > 0 && effectiveSpeechWindow <= 0)) {
      errors.push('[时长容量爆窗P0] 最短默演 ' + minSilent + 's，目标 ' + explicitTarget + 's，净窗不足');
    } else if (totalAudibleChars >= 10 && (effectiveSpeechWindow <= 0 || effectiveCps > hardSpeechCps || totalAudibleChars / explicitTarget > hardSpeechCps)) {
      const rateDisplay = Number.isFinite(effectiveCps) ? `${effectiveCps.toFixed(2)} 字/秒` : '净窗≤0s';
      errors.push(
        `[时长容量爆窗P0] 正场+有声弹幕纯有声 ${totalAudibleChars} 字 / 扣除默演(${minSilent}s)与换气(${breathReserveSec}s)后有效说话净窗 ${effectiveSpeechWindow}s（目标总长 ${explicitTarget}s）= ${rateDisplay} > ${hardSpeechCps} 字/秒物理极限`,
      );
    } else if (totalAudibleChars > 0 && (effectiveCps > warnSpeechCps || totalAudibleChars / explicitTarget > warnSpeechCps)) {
      warnings.push(
        `[语速偏快提醒] 有效说话净窗语速 ${effectiveCps.toFixed(2)} 字/秒（> ${warnSpeechCps} 字/秒），请核听气口或适当放宽目标时长`,
      );
    }
  }
  const estMin = parsed.totals.estEpisodeSecRange?.[0] ?? 0;
  const estMax = parsed.totals.estEpisodeSecRange?.[1] ?? 0;
  const epNum=parseEpisodeNumber(parsed.title || '') ?? parseEpisodeNumber(scriptPath || '');
  const {maxSec:approvedMaxSec,minSec,preferredMax}=episodeTiming(syncPolicy,epNum);
  if (epNum && minSec && estMax>0 && estMax<minSec) warnings.push('[集长待核] 估时上沿 '+estMax+'s 低于项目正片底线 '+minSec+'s，先试读，发行按实测核');
  if (epNum && preferredMax && (explicitTarget || estMin)>preferredMax)
    warnings.push('[集长取舍] 目标或估时超过项目建议区间 '+preferredMax+'s，核自然接点，拆集仍须主创拍板');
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
    warnings.push('[首屏坐桌开会提醒] 场 1 开局落于长桌/会议桌围坐，请核对前 15 秒是否在静态开会');
  }
  const firstDlgIdx = sc1BodyEvents.findIndex(e => e.kind === 'dialogue');
  if (firstDlgIdx >= 0 && firstDlgIdx <= 2) {
    const preDlgText = sc1BodyEvents.slice(0, firstDlgIdx).map(e => e.text || '').join('\n');
    const preSilentSec = sc1.silentActionMarks.filter(m => m.lineNo < sc1BodyEvents[firstDlgIdx].lineNo)
      .reduce((sum, mark) => sum + mark.sec, 0);
    const d0 = sc1BodyEvents[firstDlgIdx].dlg;
    if (
      preSilentSec < 15
      && preDlgText.replace(/\[[^\]]*\]/gu, '').trim().length < 80
      && (/^(?:旁白|解说|字幕卡?)$/u.test(d0.speaker) || /旁白|解说/u.test(d0.mode))
      && countPureSpokenChars(d0.spoken) > 28
    ) {
      warnings.push(`[首屏长旁白提醒] L${sc1BodyEvents[firstDlgIdx].lineNo} 前 15 秒首段即为 ${countPureSpokenChars(d0.spoken)} 字长旁白/解说，请核对前 5 秒是否可见物理险境、反常物证或代价抉择`);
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
      warnings.push(`[AI书面翻译腔] L${d.lineNo} ${d.speaker}台词含书面套话「${dlgSlops.join('、')}」→ 这话说给谁、听完对方会做什么？若是角色故意念公文可保留并看听者损失，否则按口癖改为自然口语`);
    }
    if (d.category==='画外系统') {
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
  const STUDIO_TITLE_RE = /(?:主持|解说|评论员)/u;
  const STUDIO_LOC_RE = /(?:演播室|演播厅|解说台|直播室)/u;
  const FIELD_RETURN_RE = /(?:切回|镜头一转|与此同时|另一边|回到现场)/u;
  const TIME_PHASE_BREAK_RE = /(?:次日|翌日|半小时后|数小时后|入夜|深夜|零点|天亮|破晓|片刻后)/u;
  const PREMATURE_RELIEF_RE = /(?:得亏|幸亏|亏得|还好|好在)[^。！？\n]{0,14}(?:提前躲|躲在?树后|躲进|避开|藏好|机灵|跑得快|没被发现|没事|安全了)/u;
  const ONGOING_THREAT_RE = /(?:逼近|追杀|开火|逼来|扑杀|腾空|俯冲|咆哮|追击|嘶吼|袭来)/u;
  const isBroadcast = d => d.category==='画外系统' || d.category==='画外公告';
  const customStudioSpeakers = Array.isArray(syncPolicy?.studioCommentatorSpeakers)
    ? syncPolicy.studioCommentatorSpeakers.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  const soloProtagonists = Array.isArray(syncPolicy?.soloProtagonistSpeakers)
    ? syncPolicy.soloProtagonistSpeakers.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  const isNamedCommentator = sp => customStudioSpeakers.includes(sp) || (syncPolicy.hasPublicLivestreamShell===true && STUDIO_TITLE_RE.test(sp));
  const allActionTextParts = [];
  let prevSceneFieldTail = [];
  for (const sc of parsed.scenes) {
    const evs = sc.events.filter(e => e.kind === 'action' || e.kind === 'dialogue');
    const curSceneFieldTexts = [];
    let inStudioBlock = STUDIO_LOC_RE.test(sc.heading) && !/[×↔→]/u.test(sc.heading);
    let osRunSpeaker = null;
    let osRunChars = 0;
    let osRunCount = 0;
    let osRunText = '';
    let osRunWarned = false;
    for (let k = 0; k < evs.length; k++) {
      const cur = evs[k];
      const prev = k > 0 ? evs[k - 1] : null;
      if (cur.kind === 'action') {
        if (STUDIO_LOC_RE.test(cur.text)) {
          inStudioBlock = true;
        } else if (
          inStudioBlock
          && !/(?:屏幕|大屏|主屏|画面)(?:里|中|上)/u.test(cur.text)
          && (FIELD_RETURN_RE.test(cur.text) || soloProtagonists.some(n => cur.text.includes(n)))
        ) {
          inStudioBlock = false;
        }
        osRunSpeaker = null;
        osRunChars = 0;
        osRunCount = 0;
        osRunText = '';
        osRunWarned = false;
        allActionTextParts.push(cur.text);
        const psychHits = collectUniqueMatches(cur.text, ACTION_PSYCH_SLOP_RE);
        if (psychHits.length > 0) {
          slopHitCount += psychHits.length;
          warnings.push(`[不可拍心理套话] L${cur.lineNo}（场 ${sc.index}）含网文套话「${psychHits.join('、')}」→ 哪件正在做的事会因此发生变化？先写具体视线落点与手上动作，必要时保留一句真心话`);
        }
      } else if (cur.kind === 'dialogue') {
        const sp = cur.dlg.speaker;
        const isSys = isBroadcast(cur.dlg);
        const isProtagonist = soloProtagonists.some(n => sp === n || sp.includes(n));
        if (isNamedCommentator(sp)) {
          inStudioBlock = true;
        } else if (!isSys && (isProtagonist || isPrivateVoiceMode(cur.dlg.mode))) {
          inStudioBlock = false;
        }
        const isStudioSpeaker = !isSys && !isProtagonist && (isNamedCommentator(sp) || (inStudioBlock && !isPrivateVoiceMode(cur.dlg.mode)));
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
        if (prev && prev.kind === 'dialogue' && isBroadcast(prev.dlg)) {
          nearSysEvt = prev;
        } else if (
          k >= 2
          && prev?.kind === 'action'
          && String(prev.text || '').replace(/\[动作默演[^\]]*\]/gu, '').trim().length <= 45
          && evs[k - 2]?.kind === 'dialogue'
          && isBroadcast(evs[k - 2].dlg)
        ) {
          nearSysEvt = evs[k - 2];
        }
        if (nearSysEvt && !isSys) {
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
        if (prev && prev.kind === 'action' && !isSys) {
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
        // 演播室/解说跨拍复读前段已演明的现场动作/心声，或在当波危机未落定前提前报平安泄气（放行带今昔对比/认知落差的情绪放大器）
        if (isStudioSpeaker) {
          const fieldPool = curSceneFieldTexts.length > 0 ? curSceneFieldTexts.slice(-4) : prevSceneFieldTail;
          const isEmotionAmplifier = /(?:以前|当初|上次|之前|早先)[^。！？\n]{0,24}(?:现在|如今|直接|正面|居然|一箭|一招|秒)|(?:远超|翻倍|头一回|第一次|破防|全球|全民|全网)/u.test(cur.text);
          if (fieldPool.length > 0 && !isEmotionAmplifier) {
            const normField = normalizeForEcho(fieldPool.join(''));
            const normCur = normalizeForEcho(cur.text);
            if (normCur.length >= 8 && normField.length >= 10 && directionalBigramCoverage(normCur, normField) >= 0.58) {
              echoHitCount++;
              warnings.push(`[演播室复读已知动作] L${cur.lineNo} ${sp}切回演播室重复前段已演明的现场动作/心声 → 演播室禁当复读机，仅限补主角未知新隐患或今昔对比情绪放大器`);
            }
          }
          if (PREMATURE_RELIEF_RE.test(cur.text)) {
            const nearFollowParts = [];
            for (const nxt of evs.slice(k + 1, k + 5)) {
              const txt = String(nxt.text || '');
              if (nxt.kind === 'action' && TIME_PHASE_BREAK_RE.test(txt)) break;
              if (nxt.kind === 'dialogue' && isBroadcast(nxt.dlg)) continue;
              nearFollowParts.push(txt);
            }
            if (ONGOING_THREAT_RE.test(nearFollowParts.join('\n'))) {
              warnings.push(`[场外提前报平安泄气] L${cur.lineNo} ${sp}在当波危机落定前替主角松气报平安 → 建议待怪兽离场落定后再切演播室，严禁腰斩危机泄气`);
            }
          }
        }
      }
      const isSysDlg = cur.kind === 'dialogue' && isBroadcast(cur.dlg);
      if (!inStudioBlock && !isSysDlg) {
        curSceneFieldTexts.push(String(cur.text || '').replace(/\[动作默演[^\]]*\]/gu, ''));
      }
    }
    if (curSceneFieldTexts.length > 0) {
      prevSceneFieldTail = curSceneFieldTexts.slice(-3);
    }
  }

  const fullActionCorpus = allActionTextParts.join('\n');
  for (const [label, re] of MICRO_ACT_CLICHE_PATTERNS) {
    const count = [...fullActionCorpus.matchAll(re)].length;
    if (count >= 4) {
      warnings.push(`[微动作套话复读] 全集重复「${label}」达 ${count} 次 → 每次由谁触发、后果有何不同？若关系步步紧逼可保留，纯填词重复请撤去或换真实停手动作`);
    }
  }

  if (!endStateLines.some(line => !/^-{3,}$/u.test(line))) {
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
    warnings.push('[集末缺反转或新危机悬念] 尾场落在平淡日常或软性转场收束 → 核对结尾是否兑现本集承诺并留住下一集的吸引力（参 `--挑卡 02`）');
  }

  // 非侵入式说话人声口分布与零积分可拍性提醒（不污染纯戏剧正文）
  const speakerStats = Object.create(null);
  for (const d of parsed.dialogueLines) {
    if (!speakerStats[d.speaker]) speakerStats[d.speaker] = { count: 0, chars: 0, osCount: 0 };
    speakerStats[d.speaker].count += 1;
    speakerStats[d.speaker].chars += d.pureChars;
    if (d.category === '闭口心声') speakerStats[d.speaker].osCount += 1;
  }
  const castGaps=[];
  if (cast!==undefined) {
    const named=cast?.required??[], minor=cast?.incidental??[];
    if (!Array.isArray(cast?.cards) || cast.cards.some(a=>!Array.isArray(a)||!a.length||a.some(k=>typeof k!=='string'||!k.trim()))
      || [named,minor].some(xs=>!Array.isArray(xs)||xs.some(k=>typeof k!=='string'||!k.trim()))) {
      errors.push('[角色对照] 需要 cards（每卡一组姓名和别名）、required 与 incidental（姓名数组）');
    } else {
      const registered = (Array.isArray(syncPolicy.characterDebuts?.entries)?syncPolicy.characterDebuts.entries:[])
        .filter(e=>!e?.exclude && (e?.episode || e?.waitForFace)).flatMap(e=>[e.name,...(Array.isArray(e.aliases)?e.aliases:[])]);
      const people=parsed.dialogueLines.filter(d=>!isBroadcast(d)).map(d=>d.speaker);
      for (const name of new Set([...people,...named])) {
        const matches=cast.cards.filter(row=>row.includes(name)).length;
        if (matches===1) continue;
        const known=named.includes(name) || registered.includes(name) || soloProtagonists.includes(name);
        if (!known && minor.includes(name)) continue;
        const reason=matches?'同名多卡':'未匹配当前章已采用卡';
        castGaps.push(name);
        (final && known?errors:warnings).push('[角色对照] '+name+' '+reason+(known?'，具名或复现者先核卡':'，核称呼、群声或一次性路人'));
      }
    }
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
    if (st.count >= 8 && st.osCount / st.count >= threshold && !parsed.dialogueLines.every(d=>d.speaker!==sp || isBroadcast(d))) {
      warnings.push(`[高比例报幕OS预警] 角色「${sp}」本集 ${st.osCount}/${st.count} 句（${Math.round(st.osCount / st.count * 100)}%）为闭口心声，建议区分“信息差算计/情感刀子”与“流水账动作播报”，砍掉后者`);
    }
  }
  for (const sc of parsed.scenes) {
    const scSpeakers = new Set(sc.dialogues.filter(d => d.category === '画内开口').map(d => d.speaker));
    if (scSpeakers.size >= 4) {
      warnings.push(`[可拍性预提醒] 场 ${sc.index}（${sc.shortName}）含 ${scSpeakers.size} 名画内开口角色，下游分镜须按 3 类真拆短点（拆短③）拆为 ≤2 人镜防口型互串`);
    }
  }

  // 公播疑似泄露私域精确数值检测（双向支持中文数字与阿拉伯数字，排除整十/整百/整千单有效位圆数与估算前缀）
  const ZH_DIGIT_MAP = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const ZH_SMALL_UNIT = { 十: 10, 百: 100, 千: 1000 };
  const ZH_BIG_UNIT = { 万: 10_000, 亿: 100_000_000 };
  const parseMeasureNumberToken = (rawToken) => {
    const clean = String(rawToken || '').replace(/,/gu, '').trim();
    if (!clean) return null;
    if (/^\d+(?:\.\d+)?$/u.test(clean)) {
      const val = Number(clean);
      return Number.isFinite(val) ? { val, norm: String(val) } : null;
    }
    const [intPart, decPart] = clean.split('点');
    let total = 0;
    let section = 0;
    let curr = 0;
    let lastUnit = 0;
    for (const ch of intPart) {
      if (Object.hasOwn(ZH_DIGIT_MAP, ch)) {
        curr = ZH_DIGIT_MAP[ch];
      } else if (Object.hasOwn(ZH_SMALL_UNIT, ch)) {
        const u = ZH_SMALL_UNIT[ch];
        section += (curr || (u === 10 && section === 0 ? 1 : 0)) * u;
        curr = 0;
        lastUnit = u;
      } else if (Object.hasOwn(ZH_BIG_UNIT, ch)) {
        const U = ZH_BIG_UNIT[ch];
        section = (section + curr) * U;
        total += section;
        section = 0;
        curr = 0;
        lastUnit = U;
      } else {
        return null;
      }
    }
    if (curr > 0 && lastUnit >= 100 && !/[零〇][一二两三四五六七八九]$/u.test(intPart)) {
      total += section + curr * (lastUnit / 10);
    } else {
      total += section + curr;
    }
    let val = total;
    if (decPart !== undefined) {
      if (!decPart) return null;
      let decDigits = '';
      for (const ch of decPart) {
        if (!Object.hasOwn(ZH_DIGIT_MAP, ch)) return null;
        decDigits += String(ZH_DIGIT_MAP[ch]);
      }
      val = Number(`${total}.${decDigits}`);
    }
    return Number.isFinite(val) ? { val, norm: String(val) } : null;
  };
  const isSuspiciousExactMeasure = (val, normStr, unitLower, afterChar = '') => {
    if (!Number.isFinite(val) || val <= 0) return false;
    if (unitLower === '分') {
      if (val < 100 || /^[钟秒之]/u.test(afterChar)) return false;
    }
    if (normStr.includes('.')) return true;
    if (val < 10) return false;
    // 排除 10、20、50、100、500、1000 等单有效位整圆目测数，仅抓含 >=2 位有效数字的精确测量值（如 21、310、820、1700、21910）
    if (/^[1-9]0+$/u.test(normStr)) return false;
    return true;
  };
  const MEASURE_RE = /(?<![\d零〇一二两三四五六七八九十百千万亿点])(\d+(?:,\d{3})*(?:\.\d+)?|(?:[零〇一二两三四五六七八九十百万亿]|千(?!克))+(?:点[零〇一二三四五六七八九]+)?)\s*(kg|千克|公斤|斤|吨|克|g|米|厘米|cm|毫米|mm|毫升|ml|升|积分|分|马赫|%|℃|度)/giu;
  const UNIT_FAMILY = {
    kg: 'weight_kg', 千克: 'weight_kg', 公斤: 'weight_kg',
    斤: 'weight_jin', 吨: 'weight_ton', 克: 'weight_g', g: 'weight_g',
    米: 'len_m', 厘米: 'len_cm', cm: 'len_cm', 毫米: 'len_mm', mm: 'len_mm',
    毫升: 'vol_ml', ml: 'vol_ml', 升: 'vol_l',
    分: 'score', 积分: 'score', 马赫: 'speed_mach', '%': 'pct', '℃': 'temp', 度: 'temp',
  };
  const APPROX_PREFIX_RE = /(?:约|大约|怕有|少说|估计|起码|至少|差不多|将近|快|超|近|足有|左右|大概|估摸|逾|过)[^，。！？；;\n]{0,4}$/u;
  const APPROX_SUFFIX_RE = /^(?:左右|上下|开外|出头|多|余|来)/u;
  const privateMeasures = new Map();
  const collectPrivateMeasures = (text, lineNo) => {
    const src = String(text || '');
    for (const m of src.matchAll(MEASURE_RE)) {
      const parsedNum = parseMeasureNumberToken(m[1]);
      if (!parsedNum) continue;
      const unitLower = m[2].toLowerCase();
      const afterIdx = (m.index ?? 0) + m[0].length;
      const afterSlice = src.slice(afterIdx, afterIdx + 3);
      if (!isSuspiciousExactMeasure(parsedNum.val, parsedNum.norm, unitLower, afterSlice)) continue;
      const fam = UNIT_FAMILY[unitLower] || unitLower;
      const key = `${parsedNum.norm}:${fam}`;
      if (!privateMeasures.has(key)) {
        privateMeasures.set(key, { raw: m[0], norm: parsedNum.norm, fam, lineNo });
      }
    }
  };
  for (const sc of parsed.scenes) {
    for (const ev of sc.events) {
      if (ev.kind === 'dialogue' && (ev.dlg.category === '画外系统' || isPrivateVoiceMode(ev.dlg.mode))) {
        collectPrivateMeasures(ev.dlg.spoken, ev.lineNo);
      } else if (ev.kind === 'action' && /私域|系统面板|鉴别卡|鉴定卡|扫描卡|结算卡|属性面板/u.test(ev.text)) {
        collectPrivateMeasures(ev.text, ev.lineNo);
      }
    }
  }
  if (privateMeasures.size > 0) {
    const checkPublicTextMeasures = (text, lineNo, where, speaker) => {
      const src = String(text || '');
      const hitKeys = new Set();
      for (const m of src.matchAll(MEASURE_RE)) {
        const parsedNum = parseMeasureNumberToken(m[1]);
        if (!parsedNum) continue;
        const unitLower = m[2].toLowerCase();
        const afterIdx = (m.index ?? 0) + m[0].length;
        const afterSlice = src.slice(afterIdx, afterIdx + 3);
        if (!isSuspiciousExactMeasure(parsedNum.val, parsedNum.norm, unitLower, afterSlice)) continue;
        const fam = UNIT_FAMILY[unitLower] || unitLower;
        const key = `${parsedNum.norm}:${fam}`;
        if (!privateMeasures.has(key) || hitKeys.has(key)) continue;
        const prefix = src.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0);
        if (APPROX_PREFIX_RE.test(prefix) || APPROX_SUFFIX_RE.test(afterSlice)) continue;
        hitKeys.add(key);
        warnings.push(
          `[公播疑似泄露私域精确数值] L${lineNo}（${where}）「${speaker}」报出私域精确数值「${m[0]}」（私域首见 L${privateMeasures.get(key).lineNo}）→ 场外解说/弹幕应改为目测估算词`,
        );
      }
    };
    for (const d of parsed.dialogueLines) {
      if (isPrivateVoiceMode(d.mode) || isBroadcast(d) || soloSpeakers.has(d.speaker)) {
        continue;
      }
      checkPublicTextMeasures(d.spoken, d.lineNo, `场 ${d.sceneIndex}`, d.speaker);
    }
    for (const dmRec of allDanmakuRecords) {
      if (/^\s*[-*]?\s*\*\*场\s*\d+[^*\n]*\*\*[^「“"\n]*[：:]\s*$/u.test(dmRec.raw)) continue;
      checkPublicTextMeasures(dmRec.spoken, dmRec.lineNo, dmRec.sceneLabel, '公播弹幕');
    }
  }

  // 有声弹幕文案质量体检：拦截 >20 字朗读腔长句与同集外网刻板口头禅机械连贴
  const FOREIGN_DANMAKU_CLICHE_RE = /纳尼|哎一古|斯国一|马萨卡|思密达|上帝啊|我的上帝|Oh\s*my\s*god/giu;
  const foreignDanmakuHits = [];
  for (const dm of parsed.voicedDanmakuLines) {
    const pureLen = dm.pureChars ?? countPureSpokenChars(dm.spoken || '');
    const maxClause = Math.max(0, ...String(dm.spoken || '')
      .split(/[，,。\.！!？?；;：:—\-–~～…\s]+/u)
      .map(s => countPureSpokenChars(s)));
    if (pureLen > 20 || maxClause > 13) {
      warnings.push(
        `[有声弹幕过长易出朗读腔] L${dm.lineNo} 有声弹幕共 ${pureLen} 字（最长连气 ${maxClause} 字）易致 TTS 播音朗读腔 → 建议精简为 8–16 字短促口语反差碎句`,
      );
    }
    for (const m of String(dm.spoken || '').matchAll(FOREIGN_DANMAKU_CLICHE_RE)) {
      foreignDanmakuHits.push(`L${dm.lineNo}:${m[0]}`);
    }
  }
  if (foreignDanmakuHits.length >= 2) {
    warnings.push(
      `[外网弹幕口头禅机械复读] 本集有声弹幕重复外网刻板口头禅 ${foreignDanmakuHits.length} 次（${foreignDanmakuHits.join('、')}）→ 建议改写为各国具体利益或认知破防反差短句`,
    );
  }

  // 同场多条有声弹幕连播净窗核查（防 3.5s/32字类双人接力弹幕后期爆窗）
  const voicedBySceneIdx = new Map();
  for (const dm of parsed.voicedDanmakuLines) {
    let scIdx = dm.sceneIndex;
    if (!scIdx && dm.raw) {
      const m = dm.raw.match(/场\s*(\d+)/u);
      if (m) scIdx = Number(m[1]);
    }
    if (!scIdx) continue;
    if (!voicedBySceneIdx.has(scIdx)) voicedBySceneIdx.set(scIdx, []);
    voicedBySceneIdx.get(scIdx).push(dm);
  }
  const normalUpperCps = Number(DEFAULT_PROMPT_POLICY.语速档位字每秒?.常态?.[1]) || 5.5;
  for (const sc of parsed.scenes) {
    const group = voicedBySceneIdx.get(sc.index) || [];
    if (group.length < 2) continue;
    const totalChars = group.reduce((sum, item) => sum + (item.pureChars || 0), 0);
    const minNeededSec = Number((totalChars / normalUpperCps + (group.length - 1) * 0.45).toFixed(1));
    if (sc.silentActionSec > 0 && sc.silentActionSec + 0.2 < minNeededSec) {
      warnings.push(
        `[有声弹幕连播净窗偏紧] 场 ${sc.index} 共 ${group.length} 条有声弹幕（${totalChars} 字），至少需 ${minNeededSec}s 连播净窗，当前场内默演仅 ${sc.silentActionSec}s → 建议扩宽空窗或转纯字防后期爆窗`,
      );
    }
  }

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    剧本标题: parsed.title,
    底稿哈希: parsed.baseSha256,
    指标: {
      ...(finalDraft === true && explicitTarget ? {定稿目标秒:explicitTarget} : {}),
      角色对照:cast===undefined?'未提供名录':{待核:castGaps},
      取材行号:sourceRange, 取舍段数:rows.size,
      场次数: parsed.totals.sceneCount,
      台词总句数: parsed.totals.dialogueCount,
      纯汉字总数: parsed.totals.spokenChars,
      有声弹幕句数: parsed.totals.voicedDanmakuCount,
      无声弹幕句数: parsed.totals.silentDanmakuCount,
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
    '- **前 5 秒人工审视锚点**：只审观众能不能一眼看懂「**什么变了、谁马上要付代价**」，且前 15 秒无世界观百科旁白或静态坐桌开会（已取消关键词考分与脱水率评分）',
    '',
  ];
  if (m.定稿目标秒) lines.push('- 正式定稿目标 '+m.定稿目标秒+' 秒','');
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

  const chapters=parseLineRangeSpecs(scriptText,null,{bodyDir:path.join(ctx.dir,'制作资料','原著分章','正文')});
  const maxChapter=Math.max(0,...chapters.map(s=>s.chapterNo));
  const report = auditScreenplayQuality(scriptText, {
    cast:{cards:adoptedCastIndex(ctx,maxChapter)},
    syncPolicy,
    targetSec: r.目标时长 ?? null,
    finalDraft: r.正式定稿,
    adaptations: r.改编清单 === undefined ? undefined : 读JSON(本地路径(ctx.dir,r.改编清单)),
    scriptPath: scriptRel,
  });

  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    写入派生文稿(outAbs, formatScreenplayAuditMarkdown(report, scriptRel));
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    项目编号: ctx.id,
    剧本路径: scriptRel,
    ...report,
    ...(outRel ? { 报告文件: outRel } : {}),
  };
}
