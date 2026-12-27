import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditOpenFilmProjectDir, 检查OpenFilm工程, 核验平台发布包 } from '../源码/OpenFilm体检.mjs';
import { 构建原片索引 } from '../源码/画布预览.mjs';
import { auditChineseSubtitleAlignment } from '../源码/后期/剪辑精修.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 补齐母版人物标签 } from '../源码/后期/渲染.mjs';
import { collectOpenFilmDependencies } from '../源码/后期/原生工程.mjs';
import { renderCharBadgePage } from '../源码/后期/HUD模板.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { SHA } from '../源码/存储.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE = path.join(ROOT, '工作室', '测试');
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=',
  'base64',
);

function makeWav(seconds, sampleRate = 8000) {
  const numSamples = Math.round(seconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

test('OpenFilm体检拦截孤立资产与同轨配音重叠，预警过慢视频并在干净工程放行', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-audit-'));
  try {
    const assetsDir = path.join(temp, 'assets');
    const pagesDir = path.join(temp, 'pages');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(pagesDir, { recursive: true });

    fs.writeFileSync(path.join(assetsDir, 'clip01.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'vo1.wav'), makeWav(2.0));
    fs.writeFileSync(path.join(assetsDir, 'vo2.wav'), makeWav(1.5));
    fs.writeFileSync(path.join(assetsDir, 'orphan.wav'), makeWav(1.0));
    fs.writeFileSync(path.join(pagesDir, 'hud.html'), '<html><body>HUD</body></html>', 'utf8');

    const filmHtmlPath = path.join(temp, 'film.html');
    fs.writeFileSync(
      filmHtmlPath,
      [
        '<film>',
        '<section id="video">',
        '  <video src="assets/clip01.mp4" speed="0.72" />',
        '  <iframe src="pages/hud.html" />',
        '</section>',
        '<section id="voice">',
        '  <audio src="assets/vo1.wav" at="0" />',
        '  <audio src="assets/vo2.wav" at="1.2" />',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    const badReport = auditOpenFilmProjectDir(temp);
    assert.equal(badReport.状态, 'blocked');
    assert.ok(badReport.警告.some(w => w.includes('未引用备用媒体提醒: assets/orphan.wav')));
    assert.ok(badReport.错误.some(e => e.includes('同轨人声重叠')));
    assert.ok(badReport.警告.some(w => w.includes('过度慢放视频') && w.includes('speed=0.72')));

    // Fix orphan asset, voice overlap, and video speed
    fs.rmSync(path.join(assetsDir, 'orphan.wav'));
    fs.writeFileSync(path.join(assetsDir, 'bg.png'), PNG_1X1);
    fs.writeFileSync(path.join(pagesDir, 'hud.html'), '<html><body><img src="../assets/bg.png" /></body></html>', 'utf8');
    fs.writeFileSync(
      filmHtmlPath,
      [
        '<film>',
        '<section id="video">',
        '  <video src="assets/clip01.mp4" speed="0.90" />',
        '  <iframe src="pages/hud.html" />',
        '</section>',
        '<section id="voice">',
        '  <audio src="assets/vo1.wav" at="0" />',
        '  <audio src="assets/vo2.wav" at="2.1" />',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    const cleanReport = auditOpenFilmProjectDir(temp);
    assert.equal(cleanReport.状态, 'passed', JSON.stringify(cleanReport));
    assert.equal(cleanReport.错误.length, 0);
    assert.equal(cleanReport.警告.length, 0);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检对未静音带音轨视频与弹幕叠音发出预警并在静音后消除', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-vid-overlap-'));
  const bins = resolveMediaBinaries();
  try {
    const assetsDir = path.join(temp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=640x360:r=24:d=2.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-ar', '48000', '-ac', '2', '-c:a', 'aac',
      path.join(assetsDir, 'raw_with_audio.mp4'),
    ], { env: bins.env });
    fs.writeFileSync(path.join(assetsDir, 'dm1.wav'), makeWav(1.0));

    const filmPath = path.join(temp, 'film.html');
    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="v1" src="assets/raw_with_audio.mp4" at="0.000"></video></section>',
        '<section id="track_vo_danmaku"><audio id="dm1" src="assets/dm1.wav" at="0.500"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    const warnRep = auditOpenFilmProjectDir(temp);
    assert.equal(warnRep.状态, 'passed');
    assert.ok(warnRep.警告.some(w => w.includes('未静音视频原声叠音预警') && w.includes('video/v1')));

    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="v1" src="assets/raw_with_audio.mp4" at="0.000" muted></video></section>',
        '<section id="track_vo_danmaku"><audio id="dm1" src="assets/dm1.wav" at="0.500"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const okRep = auditOpenFilmProjectDir(temp);
    assert.equal(okRep.警告.length, 0);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('检查OpenFilm工程 自动发现 EP05_正式工程 与 *3.1.0* 目录并跳过模板和试剪废稿', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-scan-'));
  try {
    const baseOf = path.join(temp, '交付', 'OpenFilm工程');
    for (const dirName of ['EP05_正式工程', 'EP02_3.1.0', 'UI模板', 'EP05_试剪废稿']) {
      const dir = path.join(baseOf, dirName);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'film.html'), '<film></film>', 'utf8');
    }
    const rep = 检查OpenFilm工程({ id: 'PJ_SCAN', dir: temp }, {});
    assert.equal(rep.状态, 'passed', JSON.stringify(rep));
    assert.equal(rep.体检工程数, 2);
    const scanned = rep.明细.map(m => m.工程);
    assert.deepEqual(scanned, ['交付/OpenFilm工程/EP02_3.1.0', '交付/OpenFilm工程/EP05_正式工程']);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检拦截主对白与弹幕叠音以及跨镜弹幕溢入下一镜原生音轨', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-dm-overlap-'));
  try {
    const assetsDir = path.join(temp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'clip01.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'vo_main.wav'), makeWav(2.0));
    fs.writeFileSync(path.join(assetsDir, 'aud_s2_native.wav'), makeWav(2.0));
    fs.writeFileSync(path.join(assetsDir, 'dm1.wav'), makeWav(1.5));

    const filmPath = path.join(temp, 'film.html');
    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="v1" src="assets/clip01.mp4" at="0.000" muted></video></section>',
        '<section id="track_vo_main">',
        '  <audio id="vo1" src="assets/vo_main.wav" at="0.000"></audio>',
        '  <audio id="vo_s2_native" src="assets/aud_s2_native.wav" at="4.000"></audio>',
        '</section>',
        '<section id="track_vo_danmaku">',
        '  <audio id="dm1" src="assets/dm1.wav" at="1.000"></audio>',
        '  <audio id="dm2" src="assets/dm1.wav" at="3.000"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    const rep = auditOpenFilmProjectDir(temp);
    assert.equal(rep.状态, 'passed');
    assert.ok(rep.警告.some(w => w.includes('跨轨语音叠音') && w.includes('dm1')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('跨镜弹幕溢音预警') && w.includes('vo_s2_native')), JSON.stringify(rep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检对静音镜头缺失局部原声覆盖发出预警并在补回原声或标注data-silent-ok后消除', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-muted-gap-'));
  try {
    const assetsDir = path.join(temp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'clip_s10.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'amb_3110_master.wav'), makeWav(5.0));
    fs.writeFileSync(path.join(assetsDir, 'bgm_3110_master.wav'), makeWav(5.0));
    fs.writeFileSync(path.join(assetsDir, 'sfx_s10_native.wav'), makeWav(1.25));

    const filmPath = path.join(temp, 'film.html');
    // 1. Only global master ambience & BGM, no local sound covering muted clip_s10 -> must warn!
    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="s10" src="assets/clip_s10.mp4#t=0,1.25" at="2.000" muted></video></section>',
        '<section id="track_ambience"><audio id="amb_3110_master" src="assets/amb_3110_master.wav" at="0"></audio></section>',
        '<section id="track_bgm"><audio id="bgm_3110_master" src="assets/bgm_3110_master.wav" at="0"></audio></section>',
        '<section id="track_sfx"><audio id="sfx_other" src="assets/sfx_s10_native.wav" at="0.000"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const warnRep = auditOpenFilmProjectDir(temp);
    assert.equal(warnRep.状态, 'passed');
    assert.ok(warnRep.警告.some(w => w.includes('静音镜头缺失原声覆盖预警') && w.includes('video/s10')), JSON.stringify(warnRep.警告));

    // 2. Restore local native SFX covering s10 -> warning clears
    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="s10" src="assets/clip_s10.mp4#t=0,1.25" at="2.000" muted></video></section>',
        '<section id="track_ambience"><audio id="amb_3110_master" src="assets/amb_3110_master.wav" at="0"></audio></section>',
        '<section id="track_bgm"><audio id="bgm_3110_master" src="assets/bgm_3110_master.wav" at="0"></audio></section>',
        '<section id="track_sfx"><audio id="sfx_s10_native" src="assets/sfx_s10_native.wav" at="2.000"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const fixedRep = auditOpenFilmProjectDir(temp);
    assert.equal(fixedRep.警告.length, 0, JSON.stringify(fixedRep.警告));

    // 3. Explicit data-silent-ok="true" also clears warning
    fs.writeFileSync(
      filmPath,
      [
        '<film>',
        '<section id="track_main_picture"><video id="s10" src="assets/clip_s10.mp4#t=0,1.25" at="2.000" muted data-silent-ok="true"></video></section>',
        '<section id="track_ambience"><audio id="amb_3110_master" src="assets/amb_3110_master.wav" at="0"></audio></section>',
        '<section id="track_bgm"><audio id="bgm_3110_master" src="assets/bgm_3110_master.wav" at="0"></audio></section>',
        '<section id="track_sfx"><audio id="sfx_other" src="assets/sfx_s10_native.wav" at="0.000"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const exemptRep = auditOpenFilmProjectDir(temp);
    assert.equal(exemptRep.警告.length, 0, JSON.stringify(exemptRep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检预警 loc_badge 跨切点溢出、对白 speed>1.05（含 timeline 烘焙）与非计划静音断层', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-qc-extra-'));
  const bins = resolveMediaBinaries();
  try {
    const assetsDir = path.join(temp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    // Real silent mp4 (no audio stream, >4KB via testsrc2) to test unmuted-video missing-audio detection
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=2.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-an',
      path.join(assetsDir, 'clip_no_audio.mp4'),
    ], { env: bins.env });
    fs.writeFileSync(path.join(assetsDir, 'clip_s1.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'clip_s2.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'vo1.wav'), makeWav(1.0));
    fs.writeFileSync(path.join(assetsDir, 'vo2.wav'), makeWav(1.0));

    fs.writeFileSync(path.join(temp, 'film.html'), [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/clip_s1.mp4#t=0.000,3.000" at="0.000" muted></video>',
      '  <video id="S02" src="assets/clip_s2.mp4#t=0.000,2.000" at="3.000" muted></video>',
      '  <video id="S03" src="assets/clip_no_audio.mp4#t=0.000,2.000" at="5.000"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_fast_html" src="assets/vo1.wav" at="0.000" speed="1.12"></audio>',
      '  <audio id="vo_baked_fast" src="assets/vo2.wav" at="3.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');

    // S01 & S02 have different scenes -> loc_badge [0.2, 3.8] spills past S01 (3.0s) by 0.8s
    // S01 [0, 3.0] only covered [0, 0.893] -> internal silence gap 2.107s >= 1.2s
    // S03 unmuted without audio stream -> missing audio stream silence gap warning
    // vo_baked_fast speed=1.08 baked into wav (recorded in timeline.json) -> speed warning
    fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
      fps: 24,
      shots: [
        { id: 'S01', scene: 'cave', video: { src: 'assets/clip_s1.mp4', muted: true }, voice: { id: 'vo_fast_html', src: 'assets/vo1.wav', speed: 1.12 } },
        { id: 'S02', scene: 'hq', video: { src: 'assets/clip_s2.mp4', muted: true }, voice: { id: 'vo_baked_fast', src: 'assets/vo2.wav', speed: 1.08 } },
        { id: 'S03', scene: 'hq', video: { src: 'assets/clip_no_audio.mp4', muted: false } },
      ],
      overlays: [
        { id: 'ov_loc', type: 'loc_badge', cues: [{ start: 0.2, end: 3.8, text: '旧巴熊洞' }] },
      ],
    }, null, 2), 'utf8');

    const rep = auditOpenFilmProjectDir(temp);
    assert.equal(rep.状态, 'passed', '三类新增质检项应为 warning 不阻断 passed 状态');
    assert.ok(rep.警告.some(w => w.includes('地点角标跨切点溢出预警') && w.includes('旧巴熊洞')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('对白加速预警') && w.includes('vo_fast_html')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('对白加速预警') && w.includes('vo_baked_fast')), JSON.stringify(rep.警告));
    assert.equal(rep.警告.filter(w => w.includes('vo_fast_html')).length, 1, '同条对白不得在 film.html 与 timeline.json 重复告警');
    assert.ok(rep.警告.some(w => w.includes('非计划静音断层预警') && w.includes('video/S01')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('非计划静音断层预警') && w.includes('video/S03') && w.includes('无音轨流')), JSON.stringify(rep.警告));

    // Unmuted video missing audio stream partially covered by a short 0.3s SFX must still warn internal >=1.2s gap
    fs.writeFileSync(path.join(assetsDir, 'short_ding.wav'), makeWav(0.3));
    fs.writeFileSync(path.join(temp, 'film.html'), [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/clip_s1.mp4#t=0.000,3.000" at="0.000" muted></video>',
      '  <video id="S02" src="assets/clip_s2.mp4#t=0.000,2.000" at="3.000" muted></video>',
      '  <video id="S03" src="assets/clip_no_audio.mp4#t=0.000,2.000" at="5.000"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_fast_html" src="assets/vo1.wav" at="0.000" speed="1.12"></audio>',
      '  <audio id="vo_baked_fast" src="assets/vo2.wav" at="3.000"></audio>',
      '</section>',
      '<section id="track_sfx">',
      '  <audio id="ding" src="assets/short_ding.wav" at="5.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    const partialNoAudRep = auditOpenFilmProjectDir(temp);
    assert.ok(partialNoAudRep.警告.some(w => w.includes('非计划静音断层预警') && w.includes('video/S03') && w.includes('无音轨流')), JSON.stringify(partialNoAudRep.警告));
    fs.rmSync(path.join(assetsDir, 'short_ding.wav'));

    // When S01 & S02 share the same scene ('cave'), speed<=1.05, and gaps are covered or silentOk -> warnings clear
    fs.writeFileSync(path.join(temp, 'film.html'), [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/clip_s1.mp4#t=0.000,3.000" at="0.000" muted data-silent-ok="true"></video>',
      '  <video id="S02" src="assets/clip_s2.mp4#t=0.000,2.000" at="3.000" muted></video>',
      '  <video id="S03" src="assets/clip_no_audio.mp4#t=0.000,2.000" at="5.000" data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_fast_html" src="assets/vo1.wav" at="0.000" speed="1.05"></audio>',
      '  <audio id="vo_baked_fast" src="assets/vo2.wav" at="3.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
      fps: 24,
      shots: [
        { id: 'S01', scene: 'cave', silentOk: true, video: { src: 'assets/clip_s1.mp4', muted: true }, voice: { id: 'vo_fast_html', src: 'assets/vo1.wav', speed: 1.05 } },
        { id: 'S02', scene: 'cave', video: { src: 'assets/clip_s2.mp4', muted: true }, voice: { id: 'vo_baked_fast', src: 'assets/vo2.wav', speed: 1.05 } },
        { id: 'S03', scene: 'hq', silentOk: true, video: { src: 'assets/clip_no_audio.mp4', muted: false } },
      ],
      overlays: [
        { id: 'ov_loc', type: 'loc_badge', cues: [{ start: 0.2, end: 4.8, text: '旧巴熊洞' }] },
      ],
    }, null, 2), 'utf8');

    const okRep = auditOpenFilmProjectDir(temp);
    assert.equal(okRep.警告.length, 0, JSON.stringify(okRep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检对混音主干真数字死寂黑洞 (≤-60dB, ≥0.45s) 预警并排除首0.5s/尾1.5s与底噪/silentOk', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-digital-silence-'));
  const bins = resolveMediaBinaries();
  try {
    const assetsDir = path.join(temp, 'assets');
    const cacheDir = path.join(temp, '.pipeline-cache');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'c1.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'vo.wav'), makeWav(4.5));

    const filmPath = path.join(temp, 'film.html');
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,4.500" at="0.000" muted></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo1" src="assets/vo.wav" at="0.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');

    const masterWav = path.join(cacheDir, 'mixed_master.wav');
    // 1. Tone [0, 1.2s] + dead digital silence [1.2, 1.9s] (0.7s >= 0.45s) + Tone [1.9, 4.5s] -> must warn
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000:duration=0.7',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.6',
      '-filter_complex', '[0:a]aformat=channel_layouts=stereo,volume=-18dB[a0];[1:a]aformat=channel_layouts=stereo[a1];[2:a]aformat=channel_layouts=stereo,volume=-18dB[a2];[a0][a1][a2]concat=n=3:v=0:a=1[out]',
      '-map', '[out]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
      masterWav,
    ], { env: bins.env });
    const holeRep = auditOpenFilmProjectDir(temp);
    assert.equal(holeRep.状态, 'passed');
    assert.ok(holeRep.警告.some(w => w.includes('数字死寂黑洞预警') && w.includes('mixed_master.wav')), JSON.stringify(holeRep.警告));

    // 2. Same wav (refreshed mtime so it is not treated as stale) with data-silent-ok="true" covering the hole -> warning cleared
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,4.500" at="0.000" muted data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo1" src="assets/vo.wav" at="0.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    const nowSec = Date.now() / 1000 + 2;
    fs.utimesSync(masterWav, nowSec, nowSec);
    const exemptRep = auditOpenFilmProjectDir(temp);
    assert.equal(exemptRep.警告.filter(w => w.includes('数字死寂黑洞预警')).length, 0, JSON.stringify(exemptRep.警告));

    // 2b. Stale mixed_master.wav older than latest film.html/timeline.json edits -> skip dead-silence scan (no false alarm before re-render)
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,4.500" at="0.000" muted></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo1" src="assets/vo.wav" at="0.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    const staleSec = (fs.statSync(filmPath).mtimeMs - 5000) / 1000;
    fs.utimesSync(masterWav, staleSec, staleSec);
    const staleRep = auditOpenFilmProjectDir(temp);
    assert.equal(staleRep.警告.filter(w => w.includes('数字死寂黑洞预警')).length, 0, '旧渲染音频比最新 film.html 旧时应跳过死寂扫描');

    // 3. Head 0.45s silence + soft ~-42dBFS ambience in middle (ffmpeg sine defaults to -18dBFS, -18-24=-42dBFS) + tail 1.3s silence -> 0 warnings
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,4.500" at="0.000" muted></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo1" src="assets/vo.wav" at="0.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000:duration=0.45',
      '-f', 'lavfi', '-i', 'sine=frequency=180:sample_rate=48000:duration=2.75',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000:duration=1.30',
      '-filter_complex', '[0:a]aformat=channel_layouts=stereo[a0];[1:a]aformat=channel_layouts=stereo,volume=-24dB[a1];[2:a]aformat=channel_layouts=stereo[a2];[a0][a1][a2]concat=n=3:v=0:a=1[out]',
      '-map', '[out]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
      masterWav,
    ], { env: bins.env });
    const ambRep = auditOpenFilmProjectDir(temp);
    assert.equal(ambRep.警告.filter(w => w.includes('数字死寂黑洞预警')).length, 0, JSON.stringify(ambRep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检自动抓出单句人声前导超长静音与裁切吞尾字，并支持收紧/留尾/trimOk消除', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-voice-trim-'));
  const bins = resolveMediaBinaries();
  try {
    const assetsDir = path.join(temp, 'assets');
    const rawDir = path.join(temp, 'raw');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'c1.mp4'), Buffer.from('mp4-stub'));

    // Build vo_lead.wav: 0.65s digital silence + 1.0s 440Hz speech + 0.15s tail silence (total 1.80s)
    const voLead = path.join(assetsDir, 'vo_lead.wav');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000:duration=0.65',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.00',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000:duration=0.15',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]',
      '-map', '[out]', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      voLead,
    ], { env: bins.env });

    // Build raw/orig_tail.wav: 0.05s head silence + 1.10s speech (clipped at 0.90s -> swallows 0.25s tail!) + 0.15s tail silence
    const origTail = path.join(rawDir, 'orig_tail.wav');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000:duration=0.05',
      '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=1.10',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000:duration=0.15',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]',
      '-map', '[out]', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      origTail,
    ], { env: bins.env });

    // Compiled normalized copy in assets/aud_S02_vo.wav (representing timeline.json S02 voice trimmed out=0.90)
    const normTail = path.join(assetsDir, 'aud_S02_vo.wav');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-ss', '0', '-to', '0.90', '-i', origTail,
      '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      normTail,
    ], { env: bins.env });

    const filmPath = path.join(temp, 'film.html');
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,1.800" at="0.000" muted data-silent-ok="true"></video>',
      '  <video id="S02" src="assets/c1.mp4#t=0.000,0.900" at="1.800" muted data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_lead" src="assets/vo_lead.wav" at="0.000"></audio>',
      '  <audio id="vo_S02" src="assets/aud_S02_vo.wav" at="1.800"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
      fps: 24,
      shots: [
        { id: 'S01', silentOk: true, video: { src: 'assets/c1.mp4', muted: true } },
        { id: 'S02', silentOk: true, video: { src: 'assets/c1.mp4', muted: true }, voice: { id: 'vo_S02', src: 'raw/orig_tail.wav', in: 0, out: 0.90 } },
      ],
    }, null, 2), 'utf8');

    const badRep = auditOpenFilmProjectDir(temp);
    assert.equal(badRep.状态, 'passed');
    assert.ok(badRep.警告.some(w => w.includes('人声前导静音过长预警') && w.includes('vo_lead')), JSON.stringify(badRep.警告));
    assert.ok(badRep.警告.some(w => w.includes('人声切吞尾字预警') && w.includes('vo_S02')), JSON.stringify(badRep.警告));

    // Fix 1: tighten in to 0.55s (lead silence becomes 0.10s < 0.45s) & relax out to 1.25s (0.10s into tail silence)
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,1.250" at="0.000" muted data-silent-ok="true"></video>',
      '  <video id="S02" src="assets/c1.mp4#t=0.000,1.250" at="1.250" muted data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_lead" src="assets/vo_lead.wav#t=0.550,1.800" at="0.000"></audio>',
      '  <audio id="vo_S02" src="assets/aud_S02_vo.wav" at="1.250"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
      fps: 24,
      shots: [
        { id: 'S01', silentOk: true, video: { src: 'assets/c1.mp4', muted: true } },
        { id: 'S02', silentOk: true, video: { src: 'assets/c1.mp4', muted: true }, voice: { id: 'vo_S02', src: 'raw/orig_tail.wav', in: 0, out: 1.25 } },
      ],
    }, null, 2), 'utf8');
    const fixedRep = auditOpenFilmProjectDir(temp);
    assert.equal(fixedRep.警告.filter(w => w.includes('人声前导静音') || w.includes('人声切吞尾字')).length, 0, JSON.stringify(fixedRep.警告));

    // Fix 2: explicit data-trim-ok / trimOk exemption clears warnings even with untrimmed lead/tail
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,1.800" at="0.000" muted data-silent-ok="true"></video>',
      '  <video id="S02" src="assets/c1.mp4#t=0.000,0.900" at="1.800" muted data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_lead" src="assets/vo_lead.wav" at="0.000" data-trim-ok="true"></audio>',
      '  <audio id="vo_S02" src="assets/aud_S02_vo.wav" at="1.800"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
      fps: 24,
      shots: [
        { id: 'S01', silentOk: true, video: { src: 'assets/c1.mp4', muted: true } },
        { id: 'S02', silentOk: true, video: { src: 'assets/c1.mp4', muted: true }, voice: { id: 'vo_S02', src: 'raw/orig_tail.wav', in: 0, out: 0.90, trimOk: true } },
      ],
    }, null, 2), 'utf8');
    const exemptRep = auditOpenFilmProjectDir(temp);
    assert.equal(exemptRep.警告.filter(w => w.includes('人声前导静音') || w.includes('人声切吞尾字')).length, 0, JSON.stringify(exemptRep.警告));

    // Pre-trimmed loud clip with no internal pause at all: hard truncation must still be flagged; a faded tail must not
    const hardCut = path.join(assetsDir, 'vo_hardcut.wav');
    const fadedTail = path.join(assetsDir, 'vo_faded.wav');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000:duration=1.0',
      '-af', 'volume=12dB', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', hardCut,
    ], { env: bins.env });
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000:duration=1.0',
      '-af', 'volume=12dB,afade=t=out:st=0.7:d=0.3', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', fadedTail,
    ], { env: bins.env });
    fs.rmSync(path.join(temp, 'timeline.json'));
    fs.writeFileSync(filmPath, [
      '<film>',
      '<section id="track_main_picture">',
      '  <video id="S01" src="assets/c1.mp4#t=0.000,1.000" at="0.000" muted data-silent-ok="true"></video>',
      '  <video id="S02" src="assets/c1.mp4#t=0.000,1.000" at="1.000" muted data-silent-ok="true"></video>',
      '</section>',
      '<section id="track_vo_main">',
      '  <audio id="vo_hardcut" src="assets/vo_hardcut.wav" at="0.000"></audio>',
      '  <audio id="vo_faded" src="assets/vo_faded.wav" at="1.000"></audio>',
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    for (const stale of ['vo_lead.wav', 'aud_S02_vo.wav']) fs.rmSync(path.join(assetsDir, stale));
    const hardRep = auditOpenFilmProjectDir(temp);
    assert.ok(hardRep.警告.some(w => w.includes('人声尾字疑似硬截断预警') && w.includes('vo_hardcut')), JSON.stringify(hardRep.警告));
    assert.equal(hardRep.警告.some(w => w.includes('vo_faded')), false, JSON.stringify(hardRep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('DOC-16 OpenFilm体检拦截 timeline.json 引用仓库 素材库/音乐/ 下的未核版权曲目', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-unlicensed-music-'));
  try {
    const assetsDir = path.join(temp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'clip01.mp4'), Buffer.from('mp4-stub'));
    fs.writeFileSync(path.join(assetsDir, 'bgm_track.wav'), makeWav(2.0));
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture"><video id="S01" src="assets/clip01.mp4" at="0" muted data-silent-ok="true"></video></section>',
        '<section id="track_bgm"><audio id="bgm" src="assets/bgm_track.wav" at="0"></audio></section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    const relToMusic = path.relative(temp, path.join(ROOT, '素材库', '音乐', '未核版权测试', '待核样曲.mp3')).replace(/\\/g, '/');
    const absToMusic = path.join(ROOT, '素材库', '音乐', '未核版权测试', '另一首待核.wav');
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [{ id: 'S01', silentOk: true, video: { src: 'assets/clip01.mp4', muted: true }, voice: { src: absToMusic } }],
        audioTracks: { bgm: [{ id: 'bgm', src: `${relToMusic}#t=0,2` }] },
      }, null, 2),
      'utf8',
    );

    const badRep = auditOpenFilmProjectDir(temp);
    assert.equal(badRep.状态, 'blocked');
    assert.ok(badRep.错误.some(e => e.includes('未核版权测试') && e.includes('$.audioTracks.bgm[0].src')), JSON.stringify(badRep.错误));
    assert.ok(badRep.错误.some(e => e.includes('未核版权测试') && e.includes('$.shots[0].voice.src')), JSON.stringify(badRep.错误));

    // Replace with project-local licensed source -> passes
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [{ id: 'S01', silentOk: true, video: { src: 'assets/clip01.mp4', muted: true } }],
        audioTracks: { bgm: [{ id: 'bgm', src: 'assets/bgm_track.wav' }] },
      }, null, 2),
      'utf8',
    );
    const okRep = auditOpenFilmProjectDir(temp);
    assert.equal(okRep.状态, 'passed', JSON.stringify(okRep.错误));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('OpenFilm体检自动抓出专业剪辑缺陷：字幕闪烁/超长/快闪/重叠、节奏碎剁、转场/打击违规、对白响度跳变与同场跳色', () => {
  const temp = fs.mkdtempSync(path.join(BASE, '.openfilm-pro-qc-'));
  const bins = resolveMediaBinaries();
  try {
    const assetsDir = path.join(temp, 'assets');
    const cacheDir = path.join(temp, '.pipeline-cache');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    const makeVid = (name, color, dur) => {
      execFileSync(bins.ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=${dur}`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
        path.join(assetsDir, name),
      ], { env: bins.env });
    };
    const makeVo = (name, vol) => {
      execFileSync(bins.ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.8',
        '-af', `volume=${vol},afade=t=in:st=0:d=0.05,afade=t=out:st=0.72:d=0.08`,
        '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
        path.join(assetsDir, name),
      ], { env: bins.env });
    };

    // 3 段连续极短镜 (<1.3s) + 同场景 cave 从深暗跳到高白
    makeVid('s1.mp4', '#101824', 0.9);
    makeVid('s2.mp4', '#e8f0f8', 0.9);
    makeVid('s3.mp4', '#e0e8f0', 0.9);
    makeVo('vo_loud.wav', 0.70);
    makeVo('vo_quiet.wav', 0.12);

    // 合并生成 base_video_only.mp4 供同场景 signalstats 检测
    const listTxt = path.join(cacheDir, 'list.txt');
    fs.writeFileSync(
      listTxt,
      ['s1.mp4', 's2.mp4', 's3.mp4'].map(f => `file '${path.join(assetsDir, f).replace(/\\/g, '/')}'`).join('\n') + '\n',
      'utf8',
    );
    execFileSync(bins.ffmpeg, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c', 'copy', path.join(cacheDir, 'base_video_only.mp4')], { env: bins.env });

    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,0.9" at="0" muted data-silent-ok="true"></video>',
        '  <video id="S2" src="assets/s2.mp4#t=0,0.9" at="0.9" muted data-silent-ok="true"></video>',
        '  <video id="S3" src="assets/s3.mp4#t=0,0.9" at="1.8" muted data-silent-ok="true"></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="vo_loud" src="assets/vo_loud.wav" at="0.05"></audio>',
        '  <audio id="vo_quiet" src="assets/vo_quiet.wav" at="1.20"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );

    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'cave', silentOk: true, impact: { atSec: 0.4, freezeFrames: 2 }, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'cave', silentOk: true, impact: { atSec: 0.4, freezeFrames: 2 }, video: { src: 'assets/s2.mp4', muted: true } },
          { id: 'S3', scene: 'cave', silentOk: true, transitionIn: { type: 'dissolve', duration: 0.05 }, video: { src: 'assets/s3.mp4', muted: true } },
        ],
        subtitles: [
          { start: 0.0, end: 1.00, text: '这是一行故意写得超级长超过十六个汉字的手机大字字幕' },
          { start: 0.95, end: 1.25, text: '快闪一二三四五六' },
        ],
      }, null, 2),
      'utf8',
    );

    // Ensure base_video_only.mp4 mtime >= timeline.json mtime so color QC reads it as fresh
    const now = new Date(Date.now() + 200);
    fs.utimesSync(path.join(cacheDir, 'base_video_only.mp4'), now, now);

    const rep = auditOpenFilmProjectDir(temp);
    assert.equal(rep.状态, 'passed', JSON.stringify(rep.错误));
    assert.ok(rep.警告.some(w => w.includes('字幕单行超长预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('字幕阅读过快/闪现预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('字幕重叠预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('字幕切点闪烁带预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('转场时长异常提醒')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('相邻对白响度剧变预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('同场景跨镜光色跳变预警') && w.includes('S1 → S2')), JSON.stringify(rep.警告));

    // 连续 3 个 <1.3s 快切蒙太奇现应正常放行，不再机械报碎剁预警
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'cave', silentOk: true, colorJumpOk: true, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'cave', silentOk: true, colorJumpOk: true, video: { src: 'assets/s2.mp4', muted: true } },
          { id: 'S3', scene: 'cave', silentOk: true, colorJumpOk: true, video: { src: 'assets/s3.mp4', muted: true } },
        ],
        subtitles: [
          { start: 0.0, end: 0.88, text: '第一句字幕' },
          { start: 1.12, end: 2.30, text: '正常第二句字幕' },
        ],
      }, null, 2),
      'utf8',
    );
    const chopRep = auditOpenFilmProjectDir(temp);
    assert.equal(chopRep.状态, 'passed');
    assert.ok(!chopRep.警告.some(w => w.includes('节奏碎剁预警')), JSON.stringify(chopRep.警告));

    // Fix pacing exemption & equal loudness VIA <audio volume> (P0-1 regression) + punctuation-heavy short line (P1-3 regression) -> 0 warnings
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,0.9" at="0" muted data-silent-ok="true"></video>',
        '  <video id="S2" src="assets/s2.mp4#t=0,0.9" at="0.9" muted data-silent-ok="true"></video>',
        '  <video id="S3" src="assets/s3.mp4#t=0,0.9" at="1.8" muted data-silent-ok="true"></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="vo_loud" src="assets/vo_loud.wav" at="0.05" volume="0.18"></audio>',
        '  <audio id="vo_quiet" src="assets/vo_quiet.wav" at="1.20" volume="1.0"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'cave', silentOk: true, shortOk: true, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'cave', silentOk: true, shortOk: true, colorJumpOk: true, video: { src: 'assets/s2.mp4', muted: true } },
          { id: 'S3', scene: 'cave', silentOk: true, shortOk: true, video: { src: 'assets/s3.mp4', muted: true } },
        ],
        subtitles: [
          // 跨硬切 0.90s：后句贴齐 0.90s，前句提前 2 帧 (0.82s) 避让，且含高密度中文标点 -> 均不得误报
          { start: 0.0, end: 0.82, text: '六、六十万倍？！' },
          { start: 0.90, end: 2.30, text: '正常第二句字幕' },
        ],
      }, null, 2),
      'utf8',
    );
    const cleanRep = auditOpenFilmProjectDir(temp);
    assert.equal(cleanRep.状态, 'passed');
    assert.equal(cleanRep.警告.length, 0, JSON.stringify(cleanRep.警告));

    // Verify red impact flash is allowed as a creative anime silhouette option (no longer hard-blocked)
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'cave', silentOk: true, shortOk: true, impact: { atSec: 0.3, flashMode: 'red' }, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'cave', silentOk: true, shortOk: true, colorJumpOk: true, video: { src: 'assets/s2.mp4', muted: true } },
          { id: 'S3', scene: 'cave', silentOk: true, shortOk: true, video: { src: 'assets/s3.mp4', muted: true } },
        ],
      }, null, 2),
      'utf8',
    );
    const redRep = auditOpenFilmProjectDir(temp);
    assert.equal(redRep.状态, 'passed', JSON.stringify(redRep.错误));
    assert.equal(redRep.错误.some(e => e.includes('打击特效禁用红闪')), false);

    // 演播室播完硬接纯无声动作短插镜 -> 触发音画分家假蒙太奇提醒；拉 audioTailSec 声桥叠合后告警自动解除
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'studio', pictureDomain: 'studio', silentOk: true, shortOk: true, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'river', pictureDomain: 'live', shortOk: true, colorJumpOk: true, video: { src: 'assets/s2.mp4', muted: true, ambientOnly: true } },
          { id: 'S3', scene: 'cave', pictureDomain: 'live', silentOk: true, shortOk: true, colorJumpOk: true, video: { src: 'assets/s3.mp4', muted: true } },
        ],
        subtitles: [
          { start: 0.05, end: 0.80, text: '演播室聊烧陶罐' },
        ],
      }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,0.9" at="0" muted data-silent-ok="true"></video>',
        '  <video id="S2" src="assets/s2.mp4#t=0,0.9" at="0.9" muted data-silent-ok="true"></video>',
        '  <video id="S3" src="assets/s3.mp4#t=0,0.9" at="1.8" muted data-silent-ok="true"></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="vo_loud" src="assets/vo_loud.wav#t=0,0.75" at="0.05" volume="0.18"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const fakeMontageRep = auditOpenFilmProjectDir(temp);
    assert.ok(fakeMontageRep.警告.some(w => w.includes('音画分家假蒙太奇提醒') && w.includes('video/S1 → video/S2')), JSON.stringify(fakeMontageRep.警告));

    // 收短 S1 坐席画面至 0.45s，让 S2 动作画面提前在 0.45s 切入叠在 vo_loud (0.05–0.85s) 解说后半段上 -> 告警自动解除
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,0.45" at="0" muted data-silent-ok="true"></video>',
        '  <video id="S2" src="assets/s2.mp4#t=0,0.9" at="0.45" muted data-silent-ok="true"></video>',
        '  <video id="S3" src="assets/s3.mp4#t=0,0.9" at="1.35" muted data-silent-ok="true"></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="vo_loud" src="assets/vo_loud.wav#t=0,0.80" at="0.05" volume="0.18"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const fixedMontageRep = auditOpenFilmProjectDir(temp);
    assert.ok(!fixedMontageRep.警告.some(w => w.includes('音画分家假蒙太奇提醒')), JSON.stringify(fixedMontageRep.警告));

    // Netflix TTSG：L-Cut 声桥（vo_loud 0.05..0.57s 跨过 0.45s 硬切点自然落尾，字幕随声在 0.57s 收口距切点 120ms）应豁免切点闪烁带误报
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [
          { id: 'S1', scene: 'studio', pictureDomain: 'studio', silentOk: true, shortOk: true, video: { src: 'assets/s1.mp4', muted: true } },
          { id: 'S2', scene: 'river', pictureDomain: 'live', shortOk: true, colorJumpOk: true, video: { src: 'assets/s2.mp4', muted: true, ambientOnly: true } },
          { id: 'S3', scene: 'cave', pictureDomain: 'live', silentOk: true, shortOk: true, colorJumpOk: true, video: { src: 'assets/s3.mp4', muted: true } },
        ],
        subtitles: [
          { start: 0.05, end: 0.57, text: '演播室声桥' },
          { start: 0.66, end: 1.12, text: '继续叠画' },
        ],
      }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,0.45" at="0" muted data-silent-ok="true"></video>',
        '  <video id="S2" src="assets/s2.mp4#t=0,0.9" at="0.45" muted data-silent-ok="true"></video>',
        '  <video id="S3" src="assets/s3.mp4#t=0,0.9" at="1.35" muted data-silent-ok="true"></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="vo_loud" src="assets/vo_loud.wav#t=0,0.80" at="0.05" volume="0.18"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    const lCutSubRep = auditOpenFilmProjectDir(temp);
    assert.ok(!lCutSubRep.警告.some(w => w.includes('字幕切点闪烁带预警')), JSON.stringify(lCutSubRep.警告));

    // 专项预检.mjs 剪辑入口同样支持 L-Cut 声桥字幕豁免与假蒙太奇提醒
    const precheckCli = fileURLToPath(new URL('../入口/专项预检.mjs', import.meta.url));
    const precheckInput = [
      JSON.stringify({
        id: 'pre-fake',
        专项: '剪辑',
        timeline: {
          fps: 24,
          shots: [
            { id: 'S1', pictureDomain: 'studio', video: { src: 's1.mp4', in: 0, out: 3, muted: false } },
            { id: 'S2', pictureDomain: 'live', video: { src: 's2.mp4', in: 0, out: 3, muted: true, ambientOnly: true } },
          ],
          subtitles: [{ start: 0.2, end: 2.8, text: '坐着干聊完' }],
        },
        videoTimeline: [{ id: 'S1', start: 0 }, { id: 'S2', start: 3 }],
      }),
      JSON.stringify({
        id: 'pre-lcut',
        专项: '剪辑',
        timeline: {
          fps: 24,
          shots: [
            { id: 'S1', pictureDomain: 'studio', video: { src: 's1.mp4', in: 0, out: 2, muted: false, audioTailSec: 1.2 } },
            { id: 'S2', pictureDomain: 'live', video: { src: 's2.mp4', in: 0, out: 3, muted: true, ambientOnly: true } },
          ],
          subtitles: [{ start: 0.2, end: 2.12, text: '声桥跨切点自然收口' }],
        },
        videoTimeline: [{ id: 'S1', start: 0 }, { id: 'S2', start: 2 }],
      }),
    ].join('\n') + '\n';
    const preOut = execFileSync(process.execPath, [precheckCli], { input: precheckInput, encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)
      .map(line => JSON.parse(line));
    assert.ok(preOut[0].警告.some(w => w.includes('音画分家假蒙太奇提醒')), JSON.stringify(preOut[0].警告));
    assert.ok(!preOut[1].警告.some(w => w.includes('音画分家假蒙太奇提醒')), JSON.stringify(preOut[1].警告));
    assert.ok(!preOut[1].警告.some(w => w.includes('字幕切点闪烁带预警')), JSON.stringify(preOut[1].警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});


test('平台发布包核验：双画幅、ASS安全区、静音拦截和旧版仅 SHA-256 签发阻断', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-release-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();

  const makeMasterMp4 = (outAbs, { width = 1920, height = 1080, dur = 2.0, silent = false } = {}) => {
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const audioInput = silent ? 'anullsrc=r=48000:cl=stereo' : 'sine=frequency=440:sample_rate=48000';
    const af = silent ? ['-af', 'anull'] : ['-af', 'volume=-12dB'];
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=#223344:s=${width}x${height}:r=24:d=${dur}`,
      '-f', 'lavfi', '-t', String(dur), '-i', audioInput,
      ...af,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest',
      outAbs,
    ], { env: bins.env, windowsHide: true });
  };

  const initRes = 初始化(tmpRoot, { 项目: 'PJREL9', 名称: '发布核验测试剧' });
  const projDir = initRes.项目目录;

  // 登记 1 条采用 EP 资产以满足 SSOT 核验
  运行项目(tmpRoot, 'PJREL9', true, c => {
    const epReg = 登记(c, { 类型: 'EP', 标题: '第1集AI分镜主源', 原因: 'SSOT证据链' }, 'rel-ep1');
    保存(c, {
      资产编号: epReg.资产编号,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: 'PJREL9', asset_id: epReg.资产编号, version: '1.0.0', type: 'EP', refs: [],
        data: { episode: 'EP01', shots: [{ seg: 'EP01-S01', duration: 6, prompt: '6 秒，16:9，1080p。冰渊前哨。' }] },
      },
    });
    采用版本(c, { 资产编号: epReg.资产编号, 版本号: '1.0.0', 依据: '封版' });
  });

  // 1) EP01 仅 16:9 + EP02 仅 9:16 在 --画幅 dual 下必须逐集阻断
  const masterDir = path.join(projDir, '交付', '定稿成片');
  makeMasterMp4(path.join(masterDir, 'EP01_16x9_纯净母版.mp4'), { width: 1920, height: 1080 });
  makeMasterMp4(path.join(masterDir, 'EP01_16x9_硬字幕版.mp4'), { width: 1920, height: 1080 });
  makeMasterMp4(path.join(masterDir, 'EP02_9x16_纯净母版.mp4'), { width: 1080, height: 1920 });
  makeMasterMp4(path.join(masterDir, 'EP02_9x16_硬字幕版.mp4'), { width: 1080, height: 1920 });

  const crossEpDual = await 运行项目(tmpRoot, 'PJREL9', false, c => 核验平台发布包(c, { 画幅: 'dual' }));
  assert.equal(crossEpDual.状态, 'blocked');
  assert.ok(crossEpDual.错误.some(e => e.includes('EP01') && e.includes('[逐集双画幅缺失P0]')));
  assert.ok(crossEpDual.错误.some(e => e.includes('EP02') && e.includes('[逐集双画幅缺失P0]')));

  // 2) 补齐 EP01 双画幅和合规 ASS；完整哈希只满足技术核验。
  makeMasterMp4(path.join(masterDir, 'EP01_9x16_纯净母版.mp4'), { width: 1080, height: 1920 });
  makeMasterMp4(path.join(masterDir, 'EP01_9x16_硬字幕版.mp4'), { width: 1080, height: 1920 });
  fs.writeFileSync(path.join(masterDir, 'EP01_16x9.ass'), '[Script Info]\nPlayResX: 1920\nPlayResY: 1080\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,SimHei,52,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,80,80,58,1\n', 'utf8');
  fs.writeFileSync(path.join(masterDir, 'EP01_9x16.ass'), '[Script Info]\nPlayResX: 1080\nPlayResY: 1920\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: MobileMain,SimHei,58,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,64,140,269,1\n', 'utf8');

  const okEp1 = await 运行项目(tmpRoot, 'PJREL9', false, c => 核验平台发布包(c, { 集: 'EP01', 画幅: 'dual' }));
  assert.equal(okEp1.状态, 'passed', JSON.stringify(okEp1.错误));
  assert.equal(okEp1.警告.filter(w => w.includes('字幕安全区') || w.includes('字幕底距')).length, 0);

  const badSignRel = '交付/EP01_bad_signoff.json';
  const signPayload = {
    signedBy: '总制片·周澜',
    signedAt: '2026-12-09T20:30:00+08:00',
    files: okEp1.成片明细.map(f => ({ file: f.file, sha256: '0'.repeat(64) })),
  };
  fs.writeFileSync(path.join(projDir, badSignRel), JSON.stringify(signPayload, null, 2), 'utf8');
  const rejected = await 运行项目(tmpRoot, 'PJREL9', false, c => 核验平台发布包(c, { 集: 'EP01', 画幅: 'dual', 签发单: badSignRel }));
  assert.equal(rejected.状态, 'blocked');
  assert.ok(rejected.错误.some(e => e.includes('哈希已变化')));

  const goodSignRel = '交付/EP01_good_signoff.json';
  signPayload.files = okEp1.成片明细.map(f => ({ file: f.file, sha256: f.fullSha256 }));
  fs.writeFileSync(path.join(projDir, goodSignRel), JSON.stringify(signPayload, null, 2), 'utf8');
  const signed = await 运行项目(tmpRoot, 'PJREL9', false, c => 核验平台发布包(c, { 集: 'EP01', 画幅: 'dual', 签发单: goodSignRel }));
  assert.equal(signed.状态, 'blocked', JSON.stringify(signed.错误));
  assert.ok(signed.错误.some(error => error.includes('缺少与实际成片 SHA-256 相符')));
  assert.equal(signed.签发回执, undefined);

  // 3) 纯静音母版必须硬拦截
  const silentDir = path.join(projDir, '交付', '静音测试');
  makeMasterMp4(path.join(silentDir, 'EP03_16x9_纯净母版.mp4'), { width: 1920, height: 1080, silent: true });
  const silentRes = await 运行项目(tmpRoot, 'PJREL9', false, c => 核验平台发布包(c, { 视频: '交付/静音测试/EP03_16x9_纯净母版.mp4' }));
  assert.equal(silentRes.状态, 'blocked');
  assert.ok(silentRes.错误.some(e => e.includes('静音') || e.includes('无声')), JSON.stringify(silentRes.错误));
});

test('构建原片索引（制片 原片索引）：多版本分组统计与 --演练 不写盘', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-clip-index-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();

  const makeClip = (outAbs, w = 1280, h = 720) => {
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=#224466:s=${w}x${h}:r=24:d=1.5`,
      '-f', 'lavfi', '-t', '1.5', '-i', 'sine=frequency=440:sample_rate=48000',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      outAbs,
    ], { env: bins.env, windowsHide: true });
  };

  const initRes = 初始化(tmpRoot, { 项目: 'PJIDX', 名称: '原片索引测试剧' });
  const projDir = initRes.项目目录;
  const retDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
  makeClip(path.join(retDir, 'EP1-S01_V1.mp4'), 1280, 720);
  makeClip(path.join(retDir, 'EP1-S01_V2.mp4'), 1280, 720);
  makeClip(path.join(retDir, 'EP1-S02.mp4'), 1920, 1080);

  const dryRes = 构建原片索引({ id: 'PJIDX', dir: projDir }, { 演练: true });
  assert.equal(dryRes.原片总数, 3);
  assert.equal(dryRes.多版本组数, 1);
  assert.equal(dryRes.输出文件, null);

  const realRes = 构建原片索引({ id: 'PJIDX', dir: projDir }, {});
  assert.equal(realRes.原片总数, 3);
  assert.equal(fs.existsSync(path.join(projDir, realRes.输出文件)), true);
});

test('外语/方言中文字幕对齐校验：拦截 EXIT 错配无关汉字，anchorShotId+offsetSec 精准对齐 12.5s', async (t) => {
  const tlWithTarget = { foreignSigns: [{ id: 'c_exit', start: 1.0, end: 3.0, rawText: 'EXIT', zhText: '安全出口' }] };
  assert.ok(auditChineseSubtitleAlignment({ timeline: tlWithTarget, subtitles: [{ start: 1.0, end: 3.0, text: '今天天气真好' }] }).length > 0);
  assert.ok(auditChineseSubtitleAlignment({ timeline: { foreignSigns: [{ id: 'c_exit', start: 1.0, end: 3.0, rawText: 'EXIT' }] }, subtitles: [{ start: 1.0, end: 3.0, text: '今天天气真好' }] }).length > 0);
  assert.equal(auditChineseSubtitleAlignment({ timeline: tlWithTarget, subtitles: [{ start: 1.0, end: 3.0, text: '前方安全出口' }] }).length, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-anchor-align-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  const proj = path.join(tmpDir, '交付', 'OpenFilm工程', 'EP07_锚点字幕');
  fs.mkdirSync(path.join(proj, 'raw'), { recursive: true });
  for (const s of ['s1.mp4', 's2.mp4', 's3.mp4']) {
    execFileSync(bins.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=#112233:s=640x360:r=24:d=6', '-f', 'lavfi', '-t', '6', '-i', 'sine=frequency=220', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(proj, 'raw', s)], { env: bins.env, windowsHide: true });
  }
  execFileSync(bins.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-t', '3', '-i', 'sine=frequency=520:sample_rate=48000', path.join(proj, 'raw', 'foreign_song.wav')], { env: bins.env, windowsHide: true });

  const tlPath = path.join(proj, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    schemaVersion: '1.0', episodeId: 'EP07', episodeNumber: 7, title: '锚点外语字幕校验', fps: 24, width: 1920, height: 1080,
    shots: [
      { id: 'S01', mode: 'direct', duration: 6.0, video: { src: 'raw/s1.mp4', in: 0, out: 6.0, muted: true } },
      { id: 'S02', mode: 'direct', duration: 6.0, video: { src: 'raw/s2.mp4', in: 0, out: 6.0, muted: true } },
      { id: 'S03', mode: 'direct', duration: 6.0, video: { src: 'raw/s3.mp4', in: 0, out: 6.0, muted: true } },
    ],
    overlays: [],
    audioTracks: {
      track_amb: [{ id: 'song_en_1', src: 'raw/foreign_song.wav', anchorShotId: 'S03', offsetSec: 0.5, duration: 3.0, lang: 'en', text: 'Into the frozen night', zhText: '走入凛冽寒夜' }],
    },
  }, null, 2), 'utf8');

  await 编译时间线({ id: 'PJ910', dir: tmpDir }, { 工程: proj, 档位: 'preview' });
  const assFiles = fs.readdirSync(path.join(proj, 'exports')).filter(f => f.endsWith('.ass'));
  assert.ok(assFiles.length >= 1);
  const assContent = fs.readFileSync(path.join(proj, 'exports', assFiles[0]), 'utf8');
  assert.ok(assContent.includes('0:00:12.50,0:00:15.50') && assContent.includes('走入凛冽寒夜'), assContent);
  assert.equal(auditOpenFilmProjectDir(proj).状态, 'passed');
  const filmPath = path.join(proj, 'film.html');
  fs.appendFileSync(filmPath, '\n<!-- Studio edit -->\n');
  const newer = new Date(Date.now() + 2000);
  fs.utimesSync(filmPath, newer, newer);
  const afterNativeEdit = auditOpenFilmProjectDir(proj);
  assert.ok(!afterNativeEdit.警告.some(message => message.includes('规范中文字幕覆盖不足')), JSON.stringify(afterNativeEdit.警告));

  // 模拟编译后改过时间线，另有时间戳较新的旧 ASS。体检必须以当前锚点为准。
  const timeline = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  timeline.subtitles = [{
    anchorShotId: 'S03', offsetSec: 0.5, start: 1, end: 4, cueId: 'song_en_1', text: '走入凛冽寒夜',
  }];
  fs.writeFileSync(tlPath, JSON.stringify(timeline));
  const planPath = path.join(proj, '.pipeline-cache', 'compiled_plan.json');
  const stalePlan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  stalePlan.audioEvents.find(event => event.id === 'song_en_1').at = 1;
  fs.writeFileSync(planPath, JSON.stringify(stalePlan));
  fs.writeFileSync(path.join(proj, 'exports', assFiles[0]),
    'Dialogue: 0,0:00:01.00,0:00:04.00,Default,song_en_1,0,0,0,,过期译文\n');
  const current = auditOpenFilmProjectDir(proj);
  assert.ok(!current.警告.some(message => message.includes('规范中文字幕覆盖不足')), JSON.stringify(current.警告));
});

test('OpenFilm体检拦截左上角 loc_badge 与 live_hud 叠字及同期声>1帧漂移', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-drift-ui-'));
  try {
    fs.mkdirSync(path.join(temp, 'assets'), { recursive: true });
    const bins = resolveMediaBinaries();
    execFileSync(bins.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=#112233:s=320x180:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(temp, 'assets', 's1.mp4')], { env: bins.env, windowsHide: true });
    execFileSync(bins.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-t', '4', '-i', 'sine=frequency=440:sample_rate=48000', path.join(temp, 'assets', 'nat_s1.wav')], { env: bins.env, windowsHide: true });
    fs.writeFileSync(
      path.join(temp, 'film.html'),
      [
        '<film>',
        '<section id="track_main_picture">',
        '  <video id="S1" src="assets/s1.mp4#t=0,4.000" at="0.000" muted></video>',
        '</section>',
        '<section id="track_vo_main">',
        '  <audio id="nat_S1" src="assets/nat_s1.wav#t=0,4.000" at="0.250" volume="1.0"></audio>',
        '</section>',
        '</film>',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(temp, 'timeline.json'),
      JSON.stringify({
        fps: 24,
        shots: [{ id: 'S1', video: { src: 'assets/s1.mp4', in: 0, out: 4, muted: true } }],
        overlays: [
          { id: 'ov_loc', type: 'loc_badge', cues: [{ start: 0.1, end: 2.2, text: '测试地点' }] },
          { id: 'ov_live', type: 'live_hud', anchorShotId: 'S1', windows: [{ id: 'W1', offsetSec: 0.1, duration: 1, comments: [] }] },
        ],
      }, null, 2),
      'utf8',
    );
    const rep = auditOpenFilmProjectDir(temp, { checkVoiceTrim: false, checkDigitalSilence: false });
    assert.equal(rep.状态, 'blocked');
    assert.ok(rep.错误.some(e => e.includes('左上角公播UI叠字阻断')), JSON.stringify(rep.错误));
    assert.ok(rep.错误.some(e => e.includes('同期声与画面切点漂移阻断')), JSON.stringify(rep.错误));
    const cache = path.join(temp, '.pipeline-cache');
    fs.mkdirSync(cache);
    fs.writeFileSync(path.join(cache, 'compiled_plan.json'), JSON.stringify({
      timelineSha256: SHA(fs.readFileSync(path.join(temp, 'timeline.json'), 'utf8')),
      nativeCompile: { filmSha256: SHA(fs.readFileSync(path.join(temp, 'film.html'), 'utf8')) },
      editorialOverlays: [{ type: 'live_hud', windows: [{ id: 'W1', start: 2.7, end: 3.7 }] }],
    }));
    const compiled = auditOpenFilmProjectDir(temp, { checkVoiceTrim: false, checkDigitalSilence: false });
    assert.ok(!compiled.错误.some(e => e.includes('左上角公播UI叠字阻断')), JSON.stringify(compiled.错误));

    const filmPath = path.join(temp, 'film.html');
    const pagesDir = path.join(temp, 'pages');
    fs.mkdirSync(pagesDir);
    fs.writeFileSync(path.join(pagesDir, 'ov_live.html'), '<p>直播</p>');
    const renderPage = (attrs = '', at = 0) => `<section ${attrs}><iframe id="ov_live" src="pages/ov_live.html" at="${at}"></iframe></section>`;
    const baseHtml = fs.readFileSync(filmPath, 'utf8');
    fs.writeFileSync(path.join(cache, 'compiled_plan.json'), JSON.stringify({
      timelineSha256: SHA(fs.readFileSync(path.join(temp, 'timeline.json'), 'utf8')),
      overlayPages: [{ id: 'ov_live', at: 0 }],
      editorialOverlays: [{ id: 'ov_live', type: 'live_hud', windows: [{ id: 'W1', start: 0.1, end: 1.1 }] }],
    }));
    const collision = () => auditOpenFilmProjectDir(temp, { checkVoiceTrim: false, checkDigitalSilence: false })
      .错误.some(e => e.includes('左上角公播UI叠字阻断'));
    fs.writeFileSync(filmPath, baseHtml.replace('<film>', '<film>' + renderPage()));
    assert.equal(collision(), true);
    fs.writeFileSync(filmPath, baseHtml.replace('<film>', '<film>' + renderPage('hidden')));
    assert.equal(collision(), false);
    fs.writeFileSync(filmPath, baseHtml.replace('<film>', '<film>' + renderPage('', 2.5)));
    assert.equal(collision(), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('原生双行清透人物介绍标签 char_badge：非不透明依赖隔离、左下弹幕防撞与漏挂首秀提醒', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'of-char-badge-'));
  try {
    fs.mkdirSync(path.join(temp, 'pages'), { recursive: true });
    fs.mkdirSync(path.join(temp, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(temp, 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(temp, 'fonts', 'NotoSansSC-Bold.ttf'), 'font');
    fs.writeFileSync(path.join(temp, 'assets', 'shot1.mp4'), 'v');
    fs.writeFileSync(path.join(temp, 'assets', 'unrelated_junk.png'), 'unused');

    // 1) renderCharBadgePage 生成的动态 HUD 页面虽然含 JS 几何模板字面量，但 conservative 依赖扫描不得误标 opaque 吸进无关 assets
    const charHtml = renderCharBadgePage({
      hudStyle: 'ip004-clear',
      width: 1920,
      height: 1080,
      fps: 24,
      duration: 6,
      cues: [{ start: 0.4, end: 2.9, name: '李冰儿', role: '龙国科研院 · 青年研究员', side: 'right' }],
    });
    fs.writeFileSync(path.join(temp, 'pages', 'ov_char.html'), charHtml, 'utf8');
    const deps = collectOpenFilmDependencies(temp, '<iframe src="pages/ov_char.html"></iframe>', { conservative: true });
    assert.equal(deps.opaque, false, '自产动态 HUD 页纯几何模板字面量不得触发 opaque 全目录扫描');
    assert.equal(deps.files.has('assets/unrelated_junk.png'), false);

    // 而真正动态拼本地素材路径的模板字面量仍必须标 opaque
    fs.writeFileSync(path.join(temp, 'pages', 'dyn.html'), '<script>const u = `assets/${id}.png`;</script>', 'utf8');
    const dynDeps = collectOpenFilmDependencies(temp, '<iframe src="pages/dyn.html"></iframe>', { conservative: true });
    assert.equal(dynDeps.opaque, true);

    // 2) char_badge(side="left") 与左下公播弹幕窗重叠阻断，改 side="right" 后解除；debutCharacters 漏挂时触发 P1 提醒
    fs.writeFileSync(path.join(temp, 'film.html'), [
      '<film data-fps="24">',
      '<section id="track_main_picture"><video id="S01" src="assets/shot1.mp4#t=0,6" at="0"></video></section>',
      '<section id="layer_overlays"><iframe id="ov_live" src="pages/ov_char.html" at="0"></iframe><iframe id="ov_char" src="pages/ov_char.html" at="0"></iframe></section>',
      '</film>',
    ].join('\n'), 'utf8');

    const writeTl = (side, debutCharacters) => {
      fs.writeFileSync(path.join(temp, 'timeline.json'), JSON.stringify({
        fps: 24,
        width: 1920,
        height: 1080,
        debutCharacters,
        shots: [{ id: 'S01', duration: 6, video: { src: 'assets/shot1.mp4', in: 0, out: 6, muted: true }, silentOk: true }],
        overlays: [
          {
            id: 'ov_live',
            type: 'live_hud',
            windows: [{ id: 'W1', start: 0.2, end: 4.0, comments: [{ user: '网友甲', msg: '好快！', at: 0.5 }] }],
          },
          {
            id: 'ov_char',
            type: 'char_badge',
            cues: [{ id: 'C1', start: 0.5, end: 3.0, name: '李冰儿', role: '青年研究员', side }],
          },
        ],
      }, null, 2), 'utf8');
    };

    writeTl('left', ['李冰儿', '李中将']);
    const repLeft = auditOpenFilmProjectDir(temp, { checkVoiceTrim: false, checkDigitalSilence: false });
    assert.ok(repLeft.错误.some(e => e.includes('左下角公播UI叠字阻断')), JSON.stringify(repLeft.错误));
    assert.ok(repLeft.警告.some(w => w.includes('[疑似漏挂人物介绍标签]') && w.includes('李中将') && !w.includes('李冰儿')), JSON.stringify(repLeft.警告));

    writeTl('right', ['李冰儿']);
    const repRight = auditOpenFilmProjectDir(temp, { checkVoiceTrim: false, checkDigitalSilence: false });
    assert.equal(repRight.错误.some(e => e.includes('左下角公播UI叠字阻断')), false, JSON.stringify(repRight.错误));
    assert.equal(repRight.警告.some(w => w.includes('[疑似漏挂人物介绍标签]')), false, JSON.stringify(repRight.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('后期 补人物标签 补齐母版人物标签：防覆写保护与真实 OpenFilm 叠层 + -c:a copy 零损音轨补挂', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'of-char-patch-e2e-'));
  const bins = resolveMediaBinaries();
  try {
    const cleanIn = path.join(temp, 'clean_master.mp4');
    const cleanOut = path.join(temp, 'patched_clean.mp4');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x162436:s=640x360:r=24:d=2.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      cleanIn,
    ], { env: bins.env });

    const cues = [{ id: 'c1', name: '李冰儿', role: '材料研究员', side: 'right', start: 0.4, end: 1.5 }];

    await assert.rejects(
      () => 补齐母版人物标签({ dir: temp, id: 'TEST' }, { 纯净母版: cleanIn, 输出母版: cleanIn, 标签: cues }),
      /禁止与输入纯净母版同路径/u,
    );
    fs.writeFileSync(cleanOut, 'existing');
    await assert.rejects(
      () => 补齐母版人物标签({ dir: temp, id: 'TEST' }, { 纯净母版: cleanIn, 输出母版: cleanOut, 标签: cues }),
      /输出母版已存在/u,
    );
    fs.rmSync(cleanOut, { force: true });

    const openfilmStub = path.join(temp, 'openfilm-alpha-stub.mjs');
    fs.writeFileSync(openfilmStub, `
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const range = (args[2] || '0-1').split('-').map(Number);
const dur = Math.max(0.1, (range[1] || 1) - (range[0] || 0)).toFixed(3);
const html = fs.readFileSync(path.join(process.cwd(), 'pages', 'ov_char_patch.html'), 'utf8');
if (!html.includes('李冰儿') || !html.includes('材料研究员')) process.exit(3);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
execFileSync(${JSON.stringify(bins.ffmpeg)}, [
  '-y', '-v', 'error',
  '-f', 'lavfi', '-i', \`color=c=black@0.0:s=640x360:r=24:d=\${dur},format=rgba,drawbox=x=380:y=260:w=220:h=68:color=0x38bdf8@0.85:t=fill\`,
  '-c:v', 'png', outFile,
]);
`, 'utf8');

    const assFile = path.join(temp, 'subs.ass');
    fs.writeFileSync(assFile, [
      '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 640', 'PlayResY: 360', '',
      '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,24,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,0,0,1,2,1,2,20,20,20,1', '',
      '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:00.20,0:00:01.80,Default,,0,0,0,,测试无损补标字幕', '',
    ].join('\n'), 'utf8');
    const subOut = path.join(temp, 'patched_sub.mp4');

    const res = await 补齐母版人物标签({ dir: temp, id: 'TEST' }, {
      纯净母版: cleanIn,
      字幕: assFile,
      输出母版: cleanOut,
      输出成片: subOut,
      标签: cues,
      _bins: { ...bins, openfilmCmd: process.execPath, openfilmArgsPrefix: [openfilmStub] },
      _gpuLockPath: path.join(temp, '.test-gpu.lock'),
    });
    assert.equal(res.状态, 'patched');
    assert.equal(res.音轨模式, 'copy_lossless');
    assert.ok(fs.existsSync(cleanOut));
    assert.ok(fs.existsSync(subOut));

    const audioHash = (file) => execFileSync(bins.ffmpeg, [
      '-v', 'error', '-i', file, '-map', '0:a:0', '-c', 'copy', '-f', 'md5', '-',
    ], { encoding: 'utf8', env: bins.env }).trim();
    assert.equal(audioHash(cleanOut), audioHash(cleanIn), '-c:a copy 补挂人物标签须保持音轨压缩包 100% 比特级无损一致');
    assert.equal(audioHash(subOut), audioHash(cleanIn), '同步输出带字幕成片同样保持音轨 100% 比特级无损一致');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('质检 发布核验：approvedMaxDurationSec 成片时长超限硬阻断与 durationWaivers 按集豁免放行', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'of-release-dur-waiver-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  const masterDir = path.join(temp, '交付', '定稿成片');
  const cfgDir = path.join(temp, '配置');
  fs.mkdirSync(masterDir, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });

  const makeMaster = (name, durSec) => {
    const out = path.join(masterDir, name);
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', `color=c=0x1b2838:s=1920x1080:r=24:d=${durSec}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${durSec}`,
      '-af', 'volume=-8dB',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-c:a', 'aac', '-b:a', '128k',
      out,
    ], { env: bins.env, windowsHide: true });
    return out;
  };

  makeMaster('IP004_正剧第7集_正式定稿_1080p_纯净母版.mp4', 3.2);
  makeMaster('IP004_正剧第7集_正式定稿_1080p_手机大字字幕版.mp4', 3.2);
  makeMaster('IP004_正剧第8集_正式定稿_1080p_纯净母版.mp4', 2.4);
  makeMaster('IP004_正剧第8集_正式定稿_1080p_手机大字字幕版.mp4', 2.4);
  makeMaster('IP004_主预告_最终定版_1080p_纯净母版.mp4', 3.5);

  // 1) 未配置 approvedMaxDurationSec 时默认全部放行
  fs.writeFileSync(path.join(cfgDir, '同步规则.json'), JSON.stringify({ aspectRatio: '16:9' }), 'utf8');
  const noLimit = await 核验平台发布包({ dir: temp, id: 'TEST' }, { _bins: bins });
  assert.equal(noLimit.状态, 'passed', JSON.stringify(noLimit.错误));

  // 2) 配置 approvedMaxDurationSec=3.0 且无豁免：EP07 (3.2s) 精准阻断，主预告 (3.5s) 不受单集上限误拦，EP08 (2.4s) 正常
  fs.writeFileSync(path.join(cfgDir, '同步规则.json'), JSON.stringify({
    aspectRatio: '16:9',
    approvedMaxDurationSec: 3.0,
  }), 'utf8');
  const blockedEp7 = await 核验平台发布包({ dir: temp, id: 'TEST' }, { _bins: bins });
  assert.equal(blockedEp7.状态, 'blocked');
  assert.ok(blockedEp7.错误.some(e => e.includes('[成片时长超限P0]') && e.includes('第7集')));
  assert.equal(blockedEp7.错误.some(e => e.includes('第8集') || e.includes('主预告')), false);

  // 3) 登记 durationWaivers["7"].maxSec=3.3 后：EP07 合法豁免放行
  fs.writeFileSync(path.join(cfgDir, '同步规则.json'), JSON.stringify({
    aspectRatio: '16:9',
    approvedMaxDurationSec: 3.0,
    durationWaivers: {
      '7': { maxSec: 3.3, reason: '双章合并高潮定稿豁免' },
    },
  }), 'utf8');
  const waivedOk = await 核验平台发布包({ dir: temp, id: 'TEST' }, { _bins: bins });
  assert.equal(waivedOk.状态, 'passed', JSON.stringify(waivedOk.错误));
  const measure=async durationWaivers=>{
    fs.writeFileSync(path.join(cfgDir,'同步规则.json'),JSON.stringify({aspectRatio:'16:9',durationWaivers,
      episodeDurationGuide:{minDurationSec:2.6,singleChapterSec:[2.6,2.8],mergedOrClimaxSec:[2.8,3]}}));
    return 核验平台发布包({dir:temp,id:'TEST'},{_bins:bins});
  };
  const short=await measure();
  assert.equal(short.状态,'blocked');
  assert.match(short.错误.join(),/成片时长不足P0.*第8集/);
  assert.doesNotMatch(short.错误.join(),/第7集|主预告/);
  assert.match(short.警告.join(),/集长取舍.*第7集/);
  const shortOk=await measure({EP08:{minSec:2.4,reason:'当集已获短片授权'}});
  assert.equal(shortOk.状态,'passed',shortOk.错误.join());
});
