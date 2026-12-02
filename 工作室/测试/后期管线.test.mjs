import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 读JSON, 文件摘要 } from '../源码/存储.mjs';
import { probeMedia, resolveMediaBinaries, withGpuSerialLock } from '../源码/后期/环境与锁.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 渲染时间线 } from '../源码/后期/渲染.mjs';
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
    assert.equal(resScan.缺陷待兜底数, 2); // S02 speed < 0.80 & S03 missing video

    const tlScan = 读JSON(resScan.时间线文件);
    assert.equal(tlScan.fps, 24);
    assert.equal(tlScan.shots[0].mode, 'direct');
    assert.equal(tlScan.shots[1].mode, 'defect');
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
        { id: 'S03_defect', mode: 'direct', video: { src: 'raw/s2_short.mp4', in: 0, out: 0.5, muted: true }, voice: { id: 'vo2', src: 'raw/v2.wav', text: '这段需要人工修补' } },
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
  const projDir = path.join(ROOT, '项目', projId);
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

test('HUD 模板光学精修保持确定性 frame(t)、零 rAF、双通道标记、v3 动效常量与水晶 SFX 合成', () => {
  assert.ok(HUD_OPTICAL_TUNING.glowIntensity > 1.0);
  assert.ok(HUD_OPTICAL_TUNING.backdropBlurPx > 0);
  assert.ok(HUD_OPTICAL_TUNING.gridOpacity > 0);
  assert.ok(HUD_OPTICAL_TUNING.rimSweepPeriodSec > 0);
  assert.ok(HUD_OPTICAL_TUNING.collapseDurationSec > 0);
  assert.equal(HUD_OPTICAL_TUNING.showLikesDefault, true);
  assert.ok(HUD_THEMES.cyan && HUD_THEMES.gold && HUD_THEMES.crimson);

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

  for (const [name, html] of [['live', liveHtml], ['sys', sysHtml], ['loc', locHtml], ['par', parHtml]]) {
    assert.ok(html.includes('window.film = {'), `${name} 缺少 window.film`);
    assert.ok(html.includes('frame(t)'), `${name} 缺少 frame(t)`);
    assert.ok(!html.includes('requestAnimationFrame'), `${name} 严禁使用 requestAnimationFrame`);
    assert.ok(!html.includes('Math.random('), `${name} 严禁使用 Math.random`);
    assert.ok(!html.includes('Date.now('), `${name} 严禁使用 Date.now`);
    assert.ok(html.includes('tabular-nums'), `${name} 应启用 tabular-nums`);
  }
  for (const html of [liveHtml, sysHtml, locHtml]) {
    assert.ok(html.includes('<!-- HUD_DUAL_PASS_V2 -->'));
    assert.ok(html.includes('data-pass'));
    assert.ok(html.includes('mix-blend-mode: screen'));
    assert.ok(html.includes('backdrop-filter:'));
    assert.ok(html.includes('rim-sweep-core'));
    assert.ok(html.includes('computeLifecycle'));
  }
  assert.ok(liveHtml.includes(HUD_THEMES.gold.accentHex));
  assert.ok(liveHtml.includes('"tiltYDeg": 3.5'));
  assert.ok(liveHtml.includes('likesDock'));
  assert.ok(sysHtml.includes('warnLockBrackets'));
  assert.ok(locHtml.includes('reticleOuter'));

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
});
