import fs from 'node:fs';
import path from 'node:path';
import {精确版本} from './资产.mjs';
import {本地路径,SHA,读JSON,文件摘要} from './存储.mjs';
import {parseEpisodeNumber as number} from './连戏与批处理门禁.mjs';
import {signedFilesOf,wrongProject} from './后期/交付清单.mjs';
import {parseOpenFilmDocument,openFilmClipSpan} from './后期/原生工程.mjs';
import {timelineCutaway} from './后期/剪辑精修.mjs';
import {ledgerAt} from './后期/可用带.mjs';

// 老工程没有逐镜位置。只有同批 film、时间线和末帧唯一可见的实取片段一致，才给末镜。
export function legacyLastPicture(prov,html,timeline) {
  const {fps,totalFrames}=prov.timeline;
  if(!Number.isInteger(totalFrames) || !(totalFrames>0 && fps>0))return;
  const visible=[];
  for (const track of parseOpenFilmDocument(html).tracks) {
    if('hidden' in track.attrs)continue;
    for(const clip of track.clips) {
      if (clip.tag!=='video'||'disabled' in clip.attrs)continue;
      const s=openFilmClipSpan(clip);
      if(Math.round(s.at*fps)<totalFrames && Math.round((s.at+s.duration)*fps)>=totalFrames)visible.push([clip,s]);
    }
  }
  if(visible.length!==1)return;
  const [[clip,span]]=visible;
  const uses=prov.fingerprints.sourceShots.filter(s=>s.id===clip.id && s.assetRel===span.src &&
    Math.abs(s.inSec-span.in)<.002 && Math.abs(s.outSec-span.out)<.002);
  const shots=timeline.shots.filter(s=>s.id===clip.id);
  if(uses.length!==1 || shots.length!==1)return;
  return {末镜:shots[0].adoptedShotId??clip.id,末帧:totalFrames-1,结束帧:totalFrames};
}

// 只沿签发单回找实际工程，拒绝按集号或相邻原片猜定稿。这里只做线索核对。
function trace(dir,doc,archive,release) {
  const videos=signedFilesOf(doc.files).filter(x=>/\.mp4$/iu.test(x.file)) || [];
  const dirs=new Set(videos.map(v=>path.posix.dirname(v.file.replaceAll('\\','/'))));
  const out=[...dirs][0];
  if (dirs.size!==1 || path.posix.basename(out)!=='exports') throw Error();
  const project=path.posix.dirname(out);
  const read=f=>fs.readFileSync(本地路径(dir,f));
  const provenance=read(out+'/render_provenance.json');
  const p=JSON.parse(provenance);
  const bound=release?.batches?.find?.(x=>x.工程===project) ?? archive?.batch;
  if (bound && (bound.渲染凭证摘要!==SHA(provenance) || bound.批次!==p.batchKey ||
      bound.终审摘要!==p.finalReview?.receiptSha256)) throw Error();
  const r=p.finalReview;
  const options=[[out+'/final_review.json',r.receiptSha256],[project+'/final_review.json',r.rootSha256]];
  const receipt=options.find(([,sha])=>sha && sha===(doc.reviewSha256 ?? bound?.终审摘要));
  if (!receipt || p.tier!=='master') throw Error();
  let changed=false;
  const masters=['cleanMaster','subMaster'].map((k,i)=>{
    const m=p.outputs[k],v=videos.find(x=>x.file.replaceAll('\\','/')===project+'/'+m.file);
    if(!v)throw Error();
    if(v.sha256!==m.sha256) {
      const frozen=archive?.evidence?.files?.find(x=>x.role===['纯净母版','字幕版'][i]);
      if(!frozen || frozen.sha256!==v.sha256 || archive.schema!==1)throw Error();
      changed=true;
    }
    return {...m,sha256:v.sha256};
  });
  const bytes=read(receipt[0]),review=JSON.parse(bytes);
  if (SHA(bytes)!==receipt[1] || review.verdict!=='PASS' || review.handoffSha256!==p.editorialHandoff?.digest ||
      (review.batchKey && review.batchKey!==p.batchKey)) throw Error();
  const artifact=m=>({路径:project+'/'+m.file,sha256:m.sha256});
  const protectedEnd=p.editorialHandoff.beats.flatMap(b=>b.bindings.filter(w=>w.channel==='picture'))
    .sort((a,b)=>b.frames[1]-a.frames[1])[0];
  const last=p.fingerprints?.sourceShots?.filter(s=>s.frames && s.frames[1]===p.timeline?.totalFrames)??[];
  let legacyEnd;
  if(!changed && p.schemaVersion===2) {
    try {
      const film=read(project+'/film.html'),timeline=read(project+'/timeline.json');
      if(SHA(film)===p.timeline.filmSha256 && SHA(timeline)===p.timeline.timelineSha256)
        legacyEnd=legacyLastPicture(p,film.toString('utf8'),JSON.parse(timeline.toString('utf8').replace(/^\uFEFF/u,'')));
    } catch { /* 工作副本已移走时仍保留可核实的保护画面。 */ }
  }
  const ending=last.length===1 && last[0].adoptedShotId && !changed
    ? {末镜:last[0].adoptedShotId,结束帧:last[0].frames[1],末帧:last[0].frames[1]-1}
    : legacyEnd??{末个保护画面:protectedEnd?.adoptedShotId,保护窗出帧:protectedEnd?.frames[1]};
  return {工程:project,终审:receipt[0],终审摘要:receipt[1],批次:p.batchKey,...ending,
    终审范围:changed?'重导前版本，只沿用已确认的历史取舍，现片按冻结签发单核实':'同批母版',
    纯净母版:artifact(masters[0]),字幕版:artifact(masters[1]),秒数:doc.durationSec};
}

export function 签发依据(ctx,ep,notes=[]) {
  if (!ctx.db || !ep) return [];
  const found=new Map();
  const rows=ctx.db.prepare("SELECT 资产编号,版本号,标题 FROM 采用 JOIN 资产 ON 编号=资产编号 WHERE 类型='REPORT'").all();
  for (const row of rows) {
    const ref=row.资产编号+'@'+row.版本号;
    let n=number(row.标题);
    try {
      const {body}=精确版本(ctx,row.资产编号,row.版本号);
      const {release,archive}=body.data || {},item=archive?.item;
      const file=release?.signoff ?? release?.signoffPath ?? item?.签发单;
      const hash=release?.signoffSha256 ?? item?.签发单SHA256;
      const declared=number(release?.episode ?? archive?.episode ?? item?.集);
      if (!file && !release && !archive) continue;
      if (declared!==ep && n!==ep && number(file)!==ep) continue;
      n=ep;
      if (body.project_id!==ctx.id || body.type!=='REPORT' || !file || !hash ||
          (declared && declared!==ep) || (release?.status && release.status!=='signed_for_release') ||
          (release?.signoff && release?.signoffPath && release.signoff!==release.signoffPath)) throw Error();
      const bytes=fs.readFileSync(本地路径(ctx.dir,file));
      const doc=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u,''));
      if (SHA(bytes)!==hash || wrongProject(doc,ctx.id) || number(doc.episode)!==ep || !doc.signedBy?.trim()) throw Error();
      const key=file+'@'+hash;
      const record=found.get(key) ?? {版本:ref,来源:[],路径:file,摘要:hash};
      record.来源.push(ref);
      if (record.终审) continue;
      found.set(key,record);
      Object.assign(record,trace(ctx.dir,doc,archive,release));
    } catch {
      if (n===ep || n==null) notes.push(ref+' 上集回执或签发单无法核实，复核后再沿用。');
    }
  }
  if (found.size>1) notes.push('上集有多份不同签发依据，待核实际定稿。');
  return [...found.values()];
}

// 旧凭证只写主镜整段。旧批缺逐帧可见区时宁可提示复核，也不把被覆盖的原片当作已签画面。
export function legacyOverlap(doc,fps) {
  const blocks=new Set(), rows=[];
  for(const track of doc.tracks) {
    if ('hidden' in track.attrs) continue;
    for(const clip of track.clips) {
      if ('disabled' in clip.attrs || !(clip.tag==='video' || (clip.tag==='img' && track.id==='track_v2_cutaways'))) continue;
      const span=openFilmClipSpan(clip);
      const id=clip.attrs['data-impact-group']??clip.attrs['data-shot-id']??clip.id;
      const start=Math.round(span.at*fps),end=Math.round((span.at+span.duration)*fps);
      rows.push({id,start,end});
    }
  }
  for (const a of rows) for (const b of rows) {
    if (a.id===b.id || a.end<=b.start || b.end<=a.start) continue;
    blocks.add(a.id);
  }
  return blocks;
}

// 已签发的画面选段只提供下次定位线索。声音另取、重导与未验区间均不能推定可用。
export function 签发选段(ctx, ep, notes = []) {
  const matches = 签发依据(ctx, ep, notes).filter(x => x.终审);
  if (matches.length !== 1) return [];
  const record = matches[0];
  if(record.终审范围!=='同批母版'){
    notes.push('EP'+ep+' 原审在重导前，只留签发工程线索，取段待核');
    return [];
  }
  try {
    const project = 本地路径(ctx.dir,record.工程);
    const read = rel => 读JSON(本地路径(project,rel));
    const prov = read('exports/render_provenance.json');
    const timeline = 本地路径(project,'timeline.json');
    if (prov.batchKey !== record.批次 || 文件摘要(timeline).sha256 !== prov.timeline.timelineSha256 ||
        文件摘要(本地路径(project,'film.html')).sha256 !== prov.timeline.filmSha256) throw Error('剪辑已变化');
    const content=读JSON(timeline);
    const shots = new Map(content.shots.map(s => [s.id,s]));
    for (const [i,cut] of (content.cutaways??[]).entries()) {
      const insert=timelineCutaway(cut,i);
      shots.set(insert.filmId,{...cut,...insert});
    }
    const plan = read('.pipeline-cache/compiled_plan.json');
    if (plan.timelineSha256 !== prov.timeline.timelineSha256) throw Error('编译版本不符');
    const solved = new Map([...plan.solvedShots,...(plan.solvedCutaways??[])].map(s => [s.id,s]));
    本地路径(project,'.pipeline-cache/usable_bands.json');
    const bands = ledgerAt(project).clips;
    const cuts = [];
    const live=new Set();
    const doc=parseOpenFilmDocument(fs.readFileSync(本地路径(project,'film.html'),'utf8'));
    const hidden=prov.schemaVersion===2?legacyOverlap(doc,prov.timeline.fps):new Set();
    for(const track of doc.tracks) {
      if ('hidden' in track.attrs) continue;
      for(const clip of track.clips) if(!('disabled' in clip.attrs) && ['video','img'].includes(clip.tag))
        live.add(clip.attrs['data-impact-group']??clip.attrs['data-shot-id']??clip.id);
    }
    for (const item of prov.fingerprints.sourceShots) {
      if (!live.has(item.id)) continue;
      if (hidden.has(item.id)) {
        notes.push('EP'+ep+' '+item.id+' 旧版画面存在叠层，实际可见帧段待核');
        continue;
      }
      const shot = shots.get(item.id), active = solved.get(item.id);
      if(active?.nativeHidden||active?.videoDisabled)continue;
      const band = bands?.[shot?.video?.src];
      const scale = active?.timeScale ?? 1, offset = active?.sourceOffset ?? 0;
      const span = item.rawWindowSec ?? [item.inSec,item.outSec].map(t => t / scale + offset);
      if (!item.rawSha256 || !band || band.srcSha256 !== item.rawSha256 || band.status !== 'verified' ||
          !Number.isFinite(band.fps) || band.fps <= 0 || !active || active.assetRel !== item.assetRel ||
          !span.every(Number.isFinite) || span[0] < 0 || span[1] <= span[0] || !(span[1] <= band.durationSec + 0.001)) {
        notes.push('EP' + ep + ' ' + item.id + ' 未核到同源选段或可用带');
        continue;
      }
      const excluded = band.excludedSec ?? [];
      const disputed = !(span[0] >= band.safeIn - 0.001 && span[1] <= band.safeOut + 0.001)
        || excluded.some(([a,b]) => span[0] < b && span[1] > a);
      cuts.push({ episode:ep, id:item.id, shot:item.adoptedShotId ?? shot.adoptedShotId ?? item.id, sha256:item.rawSha256,
        batch:record.批次, project:record.工程, scope:record.终审范围, sourceFrames:span.map(t => Math.round(t*band.fps)),
        fps:band.fps, safeSec:[band.safeIn,band.safeOut], excludedSec:excluded, disputed });
    }
    return cuts;
  } catch (e) { notes.push('EP' + ep + ' 签发选段待核 ' + e.message); return []; }
}
