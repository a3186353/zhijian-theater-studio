import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectHappyWanContentRoute } from '../源码/视频内容路由.mjs';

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
  assert.equal(selectHappyWanContentRoute({ title: '动作打斗与绕场', duration: 28 }).needsSplit, undefined);
});
