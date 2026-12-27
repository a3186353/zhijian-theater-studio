import path from 'node:path';
import { verifiedFile, isShotSegment } from '../分集批次.mjs';
import { probeMedia } from './环境与锁.mjs';

const valid = pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isSafeInteger)
  && pair[0] >= 0 && pair[1] > pair[0];
const fail = msg => { throw Error('[按帧取段] ' + msg); };
const stamp = (seg, sha, frames) => seg + ':' + sha + ':' + frames.join('-');
const formatSeg = (seg, episode) => {
  if (typeof seg==='string' && isShotSegment(episode+'-'+seg)) return episode+'-'+seg;
  if (isShotSegment(seg) && seg.startsWith(episode + '-')) return seg;
  fail('镜号缺失或越集 ' + seg);
};

// 旧清单须明示“含首尾”，这里转换一次。机器合同一律是 [入帧,出帧)，绝不从拟剪秒数猜切点。
export function frameCandidates(data, plan = {}) {
  const out = [], ids = new Set();
  const append = (seg, source, frames, origin,decision) => {
    seg = formatSeg(seg, data.episode);
    if (!source?.path || !/^[a-f0-9]{64}$/u.test(source.sha256) || !valid(frames)) fail(seg + ' 缺源或帧窗无效');
    const key = stamp(seg, source.sha256, frames);
    if (ids.has(key)) {
      if (origin === '定剪') return; // 同一段可以重复上时间线，来源只登记一次。
      fail('重复取段 ' + key);
    }
    ids.add(key);
    out.push({ seg, source, frames, origin,...(decision ? {decision}: {}) });
  };
  for (const r of data.retainedClips ?? plan.oldcuts ?? []) {
    if (!r.frames?.length) fail('留用片段缺帧窗 ' + r.id);
    const convention = r.frameConvention ?? plan.frameConvention ?? (/帧段含首尾/u.test(plan.scope) ? 'inclusive' : null);
    if (!['inclusive','halfOpen'].includes(convention)) fail('旧取段须指明帧段是否含尾帧');
    for (const [a,b] of r.frames) append(r.seg ?? r.id, r.source, [a, convention === 'inclusive' ? b + 1 : b], '留用', r.decision);
  }
  for (const r of [...(data.completedShots || []), ...(data.verifiedUpstream || []), ...(data.selectedTakes || [])]) {
    for (const pair of r.sourceFrames || []) append(r.seg, r.file || r.source, pair, '回片');
  }
  if (data.editorialHandoff?.frameCuts!==undefined) {
    if (!Array.isArray(data.editorialHandoff.frameCuts) || !data.editorialHandoff.frameCuts.length ||
        ![24,25,30].includes(data.editorialHandoff.fps)) fail('定剪须有序帧段和明确帧率');
    for (const cut of data.editorialHandoff.frameCuts) append(cut.seg,cut.source,cut.frames,'定剪');
  }
  return out;
}

// 同镜可反复出现。时间线顺序来自数组，来源只认同一条的实际摘要和帧段。
export function assembleFrameCuts({ ctx, outProjDir, spec, fps, width, height, bins,
  probe = file => probeMedia(bins.ffprobe,file,bins.env) }) {
  const cuts = spec.frameCuts;
  const episode = spec.editorialIdentity?.episode;
  if (!Array.isArray(cuts) || !cuts.length || spec.fps !== fps || !Number.isInteger(episode) || episode <= 0 ||
      ![24,25,30].includes(fps)) fail('缺有序 frameCuts、集号或源帧率与工程不符');
  const cache = new Map(), seen = new Set(), shots = [], sounds = [], bindings = [], soundSpans = [];
  const place = (seg,id,track,start,end) => {
    const conflict=soundSpans.find(s=>s.track===track && start<s.end && s.start<end);
    if (conflict) fail(seg+' 与 '+conflict.id+' 同轨重叠，确认两句尾字后指定 atFrame、静音过画或按实际声源分轨');
    soundSpans.push({id,track,start,end});
  };
  const get = (source, frames, kind, seg) => {
    if (!valid(frames)) fail(seg + ' 必须用非空整数帧窗 [入,出)');
    const key = JSON.stringify([source?.path, source?.sha256]);
    if (!cache.has(key)) {
      const file = verifiedFile(ctx.dir, source, seg);
      cache.set(key, { src: path.relative(outProjDir, file).replaceAll('\\','/'), info: probe(file) });
    }
    const {src, info} = cache.get(key);
    if (kind === 'picture') {
      if (!info.hasVideo || info.fps !== fps ||
          frames[1] > (info.videoFrames || Math.round((info.videoDuration || info.duration) * fps))) fail(seg + ' 画面越出源帧或需先统一帧率');
    } else if (!info.hasAudio || frames[1] > (info.audioDuration || info.duration) * fps + 0.5) fail(seg + ' 无声或声音越界');
    return { src, info, in:frames[0]/fps, out:frames[1]/fps };
  };
  let at = 0;
  const protect = (seg, channel, clipId, source, pair, start, heard=null) => {
    for (const beat of spec.requiredBeats || []) {
      if (!beat.shotIds?.includes(seg) || !beat.channels?.includes(channel)) continue;
      for (const p of beat.protectedSources || []) {
        if (p.channel !== channel || p.sha256 !== source.sha256) continue;
        const first=Math.min(Math.floor(p.windowSec[0]*fps+1e-6),heard?.[0]??Infinity);
        const last=Math.max(Math.ceil(p.windowSec[1]*fps-1e-6),heard?.[1]??-Infinity);
        if (first < pair[0] || last > pair[1]) continue;
        if (heard && (heard[0]>first || heard[1]<last)) fail(seg+' 实听未覆盖完整保护声窗 '+beat.beatId);
        bindings.push({ beatId: beat.beatId, channel, clipId, adoptedShotId:seg, sourceSha256:source.sha256,
          sourceWindowSec:[first/fps,last/fps], aspect:width >= height ? '16:9':'9:16',
          frames:[start+first-pair[0],start+last-pair[0]] });
      }
    }
  };
  for (const [index,cut] of cuts.entries()) {
    const {seg, source, frames, sound} = cut;
    if (sound!=null && typeof sound==='object' && !Array.isArray(sound) && sound.seg!=null && sound.seg!==seg) fail('原声镜号须与取声镜相同，改用 atFrame 连接相邻画面');
    if (!isShotSegment(seg) || Number(seg.match(/\d+/u)[0]) !== episode) fail('镜号越集 ' + seg);
    const pic = get(source,frames,'picture',seg);
    const id = cut.id ?? 'cut_' + (index+1) + '_' + seg;
    if (!/^[\w-]+$/u.test(id) || seen.has(id) || seen.has(id + '_audio')) fail('片段 ID 不唯一或无效 ' + id);
    seen.add(id);
    const n = frames[1]-frames[0];
    const muted = sound !== undefined || !pic.info.hasAudio;
    shots.push({ id, adoptedShotId:seg, index:index+1, mode:'direct', status:'ok', duration:n/fps,
      ...(cut.pictureDomain?{pictureDomain:cut.pictureDomain}:{}),
      ...(cut.silentOk===true?{silentOk:true}:{}),...(cut.shortOk===true?{shortOk:true}:{}),
      takeKey:stamp(seg,source.sha256,frames), sourceFrames:frames,sourceSha256:source.sha256,
      video:{ src:pic.src, in:pic.in, out:pic.out, speed:1, muted, retime:'preserve_sync' } });
    protect(seg,'picture',id,source,frames,at);
    if (!muted) {
      place(seg,id,'main',at,at+n);
      protect(seg,'sound',id,source,frames,at);
    }
    if (sound !== undefined && sound !== 'mute') {
      const src = sound?.source || source;
      const a = get(src,sound?.frames,'sound',seg);
      const start = sound.atFrame ?? at;
      if (!Number.isSafeInteger(start) || start < 0) fail(seg + ' 声音落点无效');
      if (['heardBy','heardSha256','heardFrames'].some(k=>Object.hasOwn(sound,k)) && (!valid(sound.heardFrames) || sound.heardFrames[0] < sound.frames[0] ||
          sound.heardFrames[1] > sound.frames[1] || !sound.heardBy?.trim() || sound.heardSha256 !== src.sha256)) {
        fail(seg + ' 实听声窗未覆盖、未署名或已换源');
      }
      const track=sound.track??'main';
      if (!['main','system','ambience','sfx'].includes(track)) fail('未知声轨 '+track);
      const end=start+sound.frames[1]-sound.frames[0];
      const audioId = id + '_audio';
      place(seg,audioId,track,start,end);
      seen.add(audioId);
      sounds.push({id:audioId,track,adoptedShotId:seg,sourceSha256:src.sha256,sourceFrames:sound.frames,src:a.src, in:a.in, out:a.out, at:start/fps, speed:1, volume:1,
        ...(sound.heardFrames ? {heardFrames:sound.heardFrames,heardBy:sound.heardBy,heardSha256:sound.heardSha256} : {})});
      protect(seg,'sound',audioId,src,sound.frames,start,sound.heardFrames);
    }
    at += n;
  }
  if (sounds.some(a => Math.round((a.at+a.out-a.in)*fps) > at)) fail('声音超出时间线，先核尾字和声桥');
  return { schemaVersion:'1.0',sourceMode:'frame_cuts',fps,width,height,shots,beatBindings:bindings,
    episodeId:'EP'+String(episode).padStart(2,'0'), title:path.basename(outProjDir), loudnessTargetLufs:-14,
    audioTracks:{vo_extra:sounds},overlays:[],subtitles:[] };
}
