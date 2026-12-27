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
function fixture(t, { shots = [{ seg: 'EP01-S01' }], standalone = false, referenced = false, refFields = {}, prevState } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJSIGN';
  const { 项目目录: dir } = 初始化(root, { 项目: id, 名称: '手点交接' });
  fs.writeFileSync(path.join(dir, '配置', '同步规则.json'), JSON.stringify({ enableOiiOii: false, aspectRatio: '16:9' }));
  const episode = prevState ? 'EP02' : 'EP01';
  const title = prevState ? '第2集' : '第1集';
  const script = '制作资料/剧本/' + episode + '.md';
  fs.writeFileSync(path.join(dir, script), '# ' + title + '《渡口》\n## 场 1｜渡口 · 晨\n晨光落在表盘上。\n');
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
  fs.writeFileSync(path.join(workspace, '11 制作｜正剧' + title + '.json'), JSON.stringify({ toonflowCanvas: true, nodes, edges: [] }));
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
    const refs = referenced ? [ref] : [];
    if (prevState) refs.push(adopt('STATE', '状态台账', prevState));
    return adopt('EP', title, {
      episode, script_file: script, script_sha256: 文件摘要(path.join(dir, script)).sha256, shots: inline,
    }, refs).asset_id;
  });
  const check = (options = {}) => 运行项目(root, id, false, ctx => 同步检查(ctx, {
    provider: createOfflineMockProvider(), oiioii: () => assert.fail('禁止外联'), ...options,
  }));
  return { root, id, epId, check };
}

function assertBlocked(report, reason) {
  assert.equal(report.状态, 'blocked', report.送生成交接结论);
  assert.equal(report.技术核验通过, false);
  assert.match(report.送生成交接结论, /^blocked_by_/);
  assert.match([...report.错误, ...report.导演体检摘要.阻断预览].join('\n'), reason);
}

test('同步签发：STATE 续写不影响旧集，上集尾态改版后须重审并重新绑定', async t => {
  const content = [
    '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP01 | 1.0.0 | 雪林 | 搭棚取暖 | 未知外界 | 积分 50 | 冬装 |',
  ].join('\n');
  const { root, id, epId, check } = fixture(t, { shots: [{ seg: 'EP02-S01' }], prevState: { content } });
  const ep = 运行项目(root, id, false, ctx => 精确版本(ctx, epId, '1.0.0').body);
  const stateId = ep.refs[0].asset_id;
  const revise = (资产编号, 基于版本, 版本号, patch) => 运行项目(root, id, true, ctx => {
    const body = 精确版本(ctx, 资产编号, 基于版本).body;
    保存(ctx, { 资产编号, 版本号, 资产正文对象: { ...body, ...patch, version: 版本号 } });
    采用版本(ctx, { 资产编号, 版本号, 基于版本, 依据: '复核后采用' });
  });
  const ready = async () => assert.equal((await check({ 集: 'EP02' })).送生成交接结论, 'technical_verified');
  await ready();
  const appended = content + '\n| EP02 | 1.0.0 | 渡口 | 过河 | 地点未知 | 积分 40 | 冬装 |';
  revise(stateId, '1.0.0', '1.1.0', { data: { content: appended } });
  await ready();
  revise(stateId, '1.1.0', '1.2.0', { data: { content: appended.replace('搭棚取暖', '离开营地') } });
  for (const offline of [false, true]) {
    assertBlocked(await check({ 集: 'EP02', offline }), /上集.*复核/);
  }
  revise(epId, '1.0.0', '1.1.0', { refs: [{ asset_id: stateId, version: '1.2.0' }] });
  await ready();
});

test('同步签发：纯 Toonflow 的采用分集含引用 SHOT，在线可手点，离线仅核本地', async t => {
  const { check, epId } = fixture(t, { referenced: true });
  const offline = await check({ offline: true, 集: 'EP1' });
  assert.equal(offline.送生成交接结论, 'local_verified_offline_only', JSON.stringify(offline.错误));
  assert.equal(offline.技术核验通过, false);
  const live = await check({ 集: 'EP01' });
  assert.equal(live.送生成交接结论, 'technical_verified', JSON.stringify(live.错误));
  assert.equal(live.技术核验通过, true);
  assert.equal(live.付费授权, false);
  assert.equal(live.允许付费手点, false);
  assert.equal(live.允许手点, false);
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
    assert.equal(offline.技术核验通过, false);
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
  assert.equal(fresh.送生成交接结论, 'technical_verified');
});

test('同步签发：单次同步对同一参考音频仅测一次时长，并在导演体检摘要直接透出 P1 预警预览免重跑', async t => {
  const { root, id, epId } = fixture(t, {
    shots: [{
      seg: 'EP01-S01',
      duration: 20,
      ratio: '16:9',
      resolution: '720p',
      prompt: '20秒，16:9，720p。0-0.4s：推门，0.4-0.8s：抬手，0.8-1.2s：按表盘。1.2-20s：晨光落在表盘上。',
    }],
  });
  const dir = path.join(root, '项目', id);
  const ws = path.join(dir, '生产过程', '制作准备', 'Toonflow工作区');
  const wavAbs = path.join(ws, 'ref_voice.wav');
  const wavBuf = Buffer.alloc(44 + 16000);
  wavBuf.write('RIFF', 0);
  wavBuf.writeUInt32LE(36 + 16000, 4);
  wavBuf.write('WAVEfmt ', 8);
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(8000, 24);
  wavBuf.writeUInt32LE(16000, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36);
  wavBuf.writeUInt32LE(16000, 40);
  fs.writeFileSync(wavAbs, wavBuf);

  // 让画布节点与手点交接单同时引用同一条 ref_voice.wav，验证单次同步检查只探测一次时长
  const canvasPath = path.join(ws, '11 制作｜正剧第1集.json');
  const cv = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
  cv.nodes.push({ id: 'aud1', type: 'remote-audioNode', data: { label: '样音', outputs: { audio: { value: { url: 'ref_voice.wav', mimeType: 'audio/wav' } } } } });
  cv.nodes[0].data.prompt = '参考 {{ref 1}}。' + cv.nodes[0].data.prompt;
  cv.edges = [{ id: 'e1', source: 'aud1', sourceHandle: 'audio', target: 'EP01-S01', targetHandle: 'in' }];
  fs.writeFileSync(canvasPath, JSON.stringify(cv));
  const handoffDir = path.join(dir, '制作资料', '剧本');
  fs.writeFileSync(path.join(handoffDir, 'EP01_手点交接单.md'), '# EP01 手点交接单\n- 样音：[ref_voice.wav](../../生产过程/制作准备/Toonflow工作区/ref_voice.wav)\n');

  运行项目(root, id, true, ctx => {
    const body = 精确版本(ctx, epId, '1.0.0').body;
    const nextShots = [{ ...body.data.shots[0], prompt: cv.nodes[0].data.prompt, refs: [{ mediaType: 'audio', rel: 'ref_voice.wav' }] }];
    保存(ctx, { 资产编号: epId, 版本号: '1.1.0', 资产正文对象: { ...body, version: '1.1.0', data: { ...body.data, shots: nextShots } } });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '补挂音色' });
  });

  let probeCalls = 0;
  const rep = await 运行项目(root, id, false, ctx => 同步检查(ctx, {
    provider: createOfflineMockProvider(),
    oiioii: () => assert.fail('禁止外联'),
    durationReader: () => { probeCalls++; return 1.0; },
  }));
  assert.equal(rep.送生成交接结论, 'technical_verified', JSON.stringify(rep.错误));
  assert.equal(probeCalls, 1, '同一参考音频在交接单、画布同步与离线预检三处应复用同一次时长探测');
  assert.ok(rep.导演体检摘要.P1导演预警数 >= 1);
  assert.ok(Array.isArray(rep.导演体检摘要.预警预览) && rep.导演体检摘要.预警预览.some(w => w.includes('[碎秒拍提醒]')));
});
