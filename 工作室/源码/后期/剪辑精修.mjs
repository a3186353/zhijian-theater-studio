import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * 广播级命名声场滤波预设（与 docs/工具与声画运维手册.md 口径同步）。
 * 每条预设均在 48kHz stereo fltp 状态下安全运行。
 */
export const AUDIO_PRESETS = Object.freeze({
  dialogue_clean: 'highpass=f=80,equalizer=f=2800:t=q:w=1.4:g=2.0',
  bgm_bed: 'highpass=f=60,equalizer=f=2800:t=q:w=1.2:g=-2.5',
  broadcast: 'highpass=f=340,lowpass=f=3200,aecho=0.8:0.75:18:0.18',
  danmaku_l: 'highpass=f=95,lowshelf=g=-1.5:f=180,equalizer=f=6800:t=q:w=1.2:g=-2.0,lowpass=f=10500,stereotools=balance_out=-0.14',
  danmaku_r: 'highpass=f=95,lowshelf=g=-1.5:f=180,equalizer=f=6800:t=q:w=1.2:g=-2.0,lowpass=f=10500,stereotools=balance_out=0.14',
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

export function escapeFilterPath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\\\:')
    .replace(/'/g, "\\\\\\'")
    .replace(/([,;\[\]])/g, '\\$1');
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
  const hasAny = ['brightness', 'contrast', 'saturation', 'gamma', 'temp', 'tint', 'lut', 'grain']
    .some(k => merged[k] !== undefined && merged[k] !== null && merged[k] !== '');
  return hasAny ? merged : null;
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
 * 严禁红闪（仅支持 none / bw_silhouette / white），单镜保持严格帧数不变（默认不破坏下游音画同步）。
 */
export function normalizeImpactSpec(raw, { fps = 24, durationFrames = 0 } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (!(durationFrames >= 4)) return null;
  const atSec = finiteOr(raw.atSec ?? raw.at, NaN);
  if (!Number.isFinite(atSec) || atSec < 0) return null;
  const atFrame = clamp(Math.round(atSec * fps), 1, Math.max(1, durationFrames - 2));
  const rawMode = String(raw.flashMode ?? raw.flash ?? 'bw_silhouette').trim().toLowerCase();
  if (rawMode === 'red' || rawMode === 'red_flash') {
    throw new Error('shot.impact.flashMode 禁止使用高饱和红闪，请改用 bw_silhouette / white / none');
  }
  const flashMode = (rawMode === 'white' || rawMode === 'none') ? rawMode : 'bw_silhouette';
  const freezeFrames = clamp(Math.round(finiteOr(raw.freezeFrames, 3)), 0, 6);
  const flashFrames = flashMode === 'none'
    ? 0
    : clamp(Math.round(finiteOr(raw.flashFrames, 1)), 1, 2);
  const shakePx = clamp(Math.round(finiteOr(raw.shakePx, 0)), 0, 32);
  const shakeFrames = shakePx > 0 ? clamp(Math.round(finiteOr(raw.shakeFrames, 5)), 1, 10) : 0;
  const holdTotal = Math.min(Math.max(freezeFrames, flashFrames), Math.max(0, durationFrames - atFrame));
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
  };
}

/**
 * 构造单镜静态/微推构图滤镜片段（零黑边，严格输出 width×height）。
 */
export function buildTransformFilters(transform, { width, height, durationFrames }) {
  if (!transform || typeof transform !== 'object') return [];
  const zStatic = finiteOr(transform.zoom, NaN);
  const zFrom = clamp(finiteOr(transform.zoomFrom, Number.isFinite(zStatic) ? zStatic : 1.0), 1.0, 1.5);
  const zTo = clamp(finiteOr(transform.zoomTo, Number.isFinite(zStatic) ? zStatic : zFrom), 1.0, 1.5);
  const panX = clamp(finiteOr(transform.panX, 0), -0.5, 0.5);
  const panY = clamp(finiteOr(transform.panY, 0), -0.5, 0.5);
  const isIdentity = Math.abs(zFrom - 1.0) < 1e-4 && Math.abs(zTo - 1.0) < 1e-4 && Math.abs(panX) < 1e-4 && Math.abs(panY) < 1e-4;
  if (isIdentity) return [];

  const isDynamic = Math.abs(zTo - zFrom) >= 0.002 && durationFrames > 1;
  if (!isDynamic) {
    const z = zFrom;
    const cropW = Math.max(2, Math.floor((width / z) / 2) * 2);
    const cropH = Math.max(2, Math.floor((height / z) / 2) * 2);
    const offX = clamp(Math.round((width - cropW) * (0.5 + panX)), 0, Math.max(0, width - cropW));
    const offY = clamp(Math.round((height - cropH) * (0.5 + panY)), 0, Math.max(0, height - cropH));
    return [
      `crop=${cropW}:${cropH}:${offX}:${offY}`,
      `scale=${width}:${height}:flags=lanczos`,
      'setsar=1',
    ];
  }

  const denom = Math.max(1, durationFrames - 1);
  const zExpr = `(${zFrom.toFixed(4)}+${(zTo - zFrom).toFixed(4)}*min(1\\,n/${denom}))`;
  const wExpr = `max(${width}\\,trunc(${width}*${zExpr}/2)*2)`;
  const hExpr = `max(${height}\\,trunc(${height}*${zExpr}/2)*2)`;
  const xExpr = `max(0\\,min(iw-${width}\\,round((iw-${width})*${(0.5 + panX).toFixed(4)})))`;
  const yExpr = `max(0\\,min(ih-${height}\\,round((ih-${height})*${(0.5 + panY).toFixed(4)})))`;
  return [
    `scale=w='${wExpr}':h='${hExpr}':eval=frame:flags=bicubic`,
    `crop=${width}:${height}:x='${xExpr}':y='${yExpr}'`,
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
    const lutAbs = projDir ? path.resolve(projDir, grade.lut) : path.resolve(grade.lut);
    if (!fs.existsSync(lutAbs)) {
      throw new Error(`找不到指定的 LUT 文件 (grade.lut): ${lutAbs}`);
    }
    filters.push(`lut3d=file=${escapeFilterPath(lutAbs)}`);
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
export function buildShotSegmentFilterPlan({
  shot,
  fps,
  width,
  height,
  durationFrames,
  projDir,
}) {
  const preSteps = [];
  if (Math.abs(Number(shot.speed ?? 1) - 1) > 0.001) {
    preSteps.push(`setpts=PTS/${shot.speed}`);
  }
  preSteps.push(`fps=${fps}`);
  preSteps.push(`scale=${width}:${height}:flags=lanczos:out_color_matrix=bt709:out_range=tv`);
  preSteps.push('setsar=1');
  preSteps.push(...buildTransformFilters(shot.transform, { width, height, durationFrames }));
  preSteps.push(...buildGradeFilters(shot.grade, { projDir }));

  const fadeInSec = clamp(finiteOr(shot.fadeIn, 0), 0, Math.max(0, (durationFrames / fps) * 0.45));
  const fadeOutSec = clamp(finiteOr(shot.fadeOut, 0), 0, Math.max(0, (durationFrames / fps) * 0.45));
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

  const impact = normalizeImpactSpec(shot.impact, { fps, durationFrames });
  if (!impact) {
    return {
      useFilterComplex: false,
      vf: [...preSteps, ...tailSteps].join(','),
      outLabel: null,
      impact: null,
    };
  }

  // 分段帧精确构造打击顿帧 / 纯黑白硬剪影 / 白闪 / 单次衰减微震（零帧漂移、零黑边）
  const { atFrame, holdTotal, flashMode, flashFrames, shakePx, shakeFrames } = impact;
  const freezeRest = Math.max(0, holdTotal - flashFrames);
  const postStart = Math.min(durationFrames, atFrame + holdTotal);
  const postAvail = Math.max(0, durationFrames - postStart);
  const effShakeFrames = Math.min(shakeFrames, postAvail);
  const restStart = postStart + effShakeFrames;
  const hasRest = restStart < durationFrames;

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
    if (flashFrames > 0 && freezeRest > 0) {
      fg.push(`[hold_s]trim=start_frame=${atFrame}:end_frame=${atFrame + 1},setpts=PTS-STARTPTS${loopExpr},setpts=N/(${fps}*TB),split=2[fl_s][fr_s]`);
      const flFilter = flashMode === 'bw_silhouette'
        ? `lutyuv=y='if(gt(val,120),235,16)':u=128:v=128`
        : 'lutyuv=y=235:u=128:v=128';
      fg.push(`[fl_s]trim=start_frame=0:end_frame=${flashFrames},setpts=PTS-STARTPTS,${flFilter}[fl_o]`);
      fg.push(`[fr_s]trim=start_frame=${flashFrames}:end_frame=${holdTotal},setpts=PTS-STARTPTS[fr_o]`);
      concatRefs.push('[fl_o]', '[fr_o]');
    } else if (flashFrames > 0) {
      const flFilter = flashMode === 'bw_silhouette'
        ? `lutyuv=y='if(gt(val,120),235,16)':u=128:v=128`
        : 'lutyuv=y=235:u=128:v=128';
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
    fg.push(
      `[shake_s]trim=start_frame=${postStart}:end_frame=${restStart},setpts=PTS-STARTPTS,scale=${osW}:${osH}:flags=bicubic,crop=${width}:${height}:x='${xExpr}':y='${yExpr}',setsar=1[shake_o]`
    );
    concatRefs.push('[shake_o]');
  }

  if (hasRest) {
    fg.push(`[rest_s]trim=start_frame=${restStart}:end_frame=${durationFrames},setpts=PTS-STARTPTS[rest_o]`);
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
 * 构造单条音频事件滤镜链（含链式变速、防爆音微淡入淡出、显式淡入淡出、预设滤波、声像与延迟）。
 */
export function buildAudioEventFilterChain(ev, inputIdx, outLabel) {
  const parts = [];
  const evSpeed = Number(ev.speed ?? 1) || 1;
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
  const useFadeIn = hasExplicitIn
    ? Math.min(explicitIn, effDur * 0.45)
    : (effDur >= 0.08 ? antiClickSec : 0);
  const useFadeOut = hasExplicitOut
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

/**
 * 构造整集混音滤镜图：
 * - 未开 duckBgm 时保持零额外开销平铺混音；
 * - 开启 `audioMix.duckBgm` 时自动建立 BGM 总线（含 2.8kHz 中频让位槽）+ 对白触发总线，通过 `sidechaincompress` 广播级自动闪避。
 */
export function buildMasterAudioFilterGraph(activeEvents, { totalDuration, audioMix = null }) {
  const filterParts = [];
  const bgmLabels = [];
  const triggerLabels = [];
  const otherNonTriggerLabels = [];
  const allLabels = [];

  const duckRaw = audioMix?.duckBgm;
  const duckEnabled = Boolean(duckRaw);
  const duckCfg = (duckRaw && typeof duckRaw === 'object') ? duckRaw : {};
  const hasBgmEvent = activeEvents.some(ev => ev.section === 'track_bgm');
  const hasTrigEvent = activeEvents.some(
    ev => ev.section !== 'track_bgm' && ev.duckTrigger !== false && (ev.duckTrigger === true || DUCK_TRIGGER_SECTIONS.has(ev.section)),
  );
  const bgmMidCutDb = clamp(finiteOr(duckCfg.bgmMidCutDb, -2.5), -9, 0);
  const busAppliesBgmPocket = duckEnabled && hasBgmEvent && hasTrigEvent && Math.abs(bgmMidCutDb) > 0.05;

  for (let i = 0; i < activeEvents.length; i++) {
    const rawEv = activeEvents[i];
    // 开启 duckBgm 且总线已做中频挖槽时，若单条 BGM 亦标 bgm_bed 则避免双重 -2.5dB 叠加
    const ev = (busAppliesBgmPocket && rawEv.section === 'track_bgm' && String(rawEv.preset || '').trim().toLowerCase() === 'bgm_bed')
      ? { ...rawEv, preset: '' }
      : rawEv;
    const idx = i + 1;
    const lbl = `a${idx}`;
    filterParts.push(buildAudioEventFilterChain(ev, idx, lbl));
    allLabels.push(`[${lbl}]`);
    if (ev.section === 'track_bgm') {
      bgmLabels.push(`[${lbl}]`);
    } else if (ev.duckTrigger !== false && (ev.duckTrigger === true || DUCK_TRIGGER_SECTIONS.has(ev.section))) {
      triggerLabels.push(`[${lbl}]`);
    } else {
      otherNonTriggerLabels.push(`[${lbl}]`);
    }
  }

  const masterTail = `atrim=0:${totalDuration.toFixed(6)},aresample=192000,alimiter=limit=0.841:attack=3:release=40:level=disabled,aresample=48000`;

  if (!duckEnabled || bgmLabels.length === 0 || triggerLabels.length === 0) {
    filterParts.push(
      `[0:a]${allLabels.join('')}amix=inputs=${allLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,${masterTail}[aout]`
    );
    return filterParts.join(';');
  }

  // 自动闪避需要把底轨 [0:a] 拆给三条总线，确保所有总线与总时长严格对齐
  const needOtherBus = otherNonTriggerLabels.length > 0;
  const splitCount = needOtherBus ? 3 : 2;
  const baseSplits = needOtherBus ? '[z_bgm][z_trig][z_oth]' : '[z_bgm][z_trig]';
  filterParts.push(`[0:a]asplit=${splitCount}${baseSplits}`);

  const bgmPocket = Math.abs(bgmMidCutDb) > 0.05
    ? `,highpass=f=60,equalizer=f=2800:t=q:w=1.2:g=${bgmMidCutDb.toFixed(2)}`
    : '';
  filterParts.push(
    `[z_bgm]${bgmLabels.join('')}amix=inputs=${bgmLabels.length + 1}:duration=first:dropout_transition=0:normalize=0${bgmPocket}[bgm_bus]`
  );

  filterParts.push(
    `[z_trig]${triggerLabels.join('')}amix=inputs=${triggerLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,asplit=2[trig_mix][trig_sc]`
  );

  const threshold = clamp(finiteOr(duckCfg.threshold, 0.03), 0.002, 0.5);
  const ratio = clamp(finiteOr(duckCfg.ratio, 4.0), 1.5, 16);
  const attackMs = clamp(finiteOr(duckCfg.attackMs, 20), 2, 150);
  const releaseMs = clamp(finiteOr(duckCfg.releaseMs, 320), 60, 1500);
  filterParts.push(
    `[bgm_bus][trig_sc]sidechaincompress=threshold=${threshold.toFixed(4)}:ratio=${ratio.toFixed(2)}:attack=${attackMs.toFixed(1)}:release=${releaseMs.toFixed(1)}:knee=2.8:link=average:makeup=1[bgm_ducked]`
  );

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
  const minGapSec = minGapFrames / fps;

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
  if (minGapSec > 0) {
    const minDurSec = Math.max(1 / fps, 0.12);
    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1];
      const cur = out[i];
      if (prev.end > cur.start - minGapSec) {
        const trimmedEnd = Number((cur.start - minGapSec).toFixed(6));
        if (trimmedEnd >= prev.start + 0.3) {
          prev.end = trimmedEnd;
        } else if (prev.end > cur.start) {
          prev.end = Number(Math.max(prev.start + minDurSec, cur.start - Math.min(minGapSec, 1 / fps)).toFixed(6));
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
