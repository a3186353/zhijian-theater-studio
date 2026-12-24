import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { auditContextGovernance, auditReadTrace } from '../源码/上下文审计.mjs';
import { 初始化 } from '../源码/项目.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-'));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  return tmp;
}

test('单次任务只计实际回传的电影视听分册，第三册拒绝', () => {
  const hit = (name, lines = [1]) => ({ hits: [{ p: '电影视听分册/' + name + '.md', lines }] });
  const pair = [hit('甲'), hit('乙'), hit('甲'), hit('丙', [])];
  assert.ok(auditReadTrace(pair).ok);
  assert.match(auditReadTrace([...pair, hit('丙')]).issues.join(), /超过两册/u);
});

test('后期可荐多张卡，实取多张或直读整组都拒绝', () => {
  const single = {推荐知识卡:['卡 54','卡 55'], 命中知识卡:['卡 55']};
  assert.ok(auditReadTrace([single]).ok);
  assert.ok(!auditReadTrace([single,{命中知识卡:['卡 54']}]).ok);
  assert.ok(!auditReadTrace([{命中知识卡:['卡 54','卡 55','卡 56','卡 57','卡 58']}]).ok);
  assert.ok(!auditReadTrace([{hits:[{p:'知识库/05_后期剪辑与OpenFilm.md',lines:[1]}]}]).ok);
});

test('知识卡按索引逐项核对编号、分册、现役与冻结总数、技法卡字段及后期文件', t => {
  const check = dir => auditContextGovernance(dir, { includeProjects: false }).issues.filter(s => /知识卡|OpenFilm 卡/u.test(s));
  assert.deepEqual(check(root), []);
  const tmp = fixture(t);
  fs.mkdirSync(path.join(tmp, '.agents/skills'), {recursive:true});
  const dir = path.join(tmp, '工作室/资料来源/知识库');
  fs.mkdirSync(path.join(dir, '冻结卡片库'), {recursive:true});
  const put = (file, data) => fs.writeFileSync(path.join(dir, file), data);
  const tech = '06_拉片技法.md', film = '05_后期剪辑与OpenFilm.md', frozen = '冻结卡片库/赛道.md';
  const idx = '00_index.md';
  const table = ['## 路由（现役 6 张 ＋ 冻结赛道 1 张）',
    '~~~', '| 卡 54 | 代码 | 痛点 | [示例](虚构.md) |', '~~~', '| 卡 54–58 | 后期 | 痛点 | [后期](' + film + ') |',
    '| 卡 59 | 试用 | 痛点 | [技法](' + tech + ') |',
    '| 卡 21 | 赛道 | 痛点 | [冻结](' + frozen + ') |',
    '## 已退役', '| 卡 01 | 退役 | 痛点 | [旧](未登记.md) |'].join('\n');
  const fields = ['触发','做法','交接与验收','片例证据'];
  const card = '### 卡 59｜试用\n' + fields.map(f => '- **' + f + '**　内容').join('\n');
  const template = '冻结卡片库/README.md';
  const labels = ['适用赛道','冻结日期','原出处 / 授权','触发痛点','核心做法','正反对比示例'];
  const schema = ['\x60\x60\x60markdown','### 卡 601｜示例', ...labels.map(label => '- **' + label + '**：值'), '\x60\x60\x60'].join('\n');
  put(template,schema);
  put(idx, table);
  put(tech, card + '[例](指南.md#片例)\n~~~\n### 卡 59｜伪标题\n~~~');
  put(film, [54,55,56,57,58].map(n => '### 卡 ' + n + '｜测试\n正文\n').join(''));
  put(frozen, '### 卡 21｜赛道\n正文');
  assert.deepEqual(check(tmp), []);
  for (const label of ['601', ...labels]) {
    put(template,schema.replace(label,''));
    assert.match(check(tmp).join(), /冻结模板/);
  }
  put(template,schema);
  put(tech, card);
  assert.match(check(tmp).join(), /缺片例锚点/);
  for (const [from,to,error] of [['现役 6','现役 5',/总数/], ['赛道 1','赛道 2',/总数/],
    [frozen,tech,/错册/], ['卡 59','卡 58',/重号/], ['卡 59','卡 60',/登记无正文/], ['试用','错误',/标题/]]) {
    put(idx, table.replace(from,to));
    assert.match(check(tmp).join(), error);
  }
  put(idx, table);
  for (const field of fields) {
    put(tech, card.replace(field + '**　内容', field + '**　'));
    assert.ok(check(tmp).some(s => s.includes('缺少' + field)));
  }
  put(tech, card);
  fs.unlinkSync(path.join(dir, film));
  assert.match(check(tmp).join(), /OpenFilm 知识卡文件缺失/);
});

test('四类戏种引用号逐一走导演备镜单卡入口，冻结区间保留原号及来源', t => {
  const guide = path.join(root, '工作室/资料来源/电影级叙事与视听技法库.md');
  if (!fs.existsSync(guide)) return t.skip('无戏种指引');
  const groups = [...fs.readFileSync(guide, 'utf8').matchAll(/^- \*\*(?:通用)?卡\*\*：([^｜\r\n]+)/gmu)];
  assert.equal(groups.length, 4);
  const tmp = fixture(t);
  初始化(tmp, { 项目: 'PJ902', 名称: '试验' });
  const ctx = { id:'PJ902', dir:path.join(tmp, '项目/PJ902') };
  fs.writeFileSync(path.join(ctx.dir,'剧本.md'), '# 第1集\n## 场 1｜室内·夜\n脚步逼近。');
  const pick = n => 生成导演备镜包(ctx, {剧本:'剧本.md', 挑卡:String(n)});
  const ids = new Set();
  for (const [,group] of groups) {
    const ranges = [...group.matchAll(/\x60(\d+)\x60(?:[–—-]\x60(\d+)\x60)?/gu)];
    assert.ok(ranges.length);
    for (const [,start,end=start] of ranges) {
      assert.ok(+start > 0 && +end >= +start && +end - +start <= 60 && Number.isSafeInteger(+end));
      for (let n = +start; n <= +end; n++) ids.add(n);
    }
  }
  for (let n = 21; n <= 30; n++) ids.add(n);
  for (const n of ids) {
    const pack = pick(n);
    assert.deepEqual(pack.命中知识卡, ['卡 ' + String(n).padStart(2,'0')]);
    if (n >= 21 && n <= 30) assert.ok(pack.备镜包正文.includes('冻结卡片库/') && pack.备镜包正文.includes('冻结赛道卡·显式挑取'));
  }
  assert.throws(() => pick(99999), /未命中知识卡/);
});

test('编剧与片头知识卡 01、38、51 及总索引统一对齐 v4 首屏 0–5 秒涉险与前 15 秒禁设定开会口径', () => {
  const card01Text = fs.readFileSync(path.join(root, '工作室/资料来源/知识库/01_编剧与片头.md'), 'utf8');
  const indexText = fs.readFileSync(path.join(root, '工作室/资料来源/知识库/00_index.md'), 'utf8');
  assert.match(card01Text, /### 卡 01｜中段切入：0–5 秒事中涉险与前 15 秒禁设定开会/u);
  assert.match(card01Text, /### 卡 51｜开篇 0–5 秒物理变局钩子五式/u);
  assert.doesNotMatch(card01Text, /开场 8–15 秒事中截流|开篇 0–3 秒物理变局/u);
  assert.match(indexText, /\|\s*卡 01\s*\|\s*中段切入：0–5 秒事中涉险与前 15 秒禁设定开会/u);
  assert.match(indexText, /\|\s*卡 51\s*\|\s*开篇 0–5 秒物理变局钩子五式/u);
  assert.doesNotMatch(indexText, /开场 8–15 秒事中截流|开篇 0–3 秒物理变局/u);
});
