import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';

function project(t, expression, html) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-levels-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    `aevalsrc='${expression}|${expression}':s=48000:d=2:c=stereo`, '-c:a', 'pcm_f32le', path.join(dir, 'tone.wav'),
  ], { env: bins.env, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'film.html'), '<film>' + html + '</film>');
  return (audioReview, extra = {}, options = {}) => {
    const file = path.join(dir, 'timeline.json');
    const raw = JSON.stringify({ audioReview, ...extra });
    fs.writeFileSync(file, raw);
    const result = auditOpenFilmProjectDir(dir, { bins, checkVoiceTrim: false, ...options });
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.equal(result.状态, 'passed', result.错误.join('\n'));
    return result;
  };
}

test('实测同句拆分与全段跨句差，包含工程静态音量和内置广播预设的实际输出', t => {
  const inspect = project(t, '0.1*sin(2*PI*8000*t)', `
    <section id="track_vo_main"><audio id="a" src="tone.wav"></audio>
      <audio id="b" src="tone.wav" at="12" volume="0.5"></audio></section>
    <section id="track_vo_system"><audio id="c" src="tone.wav" at="24"></audio></section>`);
  const cues = ['a','b','c'].map(id => ({ id, lineId: id === 'c' ? 'B' : 'A', start: .2, end: 1.8 }));
  const dry = inspect(cues);
  assert.equal(dry.声画动态.length, 3, dry.警告.join('\n'));
  assert.match(dry.警告.join(), /同句复听.*6\.02/u);
  assert.doesNotMatch(dry.警告.join(), /跨句复听/u);
  const filtered = inspect(cues, { audioTracks: { vo_system: [{ id: 'c', src: 'tone.wav', preset: 'broadcast' }] } });
  assert.match(filtered.警告.join(), /跨句复听.*超过 4\.5/u);
  assert.ok(filtered.声画动态[2].windows[0].rmsDb < dry.声画动态[2].windows[0].rmsDb - 10);
  assert.equal(inspect(undefined).声画动态, undefined);
  assert.equal(inspect(cues, {}, { checkVoiceLoudness: false }).声画动态, undefined);
});

test('实测裁切音效末窗短峰突增，平稳前段不提示，抽静时长独立核对', t => {
  const inspect = project(t, 'if(between(t,1.42,1.43),0.2,0.1)*sin(2*PI*1000*t)',
    '<section id="track_sfx"><audio id="hit" src="tone.wav#t=0.5,1.5"></audio></section>');
  const cues = [{ id: 'hit', tailSec: .2 }, { id: 'hit', tailSec: .2, end: .8 }];
  const actual = inspect(cues);
  assert.equal(actual.声画动态.length, 2, actual.警告.join());
  assert.equal(actual.警告.filter(x => x.includes('尾峰复听')).length, 1);
  assert.match(actual.警告.join(), /尾峰复听.*6\.02/u);
  assert.doesNotMatch(actual.警告.join(), /抽静/u);
  const drops = [.19,.2,.4,.41].map(duration => ({ at: 0, duration, tracks: ['sfx'] }));
  const withDrops = inspect(cues, { audioMix: { silenceDrops: drops } });
  assert.equal(withDrops.警告.filter(x => x.includes('抽静时长')).length, 2);
});

test('实测环境分轨的分场底噪、越界与空白窗，禁用轨和测量失败不伪报通过', t => {
  const inspect = project(t, 'if(lt(t,1),sqrt(2)*pow(10,-42/20)*sin(2*PI*1000*t),0)', `
    <section id="track_ambience"><audio id="room" src="tone.wav"></audio>
      <audio id="street" src="tone.wav" at="2" volume="2"></audio>
      <audio id="cave" src="tone.wav" at="4" volume="0.5"></audio>
      <audio id="off" src="tone.wav" muted></audio></section>`);
  const cues = ['room','street','cave','off'].map(id => ({ id, start: .1, end: .9 }));
  const result = inspect([...cues, { id: 'room', start: 1.1, end: 1.9 }]);
  assert.equal(result.声画动态.length, 4, result.警告.join());
  assert.ok(Math.abs(result.声画动态[0].windows[0].rmsDb + 42) < .001);
  const warnings = result.警告.filter(x => x.includes('底噪复听'));
  assert.equal(warnings.length, 3);
  assert.match(warnings.join(), /street.*-35\.98.*cave.*-48\.02.*room.*数字静音/u);
  assert.match(result.警告.join(), /声画未测.*off/u);
  const failed = inspect([cues[0]], {}, { bins: { ffmpeg: 'missing-ffmpeg-for-review' } });
  assert.match(failed.警告.join(), /声画未测.*FFmpeg/u);
  assert.deepEqual(failed.声画动态, []);
});
