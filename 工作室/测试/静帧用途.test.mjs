import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SHA } from '../源码/存储.mjs';
import { 读取静帧验收记录, 匹配静帧验收, STILL_REVIEW_REL } from '../源码/美术取用.mjs';
import { auditKeyframeImageGenNodes } from '../源码/制作送模四视图.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';

const a = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAASwAAAEsAQAAAABRBrPYAAAAIklEQVR42u3BMQEAAADCoPVPbQo/oAAAAAAAAAAAAAAAeBkttAABAZVTBAAAAABJRU5ErkJggg==', 'base64');
const b = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const pass = { status: 'approved', reviewer: '复核人甲', evidence: '实看道具落点', episode: '新EP09 1.2.0' };
const start = { ...pass, sha256: SHA(a), shot: 'S05', position: 'start' };
const end = { ...pass, sha256: SHA(b), shot: 'S08', position: 'end' };

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-use-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeReviews(dir, records) {
  const file = path.join(dir, STILL_REVIEW_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ records }));
  return 读取静帧验收记录(dir);
}

function writeSource(dir, startAt, sha256 = SHA(a)) {
  const file = path.join(dir, '配置/美术取用.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.join(dir, '旧版.png'), a);
  fs.writeFileSync(file, JSON.stringify({ 图源: {
    旧道具: { 路径: '旧版.png', sha256, 限用: '改挂新版', 停用起集: startAt },
    另一别名: { 路径: '旧版.png', sha256, 限用: '只比材质' },
  } }));
}

test('出图单参考按实物摘要拦停用图，只有文字限用时仍作提醒', t => {
  const projectDir = temp(t);
  fs.writeFileSync(path.join(projectDir, '改名后.png'), a);
  const run = ep => auditKeyframeImageGenNodes({
    projectDir, onlyPending: true,
    text: '# 制作\n## ' + (ep ? 'KF_E' + ep + '_S02 ' : '') + '道具整图\n- 制作方式：原图复用\n- @图片1：[新版](改名后.png)\n',
  });
  writeSource(projectDir);
  assert.deepEqual(run(9).errors, []);
  assert.match(run(9).warnings.join(), /美术限用/u);
  writeSource(projectDir, 9);
  assert.deepEqual(run(8).errors, []);
  for (const ep of [9, 10, null]) assert.match(run(ep).errors.join(), /美术停用.*@图片1.*第9集起停用.*改挂新版/u);
  writeSource(projectDir, '9');
  assert.match(run(9).errors.join(), /停用起集须为正整数/u);
  writeSource(projectDir, 9, SHA(b));
  assert.match(run(9).errors.join(), /停用图的路径或摘要/u);
  writeSource(projectDir);
  writeReviews(projectDir, [{ ...start, retired: true }]);
  assert.match(run(9).errors.join(), /美术停用.*@图片1.*此图已停用/u);
});

test('出图单互换同集已通过的图、错用首尾均阻断，禁止借用别镜的意见', t => {
  const projectDir = temp(t);
  fs.writeFileSync(path.join(projectDir, 'a.png'), a);
  fs.writeFileSync(path.join(projectDir, 'b.png'), b);
  writeReviews(projectDir, [start, end]);
  const fence = '```';
  const sheet = ['# 新第9集', '## KF_E09_S05 松弦起幅', '成图 [图](a.png)', fence, '松弦', fence,
    '## KF_E09_S08 压柄尾幅', '成图 [图](b.png)', fence, '压柄', fence].join('\n');
  const run = (text, directorMarkdown) => auditKeyframeImageGenNodes({ projectDir, text, directorMarkdown });
  assert.deepEqual(run(sheet).errors, []);
  const swapped = run(sheet.replace(/[ab]\.png/gu, v => v === 'a.png' ? 'b.png' : 'a.png'));
  assert.equal(swapped.status, 'blocked');
  assert.equal(swapped.errors.filter(e => e.includes('静帧用途')).length, 2);
  assert.ok(swapped.art.every(row => !row.独立审图.evidence && !row.独立审图.validApproved));
  assert.match(run(sheet.replace('压柄尾幅', '压柄起幅')).errors.join(), /静帧用途/u);
  assert.match(run(sheet.replace('压柄尾幅', '压柄')).errors.join(), /首尾用途缺失/u);
  assert.match(run(sheet.replaceAll('09', '10')).errors.join(), /静帧用途/u);
  const renamed = sheet.replace('S05', 'S04');
  const director = '| 镜号 | 参考取舍 |\n|---|---|\n| E09-S05 | [实图](KF_E09_S04_旧号.png)＋演员（禁挂旧版） |';
  assert.deepEqual(run(renamed, director).errors, []);
  assert.match(run(renamed, director.replace('S05', 'S07')).errors.join(), /静帧用途/u);
});

test('同一图改用须另审，同镜换图先停用旧件，不按时间猜版次', t => {
  const dir = temp(t);
  const reused = { ...start, shot: 'S08A1', position: 'reference', evidence: '已复核中间帧' };
  const other = { ...start, sha256: SHA(b) };
  const match = (reviews, sha = SHA(a), seg = 'EP09-S05', role = '首帧') =>
    匹配静帧验收(reviews, sha, { seg, role });
  for(const status of ['pending','rejected']) {
    const alt={...start,shot:'S05_R2',position:'end',status};
    const reviews=writeReviews(dir,[start,alt]);
    assert.ok(match(reviews).validApproved);
    assert.equal(match(reviews,SHA(a),'EP09-S05_R2','尾帧').verdict,status);
    assert.ok(match(writeReviews(dir,[start,{...start,status,retired:true}])).validApproved);
  }
  assert.equal(match(writeReviews(dir,[start,{...start,status:'rejected'}])).conflict,true);
  assert.equal(match(writeReviews(dir,[start,{sha256:SHA(a),status:'rejected'}])).rejected,true);
  const ambiguous = writeReviews(dir, [start, other]);
  assert.match(match(ambiguous).scopeError, /其他通过件/u);
  const current = writeReviews(dir, [other, { ...start, retired: true }, reused]);
  assert.ok(match(current, SHA(b)).validApproved);
  assert.ok(match(current).scopeError);
  assert.equal(match(current, SHA(a), 'E09-S08A1', '过程参考').evidence, reused.evidence);
  assert.ok(match(current, SHA(a), 'E09-S08A', '过程参考').scopeError);
  assert.ok(match(current, SHA(a), 'E09-S08A1', '尾帧').scopeError);
  for (const sub of ['S05_R2','S05-UI']) {
    const review=writeReviews(dir,[{...pass,sha256:SHA(a),scope:sub+' 首帧'}]);
    assert.ok(match(review,SHA(a),'EP09-'+sub).validApproved);
    assert.ok(match(review).scopeError);
  }
  const legacy = writeReviews(dir, [{ ...pass, sha256: SHA(a), scope: 'S05 松弦接触静态起幅' },
    { ...pass, sha256: SHA(b), scope: '场景母版' }]);
  assert.ok(match(legacy).validApproved);
  assert.ok(match(legacy, SHA(a), 'EP09-S08').scopeError);
  assert.ok(match(legacy, SHA(b), 'EP10-S08', '外景').validApproved);
  assert.ok(match(legacy, SHA(b), 'EP10-S08', '首帧').scopeError);
  const state = {...start,stateIntent:'闭眼',comparisonSha256:SHA(b)};
  const verified = writeReviews(dir,[state]);
  const check = (values={}) => 匹配静帧验收(verified, SHA(a), { ...state, seg:'EP09-S05',role:'首帧',...values });
  assert.ok(check().validApproved);
  assert.ok(check({stateIntent:'睁眼'}).scopeError);
  assert.ok(check({comparisonSha256:SHA(a)}).scopeError);
  assert.ok(check({frame:'尾帧'}).scopeError);
  const mixed = writeReviews(dir, [start, { ...pass, sha256: SHA(b), scope: '场景母版' }]);
  assert.ok(match(mixed, SHA(b), 'EP09-S05', '场景母版').validApproved);
  assert.ok(match(mixed, SHA(b)).scopeError);
  assert.ok(match(mixed, SHA(b), 'EP09-S05', '尾帧').scopeError);
  assert.ok(match(mixed, SHA(a), 'EP09-S05', '首帧兼尾帧').scopeError);
  assert.ok(match(mixed, SHA(a), 'EP09-S05', 'first_frame').validApproved);
  assert.ok(match(mixed, SHA(a), 'EP09-S05', 'last_frame').scopeError);
  for (const changes of [{ episode: '' }, { shot: 'EP10-S05' }, { retired: 'true' }, { position: '假首帧' }, { shot: [] }]) {
    assert.match(writeReviews(dir, [{ ...start, ...changes }]).error, /静帧验收记录/u);
  }
});

test('同步检查按采用镜号和参考槽用途核图，换名不能复活已停用的图', async t => {
  const base = temp(t), id = 'PJFRAME';
  const dir = 初始化(base, { 项目: id, 名称: '静帧用途验证' }).项目目录;
  const rel = '03_资产/改名后.png';
  const file = path.join(dir, '生产过程/制作准备/Toonflow工作区', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, a);
  运行项目(base, id, true, ctx => {
    const asset_id = 登记(ctx, { 类型: 'EP', 标题: '第9集', 原因: '测试' }, 'ep09-frame-use').资产编号;
    保存(ctx, { 资产编号: asset_id, 版本号: '1.0.0', 资产正文对象: {
      project_id: id, asset_id, version: '1.0.0', type: 'EP', refs: [], data: {
        episode: 'EP09', shots: [{ seg: 'EP09-S05', duration: 5, prompt: '按 {{ref 1}} 首帧起拍。',
          refs: [{ rel, mediaType: 'image', sha256: SHA(a), role: '首帧' }] }],
      },
    } });
    采用版本(ctx, { 资产编号: asset_id, 版本号: '1.0.0', 依据: '测试' });
  });
  const run = async change => {
    writeReviews(dir, [{ ...start, ...change }]);
    const result = await 运行项目(base, id, false, ctx => 同步检查(ctx, { offline: true }));
    return result.错误.filter(e => e.includes('静帧验收阻断'));
  };
  assert.deepEqual(await run({}), []);
  assert.match((await run({ position: 'end' })).join(), /验收仅适用于/u);
  assert.match((await run({ shot: 'S06' })).join(), /验收仅适用于/u);
  assert.match((await run({ retired: true })).join(), /已停用/u);
  writeSource(dir, 10);
  assert.deepEqual(await run({}), []);
  writeSource(dir, 9);
  assert.match((await run({})).join(), /第9集起停用.*改挂新版/u);
  writeSource(dir, 0);
  assert.match((await run({})).join(), /停用起集须为正整数/u);
});
