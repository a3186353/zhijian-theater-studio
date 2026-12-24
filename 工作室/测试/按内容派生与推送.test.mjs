import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { 保存, 登记, 采用版本 } from '../源码/资产.mjs';
import { runBuildPipeline, 派生采用分集产物 } from '../源码/分集派生与核验.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';

const PROJECT = 'PJCONTENT';
const REFERENCE = 'refs/storyboard.png';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=', 'base64');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const SHOTS = [
  {
    seg: 'EP01-S01', title: '她收起票根', duration: 8, contentProfile: '克制微表演',
    prompt: '8 秒，16:9，1080p。固定近景。她垂眼看票根，拇指将折角按平。',
  },
  {
    seg: 'EP01-S02', title: '穿越回廊', duration: 38, contentProfile: '复杂空间调度',
    prompt: '38 秒，16:9，1080p。三人分别沿回廊、台阶和侧门穿行。',
  },
  {
    seg: 'EP01-S03', title: '手绘过场', duration: 7, model: 'happywan-prime', contentProfile: '2D动画',
    prompt: '7 秒，16:9，1080p。参考 @图片1 的构图，彩色纸片卷过画面。',
    refs: [{ mediaType: 'image', rel: REFERENCE }],
  },
];

function adoptEpisode(ctx, { assetId, version, baseVersion, shots, memoryCanvas }) {
  保存(ctx, {
    资产编号: assetId,
    版本号: version,
    资产正文对象: {
      project_id: PROJECT, asset_id: assetId, version, type: 'EP', refs: [],
      data: { episode: 'EP01', canvas_file: 'EP01.json', oiioii_dir: 'OiiOii_EP01', shots },
    },
  });
  采用版本(ctx, { 资产编号: assetId, 版本号: version, 基于版本: baseVersion, 依据: '分流验证' });
  return 派生采用分集产物(ctx, { 资产: assetId, 内存画布: memoryCanvas });
}

function deriveEpisode(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-content-route-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { 项目目录: dir } = 初始化(root, { 项目: PROJECT, 名称: '分流推送夹具' });
  const toonsDir = path.join(dir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(toonsDir, REFERENCE), PNG);
  fs.writeFileSync(path.join(dir, '配置', '同步规则.json'), JSON.stringify({
    aspectRatio: '16:9',
    oiioiiPrimaryModel: 'happywan',
    oiioiiMinDurationSec: 2,
    oiioiiMaxDurationSec: 45,
  }));

  const { assetId, derived } = 运行项目(root, PROJECT, true, ctx => {
    const { 资产编号: assetId } = 登记(ctx, { 类型: 'EP', 标题: '第1集' }, 'video-route-ep01');
    return { assetId, derived: adoptEpisode(ctx, { assetId, version: '1.0.0', shots: SHOTS }) };
  });
  const fromDerived = path.join(toonsDir, 'OiiOii_EP01');
  const compositionFile = path.join(fromDerived, 'oiioii_composition.json');
  const resultFile = path.join(fromDerived, 'oiioii_drafts_result.json');
  return { root, assetId, dir, toonsDir, fromDerived, compositionFile, resultFile, derived };
}

test('派生提交前重核画布，外部新建、替换或删除时不覆盖、不残留临时文件', t => {
  for (const action of ['新增','替换','删除']) {
    const {root, dir, assetId, derived} = deriveEpisode(t);
    const file = path.resolve(dir, derived.画布文件);
    const snapshot = readJson(file);
    if (action === '新增') fs.unlinkSync(file);
    const newer = JSON.stringify({...snapshot, name:'外部修改'});
    let hit = false;
    assert.throws(() => 运行项目(root, PROJECT, true, ctx => 派生采用分集产物(ctx, {
      资产:assetId, 内存画布:snapshot,
      _onBeforeCommitStep: ({targetPath}) => {
        if (targetPath !== file) return;
        hit = true;
        if (action === '删除') fs.unlinkSync(file);
        else fs.writeFileSync(file,newer);
      },
    })), /画布.*变化/u);
    assert.ok(hit);
    if (action === '删除') assert.equal(fs.existsSync(file),false);
    else assert.equal(fs.readFileSync(file,'utf8'),newer);
    assert.ok(!fs.readdirSync(dir,{recursive:true}).some(s => s.includes('.derive-')));
  }
});

test('派生拒绝磁盘画布自证，允许独立回读文件', t => {
  const {root, dir, assetId, derived} = deriveEpisode(t);
  const file = path.resolve(dir, derived.画布文件);
  const derive = mem => 运行项目(root, PROJECT, true, ctx =>
    派生采用分集产物(ctx, {资产:assetId,内存画布:mem}));
  assert.throws(() => derive(path.relative(dir,file)), /独立/u);
  fs.copyFileSync(file,path.join(dir,'快照.json'));
  assert.equal(derive('快照.json').状态,'ready');
});

test('采用清单派生按戏眼分流，并写出真实模型、画质和分流缘由', t => {
  const fixture = deriveEpisode(t);
  const { derived, dir, compositionFile, resultFile } = fixture;
  assert.equal(derived.状态, 'ready');
  assert.equal(derived.Toonflow镜数, 1);
  assert.equal(derived.OiiOii镜数, 2);

  const canvas = readJson(path.resolve(dir, derived.画布文件));
  const videoNodes = canvas.nodes.filter(node => node.type === 'remote-videoGenerationNode');
  assert.equal(videoNodes.length, 1);
  assert.match(videoNodes[0].data.label, /EP01-S01/u);
  assert.match(videoNodes[0].data.model, /seedance2\.5/u);
  assert.equal(videoNodes[0].data.resolution, '720p');
  assert.match(videoNodes[0].data.prompt, /^8 秒，16:9，720p/u);

  const composition = readJson(compositionFile);
  const result = readJson(resultFile);
  assert.equal(composition.derivedFrom, derived.采用版本);
  assert.equal(result.derivedFrom, derived.采用版本);
  assert.deepEqual(result.mapping.map(item => [item.seg, item.model_id]), [['EP01-S02', 90], ['EP01-S03', 91]]);
  assert.deepEqual(composition.nodes.map(node => node.generation_config), [
    { mcp_method_name: 'generate_video_wan', model_version: '4.0', ratio: '16:9', duration: 38, resolution: '1080p' },
    { mcp_method_name: 'generate_video_wan', model_version: '4.0-prime', ratio: '16:9', duration: 7, resolution: '1080p' },
  ]);
  const handoff = fs.readFileSync(path.resolve(dir, derived.交接单文件), 'utf8');
  assert.match(handoff, /克制的表情与反应/u);
  assert.match(handoff, /超出 Seedance 2\.5.*转 HappyWan/u);
});

test('派生草稿可本地预演与模拟推送，保留模型台账并拦截参考图漂移', t => {
  const { toonsDir, fromDerived, compositionFile, resultFile } = deriveEpisode(t);
  const preview = () => runBuildPipeline({
    toonsDir, fromDerived, dryRun: true,
    oiioii: () => assert.fail('dry-run must not call OiiOii'),
  });
  const dryRun = preview();
  assert.equal(dryRun.pointsSpent, 0);
  assert.equal(dryRun.nodesCount, 2);
  assert.deepEqual(dryRun.mapping.map(item => item.model_id), [90, 91]);
  assert.deepEqual(dryRun.mediaSummary.pendingZeroCostUploads.map(item => item.rel), [REFERENCE]);

  const refFile = path.join(toonsDir, REFERENCE);
  fs.appendFileSync(refFile, Buffer.from('changed'));
  assert.throws(() => preview(), /SHA-256 漂移/u);
  fs.writeFileSync(refFile, PNG);

  const oldComposition = readJson(compositionFile);
  oldComposition.nodes[1].generation_config.model_id = 91;
  fs.writeFileSync(compositionFile, JSON.stringify(oldComposition));

  function oiioii(args) {
    if (args[0] === 'points') return { ok: true, data: { points: 500 } };
    if (args[0] === 'upload') return { ok: true, data: { file_uri: 'hogi://image/test-storyboard.png' } };
    if (args[1] === 'assets') return { ok: true, data: { assets: [], count: 0 } };
    if (args[1] === 'open') return { ok: true, data: { url: 'https://oiioii.ai/space/ws-mock' } };
    if (args.slice(0, 3).join(' ') === 'workspace canvas create') {
      const payload = readJson(args[args.indexOf('--input') + 1]);
      assert.deepEqual(payload.nodes.map(node => node.generation_config.model_version), ['4.0', '4.0-prime']);
      assert.ok(payload.nodes.every(node => !Object.hasOwn(node.generation_config, 'model_id')));
      assert.equal(payload.nodes[1].references[0].uri, 'hogi://image/test-storyboard.png');
      return { ok: true, data: { groups: [], nodes: payload.nodes.map((node, i) => ({ client_id: node.client_id, asset_id: `asset-${i}` })) } };
    }
    assert.fail(`Unexpected OiiOii command: ${args.join(' ')}`);
  }

  const pushed = runBuildPipeline({ toonsDir, fromDerived, workspaceId: 'ws-mock', idempotencyKey: 'route-ep01-mock', oiioii });
  assert.equal(pushed.pointsSpent, 0);
  const ledger = readJson(resultFile);
  assert.match(ledger.derivedFrom, /@1\.0\.0$/u);
  assert.deepEqual(ledger.mapping.map(row => [row.model_id, row.oiioiiAssetId]), [[90, 'asset-0'], [91, 'asset-1']]);
  assert.match(readJson(compositionFile).nodes[1].prompt, /@图片1/u);

  ledger.mapping[0].status = 'running';
  fs.writeFileSync(resultFile, JSON.stringify(ledger));
  const updated = runBuildPipeline({
    toonsDir, fromDerived, updateExisting: true, syncPrompt: true, replaceEmpty: true,
    oiioii: args => {
      if (args[0] === 'points') return { ok: true, data: { points: 500 } };
      if (args[1] === 'assets') {
        return { ok: true, data: { assets: [
          { assetId: 'asset-0', status: 'running' },
          { assetId: 'asset-1', status: 'empty', prompt: '旧草稿', generation_config: { mcp_method_name: 'generate_video_wan', model_version: '4.0' } },
        ] } };
      }
      if (args.slice(0, 4).join(' ') === 'workspace canvas node update') {
        assert.equal(args[4], 'asset-1');
        assert.equal(args[args.indexOf('--model-id') + 1], '91');
        return { ok: true };
      }
      assert.fail(`Unexpected OiiOii command: ${args.join(' ')}`);
    },
  });
  assert.deepEqual(updated.updateResults.map(row => [row.action, row.assetId]), [['update', 'asset-1']]);
  assert.equal(readJson(resultFile).mapping[0].status, 'running');
});

test('改派已有空稿后保留台账，向原工作区仅提交新增镜头', t => {
  const { root, assetId, dir, toonsDir, fromDerived, resultFile, derived } = deriveEpisode(t);
  const assets = [];
  const createPayloads = [];
  const uploadCalls = [];
  function oiioii(args) {
    if (args[0] === 'points') return { ok: true, data: { points: 500 } };
    if (args[0] === 'upload') {
      uploadCalls.push(args[2]);
      return { ok: true, data: { file_uri: 'hogi://image/test-storyboard.png' } };
    }
    if (args[1] === 'assets') return { ok: true, data: { assets, count: assets.length } };
    if (args[1] === 'open') return { ok: true, data: { url: 'https://oiioii.ai/space/ws-mock' } };
    if (args.slice(0, 3).join(' ') === 'workspace canvas create') {
      assert.equal(args[3], 'ws-mock');
      const payload = readJson(args[args.indexOf('--input') + 1]);
      createPayloads.push(payload);
      const nodes = payload.nodes.map(node => ({ client_id: node.client_id, asset_id: `asset-${node.client_id}` }));
      assets.push(...nodes.map((node, index) => ({ ...payload.nodes[index], ...node, status: 'empty' })));
      return { ok: true, data: { groups: [], nodes } };
    }
    assert.fail(`Unexpected OiiOii command: ${args.join(' ')}`);
  }
  const push = (idempotencyKey, workspaceId) => runBuildPipeline({
    toonsDir, fromDerived, workspaceId, idempotencyKey, oiioii,
  });
  push('route-ep01-v1', 'ws-mock');
  const priorLedger = readJson(resultFile);
  const priorSpaceShot = priorLedger.mapping.find(row => row.seg === 'EP01-S02');
  const priorAnimeShot = priorLedger.mapping.find(row => row.seg === 'EP01-S03');

  const nextDerived = 运行项目(root, PROJECT, true, ctx => adoptEpisode(ctx, {
    assetId, version: '1.1.0', baseVersion: '1.0.0',
    memoryCanvas: readJson(path.resolve(dir, derived.画布文件)),
    shots: [
      SHOTS[0],
      { ...SHOTS[1], duration: 12, prompt: SHOTS[1].prompt.replace('38 秒', '12 秒') },
      SHOTS[2],
      {
        seg: 'EP01-S04', title: '纸灯浮起', duration: 6, contentProfile: '特效奇观',
        prompt: '6 秒，16:9，1080p。纸灯亮起，细微光粒沿灯罩向外散开。',
      },
    ],
  }));
  assert.equal(nextDerived.Toonflow镜数, 2);
  assert.equal(nextDerived.OiiOii镜数, 2);
  const nextCanvas = readJson(path.resolve(dir, nextDerived.画布文件));
  assert.ok(nextCanvas.nodes.some(node => node.type === 'remote-videoGenerationNode' && /EP01-S02/u.test(node.data.label)));
  const nextLedger = readJson(resultFile);
  const retired = nextLedger.mapping.find(row => row.seg === 'EP01-S02');
  const added = nextLedger.mapping.find(row => row.seg === 'EP01-S04');
  assert.equal(retired.status, 'superseded_empty');
  assert.equal(retired.oiioiiAssetId, priorSpaceShot.oiioiiAssetId);
  assert.equal(retired.client_id, priorSpaceShot.client_id);
  assert.notEqual(added.client_id, retired.client_id);
  assert.equal(nextLedger.mapping.find(row => row.seg === 'EP01-S03').oiioiiAssetId, priorAnimeShot.oiioiiAssetId);

  delete nextLedger.mapping.find(row => row.seg === 'EP01-S03').oiioiiAssetId;
  fs.writeFileSync(resultFile, JSON.stringify(nextLedger));
  const pushed = push('route-ep01-v2');
  assert.deepEqual(pushed.mapping.map(row => row.seg), ['EP01-S04']);
  assert.equal(pushed.nodesRecoveredCount, 1);
  assert.deepEqual(createPayloads[1].nodes.map(node => node.client_id), [added.client_id]);
  assert.equal(createPayloads[1].groups.length, 1);
  assert.deepEqual(createPayloads[1].groups[0].members, [{ client_node_id: added.client_id }]);
  assert.equal(uploadCalls.length, 1);
  assert.deepEqual(readJson(resultFile).mapping.map(row => [row.seg, row.oiioiiAssetId]), [
    ['EP01-S02', priorSpaceShot.oiioiiAssetId],
    ['EP01-S03', priorAnimeShot.oiioiiAssetId],
    ['EP01-S04', `asset-${added.client_id}`],
  ]);
  assert.equal(push('route-ep01-v2').mode, 'no_new_drafts');
  assert.equal(createPayloads.length, 2);
});

test('首次推送响应中断后，在已绑定的工作区核对草稿并补记台账', t => {
  const { toonsDir, fromDerived, resultFile } = deriveEpisode(t);
  let assets = [];
  let submitCount = 0;
  function oiioii(args) {
    if (args[0] === 'points') return { ok: true, data: { points: 500 } };
    if (args[1] === 'assets') return { ok: true, data: { assets } };
    if (args[0] === 'upload') return { ok: true, data: { file_uri: 'hogi://image/test-storyboard.png' } };
    if (args.slice(0, 3).join(' ') === 'workspace canvas create') {
      submitCount += 1;
      const { nodes } = readJson(args[args.indexOf('--input') + 1]);
      assets = nodes.map((node, index) => ({
        assetId: `asset-${index}`,
        status: 'empty',
        metadata: {
          title: node.title,
          'openApi.compositionClientId': node.client_id,
          'agentGen.mcpMethodName': node.generation_config.mcp_method_name,
          'agentGen.modelVersion': node.generation_config.model_version,
          'agentGen.aspectRatio': node.generation_config.ratio,
          'agentGen.resolution': node.generation_config.resolution,
          'agentGen.duration': String(node.generation_config.duration),
          'agentGen.prompt': node.prompt.replace(/@图片(\d+)/gu, (_, index) =>
            `[Image:${node.references[Number(index) - 1].uri.slice('hogi://'.length)}]`),
          'agentGen.referenceImages': JSON.stringify(node.references.map(ref => ref.uri)),
        },
      }));
      throw Error('模拟远端建成后连接中断');
    }
    assert.fail(`Unexpected OiiOii command: ${args.join(' ')}`);
  }
  const args = { toonsDir, fromDerived, idempotencyKey: 'route-ep01-retry', oiioii };
  assert.throws(() => runBuildPipeline({ ...args, workspaceId: 'ws-mock' }), /连接中断/u);
  const interrupted = readJson(resultFile);
  assert.equal(interrupted.workspaceId, 'ws-mock');
  assert.ok(interrupted.mapping.every(row => !row.oiioiiAssetId));

  const modelField = 'agentGen.modelVersion';
  const originalModel = assets[0].metadata[modelField];
  assets[0].metadata[modelField] = '4.0-prime';
  assert.throws(() => runBuildPipeline(args), /无法核实它与本次派生草稿一致/u);
  assert.deepEqual(readJson(resultFile), interrupted);
  assets[0].metadata[modelField] = originalModel;

  const recovered = runBuildPipeline(args);
  assert.equal(recovered.nodesRecoveredCount, 2);
  assert.equal(recovered.nodesCreatedCount, 0);
  assert.equal(submitCount, 1);
  assert.deepEqual(readJson(resultFile).mapping.map(row => row.oiioiiAssetId), ['asset-0', 'asset-1']);
});

test('远端客户端编号已属于另一镜头时，在上传或写入前阻断推送', t => {
  const { toonsDir, fromDerived, resultFile } = deriveEpisode(t);
  const ledger = readJson(resultFile);
  ledger.workspaceId = 'ws-mock';
  fs.writeFileSync(resultFile, JSON.stringify(ledger));
  const calls = [];
  assert.throws(() => runBuildPipeline({
    toonsDir, fromDerived, idempotencyKey: 'route-ep01-conflict',
    oiioii: args => {
      calls.push(args.slice(0, 3).join(' '));
      if (args[0] === 'points') return { ok: true, data: { points: 500 } };
      if (args[1] === 'assets') return {
        ok: true,
        data: { assets: [{ assetId: 'asset-conflict', client_id: ledger.mapping[0].client_id, title: 'EP01-S09｜另一个镜头' }] },
      };
      assert.fail(`Unexpected OiiOii command: ${args.join(' ')}`);
    },
  }), /拒绝覆盖其他镜头的草稿.*EP01-S09/u);
  assert.deepEqual(calls, ['points balance --json', 'workspace assets list']);
  assert.deepEqual(readJson(resultFile), ledger);
});

test('补拍原位更新保留尾镜与合拍的完整镜号，拒绝和原片或重名节点混用', t => {
  const { toonsDir, fromDerived, resultFile, compositionFile } = deriveEpisode(t);
  const ledger = readJson(resultFile);
  const comp = readJson(compositionFile);
  const assets = [];
  const preview = path.join(fromDerived, 'preview.json');
  for (const [index, seg] of ['EP01-S09尾', 'EP01-S14_16_合拍'].entries()) {
    const row = ledger.mapping[index];
    row.seg = seg;
    row.oiioiiAssetId = 'draft-' + index;
    comp.nodes.find(n => n.client_id === row.client_id).title = seg + '｜新版';
    assets.push({ assetId: row.oiioiiAssetId, status: 'empty', metadata: { title: seg + '｜旧版' } });
  }
  fs.writeFileSync(resultFile, JSON.stringify(ledger));
  fs.writeFileSync(compositionFile, JSON.stringify(comp));
  const check = () => {
    fs.writeFileSync(preview, JSON.stringify(assets));
    return runBuildPipeline({ toonsDir, fromDerived, dryRun: true, updateExisting: true,
      syncPrompt: true, replaceEmpty: true, existingAssetsFile: preview });
  };
  assert.deepEqual(check().updatePreview.map(row => row.assetId), ['draft-0', 'draft-1']);
  assets[0].metadata.title = 'EP01-S09｜原片';
  assert.throws(check, /拒绝覆盖其他镜头的草稿/u);
  assets[0].metadata.title = 'EP01-S09尾｜同名';
  assets.push({ ...assets[0], assetId: 'another-draft' });
  assert.equal(check().updatePreview[0].assetId, 'draft-0');
  ledger.mapping[0].seg = 'EP01-S09';
  fs.writeFileSync(resultFile, JSON.stringify(ledger));
  assert.throws(check, /拒绝覆盖其他镜头的草稿/u);
});
