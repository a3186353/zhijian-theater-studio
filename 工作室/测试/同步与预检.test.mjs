import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildSafeNodeUpdate,
  buildSlotMappings,
  collectCompositionPlan,
  convertPromptTags,
  isNodeNonEmptyOrSubmitted,
  mergeGenerationConfig,
  mergeNodeReferences,
  orderIncomingEdges,
  parseReferenceOrderKey,
  runBuildPipeline,
} from '../源码/build_oiioii_workspace.mjs';
import {
  checkOiioiiManifestAndRemote,
  checkToonflowCanvases,
  compileOiiOiiPromptTags,
  sha256Text,
  verifyAllSync,
  wavDurationSeconds,
} from '../源码/verify_all_sync.mjs';
import { runNewApiVideoPreflight } from '../源码/verify_newapivideo_preflight.mjs';
import { canonicalCanvasHash, checkToonflowWriteGuard } from '../源码/Toonflow写前校验.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE = path.join(ROOT, '工作室', '测试');
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=',
  'base64',
);

function makeWav(seconds, sampleRate = 8000) {
  const numSamples = Math.round(seconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function buildTempFixtureProject(prefix = '.同步测试-') {
  const temp = fs.mkdtempSync(path.join(BASE, prefix));
  fs.cpSync(path.join(ROOT, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
  for (const file of ['工作室/入口/工作室.mjs', '配置/提示词策略.json']) {
    fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(temp, file));
  }
  const projectId = 'SYNCTEST01';
  const initRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '初始化', '--项目', projectId, '--名称', '四端同步夹具', '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(initRes.status, 0, initRes.stderr);

  const projectDir = path.join(temp, '项目', projectId);
  const toonsDir = path.join(projectDir, '生产过程', '制作准备', '2026-11-21_Toonflow整理副本');
  const entryDir = path.join(toonsDir, 'OiiOii短段手点入口');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.mkdirSync(entryDir, { recursive: true });

  fs.writeFileSync(path.join(toonsDir, 'refs', 'scene.png'), PNG_1X1);
  fs.writeFileSync(path.join(toonsDir, 'refs', 'voice.wav'), makeWav(2.5));

  const shortPromptRaw = '雪夜独行 {{ref 1}}，低语 {{ref 2}}。';
  const longPromptRaw = '长段雪林 {{ref 1}}，闭口内心声 {{ref 2}}。';

  const canvas42 = {
    toonflowCanvas: true,
    nodes: [
      {
        id: 'img-1',
        type: 'remote-imageNode',
        position: { x: 0, y: 0 },
        data: { label: 'ref1', handles: [{ id: 'image', type: 'source', dataType: 'IMAGE' }], outputs: { image: { dataType: 'IMAGE', value: { url: 'refs/scene.png', mimeType: 'image/png' } } } },
      },
      {
        id: 'aud-1',
        type: 'remote-audioNode',
        position: { x: 0, y: 200 },
        data: { label: 'ref2', handles: [{ id: 'audio', type: 'source', dataType: 'AUDIO' }], outputs: { audio: { dataType: 'AUDIO', value: { url: 'refs/voice.wav', mimeType: 'audio/wav' } } } },
      },
      {
        id: 'vg-long',
        type: 'remote-videoGenerationNode',
        position: { x: 400, y: 0 },
        data: {
          label: 'EP2-SEG04｜长段测试',
          duration: 20,
          ratio: '16:9',
          resolution: '720p',
          generateAudio: false,
          model: '["newApiVideo","seedance2.5-301010-face"]',
          mode: '["imageReference:30","audioReference:10"]',
          prompt: longPromptRaw,
          promptModel: [[{ type: 'Write', text: longPromptRaw }]],
          referenceOrder: {
            in: [encodeURIComponent(JSON.stringify(['img-1', 'image'])), encodeURIComponent(JSON.stringify(['aud-1', 'audio']))],
          },
          handles: [{ id: 'in', type: 'target', dataType: 'IMAGE, VIDEO, AUDIO, STRING' }],
          outputs: {},
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'img-1', target: 'vg-long', sourceHandle: 'image', targetHandle: 'in' },
      { id: 'e2', source: 'aud-1', target: 'vg-long', sourceHandle: 'audio', targetHandle: 'in' },
    ],
  };
  fs.writeFileSync(path.join(toonsDir, '42 制作｜第2集.json'), JSON.stringify(canvas42, null, 2));

  // Separate short-segment source canvas for build_oiioii_workspace testing
  const shortCanvas = {
    toonflowCanvas: true,
    nodes: [
      canvas42.nodes[0],
      canvas42.nodes[1],
      {
        id: 'vg-short',
        type: 'remote-videoGenerationNode',
        position: { x: 400, y: 300 },
        data: {
          label: 'EP2-SEG05｜短段测试',
          duration: 12,
          ratio: '16:9',
          resolution: '720p',
          generateAudio: false,
          prompt: shortPromptRaw,
          referenceOrder: {
            in: [encodeURIComponent(JSON.stringify(['img-1', 'image'])), encodeURIComponent(JSON.stringify(['aud-1', 'audio']))],
          },
          outputs: {},
        },
      },
    ],
    edges: [
      { id: 'es1', source: 'img-1', target: 'vg-short', sourceHandle: 'image', targetHandle: 'in' },
      { id: 'es2', source: 'aud-1', target: 'vg-short', sourceHandle: 'audio', targetHandle: 'in' },
    ],
  };
  fs.writeFileSync(path.join(toonsDir, 'short_source.json'), JSON.stringify(shortCanvas, null, 2));

  const imgUri = 'hogi://image/test_scene_001.png';
  const audUri = 'hogi://audio/test_voice_001.wav';
  const uploadCache = { 'refs/scene.png': imgUri, 'refs/voice.wav': audUri };
  fs.writeFileSync(path.join(entryDir, 'oiioii_upload_cache.json'), JSON.stringify(uploadCache, null, 2));

  const compPrompt = '雪夜独行 @图片1，低语 @音频1。';
  const composition = {
    nodes: [
      {
        client_id: 'ep2_n4',
        type: 'video',
        title: 'EP2-SEG05｜短段测试（12s）',
        prompt: compPrompt,
        generation_config: {
          mcp_method_name: 'generate_video_seedance25',
          model_version: 'seedance2.5',
          ratio: '16:9',
          duration: 12,
          resolution: '720p',
        },
        references: [
          { kind: 'media', media_type: 'image', uri: imgUri },
          { kind: 'media', media_type: 'audio', uri: audUri },
        ],
      },
    ],
    groups: [{ client_id: 'grp_ep2', title: 'EP2', members: [{ client_node_id: 'ep2_n4' }] }],
  };
  fs.writeFileSync(path.join(entryDir, 'oiioii_composition.json'), JSON.stringify(composition, null, 2));

  const draftsResult = {
    workspaceId: 'ws-test-123',
    toonflowRemainingVgs: [
      { canvas: '42 制作｜第2集.json', id: 'vg-long', label: 'EP2-SEG04｜长段测试', dur: 20 },
    ],
    mapping: [
      {
        seg: 'EP2-SEG05',
        client_id: 'ep2_n4',
        ep: 'EP2',
        oiioiiAssetId: 'asset-ep2-seg05',
        status: 'empty',
        duration: 12,
        refUris: [imgUri, audUri],
        refLocalPaths: ['refs/scene.png', 'refs/voice.wav'],
      },
    ],
  };
  fs.writeFileSync(path.join(entryDir, 'oiioii_drafts_result.json'), JSON.stringify(draftsResult, null, 2));

  const checklistMd = [
    '# 备稿清单',
    '',
    '### ep2_n4｜EP2-SEG05｜短段测试（12s）',
    '- **OiiOii Asset ID**：`asset-ep2-seg05`',
    '- `@图片1`：`refs/scene.png`（`hogi://image/test_scene_001.png`）',
    '- `@音频1`：`refs/voice.wav`（`hogi://audio/test_voice_001.wav`）',
    '',
    '```text',
    compPrompt,
    '```',
    '',
    '### EP2-SEG04（`20s`｜画布 `42`｜节点 `vg-long`）',
    '',
    '```text',
    longPromptRaw,
    '```',
  ].join('\n');
  fs.writeFileSync(path.join(entryDir, '00_清单.md'), checklistMd);

  return { temp, projectId, projectDir, toonsDir, entryDir, imgUri, audUri, compPrompt, longPromptRaw };
}

test('build_oiioii_workspace 槽序、标签转换、增量保护与 dry-run 演练', () => {
  const { temp, toonsDir } = buildTempFixtureProject('.build-');
  try {
    assert.deepEqual(parseReferenceOrderKey(encodeURIComponent(JSON.stringify(['n1', 'image']))), {
      source: 'n1',
      sourceHandle: 'image',
    });
    const fakeNode = { id: 'vg', data: { referenceOrder: { in: [['n2', 'audio'], ['n1', 'image']].map(t => encodeURIComponent(JSON.stringify(t))) } } };
    const ordered = orderIncomingEdges(fakeNode, [
      { id: 'e1', source: 'n1', target: 'vg', sourceHandle: 'image', targetHandle: 'in' },
      { id: 'e2', source: 'n2', target: 'vg', sourceHandle: 'audio', targetHandle: 'in' },
    ]);
    assert.deepEqual(ordered.map(e => e.source), ['n2', 'n1']);

    const slots = buildSlotMappings([
      { mediaType: 'image', rel: 'a.png' },
      { mediaType: 'audio', rel: 'b.wav' },
      { mediaType: 'image', rel: 'c.png' },
    ]);
    assert.equal(convertPromptTags('看{{ref 1}}听{{ref 2}}再看{{ref 3}}', slots), '看@图片1听@音频1再看@图片2');
    assert.throws(() => convertPromptTags('{{ref 9}}', slots), /only 3 incoming/);

    // Protection on non-empty remote nodes
    assert.equal(isNodeNonEmptyOrSubmitted({ status: 'completed' }).nonEmpty, true);
    assert.equal(isNodeNonEmptyOrSubmitted({ status: 'empty' }).nonEmpty, false);
    const skipDecision = buildSafeNodeUpdate(
      { assetId: 'a1', status: 'succeeded', uri: 'hogi://video/done.mp4' },
      { client_id: 'ep2_n4', references: [], generation_config: {} },
    );
    assert.equal(skipDecision.action, 'skip_non_empty');

    // Merge preserves existing reference order and fills missing config
    const mergedRefs = mergeNodeReferences(
      [{ kind: 'media', media_type: 'image', uri: 'hogi://image/old.png' }],
      [{ kind: 'media', media_type: 'image', uri: 'hogi://image/old.png' }, { kind: 'media', media_type: 'audio', uri: 'hogi://audio/new.wav' }],
    );
    assert.equal(mergedRefs.length, 2);
    const mergedCfg = mergeGenerationConfig({ duration: 10 }, { duration: 12, ratio: '16:9' });
    assert.equal(mergedCfg.duration, 10);
    assert.equal(mergedCfg.ratio, '16:9');

    const plan = collectCompositionPlan({
      toonsDir,
      files: [{ ep: 'ep2', title: 'EP2', file: 'short_source.json' }],
      cache: {},
      dryRun: true,
    });
    assert.equal(plan.nodes.length, 1);
    assert.equal(plan.nodes[0].prompt, '雪夜独行 @图片1，低语 @音频1。');

    const dryOut = runBuildPipeline({
      toonsDir,
      files: [{ ep: 'ep2', title: 'EP2', file: 'short_source.json' }],
      dryRun: true,
    });
    assert.equal(dryOut.pointsSpent, 0);
    assert.equal(dryOut.mediaSummary.imagesCached, 1);
    assert.equal(dryOut.mediaSummary.audiosCached, 1);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('verify_all_sync 拦截时长、提示词哈希、图音 ID 漂移及净词/超长音频风险', () => {
  const { temp, toonsDir, imgUri, audUri, compPrompt } = buildTempFixtureProject('.sync-');
  try {
    assert.equal(wavDurationSeconds(path.join(toonsDir, 'refs', 'voice.wav')), 2.5);
    const liveOk = [
      {
        assetId: 'asset-ep2-seg05',
        status: 'empty',
        metadata: {
          'agentGen.duration': 12,
          'agentGen.prompt': compileOiiOiiPromptTags(compPrompt, [imgUri, audUri]),
          'agentGen.referenceImages': JSON.stringify([imgUri]),
          'agentGen.referenceAudios': JSON.stringify([audUri]),
        },
      },
    ];
    const okReport = verifyAllSync({
      toonsDir,
      oiioii: args => {
        if (args[0] === 'points') return { ok: true, data: { points: 1000 } };
        return { ok: true, data: { assets: liveOk } };
      },
    });
    assert.equal(okReport.允许手点, true, JSON.stringify(okReport.错误));
    assert.equal(okReport.状态, 'checked');

    // 1. Duration mismatch blocks
    const badDurLive = structuredClone(liveOk);
    badDurLive[0].metadata['agentGen.duration'] = 8;
    const durFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badDurLive } }),
    });
    assert.equal(durFail.允许手点, false);
    assert.match(durFail.错误.join('\n'), /duration=8 != local 12/);

    // 2. Prompt hash mismatch blocks
    const badPromptLive = structuredClone(liveOk);
    badPromptLive[0].metadata['agentGen.prompt'] += ' 多了一句';
    const promptFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badPromptLive } }),
    });
    assert.equal(promptFail.允许手点, false);
    assert.match(promptFail.错误.join('\n'), /prompt SHA256/);

    // 3. Reference image/audio ID mismatch blocks
    const badRefLive = structuredClone(liveOk);
    badRefLive[0].metadata['agentGen.referenceAudios'] = JSON.stringify(['hogi://audio/wrong.wav']);
    const refFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badRefLive } }),
    });
    assert.equal(refFail.允许手点, false);
    assert.match(refFail.错误.join('\n'), /reference IDs\/order mismatch/);

    // 4. Audio > 15s and leaked meta terms fail Toonflow canvas check
    const tooLong = checkToonflowCanvases({
      toonsDir,
      durationReader: () => 16.0,
    });
    assert.equal(tooLong.ok, false);
    assert.match(tooLong.errors.join('\n'), /> 15s/);

    const badOiioiiMeta = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [{ seg: 'X', client_id: 'c1', oiioiiAssetId: 'id1', status: 'empty', duration: 8, refUris: [imgUri] }],
      },
      composition: {
        nodes: [{ client_id: 'c1', prompt: '严格禁止蜡像感，交由后期叠放字幕', generation_config: { duration: 8 }, references: [{ uri: imgUri }] }],
      },
      uploadCache: { 'refs/scene.png': imgUri },
    });
    assert.equal(badOiioiiMeta.ok, false);
    assert.match(badOiioiiMeta.errors.join('\n'), /leaked meta\/negative/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('verify_newapivideo_preflight 离线拦截请求并检验多部分附件与负向开关', async () => {
  const { temp, toonsDir } = buildTempFixtureProject('.preflight-');
  try {
    const out = await runNewApiVideoPreflight({
      workspaceDir: toonsDir,
      canvases: ['42 制作｜第2集.json'],
    });
    assert.equal(out.ok, true);
    assert.equal(out.totalNodes, 1);
    assert.equal(out.results[0].imgs, 1);
    assert.equal(out.results[0].auds, 1);
    assert.equal(out.results[0].audDurSum, 2.5);
    assert.equal(out.negativeCheck.passed, true);

    // Unresolved {{ref 9}} fails preflight
    const brokenCanvasPath = path.join(toonsDir, '42 制作｜第2集.json');
    const brokenCanvas = JSON.parse(fs.readFileSync(brokenCanvasPath, 'utf8'));
    brokenCanvas.nodes.find(n => n.id === 'vg-long').data.prompt = '错误标签 {{ref 9}}';
    fs.writeFileSync(brokenCanvasPath, JSON.stringify(brokenCanvas));
    await assert.rejects(
      () => runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['42 制作｜第2集.json'] }),
      /Unresolved template ref|PREFLIGHT FAILED/,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Toonflow 写前哈希校验在磁盘与内存一致时放行，不一致时拦截并列出差异', () => {
  const { temp, toonsDir } = buildTempFixtureProject('.guard-');
  try {
    const diskPath = path.join(toonsDir, '42 制作｜第2集.json');
    const diskJson = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    const memMatching = {
      nodes: diskJson.nodes.map(n => ({
        id: n.id,
        type: n.type,
        position: n.position,
        ports: n.data.handles,
        outputs: n.data.outputs,
        data: { ...n.data, selected: true }, // transient VueFlow flag ignored
      })),
      edges: structuredClone(diskJson.edges),
    };
    const okGuard = checkToonflowWriteGuard({ diskPath, memoryCanvas: memMatching });
    assert.equal(okGuard.状态, 'checked');
    assert.equal(okGuard.允许写入, true);
    assert.equal(okGuard.diskGraphHash, canonicalCanvasHash(diskJson).sha256);

    // Memory drift detected
    const memDrifted = structuredClone(memMatching);
    memDrifted.nodes[2].data.duration = 25;
    const driftGuard = checkToonflowWriteGuard({ diskPath, memoryCanvas: memDrifted });
    assert.equal(driftGuard.状态, 'blocked');
    assert.equal(driftGuard.允许写入, false);
    assert.match(driftGuard.提示, /不一致/);
    assert.deepEqual(driftGuard.差异.内容变更节点, ['vg-long']);

    // External disk hash drift detected
    const staleBaseline = checkToonflowWriteGuard({
      diskPath,
      memoryCanvas: memMatching,
      expectedDiskSha256: createHash('sha256').update('old').digest('hex'),
    });
    assert.equal(staleBaseline.状态, 'blocked');
    assert.match(staleBaseline.结论, /外部修改/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('studio sync --check CLI 端到端核验主源并阻断清单漂移', () => {
  const { temp, projectId, entryDir } = buildTempFixtureProject('.cli-sync-');
  try {
    const runSync = (extra = []) => spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), 'sync', '--check', '--offline', '--项目', projectId, '--json', ...extra],
      { cwd: temp, encoding: 'utf8', windowsHide: true },
    );

    const passRun = runSync();
    assert.equal(passRun.status, 0, passRun.stderr || passRun.stdout);
    const passJson = JSON.parse(passRun.stdout);
    assert.equal(passJson.成功, true);
    assert.equal(passJson.结果.允许手点, true);

    // Mutate checklist duration -> CLI must block with exit code 1
    const mdPath = path.join(entryDir, '00_清单.md');
    fs.writeFileSync(mdPath, fs.readFileSync(mdPath, 'utf8').replace('（12s）', '（9s）'));
    const failRun = runSync();
    assert.equal(failRun.status, 1);
    const failJson = JSON.parse(failRun.stdout);
    assert.equal(failJson.成功, false);
    assert.equal(failJson.结果.允许手点, false);
    assert.match(failJson.结果.错误.join('\n'), /duration=9s != 12s/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
