import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planOmniBatch, readSerialTailShots } from '../源码/分集派生与核验.mjs';
import { inspectTailFrame } from '../源码/Oii视频模式预检.mjs';

function fixture() {
  const image = { mediaType: 'image', role: '场景', rel: 'tree.png', sha256: 'a'.repeat(64) };
  const actor = { mediaType: 'audio', role: '甲', rel: 'a.wav', sha256: 'b'.repeat(64) };
  const a = { seg: 'EP01-S01', ep: 'EP01', epNum: 1, model: 'happywan', mode: 'omni2Video',
    targetChannel: 'oiioii', duration: 5, prompt: '@图片1 树上留箭。', ratio: '16:9', resolution: '720p', refs: [image, actor] };
  const b = { ...a, seg: 'EP01-S02', prompt: '@图片1 拔箭，甲以 @音频1 开口道：“拿到了！”',
    refs: [{ mediaType: 'image', role: '上镜实尾树干', from: a.seg }, actor] };
  const c = { ...a, seg: 'EP01-S03', mode: 'firstframe2Video', refs: [{ ...image, role: '首帧' }] };
  const shots = [a,c];
  const read = () => readSerialTailShots([b], shots, a.ep, 'test', a.ratio);
  const scope = () => planOmniBatch({ episodeFilter: a.ep, standaloneShots: [],
    episodes: [{ shots, serialTailShots: read(), script: {sha256: 'c'.repeat(64)}, oiioiiDir: 'work' }] });
  return { a,b,c,shots,read,scope };
}

test('冻结全稿中接实尾镜头不进派生，锁帧和全能分开核对', () => {
  const { a,b,c,shots,read,scope } = fixture();
  assert.equal(read()[0].prompt, b.prompt);
  assert.deepEqual(shots.map(s => s.seg), [a.seg,c.seg]);
  assert.deepEqual([...scope().included], [a.seg]);
  assert.deepEqual([...scope().locked], [c.seg]);
  c.refs.push(a.refs[1]);
  assert.throws(scope, /声明无效/);
});

test('错集、自指、混入首批、虚设实尾及其余素材漂移均阻断', () => {
  for (const change of [
    f => { f.b.seg = 'EP02-S02'; },
    f => { f.b.refs[0].from = f.b.seg; },
    f => { f.shots.push(f.b); },
    f => { f.b.refs[0].rel = 'fake.png'; },
    f => { f.b.refs[0].uri = 'hogi://image/fake'; },
    f => { f.b.refs[1] = { ...f.b.refs[1], sha256: 'd'.repeat(64) }; },
    f => { f.b.refs[0].from = f.c.seg; },
    f => { f.b.prompt = ''; },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(f.scope);
  }
});

test('全能参考也要查原片和实尾，不能同批偷跑', () => {
  const { b } = fixture();
  const errors = [];
  const check = blocked => inspectTailFrame(b, { errors, upstream: () => ({ blocked }) });
  check(true);
  assert.match(errors.pop(), /不可同批/);
  check(false);
  assert.match(errors.pop(), /原片/);
  delete b.refs[0].from;
  check(false);
  assert.match(errors.pop(), /from/);
});
