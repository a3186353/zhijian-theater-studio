import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditOpenFilmProjectDir, 检查OpenFilm工程 } from '../源码/OpenFilm体检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';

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
    assert.ok(badReport.错误.some(e => e.includes('孤立未接入媒体: assets/orphan.wav')));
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
