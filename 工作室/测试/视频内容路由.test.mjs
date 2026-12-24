import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectDeclaredContact, selectHappyWanContentRoute } from '../源码/视频内容路由.mjs';

test('明确内容重点优先于送模词中的次要线索', () => {
  assert.equal(selectHappyWanContentRoute({
    contentProfile: '克制微表演',
    prompt: '他贴近老人。远处有超现实转场。',
  }).platform, 'toonflow');
  assert.equal(selectHappyWanContentRoute({
    contentProfile: '精确分镜',
    prompt: '三人分别走位，保持画中的既定站位。',
  }).platform, 'oiioii');
});

test('按明确画面线索裁决复杂走位、微表演和需要对准参考的内容', () => {
  assert.equal(selectHappyWanContentRoute({ title: '群像｜复杂空间调度' }).platform, 'toonflow');
  assert.equal(selectHappyWanContentRoute({ prompt: '从贴脸特写看她的微表情。' }).platform, 'toonflow');
  assert.equal(selectHappyWanContentRoute({
    prompt: '三人分别走位。严格对齐指定分镜。',
    refs: [{ rel: '分镜/中间帧.png' }],
  }).platform, 'oiioii');
  for (const title of ['2D 动画', '光粒子召唤']) {
    const result = selectHappyWanContentRoute({ title, prompt: '多个角色各自穿行。' });
    assert.equal(result.platform, 'oiioii', title);
  }
  assert.equal(selectHappyWanContentRoute({
    title: '整场多镜连戏',
    prompt: '多个角色各自穿行。',
  }).platform, 'toonflow');
  assert.equal(selectHappyWanContentRoute({
    contentProfile: '长段连戏',
    prompt: '多个角色各自穿行。',
  }).platform, 'oiioii');
});

test('对白、禁用描述、普通群像及单纯引用标签不改变模型', () => {
  assert.equal(selectHappyWanContentRoute({
    prompt: '画内开口：“这出戏需要复杂空间调度。”\n禁止克制微表情。背景站着几名路人。',
  }).platform, 'oiioii');
  assert.equal(selectHappyWanContentRoute({
    title: '复杂空间调度',
    prompt: '预留 @视频1。',
    refs: [{ rel: '场景.png' }],
  }).platform, 'toonflow');
  assert.equal(selectHappyWanContentRoute({
    title: '复杂空间调度',
    refs: [{ mediaType: 'video', rel: '原片.mp4' }],
  }).platform, 'oiioii');
});

test('刚体接触提示复核短段，普通打斗和已拆短镜没有拆分提醒', () => {
  assert.equal(selectHappyWanContentRoute({ contentProfile: '刚体接触', duration: 12 }).needsSplit, true);
  assert.equal(selectHappyWanContentRoute({ title: '首尾帧双锁', duration: 5 }).needsSplit, undefined);
  for (const contentProfile of [undefined, '精确分镜', '复杂空间调度']) {
    assert.equal(selectHappyWanContentRoute({ contentProfile, title: '绕柱避开刚体接触', duration: 13 }).needsSplit, undefined);
  }
  assert.equal(selectHappyWanContentRoute({ title: '动作打斗与绕场', duration: 28 }).needsSplit, undefined);
});

test('刚体接触的内容路由保留长段拆短提醒，时长下限不被误当成拆短信号', () => {
  const refs = [{ mediaType: 'image', role: 'last_frame' }, { mediaType: 'image', role: 'first-frame' }];
  for (const duration of [2.999, 3, 4, 5, 5.001]) {
    const shot = { seg: 'S01', duration, contentProfile: '刚体接触', refs };
    const route = selectHappyWanContentRoute(shot);
    assert.equal(route.platform, 'oiioii');
    assert.equal(route.needsSplit, duration > 5 ? true : undefined);
    const result = inspectDeclaredContact(shot);
    assert.equal(result.errors.length, duration < 3 || duration > 5 ? 1 : 0);
    assert.deepEqual(result.warnings, []);
  }
});

test('刚体接触首尾同槽提醒，两槽同哈希不等于同槽', () => {
  const inspect = (a, b, duration) => inspectDeclaredContact({
    seg: 'S02', contentProfile: '刚体接触', duration,
    refs: [a, b].map((tag, i) => ({ mediaType: 'image', tag, role: i ? '尾帧' : '首帧', sha256: 'a'.repeat(64) })),
  });
  for (const [a, b] of [['@图片1', '@图片1'], ['{{ref 2}}', '{{ ref 2 }}']]) {
    const r = inspect(a, b, 4);
    assert.match(r.warnings.join(' '), /刚体首尾帧待核.*同一槽/u);
    assert.deepEqual(r.errors, []);
  }
  assert.deepEqual(inspect('@图片1', '@图片2', 4), { errors: [], warnings: [] });
});

test('刚体接触非数值时长提醒核实，不凭猜测拦截', () => {
  for (const duration of [null, undefined, '6s', NaN]) {
    const r = inspectDeclaredContact({ seg: 'S01', contentProfile: '刚体接触', duration });
    assert.match(r.warnings.join(' '), /刚体接触时长待核.*S01/u);
    assert.deepEqual(r.errors, []);
  }
});

test('刚体接触的文字线索、未知镜型或缺少参考清单不等于已证实缺帧', () => {
  const cue = { seg: 'S01', duration: 20, title: '刚体接触准备', prompt: '检查首尾帧双锁。' };
  assert.equal(selectHappyWanContentRoute(cue).needsSplit, true);
  assert.deepEqual(inspectDeclaredContact(cue), { errors: [], warnings: [] });
  const legacy = inspectDeclaredContact({ ...cue, duration: 4, contentProfile: '刚体接触' });
  assert.deepEqual(legacy.errors, []);
  assert.match(legacy.warnings[0], /首尾帧待核/);
  const ambiguous = inspectDeclaredContact({ ...cue, duration: 4, contentProfile: '刚体接触', refs: [
    { mediaType: 'image', role: '首帧' }, { role: '尾帧' },
  ] });
  assert.deepEqual(ambiguous.errors, []);
  assert.match(ambiguous.warnings[0], /待核.*尾帧/);
});
