import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_EPISODE_FILES,
  collectCompositionPlan,
  loadProjectOiioiiDefaults,
  orderIncomingEdges,
  resolveEpisodeFiles,
  resolveSourceOutput,
  runBuildPipeline,
  runOiioii,
} from '../源码/build_oiioii_workspace.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE = path.join(ROOT, '工作室', '测试');
const CLI_PATH = path.join(ROOT, '工作室', '源码', 'build_oiioii_workspace.mjs');
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=',
  'base64',
);

function makeTempWorkspace({ withPolicy = false, policyOverrides = null } = {}) {
  const temp = fs.mkdtempSync(path.join(BASE, '.oiioii-args-'));
  const projDir = path.join(temp, '项目', 'NEWSHOW');
  const toonsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.mkdirSync(path.join(toonsDir, 'OiiOii短段手点入口'), { recursive: true });
  fs.writeFileSync(path.join(toonsDir, 'refs', 'scene.png'), PNG_1X1);

  const canvasObj = {
    toonflowCanvas: true,
    nodes: [
      {
        id: 'img-1',
        type: 'remote-imageNode',
        position: { x: 0, y: 0 },
        data: {
          label: '参考图',
          handles: [{ id: 'image', type: 'source', dataType: 'IMAGE' }],
          outputs: { image: { dataType: 'IMAGE', value: { url: 'refs/scene.png', mimeType: 'image/png' } } },
        },
      },
      {
        id: 'vg-1',
        type: 'remote-videoGenerationNode',
        position: { x: 300, y: 0 },
        data: {
          label: 'EP1-S01｜开场短镜',
          duration: 8,
          ratio: '16:9',
          resolution: '1080p',
          prompt: '雪夜 {{ref 1}}，微风掠过。',
          referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img-1', 'image']))] },
          outputs: {},
        },
      },
    ],
    edges: [{ id: 'e1', source: 'img-1', target: 'vg-1', sourceHandle: 'image', targetHandle: 'in' }],
  };
  fs.writeFileSync(path.join(toonsDir, '11_第一集.json'), JSON.stringify(canvasObj, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(toonsDir, 'OiiOii短段手点入口', 'oiioii_upload_cache.json'),
    JSON.stringify({ 'refs/scene.png': 'hogi://image/newshow_scene_1.png' }, null, 2),
    'utf8',
  );

  if (withPolicy) {
    fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '配置', '同步规则.json'),
      JSON.stringify({
        aspectRatio: '16:9',
        oiioiiDefaults: policyOverrides || {
          targetWsName: 'NEWSHOW｜第一至二集短段台',
          search: 'NEWSHOW',
          idempotencyKey: 'newshow-ep1-2-v1',
          episodeFiles: [
            { ep: 'ep1', title: '第1集｜短段', file: '11_第一集.json' },
            { ep: 'ep2', title: '第2集｜短段', file: '12_第二集.json' },
          ],
        },
      }, null, 2),
      'utf8',
    );
  }

  return { temp, projDir, toonsDir };
}

test('build_oiioii_workspace 导出兼容与零 IP004 硬编码默认值验证', async () => {
  assert.equal(typeof orderIncomingEdges, 'function');
  assert.equal(typeof resolveSourceOutput, 'function');
  assert.equal(typeof runOiioii, 'function');
  assert.deepEqual(DEFAULT_EPISODE_FILES, []);

  // 下游消费方（verify_all_sync / verify_newapivideo_preflight / 盲审打包与回填）可正常导入兼容符号
  const syncMod = await import('../源码/verify_all_sync.mjs');
  const preflightMod = await import('../源码/verify_newapivideo_preflight.mjs');
  const blindMod = await import('../源码/盲审打包与回填.mjs');
  assert.equal(typeof syncMod.verifyAllSync, 'function');
  assert.equal(typeof preflightMod.runNewApiVideoPreflight, 'function');
  assert.equal(typeof blindMod.导出分镜盲审包, 'function');

  // IP004 的历史默认值已迁入其 配置/同步规则.json
  const ip004Toons = path.join(ROOT, '项目', 'IP004', '生产过程', '制作准备', 'Toonflow工作区');
  const ip004Defaults = loadProjectOiioiiDefaults(ip004Toons);
  assert.equal(ip004Defaults.search, '前五集');
  assert.equal(ip004Defaults.idempotencyKey, 'ip004-ep1-5-short-drafts-v2-audio');
  assert.equal(ip004Defaults.episodeFiles.length, 5);
});

test('build_oiioii_workspace 缺失参数时给出清晰中文报错（不回退 IP004 硬编码）', () => {
  const { temp, toonsDir } = makeTempWorkspace({ withPolicy: false });
  try {
    assert.throws(
      () => collectCompositionPlan({ toonsDir, dryRun: true }),
      /缺少目标分集画布清单/,
    );

    assert.throws(
      () => runBuildPipeline({ toonsDir, files: [{ ep: 'ep1', title: 'EP1', file: '11_第一集.json' }], dryRun: false }),
      /缺少 OiiOii 工作区搜索关键词（--search）/,
    );

    assert.throws(
      () => runBuildPipeline({
        toonsDir,
        files: [{ ep: 'ep1', title: 'EP1', file: '11_第一集.json' }],
        search: 'NEWSHOW',
        dryRun: false,
      }),
      /缺少目标 OiiOii 工作区名称（--target-ws-name）/,
    );

    assert.throws(
      () => runBuildPipeline({
        toonsDir,
        files: [{ ep: 'ep1', title: 'EP1', file: '11_第一集.json' }],
        workspaceId: 'ws-explicit',
        dryRun: false,
      }),
      /缺少幂等键（--idempotency-key）/,
    );

    // CLI 缺 --toons-dir
    const noDir = spawnSync(process.execPath, [CLI_PATH], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    assert.equal(noDir.status, 1);
    assert.match(noDir.stderr, /缺少必需参数 --toons-dir/);

    // CLI 无配置且缺 --episode
    const noEp = spawnSync(process.execPath, [CLI_PATH, '--toons-dir', toonsDir, '--dry-run'], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(noEp.status, 1);
    assert.match(noEp.stderr, /缺少目标分集画布清单/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('build_oiioii_workspace 支持显式传参（--episode/--search/--target-ws-name/--idempotency-key）与从 同步规则.json 读取', () => {
  // 1. 无 同步规则.json 时通过显式参数完成 dry-run 与模拟创建
  const { temp: t1, toonsDir: d1 } = makeTempWorkspace({ withPolicy: false });
  try {
    const cliDry = spawnSync(
      process.execPath,
      [CLI_PATH, '--toons-dir', d1, '--episode', 'ep1:11_第一集.json', '--dry-run'],
      { cwd: ROOT, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(cliDry.status, 0, cliDry.stderr);
    const parsedDry = JSON.parse(cliDry.stdout);
    assert.equal(parsedDry.dryRun, true);
    assert.equal(parsedDry.pointsSpent, 0);
    assert.equal(parsedDry.nodesCount, 1);

    const calls = [];
    const mockCreate = args => {
      calls.push(args);
      if (args[0] === 'points') return { ok: true, data: { points: 500 } };
      if (args[0] === 'workspaces' && args[1] === 'list') return { ok: true, data: { workspaces: [] } };
      if (args[0] === 'workspace' && args[1] === 'create') return { ok: true, data: { workspace_id: 'ws-new-1' } };
      if (args[0] === 'workspace' && args[1] === 'canvas' && args[2] === 'create') {
        return { ok: true, data: { nodes: [{ client_id: 'ep1_n1', asset_id: 'asset-new-1' }], groups: [{ id: 'g1' }] } };
      }
      if (args[0] === 'workspace' && args[1] === 'open') return { ok: true, data: { url: 'https://oiioii.ai/space/ws-new-1' } };
      if (args[0] === 'workspace' && args[1] === 'assets') return { ok: true, data: { count: 1, assets: [] } };
      throw new Error(`Unexpected cli args: ${args.join(' ')}`);
    };

    const created = runBuildPipeline({
      toonsDir: d1,
      episode: 'ep1:11_第一集.json',
      search: '自定义新剧搜词',
      targetWsName: '自定义新剧工作台',
      idempotencyKey: 'custom-newshow-key-1',
      stripToonflowVg: false,
      oiioii: mockCreate,
    });
    assert.equal(created.workspaceId, 'ws-new-1');
    assert.equal(created.workspaceName, '自定义新剧工作台');
    const listCall = calls.find(c => c[0] === 'workspaces' && c[1] === 'list');
    assert.ok(listCall.includes('自定义新剧搜词'));
    assert.ok(!listCall.includes('前五集'));
    const canvasCreateCall = calls.find(c => c[0] === 'workspace' && c[1] === 'canvas');
    assert.ok(canvasCreateCall.includes('custom-newshow-key-1'));
    assert.ok(!canvasCreateCall.includes('ip004-ep1-5-short-drafts-v2-audio'));
  } finally {
    fs.rmSync(t1, { recursive: true, force: true });
  }

  // 2. 从项目 配置/同步规则.json 的 oiioiiDefaults 读取默认值，并支持 --episode 过滤
  const { temp: t2, toonsDir: d2 } = makeTempWorkspace({ withPolicy: true });
  try {
    const filtered = resolveEpisodeFiles({
      episode: 'ep1',
      defaults: loadProjectOiioiiDefaults(d2),
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].file, '11_第一集.json');

    assert.throws(
      () => resolveEpisodeFiles({ episode: 'ep99', defaults: loadProjectOiioiiDefaults(d2) }),
      /未找到分集 "ep99" 的画布配置/,
    );

    const calls = [];
    const resFromPolicy = runBuildPipeline({
      toonsDir: d2,
      stripToonflowVg: false,
      oiioii: args => {
        calls.push(args);
        if (args[0] === 'points') return { ok: true, data: { points: 800 } };
        if (args[0] === 'workspaces') return { ok: true, data: { workspaces: [] } };
        if (args[0] === 'workspace' && args[1] === 'create') return { ok: true, data: { workspace_id: 'ws-policy-1' } };
        if (args[0] === 'workspace' && args[1] === 'canvas') {
          return { ok: true, data: { nodes: [{ client_id: 'ep1_n1', asset_id: 'asset-p1' }], groups: [] } };
        }
        if (args[0] === 'workspace' && args[1] === 'open') return { ok: true, data: { url: 'https://oiioii.ai/space/ws-policy-1' } };
        if (args[0] === 'workspace' && args[1] === 'assets') return { ok: true, data: { count: 1, assets: [] } };
        throw new Error(`Unexpected cli args: ${args.join(' ')}`);
      },
    });
    assert.equal(resFromPolicy.workspaceName, 'NEWSHOW｜第一至二集短段台');
    assert.ok(calls.find(c => c[0] === 'workspaces').includes('NEWSHOW'));
    assert.ok(calls.find(c => c[0] === 'workspace' && c[1] === 'canvas').includes('newshow-ep1-2-v1'));
  } finally {
    fs.rmSync(t2, { recursive: true, force: true });
  }
});
