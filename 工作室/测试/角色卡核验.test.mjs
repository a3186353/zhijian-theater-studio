import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditCharacterCard } from '../源码/角色卡核验.mjs';

const card = [
  '---', 'asset_id: "PJ901-CHAR-001"', 'name: 小汐', 'aliases: ["姐姐", "阿汐"]',
  'first_chapter: 0002', '---', '# 小汐', '| **身份定位** | 第2章 L36，乘客 |',
  '| **可检查底线** | 场2，护住票心 |',
].join('\n');
const check = markdown => auditCharacterCard({ markdown });

test('角色卡兼容前导零、CRLF、引号与单行别名，未登记不冒充已查库', () => {
  const plain = check(card);
  assert.deepEqual(plain.errors, []);
  assert.deepEqual(plain.warnings, []);
  assert.equal(plain.metrics.firstChapter, 2);
  assert.equal(plain.metrics.aliasCount, 2);
  const alt = card.replace('"姐姐", "阿汐"', "'姐姐'、阿汐").replace('第2章 L36', 'Ch002 L36').replace('场2', '第二场');
  assert.deepEqual(check('\uFEFF' + alt.replaceAll('\n', '\r\n')), plain);
  assert.deepEqual(check(card.replace('PJ901-CHAR-001', 'IP_A-CH-007').replace('["姐姐", "阿汐"]','[]')).errors, []);
  const pending = check(card.replace('PJ901-CHAR-001', '未登记'));
  assert.deepEqual(pending.errors, []);
  assert.match(pending.warnings.join(' '), /未登记/u);
});

test('角色卡禁止截断、漏读或重写首现章，正文不参与判定', () => {
  for (const value of ['2.5', '2章', '2 # 注', '2-5', '2e9', '0', '-1', '000', '9007199254740992', '"2"', '', '\n2', '2\nfirst_chapter: 9']) {
    const row = check(card.replace('0002', value));
    assert.match(row.errors.join(' '), /first_chapter/u, value);
    assert.equal(row.metrics.firstChapter, null);
  }
  assert.ok(check(card.replace('first_chapter:', 'first_chapter\n: 8\nfirst_chapter:')).errors.length);
  assert.ok(check(card.replace('first_chapter: 0002', '') + '\nfirst_chapter: 2').errors.length);
  assert.ok(check(card.replace('---\n#', '---未闭合\n#')).errors.length);
  assert.ok(check('').errors.length);
  for (const sep of ['\r', '\u2028', '\u2029']) {
    const hidden = card.replace('first_chapter:', 'note: x' + sep + 'first_chapter: 8\nfirst_chapter:');
    assert.equal(check(hidden).metrics.firstChapter, null);
    assert.ok(check(hidden).errors.length);
  }
});

test('角色卡核对元数据，不向报告回显姓名、别名、正文或错误输入', () => {
  const template = readFileSync(new URL('../模板/角色卡.md', import.meta.url), 'utf8');
  for (const field of ['name', 'asset_id', 'aliases']) assert.match(check(template).errors.join(' '), new RegExp(field));
  for (const value of ['失效别名', '[""]', '[null]', '[12]', '[阿汐,]', '[["阿汐"]]', '["阿汐,小汐"]']) {
    const row = check(card.replace('["姐姐", "阿汐"]', value));
    assert.match(row.errors.join(' '), /aliases/u);
    assert.doesNotMatch(JSON.stringify(row), /小汐|失效别名|阿汐|票心/u);
  }
  assert.ok(check(card.replace('小汐', 'null')).errors.length);
  assert.ok(check(card.replace('PJ901-CHAR-001', '../私有目录')).errors.length);
  assert.match(check(card.replace('姐姐', '阿汐')).warnings.join(' '), /重复/u);
});

test('角色卡只提示可定位的出处缺口，表外行号与年龄不替代出处', () => {
  const row = check(card.replace('第2章 L36', '12 岁').replace('场2', '支撑全场').concat('\n旁注 Ch02 L36'));
  assert.deepEqual(row.errors, []);
  assert.match(row.warnings.join(' '), /身份定位/u);
  assert.match(row.warnings.join(' '), /底线/u);
  assert.deepEqual(check(card.replace('可检查底线','物理与行为底线').replace('场2','EP02-S03')).warnings, []);
});

test('角色卡拒绝把多行块标记当主名', () => {
  for (const tag of ['|', '|-', '|2+', '>', '>-']) {
    const row = check(card.replace('name: 小汐', 'name: ' + tag + '\n  私密主名'));
    assert.match(row.errors.join(' '), /name/u);
    assert.doesNotMatch(JSON.stringify(row), /私密主名/u);
  }
});

test('角色卡零章、零场及示例围栏不算出处', () => {
  const meta = card.split('| **身份定位**')[0];
  const rows = card.slice(meta.length);
  for (const zero of ['0', '000', '零', '〇']) {
    const invalid = rows.replace('第2章 L36', '第' + zero + '章').replace('场2', '第' + zero + '场');
    assert.equal(check(meta + invalid).warnings.length, 2);
  }
  for (const fence of ['~~~', '\x60\x60\x60\x60']) {
    const fenced = meta + fence + 'md\n' + rows + '\n' + fence;
    assert.equal(check(fenced).warnings.length, 2);
    assert.deepEqual(check(fenced + '\n' + rows).warnings, []);
  }
});

test('角色卡无表头时保留转义竖线后的正数出处，额外列不作数', () => {
  const escaped = card.replace('第2章 L36', '乘客\\|小汐 \x60第002章\x60').replace('场2', '护票\\|回收 第十场');
  assert.deepEqual(check(escaped).warnings, []);
  assert.equal(check(escaped.replaceAll('\\|', '|')).warnings.length, 2);
});

test('角色主名可作为第一个检索别名，别名列表内部仍要去重', () => {
  assert.doesNotMatch(check(card.replace('姐姐','小汐')).warnings.join(),/重复/u);
  assert.match(check(card.replace('姐姐','阿汐')).warnings.join(),/重复/u);
});
