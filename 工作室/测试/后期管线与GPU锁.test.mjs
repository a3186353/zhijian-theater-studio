import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { decompileFromFilmHtml } from '../源码/后期/起稿.mjs';
import { buildColorConversionFilter, buildVideoScaleFilter, detectFake1080p } from '../源码/后期/标准化.mjs';
import { wrapAssSubtitleText } from '../源码/后期/编译与分流.mjs';
import { buildReframeFilters, buildSmoothNotchFilter, computeAutoColorMatchGrade } from '../源码/后期/剪辑精修.mjs';
import { 初始化 } from '../源码/项目.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 读JSON, 文件摘要 } from '../源码/存储.mjs';
import { probeMedia, resolveMediaBinaries, withGpuSerialLock } from '../源码/后期/环境与锁.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { buildOverlayCompositeFilterGraph, mergeOverlayWindows, runOpenfilmFilmCli, 渲染时间线 } from '../源码/后期/渲染.mjs';
import {
  HUD_OPTICAL_TUNING,
  HUD_THEMES,
  renderLiveHudPage,
  renderSysBarPage,
  renderLocBadgePage,
  renderParallax25dPage,
  ensureDefaultUiSfxWav,
  deriveHudUiSfx,
} from '../源码/后期/HUD模板.mjs';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { isIgnoredPreviewSubdir, 刷新画布预览 } from '../源码/画布预览.mjs';
import { runExec } from '../源码/后期/环境与锁.mjs';
import {
  buildMasterAudioFilterGraph,
  buildShotSegmentFilterPlan,
  normalizeImpactSpec,
  probeFrameSignalStats,
} from '../源码/后期/剪辑精修.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TEST_BASE = path.join(ROOT, '工作室', '测试');
const CLI_PATH = path.join(ROOT, '工作室', '入口', '工作室.mjs');
const BINS = resolveMediaBinaries();

function makeToneWav(outPath, durSec, freq = 440, sampleRate = 48000) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=${sampleRate}:duration=${durSec}`,
    '-ar', String(sampleRate), '-ac', '1', '-c:a', 'pcm_s16le',
    outPath,
  ], { env: BINS.env });
}

function makeTestVideo(outPath, { width = 1920, height = 1080, fps = 24, dur = 1.5, color = 'navy', audioSr = 44100 } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const args = [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:r=${fps}:d=${dur}`,
  ];
  if (audioSr) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=${audioSr}:duration=${dur}`);
  }
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (audioSr) args.push('-ar', String(audioSr), '-ac', '2', '-c:a', 'aac');
  else args.push('-an');
  args.push(outPath);
  execFileSync(BINS.ffmpeg, args, { env: BINS.env });
}

function makeTestPng(outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=#1e3a5f:s=1920x1080:d=0.1',
    '-frames:v', '1',
    outPath,
  ], { env: BINS.env });
}

test('GPU 串行互斥锁阻止并发抢显存并自动清理死锁文件', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');
    // Stale lock with non-existent PID
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999999, taskName: 'dead' }), 'utf8');

    const trace = [];
    let active = 0;
    let maxActive = 0;

    await Promise.all([
      withGpuSerialLock(lockFile, 'taskA', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        trace.push('A-start');
        await new Promise(r => setTimeout(r, 80));
        trace.push('A-end');
        active--;
      }, { pollMs: 20 }),
      withGpuSerialLock(lockFile, 'taskB', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        trace.push('B-start');
        await new Promise(r => setTimeout(r, 40));
        trace.push('B-end');
        active--;
      }, { pollMs: 20 }),
    ]);

    assert.equal(maxActive, 1);
    assert.equal(fs.existsSync(lockFile), false);
    assert.equal(trace.length, 4);
    assert.ok(
      (trace[0] === 'A-start' && trace[1] === 'A-end')
      || (trace[0] === 'B-start' && trace[1] === 'B-end'),
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('双向起稿：新集音频先行扫描与旧 film.html 只读反编译（零改动定稿工程）', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-scaffold-'));
  try {
    const projA = path.join(temp, 'ep_scan');
    makeToneWav(path.join(projA, 'raw_audio', 'S01_开场.wav'), 1.2);
    makeToneWav(path.join(projA, 'raw_audio', 'S02_短片.wav'), 2.0);
    makeToneWav(path.join(projA, 'raw_audio', 'S03_缺片.wav'), 1.0);
    makeTestVideo(path.join(projA, 'raw_video', 'S01_开场.mp4'), { width: 1920, height: 1080, fps: 25, dur: 1.8 });
    makeTestVideo(path.join(projA, 'raw_video', 'S02_短片.mp4'), { width: 1280, height: 720, fps: 24, dur: 0.8 });

    const ctx = { id: 'TEST01', dir: temp };
    const resScan = 起稿时间线(ctx, { 工程: projA, 音频目录: path.join(projA, 'raw_audio'), 底片目录: path.join(projA, 'raw_video') });
    assert.equal(resScan.状态, 'passed');
    assert.equal(resScan.镜头总数, 3);
    assert.equal(resScan.缺陷待兜底数, 1); // 仅 S03 缺失视频判 defect，S02 慢镜保留原片不毁片

    const tlScan = 读JSON(resScan.时间线文件);
    assert.equal(tlScan.fps, 24);
    assert.equal(tlScan.shots[0].mode, 'direct');
    assert.equal(tlScan.shots[1].mode, 'direct');
    assert.equal(tlScan.shots[2].mode, 'defect');

    // Branch B: read-only decompile of real IP004 EP4 1080p film.html
    const realEp4Dir = path.join(ROOT, '项目', 'IP004', '交付', 'OpenFilm工程', 'IP004_正剧第4集_1080p定稿工程');
    const realEp4Film = path.join(realEp4Dir, 'film.html');
    if (fs.existsSync(realEp4Film)) {
      const beforeSha = 文件摘要(realEp4Film).sha256;
      const projB = path.join(temp, 'ep_decompiled');
      const resDec = 起稿时间线(ctx, { 工程: projB, 来源工程: realEp4Dir });
      assert.equal(resDec.状态, 'passed');
      assert.equal(resDec.模式, 'decompiled_film_html');
      assert.ok(resDec.镜头总数 >= 7);
      assert.equal(文件摘要(realEp4Film).sha256, beforeSha, '严禁改动历史定稿工程 film.html');
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('FFmpeg 标准化对齐 1080p/24fps/bt709/48kHz 且二次重跑 100% 命中 Hash 跳过', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-std-'));
  try {
    const proj = path.join(temp, 'ep_std');
    const v1 = path.join(proj, 'raw_video', 'magi25.mp4');
    const v2 = path.join(proj, 'raw_video', 'seedance720.mp4');
    const a1 = path.join(proj, 'raw_audio', 'vo1.wav');
    makeTestVideo(v1, { width: 1920, height: 1080, fps: 25, dur: 1.5, audioSr: 44100 });
    makeTestVideo(v2, { width: 1280, height: 720, fps: 24, dur: 1.5, audioSr: 32000 });
    makeToneWav(a1, 1.2, 520, 24000);

    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_STD',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S01', mode: 'direct', video: { src: 'raw_video/magi25.mp4', in: 0, out: 1.5, muted: true }, voice: { id: 'vo1', src: 'raw_audio/vo1.wav', autoLevel: true } },
        { id: 'S02', mode: 'direct', video: { src: 'raw_video/seedance720.mp4', in: 0, out: 1.5, muted: false }, duration: 1.5 },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    const ctx = { id: 'TEST_STD', dir: temp };
    const first = await 标准化媒体(ctx, { 工程: proj, 档位: 'preview' });
    assert.equal(first.统计.视频处理数, 2);
    assert.equal(first.统计.视频跳过数, 0);
    assert.equal(first.统计.音频处理数, 1);

    const manifest = 读JSON(first.缓存清单);
    for (const vEntry of Object.values(manifest.resolvedRefs.videos)) {
      const p = probeMedia(BINS.ffprobe, path.join(proj, vEntry.outputRel), BINS.env);
      assert.equal(p.width, 1920);
      assert.equal(p.height, 1080);
      assert.equal(Math.round(p.fps), 24);
      assert.equal(p.pixFmt, 'yuv420p');
      assert.equal(p.colorSpace, 'bt709');
    }
    const aEntry = Object.values(manifest.resolvedRefs.audios)[0];
    const ap = probeMedia(BINS.ffprobe, path.join(proj, aEntry.outputRel), BINS.env);
    assert.equal(ap.sampleRate, 48000);
    assert.equal(ap.channels, 2);

    const second = await 标准化媒体(ctx, { 工程: proj, 档位: 'preview' });
    assert.equal(second.统计.视频处理数, 0);
    assert.equal(second.统计.视频跳过数, 2);
    assert.equal(second.统计.音频处理数, 0);
    assert.equal(second.统计.音频跳过数, 1);

    const firstOutput = path.join(proj, manifest.resolvedRefs.videos.S01.outputRel);
    fs.writeFileSync(firstOutput, 'wrong normalized media');
    await 编译时间线(ctx, { 工程: proj, 档位: 'preview' });
    const plan = 读JSON(path.join(proj, '.pipeline-cache', 'compiled_plan.json'));
    const shot = plan.solvedShots.find(item => item.id === 'S01');
    assert.equal(文件摘要(path.join(proj, shot.assetRel)).sha256, 文件摘要(path.join(proj, 'raw_video/magi25.mp4')).sha256);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('三级分流编译、HUD 联动音效绑定、缺陷交接包与端到端渲染出片', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-e2e-'));
  try {
    const proj = path.join(temp, 'ep_e2e');
    makeTestVideo(path.join(proj, 'raw', 's1.mp4'), { width: 1920, height: 1080, fps: 25, dur: 1.5 });
    makeTestVideo(path.join(proj, 'raw', 's2_short.mp4'), { width: 1280, height: 720, fps: 24, dur: 0.5 });
    makeToneWav(path.join(proj, 'raw', 'v1.wav'), 1.0, 440, 48000);
    makeToneWav(path.join(proj, 'raw', 'v2.wav'), 1.5, 550, 48000);
    makeTestPng(path.join(proj, 'raw', 'still.png'));

    // 1. Test full triage compile (direct + hud + parallax + defect)
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_E2E',
      title: '测试合流',
      fps: 24,
      width: 1920,
      height: 1080,
      loudnessTargetLufs: -14,
      shots: [
        { id: 'S01_direct', mode: 'direct', video: { src: 'raw/s1.mp4', in: 0, out: 1.5, muted: true }, voice: { id: 'vo1', src: 'raw/v1.wav', text: '第一镜测试台词', autoLevel: true }, padPre: 0.05, padPost: 0.10 },
        { id: 'S02_parallax', mode: 'parallax', duration: 1.0, parallax: { bgSrc: 'raw/still.png', scaleFrom: 1.0, scaleTo: 1.05 } },
        { id: 'S03_defect', mode: 'defect', defectReason: '人工标记待补拍', video: { src: 'raw/s2_short.mp4', in: 0, out: 0.5, muted: true }, voice: { id: 'vo2', src: 'raw/v2.wav', text: '这段需要人工修补' } },
      ],
      overlays: [
        {
          id: 'ov_live_hud',
          type: 'live_hud',
          windows: [{ start: 0.1, end: 1.0, comments: [{ at: 0.3, lvl: 12, nation: '龙国', user: '测试', msg: '弹幕测试', voiceVip: true }] }],
        },
        {
          id: 'ov_sys_bar',
          type: 'sys_bar',
          cues: [{ start: 0.4, end: 1.1, text: '系统提示', fromValue: 60, toValue: 260, unit: ' 积分' }],
        },
      ],
      audioTracks: {},
    }, null, 2));

    const ctx = { id: 'TEST_E2E', dir: temp };
    await 标准化媒体(ctx, { 工程: proj, 档位: 'preview' });
    const comp = await 编译时间线(ctx, { 工程: proj });
    assert.equal(comp.分流统计.常规直出, 0);
    assert.equal(comp.分流统计.HUD或25D, 2);
    assert.equal(comp.分流统计.缺陷占位, 1);
    assert.ok(comp.自动UI音效数 >= 3); // hud_open + danmaku_ding + sys_chime

    const filmText = fs.readFileSync(path.join(proj, 'film.html'), 'utf8');
    assert.ok(filmText.includes('id="track_sfx_ui"'));
    assert.ok(filmText.includes('at="0.100"'));
    assert.ok(filmText.includes('at="0.220"')); // 0.3 - 0.08
    assert.ok(filmText.includes('at="0.400"'));

    const qc = auditOpenFilmProjectDir(proj);
    assert.equal(qc.状态, 'passed', JSON.stringify(qc));

    const assText = fs.readFileSync(path.join(proj, 'exports', 'EP_E2E_1080p_手机字幕.ass'), 'utf8');
    assert.ok(assText.includes('PlayResX: 1920'));
    assert.ok(assText.includes('PlayResY: 1080'));
    assert.ok(assText.includes('第一镜测试台词'));

    const defectPack = path.join(proj, 'exports', 'defect_pack');
    assert.ok(fs.existsSync(path.join(defectPack, '人工兜底清单.md')));
    assert.ok(fs.existsSync(path.join(defectPack, 'defect_manifest.csv')));
    assert.ok(fs.existsSync(path.join(defectPack, 'timeline_fcp7.xml')));
    assert.ok(fs.existsSync(path.join(defectPack, 'timeline.edl')));
    assert.ok(fs.existsSync(path.join(defectPack, 'clips', 'S03_defect_voice.wav')));

    // 2. Render pure direct + defect project end-to-end (skips Chromium cleanly, tests FFmpeg concat + mix + ASS burn)
    const projRender = path.join(temp, 'ep_render_only');
    makeTestVideo(path.join(projRender, 'raw', 's1.mp4'), { width: 1920, height: 1080, fps: 25, dur: 1.5 });
    makeToneWav(path.join(projRender, 'raw', 'v1.wav'), 1.0, 440, 48000);
    fs.writeFileSync(path.join(projRender, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_RENDER',
      title: '纯直出合并测试',
      fps: 24,
      width: 1920,
      height: 1080,
      loudnessTargetLufs: -14,
      shots: [
        { id: 'S01', mode: 'direct', video: { src: 'raw/s1.mp4', in: 0, out: 1.5, muted: true }, voice: { id: 'vo1', src: 'raw/v1.wav', text: '直出字幕验证', autoLevel: true }, padPre: 0.05, padPost: 0.10 },
        { id: 'S02', mode: 'defect', status: 'defect', defectReason: '人工遮丑测试', duration: 0.8 },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    const renderRes = await 渲染时间线(ctx, { 工程: projRender, 档位: 'preview', 跳过验收: true });
    assert.equal(renderRes.状态, 'passed');
    assert.equal(renderRes.OpenFilm透明叠层窗口.窗口数, 0);
    assert.equal(renderRes.纯净母版.分辨率, '1920x1080');
    assert.equal(Math.round(renderRes.纯净母版.帧率), 24);
    assert.ok(fs.existsSync(renderRes.纯净母版.路径));
    assert.ok(fs.existsSync(renderRes.手机大字字幕版.路径));
    const subProbe = probeMedia(BINS.ffprobe, renderRes.手机大字字幕版.路径, BINS.env);
    assert.equal(subProbe.width, 1920);
    assert.equal(subProbe.height, 1080);
    assert.ok(Math.abs(subProbe.duration - 1.95) < 0.25);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('工作室 CLI 端到端运行 后期 一键出片', () => {
  const projId = 'PJ-POSTTEST';
  const projectsRoot = path.join(ROOT, '项目');
  const hadProjectsRoot = fs.existsSync(projectsRoot);
  const projDir = path.join(projectsRoot, projId);
  fs.rmSync(projDir, { recursive: true, force: true });
  try {
    execFileSync(process.execPath, [CLI_PATH, '接入', '初始化', '--项目', projId, '--名称', '后期CLI测试'], { encoding: 'utf8' });
    const epRel = '交付/OpenFilm工程/EP_CLI';
    const epAbs = path.join(projDir, epRel);
    makeTestVideo(path.join(epAbs, 'raw', 's1.mp4'), { width: 1280, height: 720, fps: 24, dur: 1.2 });
    makeToneWav(path.join(epAbs, 'raw', 'v1.wav'), 0.9, 440, 48000);
    fs.writeFileSync(path.join(epAbs, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_CLI',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S01', mode: 'direct', video: { src: 'raw/s1.mp4', in: 0, out: 1.2, muted: true }, voice: { id: 'vo1', src: 'raw/v1.wav', text: 'CLI 端到端通过' } },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    const out = execFileSync(process.execPath, [
      CLI_PATH, '后期', '一键出片', '--项目', projId, '--工程', epRel, '--档位', 'preview', '--跳过验收',
    ], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.成功, true);
    assert.equal(parsed.结果.状态, 'passed');
    assert.equal(parsed.结果.纯净母版.分辨率, '1920x1080');
    assert.ok(fs.existsSync(parsed.结果.手机大字字幕版.路径));
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    if (!hadProjectsRoot && fs.existsSync(projectsRoot) && fs.readdirSync(projectsRoot).length === 0) {
      fs.rmSync(projectsRoot, { recursive: true, force: true });
    }
  }
});

test('HUD 相对镜头锚点(shotId/offsetAt/shot.hud)、retime:smooth 与 vo_cosmic 轨道校验', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-hud-rel-'));
  try {
    const proj = path.join(temp, 'ep_rel');
    makeTestVideo(path.join(proj, 'raw', 's1_25fps.mp4'), { width: 1920, height: 1080, fps: 25, dur: 2.0 });
    makeTestVideo(path.join(proj, 'raw', 's2.mp4'), { width: 1920, height: 1080, fps: 24, dur: 2.0 });
    makeToneWav(path.join(proj, 'raw', 'v1.wav'), 1.1, 440, 48000);
    makeToneWav(path.join(proj, 'raw', 'cosmic.wav'), 1.0, 620, 48000);

    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_REL',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        {
          id: 'S01',
          mode: 'direct',
          video: { src: 'raw/s1_25fps.mp4', in: 0, out: 1.5, muted: true, retime: 'smooth' },
          voice: { id: 'v1', src: 'raw/v1.wav' },
          padPre: 0.05,
          padPost: 0.10,
        },
        {
          id: 'S02',
          mode: 'direct',
          video: { src: 'raw/s2.mp4', in: 0, out: 1.5, muted: true },
          voice: { id: 'v_cosmic', src: 'raw/cosmic.wav', track: 'vo_cosmic' },
          hud: { type: 'sys_bar', text: '宇宙公告', offsetIn: 0.1, offsetOut: -0.1 },
        },
      ],
      overlays: [
        {
          id: 'ov_live_rel',
          type: 'live_hud',
          windows: [{ shotId: 'S02', offsetIn: 0.05, comments: [{ offsetAt: 0.25, lvl: 10, nation: '龙国', user: '小梨', msg: '自动对齐', voiceVip: true }] }],
        },
      ],
      audioTracks: {},
    }, null, 2));

    const ctx = { id: 'TEST_REL', dir: temp };
    await 标准化媒体(ctx, { 工程: proj, 档位: 'preview' });
    const comp = await 编译时间线(ctx, { 工程: proj });
    assert.equal(comp.分流统计.常规直出, 1);
    assert.equal(comp.分流统计.HUD或25D, 1);

    const filmText = fs.readFileSync(path.join(proj, 'film.html'), 'utf8');
    assert.ok(filmText.includes('id="track_vo_cosmic"'));
    // S01 solved duration is snap(1.25s, 24) = 1.25s -> S02 starts at 1.250s
    // live_hud window starts at 1.25 + 0.05 = 1.300s; VIP ding at 1.30 + 0.25 - 0.08 = 1.470s; sys_bar at 1.25 + 0.10 = 1.350s
    assert.ok(filmText.includes('at="1.300"'));
    assert.ok(filmText.includes('at="1.470"'));
    assert.ok(filmText.includes('at="1.350"'));

    const qc = auditOpenFilmProjectDir(proj);
    assert.equal(qc.状态, 'passed', JSON.stringify(qc));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('反编译含定制 HUD 页与音频 #t 裁切的旧工程并重编译时完整保留页与入出点', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-legacy-keep-'));
  try {
    const srcProj = path.join(temp, 'src_ep');
    const outProj = path.join(temp, 'out_ep');
    makeTestVideo(path.join(srcProj, 'assets', 'clip1.mp4'), { width: 1920, height: 1080, fps: 24, dur: 1.5 });
    makeToneWav(path.join(srcProj, 'assets', 'vo_long.wav'), 1.6, 440, 48000);
    makeToneWav(path.join(srcProj, 'assets', 'bgm_long.wav'), 2.0, 220, 48000);
    makeTestPng(path.join(srcProj, 'assets', 'hud_bg.png'));
    fs.mkdirSync(path.join(srcProj, 'pages'), { recursive: true });
    fs.writeFileSync(
      path.join(srcProj, 'pages', 'custom_hud.html'),
      '<!doctype html><html><body><img src="../assets/hud_bg.png"><div>HUD</div><script>window.film={duration:1.5,frame(){}}</script></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(srcProj, 'film.html'),
      [
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body>',
        '<section id="layer_overlays"><iframe id="ov_custom" src="pages/custom_hud.html" at="0.000"></iframe></section>',
        '<section id="track_main_picture"><video id="v1" src="assets/clip1.mp4#t=0.000,1.200" at="0.000" muted></video></section>',
        '<section id="track_vo_main"><audio id="vo1" src="assets/vo_long.wav#t=0.200,0.900" at="0.100" volume="1.00"></audio></section>',
        '<section id="track_bgm"><audio id="bgm1" src="assets/bgm_long.wav#t=0.300,1.400" at="0.000" volume="0.50"></audio></section>',
        '</body></html>',
      ].join('\n'),
      'utf8',
    );

    const ctx = { id: 'TEST_LEGACY', dir: temp };
    const dec = 起稿时间线(ctx, { 工程: outProj, 来源工程: srcProj });
    assert.equal(dec.状态, 'passed');
    const comp = await 编译时间线(ctx, { 工程: outProj });
    assert.equal(comp.状态, 'passed');
    assert.ok(fs.existsSync(path.join(outProj, 'pages', 'ov_custom.html')));
    assert.ok(fs.existsSync(path.join(outProj, 'assets', 'hud_bg.png')));

    const outFilm = fs.readFileSync(path.join(outProj, 'film.html'), 'utf8');
    assert.ok(outFilm.includes('src="pages/ov_custom.html"'));
    assert.ok(outFilm.includes('#t=0.200,0.900'));
    assert.ok(outFilm.includes('#t=0.300,1.400'));

    const qc = auditOpenFilmProjectDir(outProj);
    assert.equal(qc.状态, 'passed', JSON.stringify(qc));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('HUD 模板光学精修保持确定性 frame(t)、零 rAF、双通道标记、v5 冰原深海高能全息与水晶 SFX 合成', () => {
  assert.ok(HUD_OPTICAL_TUNING.glowIntensity > 1.0);
  assert.ok(HUD_OPTICAL_TUNING.backdropBlurPx > 0);
  assert.equal(HUD_OPTICAL_TUNING.gridOpacity, 0);
  assert.ok(HUD_OPTICAL_TUNING.rimSweepPeriodSec > 0);
  assert.ok(HUD_OPTICAL_TUNING.collapseDurationSec > 0);
  assert.equal(HUD_OPTICAL_TUNING.showLikesDefault, true);
  assert.ok(HUD_THEMES.glacial && HUD_THEMES.copper && HUD_THEMES.brLive && HUD_THEMES.cyan && HUD_THEMES.gold && HUD_THEMES.crimson);

  const liveHtml = renderLiveHudPage({
    duration: 5,
    theme: 'gold',
    tuning: { tiltYDeg: 3.5, particleDensity: 0.8 },
    windows: [{ start: 0.2, end: 3.0, comments: [{ at: 0.5, msg: '测试', voiceVip: true }] }],
  });
  const sysHtml = renderSysBarPage({
    duration: 5,
    cues: [{ start: 0.5, end: 2.0, variant: 'warn', text: '警告', fromValue: 10, toValue: 99, unit: '%' }],
  });
  const locHtml = renderLocBadgePage({
    duration: 5,
    cues: [{ start: 0.2, end: 2.0, text: '冻林扇区' }],
  });
  const parHtml = renderParallax25dPage({
    duration: 4,
    cues: [{ start: 0, end: 4, bgSrc: '../assets/still.png' }],
  });

  const scriptCheckTmp = fs.mkdtempSync(path.join(TEST_BASE, '.hud-syntax-'));
  try {
    for (const [name, html] of [['live', liveHtml], ['sys', sysHtml], ['loc', locHtml], ['par', parHtml]]) {
      assert.ok(html.includes('window.film = {'), `${name} 缺少 window.film`);
      assert.ok(html.includes('frame(t)'), `${name} 缺少 frame(t)`);
      assert.ok(!html.includes('requestAnimationFrame'), `${name} 严禁使用 requestAnimationFrame`);
      assert.ok(!html.includes('Math.random('), `${name} 严禁使用 Math.random`);
      assert.ok(!html.includes('Date.now('), `${name} 严禁使用 Date.now`);
      assert.ok(html.includes('tabular-nums'), `${name} 应启用 tabular-nums`);
      assert.ok(html.includes('vendor/three.module.js'), `${name} 应挂载离线 Three.js`);
      assert.ok(html.includes('THREE.AdditiveBlending'), `${name} 应启用 Three.js AdditiveBlending 体积发光`);
      const sm = html.match(/<script type="module">([\s\S]*?)<\/script>/u);
      assert.ok(sm && sm[1], `${name} 缺少内联 module 脚本`);
      const tmpScript = path.join(scriptCheckTmp, `${name}.mjs`);
      fs.writeFileSync(tmpScript, sm[1], 'utf8');
      execFileSync(process.execPath, ['--check', tmpScript], { stdio: 'pipe' });
    }
  } finally {
    fs.rmSync(scriptCheckTmp, { recursive: true, force: true });
  }
  for (const html of [liveHtml, sysHtml, locHtml]) {
    assert.ok(html.includes('<!-- HUD_DUAL_PASS_V2 -->'));
    assert.ok(html.includes('data-pass'));
    assert.ok(html.includes('mix-blend-mode: screen'));
    assert.ok(html.includes('backdrop-filter:'));
    assert.ok(html.includes('rim-sweep-core'));
    assert.ok(html.includes('computeLifecycle'));
  }
  const liveDefaultHtml = renderLiveHudPage({
    duration: 5,
    windows: [{ start: 0.2, end: 3.0 }],
  });
  assert.ok(liveDefaultHtml.includes(HUD_THEMES.glacial.accentHex));
  assert.ok(liveDefaultHtml.includes('id="tempSep"') && liveDefaultHtml.includes('nationBadgeEl.style.display'));
  assert.ok(liveDefaultHtml.includes('公播直播 · 主角频道'));
  assert.ok(!liveDefaultHtml.includes('田啸'));
  assert.ok(!liveDefaultHtml.includes('CH-04') && !liveDefaultHtml.includes('CH-01'));
  assert.ok(liveHtml.includes(HUD_THEMES.gold.accentHex));
  assert.ok(liveHtml.includes('"tiltYDeg": 3.5'));
  assert.ok(liveHtml.includes('likesDock'));
  assert.ok(liveHtml.includes('cornerTL') && liveHtml.includes('cornerBR'));
  assert.ok(liveHtml.includes('syncOctPlateFrame'));
  assert.ok(!liveHtml.includes('updateRimSweep(liveFrameSvg'));
  assert.ok(liveHtml.includes('globeBaseMat') && liveHtml.includes('sphereArc'));
  assert.ok(liveHtml.includes('livePulseRing') && liveHtml.includes('#ff2644'));
  assert.ok(liveHtml.includes('globeRig') && liveHtml.includes('heartRig'));
  assert.ok(liveHtml.includes('soloDimWindows') && liveHtml.includes('GOLD_RIM_MOTES'));
  assert.ok(!liveHtml.includes('lensGaugeL') && !liveHtml.includes('globalScanHairline'));
  const liveBilingualHtml = renderLiveHudPage({
    duration: 5,
    tempText: '',
    windows: [{ start: 0.2, end: 3.0, comments: [{ at: 0.4, nation: '海东区', msg: 'テスト', sub: '测试译文', voiceVip: true, dur: 1.5 }] }],
  });
  assert.ok(liveBilingualHtml.includes('b-sub'));
  assert.ok(sysHtml.includes(HUD_THEMES.cyan.accentHex));
  assert.ok(sysHtml.includes('warnLockBrackets'));
  assert.ok(sysHtml.includes('font-size: 30px') && sysHtml.includes('font-size: 46px'));
  assert.ok(sysHtml.includes('sysEmblemFrag') && sysHtml.includes('toWorld(ix, iy, 0)'));
  assert.ok(!sysHtml.includes('-45deg') && !sysHtml.includes('updateRimSweep(frameSvg'));
  assert.ok(locHtml.includes('syncOpenCinemaFrame'));
  assert.ok(locHtml.includes('reticleOuter'));
  assert.ok(locHtml.includes('locEmblemFrag') && locHtml.includes('toWorld(rx, ry, 0)'));
  assert.ok(!locHtml.includes('IcosahedronGeometry') && !locHtml.includes('N64.'));
  assert.ok(locHtml.includes('场景定位') && locHtml.includes('时间推进') && locHtml.includes('人物档案'));
  assert.ok(locHtml.includes('安置区'), '地名含“选手家属安置区”等后缀时应优先识别为 location');

  const legacyLocHtml = renderLocBadgePage({
    duration: 5,
    subLabel: 'LOC.PIN // TELEMETRY',
    cues: [
      { start: 0.2, end: 1.5, text: '约一小时后' },
      { start: 2.0, end: 3.5, text: '龙国选手 · 孔敏', subLabel: '' },
    ],
  });
  assert.ok(!legacyLocHtml.includes('LOC.PIN // TELEMETRY'), '应自动清洗遗留英文默认 subLabel');
  assert.ok(legacyLocHtml.includes('"subLabel": null'), '遗留英文 subLabel 应归一化为 null 自动中文');
  assert.ok(legacyLocHtml.includes('"subLabel": ""'), '显式传空 subLabel 应保留空字符串以支持单行隐藏');

  // Verify muteDefaultSfx switch
  const mutedRes = deriveHudUiSfx([
    { type: 'live_hud', muteDefaultSfx: true, windows: [{ start: 0.2, end: 2.0 }] },
    { type: 'sys_bar', cues: [{ start: 0.5, end: 1.5, muteDefaultSfx: true }] },
  ]);
  assert.equal(mutedRes.cues.length, 0);

  // Verify crystalline procedural SFX synthesis outputs valid 48kHz stereo PCM WAV with clean headroom
  const sfxTemp = fs.mkdtempSync(path.join(TEST_BASE, '.hud-sfx-v2-'));
  try {
    for (const kind of ['hud_open', 'sys_chime', 'sys_warn', 'danmaku_ding']) {
      const wavPath = path.join(sfxTemp, `${kind}.wav`);
      ensureDefaultUiSfxWav(wavPath, kind);
      const buf = fs.readFileSync(wavPath);
      assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
      assert.equal(buf.readUInt32LE(24), 48000);
      assert.equal(buf.readUInt16LE(22), 2);
      let maxAbs = 0;
      for (let off = 44; off < buf.length; off += 2) {
        const v = Math.abs(buf.readInt16LE(off));
        if (v > maxAbs) maxAbs = v;
      }
      assert.ok(maxAbs > 1000 && maxAbs < 20000, `${kind} peak out of clean range: ${maxAbs}`);
    }
  } finally {
    fs.rmSync(sfxTemp, { recursive: true, force: true });
  }

  // C2: live_hud 倒角框按实际容器尺寸签名动态重算，不在字体加载前锁死宽度
  assert.ok(!liveHtml.includes('if (framesSynced) return'), 'live_hud 不得在字体加载前锁死 framesSynced');
  assert.ok(liveHtml.includes('livePlate.offsetWidth'), 'live_hud 应基于容器实际宽高签名重算倒角框');
  assert.ok(liveHtml.includes('ensureFrames(true)'), 'live_hud 字体加载完成后应强制重算倒角框');
  // C3: base pass 禁用透明底 backdrop-filter，且说明 combined 预览注释
  assert.ok(liveHtml.includes('html[data-pass="base"] .plate-bg'), 'base pass 应禁用 .plate-bg backdrop-filter');
  assert.ok(liveHtml.includes('iframe backdrop-filter does NOT pierce parent <video>'));
});

test('[P0-4 & C3] 双通道毛玻璃与发光合成在蒙版外零色偏/零亮度泄漏，且按窗口生效与限窗色彩转换', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-dualpass-'));
  try {
    const bgPath = path.join(temp, 'bg.mp4');
    const hudPath = path.join(temp, 'hud.mov');
    const glowPath = path.join(temp, 'glow.mp4');
    const compPath = path.join(temp, 'comp.mp4');

    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=2.0',
      '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '0',
      bgPath,
    ], { env: BINS.env });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black@0.0:s=640x360:r=24:d=1.0,format=rgba,drawbox=x=20:y=20:w=160:h=80:color=0x104080@0.8:t=fill',
      '-c:v', 'png',
      hudPath,
    ], { env: BINS.env });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=1.0,drawbox=x=20:y=20:w=160:h=80:color=0x2080ff:t=fill',
      '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '15',
      glowPath,
    ], { env: BINS.env });

    // C3: 按窗口独立判断 dualPass 与 backdropBlurPx（parallax 不被相邻 live_hud 拖入双通道）
    const dualPassMap = new Map([['ov_live', true], ['ov_parallax', false]]);
    const merged = mergeOverlayWindows([
      { start: 0.5, end: 1.5, pageId: 'ov_live', backdropBlurPx: 18 },
      { start: 1.7, end: 2.5, pageId: 'ov_parallax' },
    ], { gapSec: 0.5, dualPassByPageId: dualPassMap });
    assert.equal(merged.length, 2, 'dualPass 与单通道窗口不重叠时应保持分离');
    assert.equal(merged[0].dualPass, true);
    assert.equal(merged[0].backdropBlurPx, 18);
    assert.equal(merged[1].dualPass, false);

    // 校验 filtergraph 含窗口级 sigma（18 * 0.85 = 15.30）、trim 限窗分支、alphamerge（无 maskedmerge）
    const filters = buildOverlayCompositeFilterGraph({
      ovInputMap: [{ ov: merged[0], baseIdx: 1, glowIdx: 2 }],
      fps: 24,
    });
    const fgStr = filters.join(';');
    assert.ok(!fgStr.includes('maskedmerge'), '严禁再使用会触发 gray->yuv420p 色偏的 maskedmerge');
    assert.ok(fgStr.includes('alphamerge'), '应使用 alphamerge 合成毛玻璃与发光蒙版');
    assert.ok(fgStr.includes('gblur=sigma=15.30'), '应优先应用窗口自定义 backdropBlurPx');
    assert.ok(fgStr.includes('trim=start_frame=12:end_frame=36'), 'RGB 发光转换应仅作用于窗口活跃时段（整数帧切分）');
    assert.ok(fgStr.includes('concat=n=3:v=1:a=0'), '不重叠窗口应走 O(1) 内存分段 concat 路径');

    // 真实 FFmpeg 运行 dualPass 合成（无损编码验证像素级一致性）
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-i', bgPath,
      '-i', hudPath,
      '-i', glowPath,
      '-filter_complex', fgStr,
      '-map', '[vfinal]',
      '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '0',
      compPath,
    ], { env: BINS.env });

    // 1. 裁剪蒙版外区域（右下 300x200）与原底图逐帧比对 PSNR，断言零色度/亮度污染（PSNR >= 60 dB 或 inf）
    const parsePsnr = (stderrText) => {
      const m = stderrText.match(/PSNR\s+y:(\S+)\s+u:(\S+)\s+v:(\S+)\s+average:(\S+)/);
      assert.ok(m, `未能解析 FFmpeg PSNR 输出:\n${stderrText}`);
      const toNum = (s) => (s === 'inf' ? Infinity : Number(s));
      return { y: toNum(m[1]), u: toNum(m[2]), v: toNum(m[3]), avg: toNum(m[4]) };
    };
    const outRes = spawnSync(BINS.ffmpeg, [
      '-v', 'info',
      '-i', compPath,
      '-i', bgPath,
      '-filter_complex', '[0:v]crop=300:200:300:140[a];[1:v]crop=300:200:300:140[b];[a][b]psnr',
      '-f', 'null', '-',
    ], { env: BINS.env, encoding: 'utf8' });
    assert.equal(outRes.status, 0, outRes.stderr);
    const outPsnr = parsePsnr(outRes.stderr);
    assert.ok(outPsnr.y >= 60, `蒙版外 Y PSNR 应 >= 60 dB，实际 ${outPsnr.y}`);
    assert.ok(outPsnr.u >= 60, `蒙版外 U PSNR 应 >= 60 dB，实际 ${outPsnr.u}`);
    assert.ok(outPsnr.v >= 60, `蒙版外 V PSNR 应 >= 60 dB，实际 ${outPsnr.v}`);
    assert.ok(outPsnr.avg >= 60, `蒙版外平均 PSNR 应 >= 60 dB，实际 ${outPsnr.avg}`);

    // 2. 裁剪 HUD 区域（活跃窗内 0.6s-1.4s）确认毛玻璃+底板+发光确实叠加生效
    const inRes = spawnSync(BINS.ffmpeg, [
      '-v', 'info',
      '-i', compPath,
      '-i', bgPath,
      '-filter_complex', '[0:v]crop=160:80:20:20,trim=start=0.6:end=1.4,setpts=PTS-STARTPTS[a];[1:v]crop=160:80:20:20,trim=start=0.6:end=1.4,setpts=PTS-STARTPTS[b];[a][b]psnr',
      '-f', 'null', '-',
    ], { env: BINS.env, encoding: 'utf8' });
    assert.equal(inRes.status, 0, inRes.stderr);
    const inPsnr = parsePsnr(inRes.stderr);
    assert.ok(inPsnr.avg < 35, `HUD 活跃区域应发生明显合成变化，实际 PSNR=${inPsnr.avg}`);

    // 3. C3: 30fps 工程经 编译时间线 透传 fps 与窗口级 backdropBlurPx 到 HUD 页及 compiled_plan.json
    const proj30 = path.join(temp, 'ep_30fps');
    makeTestVideo(path.join(proj30, 'raw', 's1.mp4'), { width: 1920, height: 1080, fps: 30, dur: 1.5 });
    makeToneWav(path.join(proj30, 'raw', 'v1.wav'), 1.0, 440, 48000);
    fs.writeFileSync(path.join(proj30, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_30FPS',
      fps: 30,
      width: 1920,
      height: 1080,
      shots: [{ id: 'S01', mode: 'direct', video: { src: 'raw/s1.mp4', in: 0, out: 1.5, muted: true }, voice: { id: 'v1', src: 'raw/v1.wav' } }],
      overlays: [{
        id: 'ov_live_30',
        type: 'live_hud',
        tuning: { backdropBlurPx: 20 },
        windows: [{ start: 0.1, end: 1.0, comments: [{ at: 0.3, msg: '30fps测试' }] }],
      }],
      audioTracks: {},
    }, null, 2));
    await 编译时间线({ id: 'TEST_30FPS', dir: temp }, { 工程: proj30 });
    const hud30Html = fs.readFileSync(path.join(proj30, 'pages', 'ov_live_30.html'), 'utf8');
    assert.ok(hud30Html.includes('"fps": 30'), '编译时间线应透传 30fps 到 HUD 模板');
    const plan30 = 读JSON(path.join(proj30, '.pipeline-cache', 'compiled_plan.json'));
    assert.equal(plan30.overlayRenderSpecs[0].pageId, 'ov_live_30');
    assert.equal(plan30.overlayRenderSpecs[0].backdropBlurPx, 20);

    // 4. 多窗口累计点赞防回退逻辑验证
    const multiWinHtml = renderLiveHudPage({
      duration: 20,
      fps: 24,
      baseLikesWan: 100.0,
      windows: [
        { id: 'W1', start: 1, end: 6, comments: [] },
        { id: 'W2', start: 10, end: 15, baseLikesWan: 130.0, comments: [] },
      ],
    });
    assert.ok(multiWinHtml.includes('priorActiveSec'), 'HUD 模板应累加前序窗口时长防止点赞数跨窗回退');
    assert.ok(multiWinHtml.includes('w.baseLikesWan'), 'HUD 模板应支持窗口级 baseLikesWan 覆盖');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('[回归] 混剪 yuvj420p(pc) 静帧占位片与 yuv420p(tv) 视频在双通道叠层后零重配丢帧', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-range-norm-'));
  try {
    const projDir = path.join(temp, 'ep_mixed_range');
    fs.mkdirSync(path.join(projDir, 'raw'), { recursive: true });
    const vTv1 = path.join(projDir, 'raw', 'tv1.mp4');
    const vPc = path.join(projDir, 'raw', 'pc_still.mp4');
    const vTv2 = path.join(projDir, 'raw', 'tv2.mp4');
    const wavPath = path.join(projDir, 'raw', 'vo.wav');

    makeTestVideo(vTv1, { width: 1920, height: 1080, fps: 24, dur: 1.5 });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=24:d=1.5',
      '-vf', 'scale=out_color_matrix=bt709:out_range=pc,format=yuvj420p',
      '-c:v', 'libx264', '-crf', '18', '-color_range', 'pc', '-colorspace', 'bt709',
      vPc,
    ], { env: BINS.env });
    makeTestVideo(vTv2, { width: 1920, height: 1080, fps: 24, dur: 1.5 });
    makeToneWav(wavPath, 4.0, 440, 48000);

    fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_MIXED_RANGE',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S01', mode: 'direct', video: { src: 'raw/tv1.mp4', in: 0, out: 1.5, muted: true } },
        { id: 'S02', mode: 'direct', video: { src: 'raw/pc_still.mp4', in: 0, out: 1.5, muted: true } },
        { id: 'S03', mode: 'direct', video: { src: 'raw/tv2.mp4', in: 0, out: 1.5, muted: true } },
      ],
      audioTracks: {
        vo: [{ id: 'v0', src: 'raw/vo.wav', at: 0.1, volume: 1 }],
      },
      overlays: [],
      subtitles: [],
    }, null, 2));

    await 标准化媒体({ id: 'TEST_RANGE', dir: temp }, { 工程: projDir, 档位: 'preview' });
    await 编译时间线({ id: 'TEST_RANGE', dir: temp }, { 工程: projDir });
    const normPlan = 读JSON(path.join(projDir, '.pipeline-cache', 'compiled_plan.json'));
    for (const s of normPlan.solvedShots) {
      const p = probeMedia(BINS.ffprobe, s.absVideoPath, BINS.env);
      assert.equal(p.colorRange, 'tv', `${s.id} 标准化后必须统一为 tv range，实际 ${p.colorRange} (${p.pixFmt})`);
      assert.equal(p.pixFmt, 'yuv420p', `${s.id} 标准化后必须为 yuv420p，实际 ${p.pixFmt}`);
    }

    // 真实拼接并叠加晚启动 dualPass 窗口（第 3 段 3.2s-4.2s），验证零丢帧且视频从 0.000s 起播
    const res = await 渲染时间线({ id: 'TEST_RANGE', dir: temp }, { 工程: projDir, 档位: 'preview', 跳过验收: true });
    const baseProbe = probeMedia(BINS.ffprobe, path.join(projDir, '.pipeline-cache', 'base_video_only.mp4'), BINS.env);
    assert.equal(baseProbe.colorRange, 'tv');
    const hudPath = path.join(temp, 'hud_late.mov');
    const glowPath = path.join(temp, 'glow_late.mp4');
    const compPath = path.join(temp, 'comp_late.mp4');
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1920x1080:r=24:d=1.0,format=rgba,drawbox=x=40:y=40:w=200:h=80:color=0x104080@0.8:t=fill',
      '-c:v', 'png',
      hudPath,
    ], { env: BINS.env });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:r=24:d=1.0,drawbox=x=40:y=40:w=200:h=80:color=0x2080ff:t=fill',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '18',
      glowPath,
    ], { env: BINS.env });
    const fg = buildOverlayCompositeFilterGraph({
      ovInputMap: [{ ov: { start: 3.2, end: 4.2, dualPass: true, backdropBlurPx: 14 }, baseIdx: 1, glowIdx: 2 }],
      fps: 24,
    }).join(';');
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-i', path.join(projDir, '.pipeline-cache', 'base_video_only.mp4'),
      '-i', hudPath,
      '-i', glowPath,
      '-filter_complex', fg,
      '-map', '[vfinal]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv',
      compPath,
    ], { env: BINS.env });
    const compProbe = probeMedia(BINS.ffprobe, compPath, BINS.env);
    assert.ok(compProbe.videoStartTime <= 0.1, `混剪合成视频流应从 0s 起播，实际 ${compProbe.videoStartTime}s`);
    assert.ok(compProbe.videoDuration >= 4.2, `混剪合成视频流时长应 >= 4.2s（不得丢弃前段），实际 ${compProbe.videoDuration}s`);
    assert.equal(res.状态, 'passed');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('--强制超分 与 --强制超分镜头 保护原生真1080p、前置2/3防4K缩尺并复用超分缓存', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-force-up-'));
  try {
    const proj = path.join(temp, 'ep_force');
    const lowSrc = path.join(proj, 'raw', 'seedance_720.mp4');
    const softSrc = path.join(proj, 'raw', 'magic_soft_1080.mp4');
    const magiSrc = path.join(proj, 'raw', 'magi2_1080.mp4');
    makeTestVideo(lowSrc, { width: 1280, height: 720, fps: 24, dur: 1.0 });
    makeTestVideo(softSrc, { width: 1920, height: 1080, fps: 24, dur: 1.0 });
    makeTestVideo(magiSrc, { width: 1920, height: 1080, fps: 24, dur: 1.0 });

    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_FORCE',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S720', mode: 'direct', video: { src: 'raw/seedance_720.mp4', in: 0, out: 1.0, muted: true } },
        { id: 'SSOFT', mode: 'direct', video: { src: 'raw/magic_soft_1080.mp4', in: 0, out: 1.0, muted: true } },
        { id: 'SMAGI', mode: 'direct', video: { src: 'raw/magi2_1080.mp4', in: 0, out: 1.0, muted: true } },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    const fakeTopazBin = BINS.ffmpeg;
    const topazCalls = [];
    const mockRunExec = async (bin, args, opts) => {
      if (bin === fakeTopazBin && args.some(a => String(a).includes('tvai_up='))) {
        const vfArg = args[args.indexOf('-vf') + 1];
        const inFile = args[args.indexOf('-i') + 1];
        const outFile = args[args.length - 1];
        topazCalls.push({ inFile: path.basename(inFile), vfArg });
        const cleanVf = vfArg.replace(/tvai_up=[^,]+,/u, 'eq=brightness=0.02,');
        return runExec(BINS.ffmpeg, ['-y', '-v', 'error', '-i', inFile, '-vf', cleanVf, '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-an', outFile], opts);
      }
      return runExec(bin, args, opts);
    };

    const ctx = { id: 'TEST_FORCE', dir: temp };
    const binsOverride = { ...BINS, topazFfmpeg: fakeTopazBin };

    // 1. 常规 master + 首次编译：仅 S720 走 Topaz，SSOFT(含 magic 字样但不误判为 magi) / SMAGI 走 passthrough
    const r1 = await 标准化媒体(ctx, { 工程: proj, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(r1.统计.超分片段数, 1);
    assert.equal(topazCalls.length, 1);
    assert.equal(topazCalls[0].inFile, 'seedance_720.mp4');
    await 编译时间线(ctx, { 工程: proj, _bins: binsOverride });
    const preForceClipBuf = fs.readFileSync(path.join(proj, 'assets', 'clip_SSOFT.mp4'));

    // 2. 不改 timeline.json 直接跑 渲染时间线 --强制超分镜头 SSOFT：S720 缓存跳过；SMAGI 原生真 1080p 被保护；仅显式指定的 SSOFT 触发前缩 2/3 超分（不再按 <4.5Mbps 误伤 2D 国漫真 1080p）
    topazCalls.length = 0;
    const renderForce = await 渲染时间线(ctx, {
      工程: proj,
      档位: 'master',
      强制超分镜头: 'SSOFT',
      跳过验收: true,
      _bins: binsOverride,
      _runExec: mockRunExec,
    });
    assert.equal(renderForce.状态, 'passed');
    assert.equal(renderForce.档位, 'preview');
    assert.match(renderForce.档位降级提示 || '', /--跳过验收.*preview/u);
    assert.equal(topazCalls.length, 1, '720p 应命中缓存、未指定原生 1080p 被保护，仅显式指定 SSOFT 触发');
    assert.equal(topazCalls[0].inFile, 'magic_soft_1080.mp4');
    assert.ok(topazCalls[0].vfArg.includes('scale=trunc(iw/3)*2:trunc(ih/3)*2:flags=area,tvai_up=model=prob-4:scale=2'));

    // 3. 再次传普通 --档位 master（不带 --强制超分）：SSOFT 应自动复用已有 topaz-prob4 缓存而不回退，且 assets/clip_SSOFT.mp4 已同步为新超分产物
    topazCalls.length = 0;
    const r3 = await 标准化媒体(ctx, { 工程: proj, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazCalls.length, 0);
    assert.equal(r3.统计.视频跳过数, 3);
    const mf = 读JSON(r3.缓存清单);
    assert.equal(mf.resolvedRefs.videos.SSOFT.upscaledBy, 'topaz-prob4');
    const postForceClipBuf = fs.readFileSync(path.join(proj, 'assets', 'clip_SSOFT.mp4'));
    const expectedUpscaledBuf = fs.readFileSync(path.join(proj, mf.resolvedRefs.videos.SSOFT.outputRel));
    assert.equal(Buffer.compare(postForceClipBuf, expectedUpscaledBuf), 0, '渲染时间线 --强制超分 必须同步重编译刷新 assets/clip_SSOFT.mp4');
    assert.notEqual(Buffer.compare(preForceClipBuf, postForceClipBuf), 0, '强制超分前后切片内容应更新为新超分底片');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('画布 刷新预览 支持 --演练 0写盘、跳过备份淘汰与幂等生成相对路径 00 预览.json', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.preview-refresh-'));
  try {
    const tfDir = path.join(temp, '生产过程', '制作准备', '2026-12-05_Toonflow测试');
    fs.mkdirSync(path.join(tfDir, '回片审看_EP6'), { recursive: true });
    fs.mkdirSync(path.join(tfDir, '回片审看_EP6_备份'), { recursive: true });
    fs.mkdirSync(path.join(tfDir, '已完结画布'), { recursive: true });
    fs.mkdirSync(path.join(tfDir, '01_成片', '定稿成片'), { recursive: true });
    fs.writeFileSync(path.join(tfDir, '回片审看_EP6', 'seg01.mp4'), 'stub');
    fs.writeFileSync(path.join(tfDir, '回片审看_EP6', 'vo01.wav'), 'stub');
    fs.writeFileSync(path.join(tfDir, '回片审看_EP6_备份', 'old.mp4'), 'stub');
    fs.writeFileSync(path.join(tfDir, '01_成片', '定稿成片', 'EP06_master.mp4'), 'stub');

    assert.equal(isIgnoredPreviewSubdir(''), true);
    assert.equal(isIgnoredPreviewSubdir('assets/123'), true);
    assert.equal(isIgnoredPreviewSubdir('已完结画布'), true);
    assert.equal(isIgnoredPreviewSubdir('01_成片'), true);
    assert.equal(isIgnoredPreviewSubdir('01_成片/定稿成片'), true);
    assert.equal(isIgnoredPreviewSubdir('01_成片/成片母版'), true);
    assert.equal(isIgnoredPreviewSubdir('回片审看_EP6_备份'), true);
    assert.equal(isIgnoredPreviewSubdir('回片/OiiOii'), false);
    assert.equal(isIgnoredPreviewSubdir('02_回片/第10集'), false);

    const ctx = { id: 'PREV01', dir: temp };
    const dry = 刷新画布预览(ctx, { 演练: true });
    assert.equal(dry.新建画布数, 1);
    assert.equal(dry.新增挂载节点数, 2);
    assert.equal(fs.existsSync(path.join(tfDir, '回片审看_EP6', '00 预览.json')), false);

    const real = 刷新画布预览(ctx, {});
    assert.equal(real.新建画布数, 1);
    assert.equal(real.新增挂载节点数, 2);
    assert.equal(fs.existsSync(path.join(tfDir, '01_成片', '定稿成片', '00 预览.json')), false);
    const prevJson = 读JSON(path.join(tfDir, '回片审看_EP6', '00 预览.json'));
    assert.equal(prevJson.toonflowCanvas, true);
    assert.equal(prevJson.nodes.length, 2);
    assert.equal(prevJson.nodes[0].data.outputs.video.value.url, '回片审看_EP6/seg01.mp4');
    assert.equal(prevJson.nodes[1].data.outputs.audio.value.url, '回片审看_EP6/vo01.wav');

    const second = 刷新画布预览(ctx, {});
    assert.equal(second.新建画布数, 0);
    assert.equal(second.更新画布数, 0);
    assert.equal(second.新增挂载节点数, 0);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Topaz master 超分保留原片同步音轨（同区间 atrim、丢尾帧 apad 对齐与旧 v3 缓存自动刷新）', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-topaz-audio-'));
  try {
    const proj = path.join(temp, 'ep_topaz_aud');
    const longSrc = path.join(proj, 'raw', 'seedance_long_720.mp4');
    const dropSrc = path.join(proj, 'raw', 'seedance_drop_720.mp4');
    const muteSrc = path.join(proj, 'raw', 'seedance_mute_720.mp4');
    const softSrc = path.join(proj, 'raw', 'soft_unmuted_1080.mp4');
    makeTestVideo(longSrc, { width: 1280, height: 720, fps: 24, dur: 6.0, audioSr: 32000 });
    makeTestVideo(dropSrc, { width: 1280, height: 720, fps: 24, dur: 1.5, audioSr: 44100 });
    makeTestVideo(muteSrc, { width: 1280, height: 720, fps: 24, dur: 1.5, color: 'darkgreen', audioSr: 44100 });
    makeTestVideo(softSrc, { width: 1920, height: 1080, fps: 24, dur: 1.0, audioSr: 44100 });

    // Pre-seed stale v3 muted upscaled cache for soft_unmuted_1080.mp4 (must NOT be reused)
    const staleRel = '.pipeline-cache/media/v_legacy_v3_silent.mp4';
    const staleAbs = path.join(proj, staleRel);
    makeTestVideo(staleAbs, { width: 1920, height: 1080, fps: 24, dur: 1.0, audioSr: 0 });
    fs.writeFileSync(path.join(proj, '.pipeline-cache', 'manifest.json'), JSON.stringify({
      schemaVersion: '1.0',
      entries: {
        legacy_v3_silent: {
          kind: 'video',
          cacheKind: 'video_v3_filter_trim_bt709_tv',
          cacheKey: 'legacy_v3_silent',
          upscaledBy: 'topaz-prob4',
          srcSha256: 文件摘要(softSrc).sha256,
          trimStart: 0,
          trimEnd: probeMedia(BINS.ffprobe, softSrc, BINS.env).duration,
          width: 1920,
          height: 1080,
          targetFps: 24,
          muted: false,
          retime: 'preserve_sync',
          outputRel: staleRel,
          outputSha256: 文件摘要(staleAbs).sha256,
        },
      },
    }, null, 2));

    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_TOPAZ_AUD',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        // 6.0s -> [1.5, 2.5] triggers needWindowTrim (5.0s > 4.0s)
        { id: 'S_KEEP', mode: 'direct', video: { src: 'raw/seedance_long_720.mp4', in: 1.5, out: 2.5, muted: false } },
        { id: 'S_DROP', mode: 'direct', video: { src: 'raw/seedance_drop_720.mp4', in: 0, out: 1.5, muted: false } },
        { id: 'S_MUTE', mode: 'direct', video: { src: 'raw/seedance_mute_720.mp4', in: 0, out: 1.5, muted: true } },
        { id: 'S_SOFT', mode: 'direct', video: { src: 'raw/soft_unmuted_1080.mp4', in: 0, out: 1.0, muted: false } },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    const fakeTopazBin = BINS.ffmpeg;
    const secondPassArgs = [];
    const mockRunExec = async (bin, args, opts) => {
      if (bin === fakeTopazBin && args.some(a => String(a).includes('tvai_up='))) {
        const vfArg = args[args.indexOf('-vf') + 1];
        const inFile = args[args.indexOf('-i') + 1];
        const outFile = args[args.length - 1];
        const cleanVf = vfArg.replace(/tvai_up=[^,]+,/u, 'eq=brightness=0.01,');
        const extra = [];
        if (path.basename(inFile) === 'seedance_drop_720.mp4') {
          // Simulate Topaz dropping 1 trailing frame (36 -> 35 frames)
          extra.push('-frames:v', '35');
        }
        return runExec(BINS.ffmpeg, ['-y', '-v', 'error', '-i', inFile, '-vf', cleanVf, ...extra, '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-an', outFile], opts);
      }
      if (bin === BINS.ffmpeg && args.some(a => String(a).endsWith('.mp4'))) {
        secondPassArgs.push(args.map(String));
      }
      return runExec(bin, args, opts);
    };

    const res = await 标准化媒体(
      { id: 'TEST_TA', dir: temp },
      { 工程: proj, 档位: 'master', _bins: { ...BINS, topazFfmpeg: fakeTopazBin }, _runExec: mockRunExec },
    );
    assert.equal(res.统计.视频处理数, 4, '旧 v3 静音缓存不得被复用，4 镜均应重新标准化');
    assert.equal(res.统计.超分片段数, 3);

    const mf = 读JSON(res.缓存清单);
    const keepEntry = mf.resolvedRefs.videos.S_KEEP;
    const dropEntry = mf.resolvedRefs.videos.S_DROP;
    const muteEntry = mf.resolvedRefs.videos.S_MUTE;
    const softEntry = mf.resolvedRefs.videos.S_SOFT;
    assert.equal(keepEntry.cacheKind, 'video_v4_topaz_keep_audio_bt709_tv');
    assert.notEqual(softEntry.cacheKey, 'legacy_v3_silent');

    const keepProbe = probeMedia(BINS.ffprobe, path.join(proj, keepEntry.outputRel), BINS.env);
    assert.equal(keepProbe.hasAudio, true, '未静音 Topaz 超分片必须保留同步音轨');
    assert.equal(keepProbe.sampleRate, 48000);
    assert.equal(keepProbe.channels, 2);
    assert.ok(Math.abs(keepProbe.duration - 2.0) < 0.12, `预裁窗口 [1.0, 3.0] 音画时长应约 2.0s，实际 ${keepProbe.duration}`);

    const dropProbe = probeMedia(BINS.ffprobe, path.join(proj, dropEntry.outputRel), BINS.env);
    assert.equal(dropProbe.hasAudio, true);
    assert.equal(dropProbe.sampleRate, 48000);
    assert.equal(dropProbe.channels, 2);
    assert.ok(Math.abs(dropProbe.duration - 1.5) < 0.12, `补尾后时长应贴近 1.5s 不膨胀，实际 ${dropProbe.duration}`);

    const muteProbe = probeMedia(BINS.ffprobe, path.join(proj, muteEntry.outputRel), BINS.env);
    assert.equal(muteProbe.hasAudio, false, 'muted: true 镜头仍应保持无音轨');

    const softProbe = probeMedia(BINS.ffprobe, path.join(proj, softEntry.outputRel), BINS.env);
    assert.equal(softProbe.hasAudio, true, '刷新旧 v3 缓存后未静音 1080p 必须保留原片音轨');

    const keepCmd = secondPassArgs.find(a => a[a.length - 1].endsWith(path.basename(keepEntry.outputRel)));
    assert.ok(keepCmd.includes('-map') && keepCmd.includes('0:v:0') && keepCmd.includes('1:a:0'));
    const keepAf = keepCmd[keepCmd.indexOf('-af') + 1];
    assert.match(keepAf, /atrim=start=1:end=3,asetpts=PTS-STARTPTS/);

    const dropCmd = secondPassArgs.find(a => a[a.length - 1].endsWith(path.basename(dropEntry.outputRel)));
    const dropVf = dropCmd[dropCmd.indexOf('-vf') + 1];
    const dropAf = dropCmd[dropCmd.indexOf('-af') + 1];
    assert.ok(dropVf.includes('tpad=stop_mode=clone:stop_duration='), dropVf);
    assert.ok(dropAf.includes('apad=pad_dur=') && dropAf.includes('atrim=0:'), dropAf);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('24fps 整数帧网格零累计漂移与 audioTracks/overlays 相对锚点 (anchorShotId + offsetSec)', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-frame-anchor-'));
  try {
    const proj = path.join(temp, 'ep_grid');
    makeTestVideo(path.join(proj, 'raw', 'base.mp4'), { width: 1920, height: 1080, fps: 24, dur: 3.0 });
    makeToneWav(path.join(proj, 'raw', 'sfx_rel.wav'), 2.0, 520, 48000);
    makeToneWav(path.join(proj, 'raw', 'sfx_abs.wav'), 0.4, 660, 48000);

    // 6 shots each 29 frames (29/24 = 1.208333s, frames % 3 === 2 -> old .toFixed(3) dropped 1 frame/shot = -0.25s drift)
    const makeTimeline = (s1Dur) => ({
      schemaVersion: '1.0',
      episodeId: 'EP_GRID',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S01', mode: 'direct', duration: s1Dur, video: { src: 'raw/base.mp4', in: 0, out: 3.0, muted: true } },
        { id: 'S02', mode: 'direct', duration: 29 / 24, video: { src: 'raw/base.mp4', in: 0, out: 2.0, muted: true } },
        { id: 'S03', mode: 'direct', duration: 29 / 24, video: { src: 'raw/base.mp4', in: 0, out: 2.0, muted: true } },
        { id: 'S04', mode: 'direct', duration: 29 / 24, video: { src: 'raw/base.mp4', in: 0, out: 2.0, muted: true } },
        { id: 'S05', mode: 'direct', duration: 29 / 24, video: { src: 'raw/base.mp4', in: 0, out: 2.0, muted: true } },
        { id: 'S06', mode: 'direct', duration: 29 / 24, video: { src: 'raw/base.mp4', in: 0, out: 2.0, muted: true } },
      ],
      overlays: [
        {
          id: 'ov_loc',
          type: 'loc_badge',
          cues: [
            // duration 5.0s exceeds S02 (1.208333s) -> must clamp to S02.endAt automatically
            { id: 'loc_s2', anchorShotId: 'S02', offsetSec: 0.1, duration: 5.0, text: '冻林营地' },
            // Migrated from legacy absolute {start:1.0, end:1.6} with stale end left behind -> must inherit 0.6s span instead of stalling at 1.6s
            { id: 'loc_migrated_span', anchorShotId: 'S04', offsetSec: 0.1, start: 1.0, end: 1.6, text: '迁移继承时长' },
            // Migrated with only stale absolute end (no start/duration) -> must ignore stale end and close at S05.endAt
            { id: 'loc_migrated_end_only', anchorShotId: 'S05', offsetSec: 0.1, end: 0.5, text: '迁移忽略旧尾' },
            { id: 'loc_abs', start: 0.2, end: 0.8, text: '绝对时间角标' },
          ],
        },
        {
          id: 'ov_sys',
          type: 'sys_bar',
          cues: [{ id: 'sys_s3', anchorShotId: 'S03', offsetSec: 0.15, endAnchorShotId: 'S04', offsetEnd: -0.05, text: '跨镜提示' }],
        },
      ],
      audioTracks: {
        sfx: [
          { id: 'sfx_anchored', src: 'raw/sfx_rel.wav', anchorShotId: 'S03', offsetSec: 0.2, clampToShotEnd: true, volume: 0.8 },
          { id: 'sfx_legacy_abs', src: 'raw/sfx_abs.wav', at: 0.5, volume: 0.8 },
        ],
      },
      subtitles: [
        { start: 0.1, end: 0.7, text: '绝对字幕' },
        { anchorShotId: 'S03', offsetSec: 0.1, duration: 0.8, text: '锚点时长字幕' },
        { anchorShotId: 'S04', offsetSec: 0.05, endAnchorShotId: 'S05', offsetEnd: -0.05, text: '跨镜锚点字幕' },
      ],
    });

    const ctx = { id: 'TEST_GRID', dir: temp };
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(makeTimeline(29 / 24), null, 2));
    await 编译时间线(ctx, { 工程: proj });
    const plan1 = 读JSON(path.join(proj, '.pipeline-cache', 'compiled_plan.json'));
    assert.equal(plan1.totalFrames, 174);
    assert.equal(plan1.totalDuration, 7.25);
    assert.equal(plan1.solvedShots[1].startFrame, 29);
    assert.equal(plan1.solvedShots[2].startFrame, 58);

    // Render base video only (overlays cleared in sub-project to skip Chromium) and verify exact 174 frames
    const projFrames = path.join(temp, 'ep_frames_only');
    makeTestVideo(path.join(projFrames, 'raw', 'base.mp4'), { width: 1920, height: 1080, fps: 24, dur: 3.0 });
    const tlNoOv = makeTimeline(29 / 24);
    tlNoOv.overlays = [];
    tlNoOv.audioTracks = {};
    fs.writeFileSync(path.join(projFrames, 'timeline.json'), JSON.stringify(tlNoOv, null, 2));
    await 渲染时间线(ctx, { 工程: projFrames, 档位: 'preview', 跳过验收: true });
    const baseProbe = probeMedia(BINS.ffprobe, path.join(projFrames, '.pipeline-cache', 'base_video_only.mp4'), BINS.env);
    assert.equal(baseProbe.videoFrames, 174, `6×29 帧拼接必须严格输出 174 帧零丢帧，实际 ${baseProbe.videoFrames}`);

    // Verify anchor calculation & clamping before shifting S01
    const s2End1 = plan1.solvedShots[1].endAt;
    const s3At1 = plan1.solvedShots[2].at;
    const s3End1 = plan1.solvedShots[2].endAt;
    const loc1 = plan1.locBadgeCues.find(c => c.id === 'loc_s2');
    assert.ok(Math.abs(loc1.start - (plan1.solvedShots[1].at + 0.1)) < 1e-5);
    assert.ok(Math.abs(loc1.end - s2End1) < 1e-5, 'loc_badge 相对锚点默认应跟随所属镜头切点收尾');
    const locSpan1 = plan1.locBadgeCues.find(c => c.id === 'loc_migrated_span');
    assert.ok(Math.abs(locSpan1.start - (plan1.solvedShots[3].at + 0.1)) < 1e-5);
    assert.ok(Math.abs((locSpan1.end - locSpan1.start) - 0.6) < 1e-5, 'anchorShotId 残留旧 start/end 应继承原跨度 0.6s');
    const locEndOnly1 = plan1.locBadgeCues.find(c => c.id === 'loc_migrated_end_only');
    assert.ok(Math.abs(locEndOnly1.start - (plan1.solvedShots[4].at + 0.1)) < 1e-5);
    assert.ok(Math.abs(locEndOnly1.end - plan1.solvedShots[4].endAt) < 1e-5, 'anchorShotId 仅残留旧 end 应忽略旧值收齐所属镜头切点');
    const sfxRel1 = plan1.audioEvents.find(a => a.id === 'sfx_anchored');
    assert.ok(Math.abs(sfxRel1.at - (s3At1 + 0.2)) < 1e-5);
    assert.ok(Math.abs((sfxRel1.at + sfxRel1.duration) - s3End1) < 1e-5, 'clampToShotEnd 应将外挂音轨裁齐镜头切点');

    const parseVttWindow = (vttText, lineText) => {
      const blocks = vttText.split(/\r?\n\r?\n/);
      const b = blocks.find(x => x.includes(lineText));
      assert.ok(b, `VTT 应包含 ${lineText}`);
      const m = b.match(/(\d+):(\d+):(\d+)\.(\d+)\s*-->\s*(\d+):(\d+):(\d+)\.(\d+)/);
      assert.ok(m);
      const toS = (h, min, s, ms) => Number(h) * 3600 + Number(min) * 60 + Number(s) + Number(ms) / 1000;
      return { start: toS(m[1], m[2], m[3], m[4]), end: toS(m[5], m[6], m[7], m[8]) };
    };
    const vtt1 = fs.readFileSync(path.join(proj, plan1.vttRel), 'utf8');
    const subAbs1 = parseVttWindow(vtt1, '绝对字幕');
    const subDur1 = parseVttWindow(vtt1, '锚点时长字幕');
    const subSpan1 = parseVttWindow(vtt1, '跨镜锚点字幕');
    assert.ok(Math.abs(subDur1.start - (s3At1 + 0.1)) < 0.002);
    assert.ok(Math.abs(subDur1.end - (s3At1 + 0.9)) < 0.002);
    assert.ok(Math.abs(subSpan1.start - (plan1.solvedShots[3].at + 0.05)) < 0.002);
    assert.ok(Math.abs(subSpan1.end - (plan1.solvedShots[4].endAt - 0.05)) < 0.002);

    // Extend S01 by +1.5s (+36 frames) -> relative anchors (audio, overlays, subtitles) shift +1.5s, absolute entries stay fixed
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(makeTimeline((29 + 36) / 24), null, 2));
    await 编译时间线(ctx, { 工程: proj });
    const plan2 = 读JSON(path.join(proj, '.pipeline-cache', 'compiled_plan.json'));
    assert.equal(plan2.totalFrames, 210);
    const loc2 = plan2.locBadgeCues.find(c => c.id === 'loc_s2');
    const locSpan2 = plan2.locBadgeCues.find(c => c.id === 'loc_migrated_span');
    const locEndOnly2 = plan2.locBadgeCues.find(c => c.id === 'loc_migrated_end_only');
    const locAbs2 = plan2.locBadgeCues.find(c => c.id === 'loc_abs');
    assert.ok(Math.abs((loc2.start - loc1.start) - 1.5) < 1e-5);
    assert.ok(Math.abs((loc2.end - loc1.end) - 1.5) < 1e-5);
    assert.ok(Math.abs((locSpan2.start - locSpan1.start) - 1.5) < 1e-5);
    assert.ok(Math.abs((locSpan2.end - locSpan1.end) - 1.5) < 1e-5, '继承跨度角标改前镜时长后应整体平移不卡死');
    assert.ok(Math.abs((locEndOnly2.start - locEndOnly1.start) - 1.5) < 1e-5);
    assert.ok(Math.abs((locEndOnly2.end - locEndOnly1.end) - 1.5) < 1e-5);
    assert.equal(locAbs2.start, 0.2);
    const sfxRel2 = plan2.audioEvents.find(a => a.id === 'sfx_anchored');
    const sfxAbs2 = plan2.audioEvents.find(a => a.id === 'sfx_legacy_abs');
    assert.ok(Math.abs((sfxRel2.at - sfxRel1.at) - 1.5) < 1e-5);
    assert.equal(sfxAbs2.at, 0.5);
    const vtt2 = fs.readFileSync(path.join(proj, plan2.vttRel), 'utf8');
    const subAbs2 = parseVttWindow(vtt2, '绝对字幕');
    const subDur2 = parseVttWindow(vtt2, '锚点时长字幕');
    const subSpan2 = parseVttWindow(vtt2, '跨镜锚点字幕');
    assert.equal(subAbs2.start, subAbs1.start);
    assert.ok(Math.abs((subDur2.start - subDur1.start) - 1.5) < 0.002);
    assert.ok(Math.abs((subDur2.end - subDur1.end) - 1.5) < 0.002);
    assert.ok(Math.abs((subSpan2.start - subSpan1.start) - 1.5) < 0.002);
    assert.ok(Math.abs((subSpan2.end - subSpan1.end) - 1.5) < 0.002);

    // Shrinking anchor shot below offsetSec with clampToShotEnd must skip 0s clip cleanly (no orphan asset, no unclipped full playback)
    const zeroClipTl = makeTimeline(1.0);
    zeroClipTl.overlays = [];
    zeroClipTl.subtitles = [];
    zeroClipTl.shots = [{ id: 'S01', mode: 'direct', duration: 0.4, video: { src: 'raw/base.mp4', in: 0, out: 1.0, muted: true } }];
    zeroClipTl.audioTracks = {
      sfx: [{ id: 'sfx_zeroed', src: 'raw/sfx_rel.wav', anchorShotId: 'S01', offsetSec: 0.5, clampToShotEnd: true, volume: 0.8 }],
    };
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(zeroClipTl, null, 2));
    await 编译时间线(ctx, { 工程: proj });
    const zeroPlan = 读JSON(path.join(proj, '.pipeline-cache', 'compiled_plan.json'));
    assert.equal(zeroPlan.audioEvents.length, 0, '裁切后时长 <= 0 的外挂音频应跳过不得写入 audioEvents');
    assert.equal(fs.existsSync(path.join(proj, 'assets', 'sfx_sfx_zeroed.wav')), false, '跳过的 0s 音频不得在 assets/ 留下孤立文件');

    // Unknown anchorShotId must fail fast instead of silently shifting to 0s
    const badTl = makeTimeline(1.0);
    badTl.audioTracks.sfx = [{ id: 'bad', src: 'raw/sfx_rel.wav', anchorShotId: 'S999', offsetSec: 0 }];
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(badTl, null, 2));
    await assert.rejects(() => 编译时间线(ctx, { 工程: proj }), /不存在的锚点镜头.*S999/);

    // Invalid subtitle windows (e.g. non-positive duration / missing bounds) must be filtered out instead of writing NaN to .vtt/.ass
    const invalidSubTl = makeTimeline(1.5);
    invalidSubTl.overlays = [];
    invalidSubTl.audioTracks = { sfx: [] };
    invalidSubTl.subtitles = [
      { anchorShotId: 'S01', offsetSec: 0.1, duration: 0.6, text: '有效字幕' },
      { start: 0.8, end: 0.4, text: '负跨度无效字幕' },
      { offsetSec: 0.2, text: '缺锚点无效字幕' },
    ];
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(invalidSubTl, null, 2));
    await 编译时间线(ctx, { 工程: proj });
    const subPlan = 读JSON(path.join(proj, '.pipeline-cache', 'compiled_plan.json'));
    const cleanVtt = fs.readFileSync(path.join(proj, subPlan.vttRel), 'utf8');
    assert.ok(cleanVtt.includes('有效字幕'));
    assert.equal(cleanVtt.includes('负跨度无效字幕'), false);
    assert.equal(cleanVtt.includes('缺锚点无效字幕'), false);
    assert.equal(cleanVtt.includes('NaN'), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('[性能与防重复] 多窗口分段 concat 精确帧数、720p 防重复超分、HUD 窗口级缓存与内容寻址拼接段', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.post-perf-dedup-'));
  try {
    // 1. Multi-window (5 windows incl. start=0 and end=EOF) chronological concat frame-exact & untouched-gap lossless PSNR
    const bg5 = path.join(temp, 'bg5.mp4');
    const hud1 = path.join(temp, 'hud1.mov');
    const glow1 = path.join(temp, 'glow1.mp4');
    const comp5 = path.join(temp, 'comp5.mp4');
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=5.0',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '0',
      bg5,
    ], { env: BINS.env });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black@0.0:s=320x180:r=24:d=0.5,format=rgba,drawbox=x=10:y=10:w=80:h=40:color=0x105090@0.8:t=fill',
      '-c:v', 'png',
      hud1,
    ], { env: BINS.env });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=0.5,drawbox=x=10:y=10:w=80:h=40:color=0x2080ff:t=fill',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '15',
      glow1,
    ], { env: BINS.env });

    const wins5 = [
      { start: 0.0, end: 0.5, dualPass: true, backdropBlurPx: 10 },
      { start: 1.0, end: 1.5, dualPass: false },
      { start: 2.0, end: 2.5, dualPass: true, backdropBlurPx: 12 },
      { start: 3.0, end: 3.5, dualPass: true, backdropBlurPx: 10 },
      { start: 4.5, end: 5.0, dualPass: true, backdropBlurPx: 10 },
    ];
    const ffIn = ['-y', '-v', 'error', '-i', bg5];
    const ovMap5 = [];
    let inIdx = 1;
    for (const w of wins5) {
      const bIdx = inIdx++;
      ffIn.push('-i', hud1);
      let gIdx = null;
      if (w.dualPass) {
        gIdx = inIdx++;
        ffIn.push('-i', glow1);
      }
      ovMap5.push({ ov: w, baseIdx: bIdx, glowIdx: gIdx });
    }
    const fg5 = buildOverlayCompositeFilterGraph({ ovInputMap: ovMap5, fps: 24, totalFrames: 120 }).join(';');
    assert.ok(fg5.includes('concat=n=9:v=1:a=0'), `5窗含头尾贴边应切9段直连（4空窗+5活跃窗），实际: ${fg5.slice(-80)}`);
    execFileSync(BINS.ffmpeg, [
      ...ffIn, '-filter_complex', fg5, '-map', '[vfinal]',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-c:v', 'libx264', '-crf', '0',
      comp5,
    ], { env: BINS.env });
    const p5 = probeMedia(BINS.ffprobe, comp5, BINS.env);
    assert.equal(p5.videoFrames, 120, `5 窗分段 concat 必须严格输出 120 帧，实际 ${p5.videoFrames}`);
    const gapPsnr = spawnSync(BINS.ffmpeg, [
      '-v', 'info', '-i', comp5, '-i', bg5,
      '-filter_complex', '[0:v]trim=start_frame=12:end_frame=24,setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=12:end_frame=24,setpts=PTS-STARTPTS[b];[a][b]psnr',
      '-f', 'null', '-',
    ], { env: BINS.env, encoding: 'utf8' });
    assert.match(gapPsnr.stderr, /average:inf/, '空窗段落必须与原底片逐像素无损一致');

    // 2. 720p master Topaz dedup across muted toggle, sub-trim, and split shots (Topaz called ONLY ONCE)
    const projDedup = path.join(temp, 'ep_dedup');
    const src720 = path.join(projDedup, 'raw', 'seedance_8s_720.mp4');
    makeTestVideo(src720, { width: 1280, height: 720, fps: 24, dur: 8.0, audioSr: 44100 });
    const fakeTopazBin = BINS.ffmpeg;
    let topazRunCount = 0;
    const mockRunExec = async (bin, args, opts) => {
      if (bin === fakeTopazBin && args.some(a => String(a).includes('tvai_up='))) {
        topazRunCount++;
        const vfArg = args[args.indexOf('-vf') + 1];
        const inFile = args[args.indexOf('-i') + 1];
        const outFile = args[args.length - 1];
        const cleanVf = vfArg.replace(/tvai_up=[^,]+,/u, 'eq=brightness=0.01,');
        return runExec(BINS.ffmpeg, ['-y', '-v', 'error', '-i', inFile, '-vf', cleanVf, '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-an', outFile], opts);
      }
      return runExec(bin, args, opts);
    };
    const ctx = { id: 'TEST_DEDUP', dir: temp };
    const binsOverride = { ...BINS, topazFfmpeg: fakeTopazBin };

    // Step 2a: full clip muted: false -> Topaz runs ONCE
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [{ id: 'S1', mode: 'direct', video: { src: 'raw/seedance_8s_720.mp4', in: 0, out: 8.0, muted: false } }],
      overlays: [], audioTracks: {},
    }, null, 2));
    const rA = await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 1);
    assert.equal(rA.统计.超分片段数, 1);
    const mfA = 读JSON(rA.缓存清单);
    assert.equal(probeMedia(BINS.ffprobe, path.join(projDedup, mfA.resolvedRefs.videos.S1.outputRel), BINS.env).hasAudio, true);

    // Step 2b: flip muted: true AND split into two trimmed sub-shots -> 0 additional Topaz runs!
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [
        { id: 'S1a', mode: 'direct', video: { src: 'raw/seedance_8s_720.mp4', in: 0.5, out: 2.5, muted: true } },
        { id: 'S1b', mode: 'direct', video: { src: 'raw/seedance_8s_720.mp4', in: 4.0, out: 6.5, muted: true } },
      ],
      overlays: [], audioTracks: {},
    }, null, 2));
    const rB = await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 1, '切静音或拆镜裁切不得重复触发 Topaz 超分');
    assert.equal(rB.统计.超分片段数, 0);
    const mfB = 读JSON(rB.缓存清单);
    assert.equal(mfB.resolvedRefs.videos.S1a.upscaledBy, 'topaz-prob4');
    assert.equal(mfB.resolvedRefs.videos.S1b.upscaledBy, 'topaz-prob4');
    assert.equal(probeMedia(BINS.ffprobe, path.join(projDedup, mfB.resolvedRefs.videos.S1a.outputRel), BINS.env).hasAudio, false);

    // Step 2c: flip back muted: true -> false on a new 24fps clip (re-attach original audio via -c:v copy, 0 extra Topaz runs)
    const src720b = path.join(projDedup, 'raw', 'seedance_4s_720_muted_first.mp4');
    makeTestVideo(src720b, { width: 1280, height: 720, fps: 24, dur: 4.0, audioSr: 44100 });
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [{ id: 'S2', mode: 'direct', video: { src: 'raw/seedance_4s_720_muted_first.mp4', in: 0, out: 4.0, muted: true } }],
      overlays: [], audioTracks: {},
    }, null, 2));
    await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 2);
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [{ id: 'S2', mode: 'direct', video: { src: 'raw/seedance_4s_720_muted_first.mp4', in: 0, out: 4.0, muted: false } }],
      overlays: [], audioTracks: {},
    }, null, 2));
    const rC = await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 2, 'muted: true -> false 回挂原声不得重复触发 Topaz 超分');
    assert.equal(rC.统计.超分片段数, 0);
    const mfC = 读JSON(rC.缓存清单);
    assert.equal(probeMedia(BINS.ffprobe, path.join(projDedup, mfC.resolvedRefs.videos.S2.outputRel), BINS.env).hasAudio, true);

    // Step 2d: non-24fps smooth retime MUST NOT reuse across muted true (timeScale!=1) vs muted false (timeScale==1)
    const src25 = path.join(projDedup, 'raw', 'clip_25fps_720.mp4');
    makeTestVideo(src25, { width: 1280, height: 720, fps: 25, dur: 2.0, audioSr: 44100 });
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [{ id: 'S25', mode: 'direct', video: { src: 'raw/clip_25fps_720.mp4', in: 0, out: 2.0, muted: true, retime: 'smooth' } }],
      overlays: [], audioTracks: {},
    }, null, 2));
    await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 3);
    fs.writeFileSync(path.join(projDedup, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0', episodeId: 'EP_DD', fps: 24, width: 1920, height: 1080,
      shots: [{ id: 'S25', mode: 'direct', video: { src: 'raw/clip_25fps_720.mp4', in: 0, out: 2.0, muted: false, retime: 'smooth' } }],
      overlays: [], audioTracks: {},
    }, null, 2));
    const r25 = await 标准化媒体(ctx, { 工程: projDedup, 档位: 'master', _bins: binsOverride, _runExec: mockRunExec });
    assert.equal(topazRunCount, 4, '非24fps smooth retime 切换 muted 导致 timeScale 变化时必须隔离缓存，禁止错误复用慢放视频流');
    assert.equal(读JSON(r25.缓存清单).resolvedRefs.videos.S25.timeScale, 1);

    // 3. Per-window HUD windowHash isolation: editing cue #2 and changing totalDuration keeps cue #1 windowHash intact
    const projHud = path.join(temp, 'ep_hud_iso');
    makeTestVideo(path.join(projHud, 'raw', 'v.mp4'), { width: 1920, height: 1080, fps: 24, dur: 6.0 });
    const writeHudTl = (durSec, cue2Text) => {
      fs.writeFileSync(path.join(projHud, 'timeline.json'), JSON.stringify({
        schemaVersion: '1.0', episodeId: 'EP_HUD_ISO', fps: 24, width: 1920, height: 1080,
        shots: [{ id: 'S1', mode: 'direct', duration: durSec, video: { src: 'raw/v.mp4', in: 0, out: durSec, muted: true } }],
        overlays: [{
          id: 'ov_loc', type: 'loc_badge', theme: 'glacial', muteDefaultSfx: true,
          cues: [
            { start: 0.5, end: 1.5, text: '地点一' },
            { start: 2.5, end: 3.5, text: cue2Text },
          ],
        }],
        audioTracks: {},
      }, null, 2));
    };
    writeHudTl(4.0, '地点二初版');
    await 编译时间线(ctx, { 工程: projHud });
    const planH1 = 读JSON(path.join(projHud, '.pipeline-cache', 'compiled_plan.json'));
    writeHudTl(5.5, '地点二改版');
    await 编译时间线(ctx, { 工程: projHud });
    const planH2 = 读JSON(path.join(projHud, '.pipeline-cache', 'compiled_plan.json'));
    assert.ok(planH1.overlayRenderSpecs[0].windowHash && planH2.overlayRenderSpecs[0].windowHash);
    assert.equal(planH1.overlayRenderSpecs[0].windowHash, planH2.overlayRenderSpecs[0].windowHash, '改总时长与第2个角标不得使第1个未变角标缓存失效');
    assert.notEqual(planH1.overlayRenderSpecs[1].windowHash, planH2.overlayRenderSpecs[1].windowHash, '改动第2个角标文案必须刷新第2个窗口哈希');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-12① 编译时间线：检索 OpenFilm工程 UI 音效时跳过 试剪/废弃/备份/模板 目录', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.compile-sfx-skip-'));
  try {
    const ctx = { dir: temp, id: 'SFX_SKIP', name: 'SFX_SKIP' };
    const openfilmBase = path.join(temp, '交付', 'OpenFilm工程');
    for (const dirName of ['EP99_试剪', 'EP98_废弃', 'EP97_备份', 'EP96_模板']) {
      makeToneWav(path.join(openfilmBase, dirName, 'assets', 'sfx_hud_open.wav'), 0.25, 220, 48000);
    }
    const validSfxPath = path.join(openfilmBase, 'EP01_正剧定稿', 'assets', 'sfx_hud_open.wav');
    makeToneWav(validSfxPath, 0.9, 880, 48000);
    const validSha = 文件摘要(validSfxPath).sha256;

    const projTarget = path.join(openfilmBase, 'EP02_待编译');
    makeTestVideo(path.join(projTarget, 'raw', 'v.mp4'), { width: 1920, height: 1080, fps: 24, dur: 3.0 });
    fs.writeFileSync(path.join(projTarget, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP02_SFX',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [{ id: 'S1', mode: 'direct', duration: 3.0, video: { src: 'raw/v.mp4', in: 0, out: 3.0, muted: true } }],
      overlays: [{
        id: 'ov_live',
        type: 'live_hud',
        theme: 'glacial',
        windows: [{ id: 'W1', start: 0.5, end: 2.0, comments: [] }],
      }],
      audioTracks: {},
    }, null, 2));

    await 编译时间线(ctx, { 工程: '交付/OpenFilm工程/EP02_待编译' });
    const plan = 读JSON(path.join(projTarget, '.pipeline-cache', 'compiled_plan.json'));
    const hudOpenEv = plan.audioEvents.find(a => a.section === 'track_sfx_ui');
    assert.ok(hudOpenEv, '应自动派生 UI 音效事件');
    assert.equal(文件摘要(path.join(projTarget, hudOpenEv.srcRel)).sha256, validSha, '必须跳过试剪/废弃/备份/模板工程而选用正式工程音效');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('专业剪辑视频引擎：追色/微颗粒/动态微推、打击顿帧剪影微震零帧漂移与整数帧 xfade 叠化', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.pro-video-edit-'));
  try {
    // 1. 放行红黑动漫冲击帧 + 缺失 LUT 显式报错
    const redImp = normalizeImpactSpec({ atSec: 0.5, flashMode: 'red' }, { fps: 24, durationFrames: 48 });
    assert.equal(redImp.flashMode, 'red');
    assert.throws(
      () => buildShotSegmentFilterPlan({
        shot: { id: 'BAD_LUT', grade: { lut: 'nonexistent.cube' } },
        fps: 24,
        width: 1920,
        height: 1080,
        durationFrames: 24,
        projDir: temp,
      }),
      /找不到指定的 LUT 文件/,
    );

    const ctx = { dir: temp, id: 'PRO_VID', name: 'PRO_VID' };
    const projDir = path.join(temp, '交付', 'OpenFilm工程', 'EP_PRO_VID');
    const s1Path = path.join(projDir, 'raw', 'S01_dark.mp4');
    const s2Path = path.join(projDir, 'raw', 'S02_hit.mp4');
    const s3Path = path.join(projDir, 'raw', 'S03_warm.mp4');
    makeTestVideo(s1Path, { width: 1920, height: 1080, fps: 24, dur: 2.0, color: '#1a2844', audioSr: 0 });
    // S02 用深色底 + 中灰亮点，验证 bw_silhouette 帧压成严格灰度 (U≈128, V≈128)
    fs.mkdirSync(path.dirname(s2Path), { recursive: true });
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=#336699:s=1920x1080:r=24:d=2.0',
      '-vf', 'drawbox=x=600:y=300:w=720:h=480:color=#d0d8e0@1.0:t=fill',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
      s2Path,
    ], { env: BINS.env });
    makeTestVideo(s3Path, { width: 1920, height: 1080, fps: 24, dur: 2.0, color: '#995522', audioSr: 0 });

    const rawS1Stats = probeFrameSignalStats(BINS, s1Path, 0.5);
    assert.ok(rawS1Stats, '应能读取原始 S01 亮度色度');

    fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_PRO_VID',
      fps: 24,
      width: 1920,
      height: 1080,
      postGrade: { grain: 3 },
      shots: [
        {
          id: 'S01',
          scene: 'sc_a',
          silentOk: true,
          duration: 2.0,
          grade: { brightness: 0.16, contrast: 1.05, temp: 0.14 },
          transform: { zoomFrom: 1.0, zoomTo: 1.08, panX: 0, panY: 0 },
          video: { src: 'raw/S01_dark.mp4', in: 0, out: 2.0, muted: true },
        },
        {
          id: 'S02',
          scene: 'sc_b',
          silentOk: true,
          duration: 2.0,
          impact: { atSec: 0.50, freezeFrames: 3, flashMode: 'bw_silhouette', flashFrames: 1, shakePx: 12, shakeFrames: 4 },
          video: { src: 'raw/S02_hit.mp4', in: 0, out: 2.0, muted: true },
        },
        {
          id: 'S03',
          scene: 'sc_c',
          silentOk: true,
          duration: 2.0,
          transitionOk: true,
          transitionIn: { type: 'dissolve', duration: 0.5 },
          fadeOut: 0.4,
          video: { src: 'raw/S03_warm.mp4', in: 0, out: 2.0, muted: true },
        },
      ],
      overlays: [],
      audioTracks: {},
    }, null, 2));

    await 标准化媒体(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_VID', 档位: 'preview' });
    const compRes = await 编译时间线(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_VID' });
    // 48 + 48 + 48 - 12 (0.5s dissolve overlap) = 132 frames = 5.500s
    assert.equal(compRes.总帧数, 132, 'xfade 叠化必须精确扣除重叠帧数');
    assert.equal(compRes.总时长秒, 5.5);
    const fcpXml = fs.readFileSync(path.join(projDir, 'exports', 'defect_pack', 'timeline_fcp7.xml'), 'utf8');
    const edlTxt = fs.readFileSync(path.join(projDir, 'exports', 'defect_pack', 'timeline.edl'), 'utf8');
    assert.ok(fcpXml.includes('<transitionitem>') && fcpXml.includes('Cross Dissolve'), 'FCP7 XML 应输出叠化 transitionitem');
    assert.ok(edlTxt.includes('D    012'), 'EDL 应输出 12 帧叠化 D    012');

    const renderRes = await 渲染时间线(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_VID', 档位: 'preview', 跳过验收: true });
    assert.equal(renderRes.状态, 'passed');

    const masterProbe = probeMedia(BINS.ffprobe, renderRes.纯净母版.路径, BINS.env);
    assert.equal(masterProbe.videoFrames, 132, '渲染母版必须严格保持 132 帧（打击顿帧+叠化零帧漂移）');
    assert.equal(masterProbe.width, 1920);
    assert.equal(masterProbe.height, 1080);

    // 验证 S01 提亮+暖色追色真实生效
    const gradedS1 = probeFrameSignalStats(BINS, renderRes.纯净母版.路径, 0.5);
    assert.ok(gradedS1 && gradedS1.y > rawS1Stats.y + 18, `S01 brightness 追色应显著提亮: raw=${rawS1Stats.y} graded=${gradedS1?.y}`);
    assert.ok(gradedS1.v > rawS1Stats.v + 4, `S01 暖色 temp 追色应抬高 V 通道: raw=${rawS1Stats.v} graded=${gradedS1.v}`);

    // 验证 S02 2.50s 接触帧纯黑白硬剪影 (U≈128, V≈128)
    const impactFlash = probeFrameSignalStats(BINS, renderRes.纯净母版.路径, 2.50);
    assert.ok(impactFlash, '应能读取打击剪影帧统计');
    assert.ok(Math.abs(impactFlash.u - 128) <= 2.5 && Math.abs(impactFlash.v - 128) <= 2.5, `纯黑白剪影帧色度应归中 (128): U=${impactFlash.u}, V=${impactFlash.v}`);

    // 验证 S03 尾帧淡黑
    const tailFade = probeFrameSignalStats(BINS, renderRes.纯净母版.路径, 5.45);
    assert.ok(tailFade && tailFade.y < 35, `fadeOut 尾帧应明显淡黑: Y=${tailFade?.y}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('剪辑取用表：J 切对白随锚点提前，按源窗护尾并在画面切入前触发音乐闪避', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-jcut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, 'cut');
  makeTestVideo(path.join(proj, 'raw/base.mp4'), { width: 320, height: 180, dur: 3, audioSr: 0 });
  makeToneWav(path.join(proj, 'raw/music.wav'), 6, 200);
  // 取用表示例：源声到 2.32s 结束，裁到 2.46s 留 140ms 静音。另测不同的源窗与锚点。
  const ff = args => execFileSync(BINS.ffmpeg, ['-nostdin', '-v', 'error', ...args],
    { env: BINS.env, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  ff(['-f', 'lavfi', '-i', 'sine=frequency=700:sample_rate=48000:duration=2.32',
    '-af', 'apad=whole_dur=2.7', '-c:a', 'pcm_s16le', path.join(proj, 'raw/aud_s03.wav')]);
  const shot = (id, duration) => ({ id, duration, mode: 'direct', silentOk: true,
    video: { src: 'raw/base.mp4', in: 0, out: duration, muted: true } });
  async function check(first, offsetSec, start, end, duckTrigger) {
    const timeline = {
      schemaVersion: '1.0', episodeId: 'EP_JCUT', fps: 24, width: 320, height: 180,
      shots: [shot('S01', first), shot('S02', 1), shot('S03', 3)],
      audioMix: { duckBgm: { threshold: 0.01, ratio: 8, attackMs: 10, releaseMs: 100, bgmMidCutDb: 0 } },
      audioTracks: {
        vo_main: [{ id: 'vo_s03', src: 'raw/aud_s03.wav', anchorShotId: 'S03', offsetSec, in: start, out: end, duckTrigger }],
        bgm: [{ id: 'music', src: 'raw/music.wav', at: 0 }],
      },
    };
    fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify(timeline));
    await 编译时间线({ id: 'TEST_JCUT', dir }, { 工程: proj });
    const plan = 读JSON(path.join(proj, '.pipeline-cache/compiled_plan.json'));
    const cut = first + 1;
    assert.equal(plan.solvedShots[2].at, cut);
    const voice = plan.audioEvents.find(e => e.id === 'vo_s03');
    assert.deepEqual([voice.section, voice.anchorShotId, voice.offsetSec, voice.in, voice.out, voice.duckTrigger],
      ['track_vo_main', 'S03', offsetSec, start, end, duckTrigger]);
    assert.ok(Math.abs(voice.at - cut - offsetSec) < 1e-6);
    assert.ok(Math.abs(voice.duration - (end - start)) < 1e-6);
    const html = fs.readFileSync(path.join(proj, 'film.html'), 'utf8');
    const audio = html.match(/<audio id="vo_s03"[^>]*>/u)?.[0];
    assert.ok(audio?.includes('#t=' + start.toFixed(3) + ',' + end.toFixed(3)));
    assert.ok(audio.includes('at="' + (cut + offsetSec).toFixed(3) + '"'));
    const audit = auditOpenFilmProjectDir(proj, { bins: BINS });
    assert.equal(audit.状态, 'passed', audit.错误.join('\n'));
    const tail = audit.警告.filter(w => w.includes('人声切吞尾字预警') && w.includes('vo_s03'));

    // 取真实音乐分轨，避免把对白自身响度误算成音乐响度。
    const graph = buildMasterAudioFilterGraph(plan.audioEvents, { totalDuration: plan.totalDuration,
      audioMix: plan.audioMix, outputTarget: 'bgm_only' });
    const pcm = ff(['-f', 'lavfi', '-t', String(plan.totalDuration), '-i', 'anullsrc=r=48000:cl=stereo',
      ...plan.audioEvents.flatMap(e => ['-ss', String(e.in), '-to', String(e.out), '-i', path.join(proj, e.srcRel)]),
      '-filter_complex', graph, '-map', '[aout]', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
    const rmsDb = at => {
      const firstSample = Math.round(at * 48000);
      let sum = 0;
      for (let i = firstSample; i < firstSample + 3840; i++) sum += pcm.readFloatLE(4 * i) ** 2;
      assert.ok(Number.isFinite(sum) && sum > 0, `音乐分轨 ${at}s 起的 80ms 应有有效信号`);
      return 10 * Math.log10(sum / 3840);
    };
    const idle = rmsDb(cut - 0.5);
    return { tail, before: idle - rmsDb(cut - 0.1), after: idle - rmsDb(cut + 0.2) };
  }
  const early = await check(1, -0.18, 0.08, 2.46, true);
  assert.deepEqual(early.tail, []);
  assert.ok(early.before > 4 && early.after > 4, '画面切入前音乐就应为提前对白让位');
  const off = await check(1, -0.18, 0.08, 2.46, false);
  assert.ok(Math.abs(off.before) < 0.1 && Math.abs(off.after) < 0.1, '显式关闭时对白轨不触发闪避');
  const clipped = await check(1, -0.18, 0.08, 2.22, true);
  assert.match(clipped.tail.join(), /vo_s03.*out=2\.220s.*护尾/u);
  const onCut = await check(1.25, 0, 0.16, 2.46, true);
  assert.ok(Math.abs(onCut.before) < 0.1 && onCut.after > 4, '改剪后零偏移应在新切点才触发闪避');
});

test('专业混音引擎：原生视频 J/L-Cut 扩音、防爆音微淡入淡出、BGM 自动侧链闪避与字幕切点吸附', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.pro-audio-edit-'));
  try {
    const ctx = { dir: temp, id: 'PRO_AUD', name: 'PRO_AUD' };
    const projDir = path.join(temp, '交付', 'OpenFilm工程', 'EP_PRO_AUD');
    const s1Path = path.join(projDir, 'raw', 'S01_lcut.mp4');
    const s2Path = path.join(projDir, 'raw', 'S02_next.mp4');
    const bgmPath = path.join(projDir, 'raw', 'bgm_bed.wav');
    const voPath = path.join(projDir, 'raw', 'vo_s2.wav');
    fs.mkdirSync(path.dirname(s1Path), { recursive: true });

    // S01 总长 3.0s，前 2.0s 极轻底噪，2.0–2.8s 含明显 440Hz 延续台词音；画面裁切 0.5–2.0s (1.5s)，挂 audioTailSec: 0.6 做 L-Cut
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080:r=24:d=3.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3.0',
      '-af', "volume='if(between(t,2.0,2.8),0.6,0.005)':eval=frame",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-ar', '48000', '-ac', '2', '-c:a', 'aac',
      s1Path,
    ], { env: BINS.env });
    makeTestVideo(s2Path, { width: 1920, height: 1080, fps: 24, dur: 3.0, color: 'darkslategray', audioSr: 0 });
    makeToneWav(bgmPath, 4.5, 220, 48000);
    makeToneWav(voPath, 1.5, 660, 48000);

    // 1. 直接实测 buildMasterAudioFilterGraph 侧链闪避效果：有人声段 BGM 被显著压低 (>= 3 dB)
    const duckWav = path.join(temp, 'duck_verify.wav');
    const duckGraph = buildMasterAudioFilterGraph(
      [
        { id: 'bgm', section: 'track_bgm', at: 0, in: 0, out: 4.0, duration: 4.0, volume: 0.5, speed: 1 },
        { id: 'vo', section: 'track_vo_main', at: 2.0, in: 0, out: 1.5, duration: 1.5, volume: 0.0, duckTrigger: true, speed: 1, af: 'volume=0' },
      ],
      { totalDuration: 4.0, audioMix: { duckBgm: { threshold: 0.02, ratio: 6, attackMs: 15, releaseMs: 200, bgmMidCutDb: -2.5 } } },
    );
    // 用带触发但仅输出 bgm_ducked 节点实测：验证有人声时 bgm 能量下降
    const bgmOnlyGraph = buildMasterAudioFilterGraph(
      [
        { id: 'bgm', section: 'track_bgm', at: 0, in: 0, out: 4.0, duration: 4.0, volume: 0.5, speed: 1 },
        { id: 'vo', section: 'track_vo_main', at: 2.0, in: 0, out: 1.5, duration: 1.5, volume: 0.8, speed: 1 },
      ],
      { totalDuration: 4.0, audioMix: { duckBgm: { threshold: 0.02, ratio: 8, attackMs: 15, releaseMs: 150, bgmMidCutDb: -2.5 } } },
    ).replace(/\[trig_mix\]\[bgm_ducked\]amix=[^[]+\[aout\]/u, '[trig_mix]anullsink;[bgm_ducked]atrim=0:4.000000[aout]');
    assert.ok(duckGraph.includes('sidechaincompress'), '开启 duckBgm 必须生成 sidechaincompress 滤镜');
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-t', '4.0', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-ss', '0', '-to', '4.0', '-i', bgmPath,
      '-ss', '0', '-to', '1.5', '-i', voPath,
      '-filter_complex', bgmOnlyGraph,
      '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
      duckWav,
    ], { env: BINS.env });
    const readRms = (wavAbs, s, e) => {
      const r = spawnSync(BINS.ffmpeg, ['-hide_banner', '-nostats', '-ss', String(s), '-to', String(e), '-i', wavAbs, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-'], { encoding: 'utf8', env: BINS.env });
      const vals = [...String(r.stderr || '').matchAll(/RMS level dB:\s*([-\d.]+)/giu)].map(m => Number(m[1]));
      return vals[vals.length - 1];
    };
    const bgmIdleRms = readRms(duckWav, 0.3, 1.5);
    const bgmDuckRms = readRms(duckWav, 2.2, 3.2);
    assert.ok(bgmDuckRms < bgmIdleRms - 4.0, `BGM 侧链闪避必须压低 ≥4dB: idle=${bgmIdleRms}dB ducked=${bgmDuckRms}dB`);

    // 验证 duckBgm + preset:'bgm_bed' 去重不双重叠加 2800Hz 挖槽
    const dedupGraph = buildMasterAudioFilterGraph(
      [
        { id: 'bgm', section: 'track_bgm', at: 0, in: 0, out: 4.0, duration: 4.0, volume: 0.5, speed: 1, preset: 'bgm_bed' },
        { id: 'vo', section: 'track_vo_main', at: 1.0, in: 0, out: 1.5, duration: 1.5, volume: 0.8, speed: 1 },
      ],
      { totalDuration: 4.0, audioMix: { duckBgm: true } },
    );
    assert.equal((dedupGraph.match(/equalizer=f=2800/g) || []).length, 1, 'duckBgm 与 bgm_bed 不应双重叠加 2800Hz 挖槽');

    // 2. 端到端管线：L-Cut 原生扩音 + BGM 自动闪避 + preset + subtitleOptions 切点吸附（含跨硬切连续双句零误报）
    fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_PRO_AUD',
      fps: 24,
      width: 1920,
      height: 1080,
      audioMix: { duckBgm: true },
      subtitleOptions: { snapToShotCutSec: 0.18, minGapFrames: 2 },
      shots: [
        {
          id: 'S01',
          scene: 'river',
          duration: 1.5,
          video: { src: 'raw/S01_lcut.mp4', in: 0.5, out: 2.0, muted: false, audioTailSec: 0.6, audioPreset: 'dialogue_clean' },
        },
        {
          id: 'S02',
          scene: 'forest',
          duration: 3.0,
          silentOk: true,
          video: { src: 'raw/S02_next.mp4', in: 0, out: 3.0, muted: true },
        },
      ],
      audioTracks: {
        vo_extra: [
          { id: 'vo_s2', src: 'raw/vo_s2.wav', anchorShotId: 'S02', offsetSec: 1.0, volume: 0.9, fadeIn: 0.03, fadeOut: 0.05 },
        ],
        bgm: [
          { id: 'bgm_1', src: 'raw/bgm_bed.wav', at: 0, volume: 0.25, fadeIn: 0.2, fadeOut: 0.4, preset: 'bgm_bed' },
        ],
      },
      subtitles: [
        // 落在 1.50s 切点后 0.10s 闪烁带 -> 吸附后经 minGapFrames=2 避让至 1.42s
        { start: 0.1, end: 1.60, text: '第一句台词测试' },
        // 落在 1.50s 切点后 0.06s 闪烁带 -> 吸附至 1.50s，体检应自动豁免前句 2 帧避让
        { start: 1.56, end: 3.20, text: '第二句台词测试' },
      ],
      overlays: [],
    }, null, 2));

    await 标准化媒体(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_AUD', 档位: 'preview' });
    await 编译时间线(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_AUD' });
    const assText = fs.readFileSync(path.join(projDir, 'exports', 'EP_PRO_AUD_1080p_手机字幕.ass'), 'utf8');
    assert.ok(!assText.includes('0:00:01.60'), `字幕应脱离切点闪烁带 1.60s:\n${assText}`);
    const audAudit = auditOpenFilmProjectDir(projDir);
    assert.equal(
      audAudit.警告.filter(w => w.includes('字幕切点闪烁带预警')).length,
      0,
      `跨硬切自动防闪烁整理后不得自触发切点闪烁预警: ${JSON.stringify(audAudit.警告)}`,
    );

    const renderRes = await 渲染时间线(ctx, { 工程: '交付/OpenFilm工程/EP_PRO_AUD', 档位: 'preview', 跳过验收: true });
    assert.equal(renderRes.状态, 'passed');

    // 验证 L-Cut 声音真实淌入 S02 (1.60–2.00s 比 0.30–1.20s 仅微弱底噪段高出明显能量)
    const mixedWav = path.join(projDir, '.pipeline-cache', 'mixed_master.wav');
    const preLcutRms = readRms(mixedWav, 0.4, 1.2);
    const inLcutRms = readRms(mixedWav, 1.6, 2.0);
    assert.ok(inLcutRms > preLcutRms + 6.0, `S01 L-Cut 原声必须真实淌入 S02 [1.6–2.0s]: pre=${preLcutRms}dB lcut=${inLcutRms}dB`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm 0.5.4 CLI 适配：runOpenfilmFilmCli 走 film 子命令并临时挂载 .openfilm/opened 防污染 studio.json', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.openfilm-cli-guard-'));
  try {
    const stageDir = path.join(temp, 'stage');
    const existingProjDir = path.join(temp, 'existing_proj');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.mkdirSync(path.join(existingProjDir, '.openfilm'), { recursive: true });
    fs.writeFileSync(path.join(existingProjDir, '.openfilm', 'opened'), 'keep', 'utf8');

    const probeScript = path.join(temp, 'fake_openfilm.mjs');
    fs.writeFileSync(probeScript, `
      import fs from 'node:fs';
      import path from 'node:path';
      const args = process.argv.slice(2);
      const out = {
        args,
        noBrowser: process.env.OPENFILM_NO_BROWSER,
        stageOpenedDuringRun: fs.existsSync(path.join(process.cwd(), '.openfilm', 'opened')),
      };
      console.log(JSON.stringify(out));
      if (args.includes('--fail-now')) process.exit(1);
    `, 'utf8');

    const fakeBins = {
      openfilmCmd: process.execPath,
      openfilmArgsPrefix: [probeScript],
      env: { ...process.env },
    };

    const res = await runOpenfilmFilmCli(
      fakeBins,
      ['render', '0-1', '--alpha', '--out', 'out.mov'],
      { cwd: stageDir, markDirs: [existingProjDir] },
    );
    const parsed = JSON.parse(res.stdout.trim());
    assert.deepEqual(parsed.args, ['film', 'render', '0-1', '--alpha', '--out', 'out.mov']);
    assert.equal(parsed.noBrowser, '1');
    assert.equal(parsed.stageOpenedDuringRun, true);
    assert.equal(fs.existsSync(path.join(stageDir, '.openfilm')), false, '临时 .openfilm 目录应在退出后清空');
    assert.equal(fs.readFileSync(path.join(existingProjDir, '.openfilm', 'opened'), 'utf8'), 'keep', '已有 opened 标记绝不可误删');

    await assert.rejects(
      () => runOpenfilmFilmCli(fakeBins, ['look', 'a.mp4', '--full', '--fail-now'], { cwd: stageDir }),
      /命令执行失败/,
    );
    assert.equal(fs.existsSync(path.join(stageDir, '.openfilm')), false, '异常退出后也必须清理临时 opened 标记');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});


test('CODE-05 GPU锁：空锁文件（写入中）与半写入JSON不被误删，等待期间不抢跑', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-empty-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Empty lock file remains intact on waiter timeout (never treated as stale during normal window)
    fs.writeFileSync(lockFile, '', 'utf8');
    let ran = false;
    await assert.rejects(
      () => withGpuSerialLock(lockFile, 'waiter-timeout', async () => {
        ran = true;
      }, { pollMs: 20, timeoutMs: 140 }),
      /等待 GPU 串行锁超时/,
    );
    assert.equal(ran, false, '空锁文件存在期间不得提前放行回调');
    assert.equal(fs.existsSync(lockFile), true, '写入中的空锁文件不得被等待者误删');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '');

    // 2. Partial/corrupt JSON in lock file also treated as writer-in-progress until writer finishes and releases
    fs.writeFileSync(lockFile, '{"pid":', 'utf8');
    let acquiredAt = 0;
    let releasedAt = 0;
    const writerTimer = setTimeout(() => {
      // Writer finishes writing valid lock owned by live pid
      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: process.pid, token: 'writer-token', taskName: 'writer', startedAt: new Date().toISOString() }),
        'utf8',
      );
      setTimeout(() => {
        releasedAt = Date.now();
        fs.rmSync(lockFile, { force: true });
      }, 80);
    }, 60);

    const res = await withGpuSerialLock(lockFile, 'waiter-after-write', async () => {
      acquiredAt = Date.now();
      return 'ok-after-writer';
    }, { pollMs: 20, timeoutMs: 2000 });
    clearTimeout(writerTimer);

    assert.equal(res, 'ok-after-writer');
    assert.ok(releasedAt > 0 && acquiredAt >= releasedAt - 5, '必须等原写入者完成并释放后才能拿锁');
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-05 GPU锁：token 不一致或锁被他人接管重写时 finally 不删他人锁', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-token-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Another owner replaces the lock file with a different token -> original finally must NOT delete it
    await withGpuSerialLock(lockFile, 'holder-a', async () => {
      const own = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assert.equal(own.pid, process.pid);
      assert.ok(typeof own.token === 'string' && own.token.length >= 16);

      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: process.pid, token: 'foreign-owner-token', taskName: 'holder-b', startedAt: new Date().toISOString() }),
        'utf8',
      );
    }, { pollMs: 20 });

    assert.equal(fs.existsSync(lockFile), true, 'token 不一致时 finally 不得删除他人锁');
    assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).token, 'foreign-owner-token');

    // 2. Lock file becomes temporarily unreadable / unparseable -> finally must NOT blindly delete it
    fs.rmSync(lockFile, { force: true });
    await withGpuSerialLock(lockFile, 'holder-c', async () => {
      fs.writeFileSync(lockFile, '', 'utf8');
    }, { pollMs: 20 });

    assert.equal(fs.existsSync(lockFile), true, '读/解析失败时 finally 不得无条件删除锁文件');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-05 GPU锁：死 pid 的陈旧锁与超时锁可被接管并写入新 token', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-stale-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Dead PID stale lock
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 99999999, token: 'dead-token', taskName: 'crashed-proc', startedAt: new Date().toISOString() }),
      'utf8',
    );
    let insideToken = '';
    const r1 = await withGpuSerialLock(lockFile, 'takeover-dead', async () => {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      insideToken = cur.token;
      assert.equal(cur.pid, process.pid);
      assert.notEqual(cur.token, 'dead-token');
      return 'taken-dead';
    }, { pollMs: 20, timeoutMs: 1000 });
    assert.equal(r1, 'taken-dead');
    assert.ok(insideToken);
    assert.equal(fs.existsSync(lockFile), false);

    // 2. Live PID whose startedAt exceeded staleMs
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        token: 'expired-live-token',
        taskName: 'hung-task',
        startedAt: new Date(Date.now() - 2000000).toISOString(),
      }),
      'utf8',
    );
    const r2 = await withGpuSerialLock(lockFile, 'takeover-expired', async () => {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assert.notEqual(cur.token, 'expired-live-token');
      return 'taken-expired';
    }, { pollMs: 20, timeoutMs: 1000 });
    assert.equal(r2, 'taken-expired');
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});



test('BreezeBlue 驻留服务持有 .gpu-render.lock 快速防撞卡与 OPENFILM_PKG_SPEC 锁版', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'post-gpu-breeze-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const lockFile = path.join(tmp, '.gpu-render.lock');
  const service = new URL('../本地模型/Breeze-TTS-2_研究试用/控制研究服务.mjs', import.meta.url);
  const local = fs.existsSync(service) ? await import(service) : null;
  if (local) local.acquireBreezeGpuLock(lockFile, process.pid);
  else {
    t.diagnostic('无本地 BreezeBlue 服务，使用驻留锁协议夹具，仅验证消费者');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, holder: 'breeze-tts-2', daemon: true, startedAt: new Date().toISOString() }));
  }
  assert.equal(fs.existsSync(lockFile), true);
  const lockJson = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  assert.equal(lockJson.holder, 'breeze-tts-2');
  assert.equal(lockJson.daemon, true);

  await assert.rejects(
    () => withGpuSerialLock(lockFile, 'Topaz-Upscale-Test', async () => 'ok', { timeoutMs: 2000, pollMs: 50 }),
    /BreezeBlue.*守护进程|停服释放显存/u,
  );

  if (local) local.releaseBreezeGpuLock(lockFile, process.pid);
  else fs.unlinkSync(lockFile);
  assert.equal(fs.existsSync(lockFile), false);
  const ran = await withGpuSerialLock(lockFile, 'Topaz-Upscale-Test', async () => 'acquired_after_stop');
  assert.equal(ran, 'acquired_after_stop');

  const pinnedBins = resolveMediaBinaries({ openfilmPkgSpec: 'openfilm@0.9.4' });
  assert.equal(pinnedBins.openfilmPkgSpec, 'openfilm@0.9.4');
  assert.ok(pinnedBins.openfilmArgsPrefix.includes('openfilm@0.9.4'));
});

test('声画精修单元：zscale/光流/9:16重构图/打击续播/无爆音凹槽/外置LUT与IR并联混响/分频闪避/抽静/禁则折行与V2切镜反编译', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'post-fx-unit-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const zf = buildColorConversionFilter({ colorSpace: 'smpte170m', colorTransfer: 'iec61966-2-1', colorPrimaries: 'smpte170m', colorRange: 'pc' });
  assert.ok(zf && zf.includes('zscale=') && zf.includes('m=709:t=709:p=709:r=limited'), zf);
  const ofVf = buildVideoScaleFilter({ width: 1080, height: 1920, targetFps: 24, srcFps: 25, retime: 'optical_flow', fitMode: 'cover' });
  assert.ok(ofVf.includes('minterpolate=fps=24') && ofVf.includes('force_original_aspect_ratio=increase'), ofVf);

  const reframeSteps = buildReframeFilters({ cropTrack: [{ t: 0, cx: 0.25, cy: 0.5 }, { t: 2, cx: 0.75, cy: 0.5 }] }, { width: 1080, height: 1920, fps: 24 });
  assert.ok(reframeSteps.some(s => s.includes('crop=w=1080:h=1920')));

  const autoMatch = computeAutoColorMatchGrade({ y: 120, u: 130, v: 125 }, { y: 90, u: 118, v: 138 });
  assert.ok(autoMatch && autoMatch.brightness > 0 && autoMatch.temp < 0);

  // 打击续播反冲帧 & 仅震动无顿帧零丢帧
  const impactPlan = buildShotSegmentFilterPlan({
    shot: { id: 'S1', impact: { atSec: 0.5, freezeFrames: 3, flashFrames: 1, shakePx: 8, shakeFrames: 4, lumaThreshold: 100, chromaSplitPx: 2 } },
    fps: 24, width: 1280, height: 720, durationFrames: 48,
  });
  assert.ok(impactPlan.filterComplex.includes('trim=start_frame=13:end_frame=17') && impactPlan.filterComplex.includes('rgbashift=rh=2:bh=-2'));
  const shakeOnly = buildShotSegmentFilterPlan({
    shot: { id: 'S_SHAKE', impact: { atSec: 0.5, freezeFrames: 0, flashMode: 'none', shakePx: 8, shakeFrames: 4 } },
    fps: 24, width: 1280, height: 720, durationFrames: 48,
  });
  assert.ok(shakeOnly.filterComplex.includes('trim=start_frame=12:end_frame=16') && shakeOnly.filterComplex.includes('trim=start_frame=16:end_frame=48'));

  // 假 1080p 检测不误伤真 720p
  assert.equal(detectFake1080p({ width: 1280, height: 720, bitRate: 2_000_000 }, 'clip.mp4').isLikelyFake1080p, false);
  assert.equal(detectFake1080p({ width: 1920, height: 1080, bitRate: 2_000_000 }, 'clip.mp4').isLikelyFake1080p, true);

  // 多题材 HUD 主题与别名兼容
  assert.ok(HUD_THEMES.xianxia && HUD_THEMES.wasteland && HUD_THEMES.modern);
  const liveHtml = renderLiveHudPage({ playerName: '玄霄', channelName: '仙途直击', theme: 'xianxia', duration: 6, fps: 24 });
  assert.ok(liveHtml.includes('玄霄') && liveHtml.includes('仙途直击'));

  // 无爆音凹槽 (64采样平滑淡出淡入)
  const notch = buildSmoothNotchFilter({ start: 1.0, end: 2.5, fadeOutMs: 50, fadeInMs: 50, floorVolume: 0 });
  assert.ok(notch.includes('asetnsamples=n=64:p=0') && notch.includes('between(t,0.9500,1.0000)') && notch.includes('between(t,2.5000,2.5500)'));

  // 外置临时 .cube LUT 与外置临时 .wav 并联 afir 混响 (irnorm=2) + 分频闪避 + 抽静（含纯 BGM 无悬空 [z_rest]）
  const tempLut = path.join(tmpRoot, 'tiny_identity.cube');
  fs.writeFileSync(tempLut, [
    'LUT_3D_SIZE 2',
    '0 0 0', '1 0 0', '0 1 0', '1 1 0',
    '0 0 1', '1 0 1', '0 1 1', '1 1 1',
  ].join('\n'), 'utf8');
  const lutPlan = buildShotSegmentFilterPlan({
    shot: { id: 'S_LUT', grade: { lut: tempLut } },
    fps: 24, width: 1280, height: 720, durationFrames: 24,
  });
  assert.ok((lutPlan.vf || lutPlan.filterComplex || '').includes('lut3d=file='));

  const tempIr = path.join(tmpRoot, 'tiny_ir.wav');
  makeToneWav(tempIr, 0.25, 880);
  const audioGraph = buildMasterAudioFilterGraph(
    [
      { id: 'vo1', section: 'track_vo_main', at: 0.2, duration: 1.5, preset: 'dialogue_cinema', reverb: { ir: tempIr, wetMix: 0.2 } },
      { id: 'bgm1', section: 'track_bgm', at: 0, duration: 3.0 },
    ],
    { totalDuration: 3.0, audioMix: { duckBgm: { splitBand: true, splitHz: 180 }, silenceDrops: [{ at: 1.8, duration: 0.3 }] } },
  );
  assert.ok(audioGraph.includes('deesser') && audioGraph.includes('afir=dry=1:wet=') && audioGraph.includes('irnorm=2') && audioGraph.includes('limit=0.794'), audioGraph);
  assert.ok(audioGraph.includes('lowpass=f=180:poles=1') && audioGraph.includes('highpass=f=180:poles=1') && audioGraph.includes('between(t,1.8000,2.1000)'));

  const bgmOnlyDrop = buildMasterAudioFilterGraph([{ id: 'bgm1', section: 'track_bgm', at: 0, duration: 2.0 }], { totalDuration: 2.0, audioMix: { silenceDrops: [{ at: 0.8, duration: 0.3 }] } });
  assert.ok(!bgmOnlyDrop.includes('[z_rest]'));
  execFileSync(BINS.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-t', '2.0', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-f', 'lavfi', '-t', '2.0', '-i', 'sine=frequency=220:sample_rate=48000', '-filter_complex', bgmOnlyDrop, '-map', '[aout]', '-f', 'null', '-'], { env: BINS.env });

  // ASS 中文避头禁则折行
  const wrapped = wrapAssSubtitleText('快把备用液压千斤顶推过来顶住三号气密闸门！绝不能泄压！', 14);
  const lines = wrapped.split('\\N');
  assert.ok(lines.length >= 2 && !lines.some(l => /^[，。！？；：、）》」』”]/u.test(l)), wrapped);

  // film.html 反编译保留 V2 cutaways + transitionIn + replaceWindows
  const htmlSrc = path.join(tmpRoot, 'html_src', 'film.html');
  const htmlOut = path.join(tmpRoot, 'html_out');
  fs.mkdirSync(path.dirname(htmlSrc), { recursive: true });
  fs.mkdirSync(htmlOut, { recursive: true });
  fs.writeFileSync(htmlSrc, [
    '<section id="track_video">',
    '<video id="vid_s1" src="media/s1.mp4#t=0,4" at="0" data-transition-in=\'{"type":"fadeblack","duration":0.4}\' data-replace-windows=\'[{"start":1,"end":2}]\'></video>',
    '<video id="cutaway_1" src="media/c1.mp4#t=0,1.0" data-cutaway="true" at="1.2"></video>',
    '</section>',
  ].join('\n'), 'utf8');
  const decomp = decompileFromFilmHtml(htmlSrc, htmlOut, BINS, 24);
  assert.equal(decomp.shots.length, 1);
  assert.equal(decomp.cutaways.length, 1);
  assert.equal(decomp.shots[0].transitionIn?.type, 'fadeblack');
  assert.equal(decomp.shots[0].video?.replaceWindows?.length, 1);
});

test('旧工程导入遵守 OpenFilm 的开关、源片时间格式并标记需手工复核的编辑', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-import-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const html = path.join(root, 'film.html');
  fs.writeFileSync(html, [
    '<html><head><title>旧工程</title><meta content="width=1080,height=1920" name="viewport"></head><body>',
    '<section id="track_video" muted>',
    '<video id="V1" src="a.mp4#t=npt:00:00:01.25,00:00:03.25" at="0" reverse></video>',
    '<video id="V2" src="a.mp4#t=0,2" at="2" disabled="false"></video></section>',
    '<section hidden><video id="V3" src="a.mp4#t=0,2" at="2"></video>',
    '<iframe id="hidden-page" src="page.html"></iframe></section>',
    '<section id="track_vo_main" muted><audio id="A1" src="a.wav#t=0,2"></audio></section>',
    '<section id="track_vo_system"><audio id="A2" src="a.wav#t=0,2" muted></audio>',
    '<audio id="A3" src="b.wav#t=0,2"></audio></section>',
    '</body></html>',
  ].join('\n'));
  const imported = decompileFromFilmHtml(html, path.join(root, 'derived'), BINS, 24);
  assert.deepEqual(imported.shots.map(s => s.id), ['V1']);
  assert.deepEqual([imported.width, imported.height], [1080, 1920]);
  assert.deepEqual([imported.shots[0].video.in, imported.shots[0].video.out], [1.25, 3.25]);
  assert.equal(imported.shots[0].video.muted, true);
  assert.equal(imported.shots[0].voice.id, 'A3');
  assert.deepEqual(imported.overlays, []);
  assert.match(imported.importWarnings.join('\n'), /V1.*倒放/u);
});

test('旧工程导入接受匹配的生成叠化与本地 URL，手改仍需复核', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-import-transition-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const html = path.join(source, 'film.html');
  const film = [
    '<section id="track_video">',
    '<video id="A" src="a.mp4#t=0,2" at="0" muted></video>',
    '<video id="B" src="b.mp4#t=0,2" at="1.5" data-transition-in="dissolve:0.5" data-generated-fade="[0.5,0]" overrides=\'[{"fade":[0.5,0]}]\'></video></section>',
    '<section id="track_vo_native"><audio id="jl_A" data-jl-source="A" src="../own%20voice.wav?v=1#t=0,2" data-generated-fade="[0,0.5]" overrides=\'[{"fade":[0,0.5]}]\'></audio>',
    '<audio id="legacy_pct" data-jl-source="B" src="../100% 完成.wav#t=0,2"></audio></section>',
  ].join('\n');
  const out = path.join(root, 'out');
  fs.writeFileSync(path.join(source, 'page name.html'), '<p>测试叠层</p>');
  fs.writeFileSync(path.join(root, 'own voice.wav'), '');
  fs.writeFileSync(path.join(root, '100% 完成.wav'), '');
  fs.writeFileSync(html, film);
  const valid = decompileFromFilmHtml(html, out, BINS, 24);
  assert.equal(valid.importWarnings, undefined);
  assert.deepEqual(valid.shots[1].transitionIn, { type: 'dissolve', duration: 0.5 });
  assert.equal(valid.audioTracks.vo_extra[0].src, '../own voice.wav');
  assert.deepEqual(valid.audioTracks.vo_extra[0].overrides, [{ fade: [0, 0.5] }]);
  assert.equal(valid.audioTracks.vo_extra[1].src, '../100% 完成.wav');

  fs.writeFileSync(html, film.replace('at="1.5"', 'at="1.45"').replace('"fade":[0.5,0]', '"fade":[0.2,0]')
    + '<section><iframe id="overlay" src="page%20name.html?v=1#t=0,1" style="opacity:0.5"></iframe></section>');
  const edited = decompileFromFilmHtml(html, out, BINS, 24);
  assert.equal(edited.overlays[0].sourcePage, '../source/page name.html');
  assert.match(edited.importWarnings.join('\n'), /B.*重叠/u);
  assert.match(edited.importWarnings.join('\n'), /B.*原生曲线/u);
  assert.match(edited.importWarnings.join('\n'), /overlay.*样式/u);

  fs.writeFileSync(html, film.replace('at="1.5"', 'at="1"')
    .replace('src="b.mp4#t=0,2"', 'src="b.mp4#t=0,1"').replace('dissolve:0.5', 'dissolve:1'));
  const tooLong = decompileFromFilmHtml(html, out, BINS, 24);
  assert.match(tooLong.importWarnings.join('\n'), /B.*重叠/u);
});

test('起稿唯一定版配对、同期声替换窗保护、四分轨+谱系落盘与改名测试曲 SHA-256 指纹阻断', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'post-pairing-stems-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const makeVideoWithAudio = (outAbs, { dur = 2.5, freq = 320 } = {}) => {
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    execFileSync(BINS.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=#223344:s=640x360:r=24:d=${dur}`,
      '-f', 'lavfi', '-t', String(dur), '-i', `sine=frequency=${freq}:sample_rate=48000`,
      '-af', 'volume=-14dB',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest',
      outAbs,
    ], { env: BINS.env, windowsHide: true });
  };

  const initRes = 初始化(tmpRoot, { 项目: 'PJPOST10', 名称: '配对分轨验收剧' });
  const projDir = initRes.项目目录;
  const ctx = { id: 'PJPOST10', dir: projDir };

  // 1) EP05_S01 与 EP5-S01 合一 + 多级拆镜 S04B1/S04B2 + 多候选未定版阻断 vs 采用清单放行
  const p1 = path.join(projDir, '交付', 'OpenFilm工程', 'EP05_配对');
  makeToneWav(path.join(p1, 'raw_audio', 'EP05_S01_take.wav'), 1.2, 660);
  makeVideoWithAudio(path.join(p1, 'raw_video', 'EP5-S01_take.mp4'), { dur: 2.0 });
  makeToneWav(path.join(p1, 'raw_audio', 'EP05_S04B1.wav'), 1.0, 660);
  makeVideoWithAudio(path.join(p1, 'raw_video', 'EP5-S04B1.mp4'), { dur: 1.8 });
  makeToneWav(path.join(p1, 'raw_audio', 'EP05_S04B2.wav'), 1.0, 660);
  makeVideoWithAudio(path.join(p1, 'raw_video', 'EP5-S04B2.mp4'), { dur: 1.8 });
  assert.equal(起稿时间线(ctx, { 工程: p1, 音频目录: 'raw_audio', 底片目录: 'raw_video' }).镜头总数, 3);

  const p2 = path.join(projDir, '交付', 'OpenFilm工程', 'EP05_多候选');
  makeToneWav(path.join(p2, 'raw_audio', 'EP05_S01.wav'), 1.2, 660);
  makeVideoWithAudio(path.join(p2, 'raw_video', 'EP5-S01.mp4'), { dur: 2.0 });
  makeVideoWithAudio(path.join(p2, 'raw_video', 'EP5-S01_V2.mp4'), { dur: 2.5, freq: 440 });
  assert.throws(() => 起稿时间线(ctx, { 工程: p2, 音频目录: 'raw_audio', 底片目录: 'raw_video' }), /多个候选视频回片/);
  fs.writeFileSync(path.join(p2, '采用清单.json'), JSON.stringify({ adoptedVideos: { 'EP5-S01': 'EP5-S01_V2.mp4' } }), 'utf8');
  const res2 = 起稿时间线(ctx, { 工程: p2, 音频目录: 'raw_audio', 底片目录: 'raw_video', 采用清单: path.join(p2, '采用清单.json') });
  assert.equal(res2.镜头总数, 1);

  // 2) 同期声默认保留 + replaceWindow 自动生成 + 无替换窗外置对白阻断 + exportStems + render_provenance.json
  const p3 = path.join(projDir, '交付', 'OpenFilm工程', 'EP06_同期声分轨');
  makeVideoWithAudio(path.join(p3, 'raw_video', 'EP06-S01.mp4'), { dur: 2.6, freq: 320 });
  makeToneWav(path.join(p3, 'raw_audio', 'EP06-S01.wav'), 1.0, 880);
  const d3 = 起稿时间线(ctx, { 工程: p3, 音频目录: 'raw_audio', 底片目录: 'raw_video' });
  const tl3 = JSON.parse(fs.readFileSync(d3.时间线文件, 'utf8'));
  assert.equal(tl3.shots[0].video.muted, false);
  assert.ok(tl3.shots[0].voice.replaceWindow);
  tl3.audioTracks = { bgm: [{ id: 'bgm_main', src: 'raw_audio/EP06-S01.wav', at: 0, duration: 2.2 }] };
  tl3.exportStems = true;
  fs.writeFileSync(d3.时间线文件, JSON.stringify(tl3, null, 2), 'utf8');

  await 标准化媒体(ctx, { 工程: p3, 档位: 'preview' });
  const comp3 = await 编译时间线(ctx, { 工程: p3, 档位: 'preview' });
  assert.equal(Object.keys(comp3).some(k => k.startsWith('_')), false, '内部同锁复用字段不得污染对外 JSON 输出');
  assert.equal(comp3._qcReport?.状态, 'passed');
  assert.equal(typeof comp3._filmSha256, 'string');
  const r3 = await 渲染时间线(ctx, { 工程: p3, 档位: 'preview', 跳过验收: true });
  assert.equal(r3.状态, 'passed');
  assert.ok(r3.交付分轨 && fs.existsSync(path.join(p3, r3.交付分轨.dialogue)));
  assert.ok(fs.existsSync(path.join(p3, r3.交付分轨.bgm)));
  assert.ok(fs.existsSync(path.join(p3, r3.交付分轨.full_mix)));
  assert.ok(r3.复现凭证 && fs.existsSync(r3.复现凭证));
  const prov = JSON.parse(fs.readFileSync(r3.复现凭证, 'utf8'));
  assert.ok(prov.outputs?.cleanMaster?.sha256);

  // 删掉 replaceWindow 直接叠铺外置主对白 -> 编译前阻断
  const badTl = JSON.parse(fs.readFileSync(d3.时间线文件, 'utf8'));
  const vSrc = badTl.shots[0].voice.src;
  delete badTl.shots[0].voice;
  badTl.audioTracks = { track_vo_main: [{ id: 'dup_vo', src: vSrc, startSec: 0.2, duration: 1.0, text: '叠音' }] };
  fs.writeFileSync(d3.时间线文件, JSON.stringify(badTl, null, 2), 'utf8');
  await assert.rejects(() => 编译时间线(ctx, { 工程: p3, 档位: 'preview' }), /replaceWindow/);

  // 改名混入 工作室/素材库/音乐 测试曲 -> SHA-256 指纹抓出 P0
  const libMusicDir = path.join(ROOT, '工作室', '素材库', '音乐');
  const libSamples = fs.existsSync(libMusicDir) ? fs.readdirSync(libMusicDir).filter(f => /\.(?:mp3|wav|m4a|ogg)$/iu.test(f)) : [];
  if (libSamples.length > 0) {
    const disguised = path.join(p3, 'bgm_custom', 'totally_renamed_theme.mp3');
    fs.mkdirSync(path.dirname(disguised), { recursive: true });
    fs.copyFileSync(path.join(libMusicDir, libSamples[0]), disguised);
    const tlMusic = JSON.parse(fs.readFileSync(d3.时间线文件, 'utf8'));
    tlMusic.shots[0].video.muted = true;
    tlMusic.audioTracks = { bgm: [{ id: 'b1', src: 'bgm_custom/totally_renamed_theme.mp3', at: 0, duration: 1.8 }] };
    fs.writeFileSync(d3.时间线文件, JSON.stringify(tlMusic, null, 2), 'utf8');
    await 编译时间线(ctx, { 工程: p3, 跳过体检: true });
    const mAudit = auditOpenFilmProjectDir(p3, { tier: 'master' });
    assert.equal(mAudit.状态, 'blocked');
    assert.ok(mAudit.错误.some(e => e.includes('测试曲混入成片P0')), mAudit.错误.join('\n'));
  }
});

