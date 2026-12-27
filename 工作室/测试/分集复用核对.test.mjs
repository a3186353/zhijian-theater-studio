import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { 生成备稿包 } from '../源码/编剧备稿.mjs';
import { SHA } from '../源码/存储.mjs';

const id = 'PJ639';
const draft = '# 第2集 末班车\n## 场 1｜站台\n左手握铜钥匙，拧断钥匙齿，手背留下一道擦痕。\n**站长〔闭口 OS〕**　等我。\n**站长〔开口〕**　快走。\n## 集末状态\n铜钥匙折断，手背擦痕，余额 8,100。';
const previous = '# 第1集\n## 场 1｜巷口\n她捡起铜钥匙。\n## 集末状态\n铜钥匙在左手。';
const later = '# 第3集\n## 场 1｜车库\n母亲看见手背的擦痕，拿出另一半铜钥匙。\n## 集末状态\n不应透出后续内容。';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reuse-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  初始化(root, { 项目: id, 名称: '试片', 画幅: '16:9' });
  const dir = path.join(root, '项目', id);
  const write = (rel, body) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const ws = '生产过程/制作准备/Toonflow工作区/';
  write('当前.md', draft);
  write('上集.md', previous);
  const run = (r = {}) => 运行项目(root, id, false, ctx => {
    const changes = ctx.db.prepare('SELECT total_changes() AS n').get().n;
    const result = 生成导演备镜包(ctx, { 剧本: '当前.md', 上集剧本: '上集.md', ...r });
    assert.equal(ctx.db.prepare('SELECT total_changes() AS n').get().n, changes);
    return result;
  });
  return { dir, ws, write, run, setup: fn => 运行项目(root, id, true, fn) };
}

function freeze(ctx, title, versions, file = null) {
  const type = file ? 'MEDIA' : 'SC';
  const key = 登记(ctx, { 类型: type, 标题: title }).资产编号;
  for (const [version, content] of Object.entries(versions)) {
    保存(ctx, { 资产编号: key, 版本号: version,
      资产正文对象: { project_id: id, asset_id: key, type, version, refs: [], data: { content } },
      文件: file ? [{ 相对路径: '正面.png', 来源相对路径: file }] : [],
    });
  }
  采用版本(ctx, { 资产编号: key, 版本号: Object.keys(versions).at(-1), 依据: '测试采用' });
  return key;
}

test('从实际工作区追同集旧帧、道具与冻结引用，不以文件名认领，不写库或落盘', t => {
  const { write, setup, run, ws, dir } = fixture(t);
  write(ws + '03_资产/道具/PROP-074_铜钥匙单品.png', 'same-as-master');
  write(ws + '03_资产/旧帧/新第2集_1.0.0/KF_E02_01_钥匙齿.png', 'old');
  write(ws + '03_资产/废片/铜钥匙.png', 'rejected');
  write(ws + '03_资产/新第20集_1.0.0/KF_E20_01.png', 'future');
  write(ws + '03_资产/空图/铜钥匙.png', '');
  write(ws + '02_回片/EP02-S01.mp4', 'candidate');
  write('正面.png', 'same-as-master');
  const media = setup(ctx => {
    freeze(ctx, '第2集旧登记名', { '1.0.0': draft.replace('8,100','12,900').replace('闭口 OS','开口'),
      '1.1.0': draft.replace('一道','两道'), '1.2.0': draft });
    freeze(ctx, '第3集', { '1.0.0': later });
    freeze(ctx, '第20集', { '1.0.0': later.replace('第3集', '第20集') });
    return freeze(ctx, '钥匙', { '1.0.0': '' }, '正面.png');
  });
  const files = () => fs.readdirSync(path.join(dir, ws), { recursive: true });
  const before = files();
  const result = run(), review = result.复用核对;
  assert.equal(result.输出文件, null);
  assert.deepEqual(files(), before);
  assert.equal(review.候选.length, 3);
  assert.deepEqual(review.候选.find(x => x.目录版号 === '1.0.0').对应旧稿变化场, ['1']);
  assert.deepEqual(review.候选.find(x => x.依据 === '铜钥匙').同摘要媒体, [media + '@1.0.0']);
  assert.ok(review.候选.some(x => x.类别 === '片'));
  assert.ok(review.待核.some(x => x.includes('空图')));
  assert.equal(review.对照.length, 2);
  const v = review.对照.find(x => x.版本 === '1.0.0');
  assert.equal(v.同词同声态, 1);
  assert.deepEqual(v.变化场, ['1']);
  assert.deepEqual(v.旧稿独有数字, ['12900']);
  assert.equal(v.集末变化, true);
  assert.ok(review.连戏.some(x => x.上集提及 && x.线索 === '铜钥匙' && x.本集行[0] === 3 && x.下集行[0] === 3));
  assert.doesNotMatch(JSON.stringify(result), /不应透出后续内容|母亲看见手背/);
  write(ws + '03_资产/道具/PROP-074_铜钥匙单品.png', 'changed-on-disk');
  assert.deepEqual(run().复用核对.候选.find(x => x.依据 === '铜钥匙').同摘要媒体, []);
});

test('首集无旧稿无工作区也能备镜，不虚构命中或提前生成', t => {
  const { run, write } = fixture(t);
  write('第一集.md', previous);
  const { 复用核对: check } = run({ 剧本: '第一集.md', 上集剧本: undefined });
  assert.equal(check.采用, null);
  assert.deepEqual(check.对照, []);
  assert.deepEqual(check.候选, []);
  assert.ok(check.待核.length);
});

test('不同输入按采用稿比较，重复台词按次数消费，多份下集稿不自动选', t => {
  const { run, setup, write } = fixture(t);
  setup(ctx => {
    freeze(ctx, '第2集', { '2.0.0': draft });
    freeze(ctx, '第3集 A', { '1.0.0': later });
    freeze(ctx, '第3集 B', { '1.0.0': later });
  });
  write('当前.md', draft.replace('快走。', '快走。\n**站长〔开口〕**　快走。'));
  const { 复用核对: check, 统计 } = run();
  assert.equal(统计.dialogueCount, 3);
  assert.equal(check.对照[0].同词同声态, 2);
  assert.equal(check.下集, null);
  assert.ok(check.连戏.every(x => !x.下集行.length));
  assert.ok(check.待核.some(x => x.includes('采用稿不同')));
});

test('相同内容增补附件不制造场次变化，损坏或错集快照不当作旧稿', t => {
  const { run, setup, dir } = fixture(t);
  const key = setup(ctx => freeze(ctx, '第2集', { '1.0.0': draft, '1.0.1': draft }));
  assert.deepEqual(run().复用核对.对照, []);
  const folder = path.join(dir, '冻结快照', key, '1.0.0');
  fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0], 'asset.json'), '{}');
  const review = run().复用核对;
  assert.deepEqual(review.对照, []);
  assert.ok(review.待核.some(x => x.includes(key + '@1.0.0')));
});

test('不能把明确错集的并行锁稿当作上集', t => {
  const { run, write } = fixture(t);
  write('上集.md', later);
  assert.throws(() => run(), /上集剧本集号不符/);
});

test('跳过只补附件的同文稿，查短读数与旧卡，禁止按文件名直接采用', t => {
  const { run, setup, write, ws } = fixture(t);
  const old = draft.replace('快走。', '还有 2.5 分钟。').replace('8,100', '7，200');
  const current = draft.replace('快走。', '还有 25 分钟。');
  write('当前.md', current);
  write(ws + '03_资产/道具/PROP-002_铜钥匙单品.png', 'prop');
  write(ws + 'assets/旧卡/UI03_铜钥匙倒计时.png', 'card');
  setup(ctx => freeze(ctx, '第2集', { '1.0.0': old, '1.1.0': current, '1.1.1': current }));
  const { 复用核对: check, 备镜包正文: summary } = run();
  assert.deepEqual(check.对照.map(x => x.版本), ['1.0.0']);
  assert.equal(check.对照[0].同词同声态, 1);
  assert.deepEqual(check.对照[0].旧稿独有数字, ['2.5分钟', '7200']);
  assert.match(summary, /复查旧卡.*UI03/u);
  assert.match(summary, /核对道具.*PROP-002/u);
  assert.ok(check.候选.every(x => !x.同摘要媒体.length));
});

test('支持仅有冻结正文附件的采用稿，取证不随工作文件变化', t => {
  const { run, setup, write } = fixture(t);
  write('下集.md', later);
  const key = setup(ctx => {
    const sc = 登记(ctx, { 类型: 'SC', 标题: '第3集' }).资产编号;
    保存(ctx, { 资产编号: sc, 版本号: '1.0.0',
      资产正文对象: { project_id: id, asset_id: sc, type: 'SC', version: '1.0.0', refs: [], data: {} },
      文件: [{ 相对路径: '剧本.md', 来源相对路径: '下集.md' }],
    });
    采用版本(ctx, { 资产编号: sc, 版本号: '1.0.0', 依据: '测试采用' });
    return sc;
  });
  write('下集.md', previous);
  const { 复用核对: check } = run();
  assert.equal(check.下集, key + '@1.0.0');
  assert.ok(check.连戏.some(x => x.线索 === '铜钥匙' && x.下集行[0] === 3));
});

test('本集决定上集，两参同错、跨集、当前集、无题、同集未锁都不能代替上集', t => {
  const { write, run, setup } = fixture(t);
  setup(ctx => {
    freeze(ctx, '第1集', { '1.0.0': previous });
    freeze(ctx, '第2集', { '1.0.0': draft });
    freeze(ctx, '第3集', { '1.0.0': later });
  });
  assert.equal(run().承接核对.来源, '剧本暂接');
  for (const [num, script] of [[3, later], [2, draft], [0, previous]]) {
    write('上集.md', script);
    assert.throws(() => run({ 上集: 'EP' + num }), /上集集号不符/);
    assert.throws(() => run({ 上集: 'EP' + num, 上集剧本: undefined }), /上集集号不符/);
  }
  write('上集.md', previous.replace('第1集', '无题'));
  assert.throws(() => run(), /集号不明/);
  write('上集.md', previous.replace('左手', '右手'));
  assert.throws(() => run(), /采用快照不符/);
});

test('编剧从采用稿行号确认集号，编导共用同一份上集依据，一章跨集时避免猜集', t => {
  const { write, setup, run, dir } = fixture(t);
  write('制作资料/原著分章/正文/Ch017.md', '---\nchapter_no: 17\ntitle: 站台\nstart_line: 50\nend_line: 99\n---\n<!-- ORIGINAL_BODY_START -->\n站长手里握着钥匙。\n');
  const base = draft.replace('末班车', '末班车\n> 原著起止行号：L50–L80');
  write('当前.md', base);
  setup(ctx => {
    freeze(ctx, '第1集', { '1.0.0': previous });
    freeze(ctx, '第2集', { '1.0.0': base });
  });
  const writer = (options = {}) => 运行项目(path.dirname(path.dirname(dir)), id, false, ctx =>
    生成备稿包(ctx, { 章: '17', 上集剧本: '上集.md', ...options }));
  assert.deepEqual(writer().承接核对, run().承接核对);
  assert.throws(() => writer({ 上集: 'EP03' }), /上集集号不符/);
  setup(ctx => freeze(ctx, '第3集', { '1.0.0': later.replace('第3集', '第3集\n> 原著起止行号：L81–L110') }));
  assert.throws(() => writer(), /目标章横跨多集/);
  assert.equal(writer({ 上集: 'EP01' }).承接核对.版本, run().承接核对.版本);
});

function 共章备稿(t, chapter = 17, plan = '') {
  const { write, setup, dir } = fixture(t);
  const body = Array.from({ length: 50 }, (_, i) => '原文第' + (i + 50) + '行').join('\n');
  write('制作资料/原著分章/正文/Ch' + String(chapter).padStart(3, '0') + '.md',
    '---\nchapter_no: ' + chapter + '\ntitle: 站台\nstart_line: 50\nend_line: 99\n---\n<!-- ORIGINAL_BODY_START -->\n' + body);
  const base = draft.replace('末班车', '末班车\n> 原著行号：L50–L80');
  write('第二集.md', base);
  setup(ctx => {
    freeze(ctx, '第1集', { '1.0.0': previous });
    freeze(ctx, '第2集', { '1.0.0': base });
    if (!plan) return;
    const key = 登记(ctx, { 类型: 'PLOT', 标题: '分集规划' }).资产编号;
    保存(ctx, { 资产编号: key, 版本号: '1.0.0',
      资产正文对象: { project_id: id, asset_id: key, type: 'PLOT', version: '1.0.0',
        refs: [], data: { source_file: '制作资料/剧情与设定/PLOT-001.md', content: plan } } });
    采用版本(ctx, { 资产编号: key, 版本号: '1.0.0', 依据: '测试规划' });
  });
  const writer = (options = {}) => 运行项目(path.dirname(path.dirname(dir)), id, false, ctx =>
    生成备稿包(ctx, { 章: String(chapter), 上集: 'EP02', 上集剧本: '第二集.md', ...options }));
  return { writer, setup, write };
}

test('共章续写从上集止行之后开始，显式行段可以进一步收窄', t => {
  const { writer } = 共章备稿(t, 17, '| EP02 | 第17章 | 末班车 |');
  const rest = writer();
  assert.equal(rest.承接核对.上集, 'EP02');
  assert.match(rest.备稿正文, /\[L81\] 原文第81行[\s\S]*\[L99\] 原文第99行/);
  assert.doesNotMatch(rest.备稿正文, /原文第80行/);
  const result = writer({ 行号: 'L81-L90' });
  assert.equal(result.承接核对.上集, 'EP02');
  assert.equal(result.承接核对.来源, '剧本暂接');
  assert.match(result.备稿正文, /\[L81\] 原文第81行[\s\S]*\[L90\] 原文第90行/);
  assert.doesNotMatch(result.备稿正文, /原文第(?:80|91|99)行/);
  assert.throws(() => writer({ 行号: 'L80-L90' }), /上集集号不符/);
  assert.throws(() => writer({ 行号: 'L81-L90', 上集剧本: '上集.md' }), /上集剧本集号不符/);
  const old = writer({ 上集: 'EP01', 上集剧本: '上集.md' });
  assert.match(old.备稿正文, /\[L80\] 原文第80行/);
  assert.doesNotMatch(old.备稿正文, /原文第81行/);
});

test('显式目标集可选共章新集或旧集，不能覆盖上集和已采用的取材证据', t => {
  const { writer } = 共章备稿(t);
  const same = writer({ 集: 'EP03', 上集: undefined, 行号: 'L83-L90' });
  assert.equal(same.承接核对.上集, 'EP2');
  assert.match(same.备稿正文, /\[L83\] 原文第83行/);
  assert.doesNotMatch(same.备稿正文, /原文第(?:82|91)行/);
  assert.equal(writer({ 集: '2', 上集: undefined, 上集剧本: '上集.md' }).承接核对.上集, 'EP1');
  assert.throws(() => writer({ 集: 'EP04' }), /上集集号不符/);
  assert.throws(() => writer({ 集: 'EP03', 行号: 'L76-L78' }), /目标集/);
  assert.throws(() => writer({ 集: 'EP00' }), /目标集/);
});

test('共章续写不得把其他上集、已采用本集或相冲突的规划当作未开写新集', t => {
  const { writer, setup } = 共章备稿(t);
  const options = { 行号: 'L81-L90' };
  assert.throws(() => writer({ ...options, 上集: 'EP01', 上集剧本: '上集.md' }), /上集集号不符/);
  assert.throws(() => writer({ ...options, 上集: undefined }), /--上集/);
  assert.equal(writer(options).承接核对.上集, 'EP02');
  setup(ctx => freeze(ctx, '第3集', { '1.0.0': later.replace('第3集', '第3集\n> 原著行号：L91–L99') }));
  assert.throws(() => writer(options), /采用稿/);
  assert.match(writer().备稿正文, /\[L91\] 原文第91行/);
  setup(ctx => freeze(ctx, '第3集备选', { '1.0.0': later.replace('第3集', '第3集\n> 原著行号：L81–L92') }));
  assert.throws(() => writer(), /多份采用稿.*--行号/);
  const conflict = 共章备稿(t, 17, '| EP03 | 第18章 | 车库 |');
  assert.throws(() => conflict.writer(options), /规划/);
  assert.throws(() => conflict.writer(), /规划/);
  const shared = 共章备稿(t, 17, '| EP03 | 第17章 | 去向 |\n| EP04 | 第17章 | 车库 |');
  assert.throws(() => shared.writer(), /后续集.*--行号/);
  assert.equal(shared.writer(options).承接核对.上集, 'EP02');
});

test('第 1 章也能跨集续写，明示新段后不回退为首集', t => {
  const { writer } = 共章备稿(t, 1);
  assert.equal(writer({ 行号: 'L82-L97' }).承接核对.上集, 'EP02');
});

test('共章续写跨到后章时不能碰撞后续采用稿', t => {
  const { writer, setup, write } = 共章备稿(t);
  write('制作资料/原著分章/正文/Ch018.md',
    '---\nchapter_no: 18\ntitle: 车库\nstart_line: 100\nend_line: 102\n---\n<!-- ORIGINAL_BODY_START -->\n甲\n乙\n丙');
  setup(ctx => freeze(ctx, '第4集', { '1.0.0': '# 第4集\n> 原著行号：L102–L105' }));
  assert.throws(() => writer({ 章: '17-18' }), /采用稿/);
  assert.throws(() => writer({ 章: '17-18', 行号: 'L81-L102' }), /采用稿/);
  const ok = writer({ 章: '17-18', 行号: 'L81-L101' });
  assert.match(ok.备稿正文, /\[L101\] 乙/);
  assert.doesNotMatch(ok.备稿正文, /\[L102\]/);
});

test('共章本集只冻结了剧本附件时，按冻结行段截取，不能泄出章末正文', t => {
  const { writer, setup, write } = 共章备稿(t);
  write('第三集.md', later.replace('第3集', '第3集\n> 原著行号：L81–L90'));
  setup(ctx => {
    const key = 登记(ctx, { 类型: 'SC', 标题: '第3集' }).资产编号;
    保存(ctx, { 资产编号: key, 版本号: '1.0.0',
      资产正文对象: { project_id: id, asset_id: key, type: 'SC', version: '1.0.0', refs: [], data: {} },
      文件: [{ 相对路径: '剧本.md', 来源相对路径: '第三集.md' }] });
    采用版本(ctx, { 资产编号: key, 版本号: '1.0.0', 依据: '测试采用' });
  });
  write('第三集.md', later);
  const result = writer();
  assert.match(result.备稿正文, /\[L81\] 原文第81行[\s\S]*\[L90\] 原文第90行/);
  assert.doesNotMatch(result.备稿正文, /原文第(?:80|91|99)行/);
  assert.throws(() => writer({ 集: 'EP03', 行号: 'L80-L88' }), /跨越多集/);
  assert.doesNotMatch(writer({ 集: 'EP03', 行号: 'L82-L88' }).备稿正文, /原文第(?:81|89)行/);
});

test('同名等长换图、音或片都更新依据，已有包自动提示，去重保留原路径，不额外写台账', t => {
  const { write, ws, run, dir } = fixture(t);
  const files = ['03_资产/道具/PROP-001_铜钥匙单品.png', '04_声音/音效/EP02_铜钥匙.wav', '02_回片/EP02-S01.mp4'];
  for (const file of files) write(ws + file, 'same');
  write(ws + 'assets/PROP-001_铜钥匙单品.png', 'same');
  const opt = { 输出: '生产过程/备镜.md' };
  const result = run(opt).复用核对;
  assert.equal(result.候选.length, 3);
  assert.equal(result.候选.find(x => x.类别 === '图').副本.length, 1);
  assert.equal(run(opt).复用核对.证据比对, '依据一致');
  let last = result.证据摘要;
  for (const file of files) {
    write(ws + file, 'next');
    const check = run(opt).复用核对;
    assert.notEqual(check.证据摘要, last);
    assert.equal(check.证据比对, '依据已变');
    assert.match(fs.readFileSync(path.join(dir, opt.输出), 'utf8'), /原结论暂停沿用/);
    assert.equal(run().复用核对.证据摘要, check.证据摘要);
    last = check.证据摘要;
  }
  assert.equal(run().复用核对.候选.length, 4);
});

test('媒体清单命中仍须验冻结实物，损坏、缺失均撤销匹配', t => {
  const { write, ws, setup, run, dir } = fixture(t);
  write(ws + '03_资产/PROP-005_铜钥匙单品.png', 'same');
  write('正面.png','same');
  const media = setup(ctx => freeze(ctx,'铜钥匙',{ '1.0.0': '' },'正面.png'));
  const folder = path.join(dir, '冻结快照', media, '1.0.0');
  const actual = path.join(folder, fs.readdirSync(folder)[0], '正面.png');
  const initial = run().复用核对;
  assert.deepEqual(initial.候选[0].同摘要媒体, [media + '@1.0.0']);
  for (const damage of [() => fs.writeFileSync(actual, 'diff'), () => fs.unlinkSync(actual)]) {
    damage();
    const check = run().复用核对;
    assert.deepEqual(check.候选[0].同摘要媒体, []);
    assert.notEqual(check.证据摘要, initial.证据摘要);
    assert.ok(check.待核.some(x => x.includes('冻结实物')));
  }
});

test('角色卡别名、两字无台词角色与声源分流，混合文件夹的异角补音不混入', t => {
  const { write, ws, setup, run } = fixture(t);
  const current = draft.replace('左手握', '白梅走过，船长朝她挥手。左手握');
  write('当前.md', current);
  setup(ctx => {
    const key = 登记(ctx,{ 类型:'CHAR', 标题:'陈海' }).资产编号;
    保存(ctx,{ 资产编号:key, 版本号:'1.0.0', 资产正文对象:{
      project_id:id, asset_id:key, version:'1.0.0',type:'CHAR',refs:[],
      data:{content:'---\nname: 陈海\naliases: [船长]\n---\n# 陈海'} } });
    采用版本(ctx,{ 资产编号:key, 版本号:'1.0.0',依据:'定妆' });
  });
  for (const file of ['03_资产/角色定妆/CHAR-006_白梅_正面全身.png','03_资产/角色定妆/陈海_脸部特写.png',
    '04_声音/EP01_补音与音效/韩老·快走.wav', '04_声音/EP02_补音与音效/韩老·铜钥匙.wav',
    '04_声音/EP02_补音与音效/站长·快走.wav', '04_声音/EP02_补音与音效/站长·我快走.wav',
    '04_声音/音效/铜钥匙碰撞.wav','04_声音/精裁音色母版/站长_音色样音.wav']) write(ws + file, file);
  const result = run();
  const all = result.复用核对.候选;
  assert.deepEqual(all.map(x => x.无台词角色).filter(Boolean).sort(), ['白梅','陈海']);
  assert.equal(all.some(x => /韩老|我快走/u.test(x.路径)), false);
  assert.deepEqual(all.filter(x => x.类别 === '音').map(x => x.用途).sort(), ['对白待实听','环境与音效','音色参考'].sort());
  assert.equal(result.资产盘点.明细.length, 1);
  assert.equal(result.资产盘点.待补说话人数, undefined);
  assert.equal(result.资产盘点.就绪说话人数, undefined);
});

test('按场次、归属、单位和短余额对数，保留百分号和小数语义', t => {
  const { setup, write, run } = fixture(t);
  const old = draft.replace('快走。','折扣是50%。').replace('余额 8,100','余额500，负债200，奖励5,000斤，库存80');
  const current = draft.replace('快走。','折扣是50。').replace('余额 8,100','余额200，负债500，奖励5,000积分，库存70');
  write('当前.md', current);
  setup(ctx => freeze(ctx,'第2集',{ '1.0.0':old, '1.1.0':current }));
  const delta = run().复用核对.对照[0];
  assert.equal(delta.同词同声态, 1);
  assert.ok(delta.旧稿独有数字.includes('5000斤') && delta.旧稿独有数字.includes('80'));
  assert.deepEqual(delta.数值变化.find(x => x.位置 === '集末·余额'), { 位置:'集末·余额', 旧:['500'], 现:['200'] });
  assert.deepEqual(delta.数值变化.find(x => x.位置 === '集末·奖励').现, ['5000积分']);
});

test('跨集断裂、丢失和换手会提示复核，有明确补桥不报同一风险，不泄露下集正文', t => {
  const { setup, write, run } = fixture(t);
  const future = later.replace('母亲看见手背的擦痕，拿出另一半铜钥匙。','右手紧握完好无损的铜钥匙，打开闸门。');
  const damaged = draft.replace('铜钥匙折断，手背擦痕','铜钥匙断成两截后丢弃');
  write('当前.md', damaged);
  const sc = setup(ctx => freeze(ctx,'第3集',{ '1.0.0':future }));
  const first = run().复用核对;
  assert.ok(first.待核.some(s => s.includes('铜钥匙') && s.includes('破损后恢复完好')));
  assert.doesNotMatch(JSON.stringify(first), /打开闸门|完好无损/);
  write('当前.md', draft.replace('铜钥匙折断，手背擦痕','铜钥匙已丢失').replace('拧断钥匙齿','松开手指'));
  assert.ok(run().复用核对.待核.some(s => s.includes('失去后重新持有')));
  write('当前.md', draft.replace('铜钥匙折断，手背擦痕','铜钥匙在左手').replace('拧断钥匙齿','攥紧'));
  assert.ok(run().复用核对.待核.some(s => s.includes('持物换手')));
  write('当前.md', damaged);
  setup(ctx => {
    保存(ctx,{ 资产编号:sc, 版本号:'1.0.1', 资产正文对象:{ project_id:id, asset_id:sc, type:'SC', version:'1.0.1',
      refs:[],data:{ content:future.replace('右手紧握','她修好铜钥匙，右手紧握') } } });
    采用版本(ctx,{ 资产编号:sc,版本号:'1.0.1',基于版本:'1.0.0',依据:'补桥' });
  });
  const fixed = run().复用核对;
  assert.notEqual(fixed.证据摘要, first.证据摘要);
  assert.ok(!fixed.待核.some(s => s.includes('破损后恢复完好')));
});

test('动作仅出现一次也保留物件线索，错集文件排除，目录版号未核实、场次未定位不强绑', t => {
  const { setup, write, ws, run } = fixture(t);
  const current = draft.replace('左手握铜钥匙，拧断钥匙齿，手背留下一道擦痕。','她捡起铜钥匙。').replace('铜钥匙折断，手背擦痕','铜钥匙入袋');
  write('当前.md',current);
  write('上集.md',previous.replace('铜钥匙在左手','她两手空空'));
  write(ws+'03_资产/第2集_1.0.0/KF_E02_01.png','unmapped');
  write(ws+'03_资产/第2集_1.2.0/KF_E03_01.png','foreign');
  write(ws+'03_资产/第2集_1.2.0/KF_E02_02.png','unknown');
  setup(ctx => freeze(ctx, '第2集', { '1.0.0':draft, '1.1.0':current }));
  const r = run().复用核对;
  assert.ok(r.连戏.some(x => x.线索 === '铜钥匙' && x.集末提及));
  assert.ok(!r.候选.some(x => x.路径.includes('KF_E03')));
  assert.ok(r.候选.every(x => !x.对应旧稿变化场));
  assert.ok(r.待核.some(x => x.includes('未定位场次')));
  assert.ok(r.待核.some(x => x.includes('1.2.0 目录未对应')));
});

test('上集有有效状态时不被同集工作稿覆盖，签发单变动使证据失效', t => {
  const { write, setup, run } = fixture(t);
  const state = '| 集数 | 集末状态 |\n| --- | --- |\n| EP01 | 已确认的末态，钥匙在包里。 |\n';
  const signoff = JSON.stringify({ episode:1, signedBy:'试片' });
  write('签发.json', signoff);
  setup(ctx => {
    freeze(ctx, '第1集', { '1.0.0':previous });
    for (const [type, title, data] of [
      ['STATE','分集状态',{content:state}],
      ['REPORT','第1集签发',{release:{signoff:'签发.json',signoffSha256:SHA(signoff)}}],
    ]) {
      const key = 登记(ctx, {类型:type,标题:title}).资产编号;
      保存(ctx,{ 资产编号:key, 版本号:'1.0.0', 资产正文对象:{project_id:id,asset_id:key,type,version:'1.0.0',refs:[],data} });
      采用版本(ctx, {资产编号:key,版本号:'1.0.0',依据:'确认'});
    }
  });
  const first = run();
  assert.equal(first.承接核对.来源,'STATE');
  assert.equal(first.承接核对.签发.length,1);
  assert.match(first.备镜包正文,/已确认的末态/);
  assert.doesNotMatch(first.备镜包正文,/铜钥匙在左手/);
  write('签发.json', JSON.stringify({ episode:2 }));
  const changed = run();
  assert.notEqual(first.复用核对.证据摘要, changed.复用核对.证据摘要);
  assert.equal(changed.承接核对.签发.length,0);
  assert.ok(changed.复用核对.待核.some(x => x.includes('签发单')));
});

test('持有人变化先核交接，普通同义动作不当作已获放行', t => {
  const { write, setup, run } = fixture(t);
  write('当前.md',draft.replace('铜钥匙折断，手背擦痕','小陈持有铜钥匙'));
  setup(ctx=> freeze(ctx,'第3集',{'1.0.0':later.replace('母亲看见手背的擦痕，拿出另一半铜钥匙。','小李拿着铜钥匙，打开车门。')}));
  const first = run().复用核对;
  assert.ok(first.待核.some(x => x.includes('持有人变化')));
  write('当前.md',draft.replace('铜钥匙折断，手背擦痕','小陈把铜钥匙交给小李'));
  assert.ok(!run().复用核对.待核.some(x => x.includes('持有人变化')));
});

test('旧帧名称提示核实中文约数，等值中文和阿拉伯数字不重复报警', t => {
  const { write, setup, run, ws } = fixture(t);
  const old = draft.replace('快走。','六十亿斤，另有八百千克。').replace('8,100','五百');
  const current = draft.replace('快走。','六十多亿斤，另有800kg。').replace('8,100','500');
  write('当前.md',current);
  write(ws+'03_资产/第2集_1.0.0/KF_E02_03_广场六十亿斤鲜肉.png','frame');
  setup(ctx=> freeze(ctx,'第2集',{'1.0.0':old,'1.1.0':current}));
  const check = run().复用核对;
  assert.deepEqual(check.对照[0].旧稿独有数字,['60亿斤']);
  assert.ok(check.对照[0].数值变化.some(x=>x.现.includes('60多亿斤')));
  assert.deepEqual(check.候选[0].旧数线索,['60亿斤']);
  assert.ok(check.待核.some(s=>s.includes('文件名命中旧数 60亿斤')));
});
