import { markdownTables } from './卡片表格.mjs';
import { parseScreenplayMarkdown } from './剧本解析.mjs';
import { reviewScriptBeats } from './剧本节拍核验.mjs';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';

const clean = s => String(s ?? '').replace(/\*\*|\x60/gu, '').normalize('NFKC').trim();
function filled(s) {
  const empty = /^(?:待定|待填(?:写)?|待补(?:充)?|[—-]+|\/|左[:：]?\s*[|｜]\s*中[:：]?\s*[|｜]\s*右[:：]?)?$/u;
  // Markdown 可用尖括号包住带空格的文件路径。只取链接文字，继续核对文字和周围的模板占位。
  const value = clean(s).replace(/<br\s*\/?>/giu, ' ')
    .replace(/!?\[([^\]\n]*)\]\(\s*(?:<([^<>\n]*)>|([^()\n]*))\s*\)/gu, (_, label, angle, bare) => {
      const target = (angle ?? bare).trim();
      if (empty.test(label.trim()) || empty.test(target) || /[<〈>〉]/u.test(target)) return '<未填>';
      if (angle !== undefined && !/[\\/]|[.][a-z0-9]+(?:[?#].*)?$/iu.test(target)) return '<未填>';
      return label;
    }).trim();
  return !empty.test(value) && !/[<〈][^>〉]+[>〉]/u.test(value);
}
// 一份镜头清单可以直接投影成短表。旧 mustSee 和现用 change 同时存在时，冲突留给主创看。
export function directorFocus(item) {
  const d=item?.directing ?? item?.rawData?.directing ?? {};
  const actual=v=>typeof v==='string' && filled(v)?v.trim():'';
  const change=actual(d.change), prior=actual(d.mustSee);
  const row={subject:actual(d.subjectId),change:change||prior,handoff:actual(d.handoff)};
  const provided=['change','mustSee','handoff'].some(k=>Object.hasOwn(d,k));
  const missing=Object.keys(row).filter(k=>!row[k]);
  const conflict=!!(prior && change && clean(prior)!==clean(change));
  return {...row,provided,missing,conflict,...(conflict?{mustSee:prior}:{})};
}
export function draftDirectorSheet(items) {
  if (!Array.isArray(items) || !items.length) throw Error('需提供本集镜头 items');
  const seen=new Set(), notes=[];
  const cell=v=>String(v).replace(/\r?\n/gu,' ').replace(/\|/gu,'｜').trim();
  const lines=['| 镜号 | 观众看谁 | 必须看见什么变化 | 交给下一镜 |','| --- | --- | --- | --- |'];
  for (const item of items) {
    const seg=item?.seg;
    if (typeof seg!=='string' || !filled(seg) || seen.has(clean(seg)) || /[\r\n|]/u.test(seg)) throw Error('短表需唯一有效镜号');
    seen.add(clean(seg));
    const f=directorFocus(item);
    if (f.conflict) notes.push(seg+' 的 change 与 mustSee 不一致，旧值 '+f.mustSee);
    lines.push('| '+[seg,f.subject,f.conflict?'':f.change,f.handoff].map(cell).join(' | ')+' |');
  }
  return {markdown:lines.join('\n'),待核:notes};
}

const focus = [/^(?:段号|镜号|镜头编号)$/u, /看谁|^(?:视觉)?主体$/u, /可见变化|看见什么变化/u, /交给下一镜|^承接$|^下一镜承接$/u, /声源/u];
const arc = [/情绪段|色段/u, /视觉强度/u, /主色.*辅色/u, /光源/u, /光比/u, /介质/u, /触发/u];
const space = [/^场次$/u, /地标/u, /主光/u, /观察侧|站位型/u];
const locate = (headers, patterns) => patterns.map(pattern => headers.findIndex(h => pattern.test(h)));
const ESTABLISH_FUNC_RE = /建立|回位|建置|空间重定/u;
const WIDE_SIZE_RE = /极远景|大远景|远景|(?<!中)全景|广角/u;
const KNOWN_FUNC_RE = /建立|回位|建置|空间重定|推进|反应|细节|插入|对峙|观察|揭示|留白|承接|转折|反制|受力|余势|跟随|过渡/u;

// 换场、声桥和有意省略可以让起止状态不同。只提示明确的时态或方位冲突，不推断画面已拍错。
function transitionRisk(from, to) {
  if (/(?:省略|声桥|过渡|转场|补桥|换侧依据)\s*:\s*[^;。\s]/u.test(to)) return false;
  if (/(?:正要|将要|准备|还没|尚未|即将|刚要|蓄势)/u.test(from) &&
      /(?:已经|早已|业已|已然|^已)/u.test(to)) return true;
  const position = s => s.match(/([\p{Script=Han}A-Za-z0-9]{1,12})(?:站在|位于|在|居)画([左右])/u);
  const a = position(from), b = position(to);
  return a && b && a[1] === b[1] && a[2] !== b[2];
}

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
  else if (transitionRisk(text.slice(exit.index + exit[0].length, entry.index).trim(),
                         text.slice(entry.index + entry[0].length).trim())) {
    warnings.push(at + seg + ' → ' + following.seg + ' 接续待核，动作起止或画面方位有变化，核对中间过程或有意省略的依据');
  }
}

function checkScript(markdown, script, {errors,warnings,metrics}, shots) {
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
  const parsed = parseScreenplayMarkdown(script);
  const {totals,preSceneLines} = parsed;
  if (!totals.sceneCount) { errors.push('剧本无有效场次，无法对账'); return; }
  metrics.spokenChars = totals.spokenTotalChars;
  metrics.silentSec = totals.silentActionSec;
  if (totals.silentActionSec > 0 || shots.some(s => s.lines.length)) {
    // 剧本行号只表明导演安排了落点，不算净稿或成片证据。
    const refs = new Set(), scenes = new Map();
    for (const sc of parsed.scenes) {
      for (const e of sc.events) {
        if (e.kind === 'action' || e.kind === 'dialogue') scenes.set(e.lineNo, sc);
      }
    }
    const sameScene = (i, sc) => {
      const code = shots[i].scene;
      if (!code) return true;
      return /[A-Z]$/u.test(code) ? code === sc.sceneCode.replace(/^0+(?=\d)/u, '') : Number(code) === sc.sceneNum;
    };
    for (const [i, s] of shots.entries()) {
      for (const n of s.lines) {
        const sc = scenes.get(n);
        if (!sc || !sameScene(i, sc)) warnings.push(s.at + s.seg + ' 剧本行号 L' + n + ' 未对上本场动作或对白，请核对版次和场次');
        else refs.add(n);
      }
    }
    const review = reviewScriptBeats(parsed, shots, sameScene);
    metrics.silentLinesWithoutMark = review.silentLines.filter(n => !refs.has(n));
    warnings.push(...review.warnings);
  }
  if (!row) return; // 短表直接沿用本次解析结果，旧表写过的数字仍查冲突。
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

// 可选的同集整单比对。镜号只证明段落在清单里，不能替代画面核对。拆并镜、换版都可能产生差异。
function compareShotList(shots, items, { errors, warnings, metrics }) {
  if (!Array.isArray(items) || !items.every(x => typeof x?.seg === 'string' && clean(x.seg))) {
    errors.push('导演表 items 需提供含 seg 的分镜数组');
    return;
  }
  const episodes = new Set();
  let unknown = false;
  const identify = ({ seg, ep }) => {
    const name = clean(seg);
    const id = name.match(/^EP?(\d+)[-_](.+)$/iu);
    if (id) episodes.add(Number(id[1]));
    if (ep != null) {
      const n = parseEpisodeNumber(ep);
      if (n == null) unknown = true;
      else episodes.add(n);
    }
    return { name, key: id?.[2] ?? name };
  };
  const plan = shots.map(identify), actual = items.map(identify);
  if (unknown || episodes.size > 1 || items.some(x => x.collapsed)) {
    warnings.push('[分镜清单待核] 请提供同集完整清单，跨集、集号冲突或折叠镜不作整单比对');
    return;
  }
  const keys = new Set(plan.map(x => x.key));
  const index = new Map(actual.map((x, i) => [x.key, i]));
  if (keys.size !== plan.length || index.size !== actual.length) {
    warnings.push('[分镜清单待核] 同集段号重复，暂不比较先后');
    return;
  }
  const missing = plan.filter(x => !index.has(x.key)).map(x => x.name);
  const extra = actual.filter(x => !keys.has(x.key)).map(x => x.name);
  const both = plan.filter(x => index.has(x.key));
  const reversed = [];
  for (let i = 1; i < both.length; i++) {
    const a = both[i-1], b = both[i];
    if (index.get(a.key) > index.get(b.key)) reversed.push(a.name + ' → ' + b.name);
  }
  metrics.shotList = { missing, extra, reversed };
  for (const [label, values] of [['净稿未列',missing],['表外新增',extra],['次序有变',reversed]]) {
    if (values.length) warnings.push('[分镜清单待核] ' + label + ' ' + values.join('、') + '，核对版次、拆并镜和接点');
  }
}

export function auditDirectorSheet({markdown,script,complex=false,items} = {}) {
  const errors=[], warnings=[], metrics={shots:0,phases:0,peaks:0,spaces:0};
  const result={errors,warnings,metrics};
  if (typeof markdown !== 'string' || !markdown.trim()) errors.push('缺少导演表正文');
  if (typeof complex !== 'boolean') errors.push('complex 须为布尔值');
  if (errors.length) return result;
  const seen=new Set(), shots=[], expanded=new Set();
  let hasRhythmCols = false;
  const rhythm = { establish: 0, advance: 0, reaction: 0, detail: 0, maxNonEstablishRun: 0 };
  let curSceneKey = null, nonEstRun = 0;
  for (const {line,headers,rows} of markdownTables(markdown)) {
    const cols=headers.map(s => clean(s).replace(/\s+/gu,''));
    if (cols.includes('展开依据')) {
      const columns=['镜号','展开依据','空间或声画起落'].map(k=>cols.indexOf(k));
      if(columns.some(i=>i<0)) errors.push('L'+line+' 展开列不完整');
      for (const r of rows) {
        const [key,why,how]=columns.map(i=>clean(r.cells[i]));
        if (!key || key==='<同上镜号>') continue;
        if (r.cells.length!==cols.length || expanded.has(key) || ![key,why,how].every(filled)) errors.push('L'+r.line+' 展开镜号重复或起落缺失');
        expanded.add(key);
      }
      continue;
    }
    const bridge = cols.indexOf('动作起末态与转场跳板');
    if (bridge >= 0 && !cols.some(c => focus[3].test(c))) cols[bridge] = '下一镜承接';
    const indices = locate(cols,focus);
    if (indices.slice(0,4).filter(i=>i>=0).length >= 3 && (indices[0]>=0 || indices[1]>=0)) {
      if (new Set(indices.slice(0,4)).size!==4 || focus.slice(0,4).some(re=>cols.filter(s=>re.test(s)).length!==1)) {
        errors.push('L'+line+' 分镜核心列缺失或重复');
        continue;
      }
      const sceneCol = cols.findIndex(c => /场次/u.test(c));
      const viewCol = cols.findIndex(c => /视角/u.test(c));
      const sizeCol = cols.findIndex(c => /景别/u.test(c));
      const funcCol = cols.findIndex(c => /^功能$|镜头功能|视角.*功能/u.test(c));
      const causalCol = cols.findIndex(c => /因果接点|为何发生/u.test(c));
      const routeDurCol = cols.findIndex(c => /分端与时长/u.test(c));
      const tableHasRhythm = viewCol >= 0 || sizeCol >= 0 || funcCol >= 0;
      if (tableHasRhythm) hasRhythmCols = true;
      for (const row of rows) {
        const at='L'+row.line+' ';
        const [seg,who,change,next,sound] = indices.map(i=>clean(row.cells[i]));
        if (!row.cells.some(clean)) continue;
        if (seg==='S01' && who==='<本镜唯一视觉主体>' && change==='<从起态到末态的可见物理/情绪变化>' && /^<视线\/动作落点\/声桥跳板/u.test(next)) continue;
        if (row.cells.length!==cols.length) { errors.push(at+'分镜列数不匹配'); continue; }
        if (!filled(seg) || seen.has(seg)) errors.push(at+'段号缺失或重复');
        if (![who,change,next].every(filled)) errors.push(at+'看谁、可见变化或下一镜承接未填');
        if (indices[4]>=0 && !filled(sound)) warnings.push(at+'未识别声源，需发声时核对');
        if (causalCol >= 0 && !filled(clean(row.cells[causalCol]))) {
          warnings.push(at+'因果接点未填，建议补齐本镜为何发生');
        }
        if (routeDurCol >= 0 && !filled(clean(row.cells[routeDurCol]))) {
          warnings.push(at+'分端与时长未填，建议写明内容类型、通道与生成→取用秒数');
        }
        const sceneText = sceneCol >= 0 ? clean(row.cells[sceneCol]) : '';
        const scene = sceneText.match(/场\s*0*(\d+[A-Za-z]?)/u)?.[1].toUpperCase() || null;
        if (tableHasRhythm) {
          const viewText = viewCol >= 0 ? clean(row.cells[viewCol]) : '';
          const sizeText = sizeCol >= 0 ? clean(row.cells[sizeCol]) : '';
          const funcText = funcCol >= 0 ? clean(row.cells[funcCol]) : '';
          const missingRhythm = (viewCol >= 0 && !filled(viewText)) || (sizeCol >= 0 && !filled(sizeText)) || (funcCol >= 0 && !filled(funcText));
          if (missingRhythm) warnings.push(at+'视角、景别或功能未填，建议补齐快切三列');
          if (funcCol >= 0 && filled(funcText) && !KNOWN_FUNC_RE.test(funcText)) {
            warnings.push(at+'镜头功能未识别（建议标明 建立/回位、推进、反应 或 细节插入）');
          }
          const scKey = scene ?? '__default__';
          if (curSceneKey !== scKey) { curSceneKey = scKey; nonEstRun = 0; }
          const isEstFunc = ESTABLISH_FUNC_RE.test(funcText);
          const geometry = viewText + ' ' + change;
          const resetsSpace = WIDE_SIZE_RE.test(sizeText) || /同框|全貌|拉开见|揭开站位|带出地标|交代距离|重建空间/u.test(geometry);
          if (!resetsSpace && /换侧|越轴|跨轴|交换位置|互换站位|穿过轴线/u.test(geometry.replace(/(?:严禁|不|禁止|避免)(?:越轴|跨轴|换侧)/gu, '')) &&
              !/中性镜|绕行|跟过|轴上|镜内连续|重建空间/u.test(geometry + ' ' + next)) {
            warnings.push(at + seg + ' [空间回位提醒] 换位后方向是否清楚，核对同框走位、地标或越轴过渡');
          }
          if (isEstFunc) rhythm.establish++;
          if (resetsSpace) { nonEstRun = 0; }
          else if (filled(funcText) || filled(sizeText)) {
            nonEstRun++;
            if (nonEstRun > rhythm.maxNonEstablishRun) rhythm.maxNonEstablishRun = nonEstRun;
          }
          if (/推进/u.test(funcText)) rhythm.advance++;
          if (/反应/u.test(funcText)) rhythm.reaction++;
          if (/细节|插入/u.test(funcText)) rhythm.detail++;
        }
        seen.add(seg);
        const lines = [...change.matchAll(/剧本\s*L\s*(\d+)/giu)].map(m => Number(m[1]));
        shots.push({at,seg,next,scene,lines,prompt:change,bridge:bridge >= 0 && bridge !== indices[3] ? clean(row.cells[bridge]) : ''});
        metrics.shots++;
      }
      continue;
    }

    // 视觉与空间表在普通场可留空。模板预填了段名、强度和光比，这三列不能单独证明已填。
    const [segment,intensity,color,source,ratio,air,trigger] = locate(cols,arc);
    if ((segment>=0 || intensity>=0) && [segment,intensity,color,source].filter(i=>i>=0).length>=2) {
      for (const {cells,line} of rows) {
        if (![color,source,air,trigger].some(i=>filled(cells[i]))) {
          if (!filled(cells[intensity]) || /^(开场钩子\((?:0–15s|0–5s\s*涉险\s*\/\s*0–15s\s*立境)\)|展开\s*\/\s*受阻|唯一主峰爆发|余韵与断章钩)$/u.test(clean(cells[segment]))) continue;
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
  for (const seg of expanded) if (!seen.has(seg)) errors.push('展开镜号未在短表出现 '+seg);
  if (complex && !expanded.size && !metrics.phases) errors.push('复杂场请展开对应镜头或沿用旧版视觉弧线');
  if (complex && !expanded.size && !metrics.spaces) errors.push('复杂场请展开空间或声画起落，兼容旧版空间表');
  if (metrics.phases && (metrics.phases<4 || metrics.phases>6)) warnings.push('视觉弧线宜有 4–6 个已填色段');
  if (metrics.phases && metrics.peaks!==1) warnings.push('未识别唯一主峰，请核对强度和段名');
  if (hasRhythmCols && metrics.shots > 0) metrics.rhythm = rhythm;
  if (items !== undefined && shots.length) compareShotList(shots,items,result);
  checkScript(markdown,script,result,shots);
  return result;
}
