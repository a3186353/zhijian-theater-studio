import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHudVoices } from '../源码/后期/弹幕声纹.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';

// 与定稿集脱钩，生成一秒静音、一秒轻声、三秒强声，直接核对取样、裁切和调速。
const bins = resolveMediaBinaries();
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-voice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const absPath = path.join(dir, '语音 样本.wav');
  execFileSync(bins.ffmpeg, [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=sin(2*PI*480*t)*(between(t\\,1\\,2)*0.1+gt(t\\,2)*0.4):s=48000:d=5', absPath,
  ], { env: bins.env, windowsHide: true });
  return absPath;
}

test('多条热评并发窗内，16.5 秒仅第三位观众发言，按落片时长和真实振幅生成声纹', t => {
  const absPath = fixture(t);
  const events = [
    ['zhou', '观众老周', 6.22, 3.065],
    ['guest', '外区观众乙', 9.97, 3.075],
    ['clapback', '热评观众丙', 13.82, 3.457],
  ].map(([id, speaker, at, out]) => ({ id, speaker, at, out, absPath, commentId: 'c_' + id, in: 0, volume: 1.15 }));
  const comments = events.map(({ commentId, speaker, at }) => ({ commentId, user: speaker, at, voiceVip: true }));
  comments.push({ user: '普通观众', at: 15.85 });
  const windows = [{ start: 6.04, end: 17.626667, comments }];
  const voices = buildHudVoices(windows, events, bins);
  assert.deepEqual(voices.map(v => v.voice.amp.length), [148, 148, 166]);
  assert.deepEqual(voices.filter(({ voice }) => voice.at <= 16.5 && 16.5 < voice.end).map(v => v.user), ['热评观众丙']);
  const { amp, ...timing } = voices[2].voice;
  assert.deepEqual(timing, { id: 'clapback', at: 13.82, end: 17.277 });
  assert.deepEqual([amp[12], amp[72], amp[120]], [0, 50, 100]);
  assert.deepEqual(buildHudVoices(windows, events.toReversed(), bins), voices);
});

test('编号优先，音画起点分别保留，按弹幕退场及公播切出时间截断', t => {
  const absPath = fixture(t);
  const comment = { user: '甲', at: 2, commentId: 'c1', voiceVip: true, voiceDur: 0.1, end: 3.75 };
  const windows = [{ start: 1, end: 4, comments: [comment] }];
  const event = { id: 'dm1', commentId: 'c1', speaker: '甲', at: 2.25, in: 1, out: 4, absPath };
  const events = [event, { ...event, at: 2, commentId: 'c2' }, { ...event, at: 4 }];
  const [result] = buildHudVoices(windows, events, bins);
  assert.equal(result.at, 2);
  assert.equal(result.commentId, 'c1');
  assert.equal(result.voice.at, 2.25);
  assert.equal(result.voice.end, 3.75);
  assert.equal(result.voice.amp.length, 72);
  assert.equal(result.voice.amp[20], 50);
  windows[0].end = 3.5;
  assert.equal(buildHudVoices(windows, events, bins)[0].voice.end, 3.5);
});

test('前三集旧弹幕按同一毫秒唯一绑定，裁切前音源按实际速度采样，未编号的人群声不抢占', t => {
  const absPath = fixture(t);
  const comment = { user: '北境小陈', at: 53.3804, voiceVip: true, voiceDur: 9 };
  const windows = [{ start: 53.3, end: 66.563, comments: [comment] }];
  const event = { id: 'dm01_pick', absPath, at: 53.38, in: 1, out: 3, speed: 2 };
  const voices = buildHudVoices(windows, [event, { ...event, id: 'crowd', at: 53.4 }], bins);
  assert.equal(voices.length, 1);
  const { voice, ...source } = voices[0];
  assert.deepEqual(source, { user: '北境小陈', at: 53.3804, commentId: 'dm01_pick' });
  assert.equal(voice.at, 53.38);
  assert.equal(voice.end, 54.38);
  assert.equal(voice.amp.length, 48);
  assert.deepEqual([voice.amp[10], voice.amp[36]], [50, 100]);
});

test('缺声、静音、歧义、错号、明确异名和普通文字均不生成发言', t => {
  const absPath = fixture(t);
  const comment = { user: '小梨', at: 5, voiceVip: true, voiceDur: 2 };
  const event = { id: 'dm', absPath, at: 5, in: 1, out: 3 };
  function check(comments, events) {
    assert.deepEqual(buildHudVoices([{ start: 5, end: 9, comments }], events, bins), []);
  }
  check([comment], []);
  for (const change of [
    { absPath: absPath + '.missing' }, { volume: 0 }, { speed: 0 }, { out: 1 },
    { in: 0, out: 0.5 }, { at: 5.1 }, { speaker: '老林' }, { commentId: 'c2' },
  ]) check([comment], [{ ...event, ...change }]);
  check([comment], [event, { ...event, id: 'dm2' }]);
  check([comment, { ...comment, user: '老林' }], [event]);
  check([{ ...comment, voiceVip: false }], [event]);
  check([{ ...comment, commentId: 'c1' }], [event, { ...event, commentId: 'c2' }]);
});
