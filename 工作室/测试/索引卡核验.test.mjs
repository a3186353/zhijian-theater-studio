import assert from 'node:assert/strict';
import test from 'node:test';
import { auditChapterIndex } from '../源码/索引卡核验.mjs';

const chapters = [
  { chapter: 1, startLine: 4, lines: ['第一章', '她说：“等等，', '还没开船。”'] },
  { chapter: 2, startLine: 7, lines: ['第二章', '他说：“已经开船。”'] },
];
const markdown = [
  '# PJ901｜卷一（Ch001–Ch002）',
  '### 第１章 归来（L4–L6）',
  '- **核心事件**：她喊“等等！等等！等等！”船停了。',
  '- **原著必保金句与亮点反应**：『等等，还没开船。』(L5–L6)',
  '- **伏笔埋设与跨章回收**：蓝鲸（后见 Ch002）',
  '  ### 第二章　离开 (L7-8)',
  '- 核心事件：船开了。',
  '- 金句：“已经开船。”（L8）',
  '- 伏笔：承第一章',
].join('\r\n');
const run = (body, opts = {}) => auditChapterIndex({ markdown: body, chapters, totalChapters: 2, ...opts });
const check = (from, to) => run(markdown.replace(from, to));

test('逐章索引核卷范围、中文与全角章号、跨行原话及尾卷豁免', () => {
  const r = run(markdown, { currentChapter: 1 });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.metrics.verifiedQuotes, 2);
  assert.match(check('Ch002）', 'Ch003）').errors.join(), /卷/u);
  assert.match(check('L4–L6', 'L3–L6').errors.join(), /行号/u);
  assert.match(check('第二章', '第1章').errors.join(), /重复/u);
  assert.match(check('L4–L6', 'L6–L4').errors.join(), /行号/u);
});

test('逐章索引不在别章或别行找替代，拒绝改词和越界，诊断不回显原话', () => {
  for (const [a, b] of [['L5–L6', 'L5'], ['还没开船', '已经开船'], ['L8', 'L7'], ['L8', 'L9'], ['L8', 'L6']]) {
    const r = check(a, b);
    assert.match(r.errors.join(), /摘录/u);
    assert.doesNotMatch(JSON.stringify(r), /开船|等等/u);
  }
  const several = check('“已经开船。”（L8）', '“他说”(L8)、已改写(L8)');
  assert.match(several.errors.join(), /摘录/u);
  assert.match(check('（L8）', '').warnings.join(), /行号/u);
});

test('逐章索引区分承前、后见、未来未知与明确越界，保留未提供的正文待核', () => {
  assert.match(check('承第一章', '承 Ch002').errors.join(), /承/u);
  assert.match(check('后见 Ch002', '后见第1章').errors.join(), /后见/u);
  assert.match(check('后见 Ch002', '后见：Ch１').errors.join(), /后见/u);
  assert.match(check('后见 Ch002', '后见 Ch3').errors.join(), /越界/u);
  const r = run(markdown.replace('后见 Ch002', '后见 Ch3'), { chapters: undefined, currentChapter: 1, totalChapters: undefined });
  assert.deepEqual(r.errors, []);
  assert.equal(r.metrics.verifiedQuotes, 0);
  assert.match(r.warnings.join(), /正文/u);
  assert.match(r.warnings.join(), /Ch3/u);
  assert.match(r.warnings.join(), /超前/u);
  assert.match(check('后见 Ch002', '后见 ChX').warnings.join(), /章号/u);
  for (let n = 1; n <= 16; n++) for (let to = 1; to <= 16; to++) {
    const direction = n % 2 ? '承' : '后见';
    const body = '### 第' + n + '章（L1–L1）\n- 核心事件：发车。\n- 金句：「继续走。」(L1)\n- 伏笔：' + direction + ' Ch' + to;
    const source = [{ chapter: n, startLine: 1, lines: ['然后说：“继续走。”'] }];
    const r = run(body, { chapters: source, totalChapters: 16 });
    assert.equal(r.metrics.references, 1);
    assert.equal(r.metrics.verifiedQuotes, 1);
    assert.equal(r.errors.length, Number(direction === '承' ? to >= n : to <= n));
    assert.doesNotMatch(JSON.stringify(r), /继续走/u);
  }
});

test('逐章索引在旧卡只提示证据缺失，摘要忽略引文内断句，不接收重号损坏元信息', () => {
  assert.match(check('船开了。', '停了。等人。又开了。').warnings.join(), /核心事件/u);
  const old = run('### 第1章 起步\n- 核心事件：渡口见。');
  assert.deepEqual(old.errors, []);
  assert.match(old.warnings.join(), /行号/u);
  for (const bad of [null, [chapters[0],chapters[0]], [{chapter:1,startLine:4,lines:['秘密',null]}]]) {
    const r = run(markdown, { chapters: bad });
    assert.ok(r.errors.length);
    assert.doesNotMatch(JSON.stringify(r), /秘密/u);
  }
  assert.ok(run(' ').errors.length);
});
test('逐章索引忽略示例围栏，保留下划线原话、说话人标签和多条有出处摘录', () => {
  const field = '“已经开船。”（L8）';
  const text = markdown.replace(field, '① 小汐：“A_B” `(L8)`\n  - ② 「船到了。」(L9)');
  const sources = [chapters[0], {chapter:2,startLine:7,lines:['第二章','A_B','船到了。']}];
  const r = run('~~~md\n# 卷九（Ch9-Ch30）\n### 第9章\n~~~\n' + text.replace('L7-8','L7-9'), { chapters:sources });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.metrics.verifiedQuotes, 3);
  assert.match(check(field, '「他说」(L8)「已经」(L8)「开船」(L8)「开」(L8)').warnings.join(), /1–3/u);
});

test('逐章索引按当前卷检查 10–20 章和超前下界，断档不能被章号跨度遮蔽', () => {
  const volume = n => Array.from({length:n}, (_,i) => '### 第' + (i+11) + '章\n- 核心事件：推票。').join('\n');
  const warnings = (md, currentChapter) => auditChapterIndex({markdown:md,currentChapter}).warnings.join();
  assert.doesNotMatch(warnings(volume(10),10), /10–20|超前/u);
  assert.match(warnings(volume(21),10), /10–20/u);
  assert.match(warnings(volume(10),11), /超前/u);
  assert.match(warnings(volume(10).replace('第20章','第22章'),10), /缺章/u);
});

test('旧金句与弹幕混列时按实际行号核原话，叙述句尾的承不自动等同回收', () => {
  const body=markdown.replace('原著必保金句与亮点反应','原著必保金句 & 精彩弹幕')
    .replace('蓝鲸（后见 Ch002）','已留船票，后文承 Ch002');
  const r=run(body);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.metrics.verifiedQuotes,2);
  assert.match(r.warnings.join(),/方向待核/u);
  assert.match(run(body.replace('还没开船','已经开船')).errors.join(),/原文/u);
  assert.match(run(body.replace('承 Ch002','承 Ch005')).errors.join(),/越界/u);
  assert.match(run(body.replace('已留船票，后文承 Ch002','蓝鲸（承 Ch002）')).errors.join(),/方向错误/u);
});
