// 与工作台共用建议，不把模型源长当成成片长度，不用文字替审者签收。
export const planRate = data => data?.editorialHandoff?.fps ?? data?.fps ?? data?.editorialPlan?.fps;
export function joinsInSequence(a,b,partial=a?.rawData?.partialBoard||b?.rawData?.partialBoard) {
  if (!a || !b || a.collapsed || b.collapsed) return false;
  if (a.rawData?.ownerTag && b.rawData?.ownerTag && a.rawData.ownerTag!==b.rawData.ownerTag) return false;
  return !partial || Boolean(a.seg && b.refs?.some(r=>r.from===a.seg));
}
export function roughSeconds(s, fps = s.rawData?.fps ?? s.fps) {
  const raw = s.rawData ?? s;
  const seconds = raw.editFrames != null && Number.isInteger(raw.editFrames) && Number.isFinite(fps) && fps > 0
    ? raw.editFrames / fps : raw.editSec ?? raw.directing?.editSec ?? raw.take ?? s.editSec ?? s.directing?.editSec;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function roughPass(items, ranges, fps) {
  const names = items.map(s => s.seg);
  if (!Array.isArray(ranges) || ranges.length > 3) throw Error('只试排 1–3 个高危段，无风险用空数组');
  const seen = new Set();
  return ranges.map(({from,to=from,reason}) => {
    const start = names.indexOf(from), end = names.indexOf(to);
    if (start < 0 || start > end || names.lastIndexOf(from)!==start || names.lastIndexOf(to)!==end)
      throw Error('试排段镜号重复、缺失或次序颠倒');
    const group = items.slice(start,end+1);
    if (group.some(shot=>shot.collapsed)) throw Error('试排段不能包含或跨越折叠镜头');
    const shots = group.map(shot=>{
      if (seen.has(shot.seg)) throw Error('高危段重复，合并为一段即可');
      seen.add(shot.seg);
      return {seg:shot.seg,seconds:roughSeconds(shot,fps)};
    });
    const sum = list => list.some(x=>x.seconds == null) ? null : Number(list.reduce((n,x)=>n+x.seconds,0).toFixed(4));
    return {from,to,reason,shots,estimatedSec:sum(shots),betweenSec:sum(shots.slice(1,-1))};
  });
}

export function recommendRoughPass(items,review,{partial=items.some(s=>s.rawData?.partialBoard)}={}) {
  // 返修清单相邻两项可能隔着若干旧片。默认只连有明确上游来源的实尾，不替整集排剪序。
  const connected=(a,b)=>joinsInSequence(items[a],items[b],partial);
  const contacts=new Map((review?.contacts??[]).map(r=>[r.seg,'L'+r.line+' '+r.why]));
  const present=value=>Array.isArray(value)?value.length>0:value && typeof value==='object'?Object.keys(value).length>0:Boolean(value);
  const choices=[];
  for (const [i,s] of items.entries()) {
    // 在原序列上找邻镜，折叠镜只作为边界，不能入选或占用名额。
    if (s.collapsed) continue;
    const raw=s.rawData ?? s, d=raw.directing ?? s.directing ?? {};
    const named=typeof d.risk==='string' && d.risk.trim();
    const contact=contacts.get(s.seg);
    const reason=named || contact || (s.refs?.some(r=>r.from) ? '实尾接点' :
      present(raw.hud) || raw.overlays?.some?.(h => present(h?.fields) || present(h?.items)) ? '读字与动作' :
      d.reactionSec || d.soundBridge ? '反应与落音' :
      (s.mode??raw.mode)==='frame2Video' || (s.contentProfile??raw.contentProfile??raw.拍摄重点)==='刚体接触' ? '接触与落位' : '');
    if (reason) choices.push({i,reason,priority:named?0:contact?1:2});
  }
  // 先保留导演点出的难处和已定位的动作疑点。连片只占一次，不把相邻的多段滚成整集。
  const picks=[];
  for (const {i,reason} of choices.sort((x,y)=>x.priority-y.priority || x.i-y.i)) {
    const start=connected(i-1,i)?i-1:i,end=connected(i,i+1)?i+1:i;
    const overlaps=picks.filter(p=>start<=p.end && p.start<=end);
    if (!overlaps.length) {
      if (picks.length<3) picks.push({start,end,reason});
    } else if (overlaps.length===1) {
      const [p]=overlaps;
      if (Math.max(end,p.end)-Math.min(start,p.start)<=4) {
        p.start=Math.min(start,p.start);
        p.end=Math.max(end,p.end);
      }
    }
  }
  return picks.sort((a,b)=>a.start-b.start).map(({start,end,reason})=>({from:items[start].seg,to:items[end].seg,reason}));
}
