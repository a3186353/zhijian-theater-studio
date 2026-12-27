import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 分章原文 } from '../源码/小说分章.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 精确版本, 采用版本 } from '../源码/资产.mjs';
import { 同步设定入库, 生成备稿包, 导出设定快照, 解析主源设定文件列表 } from '../源码/编剧备稿.mjs';
import { 导出剧本盲审包 } from '../源码/盲审打包与回填.mjs';
import { loadAdoptedStateLedger, validateStateLedgerSchema } from '../源码/连戏与批处理门禁.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { 安全输出路径, 本地路径 } from '../源码/存储.mjs';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const STUDIO_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI_PATH = path.join(STUDIO_ROOT, '工作室', '入口', '工作室.mjs');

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
test('识别带空格的章回节和卷标记变体（含半角空格、制表符和全角空格）', () => {
  const 字节 = Buffer.from([
    '第 1 卷 开篇', '本卷介绍',
    '第 10 章 拉网捕鱼', '正文一',
    '第 12章 中级风翼鹰', '正文二',
    '第14 章 营地建成', '正文三',
    '第\t26\u3000回\t击杀暴烈猿', '正文四',
    '第 2卷 旅途', '新卷介绍',
    '第　77 节 高级修炼体系全套', '正文五',
    '第3 卷 尾声', '第 88 章',
  ].join('\n'));
  const 结果 = 分章原文(字节);
  assert.equal(结果.章节数, 6);
  assert.deepEqual(结果.片段.map(项 => [项.类型, 项.标题, 项.起始行, 项.结束行]), [
    ['包装', '第 1 卷 开篇', 1, 2],
    ['章节', '第 10 章 拉网捕鱼', 3, 4],
    ['章节', '第 12章 中级风翼鹰', 5, 6],
    ['章节', '第14 章 营地建成', 7, 8],
    ['章节', '第\t26\u3000回\t击杀暴烈猿', 9, 10],
    ['包装', '第 2卷 旅途', 11, 12],
    ['章节', '第　77 节 高级修炼体系全套', 13, 14],
    ['包装', '第3 卷 尾声', 15, 15],
    ['章节', '第 88 章', 16, 16],
  ]);
  核对覆盖(字节, 结果);
});
test('独立章题可用中英文问号收尾（含带空格章标记），正文问句仍留在原章', () => {
  const 字节 = Buffer.from([
    '第8章 这阴险老六又想干嘛?', '正文一',
    '第67章 睡了菲儿？', '正文二',
    '第 77 章\u3000高级修炼体系？', '正文三',
    '第９节\t真的吗?', '大家疑惑吗？',
  ].join('\n'));
  const 结果 = 分章原文(字节);
  assert.equal(结果.章节数, 4);
  assert.deepEqual(结果.片段.map(项 => [项.标题, 项.起始行, 项.结束行]), [
    ['第8章 这阴险老六又想干嘛?', 1, 2],
    ['第67章 睡了菲儿？', 3, 4],
    ['第 77 章\u3000高级修炼体系？', 5, 6],
    ['第９节\t真的吗?', 7, 8],
  ]);
  核对覆盖(字节, 结果);
});
test('问号与空格章标记的反例不误切正文（无空白、空题名、多标点、句号或超长）', () => {
  const 正好上限 = `第10章 ${'甲'.repeat(98)}？`;
  const 超出上限 = `第11章 ${'乙'.repeat(99)}？`;
  const 字节 = Buffer.from([
    '第10章真的结束了吗？',
    '第 10 章真的结束了吗?',
    '“第10章 拉网捕鱼？”',
    '他说第10章 怎么样？',
    '第8章 ？',
    '第8节\u3000?',
    '第 10 章 ?',
    '第9章 等等？还有一句。',
    '第9章 等等？还有一句？',
    '第9章 真的吗！？',
    '第9章 真的吗??',
    '第 10 章 这是一句完整的正文。',
    超出上限,
    正好上限,
    '正文收尾',
  ].join('\n'));
  const 结果 = 分章原文(字节);
  assert.equal(结果.章节数, 1);
  assert.deepEqual(结果.片段.map(项 => [项.类型, 项.标题, 项.起始行, 项.结束行]), [
    ['包装', '原文包装', 1, 13],
    ['章节', 正好上限, 14, 15],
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

test('分章导出、批量建章、编剧备稿包防剧透切片与设定同步入库', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = path.join(root, '工作室', '测试');
  const temp = fs.mkdtempSync(path.join(base, '.分章备稿-'));
  const id = 'PACK01';
  const project = path.join(temp, '项目', id);

  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    fs.cpSync(path.join(root, '.agents/skills/comic-studio'), path.join(temp, '.agents/skills/comic-studio'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs', '配置/提示词策略.json', '工作室/资料来源/快节奏漫剧改编与提示词正反样板.md']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }

    const cli = (cmd, args = []) => {
      const result = spawnSync(
        process.execPath,
        [path.join(temp, '工作室/入口/工作室.mjs'), ...cmd.split(' '), '--项目', id, '--json', ...args],
        { cwd: base, encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return JSON.parse(result.stdout).结果;
    };

    const request = (cmd, data) => {
      const req = '文档/操作请求/本次.json';
      fs.writeFileSync(path.join(project, req), JSON.stringify(data));
      return cli(cmd, ['--请求', req]);
    };

    cli('接入 初始化', ['--名称', '分章备稿测试']);

    const ch1Raw = '第1章 起步\n林野拿着旧铁勺站在风雪里。\n';
    const ch2Raw = '第2章 入洞\n林野与阿青在山洞里生起火堆。\n';
    const ch3Raw = '第3章 远行\n远方大妖在第十章才会登场。\n';
    const ch4Raw = '第4章 遇险\n直播间里的主持紧急播报现场。\n';
    const ch5Raw = '第5章 破局\n破局伏笔。\n';
    const ch6Raw = '第6章 远期巨兽\n第六章的绝密巨兽。\n';
    const fullNovel = `序言\n${ch1Raw}${ch2Raw}${ch3Raw}${ch4Raw}${ch5Raw}${ch6Raw}`;
    fs.writeFileSync(path.join(project, '来源/待接入/测试小说.txt'), fullNovel, 'utf8');

    const { 导入编号 } = request('接入 导入原文', {
      来源相对路径: '来源/待接入/测试小说.txt',
      模式: '自动',
      幂等键: 'novel-1',
    });

    // 1. 批量按章节范围建立 CH 并自动采用，且重复执行幂等
    const batch1 = request('接入 建立章节', {
      导入编号,
      章节范围: '1-6',
      自动采用: true,
      幂等键: 'batch-1-6',
    });
    assert.equal(batch1.章节.length, 6);
    assert.ok(batch1.章节.every(c => c.已采用 === true));
    const batchRetry = request('接入 建立章节', {
      导入编号,
      章节范围: '1-6',
      自动采用: true,
      幂等键: 'batch-1-6',
    });
    assert.equal(batchRetry.幂等复用, true);

    // 2. 导出分章并验证每章正文与原稿字节 SHA-256 100% 匹配
    const exported = cli('接入 导出分章');
    assert.equal(exported.章节数, 6);
    assert.equal(exported.已建CH数, 6);
    assert.ok(fs.existsSync(path.join(project, exported.目录文件)));

    const expectedBodies = [ch1Raw, ch2Raw, ch3Raw, ch4Raw, ch5Raw, ch6Raw];
    for (let i = 0; i < expectedBodies.length; i++) {
      const chFile = path.join(project, `制作资料/原著分章/正文/Ch00${i + 1}.md`);
      const text = fs.readFileSync(chFile, 'utf8');
      const marker = '<!-- ORIGINAL_BODY_START -->\n';
      const bodyPart = text.slice(text.indexOf(marker) + marker.length);
      assert.equal(sha256(Buffer.from(bodyPart, 'utf8')), sha256(Buffer.from(expectedBodies[i], 'utf8')));
    }

    // 3. 准备索引卡、WORLD、PROP、STATE、PLOT 及角色静态卡
    const settingDir = path.join(project, '制作资料/剧情与设定');
    const roleDir = path.join(settingDir, '角色');
    fs.mkdirSync(roleDir, { recursive: true });

    fs.writeFileSync(
      path.join(project, '制作资料/原著分章/索引卡/卷01_Ch001-006.md'),
      [
        '# 卷01',
        '',
        '### 第1章 起步（L2–L3）',
        '- 核心事件：林野起步。',
        '### 第2章 入洞（L4–L5）',
        '- 核心事件：林野与阿青生火。',
        '### 第3章 远行（L6–L7）',
        '- 核心事件：伏笔过渡。',
        '### 第4章 遇险（L8–L9）',
        '- 核心事件：前瞻遇险。',
        '### 第5章 破局（L10–L11）',
        '- 核心事件：前瞻破局。',
        '### 第6章 远期巨兽（L12–L13）',
        '- 核心事件：不可剧透的远期巨兽绝密内容。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      '# 世界规则\n\n| 时点 | 生效规则与限制 |\n| --- | --- |\n| 第1—5章 | 零点上传 |\n| 第6章 | 解锁全天直播 |\n| 第40章 | 外星文明降临 |\n\n能力：基础识别第1章取得。超凡一击第48章取得。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PROP_道具台账.md'),
      '# 道具\n\n| 编号 | 名称 | 首次出现章 | 说明 |\n| --- | --- | :---: | --- |\n| P1 | 旧铁勺 | 第1章 | 初始道具 |\n| P2 | 后期合金枪 | 第40章 | 后期武器 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'LOC_场景台账.md'),
      '# 场景台账\n\n| 编号 | 场景 / 营地阶段 | 首次出现章 | 说明 |\n| --- | --- | :---: | --- |\n| L1 | 初始风雪林地 | 第1章 | 开局场景 |\n| L2 | 第十章后期大湖木屋 | 第10章 | 后期营地 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'STATE-001_状态.md'),
      '# 状态\n\n| 集 | 入 | 出 | 集末外观与道具结余 |\n| --- | --- | --- | --- |\n| **第 1 集** | 开篇 | 入林 | 旧铁勺在手 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_主线.md'),
      '# 主线\n\n| 编号 | 原著章节与高潮 | 已有资产 | 待定调 |\n| --- | --- | --- | --- |\n| **1** | **第 2 章《山洞生火》** | 无 | 写实还是爽燃 |\n',
      'utf8',
    );

    fs.writeFileSync(path.join(roleDir, '01_林野.md'), '---\nname: "林野"\n---\n# 林野｜静态卡\n> 统一归口 [STATE-001](../STATE-001.md)\n\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 男主（参见 [主线](../PLOT-001_主线.md#主线)）；Ch31获得折叠堡垒绝密能力。 |\n', 'utf8');
    fs.writeFileSync(path.join(roleDir, '02_阿青.md'), '# 阿青｜静态卡\n女二。', 'utf8');
    fs.writeFileSync(path.join(roleDir, '03_反派大妖.md'), '# 反派大妖｜静态卡\n第10章出场。', 'utf8');

    // 显式首次登记采用设定入库（已移除磁盘回退与按文件名猜最新版）
    request('接入 同步设定', {
      幂等键: 'sync-settings-init',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '初版采用' },
        { 类型: 'PROP', 标题: '道具台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PROP_道具台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态.md', 采用: true, 依据: '初版采用' },
        { 类型: 'PLOT', 标题: '剧情主线', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PLOT-001_主线.md', 采用: true, 依据: '初版采用' },
        { 类型: 'CHAR', 标题: '林野', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/01_林野.md', 采用: true, 依据: '初版采用' },
        { 类型: 'CHAR', 标题: '阿青', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/02_阿青.md', 采用: true, 依据: '初版采用' },
        { 类型: 'CHAR', 标题: '反派大妖', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/03_反派大妖.md', 采用: true, 依据: '初版采用' },
      ],
    });

    // 4. 运行 编剧 备稿包：目标第2章（同时验证 --输出 时 stdout 不回传全文）
    const pack = cli('编剧 备稿包', ['--章', '2', '--上集', 'EP01', '--输出', '生产过程/制作准备/EP2备稿.md']);
    assert.deepEqual(pack.目标章节, [2]);
    assert.equal(pack.备稿正文, undefined);
    assert.deepEqual(pack.命中角色, ['林野', '阿青']);
    assert.ok(pack.已屏蔽后期规则章.includes('第6章'));
    assert.ok(pack.已屏蔽后期规则章.includes('第40章'));
    assert.ok(pack.命中高潮预警.some(w => w.includes('第 2 章')));

    const packMd = fs.readFileSync(path.join(project, '生产过程/制作准备/EP2备稿.md'), 'utf8');
    assert.match(packMd, /^## 【必看预警】命中「先问后写」关键高潮\/大场面$/m);
    assert.match(packMd, /^> - 须主动提请用户定调：写实还是爽燃$/m);
    assert.match(packMd, /零点上传/);
    assert.match(packMd, /基础识别第1章取得/);
    assert.doesNotMatch(packMd, /超凡一击第48章取得/);
    assert.doesNotMatch(packMd, /解锁全天直播/);
    assert.doesNotMatch(packMd, /外星文明降临/);
    assert.match(packMd, /旧铁勺/);
    assert.doesNotMatch(packMd, /后期合金枪/);
    assert.match(packMd, /初始风雪林地/);
    assert.doesNotMatch(packMd, /第十章后期大湖木屋/);
    assert.match(packMd, /已自动屏蔽未出场后期场景\/营地阶段（>2章）：共 1 项（自第10章起）/);
    assert.doesNotMatch(packMd, /反派大妖｜静态卡/);
    // 未选章节不给内容，只显示折叠数。
    assert.doesNotMatch(packMd,/### 第[34]章/u);
    assert.doesNotMatch(packMd, /不可剧透的远期巨兽绝密内容/);
    assert.match(packMd, /已自动折叠远期章节索引（>第 2 章）：共 4 章/);
    // 目标章正文带真实原著行号，角色卡无 frontmatter/双层加粗破损
    assert.match(packMd, /\[L4\] 第2章 入洞/);
    assert.match(packMd, /\[L5\] 林野与阿青在山洞里生起火堆。/);
    assert.doesNotMatch(packMd, /\*\*\[\*\*1\*\*/);
    assert.doesNotMatch(packMd, /STATE-001\)\r?\n/);
    assert.match(packMd, /\[主线\]\(\.\.\/\.\.\/制作资料\/剧情与设定\/PLOT-001_主线\.md#主线\)/, '备稿包拼接后应自动将设定内相对链接重写为相对输出目录的路径');
    assert.doesNotMatch(packMd, /折叠堡垒绝密能力/, '角色卡内超过maxCh的后期剧透必须被屏蔽');
    assert.doesNotMatch(packMd, /仅供下集衔接防撞车/);
    // 未命中 --上集 时严禁静默兜底最后一行并直接硬阻断出包
    const missRes = spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), '编剧', '备稿包', '--项目', id, '--json', '--章', '2', '--上集', 'EP99'],
      { cwd: base, encoding: 'utf8' },
    );
    assert.equal(missRes.status, 1, '非首集未精确命中上集必须以退出码 1 硬阻断');
    assert.match(missRes.stderr || missRes.stdout, /已拒绝静默兜底最后一行/);

    // 5. 验证 PLOT-001 多版本去重、第 3 列章节高潮识别，以及 WORLD-001 表格/样例 [第N章] 防剧透
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      [
        '# 世界规则',
        '',
        '| 时点 | 生效规则与限制 |',
        '| --- | --- |',
        '| 第1—5章 | 零点上传 |',
        '| 第6章 | 解锁全天直播 |',
        '| 第40章 | 外星文明降临 |',
        '',
        '| 账本项 | 明细 |',
        '| --- | --- |',
        '| 前期账本 | 第1章初始 0 分；第12章大后期 9999 分 |',
        '',
        '- 样例（风翼鹰 [第12章]）：高危目标 310kg 绝密数值。',
        '能力：基础识别第1章取得。超凡一击第48章取得。',
      ].join('\n'),
      'utf8',
    );
    fs.rmSync(path.join(settingDir, 'PLOT-001_主线.md'));
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_剧情主线_1.0.0.md'),
      '# 主线 v1\n\n| 编号 | 原著章节与高潮 | 已有资产 | 待定调 |\n| --- | --- | --- | --- |\n| **OLD** | **第 2 章《旧版山洞》** | 旧asset | 旧定调 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_剧情主线_2.0.0.md'),
      [
        '# 主线 v2',
        '',
        '| 编号 | 对应集数锚点 | 原著章节与高潮 / 大场面 | 已有资产基础 | 须主动提请主人定调的问题 |',
        '| --- | --- | --- | --- | --- |',
        '| **NEW2** | **EP02** | **第 2 章《新版五列山洞高潮》** | 无 | 灯色待定；**【场景裁定】** 使用原山洞 |',
        '| **Q2** | **EP02** | **第 2 章《山洞反打》** | 无 | **【最终裁定】** 保留山洞，洞外是否下雨？ |',
        '| **Q2B** | **EP02** | **第 2 章《山洞灯效》** | 无 | **【场景已定调】** 使用原山洞；灯色待定。 |',
        '| **LOCK4** | **EP04** | **第 4 章《营地转折》** | 无 | **【雨夜方案裁定】** 保留窗光与台词「谁在门外？」。 |',
      ].join('\n'),
      'utf8',
    );
    // 清理未采用旧文件并显式推进 WORLD 1.1.0 与 PLOT 2.0.0
    fs.rmSync(path.join(settingDir, 'PLOT-001_剧情主线_1.0.0.md'));
    request('接入 同步设定', {
      幂等键: 'sync-settings-v2',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '规则补充v1.1' },
        { 类型: 'PLOT', 标题: '剧情主线', 版本号: '2.0.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/PLOT-001_剧情主线_2.0.0.md', 采用: true, 依据: '主线升级v2' },
      ],
    });
    const packV2 = cli('编剧 备稿包', ['--章', '2', '--上集', 'EP01', '--输出', '生产过程/制作准备/EP2备稿V2.md']);
    assert.ok(packV2.命中高潮预警.some(w => w.includes('新版五列山洞高潮') && w.includes('EP02')));
    assert.ok(!packV2.命中高潮预警.some(w => w.includes('旧版山洞')));
    const packV2Md = fs.readFileSync(path.join(project, '生产过程/制作准备/EP2备稿V2.md'), 'utf8');
    assert.match(packV2Md, /^## 【必看预警】命中「先问后写」关键高潮\/大场面$/m);
    const mixedLabel = '> - 部分已裁定／其余待定调（已裁定项直接执行，未裁定项须提请用户定调）：';
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '灯色待定；**【场景裁定】** 使用原山洞'));
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '**【最终裁定】** 保留山洞，洞外是否下雨？'));
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '**【场景已定调】** 使用原山洞；灯色待定。'));
    assert.doesNotMatch(packV2Md, /高危目标 310kg/);
    assert.doesNotMatch(packV2Md, /第12章大后期 9999 分/);
    assert.match(packV2Md, /第1章初始 0 分/);

    // 6. 测试 接入 同步设定 批量登记/保存/采用 + 幂等跳过
    const syncReq = {
      幂等键: 'sync-settings-1',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.1.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '测试采用' },
        { 类型: 'PROP', 标题: '道具台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PROP_道具台账.md', 采用: true, 依据: '测试采用' },
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: '测试采用' },
      ],
    };
    const syncRes1 = request('接入 同步设定', syncReq);
    assert.equal(syncRes1.处理条数, 3);
    assert.equal(syncRes1.明细[0].采用状态, '已采用(幂等)');
    assert.equal(syncRes1.明细[2].采用状态, '已采用(幂等)');
    // 换新幂等键再跑同一文件内容，应触发版本内容级幂等跳过
    const syncRes2 = request('接入 同步设定', { ...syncReq, 幂等键: 'sync-settings-2' });
    assert.equal(syncRes2.明细[0].保存状态, '幂等跳过');
    assert.equal(syncRes2.明细[0].采用状态, '已采用(幂等)');
    assert.equal(syncRes2.明细[2].保存状态, '幂等跳过');
    assert.equal(syncRes2.明细[2].采用状态, '已采用(幂等)');

    // 8. 编剧 备稿包：原著节点阶段表、T3保留与“主持”触发角色卡
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      [
        '# 世界规则',
        '',
        '| 原著节点 | 生效规则与限制 |',
        '| --- | --- |',
        '| Ch001–Ch004 | 保留 T3 规则条款，禁用 480p 渲染。 |',
        '| Ch005–Ch006 | 第五章后期禁止泄漏条目。 |',
        '',
        '- 同句分叉限制：T3规则已生效但 Ch006 的远期机密不能剧透，其余照旧。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(roleDir, '05_高菁菁.md'),
      '---\nname: 高菁菁\naliases: ["主持", "女主持"]\n---\n# 高菁菁\n\n- 声线：冷静专业播音腔\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(project, '来源/待接入/测试小说_ep4.txt'),
      `${fullNovel}\n第4章 遇险补段\n直播间里的主持紧急播报现场。\n`,
      'utf8',
    );
    const original4=fs.readFileSync(path.join(project, '制作资料/原著分章/正文/Ch004.md'));
    fs.writeFileSync(
      path.join(project, '制作资料/原著分章/正文/Ch004.md'),
      '# Ch004 第4章 遇险\n\n<!-- ORIGINAL_BODY_START -->\n第4章 遇险\n直播间里的主持紧急播报现场。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'STATE-001_状态.md'),
      '# 状态\n\n| 集 | 入 | 出 | 集末外观与道具结余 |\n| --- | --- | --- | --- |\n| **第 1 集** | 开篇 | 入林 | 旧铁勺在手 |\n| **第 3 集** | 远行 | 抵营 | 火把在手 |\n',
      'utf8',
    );
    request('接入 同步设定', {
      幂等键: 'sync-settings-ch4',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.2.0', 基于版本: '1.1.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: 'Ch4规则更新' },
        { 类型: 'STATE', 标题: '状态台账', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态.md', 采用: true, 依据: 'EP3状态推进' },
        { 类型: 'CHAR', 标题: '高菁菁', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/05_高菁菁.md', 采用: true, 依据: '新增主持角色卡' },
      ],
    });
    const save4=bytes=>fs.writeFileSync(path.join(project, '制作资料/原著分章/正文/Ch004.md'),bytes);
    const read4=()=>cli('编剧 备稿包',['--章','4','--上集','EP03']);
    assert.throws(read4,/分章缺来源编号/);
    save4(original4.toString().replace('紧急播报','擅改原文'));
    assert.throws(read4,/与登记原稿不符/);
    save4(original4.toString().replaceAll(导入编号,'another-original'));
    assert.throws(()=>cli('编剧 备稿包',['--章','3-4','--上集','EP03']),/混入多个原文导入编号/);
    save4(original4);
    const one=cli('编剧 备稿包',['--章','4','--上集','EP03','--行号','L8-L8']);
    assert.doesNotMatch(one.备稿正文,/\[L9\]/u);
    assert.equal(one.取材范围[0].已验源,true);
    const packCh4 = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03']);
    assert.match(packCh4.备稿正文, /^## 【必看基准】已锁定拍板关键高潮\/大场面$/m);
    assert.match(packCh4.备稿正文, /^> - 已锁定拍板裁定（直接按此执行，勿重复请示）：\*\*【雨夜方案裁定】\*\* 保留窗光与台词「谁在门外？」。$/m);
    assert.doesNotMatch(packCh4.备稿正文, /【必看预警】|须主动提请用户定调/);
    assert.ok(packCh4.命中角色.includes('高菁菁'), `expected 高菁菁 in ${JSON.stringify(packCh4.命中角色)}`);
    assert.match(packCh4.备稿正文, /T3 规则条款|T3规则已生效/);
    assert.doesNotMatch(packCh4.备稿正文, /第五章后期禁止泄漏条目/);
    assert.doesNotMatch(packCh4.备稿正文, /Ch006 的远期机密不能剧透/);

    // 9. [C4] LOC 场景台账三大边界：数据行含“第3章”不被误判表头、“卷2·第15章”解析为15、保留行内未来剧透分句被剥离
    fs.writeFileSync(
      path.join(settingDir, 'LOC_场景台账.md'),
      [
        '# 场景台账',
        '',
        '| 编号 | 备注说明 |',
        '| --- | --- |',
        '| N1 | 第3章补注摘要 |',
        '| N2 | 第9章备注不应被误识别为台账表头后拦截 |',
        '',
        '| 编号 | 场景 / 营地阶段 | 首次出现章 | 关键戏份说明 |',
        '| --- | --- | :---: | --- |',
        '| L1 | 风雪营地 | Ch04 | Ch4 登场；Ch18 开三宝箱、Ch20 返程 |',
        '| L2 | 卷二火山遗迹 | 卷2·第15章 | 卷二隐藏终局剧透 |',
      ].join('\n'),
      'utf8',
    );
    request('接入 同步设定', {
      幂等键: 'sync-settings-loc-c4',
      条目: [
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: 'LOC C4更新' },
      ],
    });
    const packLocC4 = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03']);
    assert.match(packLocC4.备稿正文, /N1 \| 第3章补注摘要/);
    assert.match(packLocC4.备稿正文, /N2 \| 第9章备注不应被误识别为台账表头后拦截/);
    assert.match(packLocC4.备稿正文, /风雪营地/);
    assert.match(packLocC4.备稿正文, /Ch4 登场/);
    assert.doesNotMatch(packLocC4.备稿正文, /Ch18|开三宝箱|Ch20|返程/);
    assert.doesNotMatch(packLocC4.备稿正文, /卷二火山遗迹|卷二隐藏终局剧透/);
    assert.match(packLocC4.备稿正文, /自第15章起/);

    // 10. --挑卡 按卡号从通用知识库与冻结卡片库提取单卡切片
    const packPicked = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03', '--挑卡', '01,21']);
    assert.deepEqual(packPicked.命中知识卡, ['卡 01', '卡 21']);
    assert.match(packPicked.备稿正文, /## 附：按需挑卡切片/);
    assert.match(packPicked.备稿正文, /### 卡 01｜中段切入/);
    assert.match(packPicked.备稿正文, /### 卡 21｜寒冷与失温的生理动作具象化/);

    // 11. 复盘回归：单剧专属制作补充与 FORESHADOW 嵌入备稿包时必须自动重写相对链接
    const extraGuidePath = path.join(project, '制作资料', `${id}专属制作补充.md`);
    fs.writeFileSync(
      extraGuidePath,
      [
        `# ${id} 专属制作补充`,
        '',
        '- **弹幕红线**：纯弹幕遵 [世界规则](剧情与设定/WORLD-001_规则.md) 执行。',
        '',
        '## 私有词表与脱敏对照',
        '- 词表主源见 [主线](剧情与设定/PLOT-001_剧情主线_2.0.0.md)。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'FORESHADOW_伏笔.md'),
      [
        '# 伏笔账本',
        '',
        '| 编号 | 首次出现章 | 伏笔说明 |',
        '| --- | :---: | --- |',
        '| F1 | 第2章 | 参见 [规则卡](WORLD-001_规则.md) |',
      ].join('\n'),
      'utf8',
    );
    const outRel = '生产过程/制作准备/备稿包/EP04_链接重写回归.md';
    cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03', '--输出', outRel]);
    const rewrittenPack = fs.readFileSync(path.join(project, outRel), 'utf8');
    assert.match(rewrittenPack, /\(\.\.\/\.\.\/\.\.\/制作资料\/剧情与设定\/WORLD-001_规则\.md\)/, '单剧专属制作补充与伏笔表中的相对链接应全部重写为相对备稿包输出目录的路径');
    assert.match(rewrittenPack, /\(\.\.\/\.\.\/\.\.\/制作资料\/剧情与设定\/PLOT-001_剧情主线_2\.0\.0\.md\)/, '私有词表区相对链接必须同步重写');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('显式项目从 TXT 和参考附件到登记与采用版本', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = path.join(root, '工作室', '测试');
  const temp = fs.mkdtempSync(path.join(base, '.制作链-'));
  const id = 'DEMO01', project = path.join(temp, '项目', id);
  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs','配置/提示词策略.json']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    const cli = (cmd, args = [], expectError = false) => {
      const result = spawnSync(process.execPath, [path.join(temp, '工作室/入口/工作室.mjs'), ...cmd.split(' '), '--项目', id, '--json', ...args],
        { cwd: base, encoding: 'utf8' });
      if (expectError) { assert.notEqual(result.status, 0); return JSON.parse(result.stderr).错误; }
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout).结果;
    };
    const request = (cmd, data, fail) => {
      const req = '文档/操作请求/本次.json';
      fs.writeFileSync(path.join(project, req), JSON.stringify(data));
      return cli(cmd, ['--请求', req], fail);
    };
    cli('接入 初始化', ['--名称', '钟楼夜班']);
    for (const sub of ['制作资料/剧本', '制作资料/剧情与设定/角色', '制作资料/视觉底座', '制作资料/声音', '交付/OpenFilm工程', '交付/定稿成片', '任务记录']) {
      assert.ok(fs.existsSync(path.join(project, sub)), `初始化应创建标准子目录: ${sub}`);
    }
    const readmeFile = path.join(project, 'README.md');
    const supplementFile = path.join(project, `制作资料/${id}专属制作补充.md`);
    assert.ok(fs.readFileSync(readmeFile, 'utf8').includes('钟楼夜班'));
    assert.ok(fs.readFileSync(supplementFile, 'utf8').includes(`${id}《钟楼夜班》专属制作补充`));
    fs.appendFileSync(readmeFile, '\n<!-- custom-keep -->\n');
    cli('接入 初始化', ['--名称', '钟楼夜班']);
    assert.ok(fs.readFileSync(readmeFile, 'utf8').includes('<!-- custom-keep -->'), '重复初始化不得覆盖已有项目首页');
    fs.writeFileSync(path.join(project, '来源/待接入/钟.txt'), '题记\r\n第一章 夜班\r\n修钟人按住铃锤，听见隔壁的报时。\r\n第二章 天亮\r\n街灯熄了。');
    const input = { 来源相对路径: '来源/待接入/钟.txt', 幂等键: 'input' };
    const scan = request('接入 原文预演', input);
    assert.equal(scan.章节数, 2);
    const { 导入编号 } = request('接入 导入原文', input);
    assert.equal(request('接入 导入原文', input).幂等复用, true);
    const snapshotRoot = path.join(project, '冻结快照');
    fs.mkdirSync(snapshotRoot);
    const obstacle = path.join(snapshotRoot, id + '-CH-002');
    fs.writeFileSync(obstacle, '模拟第二章目标位置被既有文件占用');
    request('接入 建立章节', { 导入编号, 片段序号: [2,3] }, true);
    assert.deepEqual(cli('接入 状态').资产, []);
    assert.deepEqual(fs.readdirSync(path.join(snapshotRoot, id + '-CH-001/1.0.0')), []);
    fs.unlinkSync(obstacle);
    const [ch] = request('接入 建立章节', { 导入编号, 片段序号: [2] }).章节;
    assert.equal(cli('质检 章节正文', ['--资产', ch.资产编号, '--版本', ch.版本号]).原文SHA256, scan.原文SHA256);
    const adopt = (asset, version = '1.0.0') => request('质检 采用', { 资产编号: asset, 版本号: version, 依据: '本次虚构夹具的版本选择' });
    adopt(ch.资产编号);
    const register = (type, title) => request('接入 登记资产', { 幂等键: type, 类型: type, 标题: title }).资产编号;
    const media = register('MEDIA', '钟面参考');
    const image = '生产过程/制作准备/钟.png';
    fs.writeFileSync(path.join(project, image), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=', 'base64'));
    const save = (asset, type, data, refs, files = [], version = '1.0.0') => request('接入 保存版本', {
      资产编号: asset, 版本号: version, 文件: files, 资产正文对象: {
        project_id: id, asset_id: asset, type, version, data, refs }
    });
    const images = [{ 相对路径: '钟.png', 来源相对路径: image }];
    save(media, 'MEDIA', {}, [], images);
    adopt(media);
    const readback = cli('接入 读取版本', ['--资产', media, '--版本', '1.0.0']);
    assert.equal(readback.资产正文对象.asset_id, media);
    assert.ok(readback.文件['钟.png']?.sha256);
    assert.match(cli('接入 保存版本', ['--请求', '../别的项目.json'], true), /相对路径/u);
    assert.match(cli('接入 导入原文', [], true), /需要 --请求/u);
    assert.match(request('后期 编译', { 工程: '交付/OpenFilm工程/x', 幂等键: 'unused' }, true), /该动作不接受请求字段：幂等键/u);
  } finally {
    if (path.dirname(temp) === base && path.basename(temp).startsWith('.制作链-')) fs.rmSync(temp, { recursive: true, force: true });
  }
});


test('SSOT 主源与采用门禁：同事务基线锁防回拨、设定级联保护冻结快照、应急回退留审计与安全输出路径护栏', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ssot-gate-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  初始化(tmpRoot, { 项目: 'PJSSOT1', 名称: 'SSOT收拢验收剧' });
  const projDir = path.join(tmpRoot, '项目', 'PJSSOT1');
  const settingDir = path.join(projDir, '制作资料', '剧情与设定');
  fs.mkdirSync(path.join(settingDir, '角色'), { recursive: true });

  const stateRel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
  const worldRel = '制作资料/剧情与设定/WORLD-001_1.0.0.md';
  const roleRel = '制作资料/剧情与设定/角色/01_陆凛.md';
  fs.writeFileSync(path.join(projDir, stateRel), '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |\n| --- | --- | --- | --- | --- | --- | --- |\n| EP01 | 1.0.0 | 第1章雪洞 | 点燃火种 | 未知外界 | 积分 50 | 深灰冬装 |\n', 'utf8');
  fs.writeFileSync(path.join(projDir, worldRel), '| 原著称谓 | 全剧统一架空称谓 |\n| --- | --- |\n| 蓝星 | 苍星 |\n', 'utf8');
  fs.writeFileSync(path.join(projDir, roleRel), '# 陆凛 v1\n- 冷峻精悍。\n', 'utf8');

  // 未登记采用禁止按磁盘猜最新版
  assert.throws(() => loadAdoptedStateLedger({ id: 'PJSSOT1', dir: projDir }), /未登记采用|同步设定/u);
  assert.throws(() => 解析主源设定文件列表({ id: 'PJSSOT1', dir: projDir }, settingDir, 'WORLD', /^WORLD-.*\.md$/iu), /未显式登记采用/u);

  // 安全输出路径护栏（禁覆写 SQLite / 冻结快照 / 跨项目 / 无盘符根路径）
  初始化(tmpRoot, { 项目: 'PJOTHER', 名称: '他剧' });
  assert.throws(() => 安全输出路径(projDir, '项目数据库.sqlite'), /禁止覆写项目主源或冻结快照/u);
  assert.throws(() => 安全输出路径(projDir, '冻结快照/hack.md'), /禁止覆写项目主源或冻结快照/u);
  assert.throws(() => 安全输出路径(projDir, path.join(tmpRoot, '项目', 'PJOTHER', 'stolen.md')), /禁止跨项目写入/u);
  assert.ok(本地路径(projDir, './制作资料/剧本').endsWith(path.join('制作资料', '剧本')));
  assert.throws(() => 本地路径(projDir, '\\Windows\\System32'), /无效的项目内相对路径/u);

  let charId = '';
  let frozenEpId = '';
  运行项目(tmpRoot, 'PJSSOT1', true, ctx => {
    assert.throws(() => 同步设定入库(ctx, {}), /条目|扫盘自动采用/u);
    const first = 同步设定入库(ctx, {
      条目: [
        { 类型: 'STATE', 标题: '状态台账', 版本号: '2.2.9', 文件: stateRel, 采用: true, 依据: '初版' },
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: worldRel, 采用: true, 依据: '初版' },
        { 类型: 'CHAR', 标题: '陆凛', 版本号: '1.0.0', 文件: roleRel, 采用: true, 依据: '初版' },
      ],
    });
    charId = first.明细.find(x => x.资产编号.includes('-CHAR-')).资产编号;

    // 推进 STATE 2.2.9 -> 2.2.10 并拦回拨 2.2.9
    const stateNext = '制作资料/剧情与设定/STATE-001_2.2.10.md';
    fs.renameSync(path.join(projDir, stateRel), path.join(projDir, stateNext));
    fs.appendFileSync(path.join(projDir, stateNext), '| EP02 | 1.0.0 | 第2章溪滩 | 捞鱼落袋 | 未知外界 | 积分 120 | 深灰冬装 |\n', 'utf8');
    同步设定入库(ctx, {
      条目: [{ 类型: 'STATE', 资产编号: 'PJSSOT1-STATE-001', 标题: '状态台账', 版本号: '2.2.10', 基于版本: '2.2.9', 文件: stateNext, 采用: true, 依据: 'EP02推进' }],
    });
    assert.throws(() => 采用版本(ctx, { 资产编号: 'PJSSOT1-STATE-001', 版本号: '2.2.9', 依据: '旧请求回拨' }), /基于版本|回退|回拨/u);
    assert.throws(() => 采用版本(ctx, { 资产编号: 'PJSSOT1-STATE-001', 版本号: '2.2.9', 基于版本: '2.2.10', 依据: '降级回拨' }), /回退|回拨/u);

    // 查库异常零静默回退
    const brokenCtx = { id: 'PJSSOT1', dir: projDir, db: { prepare() { throw new Error('SIMULATED_SQLITE_CORRUPT'); } } };
    assert.throws(() => loadAdoptedStateLedger(brokenCtx), /SIMULATED_SQLITE_CORRUPT/);

    // 冻结 EP 引用 CHAR@1.0.0 + data 半残引用阻断
    const epReg = 登记(ctx, { 类型: 'EP', 标题: '第1集冻结', 原因: '冻结保护' }, 'ep-freeze-1');
    frozenEpId = epReg.资产编号;
    assert.throws(() => 保存(ctx, {
      资产编号: frozenEpId,
      版本号: '0.1.0',
      资产正文对象: { project_id: 'PJSSOT1', asset_id: frozenEpId, version: '0.1.0', type: 'EP', refs: [], data: { badRef: { asset_id: charId } } },
    }), /必须在 refs 中声明/u);
    保存(ctx, {
      资产编号: frozenEpId,
      版本号: '1.0.0',
      资产正文对象: { project_id: 'PJSSOT1', asset_id: frozenEpId, version: '1.0.0', type: 'EP', refs: [{ asset_id: charId, version: '1.0.0', role: '主角设定' }], data: { episode: 'EP01', shots: [] } },
    });
    采用版本(ctx, { 资产编号: frozenEpId, 版本号: '1.0.0', 依据: 'EP01封版' });
  });

  // 升级 CHAR 必须带基于版本，返回级联影响清单且保护冻结 EP 快照；显式应急回退留审计
  fs.writeFileSync(path.join(projDir, roleRel), '# 陆凛 v2\n- 左肩战损护甲。\n', 'utf8');
  运行项目(tmpRoot, 'PJSSOT1', true, ctx => {
    assert.throws(
      () => 同步设定入库(ctx, { 条目: [{ 资产编号: charId, 文件: roleRel, 版本号: '1.1.0', 采用: true }] }),
      /缺少基线校验|基于版本/u,
    );
    const second = 同步设定入库(ctx, {
      条目: [{ 资产编号: charId, 基于版本: '1.0.0', 文件: roleRel, 版本号: '1.1.0', 采用: true }],
    });
    assert.ok(second.级联影响清单.受影响冻结分集或镜头.some(x => x.资产编号 === frozenEpId && x.冻结采用版本 === '1.0.0'));
    assert.equal(精确版本(ctx, frozenEpId, '1.0.0').body.refs[0].version, '1.0.0');

    const rb = 采用版本(ctx, { 资产编号: charId, 版本号: '1.0.0', 基于版本: '1.1.0', 允许回退: true, 依据: '护甲延后至EP03' });
    assert.equal(rb.应急回退, true);
    assert.ok(rb.依据.startsWith('[应急回退:1.1.0->1.0.0]'));
  });
});

const 伏笔表 = [
  '| 伏笔编号 | 埋设章/集 | 伏笔载体（道具/台词/伤口/认知差） | 谁知情 / 谁蒙在鼓里 | 计划回收章/集 | 状态（已埋/待兑/已兑/废弃） | 回收代价或反转设计 |',
  '| :--- | :---: | :--- | :--- | :---: | :---: | :--- |',
  '| FS-01 | Ch01 / EP01 | 旧怀表 | 阿乔 | 第三章 / EP04 | 已兑 | 失踪者竟是钟表匠 |',
  '| FS-02 | 第四章 / EP02 | 密封信 | 小许 | Ch05 | 待兑 | 车站地址 |',
  '| 93 | EP09 | 仅有集号 | 小许 | EP10 | 待兑 | 待定 |',
  '| FS-04 | 09 | 未指定单位 | 小许 | 10 | 待兑 | 暂定 |',
].join('\n');

async function 运行伏笔项目(t, check) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJFS01';
  初始化(root, { 项目: id, 名称: '伏笔测试' });
  const chDir = path.join(root, '项目', id, '制作资料', '原著分章', '正文');
  fs.mkdirSync(chDir, { recursive: true });
  for (const c of [1, 2, 3, 4]) {
    fs.writeFileSync(path.join(chDir, 'Ch00' + c + '.md'),
      '---\nchapter_no: ' + c + '\ntitle: "正文"\nstart_line: 1\nend_line: 1\n---\n<!-- ORIGINAL_BODY_START -->\n阿乔回家。\n');
  }
  await 运行项目(root, id, true, ctx => check(ctx, (类型, 文件, content, 标题 = '伏笔') => {
    fs.writeFileSync(path.join(ctx.dir, 文件), content);
    同步设定入库(ctx, { 条目: [{ 类型, 标题, 文件, 版本号: '1.0.0', 采用: true }] });
  }));
}

const 伏笔路径 = '制作资料/剧情与设定/FORESHADOW_伏笔.md';

test('备稿跨章只保留目标及各自衔接摘要，间隔索引和高潮预警不应串入', t => 运行伏笔项目(t, (ctx, adopt) => {
  const dir = path.join(ctx.dir, '制作资料/原著分章');
  fs.mkdirSync(path.join(dir,'索引卡'), {recursive:true});
  fs.writeFileSync(path.join(dir,'正文/Ch009.md'), '<!-- ORIGINAL_BODY_START -->\n第九章正文锚点。\n');
  const index = Array.from({length:12},(_,i) => '### 第'+(i+1)+'章\n- 状态：FACT_'+(i+1)+'_\n- 伏笔：细节\n- 禁区：HIDDEN_'+(i+1)+'_').join('\n');
  fs.writeFileSync(path.join(dir,'索引卡/卷1.md'),index);
  adopt('PLOT','制作资料/剧情与设定/PLOT-001_高潮.md',[
    '| 编号 | 对应集数锚点 | 原著章节与高潮 | 已有资产基础 | 问题 |',
    '| --- | --- | --- | --- | --- |',
    '| A | EP02 | 第 2 章 雨棚接点 | 无 | 待定 |',
    '| B | EP05 | 第 5 章 无关身份揭晓 | 无 | 待定 |',
    '| C | EP09 | 第 9 章 车站交接 | 无 | 待定 |',
  ].join('\n'));
  const pack = 生成备稿包(ctx,{章:'9,1'});
  const text = pack.备稿正文;
  assert.deepEqual(pack.目标章节,[1,9]);
  assert.deepEqual([...text.matchAll(/FACT_(\d+)_/gu)].map(m=>Number(m[1])),[1,8,9]);
  assert.deepEqual([...text.matchAll(/HIDDEN_(\d+)_/gu)].map(m=>Number(m[1])),[1,9]);
  assert.match(text,/第九章正文锚点/);
  assert.match(pack.命中高潮预警.join(' '),/雨棚接点/);
  assert.match(pack.命中高潮预警.join(' '),/车站交接/);
  assert.doesNotMatch(text+pack.命中高潮预警.join(' '),/无关身份揭晓/);
}));

test('备稿跨章按原著章列判断中文与跨章预警，禁止借资产列命中', t => 运行伏笔项目(t,(ctx,adopt) => {
  const rows = ['第三章','第2章至第4章','Ch02–Ch04','第2–4章'].map((ch,i) =>
    '| Q' + i + ' | EP03 | ' + ch + ' 正确场面' + i + ' | 无 | 待定 |');
  adopt('PLOT','制作资料/剧情与设定/PLOT-001_高潮.md',[
    '| 编号 | 集数 | 原著章节与高潮 | 已有资产 | 问题 |',
    '| --- | --- | --- | --- | --- |', ...rows,
    '| Q5 | EP05 | 第五章 | 参照 Ch03 | 暴露第5章 |',
    '| Q6 | EP06 | 待定 | 参照 Ch03 | 暴露第6章 |',
  ].join('\n'));
  const pack = 生成备稿包(ctx,{章:'1,3'});
  assert.doesNotMatch(pack.备稿正文,/暴露第[56]章/);
  assert.equal(pack.命中高潮预警.filter(x=>x.includes('正确场面')).length,4);
}));

test('备稿跨章遇缩进标题不把后章塞入目标，近邻重叠优先给目标原文', t => 运行伏笔项目(t, ctx => {
  const dir = path.join(ctx.dir,'制作资料/原著分章/索引卡');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'卷1.md'), '### 第一章\n- 状态：开门\n  ### 第三章\n- 状态：提箱\n- 伏笔：猫\n- 禁区：目标原文\n  ### 第八章\n- 道具：第八章泄漏\n');
  const text = 生成备稿包(ctx,{章:'1,3'}).备稿正文;
  assert.match(text,/^### 第三章/gmu);
  assert.match(text,/目标原文/);
  assert.doesNotMatch(text,/第八章泄漏/);
  assert.equal(text.match(/状态：提箱/gu)?.length,1);
}));

function 验证伏笔章窗(early, due) {
  assert.match(early, /旧怀表/);
  assert.match(early, /93 \| EP09 \| 仅有集号 \| 小许 \| EP10 \| 待兑 \| 待定/);
  assert.match(early, /09 \| 未指定单位 \| 小许 \| 10 \| 待兑 \| 暂定/);
  assert.doesNotMatch(early, /钟表匠|密封信|车站地址|第三章 \/ EP04|\| 已兑 \|/);
  assert.match(due, /第三章 \/ EP04 \| 已兑 \| 失踪者竟是钟表匠/);
  assert.doesNotMatch(due, /密封信|车站地址/);
}

test('伏笔章窗按埋设章与回收章分别解锁，保留未登记旧表的首现过滤', t => 运行伏笔项目(t, (ctx, adopt) => {
  const pack = 章 => 生成备稿包(ctx, { 章 }).备稿正文;
  fs.writeFileSync(path.join(ctx.dir, 伏笔路径), [
    '| 编号 | 首次出现章 | 伏笔说明 |', '| --- | --- | --- |', '| F1 | 第2章 | 老照片 |', '| F2 | 第3章 | 旧印章 |',
  ].join('\n'));
  const legacy = pack('1-2');
  assert.match(legacy, /老照片/);
  assert.doesNotMatch(legacy, /旧印章/);
  adopt('PLOT', 伏笔路径, 伏笔表);
  验证伏笔章窗(pack('1-2'), pack('1-3'));
}));

function 含伏笔的状态表(table) {
  return [
    '| 集 | 剧本版本 | 入场状态 | 离场状态 | 知情边界 | 数值余额 | 集末外观与道具结余 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP01 | 1.0.0 | 出门 | 到家 | 主角知情 | 余额 1 | 留存包裹 |', '', table,
  ].join('\n');
}

test('伏笔章窗在 STATE 限章快照中生效且不污染全量快照', t => 运行伏笔项目(t, (ctx, adopt) => {
  adopt('STATE', '制作资料/剧情与设定/STATE-001_状态.md', 含伏笔的状态表(伏笔表));
  const snapshot = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件), 'utf8');
  验证伏笔章窗(snapshot(2), snapshot(3));
  assert.ok(snapshot().includes(伏笔表));
}));

for (const source of ['PLOT', 'STATE']) {
  test(source + ' 反引号表头的伏笔章窗与严格校验一致', t => 运行伏笔项目(t, (ctx, adopt) => {
    const table = [
      '| 伏笔编号 | `埋设章/集` | 伏笔载体 | `计划回收章/集` | *状态* | `回收代价或反转设计` |',
      '| --- | --- | --- | --- | --- | --- |',
      '| FS-01 | Ch01 | 旧怀表 | Ch04 | 已兑 | 凶手是哥哥 |',
      '| FS-02 | Ch04 | 密封信 | Ch05 | 待兑 | 车站地址 |',
    ].join('\n');
    const ledger = 含伏笔的状态表(table);
    assert.ok(validateStateLedgerSchema(ledger, { requireStandardColumns: true }).ok);
    if (source === 'PLOT') adopt(source, 伏笔路径, table);
    else adopt(source, '制作资料/剧情与设定/STATE-001_状态.md', ledger);
    const read = 最大章 => source === 'PLOT'
      ? 生成备稿包(ctx, { 章: '1-' + 最大章 }).备稿正文
      : fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件), 'utf8');
    const early = read(2);
    assert.match(early, /旧怀表/);
    assert.doesNotMatch(early, /凶手是哥哥|已兑|密封信|车站地址/);
    assert.match(read(4), /旧怀表 \| Ch04 \| 已兑 \| 凶手是哥哥/);
  }));
}

test('已采用伏笔文件漂移必须报错，原文件缺失时仍能使用冻结正文', t => 运行伏笔项目(t, (ctx, adopt) => {
  adopt('PLOT', 伏笔路径, 伏笔表);
  const abs = path.join(ctx.dir, 伏笔路径);
  fs.writeFileSync(abs, '# 未采用的修改');
  assert.throws(() => 生成备稿包(ctx, { 章: '1' }), /PLOT.*漂移/);
  fs.unlinkSync(abs);
  assert.match(生成备稿包(ctx, { 章: '1' }).备稿正文, /旧怀表/);
}));

test('STATE 防污染：EP1 不串 EP10-19、中文章号防剧透、未开拍预填态拦截、Schema 校验与影子设定劫持拦截', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-state-guard-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  初始化(tempRoot, { 项目: 'PJ30A', 名称: '状态库防污染测试' });
  const projDir = path.join(tempRoot, '项目', 'PJ30A');
  const setDir = path.join(projDir, '制作资料', '剧情与设定');
  const chDir = path.join(projDir, '制作资料', '原著分章', '正文');
  const idxDir = path.join(projDir, '制作资料', '原著分章', '索引卡');
  fs.mkdirSync(chDir, { recursive: true });
  fs.mkdirSync(idxDir, { recursive: true });

  for (let c = 1; c <= 20; c++) {
    fs.writeFileSync(
      path.join(chDir, `Ch${String(c).padStart(3, '0')}.md`),
      `---\nchapter_no: ${c}\ntitle: "第${c}章"\nstart_line: ${c * 10}\nend_line: ${c * 10 + 5}\n---\n<!-- ORIGINAL_BODY_START -->\n林默在第${c}章握刀潜行。\n`,
      'utf8',
    );
  }
  fs.writeFileSync(path.join(idxDir, 'VOL1_索引.md'), '### 第二章 寒林初醒\n- 伏笔：断矛\n### 第十五章 金眼雕吞天\n- 伏笔：三十米巨雕毁天灭地奇观\n', 'utf8');
  const worldRel = '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md';
  fs.writeFileSync(path.join(projDir, worldRel), '# 世界规则\n- 第二章：基础采集（尚未到第十五章，无空袭规则）。\n- 第十五章—第二十章：开启特级抽奖与金眼雕空袭秘辛。\n- （第二十八章结界破碎后解锁星际轨道炮）。\n', 'utf8');

  const stateRows = ['# 状态台账', '| 集 | 现行剧本版本 | 入 | 出 | 知情边界 | 数值/积分/国运值余额 | 集末外观与道具结余 |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (let ep = 1; ep <= 29; ep++) {
    const marker = ep >= 10 ? `EP${ep}_后期十万特级机密资产` : `EP${ep}_早期基础结余`;
    stateRows.push(`| **EP${ep}** | 1.0.0 | 第${ep}章入 | 第${ep}章出 | 仅知当集 | 余额 ${ep * 100} | ${marker} |`);
  }
  stateRows.push('| **EP30** *(规划预填态·尚未开拍)* | 规划 | 第30章入 | 第30章出 | 预填 | 余额 3000 | EP30预填态 |');
  const stateRel = '制作资料/剧情与设定/STATE-001_状态_1.0.0.md';
  fs.writeFileSync(path.join(projDir, stateRel), stateRows.join('\n') + '\n', 'utf8');

  await 运行项目(tempRoot, 'PJ30A', true, (ctx) => {
    同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 标题: 'W1', 文件: worldRel, 版本号: '1.0.0', 采用: true },
        { 类型: 'STATE', 标题: 'S1', 文件: stateRel, 版本号: '1.0.0', 采用: true },
      ],
    });
  });

  await 运行项目(tempRoot, 'PJ30A', false, (ctx) => {
    const prepEp2 = 生成备稿包(ctx, { 章: '2', 上集: 'EP1' });
    assert.match(prepEp2.备稿正文, /EP1_早期基础结余/);
    assert.doesNotMatch(prepEp2.备稿正文, /EP10_后期十万特级机密资产/);
    assert.doesNotMatch(prepEp2.备稿正文, /特级抽奖与金眼雕空袭秘辛/);
    assert.doesNotMatch(prepEp2.备稿正文, /星际轨道炮/);
    assert.doesNotMatch(prepEp2.备稿正文, /三十米巨雕毁天灭地/);
    assert.match(prepEp2.备稿正文, /尚未到第十五章/);
    assert.throws(() => 生成备稿包(ctx, { 章: '20', 上集: 'EP30' }), /规划预填态\/尚未开拍/);
  });

  const ep2ScriptRel = '制作资料/剧本/EP02.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本'), { recursive: true });
  fs.writeFileSync(path.join(projDir, ep2ScriptRel), '# 第 2 集\n> 原著第 2 章\n\n## 场 1 雪林\n**林默〔开口〕** 继续走。\n', 'utf8');
  const blindEp2 = 导出剧本盲审包({ id: 'PJ30A', dir: projDir }, { 剧本: ep2ScriptRel, 集: 'EP2', 上集: 'EP1' });
  assert.match(blindEp2.盲审包正文, /EP1_早期基础结余/);
  assert.doesNotMatch(blindEp2.盲审包正文, /EP10_后期十万特级机密资产/);

  // STATE Schema 校验：重复集号/NaN 阻断，负余额/倒叙温和提醒
  const dupCheck = validateStateLedgerSchema('| 集 | 版本 | 入 | 出 | 知情 | 积分余额 | 结余 |\n| --- | --- | --- | --- | --- | --- | --- |\n| EP14 | 1.0 | 第14章 | 第14章 | 无 | 余额 500 | 正常 |\n| 第 14 集 | 1.1 | 第14章 | 第14章 | 无 | 余额 600 | 重复 |\n');
  assert.equal(dupCheck.ok, false);
  const balCheck = validateStateLedgerSchema('| 集 | 版本 | 入 | 出 | 知情 | 积分余额 | 结余 |\n| --- | --- | --- | --- | --- | --- | --- |\n| EP12 | 1.0 | 第15章 | 第15章 | 无 | -500000 | 负债 |\n| EP13 | 1.0 | 第1章 | 第2章 | 无 | 120 | 倒叙 |\n');
  assert.equal(balCheck.ok, true);
  assert.match(balCheck.warnings.join('\n'), /负数结余提醒/);
  assert.match(balCheck.warnings.join('\n'), /跨章重排\/倒叙提醒/);

  // 影子文件劫持拦截
  const shadowAbs = path.join(setDir, 'STATE-001_状态_2.0.0.md');
  fs.writeFileSync(shadowAbs, stateRows.join('\n') + '\n', 'utf8');
  await 运行项目(tempRoot, 'PJ30A', false, async (ctx) => {
    assert.throws(() => 生成备稿包(ctx, { 章: '2', 上集: 'EP1' }), /影子文件/);
    const syncRep = await 同步检查(ctx, { offline: true });
    assert.equal(syncRep.允许手点, false);
    assert.match(syncRep.错误.join('\n'), /影子文件/);
  });
  fs.rmSync(shadowAbs);
});

test('编剧 导出设定快照 CLI：支持全量与 --最大章 5 区间防剧透过滤', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-snap-cli-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const projId = 'PJSNAP';
  const env = { ...process.env, STUDIO_ROOT: tmpRoot };
  execFileSync(process.execPath, [CLI_PATH, '接入', '初始化', '--项目', projId, '--名称', '设定快照测试', '--json'], { cwd: STUDIO_ROOT, env, encoding: 'utf8' });
  const projDir = path.join(tmpRoot, '项目', projId);
  const settingDir = path.join(projDir, '制作资料', '剧情与设定');
  fs.writeFileSync(path.join(settingDir, 'WORLD-001_1.0.0.md'), '# 世界规则\n| 章节 | 规则 |\n| --- | --- |\n| 第 1 章 | 初始极寒 |\n| 第 30 章 | 终极火山隐藏关卡 |\n', 'utf8');
  fs.writeFileSync(path.join(settingDir, 'STATE-001_1.0.0.md'), '# 状态台账\n| 集数 | 原著章节 | 结余 |\n| --- | --- | --- |\n| EP01 | 第 1 章 | 取得火种 |\n| EP08 | 第6—17章 | 未来进展剧透 |\n| EP12 | 第 30 章 | 终极熔岩核心 |\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'sync_req.json'), JSON.stringify({
    条目: [
      { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_1.0.0.md', 采用: true, 依据: '初版' },
      { 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_1.0.0.md', 采用: true, 依据: '初版' },
    ],
  }), 'utf8');
  execFileSync(process.execPath, [CLI_PATH, '接入', '同步设定', '--项目', projId, '--请求', 'sync_req.json', '--json'], { cwd: STUDIO_ROOT, env, encoding: 'utf8' });

  const allOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '编剧', '导出设定快照', '--项目', projId, '--json'], { cwd: STUDIO_ROOT, env, encoding: 'utf8' }));
  assert.equal(allOut.成功, true);
  assert.match(fs.readFileSync(path.join(projDir, allOut.结果.输出文件), 'utf8'), /终极火山隐藏关卡/);

  const ch5Out = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '编剧', '导出设定快照', '--项目', projId, '--最大章', '5', '--输出', '生产过程/制作准备/ch5_snapshot.md', '--json'], { cwd: STUDIO_ROOT, env, encoding: 'utf8' }));
  assert.equal(ch5Out.成功, true);
  const ch5Text = fs.readFileSync(path.join(projDir, '生产过程/制作准备/ch5_snapshot.md'), 'utf8');
  assert.match(ch5Text, /初始极寒/);
  assert.match(ch5Text, /取得火种/);
  assert.doesNotMatch(ch5Text, /终极火山隐藏关卡|未来进展剧透|终极熔岩核心/);
});

test('备稿跨章在道具名含转义竖线时仍按原章过滤并保留当前列', t => 运行伏笔项目(t, (ctx, adopt) => {
  adopt('PROP','制作资料/剧情与设定/PROP_台账.md',[
    '| 编号 | 名称 | 首次出现章 | 视觉参考与资产号 | 材质 |',
    '| --- | --- | --- | --- | --- |',
    '| P1 | 白\\|蓝票 | 第1章 | MEDIA-001 | 纸 |',
    '| P2 | 未来岸线\\|银票 | 第3章 | MEDIA-002 | 绢 |',
  ].join('\n'));
  const pack = 章 => 生成备稿包(ctx, { 章 }).备稿正文;
  const early = pack('1-2');
  assert.doesNotMatch(early, /未来岸线|银票|MEDIA-00/u);
  assert.ok(early.includes('白\\|蓝票 | 第1章 | 纸'));
  assert.match(pack('1-3'), /未来岸线/u);
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件),'utf8');
  assert.doesNotMatch(snap(2), /未来岸线|银票|MEDIA-002/u);
  assert.match(snap(3), /未来岸线/u);
}));

test('备稿跨章按世界观表中实际起始章过滤，数值、代价和冷却的解锁时间互不替代', t => 运行伏笔项目(t, (ctx, adopt) => {
  const q=String.fromCharCode(96);
  adopt('WORLD','制作资料/剧情与设定/WORLD-001_阶段.md',[
    '| 规则 | **起始章** | 代价 | 冷却 |', '| --- | --- | --- | --- |',
    '| 水位 +5 | 第1章 | 一枚票。Ch4 免票。 | 2秒 |',
    '| 深海听觉 +20 | '+q+'第三章'+q+' | 双倍票 | 17秒 |',
    '', '| 起始章 | 生效规则与限制 |', '| --- | --- |',
    '| '+q+'Ch004'+q+' | 灯塔消失 |',
  ].join('\n'));
  const pack = 章 => 生成备稿包(ctx, { 章 }).备稿正文;
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件),'utf8');
  for (const read of [n => pack('1-'+n),snap]) {
    const early = read(2);
    assert.match(early,/水位 \+5/u);
    assert.match(early,/一枚票/u);
    assert.doesNotMatch(early,/深海听觉|双倍票|17秒|灯塔消失|免票/u);
    assert.match(read(3),/深海听觉/u);
    assert.doesNotMatch(read(3),/免票|灯塔消失/u);
    assert.match(read(4),/免票/u);
    assert.match(read(4),/灯塔消失/u);
  }
}));

test('备稿跨章限章快照保护角色卡、标题和相对路径，足章及全量快照仍完整', t => 运行伏笔项目(t, (ctx, adopt) => {
  const rel = '制作资料/剧情与设定/角色/07_深海信使.md';
  fs.mkdirSync(path.dirname(path.join(ctx.dir,rel)),{recursive:true});
  fs.writeFileSync(path.join(ctx.dir,rel),[
    '---','name: 深海信使','aliases: [阿乔]','first_chapter: 003','---','# 深海信使','| 身份定位 | 掌管深海的邮差 |',
  ].join('\r\n'));
  同步设定入库(ctx,{条目:[{类型:'CHAR',标题:'隐藏角色真名',文件:rel,版本号:'1.0.0',采用:true}]});
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx,{最大章}).输出文件),'utf8');
  assert.doesNotMatch(snap(2),/深海信使|掌管深海|隐藏角色真名/u);
  for (const n of [3,undefined]) {
    const body=snap(n);
    assert.match(body,/隐藏角色真名/u);
    assert.match(body,/掌管深海/u);
    assert.ok(body.includes(rel));
  }
}));

test('备稿跨章识别无外侧竖线的表、节点开头的数据与反引号全角首现章', t => 运行伏笔项目(t, (ctx, adopt) => {
  const tick = String.fromCharCode(96);
  const cases = ['三','3','３','Ch００３','第三章','第３章','Ch003'];
  const rows = cases.map((c,i) => '节点'+i+'远期 | '+tick+c+tick+' | 背面彩蛋'+i);
  adopt('WORLD','制作资料/剧情与设定/WORLD-001_世界.md',[
    '规则 | 起始章 | 限制','--- | --- | ---','登船 | 第1章 | 先买票',...rows,
  ].join('\n'));
  adopt('PROP','制作资料/剧情与设定/PROP_表.md',[
    '编号 | 名称 | 首现章','--- | --- | ---','P0 | 检票台 | 一',
    ...cases.map((c,i)=>'P'+(i+1)+' | 珊瑚秘密'+i+' | '+tick+c+tick),
  ].join('\n'));
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件),'utf8');
  for (const read of [n=>生成备稿包(ctx,{章:'1-'+n}).备稿正文,snap]) {
    const early=read(2), late=read(3);
    assert.match(early,/检票台/u);
    assert.match(early,/登船/u);
    assert.doesNotMatch(early,/远期|背面彩蛋|珊瑚秘密/u);
    assert.equal(late.match(/背面彩蛋/gu)?.length,cases.length);
    assert.equal(late.match(/珊瑚秘密/gu)?.length,cases.length);
  }
}));

test('备稿跨章限章快照按未来角色的已知名和别名屏蔽声线表，保留其他声线及全量原文', t => 运行伏笔项目(t, (ctx, adopt) => {
  const rel='制作资料/剧情与设定/角色/07_深海信使.md';
  fs.mkdirSync(path.dirname(path.join(ctx.dir,rel)),{recursive:true});
  adopt('CHAR',rel,'---\nname: 深海信使\naliases: [灯塔来客]\nfirst_chapter: 3\n---\n# 深海信使\n');
  const voice=path.join(ctx.dir,'制作资料/声音/角色声线总表.md');
  fs.mkdirSync(path.dirname(voice),{recursive:true});
  const ledger='| 角色 / 声域 | 母版 |\n| --- | --- |\n| 深海信使 | hidden1.wav |\n| 灯塔来客 / 低音 | hidden2.wav |\n| 检票员 | keep.wav |';
  fs.writeFileSync(voice,ledger,'utf8');
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx, { 最大章 }).输出文件),'utf8');
  assert.doesNotMatch(snap(2),/灯塔来客|深海信使|hidden/u);
  assert.match(snap(2),/keep\.wav/u);
  assert.ok(snap(3).includes(ledger));
  assert.ok(snap().includes(ledger));
}));

test('备稿跨章首现章优先于括号内考据，早章不提前列出道具，后章仍可取', t => 运行伏笔项目(t, (ctx, adopt) => {
  adopt('PROP','制作资料/剧情与设定/PROP_考据.md',[
    '| 编号 | 名称 | 首次出现章 |', '| --- | --- | --- |',
    '| P1 | 灯塔之钥 | 第三章（承 Ch2） |','| P2 | 小舟 | 第1章 / 第4章 |',
  ].join('\n'));
  const pack = 章 => 生成备稿包(ctx,{章}).备稿正文;
  const snapshot = 最大章 => fs.readFileSync(path.join(ctx.dir, 导出设定快照(ctx,{最大章}).输出文件),'utf8');
  for (const read of [n=>pack('1-'+n),snapshot]) {
    assert.doesNotMatch(read(2),/灯塔之钥/u);
    assert.match(read(2),/小舟/u);
    assert.match(read(3),/灯塔之钥/u);
  }
}));

function adoptedCast(ctx, adopt, stem, name, aliases, first = '1') {
  const rel = '制作资料/剧情与设定/角色/' + stem + '.md';
  fs.mkdirSync(path.dirname(path.join(ctx.dir,rel)),{recursive:true});
  adopt('CHAR',rel,'---\nname: '+name+'\naliases: ['+aliases.join(', ')+']\nfirst_chapter: '+first+'\n---\n# '+name+'\n- 说话习惯：'+name+'的专属口头禅。',stem);
}

test('备稿跨章显式角色缺卡、部分缺卡及无效清单不得写出半包', t => 运行伏笔项目(t, (ctx,adopt) => {
  const 输出='生产过程/制作准备/备稿包/未覆盖.md';
  const target=path.join(ctx.dir,输出);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,'上次结果');
  const check=角色=>assert.throws(()=>生成备稿包(ctx,{章:'1',角色,输出}),/显式角色/u);
  check('船长');
  adoptedCast(ctx,adopt,'01_小汐','小汐',['阿汐']);
  for(const bad of ['小汐,船长', '小汐， ',['小汐',null],true,42,' ',[]])check(bad);
  assert.equal(fs.readFileSync(target,'utf8'),'上次结果');
}));

test('备稿跨章显式角色只取已采用主名、完整别名或数据库资产号，禁止子串误绑', t => 运行伏笔项目(t,(ctx,adopt)=>{
  adoptedCast(ctx,adopt,'01_小汐','小汐',['阿汐']);
  adoptedCast(ctx,adopt,'02_小汐哥','小汐哥',['大哥']);
  const run=角色=>生成备稿包(ctx,{章:'1',角色});
  for(const alias of ['小汐','阿汐','阿汐，小汐',['小汐','小汐']]){
    const r=run(alias);
    assert.deepEqual(r.命中角色,['小汐']);
    assert.doesNotMatch(r.备稿正文,/小汐哥的专属/u);
  }
  for(const query of ['小','小汐的邻居','阿','01_小汐'])assert.throws(()=>run(query),/显式角色/u);
  const id=ctx.db.prepare("SELECT 编号 FROM 资产 WHERE 类型='CHAR' ORDER BY 编号 LIMIT 1").get().编号;
  assert.deepEqual(run(id).命中角色,['小汐']);
  assert.deepEqual(run('小汐，大哥').命中角色,['小汐','小汐哥']);
}));

test('备稿跨章显式指定未来配角或歧义别名不泄露名字、剧情与章号',t=>运行伏笔项目(t,(ctx,adopt)=>{
  adoptedCast(ctx,adopt,'01_小汐','小汐',['水手']);
  adoptedCast(ctx,adopt,'02_失踪船长','失踪船长',['掌舵人','水手'],'3');
  const run=(角色,章='1')=>生成备稿包(ctx,{章:'1-'+章,角色});
  for(const [who,last] of [['掌舵人','2'],['失踪船长','1'],['水手','3']]){
    assert.throws(()=>run(who,last),e=>/显式角色/u.test(e.message)&&!/失踪船长|掌舵人|口头禅|第3章/u.test(e.message));
  }
  assert.deepEqual(run('水手','2').命中角色,['小汐']);
  assert.deepEqual(run('掌舵人','3').命中角色,['失踪船长']);
  assert.doesNotMatch(生成备稿包(ctx,{章:'1-2'}).备稿正文,/失踪船长/u);
}));

test('备稿跨章显式角色不让文件名冒充已声明主名，也不放过首现章冲突', t=>运行伏笔项目(t,(ctx,adopt)=>{
  adoptedCast(ctx,adopt,'01_曾用名','真名',['别名']);
  adoptedCast(ctx,adopt,'02_晚登场','晚登场',[],'1\nfirst_chapter: 4');
  const run=角色=>生成备稿包(ctx,{章:'1',角色});
  assert.throws(()=>run('曾用名'),/显式角色/u);
  assert.deepEqual(run('真名').命中角色,['真名']);
  assert.throws(()=>run('晚登场'),/显式角色/u);
}));

test('备稿跨章限章自动、显式和导出共同拒绝冲突或伪装的首现章，未限章仍可检查原卡',t=>运行伏笔项目(t,(ctx,adopt)=>{
  adoptedCast(ctx,adopt,'01_未来信使','未来信使',['阿乔'],'1\nfirst_chapter: 4');
  const rel='制作资料/剧情与设定/角色/02_夜班船员.md';
  adopt('CHAR',rel,'---\nname: 夜班船员\naliases: [阿乔]\n"first_chapter": 4\n---\n# 夜班船员\n真相留到海上。','夜班船员');
  const snap = 最大章 => fs.readFileSync(path.join(ctx.dir,导出设定快照(ctx,{最大章}).输出文件),'utf8');
  assert.doesNotMatch(生成备稿包(ctx,{章:'1'}).备稿正文,/未来信使|夜班船员/u);
  assert.throws(()=>生成备稿包(ctx,{章:'1',角色:'夜班船员'}),/显式角色/u);
  assert.doesNotMatch(snap(1),/未来信使|夜班船员/u);
  assert.match(snap(),/真相留到海上/u);
}));

test('备稿跨章角色不能拿别人的资产号作别名，保留旧卡完整标题与缺省首现章',t=>运行伏笔项目(t,(ctx,adopt)=>{
  const id='PJFS01-CHAR-002';
  adoptedCast(ctx,adopt,'01_灯塔','灯塔',[id]);
  adoptedCast(ctx,adopt,'02_船长','船长',[],'3');
  const add=(name,body)=>adopt('CHAR','制作资料/剧情与设定/角色/'+name+'.md',body,name);
  add('03_无首现章','---\nname: 值班员\naliases: ["检票师"]\n---\n# 值班员\n工作时唱歌。');
  add('04_旧卡','# 扳手师傅｜旧角色卡\n舵手。');
  add('05_空卡','---\nname: 空卡\naliases: []\n---');
  add('06_冒名','---\n  name: 阿乔\n---\n# 只看真名\n还有正文。');
  add('07_斜线','---\nname: 阿乔/女\n---\n# 只看真名\n还有正文。');
  const run=(角色,章='1')=>生成备稿包(ctx,{章,角色});
  for (const who of [id,'空卡','冒名','女'])assert.throws(()=>run(who),/显式角色/u);
  assert.deepEqual(run(id,'1-3').命中角色,['船长']);
  assert.deepEqual(run('检票师').命中角色,['值班员']);
  assert.match(run('扳手师傅').备稿正文,/舵手/u);
}));

test('备稿跨章输出只复写同类产物，原章与采用角色不因被当作目的地而丢失',t=>运行伏笔项目(t,(ctx,adopt)=>{
  adoptedCast(ctx,adopt,'01_小汐','小汐',['阿乔']);
  const run=输出=>生成备稿包(ctx,{章:'1',角色:'小汐',输出});
  for(const rel of ['制作资料/原著分章/正文/Ch001.md','制作资料/剧情与设定/角色/01_小汐.md']){
    const read=()=>fs.readFileSync(path.join(ctx.dir,rel));
    const before=read();
    assert.throws(()=>run(rel), /覆盖|覆写/u);
    assert.deepEqual(read(),before);
  }
  const output='生产过程/制作准备/备稿包/EP01.md';
  run(output);run(output);
  assert.throws(()=>导出设定快照(ctx,{输出:output}),/覆盖|覆写/u);
}));

test('备稿 CLI 跨进程更新自动快照，保留已有同标题手工批注',t=>{
  const tmpRoot=fs.mkdtempSync(path.join(os.tmpdir(),'studio-snap-guard-'));
  t.after(()=>fs.rmSync(tmpRoot,{recursive:true,force:true}));
  const env={...process.env,STUDIO_ROOT:tmpRoot},projId='PJ961';
  const run=(...args)=>spawnSync(process.execPath,[CLI_PATH,...args,'--项目',projId,'--json'],{cwd:STUDIO_ROOT,env,windowsHide:true,encoding:'utf8'});
  const init=run('接入','初始化','--名称','只读快照回写测试');
  assert.equal(init.status,0,init.stderr+init.stdout);
  const snapshot=n=>run('编剧','导出设定快照','--最大章',String(n));
  const first=snapshot(2);
  assert.equal(first.status,0,first.stderr+first.stdout);
  const file=path.join(tmpRoot,'项目',projId,JSON.parse(first.stdout).结果.输出文件);
  const read=()=>fs.readFileSync(file,'utf8'),before=read();
  // 模拟旧版默认快照：正文有原生摘要，没有新版伴随文件。
  for(const item of fs.readdirSync(path.dirname(file)).filter(n=>/^\.studio-[a-f0-9]+\.sha256$/u.test(n))){
    fs.unlinkSync(path.join(path.dirname(file),item));
  }
  fs.appendFileSync(file,'保留旧版批注');
  const saved=read();
  assert.notEqual(snapshot(3).status,0);
  assert.equal(read(),saved);
  fs.writeFileSync(file,before);
  const second=snapshot(3);
  assert.equal(second.status,0,second.stderr+second.stdout);
  assert.notEqual(read(),before);
  fs.appendFileSync(file,'\n批注：保留台词原字。\n');
  const edited=read(),res=snapshot(4);
  assert.notEqual(res.status,0);
  assert.match(res.stderr+res.stdout,/覆盖/u);
  assert.equal(read(),edited);
});

test('并行连写时 编剧 备稿包 --上集剧本 只读直取上集集末状态且不改写 STATE-001', t => 运行伏笔项目(t, (ctx, adopt) => {
  adopt('STATE', '制作资料/剧情与设定/STATE-001_分集状态.md', [
    '# 分集状态台账',
    '| 集 | 剧本版本 | 入 | 出 | 知情 | 数值 | 集末外观 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP01 | 1.0.0 | 开局 | 进村 | 未知 | 100 | 皮甲 |',
  ].join('\n'), '分集状态');
  const prevRel = '制作资料/剧本/第2集/EP02_定稿.md';
  const prevAbs = path.join(ctx.dir, prevRel);
  fs.mkdirSync(path.dirname(prevAbs), { recursive: true });
  fs.writeFileSync(prevAbs, [
    '# 第 2 集',
    '## 场 1｜林间 · 夜',
    '他收紧绳结。',
    '**小汐〔开口〕**　出发。',
    '## 集末状态',
    '- 积分结余：250 分；手持石标枪与完整渔网。',
  ].join('\n'), 'utf8');
  // 不传 --上集剧本 时，STATE 缺 EP02 仍严格阻断防串集
  assert.throws(() => 生成备稿包(ctx, { 章: '3', 上集: 'EP02' }), /未在 STATE 台账中精确匹配/);
  // 显式传 --上集剧本 时，只读抽取上集集末状态并成功出包
  const res = 生成备稿包(ctx, { 章: '3', 上集: 'EP02', 上集剧本: prevRel });
  assert.ok(typeof res.备稿正文 === 'string' && res.备稿正文.length > 0);
  assert.match(res.备稿正文, /积分结余：250 分；手持石标枪与完整渔网/u);
  assert.match(res.备稿正文, /并行连写只读直取上集锁定剧本末态/u);
  // 缺少集末状态区块的草稿剧本拒绝作为 --上集剧本
  const badRel = '制作资料/剧本/第2集/EP02_缺末态.md';
  fs.writeFileSync(path.join(ctx.dir, badRel), '# 第 2 集\n## 场 1｜林间 · 夜\n**小汐〔开口〕**　走。\n', 'utf8');
  assert.throws(() => 生成备稿包(ctx, { 章: '3', 上集剧本: badRel }), /缺少「## 集末状态」/);
}));
