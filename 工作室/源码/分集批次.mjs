import { isShotSegment } from './镜号.mjs';
import fs from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { 本地路径, 文件摘要 } from './存储.mjs';
import {parseScreenplayMarkdown} from './剧本解析.mjs';

const fail = msg => { throw Error('[分集批次] ' + msg); };
const hex = /^[a-f0-9]{64}$/u;
export {isShotSegment} from './镜号.mjs';

const emptyStates = new Set(['','empty','draft','idle','created','unsubmitted','blank']);
// status 偶尔滞后。其余任务、结果或提交信号不能因一个 empty 消失。
export function isNodeNonEmptyOrSubmitted(node) {
  if (!node || typeof node!=='object') return {nonEmpty:false,reason:'no_remote_asset'};
  for (const key of ['status','state','generation_status','task_status']) {
    if (!emptyStates.has(String(node[key]??'').trim().toLowerCase())) return {nonEmpty:true,reason:key+'='+node[key]};
  }
  if (node.is_empty===false || node.has_result===true || node.hasVideo===true || node.submitted===true)
    return {nonEmpty:true,reason:'submitted_or_has_result'};
  for (const key of ['task_id','taskId','result_url','resultUrl','output_uri','outputUri','record_id','recordId']) {
    if (String(node[key]??'').trim()) return {nonEmpty:true,reason:key};
  }
  const uri=String(node.uri??'').trim();
  return uri && !uri.startsWith('hogi://asset/') ? {nonEmpty:true,reason:'uri'} : {nonEmpty:false,reason:'empty'};
}
const single = (rows, predicate) => {
  const found = Array.isArray(rows) ? rows.filter(predicate) : [];
  return found.length === 1 ? found[0] : null;
};

// 同时支持内嵌净稿、镜号表按序挂 SHOT 和仅在 refs 声明的 SHOT。
// 不拿镜号猜版本。引用只从冻结关系读，已在镜号表列过的引用不再追加。
export function episodeShotRows(data,refs=[]) {
  const links=new Map(), used=new Set();
  for(const ref of refs) {
    if(!/-SHOT-/u.test(ref?.asset_id)) continue;
    if(links.has(ref.asset_id)) fail('重复的镜头版本引用 '+ref.asset_id);
    links.set(ref.asset_id,ref);
  }
  const rows=(data.shots??[]).map(raw=>{
    const id=typeof raw==='string'?raw:raw?.shotAssetId??raw?.asset_id??raw?.assetId;
    if (!id || !/-SHOT-/u.test(id)) return {raw};
    const ref=links.get(id);
    if (!ref?.version || raw.version && raw.version!==ref.version || used.has(id)) fail('镜头引用缺失、重复或换版 '+id);
    used.add(id);
    return {ref};
  });
  for (const [id,ref] of links) if (!used.has(id)) rows.push({ref});
  return rows;
}

// 仅从冻结声明分工。不得根据失败清单、文件夹名称、回片数或人工进度反推待拍镜。
export function episodeScope(data, shots = data.shots || [], episode = data.episode || data.ep) {
  const rows = key => {
    if (data[key] === undefined) return [];
    if (!Array.isArray(data[key])) fail(key + ' 必须是数组');
    return data[key];
  };
  const upstream = rows('verifiedUpstream'), held = rows('separateBatches'), completed = rows('completedShots');
  const deferred = rows('deferredShots'), serial = rows('serialTailShots');
  const repair = !!(upstream.length || held.length || completed.length || deferred.length ||
    data.pendingShots !== undefined || data.fullScript && data.fullScript.sha256 !== data.script?.sha256);
  const names = shots.map(s => s.seg);
  const pending = data.pendingShots === undefined ? names.filter(seg => !upstream.some(s => s.seg === seg)) : rows('pendingShots');
  if (repair) {
    const used = new Set();
    for (const seg of [...pending, ...[...upstream, ...held, ...completed, ...deferred, ...serial].map(s => s?.seg)]) {
      if (!isShotSegment(seg) || !seg.startsWith(episode + '-') ||
          used.has(seg)) fail('镜号重复或跨集 ' + seg);
      used.add(seg);
    }
    if (new Set(names).size !== names.length || !same(names.slice().sort(), [...pending, ...upstream.map(s => s.seg)].sort())) {
      fail('待拍与已回上游须恰好覆盖本批 shots');
    }
    for (const s of upstream) {
      if (s.status !== 'generated' || !s.assetId || !s.recordId || !s.file?.path || !hex.test(s.file.sha256)) fail('缺已回上游证据 ' + s.seg);
    }
    for (const s of deferred) {
      const first = s.refs?.[0];
      if (!first?.from || ![...names, ...completed.map(c => c.seg)].includes(first.from) ||
        ['rel','file','path','sha256','sourceVideo','sourceVideoSha256','uri','asset_id','assetId'].some(k=>first[k])) fail('待实尾须指向同集上游且未绑定实图 ' + s.seg);
    }
    for (const s of held) {
      if (s.shot?.seg !== s.seg || s.node?.seg !== s.seg || s.node.type !== 'video' || s.node.status !== 'empty' ||
          s.node.hasVideo !== false || isNodeNonEmptyOrSubmitted(s.node).nonEmpty || !s.node.assetId || !s.version || !s.online?.path ||
          !hex.test(s.online.sha256)) fail('独立留稿缺空节点、原版或在线证据 ' + s.seg);
    }
    if (new Set([...held.map(x => x.node.assetId), ...upstream.map(x => x.assetId)]).size !== upstream.length + held.length)
      fail('节点身份重复');
  }
  return { repair, pending, upstream, completed, held, deferred, waiting: [...serial, ...deferred] };
}

export function describeScope(scope) {
  return {
    ...(scope.speech ? {台词范围:scope.speech} : {}),
    本批候选: scope.pending,
    已回上游: scope.upstream.map(s => s.seg),
    已回片: scope.completed.map(s => s.seg),
    独立留置: scope.held.map(s => ({ 镜号: s.seg, 来源版本: s.version, 节点: s.node.assetId })),
    串行待取: scope.waiting.map(s => ({ 镜号: s.seg, 上游: s.refs[0].from })),
  };
}

// 句数按绑定稿实读。已回、打过勾或有拟剪声窗都不能推断已经听过。
export function dialogueScope(data,scope,fullText,batchText) {
  const parse=text=>text?.trim() ? parseScreenplayMarkdown(text).dialogueLines : null;
  const full=parse(fullText),batch=parse(batchText);
  if (!full || !batch) return {摘要:'整集或执行稿无法核实，台词范围待核'};
  const list=Array.isArray(data.dialogues)?data.dialogues:[];
  const pending=new Set(scope.pending), shots=[...scope.upstream,...scope.completed];
  const wait=new Set([...scope.waiting,...scope.held].map(row=>row.seg));
  const retained=new Set((data.retainedClips??[]).map(row=>row.seg??row.id));
  const editorial=data.editorialHandoff, fps=editorial?.fps;
  const heard=Array.isArray(editorial?.frameCuts) ? editorial.frameCuts.filter(c=>{
    const a=c?.sound, source=a?.source??c?.source;
    const pair=p=>Array.isArray(p) && p.length===2 && p.every(Number.isSafeInteger) && p[0]>=0 && p[1]>p[0];
    return typeof a?.heardBy==='string' && a.heardBy.trim() && hex.test(a.heardSha256) && a.heardSha256===source?.sha256 &&
      pair(a.frames) && pair(a.heardFrames) && a.frames[0]<=a.heardFrames[0] && a.heardFrames[1]<=a.frames[1];
  }) : [];
  const counts={本批待拍:0,已回待核:0,旧片待核:0,另批待定:0,未定位:0,有实听记录:0};
  const rows=full.map(d=>{
    const match=single(list,r=>(r?.lineNo??r?.l)===d.lineNo && (r.speaker??r.name)===d.speaker && (r.spoken??r.line)===d.spoken);
    const id=match?.seg??match?.id;
    const seg=id?.startsWith?.('S') ? (data.episode??data.ep)+'-'+id : id;
    const key=seg?.split?.('-').at(-1);
    const logged=Array.isArray(editorial?.beats) && [24,25,30].includes(fps) && editorial.beats.some(b=>
      b?.scriptRef==='L'+d.lineNo && b.channels?.includes('sound') && b.shotIds?.includes(seg) &&
      b.protectedSources?.some(p=>p.channel==='sound' && heard.some(c=>c.seg===seg && c.sound.heardSha256===p.sha256 &&
        p.windowSec?.[1]>p.windowSec?.[0] && c.sound.heardFrames[0]<=p.windowSec[0]*fps && c.sound.heardFrames[1]>=p.windowSec[1]*fps)));
    const state=pending.has(seg)?'本批待拍':wait.has(seg)?'另批待定':logged?'有实听记录':
      shots.some(s=>s.seg===seg)?'已回待核':retained.has(seg)||retained.has(key)?'旧片待核':'未定位';
    counts[state]++;
    return {行:d.lineNo,镜号:seg??null,状态:state};
  });
  const label=Object.entries(counts).filter(([,n])=>n).map(([k,n])=>k+' '+n).join(' · ');
  // 只排除整集、执行稿均唯一，且以原行、说话人、原句绑定到已回上游的那句。
  // 重复台词与错版不猜。导演核验仍逐句查本批，行号与原文件一致。
  const upstreamLines=[];
  for(const line of batch) {
    const sameLine=d=>d.speaker===line.speaker && d.spoken===line.spoken;
    const from=single(full,sameLine);
    if(!from || !single(batch,sameLine)) continue;
    const bound=rows.find(r=>r.行===from.lineNo);
    if(bound && scope.upstream.some(s=>s.seg===bound.镜号)) upstreamLines.push(line.lineNo);
  }
  return {整集:full.length,执行稿:batch.length,...counts,明细:rows,上游行:upstreamLines,
    摘要:'整集 '+full.length+' 句 · 执行稿 '+batch.length+' 句'+(label?' ｜ '+label:'')+'。实听记录随取段核源，未代表整集验收。'};
}

export function readDialogueScope(root,data,scope) {
  if (!scope.repair) return;
  if (!data.fullScript?.path) return {摘要:'未指定整集稿，仅核本批'};
  try {
    const read=spec=>fs.readFileSync(verifiedFile(root,spec,'台词范围'),'utf8');
    return dialogueScope(data,scope,read(data.fullScript),read(data.script??{path:data.script_file,sha256:data.script_sha256}));
  } catch (error) {
    return {摘要:'台词范围待核，'+error.message};
  }
}

export function handoffPath(ep) {
  return '生产过程/制作准备/'+ep.episode+(ep.scope?.repair?'_'+ep.version:'')+'_派生手点交接单.md';
}

export function verifiedFile(root, spec, label) {
  if (!spec?.path || !hex.test(spec.sha256)) fail(label + ' 缺路径或摘要');
  const file = 本地路径(root, spec.path);
  if (!fs.existsSync(file) || 文件摘要(file).sha256 !== spec.sha256) fail(label + ' 文件缺失或字节漂移');
  return file;
}

// 历史回执只定位留稿。每次在线都要重查该节点，绝不复用原放行或原网页会话。
export function bindHeldDraft({ ctx, ep, item, original, shot, toonsDir, remoteHash }) {
  const { seg, node, version } = item;
  const bad = () => fail(seg + ' 独立留稿与原版、原回执或节点身份不符');
  if (version === ep.ownerTag || !version.startsWith(ep.assetId + '@') ||
      !same(single(original?.shots, x => x.seg === seg), item.shot) || shot.videoRoute.platform !== 'oiioii') bad();
  const file = verifiedFile(ctx.dir, item.online, seg);
  const record = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  const report = record.结果 || record;
  const itemRow = single(report.已核镜头, r => r.seg === seg);
  const owner=original.owners?.get(seg);
  const shotVersion=owner ? owner.asset_id+'@'+owner.version : version;
  const live = single(report.OiiOii明细, r => r.assetId === node.assetId);
  const info = live?.frameNode || live?.draftNode;
  const hashes = shot.refs.map(ref => ref.sha256);
  for (const ref of shot.refs) verifiedFile(toonsDir, { path: ref.rel, sha256: ref.sha256 }, seg);
  if (record.成功 === false || report.项目编号 !== ctx.id || report.模式 !== 'live' || report.状态 !== 'checked' ||
      report.错误?.length || !Array.isArray(report.核验采用版本) || !report.核验采用版本.includes(version) || itemRow?.采用版本 !== shotVersion ||
      itemRow.去向 !== 'oiioii' || itemRow.画布或目录 !== original.oiioii_dir ||
      itemRow.提示词SHA256 !== shot.oiioiiSha256 || itemRow.时长秒 !== shot.duration ||
      !live?.matched || live.status !== 'empty' || ![seg, original.oiioii_dir + '/' + seg].includes(live.seg) ||
      live.remoteDuration !== shot.duration || !info?.workspace || info.version !== version || info.mode !== shot.mode ||
      info.status !== 'empty' || !info.title || info.title !== node.title || info.model !== shot.videoRoute.model ||
      info.ratio !== shot.ratio || info.resolution !== shot.resolution || !same(info.hashes, hashes) ||
      !Array.isArray(info.uris) || info.uris.length !== hashes.length ||
      info.uris.some((u,i) => !u.startsWith('hogi://' + shot.refs[i].mediaType + '/') || /\/(?:pending_|dryrun_)/u.test(u)) ||
      live.promptHash !== live.remotePromptHash || remoteHash(shot.oiioiiPrompt, info.uris) !== live.promptHash) bad();
  if (['firstframe2Video','frame2Video'].includes(shot.mode)) {
    const lock = single(report.网页锁帧核验, r => r.seg === seg);
    if (lock?.assetId !== node.assetId || lock.workspace !== info.workspace || lock.required !== shot.mode ||
        lock.promptHash !== live.promptHash || !same(lock.hashes, hashes) ||
        !same(lock.slots, info.uris.map((u,i) => [i ? '尾帧' : '首帧', u.slice('hogi://image/'.length)]))) bad();
  }
  return { ...info, seg, assetId: node.assetId, clientId: node.client_id, duration: shot.duration,
    rels: shot.refs.map(r => r.rel), localHash: shot.oiioiiSha256, remoteHash: live.promptHash };
}

export function matchesHeldRecord(rec, item) {
  return rec.seg === item.seg && rec.workspace === item.workspace && rec.version === item.version &&
    rec.assetId === item.assetId && rec.clientId === item.clientId && rec.status === 'empty' && !isNodeNonEmptyOrSubmitted(rec).nonEmpty && !rec.file &&
    rec.duration === item.duration && rec.mode === item.mode && rec.promptSha256 === item.localHash &&
    rec.ratio === item.ratio && rec.resolution === item.resolution && rec.model === item.model &&
    same(rec.refLocalPaths, item.rels) && same(rec.hashes, item.hashes) && same(rec.uris, item.uris);
}
