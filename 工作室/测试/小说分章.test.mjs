import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { 分章原文 } from '../源码/小说分章.mjs';

const SHA = 字节 => createHash('sha256').update(字节).digest('hex');
function 核对覆盖(字节, 结果) {
  let 末 = 0;
  for (const 项 of 结果.片段) {
    assert.equal(项.起始字节, 末);
    assert.ok(项.结束字节 > 项.起始字节);
    assert.equal(SHA(字节.subarray(项.起始字节, 项.结束字节)), 项.SHA256);
    末 = 项.结束字节;
  }
  assert.equal(末, 字节.length);
  assert.deepEqual(Buffer.concat(结果.片段.map(项 => 字节.subarray(项.起始字节, 项.结束字节))), 字节);
  assert.equal(结果.原文SHA256, SHA(字节));
}
function UTF16(文, 编码, BOM = true) {
  const 字节 = Buffer.from(文, 'utf16le');
  if (编码 === 'utf-16be') 字节.swap16();
  return BOM ? Buffer.concat([Buffer.from(编码 === 'utf-16le' ? [0xff, 0xfe] : [0xfe, 0xff]), 字节]) : 字节;
}

test('UTF8原字节覆盖前言、CRLF、emoji和无末尾换行，保留重复章名', () => {
  const 字节 = Buffer.from('\uFEFF封面\r\n前言原样保留🙂\r\n第一章 归来\r\n没有清广告词。\r\n第一章 归来\n末尾😀');
  const 结果 = 分章原文(字节);
  assert.equal(结果.章节数, 2);
  assert.deepEqual(结果.片段.map(项 => [项.类型, 项.起始行, 项.结束行]), [['包装', 1, 2], ['章节', 3, 4], ['章节', 5, 6]]);
  核对覆盖(字节, 结果);
});
test('第一行就是章节时BOM留在第一片段，行尾换行不制造空片段', () => {
  const 字节 = Buffer.from('\uFEFF第001章:归来\r\n第一行\r\n');
  const 结果 = 分章原文(字节);
  assert.equal(结果.片段.length, 1);
  assert.equal(结果.片段[0].起始字节, 0);
  assert.equal(结果.片段[0].结束行, 2);
  assert.equal(结果.片段[0].标题, '第001章:归来');
  核对覆盖(字节, 结果);
});
test('卷头和其后介绍保持为独立包装，不混进前一章正文', () => {
  const 字节 = Buffer.from('第一卷 开篇\n本卷介绍\n第一章 甲\n甲正文\n第二卷 旅途\n新卷介绍\n第2章乙\n乙正文');
  const 结果 = 分章原文(字节);
  assert.deepEqual(结果.片段.map(项 => [项.类型, 项.标题]), [['包装', '第一卷 开篇'], ['章节', '第一章 甲'], ['包装', '第二卷 旅途'], ['章节', '第2章乙']]);
  核对覆盖(字节, 结果);
});
for (const 编码 of ['utf-16le', 'utf-16be']) {
  test(`${编码}按BOM识别且逐字节无损定位`, () => {
    const 字节 = UTF16('前言\r\n第壹回 重逢🙂\r\n正文\r第２节 后来\n末尾', 编码);
    const 结果 = 分章原文(字节);
    assert.equal(结果.编码, 编码);
    assert.equal(结果.章节数, 2);
    assert.ok(结果.片段.every(项 => 项.起始字节 % 2 === 0 && 项.结束字节 % 2 === 0));
    核对覆盖(字节, 结果);
    assert.throws(() => 分章原文(字节, { 编码: 'utf-8' }), 错 => 错.代码 === '原文编码与BOM冲突');
  });
}
test('显式无BOM UTF16可用；默认不猜测为UTF16', () => {
  const 字节 = UTF16('第一章 甲\n正文', 'utf-16le', false);
  const 结果 = 分章原文(字节, { 编码: 'utf16le' });
  assert.equal(结果.章节数, 1);
  核对覆盖(字节, 结果);
  assert.throws(() => 分章原文(字节), 错 => 错.代码 === '原文解码失败');
});
test('GB18030必须显式指定，汉字和四字节字符间的换行不误切', () => {
  // GB18030：第一章、正文；90308130为U+10000，原字节不经反向编码。
  const 字节 = Buffer.from('b5dad2bbd5c220b9e9c0b40d0ad5fdcec4903081300d0a', 'hex');
  const 结果 = 分章原文(字节, { 编码: 'gb18030' });
  assert.equal(结果.章节数, 1);
  assert.equal(结果.片段[0].标题, '第一章 归来');
  核对覆盖(字节, 结果);
  assert.throws(() => 分章原文(字节), 错 => 错.代码 === '原文解码失败');
});
test('独立章题可用中英文感叹号收尾，正文感叹句仍留在原章', () => {
  const 字节 = Buffer.from(['第一章 远灯亮了！', '第三章终于写完了！', '“第三章 终于写完了！”',
    '第8节 ！', '第9章 等等！还有一句。', '第７回　开门!', '大家笑了！'].join('\n'));
  const 结果 = 分章原文(字节);
  assert.deepEqual(结果.片段.map(项 => [项.标题, 项.起始行, 项.结束行]), [
    ['第一章 远灯亮了！', 1, 5], ['第７回　开门!', 6, 7],
  ]);
  核对覆盖(字节, 结果);
});
test('不识别句中、引号内、句号结尾或过长疑似标题，不伪造无标题章节', () => {
  const 字节 = Buffer.from(`他说第一章归来。\n“第一章 归来”\n第一章他走回来了。\n第一章${'很长'.repeat(60)}\n<html>第二章</html>\n故事结束`);
  const 结果 = 分章原文(字节);
  assert.equal(结果.章节数, 0);
  assert.equal(结果.片段.length, 1);
  核对覆盖(字节, 结果);
});
test('手工模式使用实际起始行，保留非标准章名与前包装', () => {
  const 字节 = Buffer.from('书名\r\n序\r\n归来\r\n正文\r\n重逢\r\n结尾');
  const 结果 = 分章原文(字节, { 模式: '手工', 章节起始行: [3, 5] });
  assert.deepEqual(结果.片段.map(项 => [项.标题, 项.起始行, 项.结束行]), [['原文包装', 1, 2], ['归来', 3, 4], ['重逢', 5, 6]]);
  核对覆盖(字节, 结果);
});
test('手工边界不接受重复、倒序、负值、虚拟末尾行、非整数或空值', () => {
  const 字节 = Buffer.from('甲\n乙\n');
  for (const 章节起始行 of [[], [1, 1], [2, 1], [0], [-1], [3], [1.5], ['1'], undefined]) {
    assert.throws(() => 分章原文(字节, { 模式: '手工', 章节起始行 }), 错 => 错.代码 === '手工分章边界无效');
  }
});
test('坏UTF8、奇数UTF16、孤立代理对和无效GB均阻断而非替换字符', () => {
  assert.throws(() => 分章原文(Buffer.from([0xe4, 0xb8])), 错 => 错.代码 === '原文解码失败');
  assert.throws(() => 分章原文(Buffer.from([0xff, 0xfe, 0x00])), 错 => 错.代码 === '原文编码字节不完整');
  assert.throws(() => 分章原文(Buffer.from([0xfe, 0xff, 0xd8, 0x00])), 错 => 错.代码 === '原文解码失败');
  assert.throws(() => 分章原文(Buffer.from([0x81]), { 编码: 'gb18030' }), 错 => 错.代码 === '原文解码失败');
  for (const BOM of [[0xff, 0xfe, 0, 0], [0, 0, 0xfe, 0xff]]) assert.throws(() => 分章原文(Buffer.from(BOM)), 错 => 错.代码 === '原文编码不支持');
});
test('拒绝空输入、字符串输入、未知选项/编码/模式与未消费手工参数', () => {
  assert.throws(() => 分章原文(Buffer.alloc(0)));
  assert.throws(() => 分章原文('第一章'));
  for (const 选项 of [null, [], { 编码: 'guess' }, { 编码: 8 }, { 模式: '猜测' }, { 章节起始行: [1] }, { 清洗: true }]) assert.throws(() => 分章原文(Buffer.from('第一章'), 选项));
});
