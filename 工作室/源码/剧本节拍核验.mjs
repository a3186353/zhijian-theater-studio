import { hiddenEyeTurn, visualText } from './镜头正文.mjs';

// 同一个三字片段在任一侧重复，就不能用它裁定先后。连续重叠命中合并为一条证据。
function uniquePhrases(rows) {
  const index = new Map();
  for (const row of rows) {
    for (const m of row.text.matchAll(/(?=([\p{Script=Han}]{3}))/gu)) {
      const key = m[1];
      index.set(key, index.has(key) ? null : { row, pos: m.index });
    }
  }
  return index;
}

// 短表里可能只剩两处独有词。两处又恰好各跟在同一动作的相邻倒排编号后，才补一次提醒。
function reversedNumberedBeats(text, earlier, later) {
  if (/倒叙|逆序|倒数|闪回|回忆|回放|倒放|插叙|蒙太奇|有意省略/u.test(text)) return false;
  const preceding = pos => {
    const clause = text.slice(0, pos).split(/[。;!?\n]/u).at(-1);
    return [...clause.matchAll(/([\p{Script=Han}])\s*第\s*([一二三四五六七八九十]|[1-9]\d*)\s*([\p{Script=Han}])/gu)].at(-1);
  };
  const a = preceding(earlier), b = preceding(later);
  const number = n => Number(n) || '〇一二三四五六七八九十'.indexOf(n);
  return a && b && a[1] === b[1] && a[3] === b[3] && number(a[2]) === number(b[2]) + 1;
}

function locateCues(text, cues, cursor) {
  for (const cue of cues) {
    const pos = text.indexOf(cue, cursor);
    if (pos < 0) return { issue: text.includes(cue) ? '顺序或重复次数' : '缺少画面词' };
    cursor = pos + cue.length;
  }
  return { end: cursor };
}

// 只回传行号、段号和证据状态，避免日志带出剧本或提示词。未标注的旧稿不因匹配失败而被拦截。
export function reviewScriptBeats(parsed, items, compatible, matched = []) {
  const lines = new Map(), silent = new Set(), linked = new Set(), candidates = new Set();
  const hints = new Set(), lastStep = new Map(), disputed = new Set();
  const contacts=new Map();
  const watch=(seg,line,why)=>{ if(seg && !contacts.has(seg)) contacts.set(seg,{seg,line,why}); };
  const shotNumbers = new Map(items.map((it, i) => [it.seg, i]));
  const dialogueStarts = new Map(matched.map(d => [d.lineNo, shotNumbers.get(String(d.matchedSeg || '').split('+')[0])]));
  for (const scene of parsed.scenes) {
    for (const mark of scene.silentActionMarks ?? []) silent.add(mark.lineNo);
    for (const event of scene.events ?? []) {
      if (event.kind !== 'action' && event.kind !== 'dialogue') continue;
      lines.set(event.lineNo, {
        scene, line: event.lineNo,
        text: event.kind === 'action' ? event.text.normalize('NFKC').replace(/\[动作默演[^\]]*\]/gu, ' ') : '',
      });
    }
  }
  const shots = items.map((it, i) => ({
    i, seg: it.seg, text: it.collapsed ? '' : visualText(it.prompt ?? ''),
    beats: it.collapsed ? null : (it.directing ?? it.rawData?.directing)?.scriptBeats,
  }));
  // 可选标注按剧本行定位。cues 取自对应镜的可见动作，容许导演把原动作改写成可拍的表演。
  for (const shot of shots) {
    if (shot.beats == null) continue;
    if (!Array.isArray(shot.beats)) {
      hints.add('[节拍标注待核] ' + shot.seg + ' scriptBeats 需为数组');
      continue;
    }
    const positions = new Map();
    for (const beat of shot.beats) {
      const source = lines.get(beat?.line);
      if (!source || !Array.isArray(beat.cues) || !beat.cues.length ||
          !beat.cues.every(x => typeof x === 'string' && x.trim())) {
        hints.add('[节拍标注待核] ' + shot.seg + ' 需有效剧本正文行号和画面词');
        continue;
      }
      const cursor = positions.get(source.line) ?? 0;
      const hit = locateCues(shot.text, beat.cues.map(x => x.trim().normalize('NFKC')), cursor);
      let issue = compatible(shot.i, source.scene) ? hit.issue : '场次不符';
      if (!issue) positions.set(source.line, hit.end);
      if (!issue && beat.afterLine != null) {
        // 一句话跨镜时只比较开头。触发字是否说到、同镜内是否抢答仍靠人工核听。
        const start = dialogueStarts.get(beat.afterLine);
        if (start == null) issue = '未定位触发台词';
        else if (shot.i < start) issue = '反应早于触发台词 L' + beat.afterLine;
      }
      if (!issue && beat.step != null) {
        if (!Number.isSafeInteger(beat.step) || beat.step < 1) issue = '分拍序号无效';
        else {
          const prev = lastStep.get(source.line);
          if (prev && beat.step <= prev.step) issue = '与 ' + prev.seg + ' 分拍重复或倒序';
          lastStep.set(source.line, { step: beat.step, seg: shot.seg });
        }
      }
      if (issue) {
        disputed.add(source.line);
        watch(shot.seg,source.line,issue);
        hints.add('[节拍接续待核] ' + shot.seg + ' 剧本 L' + source.line + ' ' + issue + '，核对起因、反应和下一步');
      } else linked.add(source.line);
    }
  }
  // 净稿无标注时也能发现强烈倒序信号。只在同一剧本行内比较，不把跨场、省略和同义改写当漏拍。
  const sourcePhrases = uniquePhrases([...lines.values()].filter(row => silent.has(row.line)));
  const shotPhrases = sourcePhrases.size ? uniquePhrases(shots) : new Map();
  const matches = new Map();
  for (const [key, from] of sourcePhrases) {
    if (!from) continue;
    const to = shotPhrases.get(key);
    if (!to || !compatible(to.row.i, from.row.scene)) continue;
    const line = from.row.line;
    // 只在同一条分镜里积累证据。散落在不相邻镜头的地名、服饰等词不能拼成一次默演。
    const pair = line + '/' + to.row.i;
    if (!matches.has(pair)) matches.set(pair, { line, shot: to.row, offsets: [], end: 0 });
    const found = matches.get(pair);
    if (from.pos >= found.end) found.offsets.push(to.pos);
    found.end = from.pos + key.length;
  }
  for (const { line, shot, offsets } of matches.values()) {
    if (offsets.length < 2) continue;
    candidates.add(line);
    if (hiddenEyeTurn(shot.text, lines.get(line).text, offsets)) {
      watch(shot.seg,line,'核视线转折');
      hints.add('[眼神转折待核] 剧本 L' + line + ' 对应 ' + shot.seg + ' 的背面段，核对观众能否看见眼神变化');
    }
    // 单个词前置或后置（例如环境或旁人）很常见。移除任一孤立词即可恢复顺序时不报警。
    const sortedWithout = skip => {
      let last = -1;
      for (const pos of offsets) {
        if (pos === skip) continue;
        if (pos < last) return false;
        last = pos;
      }
      return true;
    };
    const flip = offsets.findIndex((p, i) => i > 0 && p < offsets[i - 1]);
    if (flip < 1) continue;
    const multiple = !sortedWithout(offsets[flip]) && !sortedWithout(offsets[flip - 1]);
    if (multiple || reversedNumberedBeats(shot.text, offsets[flip], offsets[flip - 1])) {
      watch(shot.seg,line,'核动作先后');
      hints.add('[默演顺序待核] 剧本 L' + line + ' 与 ' + shot.seg + ' 的画面词次序不同，核对动作或反应有无跳步');
    }
  }
  for (const n of disputed) linked.delete(n);
  const unlocatedLines=[...silent].filter(n=>!linked.has(n) && !candidates.has(n));
  // 没找到动作只能定位相邻对话的接点。既不认作动作已拍，也不硬猜另一场的镜号。
  for(const n of unlocatedLines) {
    const scene=lines.get(n)?.scene;
    if (!scene) continue;
    const adjacent=[...lines.values()].filter(row=>row.scene===scene);
    const index=adjacent.findIndex(row=>row.line===n);
    for (const row of [adjacent[index-1],adjacent[index+1]]) {
      const shot=shots[dialogueStarts.get(row?.line)];
      if (!shot || shot.text==='' || !compatible(shot.i,scene)) continue;
      watch(shot.seg,n,'默演未定位，连看相邻台词');
      break;
    }
  }
  return {
    silentLines: [...silent], markedLines: [...linked],
    candidateLines: [...candidates].filter(n => !linked.has(n)),
    unlocatedLines, contacts:[...contacts.values()],
    warnings: [...hints],
  };
}
