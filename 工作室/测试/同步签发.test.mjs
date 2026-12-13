import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本, 精确版本 } from '../源码/资产.mjs';
import { 文件摘要 } from '../源码/存储.mjs';
import { 同步检查, createOfflineMockProvider } from '../源码/同步检查.mjs';

// 用真实临时库和已冻结版本检验最终交接，所有节点只过本地模拟预检。
function fixture(t, { shots = [{ seg: 'EP01-S01' }], standalone = false, referenced = false, refFields = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJSIGN';
  const { 项目目录: dir } = 初始化(root, { 项目: id, 名称: '手点交接' });
  fs.writeFileSync(path.join(dir, '配置', '同步规则.json'), JSON.stringify({ enableOiiOii: false, aspectRatio: '16:9' }));
  const script = '制作资料/剧本/EP01.md';
  fs.writeFileSync(path.join(dir, script), '# 第1集《渡口》\n## 场 1｜渡口 · 晨\n晨光落在表盘上。\n');
  const shot = { duration: 20, ratio: '16:9', resolution: '720p', prompt: '20秒，16:9，720p。0-20s：固定中景，晨光落在表盘上，秒针转动。' };
  const extra = { ...shot, seg: 'EP01-S03' };
  const inline = shots.map(item => ({ ...shot, ...item }));
  const all = standalone || referenced ? [...inline, extra] : inline;
  const workspace = path.join(dir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(workspace, { recursive: true });
  const nodes = all.map(({ seg, ...data }) => ({
    id: seg, type: 'remote-videoGenerationNode',
    data: { ...data, label: seg, model: '["newApiVideo","seedance2.5-301010-face"]' },
  }));
  fs.writeFileSync(path.join(workspace, '11 制作｜正剧第1集.json'), JSON.stringify({ toonflowCanvas: true, nodes, edges: [] }));
  const epId = 运行项目(root, id, true, ctx => {
    function adopt(type, title, data, refs = []) {
      const { 资产编号 } = 登记(ctx, { 类型: type, 标题: title, 幂等键: type + title });
      const body = { project_id: id, asset_id: 资产编号, version: '1.0.0', type, data, refs };
      保存(ctx, { 资产编号, 版本号: body.version, 资产正文对象: body });
      采用版本(ctx, { 资产编号, 版本号: body.version, 依据: '首版' });
      return { asset_id: 资产编号, version: body.version };
    }
    const ref = standalone || referenced ? adopt('SHOT', extra.seg, {...extra,...refFields}) : null;
    if (!inline.length && !referenced) return null;
    return adopt('EP', '第1集', {
      episode: 'EP01', script_file: script, script_sha256: 文件摘要(path.join(dir, script)).sha256, shots: inline,
    }, referenced ? [ref] : []).asset_id;
  });
  const check = (options = {}) => 运行项目(root, id, false, ctx => 同步检查(ctx, {
    provider: createOfflineMockProvider(), oiioii: () => assert.fail('禁止外联'), ...options,
  }));
  return { root, id, epId, check };
}

function assertBlocked(report, reason) {
  assert.equal(report.状态, 'blocked', report.送生成交接结论);
  assert.equal(report.允许手点, false);
  assert.equal(report.允许付费手点, false);
  assert.match(report.送生成交接结论, /^blocked_by_/);
  assert.match([...report.错误, ...report.导演体检摘要.阻断预览].join('\n'), reason);
}

test('同步签发：纯 Toonflow 的采用分集含引用 SHOT，在线可手点，离线仅核本地', async t => {
  const { check, epId } = fixture(t, { referenced: true });
  const offline = await check({ offline: true, 集: 'EP1' });
  assert.equal(offline.送生成交接结论, 'local_verified_offline_only', JSON.stringify(offline.错误));
  assert.equal(offline.允许手点, false);
  assert.equal(offline.允许付费手点, false);
  const live = await check({ 集: 'EP01' });
  assert.equal(live.送生成交接结论, 'ready_for_paid_generation', JSON.stringify(live.错误));
  assert.equal(live.允许付费手点, true);
  assert.deepEqual(live.导演体检摘要.已检采用版本, [epId + '@1.0.0']);
  assert.equal(live.已核镜头数, 2);
  assertBlocked(await check({ 集: 'EP10' }), /未命中任何已采用/);
});

for (const [label, options] of [
  ['仅独立 SHOT', { shots: [], standalone: true }],
  ['已检分集混入未送检的独立 SHOT', { standalone: true }],
  ['全部镜号属于他集', { shots: [{ seg: 'EP02-S01' }] }],
  ['部分镜号属于他集', { shots: [{ seg: 'EP01-S01' }, { seg: 'EP02-S02' }] }],
  ['镜号与镜内 ep 字段冲突', { shots: [{ seg: 'EP01-S01', ep: 'EP02' }] }],
  ['内联镜头有冲突的 epNum', { shots: [{seg:'EP01-S01',epNum:2}] }],
  ['引用 SHOT 的 ep 属于他集', {referenced:true,refFields:{ep:'EP02'}}],
  ['引用 SHOT 的 episode 与 ep 互相冲突', {referenced:true,refFields:{episode:'EP02',ep:'EP01'}}],
  ['引用 SHOT 的 epNum 与镜号冲突', {referenced:true,refFields:{epNum:2}}],
]) {
  test('同步签发：' + label + '，本地对账通过也不得签发在线就绪', async t => {
    const { check } = fixture(t, options);
    const offline = await check({ offline: true, 集: 'EP01' });
    assert.equal(offline.送生成交接结论, 'local_verified_offline_only', JSON.stringify(offline.错误));
    assert.equal(offline.允许付费手点, false);
    for (const query of [{ 集: 'EP01' }, {}]) {
      assertBlocked(await check(query), /未覆盖|集号冲突/);
    }
  });
}

test('同步签发：核验期间另一连接采用同内容的新版本，旧事务不可签发', async t => {
  const { check, epId, root, id } = fixture(t);
  const pending = check();
  运行项目(root, id, true, ctx => {
    const body = 精确版本(ctx, epId, '1.0.0').body;
    保存(ctx, { 资产编号: epId, 版本号: '1.1.0', 资产正文对象: { ...body, version: '1.1.0' } });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '同步期间改版' });
  });
  const stale = await pending;
  assert.deepEqual(stale.核验采用版本, [epId + '@1.0.0']);
  assertBlocked(stale, /采用版本.*变更/);
  const fresh = await check();
  assert.deepEqual(fresh.核验采用版本, [epId + '@1.1.0']);
  assert.equal(fresh.送生成交接结论, 'ready_for_paid_generation');
});
