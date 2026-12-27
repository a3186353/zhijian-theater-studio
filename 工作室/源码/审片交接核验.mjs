import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { 文件摘要, 安全输出路径 } from './存储.mjs';
import { resolveMediaBinaries } from './后期/环境与锁.mjs';

// 只挡空壳与明确占位。能否看懂、听清仍由独立审者判断。
export function observation(value) {
  if (typeof value!=='string') return false;
  const text=value.replace(/[\p{Cf}\p{Cc}]/gu,'').trim();
  return !!text && !/^<[^>]+>$/u.test(text) &&
    !/^(?:已看过?|已听过?|已核|看过|同上|无|通过|无问题|正常|待核|待补|待填|未看|未听|未核|暂无|pass|ok|n\/a|tbd)?[\s\p{P}]*$/iu.test(text);
}

export const handoffFields = Object.freeze({
  entry_state: '入点动作和物件状态', exit_state: '出点未完动作和物件位置', audio_guard: '尾字与气口保护',
  repair_area: '局修区域', protect: '保护对象', recheck: '复查范围（含修补边缘和前后接缝）',
});

export const evidenceContract = {
  review_handoff: handoffFields,
  review_evidence: '可选逐镜数组。kind=reference 提供 script_line 正整数或 at_sec 秒数字符串（如 "1.0"）。高风险接缝 kind=seam 需 at_sec 和原图像素 roi=[x,y,宽,高]，疑似吞尾 kind=tail_audio 需 at_sec。多音轨指定 audio_index（从 0 计）。仅定位，未复核。',
};

export function reviewHandoff(item, clipId) {
  if (!Object.hasOwn(item, 'review_handoff')) return {};
  const raw = item.review_handoff;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(clipId + ' review_handoff 须为逐镜对象');
  const plan = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(handoffFields, key) || typeof value !== 'string' || [...value].length > 512) {
      throw Error(clipId + ' review_handoff 仅限已声明字段，每项最多 512 字');
    }
    plan[key] = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  }
  return { review_handoff: plan };
}

export function handoffNotes(item) {
  const { tier, review_evidence: points = [], review_handoff: fields = {} } = item;
  const cut = ['2_trim', '6_edit_recover'].includes(tier) || points.some(p => p.kind === 'seam');
  const audio = cut || points.some(p => p.kind === 'tail_audio');
  const required = [
    ...(cut ? ['entry_state', 'exit_state'] : []),
    ...(audio ? ['audio_guard'] : []),
    ...(tier === '3_post_fix' && item.flow_pack_hint ? ['repair_area', 'protect'] : []),
    ...(['3_post_fix', '4_optional_reroll', '5_must_reroll', '6_edit_recover'].includes(tier) ? ['recheck'] : []),
  ];
  const filled = key => fields[key] && !/^(?:待定|待补|未核|暂无|无|待确认|TBD|N\/A)?[\s\p{P}]*$/iu.test(fields[key]);
  const missing = required.filter(key => !filled(key));
  const warnings = [];
  if(tier==='1_keep' && !points.length && !['entry_state','exit_state','audio_guard'].some(k=>observation(fields[k]) && filled(k)))
    warnings.push('保留段待定位，给一个实看片段点或一句实际出入点、声音保护说明');
  if (missing.length) warnings.push('待补交接：' + missing.map(key => handoffFields[key]).join('、'));
  if (audio) warnings.push('独立 WAV 待复听');
  const plan = Object.keys(handoffFields).filter(filled).map(key =>
    handoffFields[key] + '：' + fields[key].replace(/[\\<>\[\]*_#|~\x60&]/gu, '\\$&')).join(' · ');
  return { plan, warnings };
}

export function reviewEvidence(item, clipId, duration) {
  if (!Object.hasOwn(item, 'review_evidence')) return {};
  const points = item.review_evidence;
  const fail = reason => { throw Error(clipId + ' review_evidence ' + reason); };
  if (!Array.isArray(points) || !points.length) fail('须为非空数组');
  return { review_evidence: points.map(p => {
    const { kind, at_sec, script_line, roi, audio_index } = p ?? {};
    if (!['reference', 'seam', 'tail_audio'].includes(kind)) fail('未知类型');
    const allowed = ['kind', 'at_sec', ...(kind === 'reference' ? ['script_line'] : ['audio_index']), ...(kind === 'seam' ? ['roi'] : [])];
    if (Object.keys(p).some(k => !allowed.includes(k))) fail('含无效字段');
    if (script_line !== undefined && (!Number.isSafeInteger(script_line) || script_line < 1)) fail('剧本行号须为正整数');
    if (at_sec !== undefined || script_line === undefined) {
      // 字符串保留末尾的 0，避免把未给精度的整数秒当作十分之一秒。
      if (typeof at_sec !== 'string' || !/^(?:0|[1-9]\d{0,6})\.\d{1,6}$/u.test(at_sec)) fail('时码须精确到 0.1 秒或更细');
      if (duration != null && Number(at_sec) >= duration) fail('时码超出画面');
    }
    if (audio_index !== undefined && (!Number.isSafeInteger(audio_index) || audio_index < 0)) fail('音轨号无效');
    if (kind === 'seam' && (!Array.isArray(roi) || roi.length !== 4 ||
      !roi.every((n,i) => Number.isSafeInteger(n) && n >= (i < 2 ? 0 : 1)))) fail('原尺寸局部框无效');
    return p;
  }) };
}

function run(bins, tool, args) {
  return execFileSync(bins[tool], ['-v','error', ...args], {
    encoding:'utf8', windowsHide:true, env:bins.env, timeout:60000, stdio:['ignore','pipe','pipe'],
  });
}
// 即使本地源片伪装成播放列表，也只接收导出器支持的单文件容器。
const sourceOptions = ['-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];
function probe(bins, source, count = false, original = false) {
  return JSON.parse(run(bins, 'ffprobe', [...(original ? sourceOptions : ['-protocol_whitelist','file']), ...(count ? ['-count_frames'] : []),
    '-show_entries','stream=codec_type,codec_name,width,height,sample_rate,start_time,duration,avg_frame_rate,nb_read_frames',
    '-of','json',source])).streams;
}

function extractPoint(bins, source, streams, point, dir) {
  const video = streams.find(s => s.codec_type === 'video');
  const tracks = streams.filter(s => s.codec_type === 'audio');
  const index = point.audio_index ?? (tracks.length === 1 ? 0 : undefined);
  const audio = tracks[index];
  if (!audio) throw Error(tracks.length > 1 && index === undefined ? '多音轨须指定 audio_index' : '缺所选音轨');
  const at = Number(point.at_sec);
  const seam = point.kind === 'seam';
  const start = seam ? at - 0.6 : Math.max(0, at - 2);
  // 时间以画面首帧为零。错位流或时间戳不明时不伪造完整声画窗。
  if (!video || Number(video.start_time) !== 0 || Number(audio.start_time) !== 0 ||
    !(Number(audio.duration) > at) || !(Number(video.duration) > at)) throw Error('流时长或起点无法覆盖时码');
  const end = seam ? at + 0.6 : Math.min(at + 2, Number(audio.duration));
  const length = end - start;
  const seek = seam ? Math.max(0,Math.floor(start)-1) : start;
  const input = ['-nostdin','-n','-xerror',...sourceOptions,'-ss',seek.toFixed(6),'-i',source];
  const common = { startSec:+start.toFixed(6), endSec:+end.toFixed(6), audioIndex:index };
  if (!seam) {
    const wav = path.join(dir,'audio.wav');
    run(bins,'ffmpeg',[...input,'-map','0:a:' + index,'-t',length.toFixed(6),'-c:a','pcm_s24le',wav]);
    const [out] = probe(bins,wav);
    if (out?.codec_name !== 'pcm_s24le' || !(Math.abs(Number(out.duration) - length) <= 0.001) ||
      !(Number(out.duration) > at - start)) throw Error('独立 WAV 时长不足');
    return { ...common, wav:{file:wav, ...文件摘要(wav), durationSec:Number(out.duration), sampleRate:Number(out.sample_rate)} };
  }
  if (start < 0 || end > Math.min(Number(video.duration),Number(audio.duration)) + 1e-6) throw Error('声画不够接缝前后各 0.6 秒');
  const [x,y,w,h] = point.roi;
  if (!(x+w <= video.width && y+h <= video.height && w <= 1024 && h <= 1024)) throw Error('局部框越界或单边超过 1024 像素，请缩小取样区域');
  const clip = path.join(dir,'window.mp4');
  const sheet = path.join(dir,'frames.png');
  const strip = path.join(dir,'detail.png');
  // 同一组 29 帧分三路，最后一格留空。RGB 再裁避免色度子采样把奇数坐标挪到邻像素。
  // 视频按最近的 24fps 时间格定位。预读整秒避免小数秒 seek 丢掉所需首帧；声音保留请求的精确起点。
  const startFrame24 = Math.round(start*24);
  const offset = startFrame24 - seek*24;
  const filter = '[0:v:0]fps=24,trim=start_frame='+offset+':end_frame='+(offset+29)+',setpts=PTS-STARTPTS,split=3[v][s][d];' +
    '[0:a:'+index+']atrim=start='+(start-seek).toFixed(6)+':duration=1.2,asetpts=PTS-STARTPTS[a];' +
    '[s]scale=320:-2,tile=6x5:nb_frames=29[grid];' +
    '[d]format=rgb24,crop=' + [w,h,x,y].join(':') + ',tile=6x5:nb_frames=29[roi]';
  run(bins,'ffmpeg',[...input,'-filter_complex',filter,'-map','[v]','-map','[a]',
    '-t','1.2','-c:v','libx264','-preset','veryfast','-c:a','aac',clip,
    '-map','[grid]','-frames:v','1','-update','1',sheet,'-map','[roi]','-frames:v','1','-update','1',strip]);
  const [v,a] = probe(bins,clip,true);
  if (v?.avg_frame_rate !== '24/1' || Number(v.nb_read_frames) !== 29 || !(Number(v.duration) >= 1.2) ||
    a?.codec_type !== 'audio' || !(Number(a.duration) >= 1.199) || !(Number(a.nb_read_frames) > 0)) throw Error('动态片缺帧或缺声');
  function image(file,width,height) {
    const [s] = probe(bins,file);
    if (s?.width !== width || (height && s.height !== height)) throw Error('拼板或原尺寸条尺寸不符');
    return {file,...文件摘要(file),width:s.width,height:s.height};
  }
  return { ...common, video:{file:clip,...文件摘要(clip),fps:24,startFrame24,frames:29,durationSec:Number(v.duration),audioSec:Number(a.duration)},
    sheet:image(sheet,1920), detail:image(strip,w*6,h*5) };
}

export function evidenceHandoff(ctx, items, manifest, sources, prepare) {
  const points = items.flatMap(item => (item.review_evidence || []).map(point => ({clipId:item.clip_id,point})));
  const requested = points.filter(p => p.point.kind !== 'reference');
  if (prepare && requested.length > 24) throw Error('单次最多备 24 个复核窗，请按批次分开');
  let root, bins;
  if (prepare && requested.length) {
    bins = resolveMediaBinaries();
    const base = 安全输出路径(ctx.dir,'生产过程/制作准备/盲审包/本地复核');
    fs.mkdirSync(base,{recursive:true});
    root = fs.mkdtempSync(path.join(base,'复核-'));
  }
  const cache = new Map();
  for (const [i,entry] of points.entries()) {
    const {clipId,point} = entry;
    entry.sourceSha256 = manifest?.clipSha256Map?.[clipId] ?? null;
    entry.status = '仅定位，待对照原文或画面';
    if (point.kind === 'reference') continue;
    entry.status = '待备证';
    entry.missing = point.kind === 'seam' ? '带声动态片、24fps 拼板及原尺寸局部条' : '独立 WAV 复听';
    if (!prepare) continue;
    const source = sources.get(clipId);
    if (!source || source !== manifest.clipPathMap?.[clipId]) throw Error('仅可从清单已核原片备证');
    const dir = path.join(root,String(i+1));
    fs.mkdirSync(dir);
    try {
      if (!cache.has(source)) cache.set(source,probe(bins,source,false,true));
      entry.media = extractPoint(bins,source,cache.get(source),point,dir);
      entry.status = '已备证，待人工复核';
      delete entry.missing;
    } catch (err) {
      entry.reason = err.status != null || err.code ? '本地媒体读取或抽取失败' : err.message;
    }
  }
  if (!root) return {points};
  for (const id of new Set(requested.map(r => r.clipId))) {
    if (文件摘要(sources.get(id)).sha256 !== manifest.clipSha256Map[id].toLowerCase()) throw Error(id + ' 备证期间源片指纹漂移');
  }
  const file = path.join(root,'manifest.json');
  fs.writeFileSync(file,JSON.stringify({baseSha256:manifest.baseSha256,points},null,2)+'\n',{flag:'wx'});
  return {points,file};
}
