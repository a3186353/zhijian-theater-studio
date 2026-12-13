import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { buildMasterAudioFilterGraph } from '../源码/后期/剪辑精修.mjs';

function fixture(t, audio = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-dm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = audio ? resolveMediaBinaries() : null;
  if (audio) execFileSync(bins.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'sine=sample_rate=48000:d=2', path.join(dir, 'voice.wav')], { env: bins.env, windowsHide: true });
  return (timeline, html = '') => {
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({ fps: 24, ...timeline }));
    fs.writeFileSync(path.join(dir, 'film.html'), '<film>' + html + '</film>');
    return auditOpenFilmProjectDir(dir, { bins, checkVoiceTrim: false, checkVoiceLoudness: false, checkDigitalSilence: false });
  };
}

test('字幕三行短字独立提醒，双行和去标签后的单行十六字不误报', t => {
  const audit = fixture(t);
  const inspect = text => {
    const result = audit({ subtitles: [{ start: 0, end: 4, text }] });
    assert.deepEqual(result.错误, []);
    return result.警告.filter(line => /字幕行数超限|字幕单行超长/u.test(line));
  };
  for (const text of ['一\\N二\\N三', '一\r\n二\n三', '{\\b1}一\\N二\n三']) {
    assert.equal(inspect(text).length, 1);
    assert.match(inspect(text)[0], /字幕行数超限.*3 行/u);
  }
  const full = '{\\b1}' + '甲'.repeat(16);
  assert.deepEqual(inspect(full + '\\N' + full), []);
  assert.match(inspect(full + '乙')[0], /单行超长.*17 字/u);
  assert.equal(inspect(full + '乙\\N二\\N三').length, 2);
});

test('字幕舒适区统计含四至七字每秒与零点六至七秒边界，去标点且保留原告警线', t => {
  const audit = fixture(t);
  const inspect = (text, duration) => audit({ subtitles: [{ start: 1, end: 1 + duration, text }] });
  for (const [text, duration, dwell, speed] of [
    ['一二三', 0.6, [], []], ['一二三', 0.599, [1], []],
    ['一二三四', 1, [], []], ['{\\b1}一，二三\\N四五六七！', 1, [], []],
    ['一二三', 1, [], [1]], ['一二三四五六七八', 1, [], [1]],
    ['甲'.repeat(14) + '\n' + '乙'.repeat(14), 7, [], []],
    ['甲'.repeat(15) + '\n' + '乙'.repeat(15), 7.001, [1], []],
  ]) {
    const result = inspect(text, duration);
    assert.deepEqual(result.统计.字幕舒适区, { 停留超出范围: dwell, 读速超出范围: speed });
    assert.deepEqual(result.警告, []);
    assert.equal(result.状态, 'passed');
  }
  assert.match(inspect('甲乙', 0.49).警告.join(), /闪现/u);
  assert.match(inspect('甲'.repeat(10), 1).警告.join(), /9\.5 字/u);
});

const track = (name, clips) => '<section id="' + name + '">' + clips + '</section>';
const clip = (id, at, attrs = '') => '<audio id="' + id + '" src="voice.wav#t=0,1" at="' + at + '" ' + attrs + '></audio>';

test('弹幕语音同轨零重叠且跨轨提醒，按事件和可见触发帧核对延迟两端', t => {
  const audit = fixture(t, true);
  const dm = clips => track('track_vo_danmaku', clips);
  const pair = (at, attrs = '') => audit({}, dm(clip('a', 0.1) + clip('b', at, attrs)));
  assert.match(pair(1.099).错误.join(), /同轨人声重叠.*1\.000ms/u);
  assert.match(pair(1.0995).错误.join(), /同轨人声重叠.*0\.500ms/u);
  assert.deepEqual(pair(1.1).错误, []);
  assert.deepEqual(pair(1.099, 'muted').错误, []);
  assert.deepEqual(pair(1.099, 'volume="0"').错误, []);
  assert.deepEqual(pair(1.099, 'disabled').错误, []);
  assert.deepEqual(audit({}, track('track_vo_main', clip('a', 0) + clip('b', 0.999))).错误, []);
  const split = at => audit({}, dm(clip('a', 0)) + track('track_vo_danmaku_r', clip('b', at)));
  assert.match(split(0.999).警告.join(), /跨轨弹幕语音重叠/u);
  assert.deepEqual(split(1).警告, []);
  const inspect = (at, audience = 'visible', disposition = 'voiced', eventId = 'b', attrs = '') => {
    const comments = [{ commentId: 'dm2', trigger: { frame: 48, audience }, voice: { eventId, disposition } }];
    const result = audit({ comments }, dm(clip('a', 0) + clip('b', at, attrs)) + track('track_ambience', clip('amb', at)));
    assert.deepEqual(result.错误, []);
    return result.警告;
  };
  for (const at of [2.25, 2.5]) assert.deepEqual(inspect(at), []);
  for (const at of [2.249, 2.501, 1.9]) assert.match(inspect(at).join(), /弹幕入场延迟.*dm2\/b.*48/u);
  assert.deepEqual(inspect(2, 'heard'), []);
  assert.deepEqual(inspect(2, 'visible', 'text-only'), []);
  assert.deepEqual(inspect(2, 'visible', 'voiced', 'amb'), []);
  assert.deepEqual(inspect(2, 'visible', 'voiced', 'b', 'volume="0"'), []);
});

test('仅弹幕人声轨及其别名执行零重叠，混音、提示音和环境轨不误拦', t => {
  const audit = fixture(t, true);
  const inspect = (name, at) => audit({}, track(name, clip('a', 0) + clip('b', at)));
  for (const name of ['track_vo_dm', 'vo_dm', 'track_vo_danmaku', 'track_danmaku', 'danmakuVoices', 'track_vo_danmaku_auto']) {
    assert.match(inspect(name, 0.999).错误.join(), /同轨人声重叠/u, name);
    assert.equal(inspect(name, 1).状态, 'passed', name);
  }
  for (const name of ['track_vo_dm_mix', 'track_danmaku_mix', 'track_sfx_danmaku', 'track_danmaku_ding', 'track_ambience_danmaku']) {
    assert.equal(inspect(name, 0.5).状态, 'passed', name);
  }
});

test('旧弹幕预设保留右声道独有音，显式 c0 才复用首声道并左右偏移，单轨一毫秒重叠拦截', t => {
  const bins = resolveMediaBinaries();
  const mix = (preset, src) => {
    const graph = buildMasterAudioFilterGraph([{ section: 'track_vo_danmaku', preset, at: 0, duration: 0.2 }], { totalDuration: 0.2 });
    assert.ok(graph.includes('balance_out=' + (preset.startsWith('danmaku_l') ? '-0.14' : '0.14')));
    const bytes = execFileSync(bins.ffmpeg, ['-loglevel', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.2',
      '-f', 'lavfi', '-i', 'aevalsrc=' + src + ':s=48000:d=0.2',
      '-filter_complex', graph, '-map', '[aout]', '-f', 'f32le', '-'],
    { env: bins.env, windowsHide: true });
    assert.ok(bytes.length > 0);
    const energy = [0, 0];
    for (let i = 0; i < bytes.length; i += 4) energy[(i / 4) % 2] += bytes.readFloatLE(i) ** 2;
    return energy;
  };
  const tone = '0.1*sin(440*2*PI*t)';
  for (const preset of ['danmaku_l', 'danmaku_r']) {
    const [oldLeft, oldRight] = mix(preset, '0|' + tone);
    assert.equal(oldLeft, 0);
    assert.ok(oldRight > 0);
    assert.deepEqual(mix(preset + '_c0', '0|' + tone), [0, 0]);
    const [left, right] = mix(preset + '_c0', tone + '|0');
    assert.ok(left > 0 && right > 0);
    assert.ok(preset === 'danmaku_l' ? left > right : left < right);
  }
  const audit = fixture(t, true);
  const pair = at => audit({}, track('track_vo_dm', clip('a', 0) + clip('b', at)));
  assert.equal(pair(0.999).状态, 'blocked');
  assert.equal(pair(1).状态, 'passed');
});
