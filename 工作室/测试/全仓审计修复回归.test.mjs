import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { 生成备稿包, 同步设定入库, 导出设定快照 } from '../源码/编剧备稿.mjs';
import { 分场试写输入 } from '../源码/分场试写.mjs';
import { makeVideoSafeFourView } from '../源码/制作送模四视图.mjs';
import { 生成导演备镜包, parseScriptForDirector } from '../源码/导演备镜.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 检查OpenFilm工程 } from '../源码/OpenFilm体检.mjs';
import { buildAssContent, computeTimelineMediaDigest, escapeFfmpegFilterPath, 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { buildOverlayCompositeFilterGraph } from '../源码/后期/渲染.mjs';
import { renderLiveHudPage, renderLocBadgePage, renderParallax25dPage, renderSysBarPage } from '../源码/后期/HUD模板.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { buildAtempoChain, buildAudioEventFilterChain, buildMasterAudioFilterGraph } from '../源码/后期/剪辑精修.mjs';
import { extractSegFromLabel, buildSafeNodeUpdate } from '../源码/build_oiioii_workspace.mjs';
import { checkOiioiiManifestAndRemote, checkToonflowCanvases, compileOiiOiiPromptTags, DEFAULT_LEAKED_META_RE, findFragmentSecondRanges, sha256Text, stripDialogueQuotes } from '../源码/verify_all_sync.mjs';
import { 扫描镜头导演信号 } from '../源码/镜头正文.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { analyzePromptSpeechRate, analyzeScriptCapacity, applyTolerantSearchReplace, parseSearchReplacePairs, 回填剧本Patch, 回填分镜Patch } from '../源码/盲审打包与回填.mjs';
import { assertNoOutboundSecrets } from '../源码/红队网页桥/控制与调用.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

function writeSilentWav(filePath, seconds = 1, sampleRate = 8000) {
  const dataSize = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + dataSize, 0x80);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
}

test('项目初始化、异步事务提交与回滚、设定自动同步与防剧透范围过滤', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-audit-reg-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const initRes = 初始化(tempRoot, { 项目: 'PJ901', 名称: '测试新剧' });
  assert.equal(initRes.项目编号, 'PJ901');
  const projDir = path.join(tempRoot, '项目', 'PJ901');
  assert.equal(fs.existsSync(path.join(projDir, '制作资料', '原著分章', '索引卡')), true);
  const supText = fs.readFileSync(path.join(projDir, '制作资料', 'PJ901专属制作补充.md'), 'utf8');
  assert.match(supText, /90–140s/);

  // 1) Async callback COMMIT + null body/refs guard + backslash path normalization in data.files
  await 运行项目(tempRoot, 'PJ901', true, async (ctx) => {
    await new Promise((r) => setTimeout(r, 15));
    const reg = 登记(ctx, { 类型: 'REPORT', 标题: '异步登记项' });
    assert.throws(
      () => 保存(ctx, { 资产编号: reg.资产编号, 版本号: '1.0.0', 资产正文对象: [] }),
      /资产正文须为 JSON 对象/,
    );
    assert.throws(
      () => 保存(ctx, {
        资产编号: reg.资产编号,
        版本号: '1.0.0',
        资产正文对象: {
          schema_version: 1,
          project_id: 'PJ901',
          asset_id: reg.资产编号,
          version: '1.0.0',
          type: 'REPORT',
          title: '异步登记项',
          refs: null,
          data: {},
        },
      }),
      /正文需要 data 对象和 refs 数组/,
    );
    fs.writeFileSync(path.join(projDir, '制作资料', 'note.txt'), 'ok', 'utf8');
    const saved = 保存(ctx, {
      资产编号: reg.资产编号,
      版本号: '1.0.0',
      文件: [{ 相对路径: '制作资料/note.txt', 来源相对路径: '制作资料/note.txt' }],
      资产正文对象: {
        schema_version: 1,
        project_id: 'PJ901',
        asset_id: reg.资产编号,
        version: '1.0.0',
        type: 'REPORT',
        title: '异步登记项',
        refs: [],
        data: { files: [{ path: '制作资料\\note.txt' }] },
      },
    });
    assert.equal(saved.版本号, '1.0.0');
  });

  // 2) Async callback ROLLBACK on rejection
  await assert.rejects(
    () => 运行项目(tempRoot, 'PJ901', true, async (ctx) => {
      await new Promise((r) => setTimeout(r, 10));
      登记(ctx, { 类型: 'REPORT', 标题: '应回滚项' });
      throw new Error('模拟异步异常');
    }),
    /模拟异步异常/,
  );

  await 运行项目(tempRoot, 'PJ901', false, (ctx) => {
    const okRow = ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 标题=?').get('异步登记项');
    const rolledBack = ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 标题=?').get('应回滚项');
    assert.ok(okRow);
    assert.equal(rolledBack, undefined);
  });

  // 3) Auto-sync changed adopted markdown settings + CRLF chapter + range spoiler filtering
  const worldRel = '制作资料/剧情与设定/WORLD-001_世界规则_1.0.0.md';
  fs.writeFileSync(
    path.join(projDir, worldRel),
    '# 世界规则\r\n- 第1—5章：基础极寒生存规则。\r\n- 第16—20章：终局反重力秘密基地曝光。\r\n- Ch16–20：伏图舰队降临。\r\n',
    'utf8',
  );
  const propRel = '制作资料/剧情与设定/PROP_道具台账.md';
  fs.writeFileSync(
    path.join(projDir, propRel),
    '| 编号 | 名称 | 首次章 | 说明 |\n| --- | --- | --- | --- |\n| P01 | 石斧 | Ch01 | 开局工具；Ch16–Ch20 升级激光刃 |\n',
    'utf8',
  );
  fs.mkdirSync(path.join(projDir, '制作资料', '原著分章', '正文'), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, '制作资料', '原著分章', '正文', 'Ch001.md'),
    '\uFEFF# 第1章 寒夜\r\n<!-- ORIGINAL_BODY_START -->\r\n林默紧握石斧站在雪夜里。\r\n',
    'utf8',
  );

  await 运行项目(tempRoot, 'PJ901', true, (ctx) => {
    const firstSync = 同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 标题: 'WORLD-001', 文件: worldRel, 版本号: '1.0.0', 采用: true },
        { 类型: 'PROP', 标题: 'PROP-001', 文件: propRel, 版本号: '1.0.0', 采用: true },
      ],
    });
    assert.equal(firstSync.处理条数, 2);
  });

  // Modify WORLD-001 on disk: parameterless auto-sync is banned, explicit 条目 with 基于版本 advances 1.0.0 -> 1.0.1
  fs.appendFileSync(path.join(projDir, worldRel), '- 第2章：水源识别提示。\n', 'utf8');
  await 运行项目(tempRoot, 'PJ901', true, (ctx) => {
    assert.throws(() => 同步设定入库(ctx, {}), /条目|扫盘自动采用/u);
    const explicitSync = 同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 标题: 'WORLD-001', 文件: worldRel, 版本号: '1.0.1', 基于版本: '1.0.0', 采用: true, 依据: '显式升版1.0.1' },
      ],
    });
    assert.equal(explicitSync.处理条数, 1);
    assert.equal(explicitSync.明细[0].版本号, '1.0.1');
    assert.equal(explicitSync.明细[0].采用状态, '已采用');
  });

  await 运行项目(tempRoot, 'PJ901', false, (ctx) => {
    const prep = 生成备稿包(ctx, { 章: '1' });
    assert.match(prep.备稿正文, /林默紧握石斧站在雪夜里/);
    assert.doesNotMatch(prep.备稿正文, /反重力秘密基地/);
    assert.doesNotMatch(prep.备稿正文, /伏图舰队降临/);
    assert.doesNotMatch(prep.备稿正文, /升级激光刃/);
  });
});

test('四视图防自毁保护、导演备镜非场次H2过滤与父目录音色匹配、导演体检新规则', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dir-reg-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  // 1) Four-view input === output guard must throw without deleting the source image
  const imgPath = path.join(tempDir, 'master_4view.png');
  fs.writeFileSync(imgPath, Buffer.from('89504e470d0a1a0a', 'hex'));
  assert.throws(
    () => makeVideoSafeFourView({
      inputPath: imgPath,
      outputPath: process.platform === 'win32' ? imgPath.toUpperCase() : imgPath,
    }),
    /输出路径禁止与输入原图相同/,
  );
  assert.equal(fs.existsSync(imgPath), true);

  // 2) Director prep ignores non-scene H2 and matches speaker audio by parent folder
  const projDir = path.join(tempDir, '项目', 'PJ902');
  const scriptPath = path.join(projDir, '制作资料', '剧本', 'EP1.md');
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.mkdirSync(path.join(projDir, '制作资料', '剧情与设定', '角色'), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, '制作资料', '剧情与设定', '角色', '01_林默.md'),
    '---\nasset_id: "PJ902-CHAR-001"\nname: "林默"\naliases: ["林默"]\nfirst_chapter: 1\n---\n# 林默\n',
    'utf8',
  );
  writeSilentWav(
    path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', '精裁音色母版', '林默', 'voice_clip.wav'),
    2.0,
  );
  const scriptMd = [
    '# 第 1 集',
    '## 改编总览与节奏分配',
    '本段为案头总览说明，不是实际场次。',
    '## 场 1 寒林求生',
    '> **戏眼**：雪夜求生',
    '**林默〔闭口 OS〕** 先确认四周，再动手点火！',
    '## 2D 飘字弹幕清单',
    '- 弹幕A',
  ].join('\n');
  fs.writeFileSync(scriptPath, scriptMd, 'utf8');

  const parsed = parseScriptForDirector(scriptMd);
  assert.equal(parsed.scenes.length, 1);
  assert.match(parsed.scenes[0].heading, /^场 1/);

  const prep = 生成导演备镜包(
    { id: 'PJ902', dir: projDir },
    { 剧本: '制作资料/剧本/EP1.md' },
  );
  const linSpeaker = prep.资产盘点.明细.find((s) => s.speaker === '林默');
  assert.ok(linSpeaker);
  assert.match(String(linSpeaker.audioRef), /voice_clip\.wav/);

  // 3) Director audit: 缓缓推=PUSH, opening W over late ECU, >=4 static warning, split-quote closed-OS P0
  const shotsDir = path.join(projDir, '制作资料', '剧本', '实送净稿');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.writeFileSync(
    path.join(shotsDir, 'EP1-S01_雪林建立_6s_Magi2_1080p.txt'),
    '0–6s：全景起幅建立雪林，林默站在画右中景处，镜头缓缓推向特写，最后落极特写眼神。',
    'utf8',
  );
  fs.writeFileSync(path.join(shotsDir, 'EP1-S02_观察_5s_Magi2_1080p.txt'), '0–5s：固定中景，林默蹲地观察。', 'utf8');
  fs.writeFileSync(path.join(shotsDir, 'EP1-S03_握斧_5s_Magi2_1080p.txt'), '0–5s：稳机位近景，林默握紧石斧。', 'utf8');
  fs.writeFileSync(path.join(shotsDir, 'EP1-S04_屏息_5s_Magi2_1080p.txt'), '0–5s：固定中近景，林默屏息凝视。', 'utf8');
  fs.writeFileSync(
    path.join(shotsDir, 'EP1-S05_心声误开口_6s_Magi2_1080p.txt'),
    '0–6s：固定近景，林默张嘴开口说中文：{先确认四周}，停顿半拍继续张口说：{再动手点火！}',
    'utf8',
  );
  const audit = auditStoryboardDirecting({
    projectDir: projDir,
    sourceAbs: shotsDir,
    scriptAbs: scriptPath,
  });
  assert.equal(audit.逐镜明细[0].shotSize, 'W');
  assert.equal(audit.逐镜明细[0].cameraMove, 'PUSH');
  assert.equal(audit.警告.some((w) => w.includes('[连续站桩稳镜预警]')), true);
  assert.equal(audit.错误.some((e) => e.includes('[闭口OS误改开口P0]')), true);
});

test('OpenFilm体检与后期管线：属性解析、损坏timeline阻断、9:16竖屏字幕、链式atempo与video_embedded默认不误闪避', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-post-reg-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const projRoot = path.join(tempDir, '项目', 'PJ903');
  const ofDir = path.join(projRoot, '交付', 'OpenFilm工程', 'EP1_test');
  fs.mkdirSync(ofDir, { recursive: true });
  fs.writeFileSync(path.join(ofDir, 'clip-muted.mp4'), 'dummy');
  writeSilentWav(path.join(ofDir, 'aud_s12_native.wav'), 2.0);
  fs.writeFileSync(
    path.join(ofDir, 'film.html'),
    [
      '<!doctype html><html><body>',
      "<video id='v1' src='clip-muted.mp4' start='0' duration='2' volume='1'></video>",
      "<audio id='aud_s12_native' src='aud_s12_native.wav' start='0' duration='2' volume='1'></audio>",
      '</body></html>',
    ].join('\n'),
    'utf8',
  );
  // Corrupt timeline.json must produce a blocking error
  fs.writeFileSync(path.join(ofDir, 'timeline.json'), '{ broken json', 'utf8');

  const checkRes = 检查OpenFilm工程({ id: 'PJ903', dir: projRoot }, { 工程: '交付/OpenFilm工程/EP1_test' });
  assert.equal(checkRes.状态, 'blocked');
  assert.equal(checkRes.错误.some((e) => e.includes('timeline.json JSON 语法损坏')), true);
  // clip-muted.mp4 should NOT be misparsed as having boolean `muted` attribute alongside volume='1'
  assert.equal(checkRes.警告.some((w) => w.includes('同时声明了 muted')), false);

  // FFmpeg filter path escaping for brackets & quotes
  const escaped = escapeFfmpegFilterPath("F:\\项目\\第1集[v2]\\sub'1080p.ass");
  assert.match(escaped, /\\\[v2\\\]/);

  // Native 9:16 vertical ASS scaling vs 16:9 baseline
  const ass916 = buildAssContent(
    'vertical',
    [{ start: 0, end: 2, text: '竖屏大字测试' }],
    {},
    { width: 1080, height: 1920 },
  );
  assert.match(ass916, /PlayResX:\s*1080/);
  assert.match(ass916, /PlayResY:\s*1920/);
  assert.match(ass916, /,58,/);

  // Chained atempo for <0.5x and >2.0x
  const slowChain = buildAudioEventFilterChain({ speed: 0.4, volume: 1 });
  assert.match(slowChain, /atempo=0\.5000,atempo=0\.8000/);
  const fastChain = buildAudioEventFilterChain({ speed: 2.5, volume: 1 });
  assert.match(fastChain, /atempo=2\.0000,atempo=1\.2500/);

  // video_embedded does NOT unconditionally duck BGM unless duckTrigger: true
  const graphNoDuck = buildMasterAudioFilterGraph(
    [
      { id: 've1', section: 'video_embedded', start: 0, duration: 5, volume: 1 },
      { id: 'bgm1', section: 'track_bgm', start: 0, duration: 5, volume: 0.3 },
    ],
    { totalDuration: 5, audioMix: { duckBgm: true } },
  );
  assert.doesNotMatch(graphNoDuck, /sidechaincompress/);

  const graphExplicitDuck = buildMasterAudioFilterGraph(
    [
      { id: 've1', section: 'video_embedded', duckTrigger: true, start: 0, duration: 5, volume: 1 },
      { id: 'bgm1', section: 'track_bgm', start: 0, duration: 5, volume: 0.3 },
    ],
    { totalDuration: 5, audioMix: { duckBgm: true } },
  );
  assert.match(graphExplicitDuck, /sidechaincompress/);
});

test('OiiOii序号提取与远端metadata更新判定、盲审Patch空替换与泄密拦截、红队出站密钥拦截', (t) => {
  // 1) extractSegFromLabel handles numbered prefix labels
  assert.equal(extractSegFromLabel('② 再点出片｜EP5-FIGHT-24S｜24s 即梦2.5'), 'EP5-FIGHT-24S');

  // 2) buildSafeNodeUpdate handles real OiiOii metadata['agentGen.*'] / metadata['openApi.*']
  const refUris = ['hogi://image/img1.png', 'hogi://audio/aud1.wav'];
  const rawPrompt = '0–6s：固定近景，{{ref 1}} 人物按 {{ref 2}} 说话。';
  const compiledPrompt = compileOiiOiiPromptTags('0–6s：固定近景，@图片1 人物按 @音频1 说话。', refUris);
  const liveEmptySame = {
    id: 'asset-1',
    status: 'empty',
    metadata: {
      'openApi.clientId': 'ep5_s01',
      'agentGen.prompt': compiledPrompt,
      'agentGen.duration': '6',
      'agentGen.modelVersion': 'magi2',
      'agentGen.resolution': '1080p',
      'agentGen.ratio': '16:9',
      'agentGen.referenceImages': JSON.stringify([refUris[0]]),
      'agentGen.referenceAudios': JSON.stringify([refUris[1]]),
    },
    data: {},
  };
  const plannedNode = {
    client_id: 'ep5_s01',
    title: 'EP5-S01',
    rawPrompt,
    slotMappings: [
      { slot: 1, kind: 'media', uri: refUris[0], media_type: 'image' },
      { slot: 2, kind: 'media', uri: refUris[1], media_type: 'audio' },
    ],
    references: [
      { kind: 'media', uri: refUris[0], media_type: 'image' },
      { kind: 'media', uri: refUris[1], media_type: 'audio' },
    ],
    generation_config: { model_version: 'magi2', duration: 6, resolution: '1080p', ratio: '16:9' },
  };
  const noopPlan = buildSafeNodeUpdate(liveEmptySame, plannedNode, { syncPrompt: true, replaceEmpty: true });
  assert.equal(noopPlan.action, 'noop');

  const generatedPlan = buildSafeNodeUpdate(
    { ...liveEmptySame, status: 'completed', uri: 'hogi://video/out.mp4', data: { uri: 'hogi://video/out.mp4' } },
    { ...plannedNode, rawPrompt: rawPrompt + ' 改动' },
    { syncPrompt: true, replaceEmpty: true },
  );
  assert.match(generatedPlan.action, /skip/);

  // 3) Interleaved image/audio refUris match grouped OiiOii live referenceImages/referenceAudios
  const interleavedRefs = ['hogi://image/a.png', 'hogi://audio/v1.wav', 'hogi://image/b.png'];
  const promptAt = '0–6s：固定中景，@图片1 与 @图片2 同框，按 @音频1 发声。';
  const checkRes = checkOiioiiManifestAndRemote({
    toonsDir: null,
    draftsResult: {
      workspaceId: 'ws-1',
      mapping: [
        {
          seg: 'EP1-S01',
          client_id: 'ep1_s01',
          oiioiiAssetId: 'id-1',
          status: 'empty',
          duration: 6,
          estimatedPoints: 24,
          model: 'magi2',
          resolution: '1080p',
          ratio: '16:9',
          refUris: interleavedRefs,
        },
      ],
    },
    composition: {
      nodes: [
        {
          client_id: 'ep1_s01',
          generation_config: { duration: 6 },
          references: interleavedRefs.map((uri) => ({ uri })),
          prompt: promptAt,
        },
      ],
    },
    uploadCache: {},
    liveAssets: [
      {
        id: 'id-1',
        status: 'empty',
        metadata: {
          'agentGen.duration': '6',
          'agentGen.modelVersion': 'magi2',
          'agentGen.resolution': '1080p',
          'agentGen.ratio': '16:9',
          'agentGen.referenceImages': JSON.stringify(['hogi://image/a.png', 'hogi://image/b.png']),
          'agentGen.referenceAudios': JSON.stringify(['hogi://audio/v1.wav']),
          'agentGen.prompt': compileOiiOiiPromptTags(promptAt, interleavedRefs),
        },
      },
    ],
    balancePoints: 500,
  });
  assert.equal(checkRes.ok, true, JSON.stringify(checkRes.errors));

  // 4) Blind review empty <<<REPLACE>>> deletion, scene heading preservation, secrecy check, and OiiOii overwrite guard
  const pairs = parseSearchReplacePairs('<<<SEARCH>>>\n冗余水词段落\n<<<REPLACE>>>');
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].replace, '');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-blind-reg-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  初始化(tempDir, { 项目: 'PJ904', 名称: '盲审与起稿隔离测试' });
  const projDir = path.join(tempDir, '项目', 'PJ904');
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, '配置', '同步规则.json'),
    JSON.stringify({ blindReviewRedactions: { privateSystemLeakTerms: ['私人系统', '系统积分'] } }),
    'utf8',
  );
  const scriptRel = '制作资料/剧本/EP1.md';
  fs.writeFileSync(
    path.join(projDir, scriptRel),
    [
      '# 第 1 集',
      '## 场 1 街口风雪',
      '> **戏眼**：开场冲突',
      '林默顶风前行。',
      '',
      '## 场 10 终局高潮',
      '> **戏眼**：终局对决',
      '林默拔刀迎敌。',
    ].join('\n'),
    'utf8',
  );

  // Scene 1 replacement omitting `## 场 1` must preserve `## 场 1` & `> **戏眼**` and never touch `## 场 10`
  const receiptGoodRel = '制作资料/剧本/receipt_good.md';
  fs.writeFileSync(
    path.join(projDir, receiptGoodRel),
    '<<<SCRIPT_PATCH scene="场1" mode="scene">>>\n林默压低帽檐顶风疾行。\n<<<END_SCRIPT_PATCH>>>\n',
    'utf8',
  );
  const patchRes = 回填剧本Patch({ id: 'PJ904', dir: projDir }, { 剧本: scriptRel, 回执: receiptGoodRel });
  assert.equal(patchRes.状态, 'checked');
  assert.equal(patchRes.已写入, true);
  const updatedScript = fs.readFileSync(path.join(projDir, scriptRel), 'utf8');
  assert.match(updatedScript, /## 场 1 街口风雪/);
  assert.match(updatedScript, /> \*\*戏眼\*\*：开场冲突/);
  assert.match(updatedScript, /林默压低帽檐顶风疾行/);
  assert.match(updatedScript, /## 场 10 终局高潮/);

  // Public broadcast leaking private system points must be blocked
  const receiptLeakRel = '制作资料/剧本/receipt_leak.md';
  fs.writeFileSync(
    path.join(projDir, receiptLeakRel),
    '<<<SCRIPT_PATCH scene="场1" mode="scene">>>\n**播音员〔广播〕** 他刚刚用私人系统抽到了 500 系统积分！\n<<<END_SCRIPT_PATCH>>>\n',
    'utf8',
  );
  const leakRes = 回填剧本Patch({ id: 'PJ904', dir: projDir }, { 剧本: scriptRel, 回执: receiptLeakRel, 演练: true });
  assert.equal(leakRes.状态, 'blocked');

  // Storyboard backfill must block overwriting non-empty OiiOii node
  const oiioiiDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'OiiOii短段手点入口');
  fs.mkdirSync(oiioiiDir, { recursive: true });
  fs.writeFileSync(
    path.join(oiioiiDir, 'oiioii_composition.json'),
    JSON.stringify({ nodes: [{ client_id: 'ep1_s01', seg: 'EP1-S01', duration: 6, prompt: '0–6s：固定近景，旧提示词。' }] }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(oiioiiDir, 'oiioii_drafts_result.json'),
    JSON.stringify({
      mapping: [{ seg: 'EP1-S01', client_id: 'ep1_s01', status: 'generated_adopted', remoteVideoUri: 'hogi://video/v1.mp4', duration: 6 }],
    }),
    'utf8',
  );
  const shotReceiptRel = '制作资料/剧本/shot_receipt.md';
  fs.writeFileSync(
    path.join(projDir, shotReceiptRel),
    '<<<SHOT_PATCH seg="EP1-S01" action="replace">>>\n0–6s：固定近景，试图篡改已出片节点。\n<<<END_SHOT_PATCH>>>\n',
    'utf8',
  );
  const shotRes = 回填分镜Patch(
    { id: 'PJ904', dir: projDir },
    { 目标: '生产过程/制作准备/Toonflow工作区/OiiOii短段手点入口/oiioii_composition.json', 回执: shotReceiptRel },
  );
  assert.equal(shotRes.状态, 'blocked');

  // 5) Outbound red-team secret guard blocks sensitive filenames and API keys
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: '正常文本', filePaths: ['C:/secret/.env'] }),
    /禁止上传敏感配置或密钥文件/,
  );
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: '泄露测试 sk-abcdefghijklmnopqrstuvwxyz123456', filePaths: [] }),
    /红队网页桥安全拦截/,
  );
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: 'TOONFLOW_IMAGE_UPSTREAM_KEY=abc1234567890xyz', filePaths: [] }),
    /红队网页桥安全拦截/,
  );

  // 6) CLI end-to-end wiring for --画幅 9:16 and --允许改已出片 (using temp targets so workspace stays clean)
  const cliPath = path.join(ROOT, '工作室', '入口', '工作室.mjs');
  const cliPostDir = path.join(tempDir, 'cli_of_916');
  const cliAudioDir = path.join(cliPostDir, 'raw_audio');
  writeSilentWav(path.join(cliAudioDir, '01_intro.wav'), 1.5);
  const draftOut = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, '后期', '起稿', '--项目', 'PJ904', '--工程', cliPostDir, '--音频目录', cliAudioDir, '--画幅', '9:16', '--json'],
      { encoding: 'utf8', env: { ...process.env, STUDIO_ROOT: tempDir } },
    ),
  );
  assert.equal(draftOut.成功, true);
  const draftedTl = JSON.parse(fs.readFileSync(path.join(cliPostDir, 'timeline.json'), 'utf8'));
  assert.equal(draftedTl.width, 1080);
  assert.equal(draftedTl.height, 1920);

  const allowOverrideOut = JSON.parse(
    execFileSync(
      process.execPath,
      [
        cliPath,
        '盲审',
        '回填分镜',
        '--项目',
        'PJ904',
        '--目标',
        path.join(oiioiiDir, 'oiioii_composition.json'),
        '--回执',
        path.join(projDir, shotReceiptRel),
        '--允许改已出片',
        '--演练',
        '--json',
      ],
      { encoding: 'utf8', env: { ...process.env, STUDIO_ROOT: tempDir } },
    ),
  );
  assert.equal(allowOverrideOut.成功, true);
  assert.equal(allowOverrideOut.结果.状态, 'checked');
});

test('二轮深审回归：真实FFmpeg双层路径转义、9:16竖屏HUD与140px避让、拓扑级联同步、盲审防绕过与创作正则松绑', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-pass2-reg-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  // 1) Real FFmpeg execution on Windows path with drive colon, [v2], single quote, comma, semicolon & :fontsdir=...
  const bins = resolveMediaBinaries();
  const nastyDir = path.join(tempRoot, "ff_dir_[v2],a'b;c");
  fs.mkdirSync(nastyDir, { recursive: true });
  const nastyAss = path.join(nastyDir, "sub'1080p[v2],ok;1.ass");
  const ass916 = buildAssContent('V916', [{ start: 0, end: 0.1, text: '竖屏真机字幕' }], {}, { width: 1080, height: 1920 });
  assert.match(ass916, /Style: MobileMain,[^,\n]+,58,.*?,70,140,269,1/);
  fs.writeFileSync(nastyAss, ass916, 'utf8');
  execFileSync(
    bins.ffmpeg,
    [
      '-hide_banner',
      '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.1',
      '-vf', `ass=${escapeFfmpegFilterPath(nastyAss)}:fontsdir=${escapeFfmpegFilterPath(nastyDir)}`,
      '-frames:v', '1',
      '-f', 'null', '-',
    ],
    { env: bins.env, stdio: 'pipe' },
  );

  // 2) 9:16 (1080x1920) adaptive HUD pages vs 16:9 default + buildAtempoChain + overlay mediaDigest
  const live916 = renderLiveHudPage({ width: 1080, height: 1920, windows: [{ start: 0, end: 5, comments: [] }] });
  assert.match(live916, /width:\s*1080px;\s*\n\s*height:\s*1920px;/);
  assert.match(live916, /viewBox="0 0 1080 1920"/);
  assert.match(live916, /<canvas id="threeFxCanvas" width="1080" height="1920">/);
  const sys916 = renderSysBarPage({ width: 1080, height: 1920, cues: [] });
  assert.match(sys916, /<canvas id="fxGlowCanvas" width="1080" height="1920">/);
  const loc916 = renderLocBadgePage({ width: 1080, height: 1920, cues: [] });
  assert.match(loc916, /top:\s*156px;\s*\n\s*left:\s*36px;/);
  const par916 = renderParallax25dPage({ width: 1080, height: 1920, cues: [] });
  assert.match(par916, /#stage \{ position: fixed; inset: 0; width: 1080px; height: 1920px;/);
  assert.deepEqual(buildAtempoChain(0.25), ['atempo=0.5000', 'atempo=0.5000']);
  assert.deepEqual(buildAtempoChain(3.2), ['atempo=2.0000', 'atempo=1.6000']);

  const digestProj = path.join(tempRoot, 'digest_proj');
  fs.mkdirSync(digestProj, { recursive: true });
  fs.writeFileSync(path.join(digestProj, 'ov.html'), '<h1>v1</h1>', 'utf8');
  const tlWithOv = { shots: [], overlays: [{ type: 'legacy_reference', sourcePage: 'ov.html' }] };
  const d1 = computeTimelineMediaDigest(digestProj, tlWithOv);
  fs.writeFileSync(path.join(digestProj, 'ov.html'), '<h1>v2-changed</h1>', 'utf8');
  const d2 = computeTimelineMediaDigest(digestProj, tlWithOv);
  assert.notEqual(d1, d2, 'overlay sourcePage 内容变化必须触发 mediaDigest 变更');

  // 3) Parameterless 同步设定入库: topological refs cascade + source_kind whitelist + "盖 3 章印信" non-false-positive
  初始化(tempRoot, { 项目: 'PJ905', 名称: '级联与纯编剧测试' });
  const p905 = path.join(tempRoot, '项目', 'PJ905');
  const wRel = '制作资料/剧情与设定/WORLD-001_规则.md';
  const sRel = '制作资料/剧情与设定/STATE-001_状态.md';
  const nonSettingRel = '制作资料/无关笔记.md';
  fs.writeFileSync(path.join(p905, wRel), '# 规则\n- 第1章：官员在批文上盖 3 章印信即可通行。\n', 'utf8');
  fs.writeFileSync(path.join(p905, sRel), '# 状态\n| 集数 | 状态 |\n| --- | --- |\n| EP01 | 结余正常 |\n', 'utf8');
  fs.writeFileSync(path.join(p905, nonSettingRel), 'report v1', 'utf8');
  fs.mkdirSync(path.join(p905, '制作资料', '原著分章', '正文'), { recursive: true });
  fs.writeFileSync(path.join(p905, '制作资料', '原著分章', '正文', 'Ch001.md'), '<!-- ORIGINAL_BODY_START -->\n正文第一句。\n', 'utf8');

  let worldAssetId = '';
  let stateAssetId = '';
  await 运行项目(tempRoot, 'PJ905', true, (ctx) => {
    const rW = 同步设定入库(ctx, {
      条目: [{ 类型: 'WORLD', 标题: 'W', 文件: wRel, 版本号: '1.0.0', 采用: true }],
    });
    worldAssetId = rW.明细[0].资产编号;
    const rS = 同步设定入库(ctx, {
      条目: [
        {
          类型: 'STATE',
          标题: 'S',
          文件: sRel,
          版本号: '1.0.0',
          依赖: [{ asset_id: worldAssetId, version: '1.0.0', role: '世界底座' }],
          采用: true,
        },
      ],
    });
    stateAssetId = rS.明细[0].资产编号;
    // Register a non-setting REPORT with data.source_file — parameterless auto-sync MUST ignore it
    const rep = 登记(ctx, { 类型: 'REPORT', 标题: '非设定报告' });
    保存(ctx, {
      资产编号: rep.资产编号,
      版本号: '1.0.0',
      资产正文对象: {
        schema_version: 1,
        project_id: 'PJ905',
        asset_id: rep.资产编号,
        version: '1.0.0',
        type: 'REPORT',
        title: '非设定报告',
        refs: [],
        data: { source_file: nonSettingRel, sha256: '0000' },
      },
    });
    采用版本(ctx, { 资产编号: rep.资产编号, 版本号: '1.0.0', 依据: '测试报告' });
  });

  // Edit WORLD-001 and nonSettingRel; explicit sync of WORLD-001 -> 1.0.1 cascades downstream STATE-001 -> 1.0.1 while ignoring REPORT
  fs.appendFileSync(path.join(p905, wRel), '- 第1章补充：夜间禁火。\n', 'utf8');
  fs.writeFileSync(path.join(p905, nonSettingRel), 'report v2 modified', 'utf8');
  await 运行项目(tempRoot, 'PJ905', true, (ctx) => {
    const cascaded = 同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 资产编号: worldAssetId, 标题: 'W905', 文件: wRel, 版本号: '1.0.1', 基于版本: '1.0.0', 采用: true, 依据: '显式升版级联' },
      ],
    });
    assert.equal(cascaded.处理条数, 2);
    const byId = new Map(cascaded.明细.map((x) => [x.资产编号, x.版本号]));
    assert.equal(byId.get(worldAssetId), '1.0.1');
    assert.equal(byId.get(stateAssetId), '1.0.1');
  });

  await 运行项目(tempRoot, 'PJ905', false, (ctx) => {
    // Chapter 1 prep pack must NOT treat "盖 3 章印信" as Chapter 3 spoiler!
    const prep = 生成备稿包(ctx, { 章: '1' });
    assert.match(prep.备稿正文, /盖 3 章印信/);
    // 分场试写输入 must keep screenwriting samples (S1-S3) and exclude video engineering prompt boilerplate
    const trial = 分场试写输入(ctx, { 模型: 'gemini-4-neon', 选段: '制作资料/原著分章/正文/Ch001.md' });
    assert.match(trial.编剧指令, /样板一/);
    assert.match(trial.编剧指令, /样板七/);
    assert.doesNotMatch(trial.编剧指令, /One continuous camera move, no cuts/);
  });

  // 4) OiiOii --clear-references + recursive subdirectory Toonflow canvas scan + 『...』 quote stripping
  assert.equal(stripDialogueQuotes('角色开口：『严禁生成字幕！』画面干净。'), '角色开口：画面干净。');
  const clearPlan = buildSafeNodeUpdate(
    {
      id: 'asset-clear',
      status: 'empty',
      references: [{ kind: 'media', media_type: 'image', uri: 'hogi://image/old.png' }],
      generation_config: { model_version: 'magi2', duration: 6, resolution: '1080p', ratio: '16:9' },
      prompt: 'old',
    },
    {
      client_id: 'ep1_clear',
      title: 'EP1-CLEAR',
      rawPrompt: 'new prompt',
      slotMappings: [],
      references: [],
      generation_config: { model_version: 'magi2', duration: 6, resolution: '1080p', ratio: '16:9' },
    },
    { syncPrompt: true, replaceEmpty: true },
  );
  assert.equal(clearPlan.action, 'update');
  assert.equal(clearPlan.cliArgs.includes('--clear-references'), true);

  const subTfDir = path.join(tempRoot, 'tf_sub_scan');
  fs.mkdirSync(path.join(subTfDir, '03_资产'), { recursive: true });
  fs.writeFileSync(
    path.join(subTfDir, '03_资产', '11 固定资产｜角色.json'),
    JSON.stringify({
      toonflowCanvas: true,
      nodes: [{ id: 'n1', type: 'remote-imageNode', data: { label: '缺失图', outputs: { image: { value: { url: '03_资产/missing.png' } } } } }],
      edges: [],
    }),
    'utf8',
  );
  const subScan = checkToonflowCanvases({ toonsDir: subTfDir });
  assert.equal(subScan.ok, false);
  assert.equal(subScan.errors.some((e) => e.includes('03_资产/11 固定资产｜角色.json') && e.includes('missing.png')), true);

  // 5) Blind review secrecy bypass fixes, 35mm caliber non-false-positive, and natural prompt audio summary speech-rate fix
  const secProj = path.join(tempRoot, '项目', 'PJ906');
  fs.mkdirSync(path.join(secProj, '制作资料', '剧本'), { recursive: true });
  fs.mkdirSync(path.join(secProj, '配置'), { recursive: true });
  fs.writeFileSync(
    path.join(secProj, '配置', '同步规则.json'),
    JSON.stringify({ blindReviewRedactions: { privateSystemLeakTerms: ['百倍返还系统'] } }),
    'utf8',
  );
  const secScriptRel = '制作资料/剧本/EP1.md';
  fs.writeFileSync(
    path.join(secProj, secScriptRel),
    '# 第 1 集\n## 场 1 阵地夜守\n远方 35mm 高射机炮残骸横在雪坡上。\n**林默〔闭口 OS〕** 这套秘密底牌绝不能暴露给外人。\n',
    'utf8',
  );
  // 35mm 高射机炮 is legitimate weapon caliber, must pass; but leaking private term via **林默〔冷笑〕** MUST be blocked!
  const okCaliberRel = '制作资料/剧本/r_caliber.md';
  fs.writeFileSync(
    path.join(secProj, okCaliberRel),
    '<<<SCRIPT_PATCH scene="场1" mode="replace">>>\n<<<SEARCH>>>\n远方 35mm 高射机炮残骸横在雪坡上。\n<<<REPLACE>>>\n远方 35mm 高射机炮与 14mm 钢索残骸横在雪坡上。\n<<<END_SCRIPT_PATCH>>>\n',
    'utf8',
  );
  const caliberRes = 回填剧本Patch({ id: 'PJ906', dir: secProj }, { 剧本: secScriptRel, 回执: okCaliberRel, 演练: true });
  assert.equal(caliberRes.状态, 'checked', JSON.stringify(caliberRes));

  const sneakLeakRel = '制作资料/剧本/r_sneak.md';
  fs.writeFileSync(
    path.join(secProj, sneakLeakRel),
    '<<<SCRIPT_PATCH scene="场1" mode="replace">>>\n<<<SEARCH>>>\n**林默〔闭口 OS〕** 这套秘密底牌绝不能暴露给外人。\n<<<REPLACE>>>\n**林默〔闭口 OS〕** 先稳住呼吸。\n**林默〔冷笑〕** 这套秘密底牌绝不能暴露给外人，我有百倍返还系统！\n<<<END_SCRIPT_PATCH>>>\n',
    'utf8',
  );
  const sneakRes = 回填剧本Patch({ id: 'PJ906', dir: secProj }, { 剧本: secScriptRel, 回执: sneakLeakRel, 演练: true });
  assert.equal(sneakRes.状态, 'blocked');
  assert.equal(sneakRes.错误.some((e) => e.includes('双向保密拦截')), true);

  const speechNat = analyzePromptSpeechRate(
    '6 秒，16:9，1080p。\n0–4s：画左青年 [画内开口]：“两斤配额只够这一次。”\n声音：火堆噼啪声与“两斤配额只够这一次”现场实声，全程无配乐。',
    6,
  );
  assert.equal(speechNat.totalSpokenChars, 9, '末尾“声音：”总结行不得导致台词字数翻倍误报爆窗');

  // 6) Creative regex un-handcuffing: natural prose passes cleanly while real meta leaks & OTS flips are still caught
  const richCreativeProse =
    '战役后期，狙击手校正准星绝不退缩，撕下旧版徽章角标退回工事安全区，荒原石碑表面无任何文字刻印，潜伏在北侧木窗暗影里一动不动。';
  assert.equal(DEFAULT_LEAKED_META_RE.test(richCreativeProse), false, '正常文学与战术叙事词不得被泄露元词表误杀');
  assert.equal(DEFAULT_LEAKED_META_RE.test('画面四周留出后期安全区，严禁生成LIVE角标，屏幕无任何文字。'), true);

  const cleanMontageDir = path.join(secProj, '制作资料', '剧本', '实送净稿_montage');
  fs.mkdirSync(cleanMontageDir, { recursive: true });
  // 4 Locked-off tripod shots with distinct shot sizes (W -> M -> MS -> CU) + clothing descriptors + "田家老屋/田家小妹"
  fs.writeFileSync(
    path.join(cleanMontageDir, 'EP1-S01_全景_5s_Magi2_1080p.txt'),
    '5 秒，16:9，1080p。\n0–5s：固定大远景建立东区雪林，画左田家老屋炊烟微升，潜伏哨兵趴在雪窝一动不动。Locked-off tripod shot, no cuts.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(cleanMontageDir, 'EP1-S02_中景_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。\n0–6s：三脚架固定中景，画左身披深灰防风短夹克的林默单手捏碎冰岩，画右田家小妹捧碗抬头。Locked-off tripod shot, no cuts.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(cleanMontageDir, 'EP1-S03_中近景_5s_Magi2_1080p.txt'),
    '5 秒，16:9，1080p。\n0–5s：固定中近景，从画左木窗漏入暖橙火光映亮林默眼眸高光点，他喉结微动吞咽。Locked-off tripod shot, no cuts.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(cleanMontageDir, 'EP1-S04_特写_5s_Magi2_1080p.txt'),
    '5 秒，16:9，1080p。\n0–5s：固定特写，林默指节攥紧短矛木柄，风雪掠过矛尖。Locked-off tripod shot, no cuts.\n',
    'utf8',
  );
  const montageAudit = auditStoryboardDirecting({ projectDir: secProj, sourceAbs: cleanMontageDir });
  assert.equal(montageAudit.状态, 'passed', JSON.stringify(montageAudit));
  assert.equal(montageAudit.错误.length, 0);
  assert.equal(montageAudit.警告.length, 0, `4镜不同景别三脚架蒙太奇与正常叙事应0误报: ${JSON.stringify(montageAudit.警告)}`);
});

test('三轮深审回归：后期字幕进位与花括号转义、空叠层与叠化补偿、盲审空行容错与分镜护栏、备稿包瘦身与设定快照及官方样板零误杀', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-pass3-reg-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  // 1) ASS .996s carry-over + literal {100kg} brace escaping + empty ovInputMap guard + tpad clone
  const assCarry = buildAssContent('CarryTest', [
    { start: 59.996, end: 61.2, text: '单次负重 {100kg} 达标' },
    { start: 61.3, end: 62.5, text: '{\\i1}显式ASS斜体{\\i0}', rawAss: true },
  ]);
  assert.match(assCarry, /Dialogue: 0,0:01:00\.00,0:01:01\.20,MobileMain,.*单次负重 ｛100kg｝ 达标/);
  assert.doesNotMatch(assCarry, /0:00:60\.00/);
  assert.match(assCarry, /\{\\i1\}显式ASS斜体\{\\i0\}/);

  const emptyOvFilters = buildOverlayCompositeFilterGraph({ ovInputMap: [], fps: 24 });
  assert.deepEqual(emptyOvFilters, ['[0:v]format=yuv420p[vfinal]']);
  const singleOvFilters = buildOverlayCompositeFilterGraph({
    ovInputMap: [{ ov: { start: 0, end: 2, dualPass: false }, baseIdx: 1, glowIdx: null }],
    fps: 24,
    totalFrames: 48,
  });
  assert.equal(singleOvFilters.some((f) => f.includes('tpad=stop_mode=clone')), true);

  // 2) 编译时间线 cumulative transitionIn compensation + ambientOnly danmaku exemption in OpenFilm体检
  const bins = resolveMediaBinaries();
  const postProj = path.join(tempRoot, '项目', 'PJ907');
  const ofDir = path.join(postProj, '交付', 'OpenFilm工程', 'EP1_trans');
  fs.mkdirSync(ofDir, { recursive: true });
  const clipA = path.join(ofDir, 'raw_a.mp4');
  const clipB = path.join(ofDir, 'raw_b.mp4');
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipA,
  ], { env: bins.env, stdio: 'pipe' });
  fs.copyFileSync(clipA, clipB);
  const dmWav = path.join(ofDir, 'dm1.wav');
  writeSilentWav(dmWav, 1.0, 48000);

  fs.writeFileSync(path.join(ofDir, 'timeline.json'), JSON.stringify({
    episode: 'PJ907-EP1',
    fps: 24,
    width: 1920,
    height: 1080,
    tailHold: 0,
    compensateAbsoluteAtForTransitions: true,
    shots: [
      { id: 'S01', video: { src: 'raw_a.mp4', in: 0, out: 2.5, muted: false, ambientOnly: true } },
      { id: 'S02', video: { src: 'raw_b.mp4', in: 0, out: 2.5, muted: false, ambientOnly: true }, transitionIn: { type: 'dissolve', duration: 0.5 } },
    ],
    audioTracks: {
      danmakuVoices: [
        { id: 'dm_post_dissolve', src: 'dm1.wav', at: 3.0, duration: 1.0 },
      ],
    },
  }, null, 2), 'utf8');

  const compiledRes = await 编译时间线({ id: 'PJ907', dir: postProj }, { 工程: '交付/OpenFilm工程/EP1_trans', 跳过体检: true });
  assert.equal(Math.abs(compiledRes.总时长秒 - 4.5) < 0.05, true, `叠化后总时长应扣减0.5s: ${compiledRes.总时长秒}`);
  const filmHtml = fs.readFileSync(path.join(ofDir, 'film.html'), 'utf8');
  assert.match(filmHtml, /data-transition-in="dissolve:0\.5"/);
  assert.match(filmHtml, /data-ambient-only="true"/);
  // Post-dissolve absolute at=3.0s should be shifted left by 0.5s -> at="2.500"
  assert.match(filmHtml, /id="dm_post_dissolve"[^>]*at="2\.500"/);

  const ofAudit = 检查OpenFilm工程({ id: 'PJ907', dir: postProj }, { 工程: '交付/OpenFilm工程/EP1_trans' });
  assert.equal(ofAudit.状态, 'passed', JSON.stringify(ofAudit));
  assert.equal(ofAudit.警告.some((w) => w.includes('主视频轨未静音直撞')), false);

  // 3) Blind review: collapsed blank lines are rejected (no fuzzy cross-paragraph guessing), trailing line-end whitespace works
  assert.throws(
    () => applyTolerantSearchReplace(
      '第一段台词。\n\n\n第二段动作。',
      '第一段台词。\n第二段动作。',
      '第一段精修。\n\n第二段动作。',
    ),
    /未找到匹配的 SEARCH 原文/,
  );
  const repTrimmed = applyTolerantSearchReplace(
    '第一段台词。   \n\n第二段动作。',
    '第一段台词。\n\n第二段动作。',
    '第一段精修。\n\n第二段动作。',
  );
  assert.equal(repTrimmed.matchType, 'trimmed_line_end');
  assert.match(repTrimmed.text, /第一段精修/);

  const singleLineDm = analyzeScriptCapacity([
    '# 第 1 集',
    '## 场 1 寒林',
    '**林默** 拿上 16mm 螺纹钢和 14mm 钢丝加固木门！',
    '> **后期公播弹幕层**：[龙国] 铁匠老王〔有声〕：「这波稳了！」 ｜ [星旗联盟] Jack：「不可能撑住！」',
  ].join('\n'));
  assert.equal(singleLineDm.voicedDanmakuLines.length, 1);

  const guardProj = path.join(tempRoot, '项目', 'PJ908');
  fs.mkdirSync(path.join(guardProj, '制作资料', '剧本', '净稿'), { recursive: true });
  fs.mkdirSync(path.join(guardProj, '配置'), { recursive: true });
  fs.writeFileSync(path.join(guardProj, '配置', '同步规则.json'), JSON.stringify({
    blindReviewRedactions: {
      privateSystemLeakTerms: ['系统积分'],
      rawSensitiveOriginTerms: ['东瀛', '西八国'],
    },
  }), 'utf8');
  const gScriptRel = '制作资料/剧本/EP1.md';
  fs.writeFileSync(path.join(guardProj, gScriptRel), [
    '# 第 1 集',
    '## 场 1 雪夜',
    '林默握紧短矛。',
    '**林默〔闭口 OS〕** 还差四十系统积分就能抽奖。',
  ].join('\n'), 'utf8');
  // 16mm 螺纹钢 in script patch must pass
  const rebarReceiptRel = '制作资料/剧本/r_rebar.md';
  fs.writeFileSync(path.join(guardProj, rebarReceiptRel), [
    '<<<SCRIPT_PATCH scene="场1" mode="replace">>>',
    '<<<SEARCH>>>',
    '林默握紧短矛。',
    '<<<REPLACE>>>',
    '林默握紧 16mm 螺纹钢磨成的短矛。',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  const rebarRes = 回填剧本Patch({ id: 'PJ908', dir: guardProj }, { 剧本: gScriptRel, 回执: rebarReceiptRel, 演练: true });
  assert.equal(rebarRes.状态, 'checked', JSON.stringify(rebarRes));

  // Shot backfill converting closed-OS to open-mouth or introducing raw sensitive origin term MUST block
  fs.writeFileSync(
    path.join(guardProj, '制作资料', '剧本', '净稿', 'EP1-S01_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。\n0–6s：固定近景，林默双唇紧闭，贴耳心声：“还差四十系统积分就能抽奖。”\n',
    'utf8',
  );
  const badShotReceiptRel = '制作资料/剧本/r_bad_shot.md';
  fs.writeFileSync(path.join(guardProj, badShotReceiptRel), [
    '<<<SHOT_PATCH seg="EP1-S01" action="replace">>>',
    '6 秒，16:9，1080p。',
    '0–6s：固定近景，林默张嘴开口对东瀛镜头说：“还差四十系统积分就能抽奖。”',
    '<<<END_SHOT_PATCH>>>',
  ].join('\n'), 'utf8');
  const badShotRes = 回填分镜Patch(
    { id: 'PJ908', dir: guardProj },
    { 目标: '制作资料/剧本/净稿', 剧本: gScriptRel, 回执: badShotReceiptRel, 演练: true },
  );
  assert.equal(badShotRes.状态, 'blocked');
  assert.equal(badShotRes.错误.some((e) => e.includes('闭口') || e.includes('合规称谓拦截')), true, JSON.stringify(badShotRes.错误));

  // 4) Prep pack parenthetical stripping, kinship/dead-creature matching, snapshot --最大章 filtering, & SSOT refs check
  初始化(tempRoot, { 项目: 'PJ909', 名称: '备稿与快照测试' });
  const p909 = path.join(tempRoot, '项目', 'PJ909');
  const roleDir909 = path.join(p909, '制作资料', '剧情与设定', '角色');
  fs.mkdirSync(roleDir909, { recursive: true });
  fs.writeFileSync(
    path.join(p909, '制作资料', '剧情与设定', 'WORLD-001_规则_1.0.0.md'),
    '# 规则\n攀爬第1章、百米预警第5章；第40章起取得合金枪（有约三秒充能、每块能量20发及精度局限，不是无限连发）。\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(p909, '制作资料', '剧情与设定', 'PLOT-001_主线_1.0.0.md'),
    '# 主线\n| 篇章 | 集数 | 原著覆盖 |\n| --- | --- | --- |\n| 第一篇 | EP01–04 | `EP01`=`Ch1`；`新EP2`=`Ch2`；`EP05`=`Ch4+5`；`EP06`=`Ch6+7` |\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(p909, '制作资料', '剧情与设定', 'STATE-001_状态_1.0.0.md'),
    [
      '# 状态',
      '| 集数 | 状态说明 |',
      '| --- | --- |',
      '| 第 1 集 | 初始 0 积分 |',
      '| 新第 2 集 | 挖金芋藤得 60 积分 |',
      '| 新第 5 集 | 杀猎物余 910 分（仍未到第 6 章，尚无免费通话） |',
      '| 新第 6 集 | 第 6 章新规生效 |',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(roleDir909, '01_林默.md'), '---\nname: "林默"\naliases: ["林默"]\nfirst_chapter: 1\n---\n# 林默\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 主角 |\n', 'utf8');
  fs.writeFileSync(path.join(roleDir909, '02_林父.md'), '---\nname: "林父"\naliases: ["林父", "老林"]\nfirst_chapter: 1\n---\n# 林父\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 父亲 |\n', 'utf8');
  fs.writeFileSync(path.join(roleDir909, '03_林母.md'), '---\nname: "林母"\naliases: ["林母"]\nfirst_chapter: 1\n---\n# 林母\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 母亲 |\n', 'utf8');
  fs.writeFileSync(path.join(roleDir909, '04_黑牙猪.md'), '---\nname: "黑牙猪"\naliases: ["黑牙猪"]\nfirst_chapter: 4\n---\n# 黑牙猪｜重要生物静态卡\n| 字段 | 内容 |\n| --- | --- |\n| **生物定位** | 700kg 猛兽 |\n', 'utf8');
  fs.writeFileSync(path.join(roleDir909, '05_未来角色.md'), '---\nname: "菲儿"\naliases: ["菲儿"]\nfirst_chapter: 52\n---\n# 菲儿\n', 'utf8');
  const idxDir909 = path.join(p909, '制作资料', '原著分章', '索引卡');
  const bodyDir909 = path.join(p909, '制作资料', '原著分章', '正文');
  fs.mkdirSync(idxDir909, { recursive: true });
  fs.mkdirSync(bodyDir909, { recursive: true });
  fs.writeFileSync(path.join(idxDir909, 'IDX_01.md'), [
    '### 第001章 开局', '- 开局事件',
    '### 第005章 昨夜', '- 昨夜事件',
    '### 第006章 新规', '- 伏笔：新规开启',
  ].join('\n'), 'utf8');
  fs.writeFileSync(
    path.join(bodyDir909, 'Ch006.md'),
    '<!-- ORIGINAL_BODY_START -->\n林默想念爸妈，烤着黑牙猪熏肉，看见一只比黑牙猪还大的怪影。\n',
    'utf8',
  );

  await 运行项目(tempRoot, 'PJ909', true, async (ctx) => {
    // 先显式登记采用设定入库，再跑备稿包与设定快照防剧透测试
    const syncIn = 同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 标题: 'W909', 文件: '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md', 版本号: '1.0.0', 采用: true },
        { 类型: 'PLOT', 标题: 'P909', 文件: '制作资料/剧情与设定/PLOT-001_主线_1.0.0.md', 版本号: '1.0.0', 采用: true },
        {
          类型: 'STATE',
          标题: 'S909',
          文件: '制作资料/剧情与设定/STATE-001_状态_1.0.0.md',
          版本号: '1.0.0',
          依赖: [{ asset_id: 'PJ909-WORLD-001', version: '1.0.0' }],
          采用: true,
        },
      ],
    });
    assert.equal(syncIn.处理条数, 3);

    const prep6 = 生成备稿包(ctx, { 章: '6', 上集: '新第 5 集' });
    assert.equal(prep6.命中角色.includes('林父'), true, '“爸妈”合称应自动匹配林父角色卡');
    assert.equal(prep6.命中角色.includes('林母'), true, '“爸妈”合称应自动匹配林母角色卡');
    assert.equal(prep6.命中角色.includes('黑牙猪'), false, '“黑牙猪熏肉/比黑牙猪还大”不应误拉活体怪物卡');
    assert.equal(prep6.命中角色.includes('菲儿'), false, 'first_chapter > maxCh 不应入选');
    assert.doesNotMatch(prep6.备稿正文, /每块能量20发/, '括号内顿号切分不得残留未来章节孤儿半句');
    assert.doesNotMatch(prep6.备稿正文, /### 第001章/, '早于 minCh-1 的旧章索引应自动折叠');

    const snap1 = 导出设定快照(ctx, { 最大章: 1, 输出: 'snap_ch1.md' });
    const snap1Text = fs.readFileSync(path.join(p909, snap1.输出文件), 'utf8');
    assert.doesNotMatch(snap1Text, /挖金芋藤得 60 积分/, '最大章=1 时应通过 PLOT 集章映射拦截未标章号的新第2集剧透');

    const snap5 = 导出设定快照(ctx, { 最大章: 5, 输出: 'snap_ch5.md' });
    const snap5Text = fs.readFileSync(path.join(p909, snap5.输出文件), 'utf8');
    assert.match(snap5Text, /仍未到第 6 章/, '最大章=5 时否定句“仍未到第 6 章”属当期合法边界说明，不得误删');

    // SSOT refs check: markdown setting locking stale upstream setting blocks; frozen binary MEDIA provenance refs pass
    const mediaReg = 登记(ctx, { 类型: 'MEDIA', 标题: '冻结立绘' });
    fs.writeFileSync(path.join(p909, '制作资料', 'dummy.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    保存(ctx, {
      资产编号: mediaReg.资产编号,
      版本号: '1.0.0',
      文件: [{ 相对路径: 'dummy.png', 来源相对路径: '制作资料/dummy.png' }],
      资产正文对象: {
        schema_version: 1,
        project_id: 'PJ909',
        asset_id: mediaReg.资产编号,
        version: '1.0.0',
        type: 'MEDIA',
        title: '冻结立绘',
        refs: [{ asset_id: 'PJ909-WORLD-001', version: '1.0.0', role: '生成时设定基准' }],
        data: {},
      },
    });
    采用版本(ctx, { 资产编号: mediaReg.资产编号, 版本号: '1.0.0', 依据: '正式立绘' });

    // Manually advance WORLD-001 without cascading STATE-001 to verify 同步检查 catches stale setting ref
    保存(ctx, {
      资产编号: 'PJ909-WORLD-001',
      版本号: '1.0.1',
      资产正文对象: {
        schema_version: 1,
        project_id: 'PJ909',
        asset_id: 'PJ909-WORLD-001',
        version: '1.0.1',
        type: 'WORLD',
        title: 'W909',
        source_kind: '制作设定',
        refs: [],
        data: {
          format: 'markdown',
          source_file: '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md',
          sha256: sha256Text(fs.readFileSync(path.join(p909, '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md'), 'utf8')),
        },
      },
    });
    采用版本(ctx, { 资产编号: 'PJ909-WORLD-001', 版本号: '1.0.1', 基于版本: '1.0.0', 依据: '单独升版测试' });
    fs.mkdirSync(path.join(p909, '生产过程', '制作准备', 'Toonflow工作区'), { recursive: true });
    fs.writeFileSync(
      path.join(p909, '生产过程', '制作准备', 'Toonflow工作区', '00 首屏.json'),
      JSON.stringify({ toonflowCanvas: true, nodes: [], edges: [] }),
      'utf8',
    );

    const staleCheck = await 同步检查(ctx, { offline: true });
    assert.equal(staleCheck.允许手点, false);
    assert.equal(staleCheck.错误.some((e) => e.includes('PJ909-STATE-001@1.0.0 仍锁 PJ909-WORLD-001@1.0.0')), true);
    assert.equal(staleCheck.错误.some((e) => e.includes(mediaReg.资产编号)), false, '二进制冻结 MEDIA 的历史生成溯源 refs 不应误报设定过期');
  });

  // 5) Official 资料来源 golden samples must pass our own parsers and director risk scanners with 0 false positives
  const sampleDoc = fs.readFileSync(path.join(ROOT, '工作室', '资料来源', '快节奏漫剧改编与提示词正反样板.md'), 'utf8');
  const s1CellMatch = sampleDoc.match(/\|\s*`?(##\s*场\s*1[^|]+)`?\s*\|/u);
  assert.ok(s1CellMatch, '应能提取样板一正面成稿单元格');
  const s1Script = s1CellMatch[1].replace(/<br\s*\/?>/giu, '\n').replace(/^`([^`\n]+)`/gmu, '$1');
  const parsedS1 = parseScriptForDirector(s1Script);
  assert.equal(parsedS1.scenes.length, 1);
  assert.equal(parsedS1.totals.voicedDanmakuCount >= 1, true);
  assert.equal(analyzeScriptCapacity(s1Script).voicedDanmakuLines.length >= 1, true);

  const posShotBlocks = [...sampleDoc.matchAll(/```text\r?\n(\d+\s*秒[\s\S]*?)```/gu)].map((m) => m[1]);
  assert.equal(posShotBlocks.length >= 3, true, `应至少提取3段正面视频提示词样板，实际=${posShotBlocks.length}`);
  for (const [idx, block] of posShotBlocks.entries()) {
    const dur = Number((block.match(/^(\d+)\s*秒/u) || [])[1]) || 8;
    const sig = 扫描镜头导演信号({
      seg: `SAMPLE-${idx + 1}`,
      prompt: block,
      promptNoDlg: stripDialogueQuotes(block),
      duration: dur,
      channel: 'magi-2',
    });
    assert.deepEqual(sig.warnings, [], `正反样板第 ${idx + 1} 段正面视频提示词不应触发导演警告: ${JSON.stringify(sig.warnings)}`);
    assert.equal(DEFAULT_LEAKED_META_RE.test(stripDialogueQuotes(block)), false, `正反样板第 ${idx + 1} 段正面提示词不应命中泄露元词`);
    assert.deepEqual(findFragmentSecondRanges(block), [], `正反样板第 ${idx + 1} 段正面提示词不应命中碎秒表`);
  }
});
