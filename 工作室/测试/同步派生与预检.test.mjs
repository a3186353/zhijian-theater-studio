import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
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
  stripMigratedVgNodes,
} from '../源码/分集派生与核验.mjs';
import {
  buildLeakedMetaRegex,
  checkOiioiiManifestAndRemote,
  checkToonflowCanvases,
  compileOiiOiiPromptTags,
  DEFAULT_EPISODE_CANVAS_RE,
  DEFAULT_LEAKED_META_RE,
  findFragmentSecondRanges,
  isClear4ViewPath,
  isEpisodeOrActiveVideoCanvas,
  sha256Text,
  verifyAllSync,
  wavDurationSeconds,
} from '../源码/同步检查.mjs';
import {
  DEFAULT_LEAKED_META_RE as PREFLIGHT_LEAKED_META_RE,
  runNewApiVideoPreflight,
} from '../源码/同步检查.mjs';
import { canonicalCanvasHash, checkToonflowWriteGuard, guardToonflowMcpWrite } from '../源码/Toonflow写前校验.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE = os.tmpdir();
import { DEFAULT_EPISODE_FILES, loadProjectOiioiiDefaults, resolveEpisodeFiles, resolveEpisodeShotVideoRoute, resolveSourceOutput, runOiioii, 派生采用分集产物, routeVideoShotPlatform, describeEffectiveEpisodeRouting } from '../源码/分集派生与核验.mjs';
import { 同步检查, checkHandoffSheets, LEAKED_META_WORDS, MAX_REF_AUDIO_SECONDS, pickOiioiiChecklistMarkdowns, validatePromptLength } from '../源码/同步检查.mjs';
import { DEFAULT_PROMPT_POLICY } from '../源码/镜头正文.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { evaluateStageAssetRules, extractShotStageMetadata } from '../源码/连戏与批处理门禁.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 精确版本, 采用版本 } from '../源码/资产.mjs';
import { 文件摘要 } from '../源码/存储.mjs';
const OIIOII_CLI_PATH = path.join(ROOT, '工作室', '源码', '分集派生与核验.mjs');
const STUDIO_CLI_PATH = path.join(ROOT, '工作室', '入口', '工作室.mjs');
const PNG_300X300 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAASwAAAEsAQAAAABRBrPYAAAAIklEQVR42u3BMQEAAADCoPVPbQo/oAAAAAAAAAAAAAAAeBkttAABAZVTBAAAAABJRU5ErkJggg==',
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
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '初始化', '--项目', projectId, '--名称', '四端同步夹具', '--画幅', '16:9', '--主力模型', 'legacy', '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(initRes.status, 0, initRes.stderr);

  const projectDir = path.join(temp, '项目', projectId);
  const syncRulePath = path.join(projectDir, '配置', '同步规则.json');
  const syncRuleObj = JSON.parse(fs.readFileSync(syncRulePath, 'utf8'));
  syncRuleObj.oiioiiPrimaryModel = 'magi-2';
  fs.writeFileSync(syncRulePath, JSON.stringify(syncRuleObj, null, 2) + '\n', 'utf8');
  const toonsDir = path.join(projectDir, '生产过程', '制作准备', '2026-11-21_Toonflow整理副本');
  const entryDir = path.join(toonsDir, 'OiiOii短段手点入口');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.mkdirSync(entryDir, { recursive: true });

  fs.writeFileSync(path.join(toonsDir, 'refs', 'scene.png'), PNG_300X300);
  fs.writeFileSync(path.join(toonsDir, 'refs', 'voice.wav'), makeWav(2.5));
  fs.writeFileSync(path.join(projectDir, '生产过程', '制作准备', '静帧验收记录.json'), JSON.stringify({
    records: [{ sha256: 文件摘要(path.join(toonsDir, 'refs', 'scene.png')).sha256, status: 'approved', reviewer: 'fixture-review', note: '测试静态参考图已核' }],
  }), 'utf8');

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

  // 先登记并采用包含 EP01 集末状态的 STATE-001@1.0.0（供非首集 EP02 绑定前集末态基线）
  const settingDir = path.join(projectDir, '制作资料', '剧情与设定');
  fs.mkdirSync(settingDir, { recursive: true });
  const stateRel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
  const stateContent = [
    '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP01 | 1.0.0 | 雪林开局 | 搭棚取暖 | 未知外界 | 积分 50 | 深灰冬装 |',
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(projectDir, stateRel), stateContent, 'utf8');
  const regStateReqRel = 'reg_state.json';
  fs.writeFileSync(path.join(projectDir, regStateReqRel), JSON.stringify({ 类型: 'STATE', 标题: '状态台账', 幂等键: 'synctest-state' }), 'utf8');
  const regStateRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '登记资产', '--项目', projectId, '--请求', regStateReqRel, '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(regStateRes.status, 0, regStateRes.stderr);
  const stateAssetId = JSON.parse(regStateRes.stdout).结果.资产编号;
  const saveStateReqRel = 'save_state.json';
  fs.writeFileSync(
    path.join(projectDir, saveStateReqRel),
    JSON.stringify({
      资产编号: stateAssetId,
      版本号: '1.0.0',
      幂等键: 'synctest-state-v1',
      资产正文对象: {
        project_id: projectId,
        asset_id: stateAssetId,
        version: '1.0.0',
        type: 'STATE',
        refs: [],
        data: {
          format: 'markdown',
          source_file: stateRel,
          sha256: createHash('sha256').update(stateContent, 'utf8').digest('hex'),
          content: stateContent,
        },
      },
    }),
    'utf8',
  );
  const saveStateRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '保存版本', '--项目', projectId, '--请求', saveStateReqRel, '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(saveStateRes.status, 0, saveStateRes.stderr);
  const adoptStateReqRel = 'adopt_state.json';
  fs.writeFileSync(
    path.join(projectDir, adoptStateReqRel),
    JSON.stringify({ 资产编号: stateAssetId, 版本号: '1.0.0', 依据: '同步夹具前集状态采用', 幂等键: 'synctest-state-adopt' }),
    'utf8',
  );
  const adoptStateRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '质检', '采用', '--项目', projectId, '--请求', adoptStateReqRel, '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(adoptStateRes.status, 0, adoptStateRes.stderr);

  // 为 SYNCTEST01 登记并采用 EP-001@1.0.0（绑定 EP2-SEG04 20s 与 EP2-SEG05 12s，供 studio sync --check 从采用清单起查）
  const regEpRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '登记资产', '--项目', projectId, '--请求', (() => {
      const reqRel = 'reg_ep.json';
      fs.writeFileSync(path.join(projectDir, reqRel), JSON.stringify({ 类型: 'EP', 标题: '第2集分镜清单', 幂等键: 'synctest-ep2' }), 'utf8');
      return reqRel;
    })(), '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(regEpRes.status, 0, regEpRes.stderr);
  const epAssetId = JSON.parse(regEpRes.stdout).结果.资产编号;

  const scriptRel = '制作资料/剧本/第2集/EP02_剧本.md';
  fs.mkdirSync(path.join(projectDir, '制作资料', '剧本', '第2集'), { recursive: true });
  const scriptBody = '# 第 2 集《雪林测试》\n## 场 1｜雪林 · 夜\n雪夜独行，风雪掠过松枝。\n';
  fs.writeFileSync(path.join(projectDir, scriptRel), scriptBody, 'utf8');
  const scriptSha = createHash('sha256').update(scriptBody, 'utf8').digest('hex');

  const saveEpRel = 'save_ep.json';
  fs.writeFileSync(
    path.join(projectDir, saveEpRel),
    JSON.stringify({
      资产编号: epAssetId,
      版本号: '1.0.0',
      幂等键: 'synctest-ep2-v1',
      资产正文对象: {
        project_id: projectId,
        asset_id: epAssetId,
        version: '1.0.0',
        type: 'EP',
        refs: [{ asset_id: stateAssetId, version: '1.0.0', role: '前集末态基线' }],
        data: {
          episode: 'EP02',
          script_file: scriptRel,
          script_sha256: scriptSha,
          prev_state: { asset_id: stateAssetId, version: '1.0.0' },
          canvas_file: '42 制作｜第2集.json',
          oiioii_dir: 'OiiOii短段手点入口',
          shots: [
            {
              seg: 'EP2-SEG04',
              title: 'EP2-SEG04｜长段测试',
              duration: 20,
              resolution: '720p',
              prompt: longPromptRaw,
              refs: [
                { tag: '@图片1', mediaType: 'image', rel: 'refs/scene.png' },
                { tag: '@音频1', mediaType: 'audio', rel: 'refs/voice.wav' },
              ],
            },
            {
              seg: 'EP2-SEG05',
              title: 'EP2-SEG05｜短段测试',
              duration: 12,
              resolution: '720p',
              prompt: compPrompt,
              refs: [
                { tag: '@图片1', mediaType: 'image', rel: 'refs/scene.png' },
                { tag: '@音频1', mediaType: 'audio', rel: 'refs/voice.wav' },
              ],
            },
          ],
        },
      },
    }),
    'utf8',
  );
  const saveEpRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '保存版本', '--项目', projectId, '--请求', saveEpRel, '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(saveEpRes.status, 0, saveEpRes.stderr);

  const adoptEpRel = 'adopt_ep.json';
  fs.writeFileSync(
    path.join(projectDir, adoptEpRel),
    JSON.stringify({ 资产编号: epAssetId, 版本号: '1.0.0', 依据: '同步夹具基线采用', 幂等键: 'synctest-ep2-adopt' }),
    'utf8',
  );
  const adoptEpRes = spawnSync(
    process.execPath,
    [path.join(temp, '工作室/入口/工作室.mjs'), '质检', '采用', '--项目', projectId, '--请求', adoptEpRel, '--json'],
    { cwd: temp, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(adoptEpRes.status, 0, adoptEpRes.stderr);

  return { temp, projectId, projectDir, toonsDir, entryDir, imgUri, audUri, compPrompt, longPromptRaw, shortCanvas };
}

test('build_oiioii_workspace 槽序、标签转换、增量保护与 dry-run 演练', () => {
  const { temp, toonsDir, shortCanvas } = buildTempFixtureProject('.build-');
  try {
    fs.writeFileSync(path.join(toonsDir, 'short_source.json'), JSON.stringify(shortCanvas, null, 2));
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
    assert.equal(okReport.技术核验通过, true, JSON.stringify(okReport.错误));
    assert.equal(okReport.状态, 'checked');

    // 1. Duration mismatch blocks
    const badDurLive = structuredClone(liveOk);
    badDurLive[0].metadata['agentGen.duration'] = 8;
    const durFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badDurLive } }),
    });
    assert.equal(durFail.技术核验通过, false);
    assert.match(durFail.错误.join('\n'), /duration=8 != local 12/);

    // 2. Prompt hash mismatch blocks
    const badPromptLive = structuredClone(liveOk);
    badPromptLive[0].metadata['agentGen.prompt'] += ' 多了一句';
    const promptFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badPromptLive } }),
    });
    assert.equal(promptFail.技术核验通过, false);
    assert.match(promptFail.错误.join('\n'), /prompt SHA256/);

    // 3. Reference image/audio ID mismatch blocks
    const badRefLive = structuredClone(liveOk);
    badRefLive[0].metadata['agentGen.referenceAudios'] = JSON.stringify(['hogi://audio/wrong.wav']);
    const refFail = verifyAllSync({
      toonsDir,
      oiioii: args => (args[0] === 'points' ? { data: { points: 1000 } } : { data: { assets: badRefLive } }),
    });
    assert.equal(refFail.技术核验通过, false);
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

    const badDanmakuVoice = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [{ seg: 'X2', client_id: 'c2', oiioiiAssetId: 'id2', status: 'empty', duration: 8, refUris: [imgUri] }],
      },
      composition: {
        nodes: [{ client_id: 'c2', prompt: '雪林中景，观众字幕浮现，提示词要求后期配音并留字幕安全区。', generation_config: { duration: 8 }, references: [{ uri: imgUri }] }],
      },
      uploadCache: { 'refs/scene.png': imgUri },
    });
    assert.equal(badDanmakuVoice.ok, false);
    assert.match(badDanmakuVoice.errors.join('\n'), /leaked meta\/negative/);

    const okLiveCrowd = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [{ seg: 'X3', client_id: 'c3', oiioiiAssetId: 'id3', status: 'empty', duration: 8, refUris: [imgUri] }],
      },
      composition: {
        nodes: [{ client_id: 'c3', prompt: '寒夜城市广场，广场市民仰望巨幕齐声欢呼。', generation_config: { duration: 8 }, references: [{ uri: imgUri }] }],
      },
      uploadCache: { 'refs/scene.png': imgUri },
    });
    assert.equal(okLiveCrowd.ok, true, JSON.stringify(okLiveCrowd.errors));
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

    // CLI entry: exit 0 when memory matches disk, 1 on drift, 2 on missing args
    const cliPath = path.join(ROOT, '工作室', '源码', 'Toonflow写前校验.mjs');
    const memOkPath = path.join(temp, 'mem_ok.json');
    const memDriftPath = path.join(temp, 'mem_drift.json');
    fs.writeFileSync(memOkPath, JSON.stringify(memMatching), 'utf8');
    fs.writeFileSync(memDriftPath, JSON.stringify(memDrifted), 'utf8');
    const cliOk = spawnSync(process.execPath, [cliPath, '--磁盘', diskPath, '--内存', memOkPath], { encoding: 'utf8' });
    assert.equal(cliOk.status, 0, cliOk.stderr);
    assert.equal(JSON.parse(cliOk.stdout).允许写入, true);
    const cliDrift = spawnSync(process.execPath, [cliPath, '--磁盘', diskPath, '--内存', memDriftPath], { encoding: 'utf8' });
    assert.equal(cliDrift.status, 1);
    assert.equal(JSON.parse(cliDrift.stdout).允许写入, false);
    const cliBadArgs = spawnSync(process.execPath, [cliPath, '--磁盘', diskPath], { encoding: 'utf8' });
    assert.equal(cliBadArgs.status, 2);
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
    assert.equal(passJson.结果.本地核对通过, true);
    assert.equal(passJson.结果.技术核验通过, false);

    // Mutate checklist duration -> CLI must block with exit code 1
    const mdPath = path.join(entryDir, '00_清单.md');
    fs.writeFileSync(mdPath, fs.readFileSync(mdPath, 'utf8').replace('（12s）', '（9s）'));
    const failRun = runSync();
    assert.equal(failRun.status, 1);
    const failJson = JSON.parse(failRun.stdout);
    assert.equal(failJson.成功, false);
    assert.equal(failJson.结果.技术核验通过, false);
    assert.match(failJson.结果.错误.join('\n'), /duration=9s != 12s/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('双端互斥去重与分端时长/分辨率门禁（OiiOii 仅限 <20s、Toonflow 穿插按模校验并自动清理重复节点）', async () => {
  const { temp, toonsDir, entryDir, imgUri, audUri, shortCanvas } = buildTempFixtureProject('.dedup-tier-');
  try {
    // 1. Overlapping seg between Toonflow 42.json and OiiOii drafts_result must fail sync check
    const drPath = path.join(entryDir, 'oiioii_drafts_result.json');
    const dr = JSON.parse(fs.readFileSync(drPath, 'utf8'));
    dr.mapping[0].seg = 'EP2-SEG04';
    fs.writeFileSync(drPath, JSON.stringify(dr, null, 2));
    const dupFail = verifyAllSync({ toonsDir, offline: true });
    assert.equal(dupFail.技术核验通过, false);
    assert.match(dupFail.错误.join('\n'), /Duplicate video generation node for EP2-SEG04/);
    dr.mapping[0].seg = 'EP2-SEG05';
    fs.writeFileSync(drPath, JSON.stringify(dr, null, 2));

    // 2. Pending >=20s node placed into OiiOii must fail sync check
    dr.mapping[0].duration = 25;
    const compPath = path.join(entryDir, 'oiioii_composition.json');
    const comp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
    comp.nodes[0].generation_config.duration = 25;
    fs.writeFileSync(drPath, JSON.stringify(dr, null, 2));
    fs.writeFileSync(compPath, JSON.stringify(comp, null, 2));
    const longInOiioiiFail = verifyAllSync({ toonsDir, offline: true });
    assert.equal(longInOiioiiFail.技术核验通过, false);
    assert.match(longInOiioiiFail.错误.join('\n'), />= 20s/);
    dr.mapping[0].duration = 12;
    comp.nodes[0].generation_config.duration = 12;
    fs.writeFileSync(drPath, JSON.stringify(dr, null, 2));
    fs.writeFileSync(compPath, JSON.stringify(comp, null, 2));

    // 3. Dual-channel routing + model-aware resolution gates in Toonflow:
    //    - When OiiOii dual-channel routing is active, unexempted <20s Toonflow pending nodes are blocked;
    //    - Pure Toonflow mode (enableOiioii: false) or explicit allowShortSeedance=true passes, while still enforcing model resolution gates (Seedance 720p ok; Magi-2 720p blocked; Magi-2 1080p ok).
    const c42Path = path.join(toonsDir, '42 制作｜第2集.json');
    const c42 = JSON.parse(fs.readFileSync(c42Path, 'utf8'));
    const mixNode = {
      id: 'vg-mix',
      type: 'remote-videoGenerationNode',
      position: { x: 400, y: 400 },
      data: {
        label: 'EP2-MIX｜穿插短片',
        duration: 12,
        resolution: '720p',
        model: '["newApiVideo","seedance2.5-720-max"]',
        prompt: '雪林推进',
        outputs: {},
      },
    };
    c42.nodes.push(mixNode);
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const shortInToonflowBlocked = verifyAllSync({ toonsDir, offline: true });
    assert.equal(shortInToonflowBlocked.技术核验通过, false);
    assert.match(shortInToonflowBlocked.错误.join('\n'), /duration=12s < 20s/);

    const pureToonflowOk = verifyAllSync({ toonsDir, enableOiioii: false, offline: true });
    assert.equal(pureToonflowOk.本地核对通过, true, pureToonflowOk.错误.join('\n'));
    assert.equal(pureToonflowOk.技术核验通过, false);

    mixNode.data.allowShortSeedance = true;
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const shortSeedanceOk = verifyAllSync({ toonsDir, offline: true });
    assert.equal(shortSeedanceOk.本地核对通过, true, shortSeedanceOk.错误.join('\n'));
    assert.equal(shortSeedanceOk.技术核验通过, false);

    mixNode.data.model = '["newApiVideo","magi-2"]';
    mixNode.data.resolution = '720p';
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const magi720Fail = verifyAllSync({ toonsDir, offline: true });
    assert.equal(magi720Fail.技术核验通过, false);
    assert.match(magi720Fail.错误.join('\n'), /Magi-2 must use 1080p/);

    mixNode.data.resolution = '1080p';
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const magi1080Ok = verifyAllSync({ toonsDir, offline: true });
    assert.equal(magi1080Ok.本地核对通过, true, magi1080Ok.错误.join('\n'));
    assert.equal(magi1080Ok.技术核验通过, false);

    c42.nodes = c42.nodes.filter(n => n.id !== 'vg-mix');

    // 4. collectCompositionPlan defaults to <20s (<=19s) for OiiOii and excludes >=20s Toonflow nodes
    fs.writeFileSync(path.join(toonsDir, 'short_source.json'), JSON.stringify(shortCanvas, null, 2));
    c42.nodes.find(n => n.id === 'vg-long').data.duration = 25;
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const skipLongPlan = collectCompositionPlan({
      toonsDir,
      files: [
        { ep: 'ep2_long', title: 'EP2L', file: '42 制作｜第2集.json' },
        { ep: 'ep2_short', title: 'EP2S', file: 'short_source.json' },
      ],
      cache: { 'refs/scene.png': imgUri, 'refs/voice.wav': audUri },
      dryRun: true,
    });
    assert.equal(skipLongPlan.nodes.length, 1);
    assert.equal(skipLongPlan.nodes[0].generation_config.duration, 12);

    // 5. stripMigratedVgNodes requires memoryCanvases write-guard, then removes empty migrated OiiOii VG node and leaves 回片槽位
    const shortDiskSnapshot = JSON.parse(fs.readFileSync(path.join(toonsDir, 'short_source.json'), 'utf8'));
    const stripRes = stripMigratedVgNodes({
      toonsDir,
      mapping: [{ toonflowCanvas: 'short_source.json', toonflowNodeId: 'vg-short', seg: 'EP2-SEG05', oiioiiAssetId: 'asset-ep2-seg05' }],
      memoryCanvases: { 'short_source.json': shortDiskSnapshot },
    });
    assert.equal(stripRes.strippedCount, 1);
    const shortAfter = JSON.parse(fs.readFileSync(path.join(toonsDir, 'short_source.json'), 'utf8'));
    assert.equal(shortAfter.nodes.filter(n => n.type === 'remote-videoGenerationNode').length, 0);
    assert.equal(shortAfter.edges.length, 0);
    assert.ok(shortAfter.nodes.some(n => n.type === 'remote-textNode' && n.data.label.includes('回片槽位｜EP2-SEG05')));
    fs.rmSync(path.join(toonsDir, 'short_source.json'));

    // 6. Strict targetChannel guards: >=20s never allowed into OiiOii even with targetChannel:'oiioii'; <20s with external targetChannel excluded from OiiOii; sibling OiiOii* folder >=20s blocked
    const tcCanvas = JSON.parse(fs.readFileSync(c42Path, 'utf8'));
    tcCanvas.nodes.push({
      id: 'vg-short-other',
      type: 'remote-videoGenerationNode',
      data: { label: 'EP2-SEG99｜外部他端短段', duration: 9, targetChannel: 'dreamina', prompt: '{{ref 1}}', model: '["newApiVideo","seedance2.5-720-max"]' },
    });
    tcCanvas.nodes[0].data.targetChannel = 'oiioii';
    fs.writeFileSync(path.join(toonsDir, '47_route_test.json'), JSON.stringify(tcCanvas, null, 2));
    const tcPlan = collectCompositionPlan({
      toonsDir,
      files: [{ ep: 'ep7', title: 'EP7', file: '47_route_test.json' }],
      cache: { 'refs/scene.png': imgUri, 'refs/voice.wav': audUri },
      dryRun: true,
    });
    assert.equal(tcPlan.nodes.length, 0);
    fs.rmSync(path.join(toonsDir, '47_route_test.json'));

    const siblingDir = path.join(toonsDir, 'OiiOii_extra');
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(
      path.join(siblingDir, 'oiioii_drafts_result.json'),
      JSON.stringify({ mapping: [{ seg: 'EP7-LONG', client_id: 'c7', duration: 22, status: 'empty', targetChannel: 'oiioii' }] }),
    );
    const siblingFail = verifyAllSync({ toonsDir, offline: true, syncPolicy: { oiioiiPrimaryModel: 'magi-2' } });
    assert.equal(siblingFail.技术核验通过, false);
    assert.match(siblingFail.错误.join('\n'), /OiiOii_extra\/EP7-LONG:.*>= 20s/);
    fs.rmSync(siblingDir, { recursive: true, force: true });

    // 7. Standalone runNewApiVideoPreflight allows valid 9s Seedance 720p, blocks out-of-range duration (<4s), Magi-2 720p, .webp refs, and OiiOii duplicates
    const dummyProviderPath = path.join(temp, 'dummy_provider.mjs');
    fs.writeFileSync(
      dummyProviderPath,
      'export default { models: [{ id: "seedance2.5-720-max", name: "seedance2.5-720-max" }, { id: "magi-2", name: "magi-2" }], async generateVideo(req) { const fd = new FormData(); fd.append("prompt", req.prompt || ""); await this.tool.fetch("https://api.example.com/v1/videos", { method: "POST", body: fd }); } };',
    );
    const c48Path = path.join(toonsDir, '48_short_preflight.json');
    fs.writeFileSync(
      c48Path,
      JSON.stringify({ nodes: [{ id: 'vg-s9', type: 'remote-videoGenerationNode', data: { label: 'EP7-S01｜短片', duration: 9, resolution: '720p', prompt: 'test', model: '["newApiVideo","seedance2.5-720-max"]' } }], edges: [] }),
    );
    const shortPreflightOk = await runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['48_short_preflight.json'], providerPath: dummyProviderPath, runNegativeCheck: false });
    assert.equal(shortPreflightOk.ok, true);

    fs.writeFileSync(
      c48Path,
      JSON.stringify({ nodes: [{ id: 'vg-s3', type: 'remote-videoGenerationNode', data: { label: 'EP7-S01｜过短', duration: 3, resolution: '720p', prompt: 'test', model: '["newApiVideo","seedance2.5-720-max"]' } }], edges: [] }),
    );
    await assert.rejects(
      () => runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['48_short_preflight.json'], providerPath: dummyProviderPath, runNegativeCheck: false }),
      /PREFLIGHT BLOCKED.*duration=3s out of supported range \[4, 30\]s/,
    );

    fs.writeFileSync(
      c48Path,
      JSON.stringify({ nodes: [{ id: 'vg-magi720', type: 'remote-videoGenerationNode', data: { label: 'EP7-S01｜Magi禁720', duration: 12, resolution: '720p', prompt: 'test', model: '["newApiVideo","magi-2"]' } }], edges: [] }),
    );
    await assert.rejects(
      () => runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['48_short_preflight.json'], providerPath: dummyProviderPath, runNegativeCheck: false }),
      /PREFLIGHT BLOCKED.*Magi-2 must use 1080p/,
    );

    fs.writeFileSync(path.join(toonsDir, 'refs', 'bad.webp'), Buffer.from('RIFFstubWEBP'));
    fs.writeFileSync(
      c48Path,
      JSON.stringify({
        nodes: [
          { id: 'img-webp', type: 'remote-imageNode', data: { label: 'webp', outputs: { image: { value: { url: 'refs/bad.webp' } } } } },
          { id: 'vg-webp', type: 'remote-videoGenerationNode', data: { label: 'EP7-S01｜禁webp', duration: 10, resolution: '1080p', prompt: '{{ref 1}}', model: '["newApiVideo","magi-2"]' } },
        ],
        edges: [{ id: 'e-webp', source: 'img-webp', sourceHandle: 'image', target: 'vg-webp', targetHandle: 'in' }],
      }),
    );
    await assert.rejects(
      () => runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['48_short_preflight.json'], providerPath: dummyProviderPath, runNegativeCheck: false }),
      /PREFLIGHT BLOCKED.*\.webp image forbidden/,
    );
    fs.rmSync(c48Path);

    fs.writeFileSync(
      path.join(toonsDir, '49_dup_preflight.json'),
      JSON.stringify({ nodes: [{ id: 'vg-dup22', type: 'remote-videoGenerationNode', data: { label: 'EP2-SEG05｜重复', duration: 22, prompt: 'test', model: '["newApiVideo","seedance2.5-720-max"]' } }], edges: [] }),
    );
    await assert.rejects(
      () => runNewApiVideoPreflight({ workspaceDir: toonsDir, canvases: ['49_dup_preflight.json'], providerPath: dummyProviderPath, runNegativeCheck: false }),
      /PREFLIGHT BLOCKED.*duplicate video generation node/,
    );
    fs.rmSync(path.join(toonsDir, '49_dup_preflight.json'));

    // 8. runBuildPipeline leaves Toonflow canvas untouched by default, and only strips into 回片槽位 when stripToonflowVg:true + memoryCanvases write-guard pass
    const shortUpdateInitial = {
      toonflowCanvas: true,
      nodes: [
        { id: 'upd-img', type: 'remote-imageNode', data: { label: '图', outputs: { image: { value: { url: 'refs/scene.png' } } } } },
        { id: 'upd-vg', type: 'remote-videoGenerationNode', data: { label: 'EP2-SEG05｜短片', duration: 12, prompt: '{{ref 1}}', model: '["newApiVideo","seedance2.5-720-max"]' } },
      ],
      edges: [{ id: 'e-upd', source: 'upd-img', sourceHandle: 'image', target: 'upd-vg', targetHandle: 'in' }],
    };
    fs.writeFileSync(path.join(toonsDir, 'short_update.json'), JSON.stringify(shortUpdateInitial, null, 2));
    const mockUpdOiioii = args => {
      if (args[0] === 'points') return { ok: true, data: { points: 1000 } };
      if (args[0] === 'workspace' && args[1] === 'assets') {
        return { ok: true, data: { assets: [{ assetId: 'asset-ep2-seg05', status: 'empty', title: 'EP2-SEG05｜短片' }] } };
      }
      return { ok: true, data: {} };
    };
    const defaultNoStripOut = runBuildPipeline({
      toonsDir,
      files: [{ ep: 'ep2', title: 'EP2', file: 'short_update.json' }],
      updateExisting: true,
      workspaceId: dr.workspaceId,
      oiioii: mockUpdOiioii,
    });
    assert.equal(defaultNoStripOut.strippedFromToonflow.strippedCount, 0);
    const untouchedCanvas = JSON.parse(fs.readFileSync(path.join(toonsDir, 'short_update.json'), 'utf8'));
    assert.equal(untouchedCanvas.nodes.filter(n => n.type === 'remote-videoGenerationNode').length, 1);

    const updOut = runBuildPipeline({
      toonsDir,
      files: [{ ep: 'ep2', title: 'EP2', file: 'short_update.json' }],
      updateExisting: true,
      stripToonflowVg: true,
      memoryCanvases: { 'short_update.json': JSON.parse(fs.readFileSync(path.join(toonsDir, 'short_update.json'), 'utf8')) },
      workspaceId: dr.workspaceId,
      oiioii: mockUpdOiioii,
    });
    assert.equal(updOut.strippedFromToonflow.strippedCount, 1);
    const updAfter = JSON.parse(fs.readFileSync(path.join(toonsDir, 'short_update.json'), 'utf8'));
    assert.equal(updAfter.nodes.filter(n => n.type === 'remote-videoGenerationNode').length, 0);
    assert.ok(updAfter.nodes.some(n => n.type === 'remote-textNode' && n.data.label.includes('回片槽位｜EP2-SEG05')));
    fs.rmSync(path.join(toonsDir, 'short_update.json'));

    // 9. Strict 480p ban across build_oiioii_workspace, verifyAllSync (Toonflow + OiiOii), and runNewApiVideoPreflight; default fallback resolution is 1080p
    fs.writeFileSync(
      path.join(toonsDir, 'short_no_res.json'),
      JSON.stringify({
        nodes: [
          { id: 'nr-img', type: 'remote-imageNode', data: { label: '图', outputs: { image: { value: { url: 'refs/scene.png' } } } } },
          { id: 'nr-vg', type: 'remote-videoGenerationNode', data: { label: 'EP8-S01｜默认分辨率', duration: 10, prompt: '{{ref 1}}' } },
        ],
        edges: [{ id: 'e-nr', source: 'nr-img', sourceHandle: 'image', target: 'nr-vg', targetHandle: 'in' }],
      }),
    );
    const defaultPlan = collectCompositionPlan({
      toonsDir,
      files: [{ ep: 'ep8', title: 'EP8', file: 'short_no_res.json' }],
      cache: { 'refs/scene.png': imgUri },
      dryRun: true,
    });
    assert.equal(defaultPlan.nodes[0].generation_config.resolution, '1080p');
    fs.rmSync(path.join(toonsDir, 'short_no_res.json'));

    fs.writeFileSync(
      path.join(toonsDir, 'short_480p.json'),
      JSON.stringify({
        nodes: [
          { id: 'r480-img', type: 'remote-imageNode', data: { label: '图', outputs: { image: { value: { url: 'refs/scene.png' } } } } },
          { id: 'r480-vg', type: 'remote-videoGenerationNode', data: { label: 'EP8-480｜禁用', duration: 10, resolution: '480p', prompt: '{{ref 1}}' } },
        ],
        edges: [{ id: 'e-480', source: 'r480-img', sourceHandle: 'image', target: 'r480-vg', targetHandle: 'in' }],
      }),
    );
    assert.throws(
      () => collectCompositionPlan({ toonsDir, files: [{ ep: 'ep8', title: 'EP8', file: 'short_480p.json' }], cache: { 'refs/scene.png': imgUri }, dryRun: true }),
      /Forbidden 480p resolution/,
    );
    await assert.rejects(
      () => runNewApiVideoPreflight({
        workspaceDir: toonsDir,
        canvases: ['short_480p.json'],
        providerPath: dummyProviderPath,
        runNegativeCheck: false,
      }),
      /PREFLIGHT BLOCKED.*resolution=480p is forbidden/,
    );
    fs.rmSync(path.join(toonsDir, 'short_480p.json'));
    const bad480Sync = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [{ seg: 'X480', client_id: 'c480', oiioiiAssetId: 'id480', status: 'empty', duration: 8, refUris: [imgUri] }],
      },
      composition: {
        nodes: [{ client_id: 'c480', prompt: '雪夜独行 @图片1。', generation_config: { duration: 8, resolution: '480p' }, references: [{ uri: imgUri }] }],
      },
    });
    assert.equal(bad480Sync.ok, false);
    assert.match(bad480Sync.errors.join('\n'), /resolution=480p is forbidden/);

    fs.writeFileSync(
      path.join(toonsDir, '49 bad480.json'),
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [{ id: 'tf-480', type: 'remote-videoGenerationNode', data: { label: 'EP9-BAD｜禁480', duration: 22, resolution: '480p', prompt: '雪林推进', outputs: {} } }],
        edges: [],
      }),
    );
    const tf480Sync = verifyAllSync({ toonsDir, offline: true });
    assert.equal(tf480Sync.技术核验通过, false);
    assert.match(tf480Sync.错误.join('\n'), /49 bad480\.json EP9-BAD: resolution=480p is forbidden/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('EP10+ 画布命名覆盖、cancelled_empty 状态、replaceEmpty 更新与 SSOT 磁盘哈希漂移拦截', () => {
  const { temp, projectId, projectDir, toonsDir, entryDir, imgUri, audUri } = buildTempFixtureProject('.ep10-ssot-');
  try {
    // 1. Canvas 50 (EP10) must be scanned by isEpCanvas (41..89 )
    fs.writeFileSync(
      path.join(toonsDir, '50 制作｜第10集.json'),
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [{ id: 'ep10-bad', type: 'remote-videoGenerationNode', data: { label: 'EP10-S01｜禁用480p', duration: 10, resolution: '480p', prompt: '雪原风声', outputs: {} } }],
        edges: [],
      }),
    );
    const ep10Fail = verifyAllSync({ toonsDir, offline: true });
    assert.equal(ep10Fail.技术核验通过, false);
    assert.match(ep10Fail.错误.join('\n'), /50 制作｜第10集\.json EP10-S01: resolution=480p is forbidden/);
    fs.rmSync(path.join(toonsDir, '50 制作｜第10集.json'));

    // 2. cancelled_empty in oiioii_drafts_result skips remote/audio checks cleanly
    const manifestPath = path.join(entryDir, 'oiioii_drafts_result.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.mapping.push({
      seg: 'EP5-OLD-CANCELLED',
      client_id: 'ep5_old_cancelled',
      oiioiiAssetId: 'cancelled-asset-id',
      status: 'cancelled_empty',
      duration: 9,
      refUris: [imgUri],
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const cancelledOk = verifyAllSync({ toonsDir, oiioiiDir: entryDir, offline: true });
    assert.equal(cancelledOk.本地核对通过, true, cancelledOk.错误.join('\n'));
    assert.equal(cancelledOk.技术核验通过, false);

    // 2b. Non-empty OiiOii segment matched flag must be per-segment (prior segment error must not taint later valid segment)
    const perSegReport = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [
          { seg: 'SEG-MISSING', client_id: 'c_miss', oiioiiAssetId: 'id-missing', status: 'generated_adopted', duration: 8, refUris: [imgUri] },
          { seg: 'SEG-VALID', client_id: 'c_ok', oiioiiAssetId: 'id-valid', status: 'generated_adopted', duration: 8, refUris: [imgUri], remoteVideoUri: 'hogi://video/ok.mp4' },
        ],
      },
      composition: {
        nodes: [
          { client_id: 'c_miss', prompt: '缺节点 @图片1。', generation_config: { duration: 8, resolution: '1080p' }, references: [{ uri: imgUri }] },
          { client_id: 'c_ok', prompt: '正常节点 @图片1。', generation_config: { duration: 8, resolution: '1080p' }, references: [{ uri: imgUri }] },
        ],
      },
      liveAssets: [
        { assetId: 'id-valid', status: 'generated', uri: 'hogi://video/ok.mp4', metadata: {} },
      ],
    });
    assert.equal(perSegReport.ok, false);
    assert.equal(perSegReport.segDetails.find(s => s.seg === 'SEG-MISSING').matched, false);
    assert.equal(perSegReport.segDetails.find(s => s.seg === 'SEG-VALID').matched, true);

    // 3. buildSafeNodeUpdate with replaceEmpty:true replaces empty-shell config/refs/prompt while protecting non-empty nodes
    const plannedNode = {
      client_id: 'slot_1',
      title: 'EP2-SLOT01',
      rawPrompt: '测试提示词 {{ref 1}}',
      slotMappings: [{ ref: '{{ref 1}}', mediaType: 'image', uri: imgUri, label: '场景图' }],
      references: [{ kind: 'media', media_type: 'image', uri: imgUri }],
      generation_config: { model_version: 'seedance2.5', ratio: '16:9', resolution: '1080p', duration: 10, quality: 'high' },
    };
    const emptyExisting = {
      assetId: 'empty-1',
      status: 'empty',
      prompt: '旧草稿',
      references: [{ kind: 'media', media_type: 'audio', uri: audUri }],
      generation_config: { ratio: '9:16', duration: 5 },
    };
    const replaced = buildSafeNodeUpdate(emptyExisting, plannedNode, { replaceEmpty: true });
    assert.equal(replaced.action, 'update');
    assert.deepEqual(replaced.payload.references, [{ kind: 'media', media_type: 'image', uri: imgUri }]);
    assert.equal(replaced.payload.generation_config.duration, 10);
    assert.match(replaced.payload.prompt, /@图片1/);

    const nonEmptyExisting = {
      assetId: 'done-1',
      status: 'generated',
      prompt: '已出片',
      references: [],
      generation_config: {},
    };
    const protectedSkip = buildSafeNodeUpdate(nonEmptyExisting, plannedNode, { replaceEmpty: true });
    assert.equal(protectedSkip.action, 'skip_non_empty');

    // 4. SSOT disk SHA-256 drift blocks CLI studio sync --check
    const worldRel = '制作资料/剧情与设定/WORLD-001_规则.md';
    const worldAbs = path.join(projectDir, worldRel);
    fs.mkdirSync(path.dirname(worldAbs), { recursive: true });
    fs.writeFileSync(worldAbs, '# 世界规则\n初始正文\n', 'utf8');
    const reqPath = path.join(projectDir, '文档/操作请求/sync_world.json');
    fs.writeFileSync(
      reqPath,
      JSON.stringify({
        幂等键: 'sync-world-drift-test',
        条目: [{ 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: worldRel, 采用: true, 依据: '测试' }],
      }),
    );
    const syncSetting = spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), '接入', '同步设定', '--项目', projectId, '--请求', '文档/操作请求/sync_world.json', '--json'],
      { cwd: temp, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(syncSetting.status, 0, syncSetting.stderr || syncSetting.stdout);

    // Mutate file on disk without re-syncing SSOT -> must block
    fs.writeFileSync(worldAbs, '# 世界规则\n磁盘私自篡改\n', 'utf8');
    const driftRes = spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), 'sync', '--check', '--offline', '--项目', projectId, '--json'],
      { cwd: temp, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(driftRes.status, 1);
    const driftJson = JSON.parse(driftRes.stdout);
    assert.equal(driftJson.结果.技术核验通过, false);
    assert.match(driftJson.结果.错误.join('\n'), /已采用设定磁盘与 SQLite 主源漂移/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('guardToonflowMcpWrite 忽略顶层 VueFlow 瞬态字段并按 20 节点分批与无 limit 读边校验', async () => {
  const { temp, toonsDir } = buildTempFixtureProject('.mcp-guard-');
  try {
    const diskPath = path.join(toonsDir, '51 制作｜批量测试.json');
    const nodes = Array.from({ length: 21 }, (_, idx) => ({
      id: `n-${idx + 1}`,
      type: 'remote-textNode',
      position: { x: idx * 50, y: 0 },
      data: { label: `节点${idx + 1}`, prompt: `文本${idx + 1}`, handles: [], outputs: {} },
    }));
    const edges = [{ id: 'e-1', source: 'n-1', target: 'n-2' }];
    fs.writeFileSync(diskPath, JSON.stringify({ nodes, edges }, null, 2));

    const calls = [];
    const ok = await guardToonflowMcpWrite({
      diskPath,
      target: { file: '51 制作｜批量测试.json' },
      mcpCall: async (_method, { name, arguments: arg }) => {
        calls.push({ name, args: arg.args });
        if (name === 'findCanvasNodes') {
          if (!arg.args.cursor) {
            return { content: [{ type: 'text', text: JSON.stringify({ nodes: nodes.slice(0, 15).map(n => ({ id: n.id })), hasMore: true, nextCursor: 'p2' }) }] };
          }
          return { content: [{ type: 'text', text: JSON.stringify({ nodes: nodes.slice(15).map(n => ({ id: n.id })), hasMore: false }) }] };
        }
        if (name === 'getCanvasNodes') {
          assert.ok(arg.args.nodeIds.length <= 20);
          assert.deepEqual(arg.args.fields, ['type', 'position', 'ports', 'data', 'outputs']);
          assert.equal(arg.args.textLimit, 4000);
          const subset = nodes
            .filter(n => arg.args.nodeIds.includes(n.id))
            .map(n => ({ ...n, selected: true, dragging: false, measured: { width: 200, height: 100 }, zIndex: 99 }));
          return { content: [{ type: 'text', text: JSON.stringify({ nodes: subset }) }] };
        }
        if (name === 'getCanvasEdges') {
          assert.equal(arg.args.limit, undefined);
          return { content: [{ type: 'text', text: JSON.stringify({ edges, hasMore: false }) }] };
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    });
    assert.equal(ok.允许写入, true, ok.结论);
    assert.equal(calls.filter(c => c.name === 'findCanvasNodes').length, 2);
    assert.equal(calls.filter(c => c.name === 'getCanvasNodes').length, 2);
    assert.equal(calls.filter(c => c.name === 'getCanvasEdges').length, 1);

    await assert.rejects(
      () => guardToonflowMcpWrite({
        diskPath,
        target: { file: '51 制作｜批量测试.json' },
        mcpCall: async () => ({ isError: true, content: [{ type: 'text', text: 'MCP server busy' }] }),
      }),
      /Toonflow MCP findCanvasNodes 报错: MCP server busy/,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('[R7] verify_all_sync 提示词长度门禁：超 4000 字记入 warnings，超 5000 字硬阻断并附分段明细', () => {
  const { temp, toonsDir } = buildTempFixtureProject('.prompt-len-gate-');
  try {
    const c42Path = path.join(toonsDir, '42 制作｜第2集.json');
    const c42 = JSON.parse(fs.readFileSync(c42Path, 'utf8'));
    const vg = c42.nodes.find(n => n.id === 'vg-long');
    const origPrompt = vg.data.prompt;

    // 1. 4100 chars (>4000 creation cap, <=5000 local hard cap) -> allowed with warning
    const warnPrompt = `【00.0–12.0 秒｜主段】${origPrompt}${'寒风扫过雪林树梢。'.repeat(455)}`;
    assert.ok(warnPrompt.length > 4000 && warnPrompt.length < 4900);
    vg.data.prompt = warnPrompt;
    vg.data.promptModel = [[{ text: warnPrompt }]];
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const warnRes = verifyAllSync({ toonsDir, offline: true });
    assert.equal(warnRes.本地核对通过, true, warnRes.错误.join('\n'));
    assert.equal(warnRes.技术核验通过, false);
    assert.ok(warnRes.warnings.length >= 1, '超 4000 字应记入 warnings');
    assert.match(warnRes.warnings.join('\n'), /超出创作提醒线 4000 字/);

    // 2. >5000 chars -> blocked (ok: false) with per-segment breakdown and updated wording
    const blockPrompt = `【00.0–12.0 秒｜前段】${origPrompt}${'镜头跟拍踏雪推进。'.repeat(300)}\n【12.0–25.0 秒｜后段】${'主角侧身警觉张望。'.repeat(300)}`;
    assert.ok(blockPrompt.length > 5000);
    vg.data.prompt = blockPrompt;
    vg.data.promptModel = blockPrompt.split('\n').map(line => [{ text: line }]);
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));
    const blockRes = verifyAllSync({ toonsDir, offline: true });
    assert.equal(blockRes.技术核验通过, false);
    assert.equal(blockRes.状态, 'blocked');
    const errText = blockRes.错误.join('\n');
    assert.match(errText, /超出本地上限 5000 字/);
    assert.match(errText, /整段展开目标 ≤ 4500 字（创作提醒线 4000 字）/);
    assert.match(errText, /逐段明细（共 2 段/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('多项目同步规则隔离：通用清晰四视图自动拦截，剧目专属规则通过 配置/同步规则.json 生效', () => {
  const { temp, projectId, toonsDir } = buildTempFixtureProject('.multi-proj-sync-');
  try {
    const projDir = path.join(temp, '项目', projectId);
    const refsDir = path.join(toonsDir, 'refs');
    fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
    fs.mkdirSync(refsDir, { recursive: true });

    const clearImgRel = 'refs/主角甲_清晰四视图.png';
    fs.writeFileSync(path.join(toonsDir, clearImgRel), PNG_300X300);
    fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({
      extraLeakedMetaPatterns: ['剧目专属违禁元词'],
    }, null, 2));

    const c42Path = path.join(toonsDir, '42 制作｜第2集.json');
    const c42 = JSON.parse(fs.readFileSync(c42Path, 'utf8'));
    c42.nodes.push({
      id: 'img-clear',
      type: 'remote-imageNode',
      data: { label: '清晰四视图测试', outputs: { image: { dataType: 'IMAGE', value: { url: clearImgRel } } } },
    });
    const vg = c42.nodes.find(n => n.id === 'vg-long');
    vg.data.prompt += '\n含剧目专属违禁元词。';
    vg.data.promptModel = vg.data.prompt.split('\n').map(line => [{ text: line }]);
    fs.writeFileSync(c42Path, JSON.stringify(c42, null, 2));

    const runRes = spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), 'sync', '--check', '--offline', '--项目', projectId, '--json'],
      { cwd: temp, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(runRes.status, 1, runRes.stderr || runRes.stdout);
    const out = JSON.parse(runRes.stdout);
    assert.equal(out.成功, false);
    const errStr = out.结果.错误.join('\n');
    assert.match(errStr, /still uses clear 4-view: refs\/主角甲_清晰四视图\.png/);
    assert.match(errStr, /leaked meta\/negative terms: 剧目专属违禁元词/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('排雷专项：isClear4ViewPath 三层判定、元词不误杀、剧集画布识别与无 OiiOii 项目解耦', async () => {
  // 1. isClear4ViewPath 严格三层优先级
  assert.equal(isClear4ViewPath('单图送模/主角_清晰四视图.png'), true);
  assert.equal(isClear4ViewPath('任意自定义目录/田啸_征召冬装_正面全身.png', ['田啸_征召冬装']), false);
  assert.equal(isClear4ViewPath('custom/田啸_征召冬装_送模四视图_v2.png', ['田啸_征召冬装']), false);
  assert.equal(isClear4ViewPath('refs/094_田母搬后家居服_1.0.1.png', ['094_田母搬后家居服_1.0.1']), true);

  // 2. DEFAULT_LEAKED_META_RE 不误杀正常武打动作、临时安全区、异样音响与日常“强调/空当”，精准拦截工程元词与拆拍标签
  assert.equal(PREFLIGHT_LEAKED_META_RE, DEFAULT_LEAKED_META_RE, 'preflight 与 verify_all_sync 必须共享同一元标签正则');
  const normalProse = '众人退入基地边缘的临时安全区，屏幕中央无任何文字，风雪中传来异样音响；刀客发力逼近咽喉，余力传导至岩壁，白发专家重重点头强调，趁空当抢步贴近。';
  assert.equal(DEFAULT_LEAKED_META_RE.test(normalProse), false, '不得误杀正常叙事、武打动作与临时安全区');
  assert.equal(DEFAULT_LEAKED_META_RE.test('屏幕无任何字幕，留字幕安全区，使用参考样音。'), true);
  for (const leaked of [
    '3-4s 接触释放砸中胸甲。',
    '【空当】双方呼吸一顿。',
    '[强调] 甲片向内凹陷。',
    '（空当）节奏骤停。',
    '2-3s｜强调｜火星迸溅。',
    '【2-3s｜空当】两人对峙。',
    '【空当：双方停顿】',
    '(强调：甲片凹陷)',
    '**强调**：树皮崩裂。',
    '2-3s｜空当\n下一行动作。',
    '空当：一方停住半拍。',
    '5. 强调: 树皮崩裂。',
  ]) {
    assert.equal(DEFAULT_LEAKED_META_RE.test(leaked), true, `应拦截动作节拍标签: ${leaked}`);
  }

  // 2b. runNewApiVideoPreflight 直接拦截含七段动作节拍标签的待提交提示词，放行引号内台词与正常“强调”
  {
    const { temp: pfTmp, toonsDir: pfDir } = buildTempFixtureProject('.preflight-beat-meta-');
    try {
      const dummyProv = path.join(pfTmp, 'prov.mjs');
      fs.writeFileSync(
        dummyProv,
        'export default { models: [{ id: "seedance2.5-720-max", name: "seedance2.5-720-max" }], async generateVideo(req) { const fd = new FormData(); fd.append("prompt", req.prompt || ""); await this.tool.fetch("https://api.example.com/v1/videos", { method: "POST", body: fd }); } };',
      );
      const pfCanvas = path.join(pfDir, '50_meta_check.json');
      const writePrompt = (prompt) => fs.writeFileSync(
        pfCanvas,
        JSON.stringify({
          nodes: [{
            id: 'vg-meta',
            type: 'remote-videoGenerationNode',
            data: { label: 'EP7-M01｜元词检测', duration: 24, resolution: '720p', prompt, model: '["newApiVideo","seedance2.5-720-max"]' },
          }],
          edges: [],
        }),
      );
      writePrompt('专家压低声音，强调：“这一步要强调：起势预载！”刀客趁空当闪身。');
      const okPf = await runNewApiVideoPreflight({ workspaceDir: pfDir, canvases: ['50_meta_check.json'], providerPath: dummyProv, runNegativeCheck: false });
      assert.equal(okPf.ok, true);

      for (const badPrompt of ['2-3s 【空当】双方停顿。', '3-4s 强调：甲片凹陷。', '4-5s 【接触释放】砸落。', '6-8s 画面底部预留字幕安全区。']) {
        writePrompt(badPrompt);
        await assert.rejects(
          () => runNewApiVideoPreflight({ workspaceDir: pfDir, canvases: ['50_meta_check.json'], providerPath: dummyProv, runNegativeCheck: false }),
          /PREFLIGHT BLOCKED.*leaked meta\/negative terms/,
          `preflight 应阻断: ${badPrompt}`,
        );
      }
    } finally {
      fs.rmSync(pfTmp, { recursive: true, force: true });
    }
  }

  // 3. 剧集画布识别排除资产台与 md、捕获 01-98 集与含 VG 节点非标画布
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('13 制作｜EP06新角色_2K四视图出图台.json'), false);
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('00首屏索引.json'), false);
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('91 制作｜第41集.json'), true);
  assert.equal(isEpisodeOrActiveVideoCanvas('任意自由命名.md', { nodes: [{ type: 'remote-videoGenerationNode' }] }), false);
  assert.equal(isEpisodeOrActiveVideoCanvas('自由命名分镜.json', { nodes: [{ type: 'remote-videoGenerationNode' }] }), true);

  // 4. OiiOii 解耦：无 OiiOii 目录的新项目直接跳过通过；目录存在但缺映射文件必须报错阻断
  const { temp, toonsDir, entryDir } = buildTempFixtureProject('.oiioii-decouple-');
  try {
    fs.rmSync(entryDir, { recursive: true, force: true });
    const noOiioiiOk = verifyAllSync({ toonsDir, offline: true });
    assert.equal(noOiioiiOk.本地核对通过, true, noOiioiiOk.错误.join('\n'));
    assert.equal(noOiioiiOk.技术核验通过, false);
    assert.ok(noOiioiiOk.通过项.some(p => p.includes('已跳过 OiiOii 校验')));
    const allShotsUseToonflow = { toonsDir, enableOiioii: true, requirePrimaryOiioiiManifest: false, offline: true };
    const allToonflowOk = verifyAllSync(allShotsUseToonflow);
    assert.equal(allToonflowOk.本地核对通过, true, allToonflowOk.错误.join('\n'));

    fs.mkdirSync(entryDir, { recursive: true });
    const brokenOiioii = verifyAllSync({ toonsDir, offline: true });
    assert.equal(brokenOiioii.技术核验通过, false);
    assert.match(brokenOiioii.错误.join('\n'), /Missing oiioii_drafts_result\.json/);
    assert.match(verifyAllSync(allShotsUseToonflow).错误.join('\n'), /Missing oiioii_drafts_result\.json/);
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(JSON.stringify(brokenOiioii)), 'warnings'), false, 'JSON 序列化仅输出中文「警告」键不重复输出 warnings');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  // 5. 碎秒表时间段提取按原文保序去重（动作段与声音段复现同一时窗不重复报两遍）
  assert.deepEqual(
    findFragmentSecondRanges('【动作】0.0—0.6 秒起势，9.3—10.0 秒收势。【声音】0.0—0.6 秒风声，9.3—10.0 秒落定。'),
    ['0.0—0.6 秒', '9.3—10.0 秒'],
  );
});


function makeOiioiiArgWorkspace({ withPolicy = false, policyOverrides = null } = {}) {
  const temp = fs.mkdtempSync(path.join(BASE, '.oiioii-args-'));
  const projDir = path.join(temp, '项目', 'NEWSHOW');
  const toonsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.mkdirSync(path.join(toonsDir, 'OiiOii短段手点入口'), { recursive: true });
  fs.writeFileSync(path.join(toonsDir, 'refs', 'scene.png'), PNG_300X300);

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
  const syncMod = await import('../源码/同步检查.mjs');
    const blindMod = await import('../源码/盲审打包与回填.mjs');
  assert.equal(typeof syncMod.verifyAllSync, 'function');
  assert.equal(typeof syncMod.runNewApiVideoPreflight, 'function');
    assert.equal(typeof blindMod.导出分镜盲审包, 'function');

  const { temp, toonsDir } = makeOiioiiArgWorkspace({ withPolicy: true });
  try {
    const defaults = loadProjectOiioiiDefaults(toonsDir);
    assert.equal(defaults.search, 'NEWSHOW');
    assert.equal(defaults.idempotencyKey, 'newshow-ep1-2-v1');
    assert.equal(defaults.episodeFiles.length, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  if (fs.existsSync(path.join(ROOT, '项目', 'IP004', '配置', '同步规则.json'))) {
    const local = loadProjectOiioiiDefaults(path.join(ROOT, '项目', 'IP004', '生产过程', '制作准备', 'Toonflow工作区'));
    assert.equal(local.search, '前五集');
    assert.equal(local.idempotencyKey, 'ip004-ep1-5-short-drafts-v2-audio');
    assert.equal(local.episodeFiles.length, 5);
  }
});

test('build_oiioii_workspace 缺失参数时给出清晰中文报错（不回退 IP004 硬编码）', () => {
  const { temp, toonsDir } = makeOiioiiArgWorkspace({ withPolicy: false });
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
    const noDir = spawnSync(process.execPath, [OIIOII_CLI_PATH], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    assert.equal(noDir.status, 1);
    assert.match(noDir.stderr, /缺少必需参数 --toons-dir/);

    // CLI 无配置且缺 --episode
    const noEp = spawnSync(process.execPath, [OIIOII_CLI_PATH, '--toons-dir', toonsDir, '--dry-run'], {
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
  const { temp: t1, toonsDir: d1 } = makeOiioiiArgWorkspace({ withPolicy: false });
  try {
    const cliDry = spawnSync(
      process.execPath,
      [OIIOII_CLI_PATH, '--toons-dir', d1, '--episode', 'ep1:11_第一集.json', '--dry-run'],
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
  const { temp: t2, toonsDir: d2 } = makeOiioiiArgWorkspace({ withPolicy: true });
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



test('sync --check 联动导演体检阻断，离线验证与付费手点结论严格分离', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-director-link-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const initRes = 初始化(tmpRoot, { 项目: 'PJSYNC46', 名称: '门禁联检剧' });
  const projDir = initRes.项目目录;
  fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({ aspectRatio: '16:9', enableOiiOii: false }, null, 2), 'utf8');

  const scriptRel = '制作资料/剧本/第1集/EP01_剧本.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.writeFileSync(path.join(projDir, scriptRel), [
    '# 第 1 集《冰裂截击》',
    '## 场 1｜冰裂前哨 · 夜',
    '**陆凛〔闭口 OS〕**　绞索已经咬死，拉闸！',
    '**苏璃〔开口〕**　三秒后引爆气密栓！',
  ].join('\n'), 'utf8');
  const scriptSha = 文件摘要(path.join(projDir, scriptRel)).sha256;

  const voiceAbs = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', 'v_main.wav');
  fs.mkdirSync(path.dirname(voiceAbs), { recursive: true });
  fs.writeFileSync(voiceAbs, makeWav(2.0));

  let epAssetId = '';
  let derivedCanvasRel = '';
  运行项目(tmpRoot, 'PJSYNC46', true, ctx => {
    epAssetId = 登记(ctx, { 类型: 'EP', 标题: '第1集', 原因: '初始化EP01' }, 'idem-ep01').资产编号;
    保存(ctx, {
      资产编号: epAssetId,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: 'PJSYNC46', asset_id: epAssetId, version: '1.0.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha,
          shots: [{
            seg: 'EP01-SEG01', duration: 22, ratio: '16:9', platform: 'toonflow', resolution: '720p',
            refs: [{ mediaType: 'audio', rel: '04_声音/v_main.wav' }],
            prompt: '22 秒，16:9，720p。0-10s：固定中景，陆凛压紧棘轮 {{ref 1}}[画内开口]：“绞索已经咬死，拉闸！” 10-22s：苏璃翻越掩体卧倒。',
          }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epAssetId, 版本号: '1.0.0', 依据: '初版入库' });
    const d1 = 派生采用分集产物(ctx, { 资产: epAssetId, 纯Toonflow: true });
    derivedCanvasRel = d1.派生画布 || d1.画布文件;
  });

  const blockedQaRes = await 运行项目(tmpRoot, 'PJSYNC46', false, ctx => 同步检查(ctx, { offline: true }));
  assert.equal(blockedQaRes.状态, 'blocked', '导演体检存在 P0 硬阻断时，offline sync --check 必须返回 blocked 以触发 CLI 非零退出码');
  assert.equal(blockedQaRes.本地核对通过, true);
  assert.equal(blockedQaRes.技术核验通过, false);
  assert.equal(blockedQaRes.送生成交接结论, 'blocked_by_director_qa');

  运行项目(tmpRoot, 'PJSYNC46', true, ctx => {
    保存(ctx, {
      资产编号: epAssetId,
      版本号: '1.1.0',
      资产正文对象: {
        project_id: 'PJSYNC46', asset_id: epAssetId, version: '1.1.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha,
          shots: [{
            seg: 'EP01-SEG01', duration: 22, ratio: '16:9', platform: 'toonflow', resolution: '720p',
            refs: [{ mediaType: 'audio', rel: '04_声音/v_main.wav' }],
            prompt: '22 秒，16:9，720p。0-10s：固定中景，陆凛压紧棘轮 {{ref 1}}[闭口心声]：“绞索已经咬死，拉闸！” 10-22s：苏璃扣紧引信 {{ref 1}}[画内开口]：“三秒后引爆气密栓！”',
          }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epAssetId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '补齐台词并修正闭口心声' });
    const memRel = path.isAbsolute(derivedCanvasRel) ? path.relative(projDir, derivedCanvasRel).replace(/\\/g, '/') : derivedCanvasRel;
    fs.copyFileSync(path.join(projDir, memRel), path.join(projDir, '独立回读.json'));
    派生采用分集产物(ctx, { 资产: epAssetId, 纯Toonflow: true, 内存画布: '独立回读.json' });
  });

  const offlineOk = await 运行项目(tmpRoot, 'PJSYNC46', false, ctx => 同步检查(ctx, { offline: true }));
  assert.equal(offlineOk.本地核对通过, true);
  assert.equal(offlineOk.技术核验通过, false);
  assert.equal(offlineOk.送生成交接结论, 'local_verified_offline_only');

  const onlineReady = await 运行项目(tmpRoot, 'PJSYNC46', false, ctx => 同步检查(ctx, { offline: false }));
  assert.equal(onlineReady.技术核验通过, true);
  assert.equal(onlineReady.送生成交接结论, 'technical_verified');
});

test('Toonflow 画布写前校验：4000 字分页补读全量 SHA-256，截断/尾部差异阻断，VueFlow 拖拽坐标免疫', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-guard-page-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // VueFlow position 拖拽坐标免疫
  const c1 = { nodes: [{ id: 'n1', type: 'remote-videoGenerationNode', position: { x: 100, y: 200 }, data: { prompt: 'A' } }], edges: [] };
  const c2 = { nodes: [{ id: 'n1', type: 'remote-videoGenerationNode', position: { x: 980, y: -420 }, data: { prompt: 'A' } }], edges: [] };
  assert.equal(canonicalCanvasHash(c1).sha256, canonicalCanvasHash(c2).sha256);

  const prefix24k = '镜内连续推进，冰原风雪呼啸。'.repeat(1800);
  const diskPrompt = `${prefix24k}【尾部签名_DISK_A】`;
  const memDiffPrompt = `${prefix24k}【尾部签名_MCP_B】`;
  const canvasPath = path.join(tmpDir, '48 制作｜正剧第5集.json');
  fs.writeFileSync(canvasPath, JSON.stringify({
    id: 'canvas-48', name: '48 制作｜正剧第5集', toonflowCanvas: true,
    nodes: [{ id: 'vid-1', type: 'newApiVideo', position: { x: 100, y: 200 }, ports: [], data: { label: 'EP05-S01', prompt: diskPrompt, duration: 8 }, outputs: {} }],
    edges: [],
  }, null, 2), 'utf8');

  const wrap = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
  function makeMockMcp(fullPrompt, { breakContinuation = false } = {}) {
    const calls = [];
    const mcpCall = async (_m, params) => {
      const name = params?.name;
      const args = params?.arguments?.args || {};
      if (name === 'findCanvasNodes') return wrap({ nodes: [{ id: 'vid-1' }], hasMore: false });
      if (name === 'getCanvasEdges') return wrap({ edges: [], hasMore: false });
      if (name === 'getCanvasNodes') {
        calls.push(args);
        assert.ok(args.textLimit === undefined || args.textLimit <= 4000);
        const limit = args.textLimit || 4000;
        const p = Array.isArray(args.path) ? args.path.join('.') : args.path;
        if (p === 'data.prompt') {
          if (breakContinuation) return wrap({ nodes: [{ id: 'vid-1', path: ['data', 'prompt'], value: '', truncated: [{ path: ['data', 'prompt'], total: fullPrompt.length, nextOffset: args.textOffset || 0 }] }] });
          const off = Number(args.textOffset ?? args.valueOffset ?? 0);
          const slice = fullPrompt.slice(off, off + limit);
          const next = off + slice.length;
          return wrap({ nodes: [{ id: 'vid-1', path: ['data', 'prompt'], value: slice, truncated: next < fullPrompt.length ? [{ path: ['data', 'prompt'], total: fullPrompt.length, nextOffset: next }] : [] }] });
        }
        return wrap({
          nodes: [{
            id: 'vid-1', type: 'newApiVideo', position: { x: 100, y: 200 }, ports: [],
            data: { label: 'EP05-S01', prompt: fullPrompt.slice(0, limit), duration: 8 }, outputs: {},
            truncated: fullPrompt.length > limit ? [{ path: ['data', 'prompt'], total: fullPrompt.length, nextOffset: limit }] : [],
          }],
        });
      }
      throw new Error(`Unexpected: ${name}`);
    };
    return { mcpCall, calls };
  }

  const diffMock = makeMockMcp(memDiffPrompt);
  const diffRes = await guardToonflowMcpWrite({ diskPath: canvasPath, target: { canvasId: 'canvas-48' }, mcpCall: diffMock.mcpCall });
  assert.equal(diffRes.允许写入, false);
  assert.ok(diffMock.calls.length >= 6);

  const sameMock = makeMockMcp(diskPrompt);
  assert.equal((await guardToonflowMcpWrite({ diskPath: canvasPath, target: { canvasId: 'canvas-48' }, mcpCall: sameMock.mcpCall })).允许写入, true);

  const brokenMock = makeMockMcp(diskPrompt, { breakContinuation: true });
  const truncRes = await guardToonflowMcpWrite({ diskPath: canvasPath, target: { canvasId: 'canvas-48' }, mcpCall: brokenMock.mcpCall });
  assert.equal(truncRes.允许写入, false);
  assert.ok(`${truncRes.结论 || ''}${truncRes.提示 || ''}`.includes('截断'));
});

test('阶段资产版本锁 stageAssetRules、无头人台拦截、OiiOii 漂移与参考图自动锁哈希回归', (t) => {
  const stageRules = [
    { id: 'fur_coat', label: '初期兽皮袄', speaker: '林风', validChRange: [1, 18], validEpRange: [1, 10], matchPatterns: ['兽皮袄'] },
    { id: 'tac_jacket', label: 'Ch19战术冲锋衣', speaker: '林风', validChRange: [19, 30], validEpRange: [10, 20], matchPatterns: ['战术冲锋衣'] },
    { id: 'ch_only_blade', label: '纯章级寒铁刃', validChRange: [19, 30], matchPatterns: ['寒铁刃'] },
  ];
  assert.equal(evaluateStageAssetRules('03_资产/角色定妆/林风_战术冲锋衣_正面全身.png', { epNum: 10, minCh: 18, maxCh: 18 }, stageRules, { seg: 'EP10-S01' }).length, 1);
  assert.equal(evaluateStageAssetRules('03_资产/角色定妆/林风_战术冲锋衣_正面全身.png', { epNum: 10, minCh: null, maxCh: null }, stageRules, { seg: 'EP10-S02B' }).length, 1);
  assert.equal(evaluateStageAssetRules('03_资产/道具/寒铁刃_单品图.png', { epNum: null, minCh: null, maxCh: null }, stageRules, { seg: 'S03' }).length, 1);
  assert.equal(extractShotStageMetadata({ seg: 'EP09-S04', prompt: '0–6s：林风脑海浮现回忆画面。' }).isFlashbackShot, false);
  assert.equal(evaluateStageAssetRules('03_资产/角色定妆/林风_兽皮袄_正面全身.png', { epNum: 12, minCh: 20, maxCh: 20 }, stageRules, { seg: 'EP12-S05', flashbackShots: ['EP12-S05'] }).length, 0);

  // 无头人台双端阻断 + OiiOii 画幅/型号漂移 + 参考图自动锁哈希 & 偷换字节拦截 + 已出片保护
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-drift-lock-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const initRes = 初始化(tmpRoot, { 项目: 'PJ89', 名称: '漂移与哈希锁回归', 画幅: '16:9', 主力模型: 'legacy' });
  const projDir = initRes.项目目录;
  const wsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  const refPng = path.join(wsDir, '03_资产', 'hero_ref.png');
  fs.mkdirSync(path.dirname(refPng), { recursive: true });
  fs.writeFileSync(refPng, PNG_300X300);
  fs.writeFileSync(path.join(projDir, '生产过程', '制作准备', '静帧验收记录.json'), JSON.stringify({
    records: [{ sha256: 文件摘要(refPng).sha256, status: 'approved', reviewer: 'fixture-review', note: '测试静态参考图已核' }],
  }), 'utf8');
  const ep1ScriptRel = '制作资料/剧本/第1集/EP01_剧本.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.writeFileSync(path.join(projDir, ep1ScriptRel), '# 第 1 集《冰缝突变》\n## 场 1｜雪原 · 日\n主角跃过冰缝裂口。\n', 'utf8');
  const ep1ScriptSha = 文件摘要(path.join(projDir, ep1ScriptRel)).sha256;

  let epId;
  运行项目(tmpRoot, 'PJ89', true, ctx => {
    epId = 登记(ctx, { 类型: 'EP', 标题: '第1集', 幂等键: 'pj89-ep01' }).资产编号;
    保存(ctx, {
      资产编号: epId, 版本号: '1.0.0',
      资产正文对象: {
        project_id: 'PJ89', asset_id: epId, version: '1.0.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', script_file: ep1ScriptRel, script_sha256: ep1ScriptSha, canvas_file: 'EP01.json', oiioii_dir: 'OiiOii_EP01',
          shots: [{ seg: 'EP1-S01', title: '冰缝突变', duration: 8, aspect_ratio: '16:9', model: 'Magi-2', resolution: '1080p', prompt: '8 秒，16:9，1080p。参考 @图片1 主角跃过冰缝裂口。', refs: [{ mediaType: 'image', rel: '03_资产/hero_ref.png' }] }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.0.0', 依据: '初版采用' });
    assert.equal(派生采用分集产物(ctx, { 资产: epId }).状态, 'ready');
  });

  const frozen = 运行项目(tmpRoot, 'PJ89', false, ctx => 精确版本(ctx, epId, '1.0.0').body);
  assert.match(frozen.data.shots[0].refs[0].sha256 || '', /^[a-f0-9]{64}$/u);

  const runSync = args => spawnSync(process.execPath, [STUDIO_CLI_PATH, ...args], { cwd: ROOT, env: { ...process.env, STUDIO_ROOT: tmpRoot }, encoding: 'utf8' });
  assert.equal(runSync(['sync', '--check', '--项目', 'PJ89', '--offline', '--集', 'EP01', '--json']).status, 0);

  // 篡改 ratio 9:16 阻断
  const compPath = path.join(wsDir, 'OiiOii_EP01', 'oiioii_composition.json');
  const origComp = fs.readFileSync(compPath, 'utf8');
  const ratioTampered = JSON.parse(origComp);
  ratioTampered.nodes[0].generation_config.ratio = '9:16';
  fs.writeFileSync(compPath, JSON.stringify(ratioTampered, null, 2), 'utf8');
  assert.notEqual(runSync(['sync', '--check', '--项目', 'PJ89', '--offline', '--集', 'EP01', '--json']).status, 0);

  // 恢复后偷换同名参考图字节 -> 字节漂移阻断
  fs.writeFileSync(compPath, origComp, 'utf8');
  fs.writeFileSync(refPng, Buffer.concat([PNG_300X300, Buffer.from('SWAP')]));
  const swapRes = runSync(['sync', '--check', '--项目', 'PJ89', '--offline', '--集', 'EP01', '--json']);
  assert.notEqual(swapRes.status, 0);
  assert.ok(swapRes.stdout.includes('字节漂移'));

  // 已出片保护：未传 允许覆盖已出片 阻断，显式放行成功
  const drPath = path.join(wsDir, 'OiiOii_EP01', 'oiioii_drafts_result.json');
  const drObj = JSON.parse(fs.readFileSync(drPath, 'utf8'));
  drObj.mapping[0].status = 'generated_pending_review';
  drObj.mapping[0].remoteVideoUri = 'hogi://video/real_01.mp4';
  fs.writeFileSync(drPath, JSON.stringify(drObj, null, 2), 'utf8');
  运行项目(tmpRoot, 'PJ89', true, ctx => {
    保存(ctx, {
      资产编号: epId, 版本号: '1.1.0',
      资产正文对象: {
        project_id: 'PJ89', asset_id: epId, version: '1.1.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', canvas_file: 'EP01.json', oiioii_dir: 'OiiOii_EP01',
          shots: [{ seg: 'EP1-S01', title: '竖版', duration: 8, aspect_ratio: '9:16', model: 'seedance2.5', resolution: '1080p', prompt: '8 秒，9:16，1080p。参考 @图片1 主角跃过冰缝裂口。', refs: [{ mediaType: 'image', rel: '03_资产/hero_ref.png' }] }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '竖版' });
    assert.throws(() => 派生采用分集产物(ctx, { 资产: epId }), /已出片.*拒绝静默抹除/u);
    assert.equal(派生采用分集产物(ctx, { 资产: epId, 允许覆盖已出片: true }).状态, 'ready');
  });
});

test('提示词策略.json 唯一参数真源、时长越界路由、交接单 15s 音频门禁与手点入口挑选', (t) => {
  const policy = JSON.parse(fs.readFileSync(path.join(ROOT, '配置', '提示词策略.json'), 'utf8'));
  assert.equal(policy.创作提醒线, 4000);
  assert.equal(policy.目标长度上限, 4500);
  assert.equal(policy.本地长度上限, 5000);
  assert.deepEqual(DEFAULT_PROMPT_POLICY.短镜推荐甜区, policy.短镜推荐甜区);
  assert.equal(MAX_REF_AUDIO_SECONDS, policy.参考音频总长上限秒);
  assert.deepEqual([...LEAKED_META_WORDS], policy.通用泄露元词表);

  assert.equal(routeVideoShotPlatform({ duration: 31, prompt: '31 秒长镜' }), 'invalid_duration');
  assert.equal(routeVideoShotPlatform({ duration: 3, prompt: '3 秒短镜' }), 'invalid_duration');
  assert.equal(routeVideoShotPlatform({ duration: 24, prompt: '24 秒同空间双人推拉' }), 'toonflow');
  assert.ok(describeEffectiveEpisodeRouting({ enableOiiOii: false, aspectRatio: '9:16' }).includes('纯 Toonflow 单端模式'));

  const lenErrs = []; const lenWarns = [];
  validatePromptLength('EP1-S01', '甲'.repeat(4005), lenErrs, lenWarns);
  assert.equal(lenErrs.length, 0);
  assert.ok(lenWarns.some(w => w.includes('4000')));
  validatePromptLength('EP1-S02', '甲'.repeat(5005), lenErrs, lenWarns);
  assert.equal(lenErrs.length, 1);

  assert.equal(pickOiioiiChecklistMarkdowns(['README.md', '00_说明.md', '00_手点清单.md'])[0], '00_手点清单.md');
  assert.deepEqual(pickOiioiiChecklistMarkdowns(['README.md', 'readme.MD']), []);

  // 手点交接单挂载超 15s 参考音频被拦截
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-wav-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sheetDir = path.join(dir, '制作资料', '剧本', '第1集');
  fs.mkdirSync(sheetDir, { recursive: true });
  const writeWav = (file, sec) => {
    const dataSize = Math.round(sec * 8000);
    const buf = Buffer.alloc(44 + dataSize, 0x80);
    buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(8000, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34);
    buf.write('data', 36, 'ascii'); buf.writeUInt32LE(dataSize, 40);
    fs.writeFileSync(file, buf);
  };
  writeWav(path.join(sheetDir, '长样音.wav'), 16);
  writeWav(path.join(sheetDir, '短样音.wav'), 3);
  fs.writeFileSync(path.join(sheetDir, '第1集_手点交接单.md'), '# 交接\n- [长](长样音.wav)\n- [短](<短样音.wav>)\n', 'utf8');
  const errs = []; const warns = []; const passes = [];
  checkHandoffSheets({ dir }, errs, warns, passes, {});
  assert.equal(errs.length, 1);
  assert.match(errs[0], /参考音频超长.*16\.000s > 15s/u);
});

function makeGuardFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-write-guard-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const diskPath = path.join(tmp, 'canvas.json');
  const canvas = { nodes: [{ id: 'v', type: 'remote-videoGenerationNode', data: { prompt: 'AB' } }], edges: [] };
  fs.writeFileSync(diskPath, JSON.stringify(canvas));
  const run = (overrides = {}, expectedDiskSha256) => guardToonflowMcpWrite({
    diskPath, expectedDiskSha256, target: { file: 'canvas.json' },
    mcpCall: async (_method, { name, arguments: { args } }) => {
      const fallback = name === 'getCanvasEdges' ? { edges: canvas.edges } : { nodes: canvas.nodes };
      return overrides[name] ? overrides[name](args, fallback) : fallback;
    },
  });
  return { diskPath, canvas, run };
}

test('Toonflow 写前协议拒绝任一阶段残页、缺字段和未处理的截断', async t => {
  const { run } = makeGuardFixture(t);
  for (const name of ['findCanvasNodes', 'getCanvasNodes', 'getCanvasEdges']) {
    for (const badPage of [{ hasMore: true }, { hasMore: true, nextCursor: ' ' }, { truncated: true }]) {
      const res = await run({ [name]: (_, data) => ({ ...data, ...badPage }) });
      assert.equal(res.允许写入, false, name + JSON.stringify(badPage));
      assert.match(res.提示, new RegExp(name));
    }
  }
  assert.equal((await run({ getCanvasEdges: () => ({}) })).允许写入, false);
  const twoPages = (args, data) => args.cursor === 'last' ? data
    : { [Object.keys(data)[0]]: [], hasMore: true, nextCursor: 'last' };
  assert.equal((await run({ findCanvasNodes: twoPages, getCanvasNodes: twoPages, getCanvasEdges: twoPages })).允许写入, true);
});

test('Toonflow 写前协议核对发现集与每批回读的节点 ID', async t => {
  const { run } = makeGuardFixture(t);
  for (const ids of [['v', 'lost'], ['v', 'v'], ['v', ''], ['wrong']]) {
    const res = await run({ findCanvasNodes: () => ({ nodes: ids.map(id => ({ id })) }) });
    assert.equal(res.允许写入, false, JSON.stringify(ids));
  }
  const { diskPath, canvas, run: runBatch } = makeGuardFixture(t);
  canvas.nodes = Array.from({ length: 21 }, (_, i) => ({ id: String(i) }));
  fs.writeFileSync(diskPath, JSON.stringify(canvas));
  // 跨批互换节点后整图仍然相同，分批应单独拒绝。
  const res = await runBatch({ getCanvasNodes: ({ nodeIds }) => ({
    nodes: nodeIds.map(id => canvas.nodes[id === '0' ? 20 : id === '20' ? 0 : id]),
  }) });
  assert.equal(res.允许写入, false);
});

test('Toonflow 写前协议禁止截断字段续读挪用别的节点或路径', async t => {
  const { canvas, run } = makeGuardFixture(t);
  const read = tail => run({ getCanvasNodes: ({ path }) => ({ nodes: path ? [tail] : [{
    ...canvas.nodes[0], data: { prompt: 'A' }, truncated: [{ path: ['data', 'prompt'], nextOffset: 1, total: 2 }],
  }] }) });
  const ok = { id: 'v', path: ['data', 'prompt'], value: 'B' };
  assert.equal((await read(ok)).允许写入, true);
  assert.equal((await read({ ...ok, id: 'other' })).允许写入, false);
  assert.equal((await read({ ...ok, path: ['data', 'other'] })).允许写入, false);
});

test('Toonflow 写前协议在首次 MCP 调用前固定原始字节基线', async t => {
  const { diskPath, canvas, run } = makeGuardFixture(t);
  const initial = 文件摘要(diskPath).sha256;
  const drift = await run({ findCanvasNodes: (_, data) => {
    fs.writeFileSync(diskPath, JSON.stringify(canvas, null, 2));
    return data;
  } });
  assert.equal(drift.允许写入, false);
  assert.equal(drift.expectedDiskSha256, initial);
  assert.notEqual(drift.diskFileSha256, initial);
  const stale = await run({ findCanvasNodes: () => assert.fail('基线过期仍访问 MCP') }, initial);
  assert.equal(stale.允许写入, false);
  assert.equal((await run()).允许写入, true);
});

test('Toonflow 写前协议禁止用 A 的摘要给读取期间短暂出现的 B 放行', t => {
  const { diskPath, canvas } = makeGuardFixture(t);
  const initial = 文件摘要(diskPath).sha256;
  const transient = { ...canvas, nodes: [{ id: 'transient' }] };
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, encoding) => {
    if (file !== diskPath) return read(file, encoding);
    const bytes = Buffer.from(JSON.stringify(transient));
    return encoding ? bytes.toString(encoding) : bytes;
  });
  const res = checkToonflowWriteGuard({ diskPath, memoryCanvas: transient, expectedDiskSha256: initial });
  assert.equal(res.允许写入, false);
});

test('Toonflow 写前协议保留隐式及部分显式的引用槽序，兼容有效的完整显式顺序', t => {
  const { diskPath, canvas } = makeGuardFixture(t);
  const vg = canvas.nodes[0];
  for (const id of ['a', 'b', 'c']) {
    canvas.nodes.push({ id });
    canvas.edges.push({ id: 'e-' + id, source: id, sourceHandle: 'image', target: 'v', targetHandle: 'in' });
  }
  const reversed = canvas.edges.toReversed();
  for (const order of [[], ['a'], [{ source: 'b' }, encodeURIComponent('["c","image"]'), 'a']]) {
    vg.data.referenceOrder = { in: order };
    fs.writeFileSync(diskPath, JSON.stringify(canvas));
    const memoryCanvas = { nodes: canvas.nodes.toReversed(), edges: reversed };
    const same = order.length === 3;
    const slots = edges => orderIncomingEdges(vg, edges).map(e => e.source);
    assert.equal(slots(canvas.edges).join(), same ? 'b,c,a' : 'a,b,c');
    assert.equal(slots(reversed).join(), same ? 'b,c,a' : order.length ? 'a,c,b' : 'c,b,a');
    assert.equal(canonicalCanvasHash(canvas).sha256 === canonicalCanvasHash(memoryCanvas).sha256, same);
    assert.equal(checkToonflowWriteGuard({ diskPath, memoryCanvas }).允许写入, same);
  }
});

test('Toonflow 写前协议 CLI 拒绝磁盘画布自身和硬链接，允许独立副本', t => {
  const { diskPath } = makeGuardFixture(t);
  const cli = path.join(ROOT, '工作室', '源码', 'Toonflow写前校验.mjs');
  const invoke = (memoryPath, ...options) => spawnSync(process.execPath, [cli, '--磁盘', diskPath, '--内存', memoryPath, ...options], {
    encoding: 'utf8', windowsHide: true,
  });
  const alias = diskPath + '.link';
  fs.linkSync(diskPath, alias);
  for (const file of [diskPath, alias]) {
    const outcome = invoke(file);
    assert.equal(outcome.status, 1);
    assert.match(outcome.stdout + outcome.stderr, /独立/);
  }
  const copy = diskPath + '.copy';
  fs.copyFileSync(diskPath, copy);
  assert.equal(invoke(copy).status, 0);
  assert.equal(invoke(copy, '--基线', 文件摘要(diskPath).sha256).status, 0);
  assert.equal(invoke(copy, '--基线', '0'.repeat(64)).status, 1);
  assert.equal(invoke(copy, '--基线').status, 2);
});

test('Toonflow 写前协议拒绝静态读回数量矛盾、无效分页标记和缺页', t => {
  const { diskPath, canvas } = makeGuardFixture(t);
  const check = extra => checkToonflowWriteGuard({diskPath, memoryCanvas:{...canvas,...extra}}).允许写入;
  assert.equal(check({totalNodes:1,totalEdges:0,hasMore:false}),true);
  assert.equal(check({}),true);
  for (const data of [{totalNodes:2},{totalEdges:1},{totalNodes:'1'},{totalEdges:-1},
    {hasMore:0},{hasMore:true},{nextCursor:'more'}]) {
    assert.equal(check(data),false,JSON.stringify(data));
  }
});

test('Toonflow 写前协议核对声明总数、画布身份与跨页修订号', async t => {
  const { run } = makeGuardFixture(t);
  const page = extra => (_, data) => ({ ...data, canvasId: 'canvas.json', revision: 1, ...extra });
  const valid = {
    findCanvasNodes: page({ totalNodes: 1 }), getCanvasNodes: page({}), getCanvasEdges: page({ totalEdges: 0 }),
  };
  assert.equal((await run(valid)).允许写入, true);
  for (const change of [
    { findCanvasNodes: page({ totalNodes: 2 }) }, { getCanvasEdges: page({ totalEdges: 1 }) },
    { getCanvasNodes: page({ revision: 2 }) }, { getCanvasEdges: page({ canvasId: 'other.json' }) },
    { findCanvasNodes: (args, data) => args.cursor ? page({ revision: 2 })(args, data)
      : { nodes: [], revision: 1, hasMore: true, nextCursor: 'second' } },
  ]) {
    assert.equal((await run({ ...valid, ...change })).允许写入, false);
  }
});

test('默认无配置直走 HappyWan 2–45s、派生 composition 显式记录 expectedModel 且缺失 OIIOII_CLI_JS 输出可读提示', (t) => {
  const tmp = fs.mkdtempSync(path.join(BASE, '.hw-default-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1) P1-22 / P1-23：空配置默认走 HappyWan 2–45s 1080p，仅显式 oiioiiPrimaryModel:'magi-2' 走旧 <20s 分支
  const r28 = resolveEpisodeShotVideoRoute({ duration: 28, prompt: '28 秒，16:9，1080p。常规同景推进。' }, {});
  assert.equal(r28.platform, 'oiioii');
  assert.equal(r28.model, 'happywan');
  assert.equal(r28.modelId, 90);
  assert.equal(r28.resolution, '1080p');
  assert.match(describeEffectiveEpisodeRouting({}), /HappyWan.*2–45s/u);
  assert.doesNotMatch(describeEffectiveEpisodeRouting({}), /默认走 OiiOii Magi-2/u);

  const legacy12 = resolveEpisodeShotVideoRoute({ duration: 12, prompt: '12 秒，16:9，1080p。旧批补镜。' }, { oiioiiPrimaryModel: 'magi-2' });
  assert.equal(legacy12.platform, 'oiioii');
  assert.equal(legacy12.model, 'magi-2');
  assert.match(describeEffectiveEpisodeRouting({ oiioiiPrimaryModel: 'magi-2' }), /历史 legacy 模式/u);

  // 2) P2-20 / P2-23：默认项目 collectCompositionPlan 与 派生采用分集产物 显式写入 expectedModel / expected_model（不回退 magi-2）
  const { 项目目录: projDir } = 初始化(tmp, { 项目: 'PJHWDEF', 名称: '默认HappyWan派生' });
  const toonsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(toonsDir, 'refs', 'a.png'), PNG_300X300);
  fs.writeFileSync(path.join(toonsDir, 'c1.json'), JSON.stringify({
    nodes: [
      { id: 'i1', type: 'remote-imageNode', data: { outputs: { image: { value: { url: 'refs/a.png' } } } } },
      { id: 'v1', type: 'remote-videoGenerationNode', data: { label: 'EP01-S01｜默认测试', duration: 10, resolution: '1080p', prompt: '{{ref 1}}' } },
    ],
    edges: [{ id: 'e1', source: 'i1', sourceHandle: 'image', target: 'v1', targetHandle: 'in' }],
  }), 'utf8');
  const plan = collectCompositionPlan({
    toonsDir,
    files: [{ ep: 'ep1', title: 'EP1', file: 'c1.json' }],
    cache: { 'refs/a.png': 'hogi://image/a.png' },
    dryRun: true,
  });
  assert.equal(plan.nodes[0].generation_config.mcp_method_name, 'generate_video_wan');
  assert.equal(plan.nodes[0].generation_config.model_version, '4.0');
  assert.equal(plan.nodes[0].expected_model, 'happywan');

  const derivedOut = 运行项目(tmp, 'PJHWDEF', true, ctx => {
    const { 资产编号: aid } = 登记(ctx, { 类型: 'EP', 标题: '第1集' }, 'hw-def-ep1');
    保存(ctx, {
      资产编号: aid,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: 'PJHWDEF', asset_id: aid, version: '1.0.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', canvas_file: 'EP01.json', oiioii_dir: 'OiiOii_EP01',
          shots: [{ seg: 'EP01-S01', title: '长段推进', duration: 22, prompt: '22 秒，9:16，1080p。参考 @图片1 推进。', refs: [{ mediaType: 'image', rel: 'refs/a.png' }] }],
        },
      },
    });
    采用版本(ctx, { 资产编号: aid, 版本号: '1.0.0', 依据: '测试' });
    return 派生采用分集产物(ctx, { 资产: aid });
  });
  const compJson = JSON.parse(fs.readFileSync(path.join(projDir, derivedOut.OiiOii清单目录, 'oiioii_composition.json'), 'utf8'));
  assert.equal(compJson.expectedModel, 'happywan');
  assert.equal(compJson.nodes[0].expected_model, 'happywan');

  // 3) P2-08：OiiOii CLI 路径缺失时立即输出 OIIOII_CLI_JS 设置指引
  assert.throws(
    () => runOiioii(['points', 'balance', '--json'], { cliJs: path.join(tmp, 'missing-oiioii-cli.js'), maxTries: 1 }),
    /OIIOII_CLI_JS/u,
  );
});

test('sync --check 静帧独立复审硬门禁：拦截未审新图、换图重采、缺项回执、顶层数组、损坏JSON与冲突结论，豁免已签发历史定稿图', async (t) => {
  const makeTestPng = (w, h, fillByte = 0) => {
    const chunk = (tag, bytes) => {
      const out = Buffer.alloc(bytes.length + 12);
      out.writeUInt32BE(bytes.length);
      out.write(tag, 4);
      bytes.copy(out, 8);
      out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
      return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const stride = w * 3 + 1;
    const pixels = Buffer.alloc(stride * h, fillByte);
    for (let y = 0; y < h; y++) pixels[y * stride] = 0;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  };

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-still-review-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const initRes = 初始化(tmpRoot, { 项目: 'PJSTILL', 名称: '静帧复审门禁剧' });
  const projDir = initRes.项目目录;
  fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({ aspectRatio: '16:9', enableOiiOii: false }, null, 2), 'utf8');

  const scriptRel = '制作资料/剧本/第1集/EP01_剧本.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.writeFileSync(path.join(projDir, scriptRel), [
    '# 第 1 集《冰裂截击》',
    '## 场 1｜冰裂前哨 · 夜',
    '**苏璃〔开口〕**　三秒后引爆气密栓！',
  ].join('\n'), 'utf8');
  const scriptSha = 文件摘要(path.join(projDir, scriptRel)).sha256;

  const wsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  const voiceAbs = path.join(wsDir, '04_声音', 'v_main.wav');
  const img1Rel = '03_资产/KF_E01_S01_v1.png';
  const img2Rel = '03_资产/KF_E01_S01_v2.png';
  const img1Abs = path.join(wsDir, img1Rel);
  const img2Abs = path.join(wsDir, img2Rel);
  fs.mkdirSync(path.dirname(voiceAbs), { recursive: true });
  fs.mkdirSync(path.dirname(img1Abs), { recursive: true });
  fs.writeFileSync(voiceAbs, makeWav(2.0));
  fs.writeFileSync(img1Abs, makeTestPng(640, 360, 12));
  fs.writeFileSync(img2Abs, makeTestPng(640, 360, 180));
  const img1Sha = 文件摘要(img1Abs).sha256;
  const img2Sha = 文件摘要(img2Abs).sha256;
  assert.notEqual(img1Sha, img2Sha);

  const reviewFile = path.join(projDir, '生产过程', '制作准备', '静帧验收记录.json');
  let epAssetId = '';
  let derivedCanvasRel = '';

  const saveAdoptDerive = (version, baseVersion, imgRel, imgSha, withMemCanvas = false, mediaType = 'image') => {
    运行项目(tmpRoot, 'PJSTILL', true, ctx => {
      if (!epAssetId) epAssetId = 登记(ctx, { 类型: 'EP', 标题: '第1集', 原因: '初始化EP01' }, 'idem-still-ep01').资产编号;
      保存(ctx, {
        资产编号: epAssetId,
        版本号: version,
        资产正文对象: {
          project_id: 'PJSTILL', asset_id: epAssetId, version, type: 'EP', refs: [],
          data: {
            episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha,
            shots: [{
              seg: 'EP01-S01', duration: 22, ratio: '16:9', platform: 'toonflow', resolution: '720p',
              refs: [
                { mediaType, rel: imgRel, sha256: imgSha, role:'首帧' },
                { mediaType: 'audio', rel: '04_声音/v_main.wav' },
              ],
              prompt: '22 秒，16:9，720p。0-22s：按 {{ref 1}} 首帧固定中景，苏璃扣紧引信 {{ref 2}}[画内开口]：“三秒后引爆气密栓！”',
            }],
          },
        },
      });
      采用版本(ctx, { 资产编号: epAssetId, 版本号: version, ...(baseVersion ? { 基于版本: baseVersion } : {}), 依据: '测试采用' });
      const opts = { 资产: epAssetId, 纯Toonflow: true };
      if (withMemCanvas && derivedCanvasRel) {
        const memRel = path.isAbsolute(derivedCanvasRel) ? path.relative(projDir, derivedCanvasRel).replace(/\\/g, '/') : derivedCanvasRel;
        fs.copyFileSync(path.join(projDir, memRel), path.join(projDir, '独立回读.json'));
        opts.内存画布 = '独立回读.json';
      }
      const d = 派生采用分集产物(ctx, opts);
      derivedCanvasRel = d.派生画布 || d.画布文件;
    });
  };
  const runOnlineCheck = () => 运行项目(tmpRoot, 'PJSTILL', false, ctx => 同步检查(ctx, { offline: false }));

  // 1) 新项目从未建静帧验收记录 -> 必须阻断
  saveAdoptDerive('1.0.0', null, img1Rel, img1Sha, false, 'image/png');
  const r1 = await runOnlineCheck();
  assert.equal(r1.技术核验通过, false);
  assert.equal(r1.状态, 'blocked');
  assert.match(r1.错误.join('\n'), /未经独立复审/u);

  // 2) 只写 sha256 和 approved，无审图人或依据 -> 必须阻断
  fs.writeFileSync(reviewFile, JSON.stringify({ records: [{ sha256: img1Sha, status: 'approved' }] }), 'utf8');
  const r2 = await runOnlineCheck();
  assert.equal(r2.技术核验通过, false);
  assert.match(r2.错误.join('\n'), /缺少审图人或审图依据/u);

  // 3) 顶层直接放数组（未包在 records/记录 中） -> 必须阻断
  fs.writeFileSync(reviewFile, JSON.stringify([{ sha256: img1Sha, status: 'rejected' }]), 'utf8');
  const r3 = await runOnlineCheck();
  assert.equal(r3.技术核验通过, false);
  assert.match(r3.错误.join('\n'), /结构无效/u);

  // 4) 损坏 JSON -> 必须阻断
  fs.writeFileSync(reviewFile, '{broken', 'utf8');
  const r4 = await runOnlineCheck();
  assert.equal(r4.技术核验通过, false);
  assert.match(r4.错误.join('\n'), /解析失败/u);

  // 5) 同摘要先列 12-22 退回、再列 12-21 通过 -> 冲突必须阻断
  fs.writeFileSync(reviewFile, JSON.stringify({
    records: [
      { sha256: img1Sha, status: 'rejected', reviewer: '审图A', note: '穿帮', reviewedAt: '2026-12-22T08:00:00Z' },
      { sha256: img1Sha, status: 'approved', reviewer: '审图B', note: '无问题', reviewedAt: '2026-12-21T08:00:00Z' },
    ],
  }), 'utf8');
  const r5 = await runOnlineCheck();
  assert.equal(r5.技术核验通过, false);
  assert.match(r5.错误.join('\n'), /冲突结论/u);

  // 6) 当前摘要明确退回 -> 必须阻断
  fs.writeFileSync(reviewFile, JSON.stringify({
    records: [{ sha256: img1Sha, status: 'rejected', reviewer: '独立审图', note: '手部穿帮' }],
  }), 'utf8');
  const r6 = await runOnlineCheck();
  assert.equal(r6.技术核验通过, false);
  assert.match(r6.错误.join('\n'), /独立审图已退回.*手部穿帮/u);

  const pass = { sha256: img1Sha, episode:1, shot:'S01',position:'start',status: 'approved', reviewer: '审图A', evidence: '核对手部接触点' };
  for (const extra of [{ 结论: '退回' }, { reviewer: false }, { evidence: {} }, { reviewer: {} }, { evidence: false },
    { 审图者: '审图B' }, { status: ['approved'] }]) {
    fs.writeFileSync(reviewFile, JSON.stringify({ records: [{ ...pass, ...extra }] }));
    const res = await runOnlineCheck();
    assert.equal(res.技术核验通过, false, JSON.stringify(extra));
    assert.match(res.错误.join(), /静帧验收阻断/u);
  }
  const missing = { sha256: img1Sha, status: 'approved' };
  for (const records of [[pass, missing], [missing, pass], [
    { sha256: img1Sha, status: 'pending', reviewedAt: '2026-11-02' }, { ...pass, reviewedAt: '2026-11-01' },
  ]]) {
    fs.writeFileSync(reviewFile, JSON.stringify({ records }));
    assert.equal((await runOnlineCheck()).技术核验通过, false);
  }
  fs.writeFileSync(reviewFile, JSON.stringify({ records: [
    { sha256: img1Sha, status: 'pending' }, { ...pass, 结论: '通过' },
  ] }));
  assert.equal((await runOnlineCheck()).技术核验通过, true);
  // 7) 当前摘要有完整通过回执 -> 放行
  fs.writeFileSync(reviewFile, JSON.stringify({
    records: [{ ...pass, reviewer: '独立审图', note: '1:1 实看无穿帮' }],
  }), 'utf8');
  const r7 = await runOnlineCheck();
  assert.equal(r7.技术核验通过, true);
  assert.equal(r7.送生成交接结论, 'technical_verified');

  // 8) 通过后换图并重新采用 1.1.0、派生，保留 1.0.0 旧回执 -> 新摘要必须阻断
  saveAdoptDerive('1.1.0', '1.0.0', img2Rel, img2Sha, true, 'IMAGE');
  const { 读取美术取用 } = await import('../源码/美术取用.mjs');
  运行项目(tmpRoot, 'PJSTILL', false, ctx => {
    const history = 读取美术取用(ctx, 2, []);
    assert.deepEqual(history.list.上集末镜.参考.map(r => r.sha256), [img2Sha]);
    assert.deepEqual(history.classify(img2Sha, img2Rel).历史采用, [epAssetId + '@1.1.0']);
  });
  const r8 = await runOnlineCheck();
  assert.equal(r8.技术核验通过, false);
  assert.match(r8.错误.join('\n'), /已有其他通过件/u);

  // 9) 已有正式签发证据（signed_for_release REPORT 绑定 EP 1.2.0 含 img1）的历史静帧可免补录验收文件，但改版 1.3.0 换新图 img2 仍必拦
  saveAdoptDerive('1.2.0', '1.1.0', img1Rel, img1Sha, true);
  fs.rmSync(reviewFile);
  const signoffRel = '交付/EP01_发布签发单.json';
  fs.mkdirSync(path.join(projDir, '交付'), { recursive: true });
  const { resolveMediaTools } = await import('../源码/制作送模四视图.mjs');
  const mp4 = '交付/EP01_测试片.mp4';
  const clip = spawnSync(resolveMediaTools().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=64x64:r=2',
    '-t', '1', '-c:v', 'mpeg4', path.join(projDir, mp4)], { windowsHide: true });
  assert.equal(clip.status, 0, clip.stderr?.toString());
  const video = { file: mp4, sha256: 文件摘要(path.join(projDir, mp4)).sha256 };
  const valid = { episode: 1, signedAt: new Date().toISOString(), signedBy: '测试签发人', files: [video] };
  const signoff = path.join(projDir, signoffRel);
  const policyFile = path.join(projDir, '配置/美术取用.json');
  const owner = epAssetId + '@1.2.0';
  const digest = 运行项目(tmpRoot, 'PJSTILL', false, ctx => 精确版本(ctx, epAssetId, '1.2.0').清单SHA256);
  function legacy(fields) {
    fs.writeFileSync(policyFile, JSON.stringify({ 历史留档: { [owner]: { 集号: 1, 清单SHA256: digest, ...fields } } }));
  }
  // 免签旧分镜只能只读比对，不能代替签发；任意同名文件也不能授权。
  fs.writeFileSync(signoff, JSON.stringify(valid));
  assert.equal((await runOnlineCheck()).技术核验通过, false);
  legacy({ 仅离线: true });
  const checkOffline = () => 运行项目(tmpRoot, 'PJSTILL', false, ctx => 同步检查(ctx, { offline: true }));
  assert.equal((await checkOffline()).状态, 'checked');
  assert.equal((await runOnlineCheck()).技术核验通过, false);
  legacy({ 仅离线: true, 清单SHA256: img2Sha });
  assert.equal((await checkOffline()).状态, 'blocked');
  legacy({ 签发单SHA256: 文件摘要(signoff).sha256 });
  assert.equal((await runOnlineCheck()).技术核验通过, true);
  fs.writeFileSync(signoff, JSON.stringify({ ...valid, episode: 2 }));
  legacy({ 签发单SHA256: 文件摘要(signoff).sha256 });
  assert.equal((await runOnlineCheck()).技术核验通过, false);

  let repId, last;
  const subtitle = '交付/EP01_测试字幕.vtt';
  fs.writeFileSync(path.join(projDir, subtitle), 'WEBVTT\n\n');
  const archive = [video, { file: subtitle, sha256: 文件摘要(path.join(projDir, subtitle)).sha256 }];
  const adoptReport = (version, doc) => {
    fs.writeFileSync(signoff, JSON.stringify(doc));
    const signoffSha256 = 文件摘要(signoff).sha256;
    运行项目(tmpRoot, 'PJSTILL', true, ctx => {
      repId ??= 登记(ctx, { 类型: 'REPORT', 标题: '第1集定稿签发' }, 'idem-rep-01').资产编号;
      保存(ctx, { 资产编号: repId, 版本号: version, 资产正文对象: {
        project_id: 'PJSTILL', asset_id: repId, version, type: 'REPORT',
        refs: [{ asset_id: epAssetId, version: '1.2.0', role: '签发对应分镜' }],
        data: { episode: 1, release: { status: 'signed_for_release', signoff: signoffRel, signoffSha256, files: archive } },
      } });
      采用版本(ctx, { 资产编号: repId, 版本号: version, ...(last ? { 基于版本: last } : {}), 依据: '临时项目验证' });
    });
    last = version;
  };
  for (const [i, patch] of [{ files: [] }, { episode: undefined }, { episode: 2 },
    { episode: [1] }, { project_id: 'PJOTHER' }, { signedBy: '' }, { signedAt: '2000-01-01' },
    { files: [video, { ...video, file: '交付/缺片.mp4' }] }, { files: [{ ...video, sha256: img1Sha }] }].entries()) {
    adoptReport('1.0.' + i, { ...valid, ...patch });
    assert.equal((await runOnlineCheck()).技术核验通过, false, JSON.stringify(patch));
  }
  // 有 REPORT 不能在其摘要失效后退回旧制。
  fs.writeFileSync(signoff, JSON.stringify(valid));
  legacy({ 签发单SHA256: 文件摘要(signoff).sha256 });
  assert.equal((await runOnlineCheck()).技术核验通过, false);
  adoptReport('1.1.0', valid);
  const r9a = await runOnlineCheck();
  assert.equal(r9a.技术核验通过, true, r9a.错误.join());
  fs.writeFileSync(path.join(projDir, subtitle), '字幕发生漂移');
  assert.equal((await runOnlineCheck()).技术核验通过, false);
  fs.writeFileSync(path.join(projDir, subtitle), 'WEBVTT\n\n');
  fs.writeFileSync(reviewFile, JSON.stringify({ records: [{ ...pass, status: 'rejected' }] }));
  assert.equal((await runOnlineCheck()).技术核验通过, false);
  fs.rmSync(reviewFile);
  // 随后改版 1.3.0 塞入未经复审的新图 img2 -> 即使存在旧签发 REPORT，新图仍必须阻断
  saveAdoptDerive('1.3.0', '1.2.0', img2Rel, img2Sha, true);
  const r9b = await runOnlineCheck();
  assert.equal(r9b.技术核验通过, false);
  assert.match(r9b.错误.join('\n'), /未经独立复审/u);
  saveAdoptDerive('1.4.0', '1.3.0', img1Rel, img1Sha, true);
  assert.equal((await runOnlineCheck()).技术核验通过, false, '旧签发不能豁免新版对同图的新取用');
  assert.throws(() => saveAdoptDerive('1.5.0', '1.4.0', img1Rel, img1Sha, true, 'video'), /媒体类型/);
});
