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

    const relToMusic = path.relative(temp, path.join(ROOT, '素材库', '音乐', '待核样曲.mp3')).replace(/\\/g, '/');
    const absToMusic = path.join(ROOT, '素材库', '音乐', '子目录', '另一首待核.wav');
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
    assert.ok(badRep.错误.some(e => e.includes('素材库/音乐/') && e.includes('$.audioTracks.bgm[0].src')), JSON.stringify(badRep.错误));
    assert.ok(badRep.错误.some(e => e.includes('素材库/音乐/') && e.includes('$.shots[0].voice.src')), JSON.stringify(badRep.错误));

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
          { id: 'S3', scene: 'cave', silentOk: true, transitionIn: { type: 'dissolve', duration: 0.2 }, video: { src: 'assets/s3.mp4', muted: true } },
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
    assert.ok(rep.警告.some(w => w.includes('转场节奏违规预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('打击顿帧超频预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('对白跨句响度跳变预警')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('同场景跨镜光色跳变预警') && w.includes('S1 → S2')), JSON.stringify(rep.警告));

    // Also test pacing micro-chop when no impact exempts the 3 consecutive short shots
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
    assert.ok(chopRep.警告.some(w => w.includes('节奏碎剁预警')), JSON.stringify(chopRep.警告));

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

    // Verify red impact flash is hard-blocked in OpenFilm体检 directly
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
    assert.equal(redRep.状态, 'blocked');
    assert.ok(redRep.错误.some(e => e.includes('打击特效禁用红闪')), JSON.stringify(redRep.错误));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
