import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { guardToonflowMcpWrite } from '../源码/Toonflow写前校验.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 保存 } from '../源码/资产.mjs';
import { 生成备稿包, 同步设定入库 } from '../源码/编剧备稿.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { verifyAllSync } from '../源码/verify_all_sync.mjs';
import { createOfflineMockProvider, runNewApiVideoPreflight } from '../源码/verify_newapivideo_preflight.mjs';
import {
  evaluateStageAssetRules,
  extractShotStageMetadata,
  validateStateLedgerSchema,
} from '../源码/连戏与批处理门禁.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 渲染时间线 } from '../源码/后期/渲染.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { auditChineseSubtitleAlignment } from '../源码/后期/合规固化2026.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = path.join(ROOT, '工作室', '入口', '工作室.mjs');
const BINS = resolveMediaBinaries();

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function makeVideoWithAudio(outPath, { dur = 3.0, freq = 440, fps = 24 } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=#1e293b:s=1920x1080:r=${fps}:d=${dur}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    outPath,
  ], { env: BINS.env });
}

function makeToneWav(outPath, dur = 1.2, freq = 880) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`,
    '-c:a', 'pcm_s16le',
    outPath,
  ], { env: BINS.env });
}

function measureWindowMeanVolumeDb(mediaPath, startSec, durSec) {
  const res = spawnSync(BINS.ffmpeg, [
    '-hide_banner',
    '-ss', String(startSec),
    '-t', String(durSec),
    '-i', mediaPath,
    '-vn',
    '-af', 'volumedetect',
    '-f', 'null', '-',
  ], { env: BINS.env, encoding: 'utf8' });
  const stderr = `${res.stdout || ''}\n${res.stderr || ''}`;
  const m = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i);
  if (!m) throw new Error(`未能读取 mean_volume: ${stderr}`);
  return m[1] === '-inf' ? -100 : Number(m[1]);
}

test('P0-1 画布写前校验：恢复全量 SHA-256 比对、支持 4000 字分页补读，尾部差异或截断未补齐立即阻断', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-1-toonflow-guard-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const prefix24k = '镜内连续推进，冰原风雪呼啸。'.repeat(1800); // > 25,000 chars
  assert.ok(prefix24k.length > 24000);

  const diskPrompt = `${prefix24k}【尾部签名_DISK_VERSION_A】`;
  const memDiffTailPrompt = `${prefix24k}【尾部签名_MCP_VERSION_B】`;

  const canvasPath = path.join(tmpDir, '48 制作｜正剧第5集.json');
  const makeCanvasObj = (promptText) => ({
    id: 'canvas-48',
    name: '48 制作｜正剧第5集',
    toonflowCanvas: true,
    nodes: [
      {
        id: 'vid-1',
        type: 'newApiVideo',
        position: { x: 100, y: 200 },
        ports: [],
        data: { label: 'EP05-S01', prompt: promptText, duration: 8 },
        outputs: {},
      },
    ],
    edges: [],
  });
  fs.writeFileSync(canvasPath, JSON.stringify(makeCanvasObj(diskPrompt), null, 2), 'utf8');

  const wrapMcpJson = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });

  // 构造遵循真实 Toonflow MCP textLimit<=4000 契约的分页模拟 mcpCall
  function makeMockMcpCall(fullMemPrompt, { breakContinuation = false } = {}) {
    const getNodeCalls = [];
    const mcpCall = async (_method, params) => {
      const toolName = params?.name;
      const toolArgs = params?.arguments?.args || {};
      if (toolName === 'findCanvasNodes') {
        return wrapMcpJson({ nodes: [{ id: 'vid-1' }], hasMore: false });
      }
      if (toolName === 'getCanvasEdges') {
        return wrapMcpJson({ edges: [], hasMore: false });
      }
      if (toolName === 'getCanvasNodes') {
        getNodeCalls.push(toolArgs);
        assert.ok(
          toolArgs.textLimit === undefined || toolArgs.textLimit <= 4000,
          `MCP textLimit 不得超过 4000，实传: ${toolArgs.textLimit}`,
        );
        const limit = toolArgs.textLimit || 4000;
        const normPath = Array.isArray(toolArgs.path) ? toolArgs.path.join('.') : toolArgs.path;
        if (normPath === 'data.prompt') {
          if (breakContinuation) {
            return wrapMcpJson({
              nodes: [{
                id: 'vid-1',
                path: ['data', 'prompt'],
                value: '',
                truncated: [{ path: ['data', 'prompt'], total: fullMemPrompt.length, nextOffset: toolArgs.textOffset || 0 }],
              }],
            });
          }
          const offset = Number(toolArgs.textOffset ?? toolArgs.valueOffset ?? 0);
          const slice = fullMemPrompt.slice(offset, offset + limit);
          const nextOffset = offset + slice.length;
          return wrapMcpJson({
            nodes: [{
              id: 'vid-1',
              path: ['data', 'prompt'],
              value: slice,
              truncated: nextOffset < fullMemPrompt.length
                ? [{ path: ['data', 'prompt'], total: fullMemPrompt.length, nextOffset }]
                : [],
            }],
          });
        }
        const firstSlice = fullMemPrompt.slice(0, limit);
        return wrapMcpJson({
          nodes: [{
            id: 'vid-1',
            type: 'newApiVideo',
            position: { x: 100, y: 200 },
            ports: [],
            data: { label: 'EP05-S01', prompt: firstSlice, duration: 8 },
            outputs: {},
            truncated: fullMemPrompt.length > limit
              ? [{ path: ['data', 'prompt'], total: fullMemPrompt.length, nextOffset: limit }]
              : [],
          }],
        });
      }
      throw new Error(`Unexpected MCP tool: ${toolName}`);
    };
    return { mcpCall, getNodeCalls };
  }

  // 1) 仅 20,000 字符之后尾部不同 -> 必须阻断！
  const diffMock = makeMockMcpCall(memDiffTailPrompt);
  const diffRes = await guardToonflowMcpWrite({
    diskPath: canvasPath,
    target: { canvasId: 'canvas-48' },
    mcpCall: diffMock.mcpCall,
  });
  assert.equal(diffRes.允许写入, false, '20,000 字符之后的尾部差异必须被全量哈希拦截');
  assert.equal(diffRes.状态, 'blocked');
  assert.ok(diffMock.getNodeCalls.length >= 6, '应通过 <=4000 字分页补齐完整 >24k 文本');

  // 2) 全量完全一致 -> 分页补齐后放行
  const sameMock = makeMockMcpCall(diskPrompt);
  const sameRes = await guardToonflowMcpWrite({
    diskPath: canvasPath,
    target: { canvasId: 'canvas-48' },
    mcpCall: sameMock.mcpCall,
  });
  assert.equal(sameRes.允许写入, true, `全量一致时分页补读后应放行: ${JSON.stringify(sameRes)}`);

  // 3) 字段被截断且无法补读 -> 直接阻断
  const brokenMock = makeMockMcpCall(diskPrompt, { breakContinuation: true });
  const truncRes = await guardToonflowMcpWrite({
    diskPath: canvasPath,
    target: { canvasId: 'canvas-48' },
    mcpCall: brokenMock.mcpCall,
  });
  assert.equal(truncRes.允许写入, false);
  assert.ok(
    `${truncRes.结论 || ''}${truncRes.提示 || ''}`.includes('截断'),
    `应明确报截断阻断: ${JSON.stringify(truncRes)}`,
  );
});

test('P0-2 分镜台词硬对账：正式 CLI 缺 --剧本 或台词覆盖率 0% 均以退出码 1 阻断，仅完整豁免清单可放行局部补拍', (t) => {
  const projId = 'PJ982';
  const projDir = path.join(ROOT, '项目', projId);
  fs.rmSync(projDir, { recursive: true, force: true });
  t.after(() => fs.rmSync(projDir, { recursive: true, force: true }));

  初始化(ROOT, { 项目: projId, 名称: '台词硬对账回归测试' });
  const epDir = path.join(projDir, '制作资料', '剧本', '第1集');
  const promptDir = path.join(epDir, '实送净稿_1.0.0');
  fs.mkdirSync(promptDir, { recursive: true });

  const scriptRel = '制作资料/剧本/第1集/EP01_定稿.md';
  fs.writeFileSync(path.join(projDir, scriptRel), [
    '# 第 1 集《铁门警报》',
    '## 场 1　地堡走廊 · 夜',
    '**林风〔开口〕**　千万别碰那扇高压铁门！',
  ].join('\n'), 'utf8');

  // 实送净稿完全漏掉该句台词（0% 覆盖率）
  fs.writeFileSync(
    path.join(promptDir, 'EP01-S01_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。\n0–6s：固定中景，林风站在幽暗走廊尽头伸手拦住同伴，红灯闪烁。Locked-off tripod shot, no cuts.\n',
    'utf8',
  );

  const sourceRel = '制作资料/剧本/第1集/实送净稿_1.0.0';

  // 1) 省略 --剧本 -> 正式 CLI 必须退出码 1 阻断
  const noScriptRun = runCli(['质检', '分镜工程', '--项目', projId, '--来源', sourceRel, '--json']);
  assert.equal(noScriptRun.status, 1, `省略 --剧本 必须返回非零退出码: ${noScriptRun.stdout}`);
  assert.ok(noScriptRun.stdout.includes('--剧本'), noScriptRun.stdout);

  // 2) 传入 --剧本 但台词覆盖率 0% -> 正式 CLI 必须退出码 1 阻断
  const missLineRun = runCli(['质检', '分镜工程', '--项目', projId, '--来源', sourceRel, '--剧本', scriptRel, '--json']);
  assert.equal(missLineRun.status, 1, `0% 台词覆盖率必须返回退出码 1: ${missLineRun.stdout}`);
  assert.ok(missLineRun.stdout.includes('剧本台词漏拍阻断P0'), missLineRun.stdout);

  // 3) 传入残缺 --豁免清单（缺留用镜头清单） -> 仍阻断
  const badExemptRel = '生产过程/制作准备/残缺豁免.json';
  fs.mkdirSync(path.dirname(path.join(projDir, badExemptRel)), { recursive: true });
  fs.writeFileSync(path.join(projDir, badExemptRel), JSON.stringify({
    retainedShots: [],
    exemptDialogues: ['千万别碰那扇高压铁门！'],
  }), 'utf8');
  const badExemptRun = runCli([
    '质检', '分镜工程', '--项目', projId, '--来源', sourceRel, '--剧本', scriptRel, '--豁免清单', badExemptRel, '--json',
  ]);
  assert.equal(badExemptRun.status, 1);

  // 4) 传入同时具备留用镜头与豁免台词的完整局部补拍豁免清单 -> 退出码 0 放行
  const okExemptRel = '生产过程/制作准备/局部补拍豁免.json';
  fs.writeFileSync(path.join(projDir, okExemptRel), JSON.stringify({
    retainedShots: ['EP01-S02_原留用对白镜'],
    exemptDialogues: ['千万别碰那扇高压铁门！'],
  }), 'utf8');
  const okExemptRun = runCli([
    '质检', '分镜工程', '--项目', projId, '--来源', sourceRel, '--剧本', scriptRel, '--豁免清单', okExemptRel, '--json',
  ]);
  assert.equal(okExemptRun.status, 0, `完整局部补拍豁免清单应放行: ${okExemptRun.stdout}\n${okExemptRun.stderr}`);
});

test('P0-3 双端同步防漏检：同级 OiiOii_EP12 坏 JSON/残条立即阻断；99 制作｜正剧第22集.json 进入正式体检与预检，归档画布按发布状态排除', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-3-dual-sync-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const tfDir = path.join(tmpDir, '生产过程', '制作准备', 'Toonflow工作区');
  const primaryOiioii = path.join(tfDir, 'OiiOii短段手点入口');
  const siblingOiioii = path.join(tfDir, 'OiiOii_EP12');
  fs.mkdirSync(path.join(tfDir, 'assets'), { recursive: true });
  fs.mkdirSync(primaryOiioii, { recursive: true });
  fs.mkdirSync(siblingOiioii, { recursive: true });

  const refImg = path.join(tfDir, 'assets', 'hero_face.png');
  fs.writeFileSync(refImg, PNG_1X1);

  const validPromptFile = path.join(tmpDir, '制作资料', '剧本', '第1集', '实送净稿', 'EP1-S01.txt');
  fs.mkdirSync(path.dirname(validPromptFile), { recursive: true });
  const validPrompt = '6 秒，16:9，1080p。\n0–6s：固定中景，主角 @图片1 推门观察。Locked-off tripod shot, no cuts.';
  fs.writeFileSync(validPromptFile, validPrompt, 'utf8');

  const writeValidOiioiiBundle = (dir, seg, clientId) => {
    fs.writeFileSync(path.join(dir, 'oiioii_upload_cache.json'), JSON.stringify({
      'assets/hero_face.png': 'hogi://image/hero_face',
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'oiioii_drafts_result.json'), JSON.stringify({
      mapping: [{
        seg,
        client_id: clientId,
        status: 'empty',
        duration: 6,
        refUris: ['hogi://image/hero_face'],
        refLocalPaths: ['assets/hero_face.png'],
      }],
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'oiioii_composition.json'), JSON.stringify({
      nodes: [{
        client_id: clientId,
        prompt: validPrompt,
        generation_config: { duration: 6, resolution: '1080p', model_version: 'magi-2' },
        references: [{ uri: 'hogi://image/hero_face' }],
      }],
    }, null, 2), 'utf8');
  };
  writeValidOiioiiBundle(primaryOiioii, 'EP1-S01', 'cid-ep1-s01');

  // A) 同级 OiiOii_EP12 放入坏 JSON -> 必须阻断
  const sibDrafts = path.join(siblingOiioii, 'oiioii_drafts_result.json');
  const sibComp = path.join(siblingOiioii, 'oiioii_composition.json');
  fs.writeFileSync(sibComp, '{ bad_json: [', 'utf8');
  const badJsonRes = verifyAllSync({
    toonsDir: tfDir,
    oiioiiDir: primaryOiioii,
    offline: true,
  });
  assert.equal(badJsonRes.允许手点, false, '同级 OiiOii_EP12 坏 JSON 必须阻断');
  assert.ok(badJsonRes.错误.some(e => e.includes('OiiOii_EP12') && e.includes('Invalid JSON')), JSON.stringify(badJsonRes.错误));
  await assert.rejects(
    () => runNewApiVideoPreflight({ workspaceDir: tfDir, provider: createOfflineMockProvider() }),
    /OiiOii_EP12.*Invalid JSON/i,
    'newApiVideo 独立预检同样不得静默吞掉同级 OiiOii_EP12 坏 JSON',
  );

  // B) 同级 OiiOii_EP12 留下只有 seg/status/duration 的残条 -> 双端均必须阻断
  fs.writeFileSync(sibDrafts, JSON.stringify({
    mapping: [{ seg: 'EP12-S01', status: 'empty', duration: 6 }],
  }), 'utf8');
  fs.writeFileSync(sibComp, JSON.stringify({ nodes: [] }), 'utf8');
  const stubRes = verifyAllSync({
    toonsDir: tfDir,
    oiioiiDir: primaryOiioii,
    offline: true,
  });
  assert.equal(stubRes.允许手点, false, '同级 OiiOii_EP12 残条清单必须阻断');
  assert.ok(stubRes.错误.some(e => e.includes('EP12-S01')), JSON.stringify(stubRes.错误));
  await assert.rejects(
    () => runNewApiVideoPreflight({ workspaceDir: tfDir, provider: createOfflineMockProvider() }),
    /OiiOii_EP12.*EP12-S01/i,
    'newApiVideo 独立预检同样必须拦截同级 OiiOii_EP12 残条清单',
  );

  // 修复同级 OiiOii_EP12 为合法清单
  writeValidOiioiiBundle(siblingOiioii, 'EP12-S01', 'cid-ep12-s01');

  // C) 99 制作｜正剧第22集.json 放违规视频节点（480p + generateAudio:true + 悬空 {{ref 2}}），正式入口体检和预检都必须命中阻断！
  const canvas99Active = path.join(tfDir, '99 制作｜正剧第22集.json');
  fs.writeFileSync(canvas99Active, JSON.stringify({
    toonflowCanvas: true,
    name: '99 制作｜正剧第22集',
    nodes: [
      {
        id: 'img-1',
        type: 'remote-imageInputNode',
        data: { label: '主角脸特', outputs: { image: { value: { url: 'assets/hero_face.png' } } } },
      },
      {
        id: 'vid-99',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP22-S01',
          model: ['newApiVideo', 'seedance2.5-301010-face'],
          mode: 'multi_ref',
          ratio: '16:9',
          resolution: '480p',
          duration: 20,
          generateAudio: true,
          prompt: '【参考职责】{{ref 1}} 主角，{{ref 2}} 悬空引用。\n0–20s：主角推门。',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'img-1', target: 'vid-99', sourceHandle: 'image', targetHandle: 'in' }],
  }, null, 2), 'utf8');

  // 同时放一张已归档发布画布（即使里面有坏节点也应按发布状态排除）
  const archivedCanvas = path.join(tfDir, '15 制作｜正剧第3集_旧版.json');
  fs.writeFileSync(archivedCanvas, JSON.stringify({
    toonflowCanvas: true,
    releaseStatus: 'published',
    archived: true,
    nodes: [{
      id: 'vid-old',
      type: 'remote-videoGenerationNode',
      data: {
        label: 'EP03-OLD',
        model: ['newApiVideo', 'seedance2.5-301010-face'],
        resolution: '480p',
        duration: 20,
        generateAudio: true,
        prompt: '{{ref 9}}',
      },
    }],
    edges: [],
  }, null, 2), 'utf8');

  const syncWith99Bad = verifyAllSync({
    toonsDir: tfDir,
    oiioiiDir: primaryOiioii,
    offline: true,
  });
  assert.equal(syncWith99Bad.允许手点, false, '99 制作｜正剧第22集.json 必须实际进入 verifyAllSync 校验');
  assert.ok(syncWith99Bad.错误.some(e => e.includes('99 制作｜正剧第22集.json')), JSON.stringify(syncWith99Bad.错误));
  assert.ok(!syncWith99Bad.错误.some(e => e.includes('15 制作｜正剧第3集_旧版.json')), '已归档发布画布应按状态排除');

  await assert.rejects(
    () => runNewApiVideoPreflight({ workspaceDir: tfDir, provider: createOfflineMockProvider() }),
    /可选生成音轨|99 制作｜正剧第22集\.json|悬空|resolution/i,
    '99 制作｜正剧第22集.json 必须实际进入 newApiVideo 离线预检并拦截坏节点',
  );

  // 修复 99 号正剧画布后双端全部通过（同时证明已归档的 15 号画布被干净排除）
  fs.writeFileSync(canvas99Active, JSON.stringify({
    toonflowCanvas: true,
    name: '99 制作｜正剧第22集',
    nodes: [
      {
        id: 'img-1',
        type: 'remote-imageInputNode',
        data: { label: '主角脸特', outputs: { image: { value: { url: 'assets/hero_face.png' } } } },
      },
      {
        id: 'vid-99',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP22-S01',
          model: ['newApiVideo', 'seedance2.5-301010-face'],
          mode: 'multi_ref',
          ratio: '16:9',
          resolution: '720p',
          duration: 20,
          generateAudio: false,
          prompt: '【参考职责】{{ref 1}} 主角脸特。\n0–20s：主角推门观察。',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'img-1', target: 'vid-99', sourceHandle: 'image', targetHandle: 'in' }],
  }, null, 2), 'utf8');

  const sync99Clean = verifyAllSync({
    toonsDir: tfDir,
    oiioiiDir: primaryOiioii,
    offline: true,
  });
  assert.equal(sync99Clean.允许手点, true, `修复 99 号正剧画布后应通过: ${JSON.stringify(sync99Clean.错误)}`);

  const preflight99Clean = await runNewApiVideoPreflight({ workspaceDir: tfDir, provider: createOfflineMockProvider() });
  assert.equal(preflight99Clean.ok, true);
  assert.equal(preflight99Clean.totalNodes, 1, '99 号正剧画布中的 1 个视频节点应进入预检且归档画布被排除');
});

test('P0-4 STATE 强校验与主源统一：拒绝普通列表/-9/EPX/单章倒退入库，编剧与导演共用已采用冻结快照并校验唯一上集', (t) => {
  // 1) 四种坏 STATE 输入全部返回 ok: false
  assert.equal(validateStateLedgerSchema('# 状态台账\n- 第 1 集：积分 100\n- 第 2 集：积分 200\n').ok, false, '普通列表不得当成合法状态表放行');
  assert.equal(validateStateLedgerSchema('| 集数 | 章节 | 余额 | 状态 |\n| --- | --- | --- | --- |\n| 第 1 集 | 第 1 章 | -9 | 正常 |\n').ok, false, '裸 -9 余额必须拦截');
  assert.equal(validateStateLedgerSchema('| 集数 | 章节 | 余额 | 状态 |\n| --- | --- | --- | --- |\n| EPX | 第 1 章 | 100 | 正常 |\n').ok, false, 'EPX 非法集号必须拦截');
  assert.equal(validateStateLedgerSchema([
    '| 集数 | 对应原著章节 | 积分余额 | 状态 |',
    '| --- | --- | --- | --- |',
    '| 第 1 集 | 第 20 章 | 100 | 正常 |',
    '| 第 2 集 | 第 2 章 | 150 | 正常 |',
  ].join('\n')).ok, false, '普通章节从第 20 章倒退到第 2 章必须拦截');

  // 2) 入库门禁 + 编剧与导演共用 SQLite 已采用快照
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-4-state-ssot-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  初始化(tmpRoot, { 项目: 'PJ904', 名称: '状态主源统一回归' });
  const projDir = path.join(tmpRoot, '项目', 'PJ904');
  const setDir = path.join(projDir, '制作资料', '剧情与设定');
  const chDir = path.join(projDir, '制作资料', '原著分章', '正文');
  const scriptDir = path.join(projDir, '制作资料', '剧本', '第2集');
  fs.mkdirSync(setDir, { recursive: true });
  fs.mkdirSync(chDir, { recursive: true });
  fs.mkdirSync(scriptDir, { recursive: true });

  fs.writeFileSync(path.join(chDir, 'Ch001.md'), '# 第1章\n<!-- ORIGINAL_BODY_START -->\n开局获得 180 积分。\n<!-- ORIGINAL_BODY_END -->\n', 'utf8');
  fs.writeFileSync(path.join(chDir, 'Ch002.md'), '# 第2章\n<!-- ORIGINAL_BODY_START -->\n林风继续向北探索。\n<!-- ORIGINAL_BODY_END -->\n', 'utf8');

  // 尚未建立任何 STATE-*.md 时，非首集（第2章 / 第2集）即使不显式传 --上集 也必须阻断
  assert.throws(
    () => 运行项目(tmpRoot, 'PJ904', false, c => 生成备稿包(c, { 章: '2' })),
    /非首集缺少已采用 STATE/,
    '无 STATE-*.md 时非首集备稿绝不得静默裸跑',
  );

  // 坏 STATE 尝试通过 同步设定入库 写入 SQLite -> 必须抛错阻断
  const stateRel = '制作资料/剧情与设定/STATE-001_主状态台账_1.0.0.md';
  const statePath = path.join(projDir, stateRel);
  fs.writeFileSync(statePath, '# 状态台账\n- 第 1 集：余额 -9\n', 'utf8');
  assert.throws(
    () => 运行项目(tmpRoot, 'PJ904', true, c => 同步设定入库(c, {
      条目: [{ 类型: 'STATE', 标题: '主状态台账', 文件: stateRel, 版本号: '1.0.0', 采用: true }],
    })),
    /STATE 状态库入库拦截/,
    '坏 STATE 绝不得写入 SQLite 与冻结快照',
  );

  // 写入合法 EP01 状态并正式同步采用入库（版本 1.0.0，余额 180）
  fs.writeFileSync(statePath, [
    '# 状态台账',
    '| 集数 | 对应原著章节 | 积分与物资结余 | 伤损与挂钩 |',
    '| --- | --- | --- | --- |',
    '| 第 1 集 | 第 1 章 | 积分精确余额 180，铁斧×1 | 左臂轻擦伤 |',
  ].join('\n'), 'utf8');
  const syncOk = 运行项目(tmpRoot, 'PJ904', true, c => 同步设定入库(c, {
    条目: [{ 类型: 'STATE', 标题: '主状态台账', 文件: stateRel, 版本号: '1.0.0', 采用: true }],
  }));
  const stateAssetId = (syncOk.明细 || syncOk.同步明细)[0].资产编号;

  // 在 SQLite 中额外保存一个【未采用】的候选版本 2.0.0（余额 99999），保持当前采用仍为 1.0.0
  运行项目(tmpRoot, 'PJ904', true, c => 保存(c, {
    资产编号: stateAssetId,
    版本号: '2.0.0',
    资产正文对象: {
      project_id: 'PJ904',
      asset_id: stateAssetId,
      version: '2.0.0',
      type: 'STATE',
      refs: [],
      data: {
        content: [
          '# 状态台账',
          '| 集数 | 对应原著章节 | 积分与物资结余 | 伤损与挂钩 |',
          '| --- | --- | --- | --- |',
          '| 第 1 集 | 第 1 章 | 积分精确余额 99999，神装×9 | 满血 |',
        ].join('\n'),
      },
    },
  }));

  const ep2Script = path.join(scriptDir, 'EP02_北行.md');
  fs.writeFileSync(ep2Script, [
    '# 第 2 集《北行》',
    '## 场 1　冰原山口 · 昼',
    '**林风〔开口〕**　握紧铁斧，继续往前走！',
  ].join('\n'), 'utf8');

  // 编剧备稿包与导演备镜包均读取 SQLite 已采用的 1.0.0（余额 180），绝不误读未采用候选 2.0.0！
  const writerRes = 运行项目(tmpRoot, 'PJ904', false, c => 生成备稿包(c, {
    章: '2',
    上集: 'EP01',
    输出: '生产过程/制作准备/EP02_备稿包.md',
  }));
  const writerText = fs.readFileSync(path.join(projDir, '生产过程/制作准备/EP02_备稿包.md'), 'utf8');
  assert.ok(writerText.includes('180'), '编剧备稿包应读取 SQLite 已采用快照中的余额 180');
  assert.ok(!writerText.includes('99999'));

  const directorRes = 运行项目(tmpRoot, 'PJ904', false, c => 生成导演备镜包(c, {
    剧本: ep2Script,
    上集: 'EP01',
    输出: '生产过程/制作准备/EP02_导演备镜包.md',
  }));
  const directorText = fs.readFileSync(path.join(projDir, '生产过程/制作准备/EP02_导演备镜包.md'), 'utf8');
  assert.ok(directorText.includes('180'), '导演备镜包应读取同一份 SQLite 已采用快照中的余额 180');
  assert.ok(!directorText.includes('99999'));

  // 磁盘偷塞未同步影子 STATE-001_..._9.9.9.md 时，编剧与导演双双阻断防偷读
  const shadowPath = path.join(setDir, 'STATE-001_主状态台账_9.9.9.md');
  fs.writeFileSync(shadowPath, '| 集数 | 章节 | 余额 | 状态 |\n| --- | --- | --- | --- |\n| 第 1 集 | 第 1 章 | 99999 | 满血 |\n', 'utf8');
  assert.throws(() => 运行项目(tmpRoot, 'PJ904', false, c => 生成备稿包(c, { 章: '2', 上集: 'EP01' })), /影子文件/);
  assert.throws(() => 运行项目(tmpRoot, 'PJ904', false, c => 生成导演备镜包(c, { 剧本: ep2Script, 上集: 'EP01' })), /影子文件/);
  fs.unlinkSync(shadowPath);

  // 非首集缺少唯一已定稿上集（写 EP03 时 EP02 尚未定稿入库） -> 编剧与导演双双阻断
  const ep3Script = path.join(scriptDir, 'EP03_跳集.md');
  fs.writeFileSync(ep3Script, '# 第 3 集《跳集》\n## 场 1　营地\n**林风〔开口〕**　出发！\n', 'utf8');
  assert.throws(
    () => 运行项目(tmpRoot, 'PJ904', false, c => 生成备稿包(c, { 章: '2', 上集: 'EP02' })),
    /精确匹配到唯一上集|未找到上集|尚未在已采用/,
  );
  assert.throws(
    () => 运行项目(tmpRoot, 'PJ904', false, c => 生成导演备镜包(c, { 剧本: ep3Script })),
    /精确匹配到唯一上集|未找到上集|尚未在已采用/,
    '非首集缺少唯一已定稿上集时导演备镜必须阻断',
  );
});

test('P0-5 CLI 启动与模块依赖树完整性：从工作室入口递归解析全部相对静态导入均真实存在、受 Git 跟踪且 --帮助 零报错启动', () => {
  const helpRun = runCli(['--帮助']);
  assert.equal(helpRun.status, 0, `studio --帮助 启动失败: ${helpRun.stderr}`);
  const parsed = JSON.parse(helpRun.stdout);
  assert.equal(parsed.成功, true);

  // 递归扫描 工作室/入口 与 工作室/源码 下的全部相对 import，确认无一悬空缺失
  const visited = new Set();
  const queue = [CLI];
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    assert.equal(fs.existsSync(cur), true, `运行依赖模块缺失: ${cur}`);
    const code = fs.readFileSync(cur, 'utf8');
    for (const m of code.matchAll(importRe)) {
      const target = path.resolve(path.dirname(cur), m[1]);
      assert.equal(fs.existsSync(target), true, `${path.relative(ROOT, cur)} 导入的目标模块不存在: ${m[1]}`);
      if (target.endsWith('.mjs') || target.endsWith('.js')) queue.push(target);
    }
  }
  assert.ok(visited.size >= 20, `应遍历完整运行依赖模块树，实际扫描 ${visited.size} 个模块`);

  // 在 Git 仓库内进一步核验：全部运行依赖模块、工作室/模板/*.md 与 电影视听分册/*.md 均必须受 Git 跟踪（零未跟踪漏交）
  if (fs.existsSync(path.join(ROOT, '.git'))) {
    const trackedOut = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    const trackedSet = new Set(trackedOut.split(/\r?\n/u).map(s => s.trim()).filter(Boolean));
    const mustTrackAbs = [
      ...visited,
      ...fs.readdirSync(path.join(ROOT, '工作室', '模板'))
        .filter(f => f.endsWith('.md'))
        .map(f => path.join(ROOT, '工作室', '模板', f)),
      ...fs.readdirSync(path.join(ROOT, '工作室', '资料来源', '电影视听分册'))
        .filter(f => f.endsWith('.md'))
        .map(f => path.join(ROOT, '工作室', '资料来源', '电影视听分册', f)),
    ];
    for (const absFile of mustTrackAbs) {
      const rel = path.relative(ROOT, absFile).replace(/\\/g, '/');
      assert.equal(trackedSet.has(rel), true, `交付依赖未纳入 Git 跟踪（干净检出将缺失）: ${rel}`);
    }
  }
});

test('P1-6 逐镜阶段资产版本锁与无头人台拦截：跨换装集禁提前穿、缺章号阻断、「回忆画面」正文不豁免、无头人台禁送视频', (t) => {
  const stageRules = [
    { id: 'fur_coat', label: '初期兽皮袄', speaker: '林风', validChRange: [1, 18], validEpRange: [1, 10], matchPatterns: ['兽皮袄'] },
    { id: 'tac_jacket', label: 'Ch19战术冲锋衣', speaker: '林风', validChRange: [19, 30], validEpRange: [10, 20], matchPatterns: ['战术冲锋衣'] },
    { id: 'ch_only_blade', label: '纯章级寒铁刃', validChRange: [19, 30], matchPatterns: ['寒铁刃'] },
  ];

  // 1) 跨 Ch18-19 集（EP10），Ch18 镜头绑定 Ch19 战术冲锋衣 -> 必须阻断
  const earlyWear = evaluateStageAssetRules(
    '03_资产/角色定妆/林风_战术冲锋衣_正面全身.png',
    { epNum: 10, minCh: 18, maxCh: 18 },
    stageRules,
    { seg: 'EP10-S01' },
  );
  assert.equal(earlyWear.length, 1, 'Ch18 镜头提前穿 Ch19 战术冲锋衣必须阻断');

  // 2) 跨 Ch18-19 换装集（EP10 整集上下文 18-19 或仅 epNum=10 无逐镜章段），使用阶段衣装 -> 必须阻断
  const crossRangeWear = evaluateStageAssetRules(
    '03_资产/角色定妆/林风_战术冲锋衣_正面全身.png',
    { epNum: 10, minCh: 18, maxCh: 19 },
    stageRules,
    { seg: 'EP10-S02' },
  );
  assert.equal(crossRangeWear.length, 1, '跨章范围 18-19 未收窄到单镜合法章段必须阻断');

  const transitionNoChWear = evaluateStageAssetRules(
    '03_资产/角色定妆/林风_战术冲锋衣_正面全身.png',
    { epNum: 10, minCh: null, maxCh: null },
    stageRules,
    { seg: 'EP10-S02B' },
  );
  assert.equal(transitionNoChWear.length, 1, '换装过渡集 EP10 缺少逐镜章段标记时必须阻断');

  // 3) 缺章号时纯章级规则绝不默认放行 -> 必须阻断
  const unknownStage = evaluateStageAssetRules(
    '03_资产/道具/寒铁刃_单品图.png',
    { epNum: null, minCh: null, maxCh: null },
    stageRules,
    { seg: 'S03' },
  );
  assert.equal(unknownStage.length, 1, '缺章号时纯章级规则必须阻断');

  // 4) 正文写「回忆画面」不得豁免整条提示词；仅显式指定 flashbackShots 或首行 [闪回镜] 才豁免该镜
  const metaFromProse = extractShotStageMetadata({
    seg: 'EP09-S04',
    prompt: '0–6s：林风脑海浮现回忆画面，他站在冰崖上。',
  });
  assert.equal(metaFromProse.isFlashbackShot, false, '正文出现“回忆画面”绝不得被识别为闪回豁免镜');
  const proseHijack = evaluateStageAssetRules(
    '03_资产/角色定妆/林风_战术冲锋衣_正面全身.png',
    { epNum: 9, minCh: 18, maxCh: 18, isFlashbackShot: metaFromProse.isFlashbackShot },
    stageRules,
    { seg: 'EP09-S04' },
  );
  assert.equal(proseHijack.length, 1, '正文出现“回忆画面”绝不得自动豁免穿帮衣装');

  const designatedFlashback = evaluateStageAssetRules(
    '03_资产/角色定妆/林风_兽皮袄_正面全身.png',
    { epNum: 12, minCh: 20, maxCh: 20 },
    stageRules,
    { seg: 'EP12-S05', flashbackShots: ['EP12-S05'] },
  );
  assert.equal(designatedFlashback.length, 0, '显式登记在 flashbackShots 的指定闪回镜可豁免');

  // 5) 无头/空气服装人台送入视频分镜或画布 -> 导演体检与同步门禁双双阻断
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-6-mannequin-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const tfDir = path.join(tmpDir, '生产过程', '制作准备', 'Toonflow工作区');
  const assetDir = path.join(tfDir, '03_资产', '角色定妆');
  fs.mkdirSync(assetDir, { recursive: true });
  const mannequinImg = path.join(assetDir, '林风_空气人台_无头正背服装图.png');
  fs.writeFileSync(mannequinImg, PNG_1X1);

  const canvasPath = path.join(tfDir, '20 制作｜正剧第10集.json');
  fs.writeFileSync(canvasPath, JSON.stringify({
    toonflowCanvas: true,
    name: '20 制作｜正剧第10集',
    nodes: [
      {
        id: 'img-m',
        type: 'remote-imageInputNode',
        data: { label: '林风无头服装人台', outputs: { image: { value: { url: '03_资产/角色定妆/林风_空气人台_无头正背服装图.png' } } } },
      },
      {
        id: 'vid-1',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP10-S01',
          model: ['newApiVideo', 'seedance2.5-301010-face'],
          ratio: '16:9',
          resolution: '720p',
          duration: 20,
          prompt: '【参考职责】{{ref 1}} 取服装。\n0–20s：固定中景，林风转身离开。',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'img-m', target: 'vid-1', sourceHandle: 'image', targetHandle: 'in' }],
  }, null, 2), 'utf8');

  const dirAudit = auditStoryboardDirecting({ projectDir: tmpDir, sourceAbs: canvasPath });
  assert.equal(dirAudit.状态, 'blocked');
  assert.ok(dirAudit.错误.some(e => e.includes('人台')), `导演体检必须拦截无头服装人台送视频: ${JSON.stringify(dirAudit.错误)}`);

  const syncAudit = verifyAllSync({ toonsDir: tfDir, offline: true });
  assert.equal(syncAudit.允许手点, false);
  assert.ok(syncAudit.错误.some(e => e.includes('人台')), `verifyAllSync 必须拦截无头服装人台送视频: ${JSON.stringify(syncAudit.错误)}`);
});

test('P1-7 显式挑卡缺失/重号写前阻断，且无手点交接单时照常校验专属制作补充「当前引用」', async (t) => {
  const projId = 'PJ987';
  const projDir = path.join(ROOT, '项目', projId);
  fs.rmSync(projDir, { recursive: true, force: true });
  t.after(() => fs.rmSync(projDir, { recursive: true, force: true }));

  初始化(ROOT, { 项目: projId, 名称: '挑卡与专属补充断链回归' });
  const chDir = path.join(projDir, '制作资料', '原著分章', '正文');
  const scriptDir = path.join(projDir, '制作资料', '剧本', '第1集');
  fs.mkdirSync(chDir, { recursive: true });
  fs.mkdirSync(scriptDir, { recursive: true });

  fs.writeFileSync(path.join(chDir, 'Ch001.md'), '# 第1章\n风雪夜归人。\n', 'utf8');
  const scriptRel = '制作资料/剧本/第1集/EP01_风雪.md';
  fs.writeFileSync(path.join(projDir, scriptRel), '# 第 1 集《风雪》\n## 场 1　山神庙 · 夜\n**林风〔开口〕**　火快灭了。\n', 'utf8');

  // 1) 导演 CLI 传 --挑卡 53,999 -> 退出码 1 且不写出输出文件
  const dirOutRel = '生产过程/制作准备/EP01_导演备镜包_不应写出.md';
  const dirMissingRun = runCli(['导演', '备镜包', '--项目', projId, '--剧本', scriptRel, '--挑卡', '53,999', '--输出', dirOutRel]);
  assert.equal(dirMissingRun.status, 1, '缺卡 999 必须返回退出码 1');
  assert.equal(fs.existsSync(path.join(projDir, dirOutRel)), false, '缺卡阻断时绝不得先写出备镜包文件');

  // 2) 导演 CLI 传重号 --挑卡 53,53 -> 退出码 1 且不写出输出文件
  const dirDupRun = runCli(['导演', '备镜包', '--项目', projId, '--剧本', scriptRel, '--挑卡', '53,53', '--输出', dirOutRel]);
  assert.equal(dirDupRun.status, 1, '重复挑卡 53,53 必须返回退出码 1');
  assert.equal(fs.existsSync(path.join(projDir, dirOutRel)), false);

  // 3) 编剧 CLI 传 --挑卡 53,999 -> 退出码 1 且不写出输出文件
  const writerOutRel = '生产过程/制作准备/EP01_编剧备稿包_不应写出.md';
  const writerMissingRun = runCli(['编剧', '备稿包', '--项目', projId, '--章', '1', '--挑卡', '53,999', '--输出', writerOutRel]);
  assert.equal(writerMissingRun.status, 1, '编剧备稿缺卡 999 必须返回退出码 1');
  assert.equal(fs.existsSync(path.join(projDir, writerOutRel)), false, '缺卡阻断时绝不得先写出备稿包文件');

  // 4) 项目内没有任何 *手点交接单*.md，但 <编号>专属制作补充.md 的「当前引用」挂了标准加粗列表断链 -> studio sync --check 必须拦截！
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区'), { recursive: true });
  fs.writeFileSync(path.join(projDir, '制作资料', `${projId}专属制作补充.md`), [
    `# ${projId} 专属制作补充`,
    '## 当前引用',
    '- **主角定妆真源**：[丢失的角色卡](剧情与设定/角色/不存在的主角卡.md)',
  ].join('\n'), 'utf8');

  const syncRes = await 运行项目(ROOT, projId, false, c => 同步检查(c, { offline: true }));
  assert.equal(syncRes.状态, 'blocked', '无手点交接单时也必须校验专属制作补充的「当前引用」');
  assert.ok(
    syncRes.错误.some(e => e.includes('当前引用') && e.includes('不存在的主角卡.md')),
    `应精确报出专属制作补充当前引用缺失: ${JSON.stringify(syncRes.错误)}`,
  );
});

test('P1-8 剪辑起稿唯一定版选片：EP05_S01 与 EP5-S01 精确合一并保留多级拆镜后缀，同镜多候选回片未定版即阻断', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-8-shot-pairing-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const ctx = { id: 'PJ908', dir: tmpDir };
  const proj1 = path.join(tmpDir, '交付', 'OpenFilm工程', 'EP05_配对测试');
  const rawAud1 = path.join(proj1, 'raw_audio');
  const rawVid1 = path.join(proj1, 'raw_video');

  // EP05_S01_take.wav + EP5-S01_take.mp4（集号前导零与分隔符不同） + 多级拆镜 S04B1 / S04B2
  makeToneWav(path.join(rawAud1, 'EP05_S01_take.wav'), 1.2, 660);
  makeVideoWithAudio(path.join(rawVid1, 'EP5-S01_take.mp4'), { dur: 2.0, freq: 330 });
  makeToneWav(path.join(rawAud1, 'EP05_S04B1.wav'), 1.0, 660);
  makeVideoWithAudio(path.join(rawVid1, 'EP5-S04B1.mp4'), { dur: 1.8, freq: 330 });
  makeToneWav(path.join(rawAud1, 'EP05_S04B2.wav'), 1.0, 660);
  makeVideoWithAudio(path.join(rawVid1, 'EP5-S04B2.mp4'), { dur: 1.8, freq: 330 });

  const res1 = 起稿时间线(ctx, { 工程: proj1, 音频目录: 'raw_audio', 底片目录: 'raw_video' });
  assert.equal(res1.镜头总数, 3, 'EP05_S01 与 EP5-S01 必须合并为 1 镜，且保留 S04B1/S04B2 两镜，共 3 镜');
  assert.equal(res1.缺陷待兜底数, 0, '绝不得拆出缺片占位镜');
  const tl1 = JSON.parse(fs.readFileSync(res1.时间线文件, 'utf8'));
  assert.ok(tl1.shots.every(s => s.mode === 'direct' && s.video && s.voice));

  // 同镜同时存在原回片与 _V2：未给采用清单必须阻断；给了采用清单只取唯一版本，绝不把候选追加进正片
  const proj2 = path.join(tmpDir, '交付', 'OpenFilm工程', 'EP05_多回片定版');
  makeToneWav(path.join(proj2, 'raw_audio', 'EP05_S01.wav'), 1.2, 660);
  makeVideoWithAudio(path.join(proj2, 'raw_video', 'EP5-S01.mp4'), { dur: 2.0, freq: 330 });
  makeVideoWithAudio(path.join(proj2, 'raw_video', 'EP5-S01_V2.mp4'), { dur: 2.5, freq: 440 });

  assert.throws(
    () => 起稿时间线(ctx, { 工程: proj2, 音频目录: 'raw_audio', 底片目录: 'raw_video' }),
    /存在多个候选视频回片.*且未在采用清单中定版唯一文件/,
    '同镜多候选未定版时必须直接阻断',
  );

  fs.writeFileSync(path.join(proj2, '采用清单.json'), JSON.stringify({
    adoptedVideos: { 'EP5-S01': 'EP5-S01_V2.mp4' },
  }, null, 2), 'utf8');

  const res2 = 起稿时间线(ctx, {
    工程: proj2,
    音频目录: 'raw_audio',
    底片目录: 'raw_video',
    采用清单: path.join(proj2, '采用清单.json'),
  });
  assert.equal(res2.镜头总数, 1, '采用清单定版后只允许编译唯一 1 条镜头，绝不追加落选候选片');
  const tl2 = JSON.parse(fs.readFileSync(res2.时间线文件, 'utf8'));
  assert.ok(tl2.shots[0].video.src.endsWith('EP5-S01_V2.mp4'));
});

test('P1-9 同期声优先与逐段替换窗口：默认保留底片同期声、窗口外现场声不被抹杀，无替换窗叠铺外置对白立即阻断', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-9-sync-audio-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const ctx = { id: 'PJ909', dir: tmpDir };
  const proj = path.join(tmpDir, '交付', 'OpenFilm工程', 'EP06_同期声保护');

  // 底片全程 3.2s 带有可用原生同期声（前半段旧台词，1.8s–3.2s 为系统提示音与现场风声）
  makeVideoWithAudio(path.join(proj, 'raw_video', 'EP06-S01.mp4'), { dur: 3.2, freq: 320 });
  // 外置补录干声仅 1.0s
  makeToneWav(path.join(proj, 'raw_audio', 'EP06-S01.wav'), 1.0, 880);

  // 1) 默认起稿（不传任何 --保留原声 参数）必须默认保留底片同期声，并为外置干声自动生成 replaceWindow
  const draft = 起稿时间线(ctx, { 工程: proj, 音频目录: 'raw_audio', 底片目录: 'raw_video' });
  const tl = JSON.parse(fs.readFileSync(draft.时间线文件, 'utf8'));
  assert.equal(tl.shots[0].video.muted, false, '起稿默认必须保留可用同期声');
  assert.ok(tl.shots[0].voice.replaceWindow, '配外置干声的同期声镜头必须自动带 replaceWindow');
  tl.shots[0].voice.text = '替换后的首句台词';
  fs.writeFileSync(draft.时间线文件, JSON.stringify(tl, null, 2), 'utf8');

  // 标准化 + 编译 + 渲染后实测音频电平：窗口外 (2.0s–2.9s) 的底片同期声必须完整存活！
  await 标准化媒体(ctx, { 工程: proj, 档位: 'preview' });
  await 编译时间线(ctx, { 工程: proj, 档位: 'preview' });
  const renderRes = await 渲染时间线(ctx, { 工程: proj, 档位: 'preview', 跳过验收: true });
  const tailMeanDb = measureWindowMeanVolumeDb(renderRes.纯净母版.路径, 2.0, 0.9);
  assert.ok(tailMeanDb > -35, `替换窗口外的原生系统音与现场声不得被静音抹杀，实测电平: ${tailMeanDb} dB`);

  // 2) 若删掉 replaceWindow 且不静音底片，直接把外置主对白铺在同期声上 -> 编译与体检均必须阻断！
  const badTl = JSON.parse(fs.readFileSync(draft.时间线文件, 'utf8'));
  const voiceSrc = badTl.shots[0].voice.src;
  delete badTl.shots[0].voice;
  badTl.audioTracks = {
    track_vo_main: [{
      id: 'dup_vo',
      src: voiceSrc,
      startSec: 0.2,
      duration: 1.0,
      text: '未标替换窗的叠音对白',
    }],
  };
  fs.writeFileSync(draft.时间线文件, JSON.stringify(badTl, null, 2), 'utf8');

  await assert.rejects(
    () => 编译时间线(ctx, { 工程: proj, 档位: 'preview' }),
    /replaceWindow/,
    '混音编译前必须拦截未声明 replaceWindow 的外置对白叠铺',
  );
  // 跳过编译体检写出后，单独运行 OpenFilm 体检也必须阻断
  await 编译时间线(ctx, { 工程: proj, 档位: 'preview', 跳过体检: true });
  const qc = auditOpenFilmProjectDir(proj);
  assert.equal(qc.状态, 'blocked');
  assert.ok(qc.错误.some(e => e.includes('replaceWindow')), JSON.stringify(qc.错误));
});

test('P1-10 中文字幕译文与实际音频落点对账：拦截 EXIT 对齐无关汉字，anchorShotId+offsetSec 外语音频在 12.5s 精准对齐', async (t) => {
  // 1) EXIT 对齐“今天天气真好” -> 无论是否声明 zhText，均必须拦截！
  const tlWithTarget = {
    foreignSigns: [{ id: 'c_exit', start: 1.0, end: 3.0, rawText: 'EXIT', zhText: '安全出口' }],
  };
  const exitWrongWithTarget = auditChineseSubtitleAlignment({
    timeline: tlWithTarget,
    subtitles: [{ start: 1.0, end: 3.0, text: '今天天气真好' }],
  });
  assert.ok(exitWrongWithTarget.length > 0, 'EXIT 指定译文“安全出口”时绝不得放过“今天天气真好”');

  const tlNoTarget = {
    foreignSigns: [{ id: 'c_exit', start: 1.0, end: 3.0, rawText: 'EXIT' }],
  };
  const exitWrongNoTarget = auditChineseSubtitleAlignment({
    timeline: tlNoTarget,
    subtitles: [{ start: 1.0, end: 3.0, text: '今天天气真好' }],
  });
  assert.ok(exitWrongNoTarget.length > 0, 'EXIT 未绑定译文或 cueId 时绝不得把同时间窗无关中文判成通过');

  const exitRight = auditChineseSubtitleAlignment({
    timeline: tlWithTarget,
    subtitles: [{ start: 1.0, end: 3.0, text: '前方安全出口' }],
  });
  assert.equal(exitRight.length, 0, `匹配指定译文时应通过: ${JSON.stringify(exitRight)}`);

  // 2) anchorShotId + offsetSec 让外语唱词从 12.5s 开始：编译自动生成字幕与体检必须共用 12.5s–15.5s 坐标！
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-10-sub-anchor-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const ctx = { id: 'PJ910', dir: tmpDir };
  const proj = path.join(tmpDir, '交付', 'OpenFilm工程', 'EP07_锚点字幕');
  makeVideoWithAudio(path.join(proj, 'raw', 's1.mp4'), { dur: 6.0, freq: 220 });
  makeVideoWithAudio(path.join(proj, 'raw', 's2.mp4'), { dur: 6.0, freq: 220 });
  makeVideoWithAudio(path.join(proj, 'raw', 's3.mp4'), { dur: 6.0, freq: 220 });
  makeToneWav(path.join(proj, 'raw', 'foreign_song.wav'), 3.0, 520);

  const tlPath = path.join(proj, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    schemaVersion: '1.0',
    episodeId: 'EP07',
    episodeNumber: 7,
    title: '锚点外语字幕校验',
    fps: 24,
    width: 1920,
    height: 1080,
    compliance: { enabled: true, aiNotice: true, aiNoticeText: 'AI生成制作提示' },
    shots: [
      { id: 'S01', mode: 'direct', duration: 6.0, video: { src: 'raw/s1.mp4', in: 0, out: 6.0, muted: true } },
      { id: 'S02', mode: 'direct', duration: 6.0, video: { src: 'raw/s2.mp4', in: 0, out: 6.0, muted: true } },
      { id: 'S03', mode: 'direct', duration: 6.0, video: { src: 'raw/s3.mp4', in: 0, out: 6.0, muted: true } },
    ],
    overlays: [],
    audioTracks: {
      track_amb: [
        {
          id: 'song_en_1',
          src: 'raw/foreign_song.wav',
          anchorShotId: 'S03', // S01(6s) + S02(6s) = 12.0s
          offsetSec: 0.5,      // 实际音频落点 = 12.5s – 15.5s！
          duration: 3.0,
          lang: 'en',
          text: 'Into the frozen night',
          zhText: '走入凛冽寒夜',
        },
      ],
    },
  }, null, 2), 'utf8');

  const compRes = await 编译时间线(ctx, { 工程: proj, 档位: 'preview' });
  assert.ok(compRes);

  const assFiles = fs.readdirSync(path.join(proj, 'exports')).filter(f => f.endsWith('.ass'));
  assert.ok(assFiles.length >= 1, '应输出 ASS 字幕文件');
  const assContent = fs.readFileSync(path.join(proj, 'exports', assFiles[0]), 'utf8');
  assert.ok(assContent.includes('0:00:12.50,0:00:15.50'), `字幕必须生成在 12.50s–15.50s 而非片头 0–2s:\n${assContent}`);
  assert.ok(assContent.includes('走入凛冽寒夜'));

  const qcOk = auditOpenFilmProjectDir(proj, { checkCompliance2026: true });
  assert.equal(qcOk.状态, 'passed', `12.5s 锚点字幕应通过 OpenFilm 合规体检: ${JSON.stringify(qcOk.错误)}`);

  // 反证：如果字幕被错打在片头 0–3s，OpenFilm 体检必须因 12.5s–15.5s 未覆盖而阻断！
  const wrongTl = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  wrongTl.subtitles = [{ id: 'wrong_at_head', start: 0, end: 3.0, text: '走入凛冽寒夜' }];
  // 删除或阻止自动补字幕，模拟人工把字幕错打在 0–3s
  delete wrongTl.audioTracks.track_amb[0].zhText;
  fs.writeFileSync(tlPath, JSON.stringify(wrongTl, null, 2), 'utf8');
  await 编译时间线(ctx, { 工程: proj, 档位: 'preview', 跳过体检: true });
  const qcWrongPos = auditOpenFilmProjectDir(proj, { checkCompliance2026: true });
  assert.equal(qcWrongPos.状态, 'blocked', '字幕错打在片头 0–3s 而未覆盖 12.5s–15.5s 实际音频落点时必须阻断');

  // 边界验证：当现有字幕与必译事件重叠 70%（如 12.2s–14.6s 重叠 2.1s/3.0s=70%，不足有效跨度 2.7s）时，自动合并译文必须扩窗或补尾以通过自检
  const partialOverlapTl = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  partialOverlapTl.audioTracks.track_amb[0].zhText = '走入凛冽寒夜';
  partialOverlapTl.subtitles = [{ id: 'host_70pct', start: 12.2, end: 14.6, text: '远处歌声响起' }];
  fs.writeFileSync(tlPath, JSON.stringify(partialOverlapTl, null, 2), 'utf8');
  await 编译时间线(ctx, { 工程: proj, 档位: 'preview' });
  const qcPartial = auditOpenFilmProjectDir(proj, { checkCompliance2026: true });
  assert.equal(qcPartial.状态, 'passed', `70% 部分重叠宿主字幕合并译文后应自动扩窗通过自检: ${JSON.stringify(qcPartial.错误)}`);
});
