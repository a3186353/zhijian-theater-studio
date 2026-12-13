import test from 'node:test';
import assert from 'node:assert/strict';
import { audioReviewWarnings, auditAudioReviewWindows } from '../源码/后期/声画动态.mjs';
import { auditTimelineFilterAndSpeedHazards } from '../源码/OpenFilm体检.mjs';

const line = (lineId, rmsDb, samples = 100) => ({
  id: lineId, kind: 'line', lineId, start: 0, end: 1, windows: [{ samples, rmsDb }],
});
const messages = (...items) => audioReviewWarnings(items).join('\n');

test('同句 1 dB 与跨句 4、4.5 dB 分级，非相邻拆句按采样数合并能量', () => {
  const check = (delta, id) => messages(line('A', -24), line(id, -24 + delta));
  assert.equal(check(1, 'A'), '');
  assert.match(check(1.01, 'A'), /同句复听/u);
  assert.equal(check(4, 'B'), '');
  assert.match(check(4.01, 'B'), /提醒区间/u);
  assert.match(check(4.5, 'B'), /提醒区间/u);
  assert.match(check(4.51, 'B'), /超过 4\.5/u);
  const split = messages(line('A', -40, 10), line('B', -20), line('A', -20, 90));
  assert.match(split, /同句复听/u);
  assert.doesNotMatch(split, /跨句复听/u);
  assert.match(messages(line('A', -40, 90), line('B', -20), line('A', -20, 10)), /跨句复听/u);
});

test('尾峰只提示大于 3 dB 的上升，抽静按声明检查 0.2–0.4 秒且可不选', () => {
  const check = (before, after) => messages({
    id: 'hit', kind: 'tail', start: 0, end: 1, windows: [{ peakDb: before }, { peakDb: after }],
  });
  assert.equal(check(-20, -17), '');
  assert.equal(check(-20, -26), '');
  assert.equal(check(-20, null), '');
  assert.match(check(null, -20), /未比对/u);
  assert.match(check(-20, -16.99), /突增 3\.01/u);
  const drops = (...times) => auditTimelineFilterAndSpeedHazards({
    audioMix: { silenceDrops: times.map(duration => ({ at: 1, duration, tracks: ['sfx'] })) },
  });
  assert.deepEqual(drops(), []);
  assert.deepEqual(drops(.2, .4), []);
  assert.equal(drops(.199, .401).filter(x => x.includes('抽静时长')).length, 2);
});

test('环境窗 RMS 参考含 -46 与 -38 dBFS，静音和两侧越界均提示', () => {
  const check = rmsDb => messages({ id: 'bed', kind: 'room', start: 0, end: 1, windows: [{ rmsDb }] });
  for (const rms of [-46, -42, -38]) assert.equal(check(rms), '');
  for (const rms of [-46.01, -37.99, null]) assert.match(check(rms), /底噪复听/u);
});

test('误标音乐轨、无效窗、含自定义滤镜或多义 ID 均不启动探测', () => {
  const base = { id: 'a', section: 'track_ambience', attrs: {}, stream: 1, clipStart: 0, clipEnd: 1, speed: 1, volume: 1, audible: [[0,1]] };
  let probes = 0;
  const check = (cue, items = [base], meta = {}) => {
    const timeline = { audioReview: [{ id: 'a', ...cue }], audioTracks: [{ id: 'a', ...meta }] };
    const result = auditAudioReviewWindows({ timeline, items, getBins: () => { probes++; } });
    assert.equal(result.measurements.length, 0);
    assert.match(result.warnings.join(''), /声画未测/u);
  };
  const valid = { start: 0, end: 1 };
  for (const cue of [{}, { start: null, end: 1 }, { start: 1, end: 1 }, { start: 0, end: 1.01 }]) check(cue);
  check(valid, [base, base]);
  check(valid, [{ ...base, section: 'track_bgm' }]);
  check({ tailSec: .6 }, [{ ...base, section: 'track_sfx' }]);
  check(valid, [base], { af: 'volume=2' });
  const ambiguous = auditAudioReviewWindows({
    timeline: { audioReview: [{ id: 'a', ...valid }], audioTracks: [{ id: 'a' }, { src: 'a.wav' }] },
    items: [base], getBins: () => { probes++; },
  });
  assert.match(ambiguous.warnings.join(), /唯一/u);
  assert.equal(probes, 0);
});
