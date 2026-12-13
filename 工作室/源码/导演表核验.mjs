import { markdownTables } from './卡片表格.mjs';
import { parseScreenplayMarkdown } from './剧本解析.mjs';

const clean = s => String(s ?? '').replace(/\*\*|\x60/gu, '').normalize('NFKC').trim();
function filled(s) {
  const value=clean(s).replace(/<br\s*\/?>/giu,' ').trim();
  return !/^(?:待定|待填(?:写)?|待补(?:充)?|[—-]+|\/)?$/u.test(value) && !/[<〈][^>〉]+[>〉]/u.test(value);
}
const focus = [/^(?:段号|镜号|镜头编号)$/u, /看谁|^(?:视觉)?主体$/u, /可见变化|看见什么变化/u, /交给下一镜|^承接$|^下一镜承接$/u, /声源/u];
const arc = [/情绪段|色段/u, /视觉强度/u, /主色.*辅色/u, /光源/u, /光比/u, /介质/u, /触发/u];
const space = [/^场次$/u, /地标/u, /主光/u, /观察侧|站位型/u];
const locate = (headers, patterns) => patterns.map(pattern => headers.findIndex(h => pattern.test(h)));

// 只核显式成对标注的交接。普通视线、声桥等自由文本不强制改写。
function checkTransition({ at, seg, next }, following, errors, warnings) {
  const text = next.replace(/<br\s*\/?>/giu, ';');
  const marker = /(?:^|[;。→])\s*(前镜尾\(Exit\)|次镜首\(Entry\)|Exit|Entry)\s*(?:\(([^()]+)\))?\s*:/giu;
  const marks = [...text.matchAll(marker)];
  if (!marks.length) return;
  const [exit, entry] = marks;
  if (marks.length !== 2 || !/Exit/iu.test(exit[1]) || !/Entry/iu.test(entry[1])
    || !filled(text.slice(exit.index + exit[0].length, entry.index))
    || !filled(text.slice(entry.index + entry[0].length))) {
    warnings.push(at + '转场待核，交接需列明前镜尾 Exit 与次镜首 Entry 的状态');
    return;
  }
  if (exit[2] && clean(exit[2]) !== seg) errors.push(at + '转场 Exit 镜号与当前段号不符');
  if (!following) warnings.push(at + '缺少相邻分镜，转场 Entry 镜号待核');
  else if (entry[2] && clean(entry[2]) !== following.seg) errors.push(at + '转场 Entry 镜号与下一段号不符');
}

function checkScript(markdown, script, {errors,warnings,metrics}) {
  const report = markdown.replace(/^ {0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gmu,'');
  const statements = report.split(/\r?\n/u).map(clean).filter(s => /^(?:[-*]\s*)?依据剧本\s*:/u.test(s)
    && !(/<分场剧本路径与版本>/u.test(s) && !/\d/u.test(s)));
  const [row] = statements;
  if (statements.length>1) errors.push('存在多行已填依据剧本，无法唯一对账');
  if (script === undefined) {
    if (row) warnings.push('未提供分场正文，未核剧本统计');
    return;
  }
  if (typeof script !== 'string' || !script.trim()) { errors.push('script 需提供分场正文'); return; }
  const {totals,preSceneLines} = parseScreenplayMarkdown(script);
  if (!totals.sceneCount) { errors.push('剧本无有效场次，无法对账'); return; }
  metrics.spokenChars = totals.spokenTotalChars;
  metrics.silentSec = totals.silentActionSec;
  if (!row) { warnings.push('缺少已填的依据剧本行，未核对导演表数字'); return; }
  const stated = [
    ['纯有声字数', /纯有声字数\s*[:=]?\s*(\d+)\s*字/u, metrics.spokenChars],
    ['默演累计', /默演累计\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/iu, metrics.silentSec],
  ];
  for (const [key,re,value] of stated) {
    const m = row.match(re);
    if (!m) warnings.push(key+'未识别，待核');
    else if (Number(m[1]) !== value) errors.push(key+'与分场正文统计不符');
  }
  const target = row.match(/目标成片\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/iu);
  const version = row.match(/(?:^|[\s(/|;,:])(?:版次|剧本版本|版本)\s*[:=]?\s*v?(\d+(?:\.\d+)*)(?=\s|[(/|;,。]|$)/iu);
  if (!target) warnings.push('目标成片秒数未识别');
  else if (+target[1] <= 0) errors.push('目标成片秒数无效');
  for (const line of preSceneLines) {
    for (const field of clean(line).replace(/^>\s*/u,'').split(/[|;,]/u).map(s => s.trim())) {
      const range = field.match(/^目标时长(?:区间)?\s*[:=]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?(?:\s*[-—–~至]\s*(\d+(?:\.\d+)?))?\s*(?:秒|s)。?$/iu);
      if (range && target && (+target[1] < +range[1] || +target[1] > +(range[2] ?? range[1]))) errors.push('目标成片与剧本目标时长不符');
      const v = field.match(/^(?:版次|剧本版本|版本)\s*[:=]\s*v?(\d+(?:\.\d+)*)。?$/iu);
      if (version && v && version[1] !== v[1]) errors.push('导演表与剧本版次不一致');
    }
  }
}

export function auditDirectorSheet({markdown,script,complex=false} = {}) {
  const errors=[], warnings=[], metrics={shots:0,phases:0,peaks:0,spaces:0};
  const result={errors,warnings,metrics};
  if (typeof markdown !== 'string' || !markdown.trim()) errors.push('缺少导演表正文');
  if (typeof complex !== 'boolean') errors.push('complex 须为布尔值');
  if (errors.length) return result;
  const seen=new Set(), shots=[];
  for (const {line,headers,rows} of markdownTables(markdown)) {
    const cols=headers.map(s => clean(s).replace(/\s+/gu,''));
    const bridge = cols.indexOf('动作起末态与转场跳板');
    if (bridge >= 0 && !cols.some(c => focus[3].test(c))) cols[bridge] = '下一镜承接';
    const indices = locate(cols,focus);
    if (indices.slice(0,4).filter(i=>i>=0).length >= 3 && (indices[0]>=0 || indices[1]>=0)) {
      if (new Set(indices.slice(0,4)).size!==4 || focus.slice(0,4).some(re=>cols.filter(s=>re.test(s)).length!==1)) {
        errors.push('L'+line+' 分镜核心列缺失或重复');
        continue;
      }
      for (const row of rows) {
        const at='L'+row.line+' ';
        const [seg,who,change,next,sound] = indices.map(i=>clean(row.cells[i]));
        if (!row.cells.some(clean)) continue;
        if (seg==='S01' && who==='<本镜唯一视觉主体>' && change==='<从起态到末态的可见物理/情绪变化>' && next==='<视线/动作落点/声桥跳板>') continue;
        if (row.cells.length!==cols.length) { errors.push(at+'分镜列数不匹配'); continue; }
        if (!filled(seg) || seen.has(seg)) errors.push(at+'段号缺失或重复');
        if (![who,change,next].every(filled)) errors.push(at+'看谁、可见变化或下一镜承接未填');
        if (!filled(sound)) warnings.push(at+'未识别声源，需发声时核对');
        seen.add(seg);
        shots.push({at,seg,next,bridge:bridge >= 0 && bridge !== indices[3] ? clean(row.cells[bridge]) : ''});
        metrics.shots++;
      }
      continue;
    }

    // 视觉与空间表在普通场可留空。模板预填了段名、强度和光比，这三列不能单独证明已填。
    const [segment,intensity,color,source,ratio,air,trigger] = locate(cols,arc);
    if ((segment>=0 || intensity>=0) && [segment,intensity,color,source].filter(i=>i>=0).length>=2) {
      for (const {cells,line} of rows) {
        if (![color,source,air,trigger].some(i=>filled(cells[i]))) {
          if (!filled(cells[intensity]) || /^(开场钩子\(0–15s\)|展开\s*\/\s*受阻|唯一主峰爆发|余韵与断章钩)$/u.test(clean(cells[segment]))) continue;
          warnings.push('L'+line+' 色段缺项，只有强度、段名或光比');
          continue;
        }
        metrics.phases++;
        if (/^(?:最高|唯一主峰|主峰|峰值)$/u.test(clean(cells[intensity])) || /^(?:唯一)?主峰(?:爆发)?$/u.test(clean(cells[segment]))) metrics.peaks++;
        const keys = [segment,intensity,color,source,ratio,air,trigger];
        if (cells.length!==cols.length || !keys.every(i=>filled(cells[i]))) warnings.push('L'+line+' 色段缺项，核对主辅色、光源、光比、介质和触发');
        if (source===ratio && source>=0 && !/\d\s*:\s*\d/u.test(clean(cells[source]))) warnings.push('L'+line+' 光源合列未识别光比');
      }
      continue;
    }
    const [scene,landmark,light,axis] = locate(cols,space);
    if ([scene,landmark,light,axis].filter(i=>i>=0).length>=2 && (landmark>=0 || axis>=0)) {
      const landmarks = cols.some(s=>/^(?:画左固定地标|中景动线|画右目标)/u.test(s)) ? locate(cols,[/画左/u,/中景/u,/画右/u]) : [landmark];
      for (const {cells,line} of rows) {
        const needed = [...landmarks,light,axis];
        if (!needed.some(i=>filled(cells[i]))) continue;
        metrics.spaces++;
        if (cells.length!==cols.length || ![scene,...needed].every(i=>filled(cells[i]))) warnings.push('L'+line+' 空间表缺项，核对场次、地标、主光和观察侧');
      }
    }
  }
  shots.forEach((shot, i) => {
    checkTransition(shot, shots[i + 1], errors, warnings);
    if (shot.bridge) checkTransition({ ...shot, next:shot.bridge }, shots[i + 1], errors, warnings);
  });
  if (!metrics.shots) errors.push('未找到已填的分镜焦点行');
  if (complex && !metrics.phases) errors.push('复杂场缺少已填写的视觉弧线');
  if (complex && !metrics.spaces) errors.push('复杂场缺少已填写的空间表');
  if (metrics.phases && (metrics.phases<4 || metrics.phases>6)) warnings.push('视觉弧线宜有 4–6 个已填色段');
  if (metrics.phases && metrics.peaks!==1) warnings.push('未识别唯一主峰，请核对强度和段名');
  checkScript(markdown,script,result);
  return result;
}
