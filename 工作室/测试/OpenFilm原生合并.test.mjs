import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  applyOpenFilmRuntimeEdits,
  beginOpenFilmCompile,
  buildNativeGainFilter,
  cleanUnusedOpenFilmFiles,
  mergeOpenFilmDocument,
  nativeClipBaseline,
  openFilmDependencyHash,
  openFilmGainPoints,
  parseOpenFilmDocument,
  withOpenFilmWriteLock,
} from '../源码/后期/原生工程.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { SHA } from '../源码/存储.mjs';

const film = (tracks, head = '') => '<!doctype html><html><head>' + head + '</head><body>' + tracks + '</body></html>';
const audio = (id, src, at = 0, attrs = '') => '<audio id="' + id + '" src="' + src + '" at="' + at + '" ' + attrs + '></audio>';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-openfilm-native-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const put = (relative, text) => {
    const abs = path.join(root, relative);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return abs;
  };
  return { root, put, get: relative => fs.readFileSync(path.join(root, relative), 'utf8') };
}

test('OpenFilm 合并逐字保留锁轨、手工轨和属性，旁路轨复编译幂等', () => {
  const bgm = '<section locked id="track_bgm" data-origin="桌面">\n' + audio('theme', 'assets/theme.wav#t=0,2') + '\r\n</section>';
  const extra = '<section id="finishing" muted>\r\n' + audio('echo', 'assets/manual_echo.wav#t=0,1') + '</section>';
  const studioAttrs = "style='left: 1px; --memo: &quot;a&gt;b&quot;' class='repair' disabled reverse overrides='[{\"fade\":[0,0]},{\"at\":\"#say\",\"text\":\"A &amp; B &#39;hi&#39;\"}]'";
  const main = '<section id="track_main_picture" data-test="preserve"><video id="v" src="assets/a.mp4#t=0,2" at="0" ' + studioAttrs + '></video><img id="mark" src="assets/manual_mark.png#t=0,1" at="2" data-link="v"></section>';
  const style = '<style>.repair::after{content:\'</section> \'}@keyframes manual { to { translate: 2px; }}</style>';
  const old = film(bgm + extra + main, style);
  const generated = film('<section id="track_main_picture"><video id="v" src="assets/b.mp4#t=1,3" at="0.5" speed="1.25"></video></section>'
    + '<section id="track_bgm">' + audio('theme', 'assets/changed.wav#t=0,2') + audio('extra_theme', 'assets/added.wav#t=0,1', 2) + '</section>');
  const merged = mergeOpenFilmDocument(old, generated);
  for (const raw of [bgm, extra, style, "disabled reverse overrides='[{\"fade\":[0,0]}", 'data-test="preserve"', 'assets/b.mp4#t=1,3']) {
    assert.ok(merged.html.includes(raw), raw);
  }
  assert.deepEqual(merged.report.skippedLockedIds, ['theme']);
  const parsed = parseOpenFilmDocument(merged.html);
  assert.deepEqual(parsed.tracks.map(track => track.id), ['track_bgm', 'track_bgm_auto', 'finishing', 'track_main_picture']);
  const clip = parsed.tracks.at(-1).clips[0];
  assert.deepEqual(JSON.parse(clip.attrs.overrides)[1], { at: '#say', text: "A & B 'hi'" });
  assert.equal(clip.attrs.style, 'left: 1px; --memo: "a>b"');
  assert.equal(parsed.tracks.at(-1).clips[1].id, 'mark');
  assert.equal(mergeOpenFilmDocument(merged.html, generated).html, merged.html);
});

test('OpenFilm 编译事务保护副时间线依赖，提交失败和 Studio 并发保存可恢复', t => {
  const { root, put, get } = fixture(t);
  const previous = film('<section id="track_main_picture"><video id="main" src="assets/old.mp4#t=0,1"></video></section>');
  put('film.html', previous);
  put('assets/old.mp4', 'old main');
  put('assets/manual_card.mp4', 'manual');
  put('assets/side.png', 'side only');
  put('scenes/nested/frame.html', '<link rel="stylesheet" href="../../pages/side.css">');
  put('pages/side.css', '@font-face{src:url("../fonts/side.woff2")} .a{background:url("../assets/side.png")}');
  put('fonts/side.woff2', 'font');
  put('timelines/portrait/film.html', film('<section id="layer"><iframe src="../../scenes/nested/frame.html"></iframe></section>'));
  const timeline = put('timeline.json', '{}');
  const tx = beginOpenFilmCompile(root, timeline);
  const copied = tx.write('assets/side.png', 'new version');
  assert.notEqual(copied, 'assets/side.png');
  tx.write('film.html', 'changed', { resource: false });
  tx.write('assets/old.mp4', 'main altered');
  assert.throws(() => tx.commit({ validate() { throw new Error('validation failure'); } }), /validation failure/);
  assert.equal(get('film.html'), previous);
  assert.equal(get('assets/old.mp4'), 'old main');
  assert.equal(get('assets/side.png'), 'side only');
  assert.ok(!fs.existsSync(path.join(root, copied)));
  tx.finish();
  cleanUnusedOpenFilmFiles(root, previous, new Set(), new Set(), tx.protectedPaths);
  for (const rel of ['assets/manual_card.mp4', 'assets/side.png', 'assets/old.mp4', 'pages/side.css', 'fonts/side.woff2']) assert.ok(fs.existsSync(path.join(root, rel)), rel);
  const queued = beginOpenFilmCompile(root, timeline);
  queued.write('film.html', 'other output', { resource: false });
  put('film.html', 'Studio save');
  assert.throws(() => queued.commit(), /Studio 最新保存/u);
  assert.equal(get('film.html'), 'Studio save');
  queued.finish();

  const archived = path.join(root, '第五集定稿');
  assert.throws(() => withOpenFilmWriteLock(archived, '测试', () => null), /只读/u);
  assert.ok(!fs.existsSync(archived));
});

test('OpenFilm FFmpeg 生效计划带入手工音轨与两类开关，页面保持原生属性和依赖', t => {
  const { root, put } = fixture(t);
  put('assets/v.mp4', 'sample');
  put('assets/manual.wav', 'sample');
  put('assets/a.wav', 'sample');
  put('fonts/manual.woff2', 'font');
  put('pages/page.html', '<div id="tag"></div>');
  const styles = '<style>@font-face{src:url(fonts/manual.woff2)}@keyframes jump{to{translate:2px}}</style>';
  const base = film('<section id="layer_overlays"><iframe id="page" src="pages/page.html" at="0"></iframe></section>'
    + '<section id="track_main_picture"><video id="v" src="assets/v.mp4#t=0,4" at="0"></video></section>'
    + '<section id="track_bgm">' + audio('music', 'assets/a.wav#t=0,4') + '</section>');
  const changed = film('<section id="layer_overlays"><iframe id="page" src="pages/page.html" at="0.5" class="jump" overrides=\'[{"at":"#tag","style":"color:red"}]\'></iframe></section>'
    + '<section id="track_main_picture" hidden><video id="v" src="assets/v.mp4#t=0,4" at="0"></video></section>'
    + '<section id="track_bgm" locked muted>' + audio('music', 'assets/a.wav#t=0,4') + '</section>'
    + '<section id="manual_voice" locked>' + audio('voice', 'assets/manual.wav#t=1,3', 0.25, 'speed="2" overrides=\'[{"fade":[0,0],"volume":[[0,0],[2,1,"ease-in"],[4,8]]}]\'')
    + audio('mute_me', 'assets/manual.wav#t=0,1', 1, 'disabled') + '</section>', styles);
  put('film.html', changed);
  const plan = {
    fps: 24, totalFrames: 96, totalDuration: 4, nativeClipBaseline: nativeClipBaseline(base),
    solvedShots: [{ id: 'v', at: 0, duration: 4, durationFrames: 96, startFrame: 0, assetRel: 'assets/v.mp4' }],
    audioEvents: [{ id: 'music', section: 'track_bgm', srcRel: 'assets/a.wav' }],
    overlayPages: [{ id: 'page', src: 'pages/page.html', at: 0 }],
    overlayRenderSpecs: [{ pageId: 'page', start: 0.5, end: 1 }],
  };
  const result = applyOpenFilmRuntimeEdits({ projDir: root, plan, bins: {}, tier: 'master' });
  assert.equal(result.solvedShots[0].nativeHidden, true);
  assert.equal(result.solvedShots[0].muted, true);
  assert.deepEqual(result.audioEvents.map(event => event.id), ['voice']);
  assert.deepEqual(result.audioEvents[0].nativeFade, [0, 0]);
  assert.deepEqual(result.audioEvents[0].nativeVolume.map(point => point.slice(0, 2)), [[-0.5, 0], [0.5, 1], [1.5, 8]]);
  assert.deepEqual(result.overlayPages[0].dependencies, ['pages/page.html']);
  assert.ok(result.overlayPages[0].stageHtml.includes('at="0.5" class="jump"'));
  assert.ok(result.nativeState.headHtml.includes('@keyframes jump'));
  assert.deepEqual(result.nativeState.headDependencies, ['fonts/manual.woff2']);
  put('fonts/manual.woff2', 'changed font');
  const updated = applyOpenFilmRuntimeEdits({ projDir: root, plan, bins: {}, tier: 'master' });
  assert.notEqual(updated.nativeState.dependencySha256, result.nativeState.dependencySha256);
});

test('OpenFilm 生效片段核出全部同轨嵌套重叠，跳过关闭项并允许单毫秒舍入', t => {
  const { root, put } = fixture(t);
  put('assets/sample.wav', 'sample');
  put('assets/still.png', 'sample');
  put('pages/overlay.html', '<script>const TIMELINE_CFG = {"duration": 1.5}; window.film = { duration: TIMELINE_CFG.duration };</script>');
  const take = (id, duration, at, attrs) => audio(id, 'assets/sample.wav#t=0,' + duration, at, attrs);
  const track = (id, clips, attrs = '') => `<section id="${id}" ${attrs}>${clips}</section>`;
  const page = '<iframe id="page" src="pages/overlay.html#t=0.5" at="1" speed="2"></iframe>';
  const still = '<img id="still" src="assets/still.png#t=0,1" at="1.25" speed="2">';
  const edits = [
    track('nested', take('long', 10, 0) + Array.from({ length: 7 }, (_, i) => take('inner_' + i, 0.25, i + 1)).join('')),
    track('separate', take('cross_track', 9, 0)),
    track('disabled', take('active', 2, 0) + take('disabled_clip', 1, 1, 'disabled')),
    track('hidden', take('hidden_a', 2, 0) + take('hidden_b', 1, 1), 'hidden'),
    track('rounding', take('end', 1, 0) + take('nearest_ms', 1, 0.999)),
    track('pages', page + still),
  ];
  put('film.html', film(edits.join('')));
  const args = { projDir: root, plan: { fps: 24, totalFrames: 240, totalDuration: 10 }, bins: {} };
  const { nativeState } = applyOpenFilmRuntimeEdits(args);
  const overlaps = nativeState.warnings.filter(warning => warning.includes('同轨重叠'));
  assert.equal(overlaps.length, 8);
  for (let i = 0; i < 7; i += 1) assert.match(overlaps[i], new RegExp(`long.*inner_${i}`, 'u'));
  assert.match(overlaps.at(-1), /pages.*page.*1\.500000s.*still/u);
  assert.throws(() => applyOpenFilmRuntimeEdits({ ...args, tier: 'master' }), /同轨重叠.*inner_6/u);

  put('film.html', film(edits.slice(1, -1).join('')));
  assert.doesNotThrow(() => applyOpenFilmRuntimeEdits({ ...args, tier: 'master' }));
});

test('正式回读阻断同路径替换的编译视频和独立音轨', t => {
  const { root, put, get } = fixture(t);
  put('assets/v.mp4', 'compiled video');
  put('assets/a.wav', 'compiled audio');
  const source = film('<section id="track_main_picture"><video id="shot" src="assets/v.mp4#t=0,1" at="0" muted></video></section>'
    + '<section id="track_bgm">' + audio('music', 'assets/a.wav#t=0,1') + '</section>');
  put('film.html', source);
  const plan = {
    fps: 24, totalFrames: 24, totalDuration: 1,
    nativeClipBaseline: nativeClipBaseline(source, rel => SHA(get(rel))),
    solvedShots: [{ id: 'shot', at: 0, duration: 1, durationFrames: 24, startFrame: 0, assetRel: 'assets/v.mp4' }],
    audioEvents: [{ id: 'music', section: 'track_bgm', srcRel: 'assets/a.wav' }],
  };
  const read = () => applyOpenFilmRuntimeEdits({ projDir: root, plan, bins: {}, tier: 'master' });
  assert.deepEqual(read().nativeState.warnings, []);
  put('assets/v.mp4', 'swapped video');
  put('assets/a.wav', 'swapped audio');
  assert.throws(read, /shot 的编译片源内容已变更.*music 的编译片源内容已变更/u);
});

test('OpenFilm 重用编译的 HUD 窗口，页面或间接资源变更后回退到原生时段和新缓存指纹', t => {
  const { root, put, get } = fixture(t);
  const colors = 'body{color:red}';
  const page = '<link rel="stylesheet" href="main.css"><div>首版</div><script>window.film = { duration: 2 };</script>';
  put('pages/hud.html', page);
  put('pages/main.css', '@import "colors.css";');
  put('pages/colors.css', colors);
  const original = film('<section id="layer_overlays"><iframe id="hud" src="pages/hud.html" at="0"></iframe></section>');
  put('film.html', original);
  const optimized = { pageId: 'hud', start: 0.5, end: 0.75, windowHash: '编译窗口' };
  const plan = {
    fps: 24, totalDuration: 3, nativeClipBaseline: nativeClipBaseline(original),
    overlayPages: [{
      id: 'hud', src: 'pages/hud.html', at: 0, pageHash: SHA(page),
      dependencyHash: openFilmDependencyHash(['pages/main.css', 'pages/colors.css'], rel => SHA(get(rel))),
    }],
    overlayRenderSpecs: [optimized],
  };
  const render = () => applyOpenFilmRuntimeEdits({ projDir: root, plan, bins: {}, tier: 'master' });
  const baseline = render();
  assert.deepEqual(baseline.overlayRenderSpecs, [optimized]);
  const assertChanged = (start, end) => {
    const result = render();
    assert.deepEqual(result.overlayRenderSpecs, [{ pageId: 'hud', start, end }]);
    assert.notEqual(result.overlayPages[0].pageHash, baseline.overlayPages[0].pageHash);
  };
  put('pages/hud.html', page.replace('首版', '桌面手改').replace('duration: 2', 'duration: 3'));
  assertChanged(0, 3);
  put('pages/hud.html', page);
  put('pages/colors.css', colors.replace('red', 'green'));
  assertChanged(0, 2);
  put('pages/colors.css', colors);
  put('film.html', original.replace('hud.html" at="0"', 'hud.html#t=0.5,1.5" at="1" speed="2"'));
  assertChanged(1, 1.5);
});

test('OpenFilm 正式档拒绝共享冲击切片缺失、增添、错轨或素材被手改', t => {
  const { root, put, get } = fixture(t);
  put('assets/hit.mp4', 'moving');
  put('assets/hold.png', 'held');
  put('pages/flash.html', '<script>window.film = { duration: 0.125 };</script>');
  const video = (role, at, from, to) => `<video id="strike_${role}" data-impact-group="strike" src="assets/hit.mp4#t=${from},${to}" at="${at}" muted></video>`;
  const hold = '<img id="strike_hold" data-impact-group="strike" src="assets/hold.png#t=0,0.125" at="0.5">';
  const main = `<section id="track_main_picture">${video('pre', 0, 0, 0.5)}${hold}${video('post', 0.625, 0.5, 1.375)}</section>`;
  const flash = '<section id="layer_impact_fx"><iframe id="fx_impact_strike" src="pages/flash.html#t=0,0.125" at="0.5"></iframe></section>';
  const original = film(flash + main);
  const plan = {
    fps: 24, totalDuration: 2,
    solvedShots: [{ id: 'strike', impactFramePlan: { flashAssetRel: 'assets/flash.bmp' } }],
    nativeClipBaseline: nativeClipBaseline(original, rel => SHA(get(rel))),
  };
  const render = (body, tier = 'master') => {
    put('film.html', body);
    return applyOpenFilmRuntimeEdits({ projDir: root, plan, bins: {}, tier });
  };
  assert.deepEqual(render(original).solvedShots, plan.solvedShots);
  assert.equal(render(film(main)).solvedShots[0].impactFramePlan.flashAssetRel, undefined);
  assert.equal(render(original.replace('id="track_main_picture"', 'id="track_main_picture" hidden')).solvedShots[0].nativeHidden, true);
  const missing = original.replace(hold, '');
  assert.throws(() => render(missing), /缺少共享冲击切片 strike_hold/u);
  assert.match(render(missing, 'preview').nativeState.warnings.join('\n'), /缺少共享冲击切片 strike_hold/u);
  assert.throws(() => render(film(flash)), /缺少共享冲击切片 strike_pre.*缺少共享冲击切片 strike_post/u);
  assert.throws(() => render(film(flash + main.replace(hold, '') + `<section id="another">${hold}</section>`)), /strike_hold 的 Studio 修改/u);
  assert.throws(() => render(original.replace(hold, hold + video('extra', 1.5, 0, 0.5))), /共享冲击计划之外的切片 strike_extra/u);
  assert.throws(() => render(original.replace(' muted', '')), /strike_pre 的 Studio 修改/u);
  assert.throws(() => render(original.replace('<iframe', '<img').replace('</iframe>', '')), /fx_impact_strike 已手改/u);
  put('assets/hold.png', 'desktop edit');
  assert.throws(() => render(original), /strike_hold 的 Studio 修改/u);
  put('assets/hold.png', 'held');
  put('pages/flash.html', '<div>desktop edit</div>');
  assert.throws(() => render(original), /fx_impact_strike 已手改/u);
});

test('OpenFilm 反向音量曲线在 FFmpeg 保留源坐标和原生立方根插值', t => {
  const bins = resolveMediaBinaries();
  try { execFileSync(bins.ffmpeg, ['-version'], { env: bins.env, windowsHide: true }); }
  catch { t.skip('无 FFmpeg'); return; }
  const points = openFilmGainPoints([[0, 0, 'ease-in'], [2, 8]], { in: 0.5, out: 1.5, speed: 1, reverse: true });
  assert.deepEqual(points, [[-0.5, 8, 'ease-out'], [1.5, 0, undefined]]);
  const filter = buildNativeGainFilter({ duration: 1, fade: [0, 0], volume: [[0, 0], [1, 8]] });
  const data = execFileSync(bins.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.1:s=48000:d=1',
    '-af', filter, '-ar', '48000', '-f', 'f32le', 'pipe:1'], { env: bins.env, windowsHide: true });
  assert.ok(Math.abs(data.readFloatLE(24_000 * 4) - 0.1) < 0.001, '半程的立方根插值幅度应等于 1');
  const easedData = execFileSync(bins.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.1:s=48000:d=1',
    '-af', buildNativeGainFilter({ duration: 1, fade: [0, 0], volume: [[0, 0, 'ease-in'], [1, 8]] }),
    '-ar', '48000', '-f', 'f32le', 'pipe:1'], { env: bins.env, windowsHide: true });
  assert.ok(Math.abs(easedData.readFloatLE(24_000 * 4) - 0.02507) < 0.001, '原生 ease-in 的半程进度约为 0.315');
});

test('OpenFilm 实际复编译更新裁点与页面并保全副时间线同名素材', async t => {
  const { root, put, get } = fixture(t);
  const project = path.join(root, 'working');
  fs.mkdirSync(project);
  const bins = resolveMediaBinaries();
  try { execFileSync(bins.ffmpeg, ['-version'], { env: bins.env, windowsHide: true }); }
  catch { t.skip('无 FFmpeg'); return; }
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=24:d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(project, 'source.mp4'),
  ], { env: bins.env, windowsHide: true });
  const timeline = {
    schemaVersion: '1.0', episodeId: 'TEST', fps: 24, width: 128, height: 72,
    shots: [{ id: 'shot', targetDuration: 1, video: { src: 'source.mp4', in: 0, out: 1, muted: true } }],
    overlays: [{ id: 'notice', type: 'sys_bar', cues: [{ start: 0.1, end: 0.5, text: '第一版' }] }],
  };
  put('working/timeline.json', JSON.stringify(timeline));
  const ctx = { id: 'FIXTURE', dir: root };
  const req = { 工程: project, 跳过体检: true, _bins: bins };
  await 编译时间线(ctx, req);
  const originalPage = get('working/pages/notice.html');
  const originalFilm = get('working/film.html');
  const compiled = JSON.parse(get('working/.pipeline-cache/compiled_plan.json'));
  const effective = applyOpenFilmRuntimeEdits({ projDir: project, plan: compiled, bins });
  assert.ok(compiled.overlayRenderSpecs[0].windowHash);
  assert.deepEqual(effective.overlayRenderSpecs, compiled.overlayRenderSpecs, '生成页应保留编译的窗口级缓存');
  const custom = '<section id="sound_design" locked>\n' + audio('sound', 'assets/manual.wav#t=0,0.5') + '\n</section>';
  put('working/assets/manual.wav', 'locked reference');
  put('working/film.html', originalFilm.replace('</body>', custom + '</body>').replace('id="shot"', 'id="shot" disabled'));
  const side = film('<section id="portrait"><iframe src="../../pages/notice.html"></iframe></section>');
  put('working/timelines/portrait/film.html', side);
  timeline.shots[0].video.in = 0.5;
  timeline.shots[0].video.out = 1.5;
  timeline.overlays[0].cues[0].text = '第二版';
  put('working/timeline.json', JSON.stringify(timeline));
  const receipt = await 编译时间线(ctx, req);
  const changedFilm = get('working/film.html');
  assert.ok(changedFilm.includes(custom));
  assert.ok(changedFilm.includes('#t=0.5,1.5'));
  const active = parseOpenFilmDocument(changedFilm).tracks.flatMap(track => track.clips);
  assert.ok(Object.hasOwn(active.find(clip => clip.id === 'shot').attrs, 'disabled'));
  const replacement = receipt.OpenFilm合并.remappedPaths['pages/notice.html'];
  assert.match(replacement, /^pages\/notice_pipeline_[0-9a-f]+\.html$/u);
  assert.ok(active.find(clip => clip.id === 'notice').attrs.src.endsWith(replacement));
  assert.ok(get('working/' + replacement).includes('第二版'));
  assert.equal(get('working/pages/notice.html'), originalPage);
  assert.equal(get('working/timelines/portrait/film.html'), side);
  await 编译时间线(ctx, req);
  assert.equal(get('working/film.html'), changedFilm);
});
