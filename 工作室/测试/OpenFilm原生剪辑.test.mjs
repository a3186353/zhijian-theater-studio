import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { probeMedia, resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { buildShotSegmentFilterPlan, normalizeImpactSpec } from '../源码/后期/剪辑精修.mjs';
import { allocateNativeTracks, audioExtensionSeconds, buildImpactFramePlan, computeNativeAudioWindow } from '../源码/后期/剪辑帧计划.mjs';
import { buildNativeShotTracks } from '../源码/后期/原生剪辑计划.mjs';
import { requireOpenFilmLookVersion, runOpenfilmFilmCli } from '../源码/后期/原生CLI.mjs';
import { parseOpenFilmLook } from '../源码/后期/Look质检.mjs';

const fps = 24;

test('J/L-Cut 秒数优先、源音轨与成片边界夹限、三个重叠事件分轨', () => {
  assert.equal(audioExtensionSeconds({ audioLeadFrames: 12, audioLeadSec: 0.125 }, 'Lead', fps), 0.125);
  assert.equal(audioExtensionSeconds({ audioTailFrames: 6 }, 'Tail', fps), 0.25);
  const window = computeNativeAudioWindow({ audioLeadFrames: 12, audioTailFrames: 12, speed: 1.5, at: 0.125, endAt: 3.75, clipIn: 1.25, clipOut: 2.75 }, { audioStartTime: 1, audioDuration: 2 }, 4, fps);
  assert.equal(window.actualLead, 0.125);
  assert.equal(window.actualTail, 1 / 6);
  const items = allocateNativeTracks([
    { id: 'a', at: 0, duration: 1.5 }, { id: 'b', at: 0.4, duration: 0.8 }, { id: 'c', at: 0.9, duration: 0.6 }, { id: 'd', at: 1.5, duration: 0.5 },
  ], 'track_vo_native');
  assert.deepEqual(items.map(item => item.nativeSection), ['track_vo_native_a', 'track_vo_native_b', 'track_vo_native_c', 'track_vo_native_a']);
});

test('撞击帧计划保持镜长，接触帧只计算一次，挥击遇对白保护窗阻断', () => {
  const impact = normalizeImpactSpec({ atSec: 1.625, windup: { durationSec: 0.25, speed: 1.45 }, freezeFrames: 3, flashFrames: 1, shakePx: 12 }, { fps, durationFrames: 48 });
  const shot = { id: 'action', impact, durationFrames: 48, clipIn: 0.5, clipOut: 2.5, speed: 1 };
  const plan = buildImpactFramePlan(shot, fps);
  assert.deepEqual(plan.cuts.map(cut => cut.role), ['pre', 'windup', 'hold', 'post']);
  assert.equal(plan.cuts.reduce((total, cut) => total + cut.outputFrames, 0), 48);
  assert.equal(plan.hitSrcSec, 2.125);
  assert.equal(plan.hitAtFrame, 37);
  assert.equal(plan.resumeFrame, 40);
  assert.equal(plan.cuts.find(cut => cut.role === 'post').first, 40);
  assert.throws(() => buildImpactFramePlan({ ...shot, protectedAudioWindows: [[1.95, 2.05]] }, fps), /action.*对白保护窗/u);
  const shortWindup = normalizeImpactSpec({ atSec: 0.125, windup: { durationSec: 0.25, speed: 1.45 }, freezeFrames: 2, flashMode: 'none' }, { fps, durationFrames: 48 });
  assert.equal(buildImpactFramePlan({ ...shot, impact: shortWindup }, fps).cuts[0].role, 'windup');
  const shakeOnly = normalizeImpactSpec({ atSec: 1.92, freezeFrames: 0, flashMode: 'none', shakePx: 12 }, { fps, durationFrames: 48 });
  const shakePlan = buildImpactFramePlan({ ...shot, impact: shakeOnly }, fps);
  assert.equal(shakePlan.cuts.length, 2);
  assert.equal(shakePlan.cuts.at(-1).first, shakeOnly.atFrame);
  assert.equal(shakePlan.shakeFrames, 2);
  const lateImpact = normalizeImpactSpec({ atSec: 1.92, freezeFrames: 3, flashFrames: 2 }, { fps, durationFrames: 48 });
  const latePlan = buildImpactFramePlan({ ...shot, impact: lateImpact }, fps);
  assert.equal(lateImpact.holdTotal, 1);
  assert.equal(latePlan.cuts.at(-1).outputFrames, 1, '保留真实接触后的第一帧');
});

test('FFmpeg 反放保留裁口内的首尾帧并剔除额外解码帧', t => {
  let bins;
  try {
    bins = resolveMediaBinaries();
    execFileSync(bins.ffmpeg, ['-version'], { env: bins.env, windowsHide: true });
  } catch {
    t.skip('本机无 FFmpeg');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-reverse-cut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ff = args => execFileSync(bins.ffmpeg, ['-y', '-v', 'error', ...args], { env: bins.env, windowsHide: true });
  const width = 128;
  const height = 72;
  const file = path.join(dir, 'source.mp4');
  ff(['-f', 'lavfi', '-i', `nullsrc=s=${width}x${height}:r=${fps}:d=1`,
    '-vf', "geq=lum='16+4*N':cb=128:cr=128", '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '0', file]);

  const clipIn = 3 / fps;
  const clipOut = 9 / fps;
  const speed = 1;
  const durationFrames = 6;
  const { vf } = buildShotSegmentFilterPlan({
    shot: { clipIn, clipOut, speed, nativeReverse: true }, fps, width, height, durationFrames, projDir: dir,
  });
  const picture = ff(['-ss', clipIn.toFixed(6), '-to', (clipOut + 1 / fps).toFixed(6), '-i', file,
    '-vf', vf, '-frames:v', String(durationFrames), '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
  const frameBytes = width * height * 1.5;
  assert.equal(picture.length, durationFrames * frameBytes);
  const frameIds = Array.from({ length: durationFrames }, (_, i) => Math.round((picture[i * frameBytes] - 16) / 4));
  assert.deepEqual(frameIds, [8, 7, 6, 5, 4, 3]);
});

test('原生叠化、独立 MP4 原声、纯帧冲击页与 FFmpeg 成片共用帧计划', async (t) => {
  let bins;
  try {
    bins = resolveMediaBinaries();
    execFileSync(bins.ffmpeg, ['-version'], { env: bins.env, windowsHide: true });
  } catch {
    t.skip('本机无 FFmpeg');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-native-cut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.mkdirSync(path.join(dir, 'pages'));
  const rel = 'assets/raw.mp4';
  const file = path.join(dir, rel);
  const ff = args => execFileSync(bins.ffmpeg, ['-y', '-v', 'error', ...args], { env: bins.env, windowsHide: true });
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=24', '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', file]);
  const width = 128;
  const height = 72;
  const shot = (id, startFrame, durationFrames, clipIn) => ({
    id, startFrame, durationFrames, at: startFrame / fps, endAt: (startFrame + durationFrames) / fps,
    duration: durationFrames / fps, clipIn, clipOut: clipIn + durationFrames / fps,
    speed: 1, volume: 1, assetRel: rel, absVideoPath: file,
  });
  const shots = [
    { ...shot('one', 0, 24, 0.5), audioTailFrames: 6 },
    { ...shot('two', 18, 48, 1), audioLeadFrames: 6, transitionIn: { rawType: 'dissolve', xfadeType: 'fade', durationSec: 0.25 } },
    { ...shot('hit', 60, 48, 1), transitionIn: { rawType: 'dissolve', xfadeType: 'fade', durationSec: 0.25 }, impact: normalizeImpactSpec({ atSec: 1, windup: { durationSec: 0.25, speed: 1.45 }, freezeFrames: 3, shakePx: 12, speedLines: true }, { fps, durationFrames: 48 }) },
  ];
  const totalFrames = 108;
  const tracks = await buildNativeShotTracks({ solvedShots: shots, fps, width, height, totalDuration: totalFrames / fps, projDir: dir, bins, keepAssetRels: new Set(), keepPageRels: new Set() });
  const { pictureHtml, impactHtml, styleHtml, audioHtml, nativeAudioEvents } = tracks;
  assert.match(pictureHtml, /id="track_main_picture_dissolve"[\s\S]*?id="two"/u);
  assert.match(pictureHtml, /id="one"[^>]+data-jl-split="true"[^>]+data-generated-fade="\[0,0\.25\]"/u);
  assert.match(impactHtml, /<iframe id="fx_impact_hit"/u);
  assert.match(styleHtml, /translate: 12px 0px; scale:/u);
  assert.doesNotMatch(styleHtml, /transform:|left:|top:/u);
  assert.match(audioHtml, /id="jl_two"[^>]+src="assets\/raw\.mp4#t=0\.75,3"/u);
  assert.equal(nativeAudioEvents.filter(event => event.sourceShotId === 'two').length, 1);
  assert.equal(nativeAudioEvents.find(event => event.id === 'jl_one').out, 1.75);

  const hit = shots[2];
  const plan = hit.impactFramePlan;
  const page = fs.readFileSync(path.join(dir, 'pages/fx_impact_hit.html'), 'utf8');
  assert.match(page, /window\.film = \{ duration, ready: texture\.decode\(\), frame\(t\)/u);
  assert.doesNotMatch(page, /requestAnimationFrame|Math\.random|<video/u);
  const out = path.join(dir, 'render.mp4');
  const ffPlan = buildShotSegmentFilterPlan({ shot: hit, fps, width, height, durationFrames: 48, projDir: dir });
  ff(['-ss', String(hit.clipIn), '-to', String(hit.clipOut), '-i', file, '-i', path.join(dir, plan.flashAssetRel), '-filter_complex', ffPlan.filterComplex, '-map', ffPlan.outLabel, '-c:v', 'libx264', '-an', out]);
  assert.equal(probeMedia(bins.ffprobe, out, bins.env).videoFrames, 48);
  const readFrame = (file, frame, format = 'framemd5') => ff(['-i', file, '-vf', `select='eq(n,${frame})'`, '-frames:v', '1', '-f', format, 'pipe:1']);
  const checksum = output => output.toString().trim().split('\n').at(-1).split(',').at(-1).trim();
  const hitFrames = [plan.hitAtFrame - 1, plan.hitAtFrame, plan.resumeFrame];
  assert.equal(new Set(hitFrames.map(frame => checksum(readFrame(out, frame)))).size, 3);

  if (process.env.OPENFILM_TEST_CLI) {
    fs.writeFileSync(path.join(dir, 'film.html'), `<!doctype html><html><head><meta name="viewport" content="width=${width}, height=${height}">${styleHtml}</head><body>${impactHtml}${pictureHtml}${audioHtml}</body></html>`);
    const nativeBins = { ...bins, openfilmCmd: process.execPath, openfilmArgsPrefix: [process.env.OPENFILM_TEST_CLI] };
    await requireOpenFilmLookVersion(nativeBins, dir);
    const look = await runOpenfilmFilmCli(nativeBins, ['look', '--loudness=-14'], { cwd: dir, timeout: 120_000 });
    const parsed = parseOpenFilmLook({ ...look, mode: 'preflight', fps });
    assert.deepEqual(parsed.errors, []);
    const nativeFile = path.join(dir, 'native.mp4');
    await runOpenfilmFilmCli(nativeBins, ['render', '--fps', '24', '--out', nativeFile], { cwd: dir, timeout: 120_000 });
    assert.equal(probeMedia(bins.ffprobe, nativeFile, bins.env).videoFrames, totalFrames);
    assert.equal(new Set(hitFrames.map(frame => checksum(readFrame(nativeFile, hit.startFrame + frame)))).size, 3);
    const ffmpegFlash = readFrame(out, plan.hitAtFrame, 'rawvideo').subarray(0, width * height);
    const nativeFlash = readFrame(nativeFile, hit.startFrame + plan.hitAtFrame, 'rawvideo').subarray(0, width * height);
    assert.equal(nativeFlash.length, ffmpegFlash.length);
    const meanYDifference = ffmpegFlash.reduce((sum, pixel, index) => sum + Math.abs(pixel - nativeFlash[index]), 0) / ffmpegFlash.length;
    assert.ok(meanYDifference < 4, `两端接触闪帧亮度差 ${meanYDifference.toFixed(2)}`);
  }
});

test('普通视频片段整毫秒对齐：24fps 连续镜头零重叠零空隙', async () => {
  const mk = (id, startFrame, durationFrames, clipIn) => ({
    id, startFrame, durationFrames, at: startFrame / fps, endAt: (startFrame + durationFrames) / fps,
    duration: durationFrames / fps, clipIn: Number(clipIn.toFixed(6)),
    clipOut: Number((clipIn + durationFrames / fps).toFixed(6)),
    speed: 1, volume: 1, muted: true, assetRel: `assets/${id}.mp4`, absVideoPath: `/${id}.mp4`,
  });
  const shots = [
    mk('S06A3', 459, 11, 26 / fps),
    mk('S06B', 470, 20, 22 / fps),
    mk('S09', 642, 170, 38 / fps),
    mk('S10A', 812, 76, 0),
  ];
  const { pictureHtml } = await buildNativeShotTracks({
    solvedShots: shots, fps, width: 1920, height: 1080, totalDuration: 888 / fps,
    projDir: os.tmpdir(), bins: {}, keepAssetRels: new Set(), keepPageRels: new Set(),
  });
  const spans = [...pictureHtml.matchAll(/<video id="([^"]+)" src="[^"]+#t=([\d.]+),([\d.]+)" at="([\d.]+)"/gu)]
    .map(([, id, s, e, a]) => ({ id, startMs: Math.round(Number(s) * 1000), endMs: Math.round(Number(e) * 1000), atMs: Math.round(Number(a) * 1000) }));
  assert.equal(spans.length, 4);
  const byId = Object.fromEntries(spans.map(s => [s.id, s]));
  assert.equal(byId.S06A3.atMs + (byId.S06A3.endMs - byId.S06A3.startMs), byId.S06B.atMs);
  assert.equal(byId.S09.atMs + (byId.S09.endMs - byId.S09.startMs), byId.S10A.atMs);
});
