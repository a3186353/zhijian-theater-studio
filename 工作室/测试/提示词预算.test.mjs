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

test('标准 8 段结构按权重配额评估超限（不误伤正常长动作段）', () => {
  const make8Sec = (timelinePad, tailPad = 0) => [
    '【参考资产】\n{{ref 1}} 主角角色身份参考。',
    '【场景与起始状态】\n夜雪木屋门口，主角面向镜头左侧立定。',
    `【时间线与动作】\n${'主角缓步前移推开木门，目光扫过窗台暗影并伸手探查。'.repeat(timelinePad)}`,
    '【摄影机】\n中近景 35mm 固定稳拍，尾拍微摇至门框。',
    '【光线与风格】\n冷青夜雪侧逆光，衣领留微弱暖火反光。',
    `【声音】\n0.2–6.0s @音频1 台词，无配乐，仅雪声。${'细节'.repeat(tailPad)}`,
    '【终止状态】\n主角半转身扶门框定格。',
    '【画面边界】\n画净无字，物理连贯。',
  ].join('\n');

  const ok8 = make8Sec(30, 0);
  const okReport = 统计提示词分段预算(ok8, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(okReport.状态, 'ready');
  assert.equal(okReport.分配模式, 'weighted_8');
  const tlOk = okReport.分段明细.find(s => s.标题 === '【时间线与动作】');
  assert.ok(tlOk.建议上限 > 2000 && tlOk.超出建议 <= 0, '标准 8 段正常动作段不应被误报超目标');

  const bad8 = make8Sec(180, 600);
  const badReport = 统计提示词分段预算(bad8, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(badReport.状态, 'blocked');
  const formatted = 格式化分段超限明细(badReport, '8段正文');
  assert.match(formatted, /按 8 段权重配额分配/);
  assert.match(formatted, /超加权线 \+/);
});

test('自然导演段按时长分级给出非阻断优化建议且状态仍为 ready', () => {
  const shortNatural = '电影级 UE5 半写实质感。'.repeat(70); // > 800 字（短镜甜区上沿）
  const shortRep = 统计提示词分段预算(shortNatural, { durationSec: 12 });
  assert.equal(shortRep.状态, 'ready');
  assert.equal(shortRep.优化建议.length, 1);
  assert.match(shortRep.优化建议[0], /建议精简至 800 字内/);

  const shortInBand = '电影级 UE5 半写实质感。'.repeat(50); // 700 字，处于 350–800 甜区
  assert.equal(统计提示词分段预算(shortInBand, { durationSec: 8 }).优化建议.length, 0, '甜区内短镜不应提示精简');

  const longSingleBlock = '长镜单段无分段连续动作描写。'.repeat(130); // > 1600 字
  const longRep = 统计提示词分段预算(longSingleBlock, { durationSec: 22 });
  assert.equal(longRep.状态, 'ready');
  assert.equal(longRep.优化建议.length, 1);
  assert.match(longRep.优化建议[0], /建议拆为/);
});
