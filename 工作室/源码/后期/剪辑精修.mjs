import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { escapeFfmpegFilterPath } from './环境与锁.mjs';
import { buildNativeGainFilter } from './原生工程.mjs';
import { impactShakeOffset } from './剪辑帧计划.mjs';
import { 文件摘要 } from '../存储.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

const DIALECT_OR_LYRIC_TAG_RE = /(?:\[|〔|【)\s*(?:方言|粤语|川渝话|东北话|闽南语|吴语|湘语|客家话|唱词|戏腔|民谣|外语|外文|英文|英语|日文|日语|韩文|法文|俄文|拉丁语)[^\]〕】]*(?:\]|〕|】)/iu;
const FOREIGN_SCRIPT_RE = /[\u3040-\u30FF]{2,}|[\uAC00-\uD7AF]{2,}|[\u0400-\u04FF]{2,}/u;
const HAN_CHAR_RE = /\p{Script=Han}/u;
const NON_STANDARD_DIALECT_RAW_RE = /(?:\[方言原文未转写\]|\[未译外文\])/u;

// 老预设保留双声道。只有显式选择 _c0 的独立干声才复制首声道。
const DANMAKU_FILTER = 'highpass=f=95,lowshelf=g=-1.5:f=180,acompressor=threshold=-19dB:ratio=2.2:attack=8:release=100:makeup=1.1,equalizer=f=6800:t=q:w=1.2:g=-2.0,lowpass=f=10500,stereotools=balance_out=';
const DANMAKU_C0_FILTER = 'pan=stereo|c0=c0|c1=c0,' + DANMAKU_FILTER;

/**
 * 广播级命名声场滤波预设（与 docs/工具与声画运维手册.md 口径同步）。
 * 每条预设均在 48kHz stereo fltp 状态下安全运行。
 */
export const AUDIO_PRESETS = Object.freeze({
  dialogue_clean: 'highpass=f=80,equalizer=f=2800:t=q:w=1.4:g=2.0',
  dialogue_cinema: 'highpass=f=80,deesser=i=0.45:m=0.5:f=0.5:s=o,acompressor=threshold=-18dB:ratio=2.8:attack=8:release=110:makeup=1.5,equalizer=f=2800:t=q:w=1.4:g=1.8',
  dialogue_warm: 'highpass=f=75,lowshelf=g=1.6:f=200,deesser=i=0.4:m=0.5:f=0.5:s=o,acompressor=threshold=-19dB:ratio=2.5:attack=10:release=120:makeup=1.3',
  bgm_bed: 'highpass=f=60,equalizer=f=2800:t=q:w=1.2:g=-2.5',
  broadcast: 'highpass=f=340,lowpass=f=3200,aecho=0.8:0.75:18:0.18',
  danmaku_l: DANMAKU_FILTER + '-0.14',
  danmaku_r: DANMAKU_FILTER + '0.14',
  danmaku_l_c0: DANMAKU_C0_FILTER + '-0.14',
  danmaku_r_c0: DANMAKU_C0_FILTER + '0.14',
  inner_os: 'highpass=f=90,lowshelf=g=1.5:f=180,aecho=0.8:0.85:28:0.12,volume=3.7dB',
});

export const ALLOWED_XFADE_TRANSITIONS = Object.freeze({
  dissolve: 'fade',
  fade: 'fade',
  fadeblack: 'fadeblack',
  fadewhite: 'fadewhite',
  dip_black: 'fadeblack',
  dip_white: 'fadewhite',
  smoothleft: 'smoothleft',
  smoothright: 'smoothright',
});

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 统一遍历 timeline.audioTracks（同时兼容标准分桶对象 `{ bgm: [...], sfx: [...] }` 与顶层数组 `[...]` 两种写法）。
 */
export function iterTimelineAudioTracks(audioTracks) {
  if (!audioTracks) return [];
  if (Array.isArray(audioTracks)) {
    return [['tracks', audioTracks]];
  }
  if (typeof audioTracks === 'object') {
    return Object.entries(audioTracks).filter(([, items]) => Array.isArray(items));
  }
  return [];
}

export function timelineCutaway(cutaway, index) {
  const id = String(cutaway?.id || `cut_${index + 1}`);
  const slug = id.replace(/[^a-zA-Z0-9_-]/gu, '').slice(0, 32) || 'clip';
  const video = cutaway?.video && typeof cutaway.video === 'object' ? cutaway.video : cutaway;
  return { id, filmId: `c${index + 1}_${slug}`, video };
}

// 返回实际主轨和整画幅插镜的半开帧窗，不把被覆盖的主轨当作已看素材。
export function visibleShotUses(plan,timeline={}) {
  const main=new Map((timeline.shots??[]).map(s=>[s.id,s]));
  const inserts=new Map((timeline.cutaways??[]).map((s,i)=>[timelineCutaway(s,i).filmId,s]));
  const on=s=>!(s.nativeHidden || s.videoDisabled || s.mode==='defect');
  const over=(plan.solvedCutaways??[]).filter(on);
  const uses=[];
  function take(shot,layer,above,source) {
    const {startFrame:start,endFrame:end}=shot;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start)return;
    let ranges=[[Math.max(0,start),Math.min(plan.totalFrames,end)]];
    for(const s of above) ranges=ranges.flatMap(([a,b])=>s.startFrame>=b||s.endFrame<=a ? [[a,b]]
      : [[a,s.startFrame],[s.endFrame,b]].filter(([l,r])=>r>l));
    for(const [a,b] of ranges) {
      if(!(b>a))continue;
      const head=shot.clipIn??shot.in??0,tail=shot.clipOut??shot.out;
      const step=(shot.speed??1)/plan.fps;
      const full=start===a && b===end;
      // 变速冲击或倒放局部窗不猜原片位置。可查成片位置，不能自动认领原片。
      const exact=full || !(shot.impactFramePlan||shot.nativeReverse);
      const inSec=full?head:head+(a-start)*step;
      const outSec=full?tail:Math.min(tail,head+(b-start)*step);
      const adoptedShotId=shot.sourceReplaced?null:(source?.adoptedShotId??source?.id??shot.id);
      uses.push({shot,layer,adoptedShotId,frames:[a,b],inSec,outSec,
        traceable:exact && !shot.sourceReplaced && Number.isFinite(outSec) && outSec>inSec});
    }
  }
  for(const s of (plan.solvedShots??plan.shots??[]).filter(on))take(s,'main',over,main.get(s.id));
  over.forEach((s,i)=>take(s,'cutaway',over.slice(i+1),inserts.get(s.id)));
  return uses.sort((a,b)=>a.frames[0]-b.frames[0]);
}

// 从实际剪辑复算。相同来源重复上片可增加出镜时间，同一帧被多个声拍保护只记一次。
// 声音仅统计核过的声拍窗，不推断其余原声可用，也不据此折抵费用。
export function sourceEvidence(plan,timeline,handoff) {
  const groups=new Map(), hashes=new Map();
  const digest=file=>{
    if (!file || !fs.existsSync(file)) return null;
    if (!hashes.has(file)) hashes.set(file,文件摘要(file).sha256);
    return hashes.get(file);
  };
  const add=(sha,which,range)=>{
    if (!groups.has(sha)) groups.set(sha,{picture:[],hold:[],sound:[]});
    groups.get(sha)[which].push(range);
  };
  const sourceShots=visibleShotUses(plan,timeline).map(({shot:s,frames,adoptedShotId,layer,inSec,outSec,traceable})=>{
    const rawSha256=traceable && digest(s.rawVideoAbs);
    const sha256=digest(s.absVideoPath);
    add(rawSha256 || sha256,'picture',frames);
    const impact=s.impact;
    if (impact?.holdTotal>1 && Number.isSafeInteger(impact.atFrame)) {
      const from=s.startFrame+impact.atFrame;
      const a=Math.max(frames[0],from+1),b=Math.min(frames[1],from+impact.holdTotal);
      if (b>a) add(rawSha256 || sha256,'hold',[a,b]);
    }
    return {id:s.id,frames,adoptedShotId,layer,assetRel:s.assetRel||null,inSec,outSec,sha256,
      ...(rawSha256 ? {rawSha256,rawWindowSec:[inSec,outSec].map(t=>t/(s.timeScale??1)+(s.sourceOffset??0))} : {})};
  });
  for (const beat of handoff?.beats??[]) for (const b of beat.bindings??[]) {
    if (b.channel==='sound' && b.sourceSha256 && b.frames) add(b.sourceSha256,'sound',b.frames);
  }
  const count=ranges=>{
    let total=0,end=0;
    for(const [a,b] of ranges.sort((x,y)=>x[0]-y[0])) {
      total+=Math.max(0,b-Math.max(end,a));
      end=Math.max(end,b);
    }
    return total;
  };
  const sourceUse=[...groups].map(([sha256,v])=>({sha256,fps:plan.fps,pictureFrames:count(v.picture),
    addedHoldFrames:count(v.hold),protectedSoundFrames:count(v.sound)}));
  return {sourceShots,sourceUse};
}

export function resolveLutFilePath(lutRef, projDir = null) {
  if (!lutRef || typeof lutRef !== 'string') return null;
  const trimmed = lutRef.trim();
  if (!trimmed) return null;
  const cand = projDir ? path.resolve(projDir, trimmed) : path.resolve(trimmed);
  if (fs.existsSync(cand)) return cand;
  const repoCand = path.resolve(REPO_ROOT, trimmed);
  if (fs.existsSync(repoCand)) return repoCand;
  return cand;
}

export function resolveReverbSpec(reverbInput, projDir = null) {
  if (!reverbInput) return null;
  const rawObj = typeof reverbInput === 'string'
    ? { ir: reverbInput }
    : (typeof reverbInput === 'object' ? reverbInput : null);
  if (!rawObj) return null;
  const rawIr = rawObj.ir || rawObj.space || rawObj.preset || rawObj.name || '';
  if (!rawIr || typeof rawIr !== 'string') return null;
  const cand = projDir ? path.resolve(projDir, rawIr) : path.resolve(rawIr);
  const irPath = fs.existsSync(cand) ? cand : path.resolve(REPO_ROOT, rawIr);
  if (!irPath || !fs.existsSync(irPath)) return null;
  const wetRaw = rawObj.wet !== undefined
    ? Number(rawObj.wet)
    : (rawObj.wetMix !== undefined ? Number(rawObj.wetMix) : 2.2);
  const wetMix = rawObj.afirScale
    ? clamp(finiteOr(wetRaw, 2.2) / 10, 0, 1.0)
    : (wetRaw > 1.0 ? clamp(finiteOr(wetRaw, 2.2) / 10, 0, 1.0) : clamp(finiteOr(wetRaw, 0.22), 0, 1.0));
  const dryRaw = rawObj.dry !== undefined ? Number(rawObj.dry) : 1.0;
  const dryMix = dryRaw > 1.0 ? clamp(finiteOr(dryRaw, 10) / 10, 0, 1.0) : clamp(finiteOr(dryRaw, 1.0), 0, 1.0);
  const wetGain = Number((wetMix * 10).toFixed(2));
  const dryGain = Number((dryMix * 10).toFixed(2));
  return { space: path.basename(irPath, path.extname(irPath)), irPath, dryGain, wetGain, dryMix, wetMix };
}

export function snapshotRenderEffects(projDir, plan) {
  const shots = plan.solvedShots ?? [];
  const fingerprint = paths => Object.fromEntries([...new Set(paths.filter(Boolean))].sort()
    .filter(file => fs.existsSync(file) && fs.statSync(file).isFile())
    .map(file => [path.relative(projDir, file).replaceAll('\\', '/'), 文件摘要(file).sha256]));
  return {
    luts: fingerprint([...shots, ...(plan.solvedCutaways ?? [])].map(shot => resolveLutFilePath(shot.grade?.lut, projDir))),
    irs: fingerprint([
      ...shots.map(shot => shot.audioReverb),
      ...(plan.audioEvents ?? []).map(event => event.reverb),
      ...(plan.nativeAudioEvents ?? []).map(event => event.reverb),
    ].map(reverb => resolveReverbSpec(reverb, projDir)?.irPath)),
  };
}

/**
 * 合并全集后调色（timeline.postGrade）与单镜调色（shot.grade）。
 * 若单镜设 ignorePostGrade: true 则仅保留单镜项。
 */
export function mergeShotGrade(postGrade, shotGrade) {
  const pg = postGrade && typeof postGrade === 'object' ? postGrade : null;
  const sg = shotGrade && typeof shotGrade === 'object' ? shotGrade : null;
  if (!pg && !sg) return null;
  const merged = sg?.ignorePostGrade ? { ...sg } : { ...(pg || {}), ...(sg || {}) };
  delete merged.ignorePostGrade;
  const hasAny = ['brightness', 'contrast', 'saturation', 'gamma', 'temp', 'tint', 'lut', 'grain', 'deband']
    .some(k => merged[k] !== undefined && merged[k] !== null && merged[k] !== '' && merged[k] !== false);
  return hasAny ? merged : null;
}

/**
 * 基于前后镜头 YAVG/UAVG/VAVG 统计自动计算安全的单镜追色参数（限幅保护，绝不破坏人脸肤色）。
 */
export function computeAutoColorMatchGrade(refStats, curStats, { strength = 0.65 } = {}) {
  if (!refStats || !curStats) return null;
  const s = clamp(finiteOr(strength, 0.65), 0.1, 1.0);
  const dy = (Number(refStats.y) - Number(curStats.y)) / 255;
  const du = (Number(refStats.u) - Number(curStats.u)) / 128;
  const dv = (Number(refStats.v) - Number(curStats.v)) / 128;
  if (!Number.isFinite(dy) || !Number.isFinite(du) || !Number.isFinite(dv)) return null;
  const brightness = Number(clamp(dy * s * 0.75, -0.14, 0.14).toFixed(4));
  // V 偏高偏红暖、U 偏高偏蓝冷 -> temp 正值加红减蓝
  const temp = Number(clamp((dv - du) * 0.5 * s, -0.18, 0.18).toFixed(4));
  const tint = Number(clamp(-(du + dv) * 0.25 * s, -0.12, 0.12).toFixed(4));
  if (Math.abs(brightness) < 0.005 && Math.abs(temp) < 0.005 && Math.abs(tint) < 0.005) return null;
  return { brightness, temp, tint };
}

/**
 * 规范化转场声明（shot.transitionIn）。
 * 返回 null 或 `{ rawType, xfadeType, durationSec }`。
 */
export function normalizeTransitionSpec(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawType = String(raw.type || 'dissolve').trim().toLowerCase();
  const xfadeType = ALLOWED_XFADE_TRANSITIONS[rawType] || 'fade';
  const durationSec = clamp(finiteOr(raw.duration ?? raw.durationSec, 0), 0, 3.0);
  if (!(durationSec > 0)) return null;
  return { rawType, xfadeType, durationSec };
}

/**
 * 规范化终结打击顿帧/剪影/微震声明（shot.impact）。
 * 支持 none / bw_silhouette / white / red（动漫红黑冲击帧），单镜保持严格帧数不变（不破坏下游音画同步）。
 */
export function normalizeImpactSpec(raw, { fps = 24, durationFrames = 0 } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (!(durationFrames >= 4)) return null;
  const atSec = finiteOr(raw.atSec ?? raw.at, NaN);
  if (!Number.isFinite(atSec) || atSec < 0) return null;
  const atFrame = clamp(Math.round(atSec * fps), 1, Math.max(1, durationFrames - 2));
  const rawMode = String(raw.flashMode ?? raw.flash ?? 'bw_silhouette').trim().toLowerCase();
  const flashMode = (rawMode === 'red' || rawMode === 'red_flash')
    ? 'red'
    : ((rawMode === 'white' || rawMode === 'none') ? rawMode : 'bw_silhouette');
  const freezeFrames = clamp(Math.round(finiteOr(raw.freezeFrames, 3)), 0, 6);
  const flashFrames = flashMode === 'none'
    ? 0
    : clamp(Math.round(finiteOr(raw.flashFrames, 1)), 1, 2);
  const shakePx = clamp(Math.round(finiteOr(raw.shakePx, 0)), 0, 32);
  const shakeFrames = shakePx > 0 ? clamp(Math.round(finiteOr(raw.shakeFrames, 5)), 1, 10) : 0;
  const lumaThreshold = clamp(Math.round(finiteOr(raw.lumaThreshold, 120)), 40, 220);
  const chromaSplitPx = clamp(Math.round(finiteOr(raw.chromaSplitPx, 0)), 0, 12);
  const windupDuration = finiteOr(raw.windup?.durationSec, 0);
  const windupSpeed = finiteOr(raw.windup?.speed, 1);
  const holdTotal = Math.min(Math.max(freezeFrames, flashFrames), Math.max(0, durationFrames - atFrame - 1));
  if (holdTotal <= 0 && shakeFrames <= 0) return null;
  return {
    atSec: Number((atFrame / fps).toFixed(6)),
    atFrame,
    freezeFrames,
    flashMode,
    flashFrames: Math.min(flashFrames, holdTotal),
    holdTotal,
    shakePx,
    shakeFrames,
    lumaThreshold,
    chromaSplitPx,
    speedLines: raw.speedLines === true,
    ...(windupDuration > 0 && windupSpeed > 1 ? { windup: { durationSec: windupDuration, speed: Math.min(3, windupSpeed) } } : {}),
  };
}

/**
 * 构造 16:9 -> 9:16 竖屏智能构图跟踪滤镜（Auto-Reframe）：
 * 支持 `cropTrack: [{ t, cx, cy }]`（归一化 0..1 主体坐标）平滑分段线性跟踪，满屏零黑边零拉伸。
 */
export function buildReframeFilters(reframe, { width, height, fps = 24, durationFrames = 0 } = {}) {
  if (!reframe || typeof reframe !== 'object') return [];
  const rawTrack = Array.isArray(reframe.cropTrack) && reframe.cropTrack.length
    ? reframe.cropTrack
    : [{ t: 0, cx: finiteOr(reframe.cx, 0.5), cy: finiteOr(reframe.cy, 0.5) }];
  const points = rawTrack
    .map(p => ({
      t: Math.max(0, finiteOr(p.t ?? p.at, 0)),
      cx: clamp(finiteOr(p.cx ?? p.x, 0.5), 0, 1),
      cy: clamp(finiteOr(p.cy ?? p.y, 0.5), 0, 1),
    }))
    .sort((a, b) => a.t - b.t);

  const buildPiecewiseExpr = (key) => {
    if (points.length === 1) return points[0][key].toFixed(4);
    let expr = points[points.length - 1][key].toFixed(4);
    for (let i = points.length - 2; i >= 0; i--) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const dt = Math.max(1 / Math.max(1, fps), p1.t - p0.t);
      const v0 = p0[key];
      const dv = p1[key] - p0[key];
      const seg = Math.abs(dv) < 1e-5
        ? v0.toFixed(4)
        : `(${v0.toFixed(4)}+(${dv.toFixed(4)})*clip((t-${p0.t.toFixed(4)})/${dt.toFixed(4)},0,1))`;
      expr = `if(lt(t,${p1.t.toFixed(4)}),${seg},${expr})`;
    }
    return expr;
  };

  const cxExpr = buildPiecewiseExpr('cx');
  const cyExpr = buildPiecewiseExpr('cy');
  const xExpr = `clip(round(iw*(${cxExpr})-ow/2),0,iw-ow)`;
  const yExpr = `clip(round(ih*(${cyExpr})-oh/2),0,ih-oh)`;
  const extraZoom = clamp(finiteOr(reframe.zoom, 1.0), 1.0, 1.5);
  const scaleW = Math.round(width * extraZoom / 2) * 2;
  const scaleH = Math.round(height * extraZoom / 2) * 2;
  return [
    `scale=${scaleW}:${scaleH}:flags=lanczos:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv`,
    'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos',
    `crop=w=${width}:h=${height}:x='${xExpr}':y='${yExpr}':exact=1`,
    'setsar=1',
  ];
}

/**
 * 构造单镜静态/微推构图滤镜片段（零黑边，支持 ease_in_out 缓动与双点摇移，严格输出 width×height）。
 */
export function buildTransformFilters(transform, { width, height, durationFrames }) {
  if (!transform || typeof transform !== 'object') return [];
  const zStatic = finiteOr(transform.zoom, NaN);
  const zFrom = clamp(finiteOr(transform.zoomFrom, Number.isFinite(zStatic) ? zStatic : 1.0), 1.0, 1.5);
  const zTo = clamp(finiteOr(transform.zoomTo, Number.isFinite(zStatic) ? zStatic : zFrom), 1.0, 1.5);
  const panBaseX = clamp(finiteOr(transform.panX, 0), -0.5, 0.5);
  const panBaseY = clamp(finiteOr(transform.panY, 0), -0.5, 0.5);
  const panFromX = clamp(finiteOr(transform.panFromX, panBaseX), -0.5, 0.5);
  const panToX = clamp(finiteOr(transform.panToX, panBaseX), -0.5, 0.5);
  const panFromY = clamp(finiteOr(transform.panFromY, panBaseY), -0.5, 0.5);
  const panToY = clamp(finiteOr(transform.panToY, panBaseY), -0.5, 0.5);
  const isIdentity = (
    Math.abs(zFrom - 1.0) < 1e-4
    && Math.abs(zTo - 1.0) < 1e-4
    && Math.abs(panFromX) < 1e-4
    && Math.abs(panToX) < 1e-4
    && Math.abs(panFromY) < 1e-4
    && Math.abs(panToY) < 1e-4
  );
  if (isIdentity) return [];

  const isDynamic = (
    Math.abs(zTo - zFrom) >= 0.002
    || Math.abs(panToX - panFromX) >= 0.002
    || Math.abs(panToY - panFromY) >= 0.002
  ) && durationFrames > 1;
  if (!isDynamic) {
    const z = zFrom;
    const cropW = Math.max(2, Math.floor((width / z) / 2) * 2);
    const cropH = Math.max(2, Math.floor((height / z) / 2) * 2);
    const offX = clamp(Math.round((width - cropW) * (0.5 + panFromX)), 0, Math.max(0, width - cropW));
    const offY = clamp(Math.round((height - cropH) * (0.5 + panFromY)), 0, Math.max(0, height - cropH));
    return [
      `crop=${cropW}:${cropH}:${offX}:${offY}`,
      `scale=${width}:${height}:flags=lanczos`,
      'setsar=1',
    ];
  }

  const denom = Math.max(1, durationFrames - 1);
  const easing = String(transform.easing || 'linear').trim().toLowerCase();
  const progExpr = (easing === 'ease_in_out' || easing === 'smooth' || easing === 'cosine')
    ? `(0.5*(1-cos(PI*min(1\\,n/${denom}))))`
    : `min(1\\,n/${denom})`;
  const zExpr = `(${zFrom.toFixed(4)}+(${(zTo - zFrom).toFixed(4)})*${progExpr})`;
  const pxExpr = `(${(0.5 + panFromX).toFixed(4)}+(${(panToX - panFromX).toFixed(4)})*${progExpr})`;
  const pyExpr = `(${(0.5 + panFromY).toFixed(4)}+(${(panToY - panFromY).toFixed(4)})*${progExpr})`;
  const wExpr = `max(${width}\\,trunc(${width}*${zExpr}/2)*2)`;
  const hExpr = `max(${height}\\,trunc(${height}*${zExpr}/2)*2)`;
  const xExpr = `max(0\\,min(iw-${width}\\,round((iw-${width})*${pxExpr})))`;
  const yExpr = `max(0\\,min(ih-${height}\\,round((ih-${height})*${pyExpr})))`;
  return [
    `scale=w='${wExpr}':h='${hExpr}':eval=frame:flags=bicubic`,
    `crop=${width}:${height}:x='${xExpr}':y='${yExpr}':exact=1`,
    'setsar=1',
  ];
}

/**
 * 构造单镜调色与有机微颗粒滤镜（遵循 eq -> colorbalance -> lut3d -> noise 色彩管线顺序）。
 */
export function buildGradeFilters(grade, { projDir } = {}) {
  if (!grade || typeof grade !== 'object') return [];
  const filters = [];

  const brightness = clamp(finiteOr(grade.brightness, 0), -0.35, 0.35);
  const contrast = clamp(finiteOr(grade.contrast, 1), 0.5, 1.8);
  const saturation = clamp(finiteOr(grade.saturation, 1), 0, 2.0);
  const gamma = clamp(finiteOr(grade.gamma, 1), 0.5, 2.0);
  if (
    Math.abs(brightness) > 1e-4
    || Math.abs(contrast - 1) > 1e-4
    || Math.abs(saturation - 1) > 1e-4
    || Math.abs(gamma - 1) > 1e-4
  ) {
    filters.push(
      `eq=brightness=${brightness.toFixed(4)}:contrast=${contrast.toFixed(4)}:saturation=${saturation.toFixed(4)}:gamma=${gamma.toFixed(4)}`
    );
  }

  const temp = clamp(finiteOr(grade.temp, 0), -0.35, 0.35);
  const tint = clamp(finiteOr(grade.tint, 0), -0.35, 0.35);
  if (Math.abs(temp) > 1e-4 || Math.abs(tint) > 1e-4) {
    const rm = clamp(temp, -1, 1);
    const bm = clamp(-temp, -1, 1);
    const rh = clamp(temp * 0.6, -1, 1);
    const bh = clamp(-temp * 0.6, -1, 1);
    const gm = clamp(-tint, -1, 1);
    filters.push(
      `colorbalance=rm=${rm.toFixed(4)}:gm=${gm.toFixed(4)}:bm=${bm.toFixed(4)}:rh=${rh.toFixed(4)}:bh=${bh.toFixed(4)}`
    );
  }

  if (grade.lut && typeof grade.lut === 'string') {
    const lutAbs = resolveLutFilePath(grade.lut, projDir);
    if (!lutAbs || !fs.existsSync(lutAbs)) {
      throw new Error(`找不到指定的 LUT 文件 (grade.lut): ${lutAbs || grade.lut}`);
    }
    filters.push(`lut3d=file=${escapeFfmpegFilterPath(lutAbs)}`);
  }

  if (grade.deband) {
    const strength = typeof grade.deband === 'object' ? clamp(finiteOr(grade.deband.strength, 1.2), 0.51, 8) : 1.2;
    const radius = typeof grade.deband === 'object' ? clamp(Math.round(finiteOr(grade.deband.radius, 16)), 4, 32) : 16;
    filters.push(`gradfun=strength=${strength.toFixed(2)}:radius=${radius}`);
  }

  const grain = clamp(finiteOr(grade.grain, 0), 0, 12);
  if (grain > 0.05) {
    filters.push(`noise=alls=${Math.round(grain)}:allf=t+u`);
  }

  return filters;
}

/**
 * 构造单镜渲染滤镜（无 impact 时返回 `-vf` 字符串；有 impact 时返回精确帧数 `-filter_complex` 与输出标签）。
 */
function buildNativeImpactFilterPlan({ shot, preSteps, tailSteps, fps, width, height }) {
  const plan = shot.impactFramePlan;
  const { impact } = shot;
  const filters = [];
  const nodes = plan.cuts.map(cut => `[cut_${cut.role}]`);
  const split = nodes.length > 1 ? `,split=${nodes.length}${nodes.join('')}` : nodes[0];
  filters.push(`[0:v]${preSteps.join(',')},format=yuv420p${split}`);
  const refs = [];
  const time = `setpts=N/(${fps}*TB)`;
  const trim = (start, end) => `trim=start_frame=${start}:end_frame=${end}`;
  const repeat = count => count > 1 ? `,loop=loop=${count - 1}:size=1:start=0` : '';
  const add = (name, filter) => {
    refs.push(`[${name}]`);
    filters.push(`${filter}[${name}]`);
  };

  for (const [index, cut] of plan.cuts.entries()) {
    const node = nodes[index];
    const trimmed = `${node}${trim(cut.first, cut.end)}`;
    if (cut.role === 'hold') {
      const flash = plan.flashAssetRel ? Math.min(impact.flashFrames, cut.outputFrames) : 0;
      const hold = cut.outputFrames - flash;
      if (flash > 0) {
        add('flash_out', `[1:v]fps=${fps},scale=${width}:${height}:out_color_matrix=bt709:out_range=tv,format=yuv420p${repeat(flash)},${time}`);
      }
      if (hold > 0) add('hold_out', `${trimmed}${repeat(hold)},${time}`);
      else filters.push(`${node}nullsink`);
    } else if (cut.role === 'windup') {
      const sourceFrames = cut.end - cut.first;
      const frames = Array.from({ length: cut.outputFrames }, (_, frame) => Math.floor(frame * sourceFrames / cut.outputFrames));
      const include = frames.map(frame => `eq(n,${frame})`).join('+');
      add('windup_out', `${trimmed},select='${include}',${time}`);
    } else if (cut.role === 'post' && plan.shakeFrames > 0) {
      const shakeEnd = cut.first + plan.shakeFrames;
      if (shakeEnd < cut.end) filters.push(`${node}split=2[shake_raw][rest_raw]`);
      const shakeNode = shakeEnd < cut.end ? '[shake_raw]' : node;
      const scale = 1 + (impact.shakePx * 2 + 8) / Math.min(width, height);
      const osW = Math.ceil(width * scale / 2) * 2;
      const osH = Math.ceil(height * scale / 2) * 2;
      const offsets = Array.from({ length: plan.shakeFrames }, (_, frame) => impactShakeOffset(frame, plan.shakeFrames, impact.shakePx));
      const shift = (axis, center) => offsets.reduceRight((expr, offset, frame) => `if(eq(n,${frame}),${center - offset[axis]},${expr})`, String(center));
      const px = shift(0, (osW - width) / 2);
      const py = shift(1, (osH - height) / 2);
      add('shake_out', `${shakeNode}${trim(cut.first, shakeEnd)},${time},scale=${osW}:${osH}:flags=bicubic,crop=${width}:${height}:x='${px}':y='${py}':exact=1,setsar=1`);
      if (shakeEnd < cut.end) add('rest_out', `[rest_raw]${trim(shakeEnd, cut.end)},${time}`);
    } else {
      add(`${cut.role}_out`, `${trimmed},${time}`);
    }
  }
  const concat = refs.length === 1 ? refs[0] : `${refs.join('')}concat=n=${refs.length}:v=1:a=0,`;
  filters.push(`${concat}${tailSteps.join(',')}[vshot]`);
  return { useFilterComplex: true, filterComplex: filters.join(';'), outLabel: '[vshot]', impact };
}

export function buildShotSegmentFilterPlan({
  shot,
  fps,
  width,
  height,
  durationFrames,
  projDir,
}) {
  const preSteps = [];
  if (typeof shot.colorConvertFilter === 'string' && shot.colorConvertFilter.trim()) {
    preSteps.push(shot.colorConvertFilter.trim());
  }
  if (shot.nativeReverse) {
    const sourceDuration = (shot.clipOut - shot.clipIn).toFixed(6);
    // 输入多读一帧供重采样。反放前剔除裁出点之后的安全余量。
    preSteps.push(`trim=end=${sourceDuration}`, 'reverse', 'setpts=PTS-STARTPTS');
  }
  if (Math.abs(Number(shot.speed ?? 1) - 1) > 0.001) {
    preSteps.push(`setpts=PTS/${shot.speed}`);
  }
  preSteps.push(`fps=${fps}`);
  const fitMode = String(shot.fitMode || 'contain').toLowerCase();
  if (shot.reframe) {
    preSteps.push(...buildReframeFilters(shot.reframe, { width, height, fps, durationFrames }));
  } else if (fitMode === 'cover') {
    preSteps.push(`scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv`);
    preSteps.push(`crop=${width}:${height}:(iw-${width})/2:(ih-${height})/2`);
    preSteps.push('setsar=1');
  } else {
    preSteps.push(`scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv`);
    preSteps.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`);
    preSteps.push('setsar=1');
  }
  preSteps.push(...buildTransformFilters(shot.transform, { width, height, durationFrames }));
  preSteps.push(...buildGradeFilters(shot.grade, { projDir }));

  const fadeInSec = shot.nativeFade?.[0] ?? clamp(finiteOr(shot.fadeIn, 0), 0, Math.max(0, (durationFrames / fps) * 0.45));
  const fadeOutSec = shot.nativeFade?.[1] ?? clamp(finiteOr(shot.fadeOut, 0), 0, Math.max(0, (durationFrames / fps) * 0.45));
  const tailSteps = [];
  if (fadeInSec > 0.01) {
    tailSteps.push(`fade=t=in:st=0:d=${fadeInSec.toFixed(4)}`);
  }
  if (fadeOutSec > 0.01) {
    const outStart = Math.max(0, (durationFrames / fps) - fadeOutSec);
    tailSteps.push(`fade=t=out:st=${outStart.toFixed(4)}:d=${fadeOutSec.toFixed(4)}`);
  }
  tailSteps.push('format=yuv420p');
  tailSteps.push('setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709');

  if (shot.impactFramePlan) return buildNativeImpactFilterPlan({ shot, preSteps, tailSteps, fps, width, height });

  const impact = normalizeImpactSpec(shot.impact, { fps, durationFrames });
  if (!impact) {
    return {
      useFilterComplex: false,
      vf: [...preSteps, ...tailSteps].join(','),
      outLabel: null,
      impact: null,
    };
  }

  // 分段帧精确构造打击顿帧 / 纯黑白硬剪影 / 白闪 / 单次衰减微震（零帧漂移、零黑边，且绝不吃掉命中后紧随的击飞/反冲帧）
  const { atFrame, holdTotal, flashMode, flashFrames, shakePx, shakeFrames, lumaThreshold = 120, chromaSplitPx = 0 } = impact;
  const freezeRest = Math.max(0, holdTotal - flashFrames);
  const postBudget = Math.max(0, durationFrames - atFrame - holdTotal);
  const resumeStart = holdTotal > 0 ? Math.min(durationFrames, atFrame + 1) : atFrame;
  const resumeEndCap = Math.min(durationFrames, resumeStart + postBudget);
  const effPostBudget = Math.max(0, resumeEndCap - resumeStart);
  const effShakeFrames = Math.min(shakeFrames, effPostBudget);
  const restStart = resumeStart + effShakeFrames;
  const hasRest = restStart < resumeEndCap;

  const branches = [];
  const concatRefs = [];
  const fg = [];

  if (atFrame > 0) branches.push('pre');
  if (holdTotal > 0) branches.push('hold');
  if (effShakeFrames > 0) branches.push('shake');
  if (hasRest) branches.push('rest');

  fg.push(
    `[0:v]${preSteps.join(',')},format=yuv420p,tpad=stop_mode=clone:stop_duration=2,trim=start_frame=0:end_frame=${durationFrames},setpts=PTS-STARTPTS,split=${branches.length}${branches.map(b => `[${b}_s]`).join('')}`
  );

  if (atFrame > 0) {
    fg.push(`[pre_s]trim=start_frame=0:end_frame=${atFrame},setpts=PTS-STARTPTS[pre_o]`);
    concatRefs.push('[pre_o]');
  }

  if (holdTotal > 0) {
    const loopExpr = holdTotal > 1 ? `,loop=loop=${holdTotal - 1}:size=1:start=0` : '';
    const silFilter = `lutyuv=y='if(gt(val,${lumaThreshold}),235,16)':u=128:v=128`;
    const redFilter = `lutyuv=y='if(gt(val,${lumaThreshold}),105,16)':u='if(gt(val,${lumaThreshold}),96,128)':v='if(gt(val,${lumaThreshold}),228,128)'`;
    const flFilter = flashMode === 'bw_silhouette'
      ? silFilter
      : (flashMode === 'red' ? redFilter : 'lutyuv=y=235:u=128:v=128');
    if (flashFrames > 0 && freezeRest > 0) {
      fg.push(`[hold_s]trim=start_frame=${atFrame}:end_frame=${atFrame + 1},setpts=PTS-STARTPTS${loopExpr},setpts=N/(${fps}*TB),split=2[fl_s][fr_s]`);
      fg.push(`[fl_s]trim=start_frame=0:end_frame=${flashFrames},setpts=PTS-STARTPTS,${flFilter}[fl_o]`);
      fg.push(`[fr_s]trim=start_frame=${flashFrames}:end_frame=${holdTotal},setpts=PTS-STARTPTS[fr_o]`);
      concatRefs.push('[fl_o]', '[fr_o]');
    } else if (flashFrames > 0) {
      fg.push(`[hold_s]trim=start_frame=${atFrame}:end_frame=${atFrame + 1},setpts=PTS-STARTPTS${loopExpr},setpts=N/(${fps}*TB),${flFilter}[fl_o]`);
      concatRefs.push('[fl_o]');
    } else {
      fg.push(`[hold_s]trim=start_frame=${atFrame}:end_frame=${atFrame + 1},setpts=PTS-STARTPTS${loopExpr},setpts=N/(${fps}*TB)[fr_o]`);
      concatRefs.push('[fr_o]');
    }
  }

  if (effShakeFrames > 0) {
    const pad = Math.ceil(shakePx / 2) * 2 + 4;
    const osW = width + pad * 2;
    const osH = height + pad * 2;
    const ampY = Math.max(1, Math.round(shakePx * 0.7));
    const xExpr = `${pad}+round(${shakePx}*exp(-2.8*n/${effShakeFrames})*cos(n*2.4))`;
    const yExpr = `${pad}+round(${ampY}*exp(-2.8*n/${effShakeFrames})*sin(n*3.1))`;
    const chromaStep = chromaSplitPx > 0
      ? `,format=rgba,rgbashift=rh=${chromaSplitPx}:bh=-${chromaSplitPx},format=yuv420p`
      : '';
    fg.push(
      `[shake_s]trim=start_frame=${resumeStart}:end_frame=${restStart},setpts=PTS-STARTPTS,scale=${osW}:${osH}:flags=bicubic,crop=${width}:${height}:x='${xExpr}':y='${yExpr}':exact=1,setsar=1${chromaStep}[shake_o]`
    );
    concatRefs.push('[shake_o]');
  }

  if (hasRest) {
    fg.push(`[rest_s]trim=start_frame=${restStart}:end_frame=${resumeEndCap},setpts=PTS-STARTPTS[rest_o]`);
    concatRefs.push('[rest_o]');
  }

  if (concatRefs.length === 1) {
    fg.push(`${concatRefs[0]}${tailSteps.join(',')}[vshot]`);
  } else {
    fg.push(`${concatRefs.join('')}concat=n=${concatRefs.length}:v=1:a=0,${tailSteps.join(',')}[vshot]`);
  }

  return {
    useFilterComplex: true,
    filterComplex: fg.join(';'),
    outLabel: '[vshot]',
    impact,
  };
}

/**
 * 为连续带 transitionIn 的镜头链构造精确时间基对齐的 FFmpeg `xfade` 滤镜图。
 */
export function buildXfadeRunFilterGraph(runShots, { fps }) {
  const filters = [];
  const tbDen = Math.max(1000, Math.round(fps * 1000));
  const runStartFrame = runShots[0].startFrame;

  for (let i = 0; i < runShots.length; i++) {
    filters.push(`[${i}:v]fps=${fps},settb=1/${tbDen},setpts=PTS-STARTPTS,format=yuv420p[xv${i}]`);
  }

  let prevLabel = 'xv0';
  for (let i = 1; i < runShots.length; i++) {
    const s = runShots[i];
    const trans = s.transitionIn || { xfadeType: 'fade', overlapFrames: Math.round(0.5 * fps) };
    const offsetSec = Math.max(0, (s.startFrame - runStartFrame) / fps);
    const durSec = Math.max(1 / fps, (trans.overlapFrames || 1) / fps);
    const outLabel = i === runShots.length - 1 ? 'vrun' : `xf${i}`;
    filters.push(
      `[${prevLabel}][xv${i}]xfade=transition=${trans.xfadeType || 'fade'}:duration=${durSec.toFixed(6)}:offset=${offsetSec.toFixed(6)}[${outLabel}]`
    );
    prevLabel = outLabel;
  }

  filters.push(`[${prevLabel}]format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709[vfinal]`);
  return filters.join(';');
}

export function buildAtempoChain(rawSpeed) {
  let rem = clamp(Number(rawSpeed) || 1, 0.125, 8.0);
  const chain = [];
  while (rem < 0.5 - 1e-6) {
    chain.push('atempo=0.5000');
    rem /= 0.5;
  }
  while (rem > 2.0 + 1e-6) {
    chain.push('atempo=2.0000');
    rem /= 2.0;
  }
  if (Math.abs(rem - 1) > 0.001 || chain.length === 0) {
    chain.push(`atempo=${clamp(rem, 0.5, 2.0).toFixed(4)}`);
  }
  return chain;
}

/**
 * 构造无咔哒爆音的平滑音量挖槽滤镜（用于 replaceWindows 40ms 淡入淡出与重击前 0.2-0.4s BGM 抽静）。
 */
export function buildSmoothNotchFilter({
  start,
  end,
  fadeOutMs = 40,
  fadeInMs = 40,
  floorVolume = 0,
}) {
  const ws = Math.max(0, finiteOr(start, 0));
  const we = Math.max(ws, finiteOr(end, ws));
  const span = we - ws;
  if (!(span > 1e-4)) return null;
  const floor = clamp(finiteOr(floorVolume, 0), 0, 0.99);
  const fOut = Math.max(0.005, finiteOr(fadeOutMs, 40) / 1000);
  const fIn = Math.max(0.005, finiteOr(fadeInMs, 40) / 1000);
  // 淡出落在 [ws-fOut, ws]（ws<fOut 时在 [0, min(we,fOut)] 快速收敛），淡入落在 [we, we+fIn]，确保 [ws, we] 主窗完全处于底噪位零叠字；
  // 前置 asetnsamples=n=64:p=0 将 amix 1024 采样大包切细为 1.33ms 微包，彻底消除 eval=frame 21.3ms 阶跃引发的 -28dBFS 高频咔哒爆音
  const outStart = Math.max(0, ws - fOut);
  const outEnd = ws >= fOut ? ws : Math.min(we, fOut);
  const outDur = Math.max(0.004, outEnd - outStart);
  const inStart = we;
  const inEnd = we + fIn;
  const inDur = Math.max(0.004, inEnd - inStart);
  const rampAmp = (1 - floor).toFixed(4);
  const flStr = floor.toFixed(4);
  const expr = `if(between(t,${outEnd.toFixed(4)},${inStart.toFixed(4)}),${flStr},if(between(t,${outStart.toFixed(4)},${outEnd.toFixed(4)}),${flStr}+${rampAmp}*clip((${outEnd.toFixed(4)}-t)/${outDur.toFixed(4)},0,1),if(between(t,${inStart.toFixed(4)},${inEnd.toFixed(4)}),${flStr}+${rampAmp}*clip((t-${inStart.toFixed(4)})/${inDur.toFixed(4)},0,1),1)))`;
  return `asetnsamples=n=64:p=0,volume='${expr}':eval=frame`;
}

/**
 * 构造单条音频事件滤镜链（含链式变速、防爆音微淡入淡出、显式淡入淡出、预设滤波、空间卷积混响、声像与延迟）。
 */
export function buildAudioEventFilterChain(ev, inputIdx, outLabel, { projDir = null } = {}) {
  const parts = [];
  const evSpeed = Number(ev.speed ?? 1) || 1;
  if (ev.nativeReverse) parts.push('areverse');
  if (Math.abs(evSpeed - 1) > 0.001) {
    parts.push(...buildAtempoChain(evSpeed));
  }
  parts.push('aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', 'asetpts=PTS-STARTPTS');

  const presetName = typeof ev.preset === 'string' ? ev.preset.trim().toLowerCase() : '';
  if (presetName && AUDIO_PRESETS[presetName]) {
    parts.push(AUDIO_PRESETS[presetName]);
  }
  if (typeof ev.af === 'string' && ev.af.trim()) {
    parts.push(ev.af.trim());
  }
  if (ev.pan !== undefined && ev.pan !== null && Number.isFinite(Number(ev.pan))) {
    const panVal = clamp(Number(ev.pan), -1, 1);
    if (Math.abs(panVal) > 1e-4) {
      parts.push(`stereotools=balance_out=${panVal.toFixed(3)}`);
    }
  }

  const vol = finiteOr(ev.volume, 1);
  parts.push(`volume=${vol.toFixed(4)}`);

  const effDur = finiteOr(ev.duration, Math.max(0, finiteOr(ev.out, 0) - finiteOr(ev.in, 0)) / evSpeed);
  const hasExplicitIn = ev.fadeIn !== undefined && ev.fadeIn !== null && Number.isFinite(Number(ev.fadeIn));
  const hasExplicitOut = ev.fadeOut !== undefined && ev.fadeOut !== null && Number.isFinite(Number(ev.fadeOut));
  const explicitIn = hasExplicitIn ? Math.max(0, Number(ev.fadeIn)) : 0;
  const explicitOut = hasExplicitOut ? Math.max(0, Number(ev.fadeOut)) : 0;
  const antiClickSec = ev.antiClick === false
    ? 0
    : clamp(finiteOr(ev.antiClickMs, 12) / 1000, 0, 0.05);
  const nativeGain = buildNativeGainFilter({ duration: effDur, fade: ev.nativeFade, volume: ev.nativeVolume });
  if (nativeGain) parts.push(nativeGain);
  const useFadeIn = ev.nativeFade ? 0 : hasExplicitIn
    ? Math.min(explicitIn, effDur * 0.45)
    : (effDur >= 0.08 ? antiClickSec : 0);
  const useFadeOut = ev.nativeFade ? 0 : hasExplicitOut
    ? Math.min(explicitOut, effDur * 0.45)
    : (effDur >= 0.08 ? antiClickSec : 0);

  if (useFadeIn > 0.001) {
    parts.push(`afade=t=in:st=0:d=${useFadeIn.toFixed(4)}:curve=qsin`);
  }
  if (useFadeOut > 0.001 && effDur > useFadeOut + 0.002) {
    const fadeOutStart = Math.max(0, effDur - useFadeOut);
    parts.push(`afade=t=out:st=${fadeOutStart.toFixed(4)}:d=${useFadeOut.toFixed(4)}:curve=qsin`);
  }

  const delayMs = Math.max(0, Math.round(finiteOr(ev.at, 0) * 1000));
  const reverb = resolveReverbSpec(ev.reverb, projDir);
  if (reverb) {
    const dryLbl = `dry_${outLabel}`;
    const wetInLbl = `wetin_${outLabel}`;
    const wetPadLbl = `wetpad_${outLabel}`;
    const irLbl = `ir_${outLabel}`;
    const wetOutLbl = `wet_${outLabel}`;
    const dryMixLbl = `dmix_${outLabel}`;
    const rawWetEff = (reverb.wetMix ?? 0.2) * 0.75;
    // 等功率干湿补偿：防止干声 100% 直加 afir(irnorm=2) 湿声造成单句响度暴涨 +3.1 LU / 峰值暴涨 +5.6 dB
    const compScale = 1 / Math.sqrt(Math.max(1, Math.pow(reverb.dryMix ?? 1.0, 2) + Math.pow(rawWetEff * 2.4, 2)));
    const dryVol = Number(((reverb.dryMix ?? 1.0) * compScale).toFixed(4));
    const wetEff = Number((rawWetEff * compScale).toFixed(4));
    return [
      `[${inputIdx}:a]${parts.join(',')},asplit=2[${dryLbl}][${wetInLbl}]`,
      `amovie=filename=${escapeFfmpegFilterPath(reverb.irPath)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[${irLbl}]`,
      `[${dryLbl}]volume=${dryVol}[${dryMixLbl}]`,
      `[${wetInLbl}]apad=pad_dur=2[${wetPadLbl}]`,
      `[${wetPadLbl}][ir_${outLabel}]afir=dry=1:wet=${wetEff}:irnorm=2[${wetOutLbl}]`,
      `[${dryMixLbl}][${wetOutLbl}]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,adelay=${delayMs}|${delayMs}[${outLabel}]`,
    ].join(';');
  }

  parts.push(`adelay=${delayMs}|${delayMs}`);
  return `[${inputIdx}:a]${parts.join(',')}[${outLabel}]`;
}

// video_embedded 默认含现场环境/风火底噪，仅当显式设 duckTrigger: true 时才参与压低 BGM
const DUCK_TRIGGER_SECTIONS = new Set([
  'track_vo_main',
  'track_vo_system',
  'track_vo_cosmic',
  'track_vo_danmaku',
]);

export function isDuckTriggerEvent(ev) {
  return Boolean(
    ev
    && ev.section !== 'track_bgm'
    && ev.duckTrigger !== false
    && (ev.duckTrigger === true || DUCK_TRIGGER_SECTIONS.has(ev.section)),
  );
}

export const SILENCE_DROP_TRACK_ALIASES = Object.freeze({
  bgm: 'track_bgm',
  music: 'track_bgm',
  track_bgm: 'track_bgm',
  ambience: 'track_ambience',
  amb: 'track_ambience',
  track_amb: 'track_ambience',
  track_ambience: 'track_ambience',
  sfx: 'track_sfx',
  track_sfx: 'track_sfx',
  sfx_ui: 'track_sfx_ui',
  track_sfx_ui: 'track_sfx_ui',
  foley: 'video_embedded',
  embedded: 'video_embedded',
  video_embedded: 'video_embedded',
  vo_main: 'track_vo_main',
  voice: 'track_vo_main',
  track_vo_main: 'track_vo_main',
  vo_system: 'track_vo_system',
  track_vo_system: 'track_vo_system',
  vo_cosmic: 'track_vo_cosmic',
  track_vo_cosmic: 'track_vo_cosmic',
  danmaku: 'track_vo_danmaku',
  danmakuvoices: 'track_vo_danmaku',
  vo_danmaku: 'track_vo_danmaku',
  track_vo_danmaku: 'track_vo_danmaku',
  track_vo_dm: 'track_vo_danmaku',
});

export function resolveSilenceDropTargetSections(tracks) {
  const list = Array.isArray(tracks)
    ? tracks
    : (typeof tracks === 'string' && tracks.trim() ? [tracks] : null);
  if (!list || !list.length) return new Set(['track_bgm']);
  const sections = new Set();
  for (const raw of list) {
    const key = String(raw || '').trim().toLowerCase();
    if (!key) continue;
    if (key === 'all' || key === '*') {
      sections.add('*');
      continue;
    }
    sections.add(SILENCE_DROP_TRACK_ALIASES[key] || key);
  }
  return sections.size ? sections : new Set(['track_bgm']);
}

function parseSilenceDropEntries(silenceDrops = []) {
  if (!Array.isArray(silenceDrops) || !silenceDrops.length) return [];
  const entries = [];
  for (const drop of silenceDrops) {
    if (!drop || typeof drop !== 'object') continue;
    const at = finiteOr(drop.at ?? drop.start, NaN);
    const dur = finiteOr(drop.duration ?? drop.durationSec, NaN);
    const end = Number.isFinite(dur) && dur > 0 ? at + dur : finiteOr(drop.end, NaN);
    if (!Number.isFinite(at) || !Number.isFinite(end) || end <= at) continue;
    const rawFloorDb = drop.floorDb !== undefined ? drop.floorDb : drop.duckDb;
    const floorDb = clamp(finiteOr(rawFloorDb, -42), -80, -3);
    const floorVol = drop.floorVolume !== undefined
      ? clamp(finiteOr(drop.floorVolume, 0.01), 0, 0.8)
      : Math.pow(10, floorDb / 20);
    const fadeOutMs = finiteOr(drop.fadeOutMs, 35);
    const fadeInMs = finiteOr(drop.fadeInMs, 60);
    const filter = buildSmoothNotchFilter({
      start: at,
      end,
      fadeOutMs,
      fadeInMs,
      floorVolume: floorVol,
    });
    if (!filter) continue;
    entries.push({
      start: at,
      end,
      padStart: Math.max(0, at - fadeOutMs / 1000 - 0.02),
      padEnd: end + fadeInMs / 1000 + 0.02,
      sections: resolveSilenceDropTargetSections(drop.tracks),
      filter,
    });
  }
  return entries;
}

function silenceDropAppliesToSection(entry, section) {
  return entry.sections.has('*') || entry.sections.has(section);
}

/**
 * 构造整集混音滤镜图：
 * - 未开 duckBgm 且无 silenceDrops 时保持零额外开销平铺混音；
 * - 开启 `audioMix.duckBgm` 时自动建立 BGM 总线（含 2.8kHz 中频让位槽 + 可选 `splitBand` 分频保低音鼓点）+ 对白触发总线，通过 `sidechaincompress` 广播级自动闪避；
 * - 配置 `audioMix.silenceDrops` 时在重击/反转前自动将指定轨道（默认 `bgm`，可通过 `tracks` 扩展至 `ambience`/`sfx`/`foley` 等，兼容 `floorDb` 与 `duckDb` 别名）抽静 0.2–0.4s，拉出电影级瞬间真空张力。
 */
export function buildMasterAudioFilterGraph(
  activeEvents,
  { totalDuration, audioMix = null, projDir = null, outputTarget = 'master', postGainDb = 0 } = {},
) {
  const filterParts = [];
  const bgmLabels = [];
  const triggerLabels = [];
  const otherNonTriggerLabels = [];
  const allLabels = [];

  const duckRaw = audioMix?.duckBgm;
  const duckEnabled = Boolean(duckRaw);
  const duckCfg = (duckRaw && typeof duckRaw === 'object') ? duckRaw : {};
  const silenceDropEntries = parseSilenceDropEntries(audioMix?.silenceDrops);
  const bgmSilenceDropFilters = silenceDropEntries
    .filter(entry => silenceDropAppliesToSection(entry, 'track_bgm'))
    .map(entry => entry.filter);
  const hasBgmEvent = activeEvents.some(ev => ev.section === 'track_bgm');
  const hasTrigEvent = activeEvents.some(isDuckTriggerEvent);
  const bgmMidCutDb = clamp(finiteOr(duckCfg.bgmMidCutDb, -2.5), -9, 0);
  const busAppliesBgmPocket = duckEnabled && hasBgmEvent && hasTrigEvent && Math.abs(bgmMidCutDb) > 0.05;
  const bgmOnlyNoDuck = outputTarget === 'bgm_only' && (!duckEnabled || !hasTrigEvent);

  for (let i = 0; i < activeEvents.length; i++) {
    const rawEv = activeEvents[i];
    if (bgmOnlyNoDuck && rawEv.section !== 'track_bgm') continue;
    // 开启 duckBgm 且总线已做中频挖槽时，若单条 BGM 亦标 bgm_bed 则避免双重 -2.5dB 叠加
    const ev = (busAppliesBgmPocket && rawEv.section === 'track_bgm' && String(rawEv.preset || '').trim().toLowerCase() === 'bgm_bed')
      ? { ...rawEv, preset: '' }
      : rawEv;
    const idx = i + 1;
    const lbl = `a${idx}`;
    // 对非 BGM 轨（如 ambience / sfx / foley）按时间窗重叠直接挂接匹配的 silenceDrops 挖槽（已位于 adelay 后的全局时间轴 t）
    const evStart = Math.max(0, finiteOr(ev.at, 0));
    const evSpeed = Number(ev.speed ?? 1) || 1;
    const evDur = finiteOr(ev.duration, Math.max(0, finiteOr(ev.out, 0) - finiteOr(ev.in, 0)) / evSpeed);
    const evEnd = evStart + Math.max(0, evDur) + (ev.reverb ? 2.5 : 0.05);
    const nonBgmDropFilters = ev.section !== 'track_bgm'
      ? silenceDropEntries
          .filter(entry => silenceDropAppliesToSection(entry, ev.section) && entry.padEnd > evStart && entry.padStart < evEnd)
          .map(entry => entry.filter)
      : [];
    if (nonBgmDropFilters.length) {
      const preLbl = `${lbl}_pre`;
      filterParts.push(buildAudioEventFilterChain(ev, idx, preLbl, { projDir }));
      filterParts.push(`[${preLbl}]${nonBgmDropFilters.join(',')}[${lbl}]`);
    } else {
      filterParts.push(buildAudioEventFilterChain(ev, idx, lbl, { projDir }));
    }
    allLabels.push(`[${lbl}]`);
    if (ev.section === 'track_bgm') {
      bgmLabels.push(`[${lbl}]`);
    } else if (isDuckTriggerEvent(ev)) {
      triggerLabels.push(`[${lbl}]`);
    } else {
      otherNonTriggerLabels.push(`[${lbl}]`);
    }
  }

  const gainStep = Number.isFinite(Number(postGainDb)) && Math.abs(Number(postGainDb)) > 0.01
    ? `volume=${Number(postGainDb).toFixed(2)}dB,`
    : '';
  // 限幅上限收紧至 0.794 (-2.0 dBTP)，为下游 AAC 192k MDCT 有损编码预留 1.0 dB 采样间真峰回弹余量，确保成片 MP4 严控 <= -1.0 dBTP
  const masterTail = `atrim=0:${totalDuration.toFixed(6)},${gainStep}aresample=192000,alimiter=limit=0.794:attack=3:release=40:level=disabled,aresample=48000`;
  const bgmDropChain = bgmSilenceDropFilters.length ? `,${bgmSilenceDropFilters.join(',')}` : '';

  if (outputTarget === 'bgm_only' && (!duckEnabled || triggerLabels.length === 0)) {
    const onlyBgm = bgmLabels.length > 0 ? bgmLabels : [];
    filterParts.push(
      `[0:a]${onlyBgm.join('')}amix=inputs=${onlyBgm.length + 1}:duration=first:dropout_transition=0:normalize=0${bgmDropChain},${masterTail}[aout]`,
    );
    return filterParts.join(';');
  }

  if ((!duckEnabled || bgmLabels.length === 0 || triggerLabels.length === 0) && (!bgmSilenceDropFilters.length || bgmLabels.length === 0)) {
    filterParts.push(
      `[0:a]${allLabels.join('')}amix=inputs=${allLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`
    );
    return filterParts.join(';');
  }

  // 仅开 silenceDrops 但未开 duckBgm 时，独立建 BGM 总线执行重击前抽静，其余轨道直通混音（无非BGM轨时不拆悬空分支）
  if (!duckEnabled || triggerLabels.length === 0) {
    const nonBgmLabels = [...triggerLabels, ...otherNonTriggerLabels];
    if (nonBgmLabels.length) {
      filterParts.push('[0:a]asplit=2[z_bgm][z_rest]');
      filterParts.push(
        `[z_bgm]${bgmLabels.join('')}amix=inputs=${bgmLabels.length + 1}:duration=first:dropout_transition=0:normalize=0${bgmDropChain}[bgm_dropped]`
      );
      filterParts.push(
        `[z_rest]${nonBgmLabels.join('')}amix=inputs=${nonBgmLabels.length + 1}:duration=first:dropout_transition=0:normalize=0[rest_bus]`
      );
      filterParts.push(
        `[rest_bus][bgm_dropped]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`
      );
    } else {
      filterParts.push(
        `[0:a]${bgmLabels.join('')}amix=inputs=${bgmLabels.length + 1}:duration=first:dropout_transition=0:normalize=0${bgmDropChain},${masterTail}[aout]`
      );
    }
    return filterParts.join(';');
  }

  // 自动闪避拆成：BGM 总线 + 触发人声总线（+ 可选独立非触发总线，如静音底噪/旁白外氛围）
  const needOtherBus = otherNonTriggerLabels.length > 0;
  const splitCount = needOtherBus ? 3 : 2;
  const splitOut = needOtherBus ? '[z_bgm][z_trig][z_oth]' : '[z_bgm][z_trig]';
  filterParts.push(`[0:a]asplit=${splitCount}${splitOut}`);

  const bgmPocket = Math.abs(bgmMidCutDb) > 0.05
    ? `,highpass=f=60,equalizer=f=2800:t=q:w=1.2:g=${bgmMidCutDb.toFixed(2)}`
    : '';
  filterParts.push(
    `[z_bgm]${bgmLabels.join('')}amix=inputs=${bgmLabels.length + 1}:duration=first:dropout_transition=0:normalize=0${bgmPocket}${bgmDropChain}[bgm_bus]`
  );

  filterParts.push(
    `[z_trig]${triggerLabels.join('')}amix=inputs=${triggerLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,asplit=2[trig_mix][trig_sc]`
  );

  const threshold = clamp(finiteOr(duckCfg.threshold, 0.03), 0.002, 0.5);
  const ratio = clamp(finiteOr(duckCfg.ratio, 4.0), 1.5, 16);
  const attackMs = clamp(finiteOr(duckCfg.attackMs, 20), 2, 150);
  const releaseMs = clamp(finiteOr(duckCfg.releaseMs, 320), 60, 1500);
  const scParams = `threshold=${threshold.toFixed(4)}:ratio=${ratio.toFixed(2)}:attack=${attackMs.toFixed(1)}:release=${releaseMs.toFixed(1)}:knee=2.8:link=average:makeup=1`;

  if (duckCfg.splitBand) {
    const splitHz = clamp(Math.round(finiteOr(duckCfg.splitHz, 180)), 80, 400);
    // 全程 fltp 立体声 1 阶全通互补高低频分离（H_LP+H_HP≡1 零相位抵消，且避开 acrossover dblp 多输出偶发死锁），仅对中高频段做人声闪避以保住低频鼓点
    filterParts.push(`[bgm_bus]asplit=2[bgm_lo_in][bgm_hi_in]`);
    filterParts.push(`[bgm_lo_in]lowpass=f=${splitHz}:poles=1[bgm_lo]`);
    filterParts.push(`[bgm_hi_in]highpass=f=${splitHz}:poles=1[bgm_hi]`);
    filterParts.push(`[bgm_hi][trig_sc]sidechaincompress=${scParams}[bgm_hi_ducked]`);
    filterParts.push(`[bgm_lo][bgm_hi_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[bgm_ducked]`);
  } else {
    filterParts.push(`[bgm_bus][trig_sc]sidechaincompress=${scParams}[bgm_ducked]`);
  }

  if (outputTarget === 'bgm_only') {
    // 导出带真实人声侧链压乐与中频挖槽的 BGM 独立分轨（消费掉 trig_mix 与非触发标签避免 FFmpeg 悬空输出报错）
    const sinkLabels = ['[trig_mix]', ...(needOtherBus ? otherNonTriggerLabels : [])];
    const zSink = needOtherBus ? '[z_oth]' : '';
    filterParts.push(
      `${zSink}${sinkLabels.join('')}amix=inputs=${sinkLabels.length + (needOtherBus ? 1 : 0)}:duration=first:dropout_transition=0:normalize=0,volume=0[sink_zero]`,
    );
    filterParts.push(
      `[bgm_ducked][sink_zero]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`,
    );
    return filterParts.join(';');
  }

  if (needOtherBus) {
    filterParts.push(
      `[z_oth]${otherNonTriggerLabels.join('')}amix=inputs=${otherNonTriggerLabels.length + 1}:duration=first:dropout_transition=0:normalize=0[oth_bus]`
    );
    filterParts.push(
      `[trig_mix][oth_bus][bgm_ducked]amix=inputs=3:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`
    );
  } else {
    filterParts.push(
      `[trig_mix][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`
    );
  }
  return filterParts.join(';');
}

/**
 * 字幕专业排版自动整理（可选，由 timeline.subtitleOptions 启用）：
 * - 切点吸附：若入/出点落在镜头切点 (0.04s, snapToShotCutSec] 的闪烁带，自动贴齐切点；
 * - 最小间隔：保证相邻字幕至少保留 minGapFrames 帧视觉刷新间隙且不重叠。
 */
export function sanitizeSubtitlesForProHygiene(subs, { cutPoints = [], fps = 24, options = null } = {}) {
  if (!Array.isArray(subs) || !subs.length || !options || typeof options !== 'object') return subs;
  const snapSec = clamp(finiteOr(options.snapToShotCutSec, 0), 0, 0.3);
  const minGapFrames = Math.max(0, Math.round(finiteOr(options.minGapFrames, 0)));

  const out = subs.map(s => ({ ...s }));
  if (snapSec >= 0.04 && cutPoints.length) {
    const findNearestCut = (t) => {
      let best = null;
      let bestDist = Infinity;
      for (const cut of cutPoints) {
        const d = Math.abs(t - cut);
        if (d > 0.035 && d <= snapSec && d < bestDist) {
          best = cut;
          bestDist = d;
        }
      }
      return best;
    };
    for (const s of out) {
      const nearStart = findNearestCut(s.start);
      if (nearStart !== null && nearStart < s.end - 0.35) {
        s.start = Number(nearStart.toFixed(6));
      }
      const nearEnd = findNearestCut(s.end);
      if (nearEnd !== null && nearEnd > s.start + 0.35) {
        s.end = Number(nearEnd.toFixed(6));
      }
    }
  }
  out.sort((a, b) => a.start - b.start);
  if (minGapFrames > 0) {
    // 计划、ASS（百分秒）和 VTT（毫秒）舍入后可能落在不同帧。
    const firstFrames = t => [t, Math.round(t * 100) / 100, Math.round(t * 1000) / 1000]
      .map(time => Math.ceil(time * fps - 1e-7));
    const minDurSec = Math.max(1 / fps, 0.12);
    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1];
      const cur = out[i];
      const firstVisible = firstFrames(cur.start);
      const firstEmpty = firstFrames(prev.end);
      if (firstVisible.some((frame, j) => frame - firstEmpty[j] < minGapFrames)) {
        // 向前取整到三种格式都能精确表达的百分秒，不让 ASS 四舍五入吃掉空帧。
        const latestFrame = Math.min(...firstVisible) - minGapFrames;
        const trimmedEnd = Math.floor(latestFrame * 100 / fps + 1e-7) / 100;
        if (trimmedEnd >= prev.start + 0.3) {
          prev.end = trimmedEnd;
        } else if (prev.end > cur.start) {
          prev.end = Number(Math.max(prev.start + minDurSec, cur.start - 1 / fps).toFixed(6));
          if (cur.start < prev.end && cur.end > prev.end + minDurSec) {
            cur.start = prev.end;
          }
        }
      }
    }
  }
  return out;
}

/**
 * 轻量抽取视频指定秒点单帧的亮度与色度统计（YAVG / UAVG / VAVG，0–255 标度）。
 */
export function probeFrameSignalStats(bins, videoAbs, atSec) {
  if (!videoAbs || !fs.existsSync(videoAbs)) return null;
  const ss = Math.max(0, finiteOr(atSec, 0));
  const res = spawnSync(
    bins.ffmpeg,
    [
      '-hide_banner', '-nostats',
      '-ss', ss.toFixed(4),
      '-i', videoAbs,
      '-frames:v', '1',
      '-vf', 'signalstats,metadata=mode=print:file=-',
      '-f', 'null', '-',
    ],
    { encoding: 'utf8', env: bins.env, maxBuffer: 2 * 1024 * 1024, timeout: 10000, windowsHide: true },
  );
  if (res.error || res.status !== 0) return null;
  const text = `${res.stdout || ''}\n${res.stderr || ''}`;
  const grab = (key) => {
    const m = text.match(new RegExp(`lavfi\\.signalstats\\.${key}=([0-9.]+)`, 'u'));
    return m ? Number(m[1]) : NaN;
  };
  const y = grab('YAVG');
  const u = grab('UAVG');
  const v = grab('VAVG');
  if (!Number.isFinite(y) || !Number.isFinite(u) || !Number.isFinite(v)) return null;
  return { y, u, v };
}

export function formatAssTime(sec) {
  const totalCs = Math.max(0, Math.round(Number(sec || 0) * 100));
  const h = Math.floor(totalCs / 360000);
  const m = Math.floor((totalCs % 360000) / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function isForeignOrDialectText(text, meta = {}) {
  const s = String(text || '').trim();
  if (meta.needZhSub === false || meta.skipZhSub === true) return null;
  if (meta.needZhSub === true || meta.requireZhSub === true) return '标注需中文对照对白';
  if (meta.dialect === true || meta.isDialect === true) return '方言台词/唱词';
  if (meta.foreign === true || (meta.lang && !/^(?:zh|cmn|zh-cn|mandarin|普通话|国语)$/iu.test(String(meta.lang)))) {
    return meta.isLyric ? '外文歌词' : '外文台词';
  }
  if (!s) return null;
  if (NON_STANDARD_DIALECT_RAW_RE.test(s)) return '未转写方言/外文标记';
  if (FOREIGN_SCRIPT_RE.test(s) && !HAN_CHAR_RE.test(s)) return '外文台词/歌词';
  return null;
}

export function normalizeSubtitleMatchText(rawText) {
  return String(rawText ?? '')
    .replace(/\{[^}]*\}/gu, '')
    .replace(/\\N/gu, '')
    .replace(DIALECT_OR_LYRIC_TAG_RE, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
}

function toFiniteOptNum(v) {
  return (v === undefined || v === null || v === '') ? NaN : Number(v);
}

export function resolveTimelineAudioEventWindow(
  item,
  shotWindowById = new Map(),
  { bucket = '', index = 0, resolvedAudioById = null, shiftAbsoluteTimestamp = null } = {},
) {
  if (!item || typeof item !== 'object') return null;
  const itemId = item.id ? String(item.id).trim() : '';
  if (itemId && resolvedAudioById && resolvedAudioById.has(itemId)) {
    const ev = resolvedAudioById.get(itemId);
    const s = Number(ev.at ?? ev.start ?? 0);
    const d = Number(ev.duration ?? (Number(ev.end ?? 0) - s));
    if (Number.isFinite(s) && Number.isFinite(d) && d > 0) return { start: s, end: s + d, eventId: itemId };
  }
  const rawAbsAt = toFiniteOptNum(item.at);
  const anchorId = item.anchorShotId ?? (!Number.isFinite(rawAbsAt) ? (item.shotId ?? null) : null);
  let start = 0;
  if (anchorId) {
    const anchorWin = shotWindowById.get(anchorId);
    const anchorStart = Number.isFinite(anchorWin?.start) ? anchorWin.start : Number(anchorWin?.at ?? 0);
    start = Math.max(0, Number((anchorStart + Number(item.offsetSec ?? item.offsetAt ?? 0)).toFixed(6)));
  } else if (Number.isFinite(rawAbsAt)) {
    start = Math.max(0, typeof shiftAbsoluteTimestamp === 'function' ? shiftAbsoluteTimestamp(rawAbsAt, Boolean(item.compensateTransitionShift)) : rawAbsAt);
  }
  const spd = Number(item.speed ?? 1) || 1;
  const rawSpan = (item.out !== undefined && Number(item.out) > Number(item.in || 0))
    ? (Number(item.out) - Math.max(0, Number(item.in || 0))) / spd : NaN;
  let dur = Number.isFinite(toFiniteOptNum(item.duration)) && Number(item.duration) > 0
    ? Number(item.duration) : (Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1.5);
  const clampFlag = Boolean(item.clampToShotEnd || item.clipToShotEnd || item.followShotEnd);
  const endAnchorId = item.endAnchorShotId ?? item.endShot ?? (clampFlag ? anchorId : null);
  if (endAnchorId && shotWindowById.has(endAnchorId)) {
    const endWin = shotWindowById.get(endAnchorId);
    const endBase = Number.isFinite(endWin?.end) ? endWin.end : Number(endWin?.endAt ?? 0);
    dur = Math.min(dur, Math.max(0, endBase + Number(item.offsetEnd ?? item.offsetOut ?? 0) - start));
  }
  return { start, end: start + Math.max(0.3, dur), eventId: itemId || `audioTracks.${bucket}[${index}]` };
}

export function collectMandatoryChineseSubtitleCues(
  timeline = {},
  shotWindowById = new Map(),
  { resolvedAudioEvents = null, shiftAbsoluteTimestamp = null } = {},
) {
  const required = [];
  if (!timeline || typeof timeline !== 'object') return required;
  const shiftTs = typeof shiftAbsoluteTimestamp === 'function' ? shiftAbsoluteTimestamp : (t) => t;
  const resolvedAudioById = new Map();
  for (const ev of resolvedAudioEvents || []) if (ev?.id) resolvedAudioById.set(String(ev.id).trim(), ev);
  const resolveShotWin = (shotId, fallbackIdx = -1) => {
    if (shotId && shotWindowById.has(shotId)) return shotWindowById.get(shotId);
    if (fallbackIdx >= 0) { const arr = [...shotWindowById.values()]; if (arr[fallbackIdx]) return arr[fallbackIdx]; }
    return null;
  };
  (timeline.shots || []).forEach((sh, idx) => {
    const win = resolveShotWin(sh?.id, idx);
    const shotStart = Number.isFinite(win?.start) ? win.start : Number(sh?.at || 0);
    const shotDur = Number.isFinite(win?.end) && Number.isFinite(win?.start) ? (win.end - win.start) : Number(sh?.duration || sh?.video?.out || 2.0);
    const shotEnd = shotStart + Math.max(0.2, shotDur);
    if (sh?.voice) {
      const v = sh.voice;
      const reason = isForeignOrDialectText(v.text, v);
      if (reason) {
        const vId = v.id ? String(v.id).trim() : '';
        const ev = (vId && resolvedAudioById.get(vId)) || resolvedAudioById.get(`vo_${sh.id}`) || null;
        let start; let end;
        if (ev && Number.isFinite(Number(ev.at ?? ev.start))) {
          start = Number(ev.at ?? ev.start);
          const d = Number(ev.duration ?? (Number(ev.end ?? 0) - start));
          end = start + Math.max(0.3, Number.isFinite(d) && d > 0 ? d : 1.0);
        } else {
          const vOff = Math.max(0, Number(v.offsetSec ?? sh.padPre ?? 0));
          const vDur = (v.out !== undefined && Number(v.out) > Number(v.in || 0))
            ? (Number(v.out) - Number(v.in || 0)) / (Number(v.speed || 1) || 1) : Math.max(0.4, shotEnd - (shotStart + vOff));
          start = shotStart + vOff;
          end = Math.min(shotEnd + 0.25, start + Math.max(0.3, vDur));
        }
        const sourceId = `${sh.id || `shot_${idx + 1}`}.voice`;
        required.push({ kind: reason, sourceId, eventId: vId || sourceId, start, end, rawText: String(v.text || '').trim(), zhText: String(v.zhText ?? v.zhSubtitle ?? v.translation ?? '').trim() });
      }
    }
    for (const [sIdx, sign] of (sh?.foreignSigns || []).entries()) {
      if (!sign) continue;
      const compSign = Boolean(sign.compensateTransitionShift ?? sign.compensateTransitions);
      const start = Number.isFinite(toFiniteOptNum(sign.start)) ? shiftTs(Number(sign.start), compSign) : (shotStart + Math.max(0, Number(sign.offsetSec || 0)));
      const end = Number.isFinite(toFiniteOptNum(sign.end)) ? shiftTs(Number(sign.end), compSign) : (Number.isFinite(toFiniteOptNum(sign.duration)) ? start + Number(sign.duration) : shotEnd);
      if (end > start) {
        const sourceId = `${sh.id || `shot_${idx + 1}`}.foreignSigns[${sIdx}]`;
        required.push({ kind: '特定外文标识', sourceId, eventId: sign.id ? String(sign.id).trim() : sourceId, start, end, rawText: String(sign.rawText ?? sign.text ?? '').trim(), zhText: String(sign.zhText ?? sign.zhSubtitle ?? sign.translation ?? '').trim() });
      }
    }
  });
  for (const [sIdx, sign] of (timeline.foreignSigns || []).entries()) {
    if (!sign) continue;
    const anchor = sign.anchorShotId ? shotWindowById.get(sign.anchorShotId) : null;
    const compTopSign = Boolean(sign.compensateTransitionShift ?? sign.compensateTransitions);
    const start = Number.isFinite(toFiniteOptNum(sign.start)) ? shiftTs(Number(sign.start), compTopSign) : ((anchor?.start ?? 0) + Math.max(0, Number(sign.offsetSec || 0)));
    const end = Number.isFinite(toFiniteOptNum(sign.end)) ? shiftTs(Number(sign.end), compTopSign) : (Number.isFinite(toFiniteOptNum(sign.duration)) ? start + Number(sign.duration) : (anchor?.end ?? start + 2.0));
    if (end > start) {
      const sourceId = `timeline.foreignSigns[${sIdx}]`;
      required.push({ kind: '特定外文标识', sourceId, eventId: sign.id ? String(sign.id).trim() : sourceId, start, end, rawText: String(sign.rawText ?? sign.text ?? '').trim(), zhText: String(sign.zhText ?? sign.zhSubtitle ?? sign.translation ?? '').trim() });
    }
  }
  for (const [bucket, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const [iIdx, item] of (items || []).entries()) {
      if (!item) continue;
      const itemWin = resolveTimelineAudioEventWindow(item, shotWindowById, { bucket, index: iIdx, resolvedAudioById, shiftAbsoluteTimestamp });
      const baseStart = itemWin ? itemWin.start : Math.max(0, Number(item.at || 0));
      const baseEnd = itemWin ? itemWin.end : (baseStart + 1.5);
      const reason = isForeignOrDialectText(item.text, item);
      if (reason) {
        const sourceId = `audioTracks.${bucket}[${iIdx}]`;
        required.push({ kind: reason, sourceId, eventId: item.id ? String(item.id).trim() : sourceId, start: baseStart, end: baseEnd, rawText: String(item.text || '').trim(), zhText: String(item.zhText ?? item.zhSubtitle ?? item.translation ?? '').trim() });
      }
      for (const [lIdx, lyr] of (item.lyricCues || []).entries()) {
        if (!lyr) continue;
        const lyrReason = isForeignOrDialectText(lyr.text, { ...lyr, isLyric: true }) || (lyr.dialect ? '方言唱词' : null);
        if (!lyrReason) continue;
        const lyrAnchor = lyr.anchorShotId ? shotWindowById.get(lyr.anchorShotId) : null;
        const compLyr = Boolean(lyr.compensateTransitionShift ?? lyr.compensateTransitions);
        const start = lyrAnchor ? Math.max(0, lyrAnchor.start + Number(lyr.offsetSec ?? lyr.offsetAt ?? 0)) : (Number.isFinite(toFiniteOptNum(lyr.start)) ? shiftTs(Number(lyr.start), compLyr) : (baseStart + Number(lyr.offsetSec ?? lyr.offsetAt ?? 0)));
        const end = Number.isFinite(toFiniteOptNum(lyr.end)) ? shiftTs(Number(lyr.end), compLyr) : (start + Number(lyr.duration || 2.0));
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
          const sourceId = `audioTracks.${bucket}[${iIdx}].lyricCues[${lIdx}]`;
          required.push({ kind: lyrReason, sourceId, eventId: lyr.id ? String(lyr.id).trim() : sourceId, start, end, rawText: String(lyr.text || '').trim(), zhText: String(lyr.zhText ?? lyr.zhSubtitle ?? lyr.translation ?? '').trim() });
        }
      }
    }
  }
  return required;
}

function isValidStandardChineseSubtitleText(rawSubText) {
  const stripped = String(rawSubText || '').replace(/\{[^}]*\}/gu, '').replace(/\\N/gu, ' ').replace(DIALECT_OR_LYRIC_TAG_RE, '').trim();
  return Boolean(stripped) && !NON_STANDARD_DIALECT_RAW_RE.test(stripped) && HAN_CHAR_RE.test(stripped);
}

export function subtitleMatchesMandatoryCue(sub, req) {
  if (!sub || !isValidStandardChineseSubtitleText(sub.text)) return false;
  const subBindId = String(sub.cueId ?? sub.forId ?? sub.eventId ?? sub.sourceId ?? '').trim();
  const idMatched = Boolean(subBindId && (subBindId === req.eventId || subBindId === req.sourceId));
  const expectedNorm = normalizeSubtitleMatchText(req.zhText);
  if (expectedNorm) return normalizeSubtitleMatchText(sub.text).includes(expectedNorm);
  return idMatched;
}

export function auditChineseSubtitleAlignment({ timeline = null, subtitles = [], shotWindowById = new Map(), resolvedAudioEvents = null } = {}) {
  const errors = [];
  for (let i = 0; i < subtitles.length; i++) {
    const sub = subtitles[i];
    const clean = String(sub?.text || '').replace(/\{[^}]*\}/gu, '').replace(/\\N/gu, ' ').trim();
    if (!clean) continue;
    if ((FOREIGN_SCRIPT_RE.test(clean) && !HAN_CHAR_RE.test(clean)) || NON_STANDARD_DIALECT_RAW_RE.test(clean)) {
      errors.push(`外文/方言字幕缺中文对照提醒: 字幕 #${i + 1} "${clean.slice(0, 28)}" [${Number(sub.start).toFixed(2)}–${Number(sub.end).toFixed(2)}s] 建议补充规范汉字翻译/转写`);
    }
  }
  const requiredCues = collectMandatoryChineseSubtitleCues(timeline, shotWindowById, { resolvedAudioEvents });
  const validZhSubs = subtitles.filter(s => isValidStandardChineseSubtitleText(s.text));
  for (const req of requiredCues) {
    const reqSpan = Math.max(0.05, req.end - req.start);
    const overlaps = [];
    for (const sub of validZhSubs) {
      if (!subtitleMatchesMandatoryCue(sub, req)) continue;
      const os = Math.max(req.start, sub.start);
      const oe = Math.min(req.end, sub.end);
      if (oe > os) overlaps.push([os, oe]);
    }
    overlaps.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [s, e] of overlaps) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1] + 0.16) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    const coveredSec = merged.reduce((acc, [s, e]) => acc + (e - s), 0);
    const effectiveReqSpan = Math.max(0.1, reqSpan - Math.min(0.30, reqSpan * 0.22));
    if (coveredSec + 1e-4 < effectiveReqSpan) {
      const zhHint = req.zhText ? `（期望指定译文「${req.zhText.slice(0, 20)}」）` : `（未声明 zhText 指定译文，亦无 cueId="${req.eventId}" 显式绑定的翻译字幕）`;
      errors.push(`方言/外文未100%对齐规范中文字幕提醒: ${req.kind} (${req.sourceId}${req.rawText ? ` "${req.rawText.slice(0, 22)}"` : ''}) [${req.start.toFixed(2)}–${req.end.toFixed(2)}s] 规范中文字幕覆盖不足（已匹配覆盖 ${coveredSec.toFixed(2)}s / 需对齐 ${reqSpan.toFixed(2)}s）${zhHint}`);
    }
  }
  return errors;
}
