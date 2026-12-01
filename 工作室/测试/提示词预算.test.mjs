import test from 'node:test';
import assert from 'node:assert/strict';
import { 统计提示词分段预算, 格式化分段超限明细 } from '../源码/镜头正文.mjs';

function makeSlotPrompt(slotCount, charsPerSlot) {
  const slots = [];
  for (let i = 1; i <= slotCount; i++) {
    const header = `【${String(i - 1).padStart(2, '0')}.0–${String(i).padStart(2, '0')}.0 秒｜动作槽${i}】`;
    const body = `固定机位跟拍${i}号位人物侧身抬手取物，@图片1 提供服装轮廓参考，声源在画面右侧落下。`.padEnd(charsPerSlot - header.length, '细');
    slots.push(header + body);
  }
  return slots.join('\n');
}

test('13-16 槽位提示词超 5000 字时报错列出每段长度及超限，压至预算内后通过', () => {
  const overPrompt = makeSlotPrompt(15, 355);
  assert.ok(overPrompt.length > 5000);
  const directReport = 统计提示词分段预算(overPrompt, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(directReport.状态, 'blocked');
  assert.equal(directReport.分段数, 15);

  const formatted = 格式化分段超限明细(directReport, '测试正文');
  assert.ok(formatted.includes('共 15 段'), formatted);
  for (let i = 1; i <= 15; i++) {
    assert.ok(formatted.includes(`[${i}] 【${String(i - 1).padStart(2, '0')}.0`), '未列出槽位 ' + i);
    assert.ok(formatted.includes('超目标 +') && formatted.includes('超均分线 +'), '未列出该段超限数字');
  }

  const slimPrompt = makeSlotPrompt(15, 260);
  assert.ok(slimPrompt.length <= 4500);
  const okReport = 统计提示词分段预算(slimPrompt, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(okReport.状态, 'ready');
  assert.equal(okReport.达标, true);
  assert.equal(okReport.分段数, 15);
  assert.ok(okReport.长度.正文UTF16 <= 4500);
});
