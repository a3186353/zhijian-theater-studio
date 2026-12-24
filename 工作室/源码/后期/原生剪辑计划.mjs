import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { 文件摘要, SHA } from '../存储.mjs';
import { probeMedia, runExec } from './环境与锁.mjs';
import { allocateNativeTracks, audioExtensionSeconds, buildImpactFramePlan, computeNativeAudioWindow, impactShakeOffset } from './剪辑帧计划.mjs';
import { buildReframeFilters } from './剪辑精修.mjs';

const fmt = value => Number(Number(value).toFixed(9));
const attr = value => String(value).replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');
const attribute = (name, value) => ` ${name}="${attr(value)}"`;
const pos = (src, start, end, at) => `${attribute('src', `${src}#t=${fmt(start)},${fmt(end)}`)}${attribute('at', fmt(at))}`;
const rate = speed => Math.abs(speed - 1) < 0.000001 ? '' : attribute('speed', fmt(speed));
// 0.5.5 stores timestamps at whole milliseconds and samples video at n/fps.
// Floor picture boundaries so a slice is already active when its first frame is sampled.
const frameTimeMs = (frame, fps) => Math.floor(frame * 1000 / fps + 0.000001) / 1000;
const sourceTimeMs = second => Math.ceil(second * 1000 - 0.000001) / 1000;

function nativeImpactPicturePos(src, cut, shotStartFrame, fps) {
  const at = frameTimeMs(shotStartFrame + cut.atFrame, fps);
  const duration = frameTimeMs(shotStartFrame + cut.atFrame + cut.outputFrames, fps) - at;
  if (cut.role === 'hold') return pos(src, 0, duration, at);
  const start = sourceTimeMs(cut.in);
  const end = sourceTimeMs(cut.out);
  return pos(src, start, end, at) + rate((end - start) / duration);
}

function nativePicturePos(src, shot, fps) {
  const startFrame = Number.isInteger(shot.startFrame) ? shot.startFrame : Math.round((shot.at ?? 0) * fps);
  const durationFrames = Number.isInteger(shot.durationFrames) ? shot.durationFrames : Math.max(1, Math.round(shot.duration * fps));
  const at = frameTimeMs(startFrame, fps);
  const duration = Number((frameTimeMs(startFrame + durationFrames, fps) - at).toFixed(3));
  if (Math.abs((shot.speed ?? 1) - 1) < 0.000001) {
    let start = sourceTimeMs(shot.clipIn);
    let end = Number((start + duration).toFixed(3));
    const mediaEnd = Number(shot.sourceDurationSec || 0);
    if (mediaEnd > 0 && end > mediaEnd + 1e-6) {
      end = Math.floor(mediaEnd * 1000 + 0.000001) / 1000;
      start = Math.max(0, Number((end - duration).toFixed(3)));
    }
    return pos(src, start, end, at);
  }
  const start = sourceTimeMs(shot.clipIn);
  const end = sourceTimeMs(shot.clipOut);
  return pos(src, start, end, at) + rate((end - start) / duration);
}

function fadeAttrs(fade, volume = []) {
  const hasFade = Array.isArray(fade) && fade.some(Boolean);
  if (!hasFade && !volume.length) return '';
  const entry = {
    ...(hasFade ? { fade: fade.map(fmt) } : {}),
    ...(volume.length ? { volume } : {}),
  };
  const fadeTag = hasFade ? attribute('data-generated-fade', JSON.stringify(fade.map(fmt))) : '';
  return `${attribute('overrides', JSON.stringify([entry]))}${fadeTag}`;
}

function section(id, lines) {
  return lines.length ? `<section id="${id}">\n${lines.map(line => `  ${line}`).join('\n')}\n</section>\n` : '';
}

export function renderImpactFxPage({ width, height, flashRel, flashFrames, fps }) {
  const duration = fmt(flashFrames / fps);
  return `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=${width}, height=${height}">
<style>html,body { margin:0; overflow:hidden; } canvas { display:block; }</style>
<canvas width="${width}" height="${height}"></canvas>
<script>
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const texture = new Image();
texture.src = ${JSON.stringify(`../${flashRel}`).replace(/</gu, '\\u003c')};
const duration = ${duration};
window.film = { duration, ready: texture.decode(), frame(t) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (t >= 0 && t < duration) ctx.drawImage(texture, 0, 0);
} };
</script>\n`;
}

function impactFlashBitmap(rgb, width, height, impact) {
  const rowBytes = Math.ceil(width * 3 / 4) * 4;
  const bmp = Buffer.alloc(54 + rowBytes * height);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  const high = (x, y) => {
    const offset = (y * width + Math.max(0, Math.min(width - 1, x))) * 3;
    const luminance = 16 + (219 / 255) * (0.2126 * rgb[offset] + 0.7152 * rgb[offset + 1] + 0.0722 * rgb[offset + 2]);
    return luminance > impact.lumaThreshold;
  };
  const delta = impact.chromaSplitPx;
  const white = impact.flashMode === 'white';
  const red = impact.flashMode === 'red';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = 54 + y * rowBytes + x * 3;
      const dx = (x - width / 2) / (width / 2);
      const dy = (y - height / 2) / (height / 2);
      const lines = impact.speedLines && dx * dx + dy * dy > 0.46 && Math.sin(31 * Math.atan2(dy, dx) + 0.73) > 0.985;
      bmp[offset] = white || lines ? 255 : high(x + delta, y) ? (red ? 36 : 255) : 0;
      bmp[offset + 1] = white || lines ? 255 : high(x, y) ? (red ? 54 : 255) : 0;
      bmp[offset + 2] = white || lines || high(x - delta, y) ? 255 : 0;
    }
  }
  return bmp;
}

function pictureFades(shot, generated = [0, 0]) {
  const plain = [Number(shot.fadeIn || 0), Number(shot.fadeOut || 0)];
  return plain.map((seconds, side) => Math.max(seconds, generated[side]));
}

function transitionLanes(shots, warnings) {
  const lanes = [];
  const fades = shots.map(() => [0, 0]);
  for (const [index, shot] of shots.entries()) {
    if (!shot.transitionIn || index === 0) {
      lanes.push(0);
      continue;
    }
    const lane = 1 - lanes[index - 1];
    lanes.push(lane);
    if (shot.transitionIn.xfadeType !== 'fade') {
      warnings.push(`镜头 ${shot.id} 的 ${shot.transitionIn.rawType} 在 Studio 使用跨轨叠化预览，FFmpeg 保留原转场`);
    }
    const overlap = shot.transitionIn.durationSec;
    if (lane === 0) fades[index][0] = overlap;
    else fades[index - 1][1] = overlap;
  }
  return { lanes, fades };
}

function volumeKeys(shot, event) {
  const ramp = Math.max(0.005, Number(shot.replaceFadeMs ?? 40) / 1000);
  const floor = Math.max(0, Math.min(0.99, Number(shot.replaceFloorVolume ?? 0)));
  const keys = new Map();
  const insert = (local, gain, ease = 'linear') => {
    if (local < 0 || local > event.duration) return;
    const source = fmt(event.in + local * event.speed);
    const previous = keys.get(source);
    if (!previous || gain < previous[1]) keys.set(source, [source, gain, ease]);
  };
  for (const { start, end } of shot.replaceWindows || []) {
    const lo = shot.at + start - event.at;
    const hi = shot.at + end - event.at;
    if (lo - ramp >= event.duration || hi + ramp <= 0) continue;
    insert(lo - ramp, 1, 'ease-in-out');
    insert(Math.max(0, lo), floor);
    insert(Math.min(event.duration, hi), floor, 'ease-in-out');
    insert(hi + ramp, 1);
  }
  return [...keys.values()].sort((a, b) => a[0] - b[0]);
}

function buildAudioEvents(shot, window, fps, overlaps) {
  const { actualLead, actualTail, audioStart, audioEnd } = window;
  const id = `jl_${shot.id}`;
  const pieces = [];
  const plan = shot.impactFramePlan;
  const speed = Number(shot.speed || 1);
  if (plan) {
    for (const cut of plan.cuts) {
      if (cut.role === 'hold') {
        const previous = pieces.at(-1);
        if (previous && Math.abs(previous.speed - speed) < 0.001) previous.out = cut.out;
        else pieces.push({ id: `${id}_contact`, in: cut.in, out: cut.out, at: shot.at + cut.atFrame / fps, speed });
        continue;
      }
      pieces.push({ id: `${id}_${cut.role}`, in: cut.in, out: cut.out, at: shot.at + cut.atFrame / fps, speed: cut.speed });
    }
  } else {
    pieces.push({ id, in: shot.clipIn, out: shot.clipOut, at: shot.at, speed });
  }
  const first = pieces[0];
  if (actualLead > 0 && Math.abs(first.speed - speed) >= 0.001) {
    pieces.unshift({ id: `${id}_lead`, in: first.in - actualLead * speed, out: first.in, at: first.at - actualLead, speed });
  } else {
    first.in -= actualLead * first.speed;
    first.at -= actualLead;
  }
  pieces.at(-1).out += actualTail * pieces.at(-1).speed;

  return pieces.flatMap((piece, index) => {
    const from = Math.max(piece.in, audioStart);
    const to = Math.min(piece.out, audioEnd);
    if (to <= from + 0.000001) return [];
    const firstPart = index === 0;
    const lastPart = index === pieces.length - 1;
    const duration = (to - from) / piece.speed;
    const defaultFadeIn = firstPart && actualLead > 0 ? Math.min(0.05, actualLead / 2) : firstPart ? overlaps[0] : 0;
    const defaultFadeOut = lastPart && actualTail > 0 ? Math.min(0.05, actualTail / 2) : lastPart ? overlaps[1] : 0;
    const fades = [firstPart ? shot.audioFadeIn ?? defaultFadeIn : 0, lastPart ? shot.audioFadeOut ?? defaultFadeOut : 0];
    const windows = (shot.protectedAudioWindows || []).filter(win => win[0] < to && from < win[1]);
    const roomBefore = windows.length ? Math.max(0, Math.min(...windows.map(win => win[0] - from)) / piece.speed) : duration;
    const roomAfter = windows.length ? Math.max(0, Math.min(...windows.map(win => to - win[1])) / piece.speed) : duration;
    if ((firstPart && shot.audioFadeIn > roomBefore + 0.001) || (lastPart && shot.audioFadeOut > roomAfter + 0.001)) {
      throw new Error(`镜头 ${shot.id} 原声显式淡变覆盖对白保护窗，请调整`);
    }
    const fitted = fades.map((value, side) => fmt(Math.max(0, Math.min(Number(value), duration * 0.45, side ? roomAfter : roomBefore))));
    const event = {
      ...piece, in: fmt(from), out: fmt(to), at: fmt(piece.at + (from - piece.in) / piece.speed), duration: fmt(duration),
      section: 'video_embedded', sourceShotId: shot.id, srcRel: shot.assetRel, absPath: shot.absVideoPath,
      actualLead: firstPart ? actualLead : 0, actualTail: lastPart ? actualTail : 0,
      volume: shot.volume ?? 1, nativeFade: fitted, fadeIn: fitted[0], fadeOut: fitted[1],
      ...(shot.audioPreset ? { preset: shot.audioPreset } : {}),
      ...(shot.audioAf ? { af: shot.audioAf } : {}),
      ...(shot.audioReverb ? { reverb: shot.audioReverb } : {}),
      ...(shot.audioPan !== undefined ? { pan: shot.audioPan } : {}),
      ...(shot.duckTrigger !== undefined ? { duckTrigger: shot.duckTrigger } : {}),
    };
    event.sourceVolume = volumeKeys(shot, event);
    event.nativeVolume = event.sourceVolume.map(([source, value, ease]) => [fmt((source - event.in) / event.speed), value, ease]);
    return [event];
  });
}

export async function buildNativeShotTracks({ solvedShots, fps, width, height, totalDuration, projDir, bins, keepAssetRels, keepPageRels, writeFFmpegAsset, writeGeneratedAsset }) {
  const ffAsset = writeFFmpegAsset ?? (async (rel, args) => {
    const output = path.join(projDir, rel);
    await runExec(bins.ffmpeg, [...args, output], { env: bins.env });
    return rel;
  });
  const generatedAsset = writeGeneratedAsset ?? ((rel, data) => {
    fs.writeFileSync(path.join(projDir, rel), data);
    return rel;
  });
  const picture = [[], []];
  const impactLayers = [];
  const keyframes = [];
  const audioEvents = [];
  const warnings = [];
  const { lanes, fades } = transitionLanes(solvedShots, warnings);

  for (const [index, shot] of solvedShots.entries()) {
    const previous = solvedShots[index - 1];
    const next = solvedShots[index + 1];
    const overlaps = [previous && !previous.muted ? shot.transitionIn?.durationSec || 0 : 0, next && !next.muted ? next.transitionIn?.durationSec || 0 : 0];
    const source = shot.sourceVideoPath ?? shot.absVideoPath;
    const requiresSplit = shot.impact || overlaps.some(Boolean) || shot.replaceWindows?.length;
    const requestsLeadTail = audioExtensionSeconds(shot, 'Lead', fps) > 0 || audioExtensionSeconds(shot, 'Tail', fps) > 0;
    const needsAudioCheck = !shot.muted && (requiresSplit || requestsLeadTail);
    if (shot.impact) shot.impactFramePlan = buildImpactFramePlan(shot, fps, Math.max(shot.clipOut, Number(shot.sourceDurationSec || 0)));
    const probe = needsAudioCheck ? probeMedia(bins.ffprobe, source, bins.env) : null;
    const audioWindow = probe?.hasAudio ? computeNativeAudioWindow(shot, probe, totalDuration, fps) : null;
    const wantsAudio = Boolean(audioWindow && (requiresSplit || audioWindow.actualLead > 0 || audioWindow.actualTail > 0));
    if (probe && !probe.hasAudio) warnings.push(`镜头 ${shot.id} 需要独立原声，但底片无音轨`);
    if (audioWindow && (audioWindow.lead > audioWindow.actualLead + 0.001 || audioWindow.tail > audioWindow.actualTail + 0.001)) {
      warnings.push(`镜头 ${shot.id} 原声扩窗已夹限，画面源裁点 ${shot.clipIn}–${shot.clipOut}s，提前 ${fmt(audioWindow.actualLead)}/${fmt(audioWindow.lead)}s，延后 ${fmt(audioWindow.actualTail)}/${fmt(audioWindow.tail)}s`);
    }
    const at = shot.startFrame / fps;
    const fade = pictureFades(shot, fades[index]);
    const common = [
      shot.silentOk ? ' data-silent-ok="true"' : '',
      shot.ambientOnly ? ' data-ambient-only="true"' : '',
      shot.transitionIn ? attribute('data-transition-in', `${shot.transitionIn.rawType}:${shot.transitionIn.durationSec}`) : '',
      shot.replaceWindows?.length ? attribute('data-replace-windows', shot.replaceWindows.map(win => `${fmt(win.start)}-${fmt(win.end)}`).join(',')) : '',
    ].join('');
    if (shot.impact) {
      const plan = shot.impactFramePlan;
      const cssId = shot.id.replace(/[^a-zA-Z0-9_-]/gu, '_');
      const id = cssId === shot.id ? cssId : `${cssId}_${SHA(shot.id).slice(0, 8)}`;
      const prefix = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(fmt(plan.hitSrcSec)), '-i', source, '-frames:v', '1', '-an'];
      let scale = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
      if (shot.reframe && typeof shot.reframe === 'object') {
        const rf = buildReframeFilters(shot.reframe, { width, height, fps, durationFrames: 1 });
        if (rf.length) scale = rf.join(',');
      } else if (String(shot.fitMode || '').toLowerCase() === 'cover') {
        scale = `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1`;
      }
      let holdRel;
      if (shot.impact.holdTotal > 0) {
        holdRel = await ffAsset(`assets/impact_${id}_hold.png`, [...prefix, '-vf', scale, '-c:v', 'png', '-threads', '1']);
        keepAssetRels.add(holdRel);
      }
      if (shot.impact.flashFrames > 0) {
        const rgb = execFileSync(bins.ffmpeg, [...prefix, '-vf', scale, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-threads', '1', 'pipe:1'], { env: bins.env, maxBuffer: width * height * 3 + 65536, windowsHide: true });
        if (rgb.length !== width * height * 3) throw new Error(`镜头 ${shot.id} 未能精确抽取撞击帧 ${plan.hitSrcSec}s`);
        const flashRel = await generatedAsset(`assets/impact_${id}_flash.bmp`, impactFlashBitmap(rgb, width, height, shot.impact));
        const pageRel = await generatedAsset(`pages/fx_impact_${id}.html`, renderImpactFxPage({ width, height, flashRel, flashFrames: shot.impact.flashFrames, fps }));
        plan.flashAssetRel = flashRel;
        keepAssetRels.add(flashRel);
        keepPageRels.add(pageRel);
        const firstFlashFrame = shot.startFrame + plan.hitAtFrame;
        const flashAt = frameTimeMs(firstFlashFrame, fps);
        const flashDuration = frameTimeMs(firstFlashFrame + shot.impact.flashFrames, fps) - flashAt;
        impactLayers.push(`<iframe${attribute('id', `fx_impact_${shot.id}`)}${pos(pageRel, 0, flashDuration, flashAt)}></iframe>`);
      }
      let shake = '';
      if (plan.shakeFrames > 0) {
        const name = `hitShake_${id}`;
        const state = Array.from({ length: plan.shakeFrames }, (_, frame) => {
          const [x, y] = impactShakeOffset(frame, plan.shakeFrames, shot.impact.shakePx);
          const scaleFactor = 1 + (shot.impact.shakePx * 2 + 8) / Math.min(width, height);
          return `${100 * frame / plan.shakeFrames}% { translate: ${x}px ${y}px; scale: ${fmt(scaleFactor)}; }`;
        });
        keyframes.push(`@keyframes ${name} { ${state.join(' ')} 100% { translate: 0px 0px; scale: 1; } }`);
        shake = `${attribute('style', `animation: ${name} ${fmt(plan.shakeFrames / fps)}s steps(1,end) both`)}${attribute('data-pipeline-anim', name)}`;
      }
      for (const [cutIndex, cut] of plan.cuts.entries()) {
        const clip = `${attribute('id', `${shot.id}_${cut.role}`)}${attribute('data-impact-group', shot.id)}${attribute('data-impact-role', cut.role)}`;
        const f = fadeAttrs([cutIndex === 0 ? fade[0] : 0, cutIndex === plan.cuts.length - 1 ? fade[1] : 0]);
        const tags = cutIndex === 0 ? common : '';
        const aud = wantsAudio ? ' data-jl-split="true"' : '';
        if (cut.role === 'hold') {
          picture[lanes[index]].push(`<img${clip}${nativeImpactPicturePos(holdRel, cut, shot.startFrame, fps)}${attribute('data-impact-source', shot.assetRel)}${attribute('data-impact-source-in', cut.in)}${attribute('data-impact-source-out', cut.out)}${tags}${f}${aud}>`);
        } else {
          picture[lanes[index]].push(`<video${clip}${nativeImpactPicturePos(shot.assetRel, cut, shot.startFrame, fps)} muted${tags}${f}${aud}${cut.role === 'post' ? shake : ''}></video>`);
        }
      }
    } else {
      const audio = shot.muted || wantsAudio ? ' muted' : attribute('volume', shot.volume);
      const split = wantsAudio ? ' data-jl-split="true"' : '';
      picture[lanes[index]].push(`<video${attribute('id', shot.id)}${nativePicturePos(shot.assetRel, shot, fps)}${audio}${split}${common}${fadeAttrs(fade)}></video>`);
    }
    if (wantsAudio) {
      shot.nativeAudioManaged = true;
      const originals = buildAudioEvents(shot, audioWindow, fps, overlaps);
      const sourceSha = 文件摘要(source).sha256;
      for (const event of originals) {
        event.sourceSha = sourceSha;
        event.anchor = SHA(JSON.stringify([shot.at, shot.clipIn, shot.clipOut, shot.speed, event.in, event.out, event.at, shot.protectedAudioWindows ?? []]));
      }
      audioEvents.push(...originals);
    }
  }

  const nativeAudioEvents = allocateNativeTracks(audioEvents, 'track_vo_native');
  const audioSections = new Map();
  for (const event of nativeAudioEvents) {
    const lines = audioSections.get(event.nativeSection) ?? [];
    lines.push(`<audio${attribute('id', event.id)}${pos(event.srcRel, event.in, event.out, event.at)}${rate(event.speed)}${attribute('volume', event.volume)}${attribute('data-jl-source', event.sourceShotId)}${attribute('data-jl-source-sha', event.sourceSha)}${attribute('data-jl-anchor', event.anchor)}${fadeAttrs(event.nativeFade, event.sourceVolume)}></audio>`);
    audioSections.set(event.nativeSection, lines);
  }
  return {
    pictureHtml: section('track_main_picture', picture[0]) + section('track_main_picture_dissolve', picture[1]),
    impactHtml: section('layer_impact_fx', impactLayers),
    audioHtml: [...audioSections].map(([id, lines]) => section(id, lines)).join(''),
    styleHtml: keyframes.length ? `<style data-pipeline-style="true">\n${keyframes.join('\n')}\n</style>` : '',
    nativeAudioEvents,
    warnings,
  };
}
