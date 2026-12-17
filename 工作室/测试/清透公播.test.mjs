import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { renderCharBadgePage, renderLiveHudPage, renderLocBadgePage, renderSysBarPage } from '../源码/后期/HUD模板.mjs';
import {
  attachGlassLight,
  hasClearGlassMarker,
  isClearGlassStyle,
  measureGlassLight,
  sampleGlassWindow,
  CLEAR_GLASS_MARKER,
} from '../源码/后期/清透采光.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';

const options = { hudStyle: 'clear-glass', width: 1920, height: 1080, fps: 24, duration: 3 };
const config = html => JSON.parse(html.match(/const TIMELINE_CFG = (\{[\s\S]+?\});\s*const T =/u)[1]);

test('清透版只选用横屏公播页、定位页和人物介绍牌页，保留其他规格与系统栏', () => {
  for (const render of [renderLiveHudPage, renderLocBadgePage, renderCharBadgePage]) {
    const plain = render({});
    const clear = render(options);
    assert.ok(!plain.includes(CLEAR_GLASS_MARKER));
    assert.ok(clear.includes(CLEAR_GLASS_MARKER));
    assert.equal(config(clear).tuning.backdropBlurPx, 6.5);
    for (const [width, height] of [[1080, 1920], [1280, 720]]) {
      assert.equal(render({ width, height, hudStyle: options.hudStyle }), render({ width, height }));
    }
    assert.equal(render({ hudStyle: 'legacy' }), plain);
    assert.ok(render({ ...options, hudStyle: 'clear' }).includes(CLEAR_GLASS_MARKER));
    assert.ok(render({ ...options, hudStyle: 'series-clear' }).includes(CLEAR_GLASS_MARKER));
  }
  assert.ok(isClearGlassStyle('clear-glass') && isClearGlassStyle('clear') && isClearGlassStyle('legacy-clear'));
  assert.ok(!isClearGlassStyle('legacy') && !isClearGlassStyle(''));
  assert.ok(hasClearGlassMarker(CLEAR_GLASS_MARKER));
  assert.ok(hasClearGlassMarker('<meta name="hud-style" content="archived-clear">'));
  assert.equal(renderSysBarPage(options), renderSysBarPage({ ...options, hudStyle: undefined }));
});

test('清透公播保留静音、无赞和宽松排版，脉冲只接收有限正时长', () => {
  const html = renderLiveHudPage({
    ...options, showLikes: false, hudVoices: [], danmakuLayout: 'spacious',
    hudPulses: [[1.5, .44, .8], [2, 0, .5], [0, .39, NaN]],
  });
  const data = config(html);
  assert.equal(data.showLikes, false);
  assert.deepEqual(data.hudVoices, []);
  assert.deepEqual(data.hudPulses, [[1.5, .44, .8]]);
  assert.match(html, /const ROW_STEP = 68;/u);
  assert.match(renderLiveHudPage(options), /const ROW_STEP = 56;/u);
});

test('测光分开处理左右栏与弹幕区，强切镜不串色', () => {
  const bytes = 48 * 27 * 3;
  const rgb = Buffer.alloc(bytes * 3);
  rgb.fill(255, bytes, bytes * 2);
  for (let y = 0; y < 27; y++) for (let x = 0; x < 48; x++) {
    const at = 2 * bytes + 3 * (y * 48 + x);
    if (y < 4 && x < 15) rgb.fill(255, at, at + 3);
    if (y >= 14 && x >= 22 && x < 33) rgb.set([255, 134, 42], at);
  }
  const levels = measureGlassLight(rgb, 3);
  assert.deepEqual(levels[0], [0, 0, 0, 0]);
  assert.deepEqual(levels[1], [1, 1, 1, 0]);
  assert.deepEqual(levels[2], [1, 0, 0, 1]);
  assert.throws(() => measureGlassLight(rgb, 4), /帧数/u);
});

test('OpenFilm 子页局部时间恢复底片帧号，辉光层不含底片，旧页不注入', async () => {
  const html = '<html><body>' + CLEAR_GLASS_MARKER + '</body></html>';
  const light = { fps: 24, first: 246, levels: [[.25], [.45]], strips: ['FRAME_A', 'FRAME_B'] };
  assert.equal(attachGlassLight('<body></body>', light, 'base'), '<body></body>');
  for (const pass of ['base', 'glow']) {
    const records = [];
    const stamped = attachGlassLight(html, light, pass, 10);
    const window = {
      sampleLight: async ({meter, src}) => { records.push([meter[0], src]); },
      film: { frame: t => records.push(t) },
    };
    vm.runInNewContext(stamped.match(/<script type="module">([\s\S]+?)<\/script>/u)[1], {window});
    await window.film.frame(7 / 24);
    await window.film.frame(6 / 24);
    assert.deepEqual(records, [
      [.45, pass === 'base' ? 'data:image/jpeg;base64,FRAME_B' : null], 7 / 24,
      [.25, pass === 'base' ? 'data:image/jpeg;base64,FRAME_A' : null], 6 / 24,
    ]);
    if (pass === 'glow') assert.ok(!stamped.includes('FRAME_A'));
  }
});

test('清透测光在请求窗口超出底片末尾超 2 帧时自动补齐末帧不崩溃', t => {
  const bins = resolveMediaBinaries();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-glass-pad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = path.join(dir, 'base.mp4');
  execFileSync(bins.ffmpeg, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#204060:s=1920x1080:r=24:d=0.5',
    '-pix_fmt', 'yuv420p', video,
  ], { env: bins.env, windowsHide: true });
  const light = sampleGlassWindow({ video, dir, fps: 24, start: 0.25, end: 0.75, bins });
  assert.equal(light.levels.length, 12);
  assert.equal(light.strips.length, 12);
});

test('清透人物介绍标签 char_badge 支持左右镜像光轨与下三分之一防顶边误投影遮罩', () => {
  const html = renderCharBadgePage({
    ...options,
    side: 'right',
    cues: [{ start: 0.4, end: 2.8, name: '李冰儿', role: '材料研究员', side: 'right' }],
  });
  assert.ok(html.includes(CLEAR_GLASS_MARKER));
  assert.match(html, /syncBroadcastFrame\(badge,\s*frameSvg,\s*\{[\s\S]*?slantSide:\s*isRight\s*\?\s*'left'\s*:\s*'right'/u);
  assert.match(html, /\.char-badge\s+\.plate-bg\s+canvas\.lens\s*\{\s*display:\s*none\s*!important;/u);
});
