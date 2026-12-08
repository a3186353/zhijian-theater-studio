import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { loadAdoptedStateLedger } from '../源码/连戏与批处理门禁.mjs';
import { 同步设定入库, 解析主源设定文件列表 } from '../源码/编剧备稿.mjs';
import { parseScriptForDirector, 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';
import { analyzeShotDirectingRisks, 检查分镜工程, reconcileScriptWithStoryboard } from '../源码/导演体检.mjs';
import {
  analyzeScriptCapacity,
  parseScriptPatches,
  parseShotPatches,
  回填剧本Patch,
  回填分镜Patch,
} from '../源码/盲审打包与回填.mjs';
import { parseMediaAuditReply, 导出看片盲审包, 解析看片回执 } from '../源码/看片初筛打包与解析.mjs';
import {
  cacheHasValidUri,
  collectCompositionPlan,
  isPlaceholderOiioiiUri,
  runBuildPipeline,
  stripMigratedVgNodes,
} from '../源码/build_oiioii_workspace.mjs';
import {
  commitFileBatchAtomically,
  isOiioiiPendingEntry,
  SHORT_SHOT_THRESHOLD_SEC,
  routeVideoShotPlatform,
  派生采用分集产物,
} from '../源码/分集派生与核验.mjs';
import { checkOiioiiManifestAndRemote } from '../源码/verify_all_sync.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

function makeMinimalPng() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  );
}

function makeMinimalWav(seconds = 2, sampleRate = 8000) {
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

test('验收1：唯一采用入口在同一事务核对基线防版本回拨，查库异常不回退磁盘，空采用表与未入库设定硬阻断', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-acc1-adopt-'));
  try {
    // A. 若本地存在 IP004 数据库，复制到隔离临时副本复现 2.2.10 -> 2.2.9 回拨拦截（绝不触碰原库）
    const ip004DbSrc = path.join(ROOT, '项目', 'IP004', '项目数据库.sqlite');
    if (fs.existsSync(ip004DbSrc)) {
      const copyProjDir = path.join(tmpRoot, '项目', 'IP004');
      fs.mkdirSync(copyProjDir, { recursive: true });
      fs.copyFileSync(ip004DbSrc, path.join(copyProjDir, '项目数据库.sqlite'));
      const ip004SnapDir = path.join(ROOT, '项目', 'IP004', '冻结快照', 'IP004-STATE-001');
      if (fs.existsSync(ip004SnapDir)) {
        fs.cpSync(ip004SnapDir, path.join(copyProjDir, '冻结快照', 'IP004-STATE-001'), { recursive: true });
      }
      运行项目(tmpRoot, 'IP004', true, ctx => {
        const cur = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get('IP004-STATE-001');
        assert.equal(cur?.版本号, '2.2.10');
        assert.throws(
          () => 采用版本(ctx, { 资产编号: 'IP004-STATE-001', 版本号: '2.2.9', 依据: '旧采用请求试图回拨' }),
          /基于版本|回退|回拨/u,
        );
        assert.throws(
          () => 采用版本(ctx, { 资产编号: 'IP004-STATE-001', 版本号: '2.2.9', 基于版本: '2.2.10', 依据: '带基线亦禁默认回拨' }),
          /回退|回拨/u,
        );
        const after = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get('IP004-STATE-001');
        assert.equal(after?.版本号, '2.2.10', '采用指针严禁被旧请求拨回 2.2.9');
      });
    }

    // B. 独立合成项目验证：空采用表无参同步阻断、未采用磁盘设定阻断、CAS 基线校验与查库异常零静默回退
    初始化(tmpRoot, { 项目: 'PJACC1', 名称: '采用收拢验收剧' });
    const projDir = path.join(tmpRoot, '项目', 'PJACC1');
    const settingDir = path.join(projDir, '制作资料', '剧情与设定');
    fs.mkdirSync(settingDir, { recursive: true });

    const stateRel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
    const worldRel = '制作资料/剧情与设定/WORLD-001_1.0.0.md';
    fs.writeFileSync(
      path.join(projDir, stateRel),
      [
        '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| EP01 | 1.0.0 | 第1章雪洞 | 点燃火种 | 未知外界 | 积分 50 | 深灰冬装 |',
      ].join('\n') + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, worldRel),
      '| 原著称谓 | 全剧统一架空称谓 |\n| --- | --- |\n| 蓝星 | 苍星 |\n',
      'utf8',
    );

    // 1) 未显式登记采用前，磁盘虽有 STATE/WORLD，禁止按文件名猜最新版放行
    assert.throws(
      () => loadAdoptedStateLedger({ id: 'PJACC1', dir: projDir }),
      /未登记采用|同步设定/u,
    );
    assert.throws(
      () => 解析主源设定文件列表({ id: 'PJACC1', dir: projDir }, settingDir, 'WORLD', /^WORLD-.*\.md$/iu),
      /未显式登记采用/u,
    );

    // 2) 空采用表调用无参 同步设定入库 必须报错，绝不允许处理 0 条却报告一致
    运行项目(tmpRoot, 'PJACC1', true, ctx => {
      assert.throws(() => 同步设定入库(ctx, {}), /条目|扫盘自动采用/u);

      // 显式首次登记采用 2.2.9 -> 推进到 2.2.10 -> 拦截拨回 2.2.9 与过期基线
      const firstSync = 同步设定入库(ctx, {
        条目: [
          { 类型: 'STATE', 标题: '状态台账', 版本号: '2.2.9', 文件: stateRel, 采用: true, 依据: '初版登记' },
          { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: worldRel, 采用: true, 依据: '初版登记' },
        ],
      });
      const stateAssetId = firstSync.已同步?.[0]?.资产编号 || 'PJACC1-STATE-001';
      assert.equal(stateAssetId, 'PJACC1-STATE-001');

      const stateRelNext = '制作资料/剧情与设定/STATE-001_2.2.10.md';
      fs.renameSync(path.join(projDir, stateRel), path.join(projDir, stateRelNext));
      fs.appendFileSync(
        path.join(projDir, stateRelNext),
        '| EP02 | 1.0.0 | 第2章溪滩 | 捞鱼落袋 | 未知外界 | 积分 120 | 深灰冬装 |\n',
        'utf8',
      );
      同步设定入库(ctx, {
        条目: [
          {
            类型: 'STATE',
            资产编号: 'PJACC1-STATE-001',
            标题: '状态台账',
            版本号: '2.2.10',
            基于版本: '2.2.9',
            文件: stateRelNext,
            采用: true,
            依据: 'EP02定稿推进',
          },
        ],
      });

      // 旧请求试图把 2.2.10 拨回 2.2.9 -> 必须阻断
      assert.throws(
        () => 采用版本(ctx, { 资产编号: 'PJACC1-STATE-001', 版本号: '2.2.9', 依据: '并发迟到旧请求' }),
        /基于版本|回退|回拨/u,
      );
      assert.throws(
        () => 采用版本(ctx, { 资产编号: 'PJACC1-STATE-001', 版本号: '2.2.9', 基于版本: '2.2.10', 依据: '语义降级回拨' }),
        /回退|回拨/u,
      );

      // 3) 模拟 SQLite 查库异常：必须直接抛错，严禁静默 catch 后改读磁盘文件
      const brokenCtx = {
        id: 'PJACC1',
        dir: projDir,
        db: {
          prepare() {
            throw new Error('SIMULATED_SQLITE_CORRUPT');
          },
        },
      };
      assert.throws(() => loadAdoptedStateLedger(brokenCtx), /SIMULATED_SQLITE_CORRUPT/);
      assert.throws(
        () => 解析主源设定文件列表(brokenCtx, settingDir, 'WORLD', /^WORLD-.*\.md$/iu),
        /SIMULATED_SQLITE_CORRUPT/,
      );
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('验收2：IP004第2集定稿单一解析四端一致，截断Patch、空回执与空条目PASS看片回执全部硬拦截', () => {
  const ip004Ep2Path = path.join(ROOT, '项目', 'IP004', '制作资料', '剧本', '第2集', '新第2集_六十万倍的奇迹_3.0.0.md');
  const ip004PolicyPath = path.join(ROOT, '项目', 'IP004', '配置', '同步规则.json');
  const syncPolicy = fs.existsSync(ip004PolicyPath)
    ? JSON.parse(fs.readFileSync(ip004PolicyPath, 'utf8').replace(/^\uFEFF/u, ''))
    : {};

  const scriptText = fs.existsSync(ip004Ep2Path)
    ? fs.readFileSync(ip004Ep2Path, 'utf8')
    : [
      '# 新第 2 集《六十万倍的奇迹》',
      '## 场 1　溪滩',
      '> **后期公播弹幕层**：',
      '> - 有声 `[龙国] 甲`：「第一条有声！」',
      '> - 有声 `[龙国] 乙`：「第二条有声！」',
      '田啸提笼起身。',
      '> - 龙国段有声 `[龙国] 丙`：「分段前缀有声也不漏！」',
      '镜头外的风声掠过。',
      '> - 海外段有声 `[星旗] 丁`：「跨动作行续写有声也不漏！」',
      '**田啸〔开口〕**　今晚有肉吃了。',
      '## 集末状态',
      '- 积分 120。',
    ].join('\n');

  // 1) 导演备镜、剧本体检、导演体检、盲审容量统计共用唯一解析结果
  const dirParsed = parseScriptForDirector(scriptText, syncPolicy);
  const qaReport = auditScreenplayQuality(scriptText, { syncPolicy });
  const sbReconcile = reconcileScriptWithStoryboard(scriptText, [], syncPolicy);
  const blindCap = analyzeScriptCapacity(scriptText, {}, syncPolicy);

  assert.equal(dirParsed.totals.dialogueCount, qaReport.指标.台词总句数);
  assert.equal(dirParsed.totals.dialogueCount, sbReconcile.totalScriptDialogues);
  assert.equal(dirParsed.totals.dialogueCount, blindCap.dialogueLines.length);

  assert.equal(dirParsed.totals.spokenChars, qaReport.指标.纯汉字总数);
  assert.equal(dirParsed.totals.spokenChars, sbReconcile.spokenChars);
  assert.equal(dirParsed.totals.spokenChars, blindCap.dialogueChars);

  assert.equal(dirParsed.totals.voicedDanmakuCount, qaReport.指标.有声弹幕句数);
  assert.equal(dirParsed.totals.voicedDanmakuCount, sbReconcile.voicedDanmakuCount);
  assert.equal(dirParsed.totals.voicedDanmakuCount, blindCap.voicedDanmakuLines.length);

  assert.equal(dirParsed.totals.voicedDanmakuChars, qaReport.指标.有声弹幕字数);
  assert.equal(dirParsed.totals.voicedDanmakuChars, sbReconcile.voicedDanmakuChars);
  assert.equal(dirParsed.totals.voicedDanmakuChars, blindCap.danmakuChars);

  if (fs.existsSync(ip004Ep2Path)) {
    assert.equal(dirParsed.totals.voicedDanmakuCount, 9, 'IP004 第2集定稿包含9条有声公播弹幕（含龙国段/海外段与跨动作行续弹幕），四端必须一致读出9条');
  }

  // 2) 截断 Patch、空回执、标题前缀猜测与空条目看片回执拦截
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-acc2-reply-'));
  try {
    const sampleScript = path.join(tmpDir, 'EP02_3.0.0.md');
    fs.writeFileSync(
      sampleScript,
      [
        '# 第 2 集',
        '## 场 1 异星溪滩',
        '田啸握紧短矛。',
        '**田啸〔开口〕**　准备动手。',
        '## 集末状态',
        '- 积分 10。',
      ].join('\n') + '\n',
      'utf8',
    );

    const truncatedScriptReply = path.join(tmpDir, 'truncated_script_reply.md');
    fs.writeFileSync(
      truncatedScriptReply,
      [
        '【结论评级】：微调可过',
        '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
        '<<<SEARCH>>>',
        '**田啸〔开口〕**　准备动手。',
        '<<<REPLACE>>>',
        '**田啸〔开口〕**　立刻动手！',
        // 故意缺少 <<<END_SCRIPT_PATCH>>> 模拟网页输出截断
      ].join('\n'),
      'utf8',
    );
    assert.throws(() => parseScriptPatches(fs.readFileSync(truncatedScriptReply, 'utf8')), /截断|未闭合/u);
    const truncRes = 回填剧本Patch({ id: 'PJACC2', dir: tmpDir }, { 剧本: sampleScript, 回执: truncatedScriptReply, 演练: true });
    assert.equal(truncRes.状态, 'blocked', '截断的 SCRIPT_PATCH 严禁被当成无 Patch 放行');

    // 纯自然语言无机器块的“假通过回执”必须阻断
    const proseOnlyReply = path.join(tmpDir, 'prose_only.md');
    fs.writeFileSync(proseOnlyReply, '整体很棒，直接可拍，无需任何修改。', 'utf8');
    const proseRes = 回填剧本Patch({ id: 'PJACC2', dir: tmpDir }, { 剧本: sampleScript, 回执: proseOnlyReply, 演练: true });
    assert.equal(proseRes.状态, 'blocked', '无机器格式块的散文回执必须拦截');

    // 标题前缀猜测（scene="场 1 异星" 非完整标题且非 "场 1"/"S1"）必须阻断
    const guessedTitleReply = path.join(tmpDir, 'guessed_title.md');
    fs.writeFileSync(
      guessedTitleReply,
      [
        '<<<SCRIPT_PATCH mode="replace" scene="场 1 异星">>>',
        '<<<SEARCH>>>',
        '**田啸〔开口〕**　准备动手。',
        '<<<REPLACE>>>',
        '**田啸〔开口〕**　马上动手。',
        '<<<END_SCRIPT_PATCH>>>',
      ].join('\n'),
      'utf8',
    );
    const guessRes = 回填剧本Patch({ id: 'PJACC2', dir: tmpDir }, { 剧本: sampleScript, 回执: guessedTitleReply, 演练: true });
    assert.equal(guessRes.状态, 'blocked');
    assert.match(guessRes.错误.join('\n'), /禁用标题前缀猜测/);

    // 底稿版本/指纹不匹配必须阻断
    const wrongBaseReply = path.join(tmpDir, 'wrong_base.md');
    fs.writeFileSync(
      wrongBaseReply,
      '<<<SCRIPT_VERDICT verdict="PASS" base_version="2.0.0" />>>\n',
      'utf8',
    );
    const wrongBaseRes = 回填剧本Patch({ id: 'PJACC2', dir: tmpDir }, { 剧本: sampleScript, 回执: wrongBaseReply, 演练: true });
    assert.equal(wrongBaseRes.状态, 'blocked');
    assert.match(wrongBaseRes.错误.join('\n'), /底稿版本不匹配/);

    // 分镜截断 Patch 必须阻断
    const txtDir = path.join(tmpDir, 'shots');
    fs.mkdirSync(txtDir, { recursive: true });
    fs.writeFileSync(path.join(txtDir, 'EP2-SEG01_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n固定近景。no cuts.\n', 'utf8');
    const truncShotReply = path.join(tmpDir, 'trunc_shot.md');
    fs.writeFileSync(truncShotReply, '<<<SHOT_PATCH seg="EP2-SEG01" mode="update">>>\n6 秒，16:9，1080p。', 'utf8');
    assert.throws(() => parseShotPatches(fs.readFileSync(truncShotReply, 'utf8')), /截断|未闭合/u);
    const truncShotRes = 回填分镜Patch({ id: 'PJACC2', dir: tmpDir }, { 目标: txtDir, 回执: truncShotReply, 演练: true });
    assert.equal(truncShotRes.状态, 'blocked');

    // 看片回执：PASS + 空 items: []、裸 ```json 块、截断块、漏审送审 clip_id 全部拦截
    assert.throws(
      () => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[]}<<<END_MEDIA_AUDIT_JSON>>>'),
      /items 不能为空数组/,
    );
    assert.throws(
      () => parseMediaAuditReply('```json\n{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}\n```'),
      /唯一合法机器格式/,
    );
    assert.throws(
      () => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}'),
      /截断|闭合/,
    );
    assert.throws(
      () => parseMediaAuditReply(
        '<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}<<<END_MEDIA_AUDIT_JSON>>>',
        { expectedClipIds: ['S01.mp4', 'S02.mp4'] },
      ),
      /漏审条目：S02\.mp4/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('验收3：含在途 running <20s 节点的画布跑迁移不改在途节点、默认不反写画布且显式剥离必过写前校验；19.5s 归入唯一 <20s 阈值', async () => {
  assert.equal(SHORT_SHOT_THRESHOLD_SEC, 20);
  assert.equal(routeVideoShotPlatform(19.5), 'oiioii');
  assert.equal(routeVideoShotPlatform(20), 'toonflow');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-acc3-inflight-'));
  try {
    const wsDir = path.join(tmpDir, 'Toonflow工作区');
    const outDir = path.join(wsDir, 'OiiOii_EP02');
    fs.mkdirSync(path.join(wsDir, '03_资产'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, '03_资产', 'scene.png'), makeMinimalPng());

    const canvasPath = path.join(wsDir, '02 制作｜正剧第2集.json');
    const initialCanvas = {
      toonflowCanvas: true,
      nodes: [
        {
          id: 'img-1',
          type: 'ImageNode',
          position: { x: 0, y: 0 },
          data: { label: '空景', outputs: { image: { value: { url: '03_资产/scene.png' } } } },
        },
        {
          id: 'vg-running',
          type: 'remote-videoGenerationNode',
          position: { x: 320, y: 0 },
          data: {
            label: 'EP2-SEG01｜在途短镜',
            duration: 12,
            resolution: '1080p',
            prompt: '12 秒，16:9，1080p。{{ref 1}} 在途生成中。Locked-off tripod shot, no cuts.',
            mediaTask: { state: 'running', taskId: 'task-running-001' },
          },
        },
        {
          id: 'vg-195',
          type: 'remote-videoGenerationNode',
          position: { x: 320, y: 200 },
          data: {
            label: 'EP2-SEG02｜19.5秒边界短镜',
            duration: 19.5,
            resolution: '1080p',
            prompt: '19.5 秒，16:9，1080p。{{ref 1}} 风掠过浅滩。Locked-off tripod shot, no cuts.',
          },
        },
        {
          id: 'vg-24',
          type: 'remote-videoGenerationNode',
          position: { x: 320, y: 400 },
          data: {
            label: 'EP2-SEG03｜24秒长镜',
            duration: 24,
            resolution: '720p',
            prompt: '24 秒，16:9，720p。{{ref 1}} 长镜保留在 Toonflow。',
          },
        },
      ],
      edges: [
        { id: 'e-run', source: 'img-1', target: 'vg-running', sourceHandle: 'image', targetHandle: 'in' },
        { id: 'e-195', source: 'img-1', target: 'vg-195', sourceHandle: 'image', targetHandle: 'in' },
        { id: 'e-24', source: 'img-1', target: 'vg-24', sourceHandle: 'image', targetHandle: 'in' },
      ],
    };
    const origCanvasRaw = JSON.stringify(initialCanvas, null, 2) + '\n';
    fs.writeFileSync(canvasPath, origCanvasRaw, 'utf8');

    // 1) 计划采集：跳过 running 的 EP2-SEG01，拾取 19.5s 的 EP2-SEG02，保留 24s 的 EP2-SEG03
    const epFiles = [{ ep: 'EP2', file: '02 制作｜正剧第2集.json' }];
    const plan = collectCompositionPlan({
      toonsDir: wsDir,
      files: epFiles,
      dryRun: true,
    });
    assert.deepEqual(plan.mapping.map(p => p.seg), ['EP2-SEG02']);
    assert.equal(plan.mapping.some(p => p.seg === 'EP2-SEG01'), false, 'running 在途短镜绝不能被纳入 OiiOii 迁移计划');

    // 2) 默认运行迁移管线（mock OiiOii CLI）：绝不反写 Toonflow 画布文件
    const mockOiioii = args => {
      if (args[0] === 'points') return { ok: true, data: { points: 1000 } };
      if (args[0] === 'upload') return { ok: true, data: { file_uri: 'hogi://image/mock_scene.png' } };
      if (args[0] === 'workspace' && args[1] === 'list') return { ok: true, data: { items: [] } };
      if (args[0] === 'workspace' && args[1] === 'create') return { ok: true, data: { workspace_id: 'ws-mock-002' } };
      if (args[0] === 'workspace' && args[1] === 'canvas') {
        return {
          ok: true,
          data: {
            created_assets: [{ client_id: plan.mapping[0]?.client_id || 'ep2_n1', asset_id: 'asset-ep2-seg02' }],
          },
        };
      }
      if (args[0] === 'workspace' && args[1] === 'assets') {
        return {
          ok: true,
          data: {
            assets: [{ client_id: plan.mapping[0]?.client_id || 'ep2_n1', asset_id: 'asset-ep2-seg02', type: 'video' }],
          },
        };
      }
      return { ok: true, data: {} };
    };
    const buildRes = runBuildPipeline({
      toonsDir: wsDir,
      files: epFiles,
      targetWsName: 'EP2短镜测试',
      search: 'EP2短镜测试',
      idempotencyKey: 'idem-acc3',
      oiioii: mockOiioii,
    });
    assert.equal(buildRes.strippedFromToonflow?.strippedCount ?? 0, 0);
    assert.equal(fs.readFileSync(canvasPath, 'utf8'), origCanvasRaw, '默认迁移严禁反写磁盘 Toonflow 画布');

    // 3) 显式请求剥离时：未传内存画布过 Toonflow写前校验必须抛错拦截
    const stripCandidates = [
      ...plan.mapping,
      { toonflowCanvas: '02 制作｜正剧第2集.json', toonflowNodeId: 'vg-running', seg: 'EP2-SEG01', duration: 12 },
    ];
    assert.throws(
      () => stripMigratedVgNodes({ toonsDir: wsDir, mapping: stripCandidates }),
      /Toonflow\s*写前校验|内存画布/u,
    );

    // 4) 即使通过了写前校验并试图传入 vg-running，在途 running 节点及其连线也必须原样保留
    const stripRes = stripMigratedVgNodes({
      toonsDir: wsDir,
      mapping: stripCandidates,
      memoryCanvases: { '02 制作｜正剧第2集.json': JSON.parse(origCanvasRaw) },
    });
    assert.equal(stripRes.strippedCount, 1, '只允许剥离 empty 的 EP2-SEG02，严禁摘掉 running 节点');
    assert.equal(stripRes.skippedInFlightCount, 1);
    const afterCanvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    const runningNode = afterCanvas.nodes.find(n => n.id === 'vg-running');
    assert.equal(runningNode?.type, 'remote-videoGenerationNode', 'running 节点绝不能被替换成回片槽');
    assert.equal(runningNode?.data?.mediaTask?.state, 'running');
    assert.ok(afterCanvas.edges.some(e => e.id === 'e-run' && e.target === 'vg-running'), 'running 节点连线绝不能被摘除');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('验收4：仅84条非镜头采用资产(EP=0,SHOT=0)时同步硬阻断；采用EP并派生后同步绿灯精确回报已核版本与镜头', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-acc4-sync-'));
  try {
    初始化(tmpRoot, { 项目: 'PJSYNC4', 名称: '同步清单核验剧' });
    const projDir = path.join(tmpRoot, '项目', 'PJSYNC4');
    fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '配置', '同步规则.json'),
      JSON.stringify({ aspectRatio: '16:9', fps: 24, deliveryResolution: '1080p' }, null, 2),
      'utf8',
    );
    const wsDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(wsDir, '03_资产'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, '04_声音'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '制作资料', '剧情与设定'), { recursive: true });

    const imgRel = '生产过程/制作准备/Toonflow工作区/03_资产/camp.png';
    const wavRel = '生产过程/制作准备/Toonflow工作区/04_声音/hero_ref.wav';
    const stateRel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
    fs.writeFileSync(path.join(projDir, imgRel), makeMinimalPng());
    fs.writeFileSync(path.join(projDir, wavRel), makeMinimalWav(2.0));
    fs.writeFileSync(
      path.join(projDir, stateRel),
      [
        '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| EP01 | 1.0.0 | 雪原开局 | 点火守夜 | 未知外界 | 积分 20 | 深灰冲锋衣 |',
      ].join('\n') + '\n',
      'utf8',
    );

    let mediaImgId = '';
    let mediaWavId = '';
    运行项目(tmpRoot, 'PJSYNC4', true, ctx => {
      同步设定入库(ctx, {
        条目: [
          { 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: stateRel, 采用: true, 依据: '初版' },
        ],
      });
      mediaImgId = 登记(ctx, { 类型: 'MEDIA', 标题: '营地空景', 幂等键: 'm-img' }).资产编号;
      保存(ctx, {
        资产编号: mediaImgId,
        版本号: '1.0.0',
        资产正文对象: { project_id: 'PJSYNC4', asset_id: mediaImgId, version: '1.0.0', type: 'MEDIA', refs: [], data: { kind: 'image' } },
        文件: [{ 相对路径: 'camp.png', 来源相对路径: imgRel }],
      });
      采用版本(ctx, { 资产编号: mediaImgId, 版本号: '1.0.0', 依据: '空景定版' });

      mediaWavId = 登记(ctx, { 类型: 'MEDIA', 标题: '主角样音', 幂等键: 'm-wav' }).资产编号;
      保存(ctx, {
        资产编号: mediaWavId,
        版本号: '1.0.0',
        资产正文对象: { project_id: 'PJSYNC4', asset_id: mediaWavId, version: '1.0.0', type: 'MEDIA', refs: [], data: { kind: 'audio' } },
        文件: [{ 相对路径: 'hero_ref.wav', 来源相对路径: wavRel }],
      });
      采用版本(ctx, { 资产编号: mediaWavId, 版本号: '1.0.0', 依据: '样音定版' });
    });

    // 1) 库里仅有设定与媒体采用资产，EP=0 且 SHOT=0 -> 同步必须阻断，绝不允许“没对过任何镜头就亮绿灯”
    const blockedNoEp = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(blockedNoEp.允许手点, false);
    assert.equal(blockedNoEp.状态, 'blocked');
    assert.match(blockedNoEp.错误.join('\n'), /EP.*SHOT|缺少已采用的分集\/镜头清单/u);

    // 2) 登记并采用 EP02（绑定前集 STATE、实送双端镜头与冻结素材），单向派生画布/清单/交接单
    let epAssetId = '';
    const emptyCanvasPath = path.join(wsDir, '02 制作｜正剧第2集.json');
    const emptyCanvasObj = { toonflowCanvas: true, nodes: [], edges: [] };
    fs.writeFileSync(emptyCanvasPath, JSON.stringify(emptyCanvasObj, null, 2) + '\n', 'utf8');
    const memSnapRel = '生产过程/制作准备/内存画布快照.json';
    fs.writeFileSync(
      path.join(projDir, memSnapRel),
      JSON.stringify({ '02 制作｜正剧第2集.json': emptyCanvasObj }, null, 2),
      'utf8',
    );

    运行项目(tmpRoot, 'PJSYNC4', true, ctx => {
      epAssetId = 登记(ctx, { 类型: 'EP', 标题: '第2集分镜清单', 幂等键: 'ep-02' }).资产编号;
      保存(ctx, {
        资产编号: epAssetId,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJSYNC4',
          asset_id: epAssetId,
          version: '1.0.0',
          type: 'EP',
          refs: [
            { asset_id: 'PJSYNC4-STATE-001', version: '1.0.0', role: '前集末态基线' },
            { asset_id: mediaImgId, version: '1.0.0', role: '场景锚点' },
            { asset_id: mediaWavId, version: '1.0.0', role: '声纹锚点' },
          ],
          data: {
            episode: 'EP02',
            prev_state_asset: 'PJSYNC4-STATE-001',
            prev_state_version: '1.0.0',
            canvas_file: '02 制作｜正剧第2集.json',
            oiioii_dir: 'OiiOii_EP02',
            shots: [
              {
                seg: 'EP2-SEG01',
                title: 'EP2-SEG01｜营地长镜',
                duration: 22,
                resolution: '720p',
                prompt: '22 秒，16:9，720p。参考 @图片1 营地与 @音频1 青年沉声[画内开口]：“天亮前守住火堆。”寒风卷起细雪。',
                refs: [
                  { tag: '@图片1', mediaType: 'image', rel: '03_资产/camp.png', asset_id: mediaImgId, version: '1.0.0' },
                  { tag: '@音频1', mediaType: 'audio', rel: '04_声音/hero_ref.wav', asset_id: mediaWavId, version: '1.0.0' },
                ],
              },
              {
                seg: 'EP2-SEG02',
                title: 'EP2-SEG02｜火堆短稳镜',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 营地火堆噼啪跳动，青年俯身添柴。Locked-off tripod shot, no cuts.',
                refs: [
                  { tag: '@图片1', mediaType: 'image', rel: '03_资产/camp.png', asset_id: mediaImgId, version: '1.0.0' },
                ],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: epAssetId, 版本号: '1.0.0', 依据: '第2集分镜定版采用' });

      const derived = 派生采用分集产物(ctx, { 资产: epAssetId, 内存画布: memSnapRel });
      assert.equal(derived.状态, 'ready');
      assert.equal(derived.总镜数, 2);
    });

    // 3) 派生完成后跑离线同步检查：绿灯结果必须明确指出核验过哪一版与哪些镜头
    const greenSync = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(greenSync.允许手点, true, JSON.stringify(greenSync.错误));
    assert.equal(greenSync.状态, 'checked');
    assert.deepEqual(greenSync.核验采用版本, [`${epAssetId}@1.0.0`]);
    assert.equal(greenSync.已核镜头数, 2);
    assert.deepEqual(
      greenSync.已核镜头.map(s => `${s.seg}:${s.去向}`),
      ['EP2-SEG01:toonflow', 'EP2-SEG02:oiioii'],
    );

    // 4) 篡改 Toonflow 画布参考图路径（数量不变但换成了另一张图）：必须抓出参考素材漂移阻断
    const derivedCanvasObj = JSON.parse(fs.readFileSync(emptyCanvasPath, 'utf8'));
    assert.equal(derivedCanvasObj.nodes.some(n => n.type === 'remote-videoGenerationNode'), true, 'data.canvas_file 应真实命中 02 制作｜正剧第2集.json');
    const wrongImgRel = '03_资产/wrong_camp.png';
    fs.writeFileSync(path.join(wsDir, wrongImgRel), makeMinimalPng());
    const swappedCanvasObj = structuredClone(derivedCanvasObj);
    const imgRefNode = swappedCanvasObj.nodes.find(n => n.type === 'remote-imageNode');
    imgRefNode.data.outputs.image.value.url = wrongImgRel;
    fs.writeFileSync(emptyCanvasPath, JSON.stringify(swappedCanvasObj, null, 2) + '\n', 'utf8');
    const refSwappedSync = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(refSwappedSync.允许手点, false);
    assert.match(refSwappedSync.错误.join('\n'), /参考素材漂移.*EP2-SEG01/);
    fs.writeFileSync(emptyCanvasPath, JSON.stringify(derivedCanvasObj, null, 2) + '\n', 'utf8');

    // 5) 新增一张未登记采用的第3集活跃画布：反向全覆盖核验必须拦截偷跑，绝不借旧集采用记录放行
    const rogueCanvasPath = path.join(wsDir, '13 制作｜正剧第3集.json');
    fs.writeFileSync(
      rogueCanvasPath,
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          {
            id: 'vg-rogue',
            type: 'remote-videoGenerationNode',
            data: {
              label: 'EP3-SEG01｜偷跑未采用镜头',
              duration: 20,
              resolution: '720p',
              model: '["newApiVideo","seedance2.5-301010-face"]',
              prompt: '20 秒，16:9，720p。青年在雪林疾行。',
              outputs: {},
            },
          },
        ],
        edges: [],
      }, null, 2),
      'utf8',
    );
    const rogueSync = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(rogueSync.允许手点, false);
    assert.match(rogueSync.错误.join('\n'), /未采用镜头滞留\/偷跑阻断.*EP3-SEG01/);
    fs.rmSync(rogueCanvasPath);

    // 6) 已出片节点保护：Toonflow 画布与 OiiOii 清单含已出片/远端绑定记录时，幂等重派生不得抹除，且改写已出片默认拒绝
    const generatedCanvasObj = structuredClone(derivedCanvasObj);
    const vgNode = generatedCanvasObj.nodes.find(n => n.type === 'remote-videoGenerationNode');
    vgNode.data.outputs = { video: { dataType: 'VIDEO', value: { url: 'https://cdn.example/ep2_seg01.mp4' } } };
    fs.writeFileSync(emptyCanvasPath, JSON.stringify(generatedCanvasObj, null, 2) + '\n', 'utf8');
    const oiDrPath = path.join(wsDir, 'OiiOii_EP02', 'oiioii_drafts_result.json');
    const oiDrWithRemote = JSON.parse(fs.readFileSync(oiDrPath, 'utf8'));
    oiDrWithRemote.workspaceId = 'ws_test_ep02';
    oiDrWithRemote.mapping[0].status = 'generated';
    oiDrWithRemote.mapping[0].oiioiiAssetId = 'asset_seg02_ok';
    oiDrWithRemote.mapping[0].videoUrl = 'https://cdn.example/ep2_seg02.mp4';
    fs.writeFileSync(oiDrPath, JSON.stringify(oiDrWithRemote, null, 2) + '\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, memSnapRel),
      JSON.stringify({ '02 制作｜正剧第2集.json': generatedCanvasObj }, null, 2),
      'utf8',
    );
    运行项目(tmpRoot, 'PJSYNC4', false, ctx => {
      派生采用分集产物(ctx, { 资产: epAssetId, 内存画布: memSnapRel });
    });
    const afterRederive = JSON.parse(fs.readFileSync(emptyCanvasPath, 'utf8'));
    const preservedVg = afterRederive.nodes.find(n => n.type === 'remote-videoGenerationNode');
    assert.equal(preservedVg.data.outputs?.video?.value?.url, 'https://cdn.example/ep2_seg01.mp4');
    const afterOiDr = JSON.parse(fs.readFileSync(oiDrPath, 'utf8'));
    assert.equal(afterOiDr.workspaceId, 'ws_test_ep02');
    assert.equal(afterOiDr.mapping[0].status, 'generated');
    assert.equal(afterOiDr.mapping[0].oiioiiAssetId, 'asset_seg02_ok');

    // 7) 篡改派生清单中的提示词：同步必须立即从该采用镜头清单起查抓出漂移阻断（验证完还原，让第8步真实命中 preservedOi client_id 防撞号）
    const compPath = path.join(wsDir, 'OiiOii_EP02', 'oiioii_composition.json');
    const origCompRaw = fs.readFileSync(compPath, 'utf8');
    const compObj = JSON.parse(origCompRaw);
    compObj.nodes[0].prompt += ' 私自篡改一字';
    fs.writeFileSync(compPath, JSON.stringify(compObj, null, 2), 'utf8');
    const driftedSync = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(driftedSync.允许手点, false);
    assert.match(driftedSync.错误.join('\n'), /EP2-SEG02/);
    fs.writeFileSync(compPath, origCompRaw, 'utf8');

    // 8) 版本升级把 22s 长镜拆成两条 11s 短镜（Toonflow 侧变为 0 镜）：
    //    未传允许改已出片时保护已出片 EP2-SEG01；显式允许改已出片后重派生自动清空旧画布视频节点，sync --check 绿灯无滞留死锁！
    运行项目(tmpRoot, 'PJSYNC4', true, ctx => {
      保存(ctx, {
        资产编号: epAssetId,
        版本号: '1.1.0',
        资产正文对象: {
          project_id: 'PJSYNC4',
          asset_id: epAssetId,
          version: '1.1.0',
          type: 'EP',
          refs: [
            { asset_id: 'PJSYNC4-STATE-001', version: '1.0.0', role: '前集末态基线' },
            { asset_id: mediaImgId, version: '1.0.0', role: '场景锚点' },
            { asset_id: mediaWavId, version: '1.0.0', role: '声纹锚点' },
          ],
          data: {
            episode: 'EP02',
            canvas_file: '02 制作｜正剧第2集.json',
            oiioii_dir: 'OiiOii_EP02',
            shots: [
              {
                seg: 'EP2-SEG01A',
                title: 'EP2-SEG01A｜营地拆镜上',
                duration: 11,
                resolution: '1080p',
                prompt: '11 秒，16:9，1080p。参考 @图片1 营地与 @音频1 青年沉声[画内开口]：“天亮前守住火堆。”',
                refs: [
                  { tag: '@图片1', mediaType: 'image', rel: '03_资产/camp.png', asset_id: mediaImgId, version: '1.0.0' },
                  { tag: '@音频1', mediaType: 'audio', rel: '04_声音/hero_ref.wav', asset_id: mediaWavId, version: '1.0.0' },
                ],
              },
              {
                seg: 'EP2-SEG01B',
                title: 'EP2-SEG01B｜营地拆镜下',
                duration: 11,
                resolution: '1080p',
                prompt: '11 秒，16:9，1080p。参考 @图片1 寒风卷起细雪掠过营地火堆。',
                refs: [
                  { tag: '@图片1', mediaType: 'image', rel: '03_资产/camp.png', asset_id: mediaImgId, version: '1.0.0' },
                ],
              },
              {
                seg: 'EP2-SEG02',
                title: 'EP2-SEG02｜火堆短稳镜',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 营地火堆噼啪跳动，青年俯身添柴。Locked-off tripod shot, no cuts.',
                refs: [
                  { tag: '@图片1', mediaType: 'image', rel: '03_资产/camp.png', asset_id: mediaImgId, version: '1.0.0' },
                ],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: epAssetId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '22s长镜拆为两条11s短镜' });
      fs.writeFileSync(
        path.join(projDir, memSnapRel),
        JSON.stringify({ '02 制作｜正剧第2集.json': JSON.parse(fs.readFileSync(emptyCanvasPath, 'utf8')) }, null, 2),
        'utf8',
      );
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: epAssetId, 内存画布: memSnapRel }),
        /已出片.*拒绝静默抹除/u,
      );
      const splitDerived = 派生采用分集产物(ctx, { 资产: epAssetId, 内存画布: memSnapRel, 允许改已出片: true });
      assert.equal(splitDerived.Toonflow镜数, 0);
      assert.equal(splitDerived.OiiOii镜数, 3);
    });
    const clearedCanvas = JSON.parse(fs.readFileSync(emptyCanvasPath, 'utf8'));
    assert.equal(clearedCanvas.nodes.length, 0, '全拆短升级后旧 Toonflow 视频节点应被安全清空');
    const splitGreenSync = await 运行项目(tmpRoot, 'PJSYNC4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(splitGreenSync.允许手点, true, JSON.stringify(splitGreenSync.错误));
    assert.deepEqual(splitGreenSync.核验采用版本, [`${epAssetId}@1.1.0`]);
    assert.equal(splitGreenSync.已核镜头数, 3);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('去枷锁验收：删掉首屏关键词考分、脱水率评分、固定句均字数、每三句塞动作与强制挂卡53，保留可算台词净窗', () => {
  // 1) 一群人围坐喝茶 + 墙上写着“倒计时”：不再靠“倒计时”关键词拿 strong，且被静态坐桌开会拦截
  const teaCountdown = auditScreenplayQuality([
    '# 第 1 集《喝茶开会》',
    '## 场 1｜会议室',
    '一群人围坐在长桌旁继续喝茶，墙上写着“倒计时”。',
    '**甲〔开口〕**　先喝口茶。',
    '## 集末状态',
    '- 无。',
  ].join('\n'));
  assert.equal(teaCountdown.状态, 'blocked');
  assert.ok(teaCountdown.错误.some(e => e.includes('首屏坐桌开会P0')));
  assert.equal('首屏抓人度' in teaCountdown.指标, false);
  assert.equal('台词脱水率' in teaCountdown.指标, false);

  // 2) 地板突然落空、咬住袖口 + 同角色连续4句 + 较长自然句：0 误报放行，且可算净窗准确输出
  const floorDrop = auditScreenplayQuality([
    '# 第 1 集《坠渊》',
    '## 场 1｜断桥',
    '脚下地板突然落空，阿澈猛扑过去一口死死咬住林舟的袖口 `[动作默演约 3s]`！',
    '**林舟〔开口〕**　松口，再拖半秒咱俩一块掉下去摔成碎渣！',
    '**林舟〔开口〕**　左手够岩缝那根铁楔！',
    '**林舟〔开口〕**　踩我肩膀往上翻！',
    '**林舟〔开口〕**　快点！',
    '## 集末状态',
    '- 铁楔松动，脚下深渊传来异响。',
  ].join('\n'));
  assert.equal(floorDrop.状态, 'passed', floorDrop.错误.join('\n'));
  assert.equal(floorDrop.警告.length, 0, `不应再报首屏钩子偏弱/同角连说独白墙/句均偏肥: ${floorDrop.警告.join('\n')}`);
  assert.ok(floorDrop.指标.说话最低净窗秒 > 0);
  assert.equal('首屏抓人度' in floorDrop.指标, false);
  assert.equal('台词脱水率' in floorDrop.指标, false);

  // 3) 导演备镜包省略 --挑卡 时正常返回 ready，且不再在每场自动强塞 卡53
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-shackle2-'));
  try {
    const scriptPath = path.join(tmpDir, 'EP01.md');
    fs.writeFileSync(
      scriptPath,
      [
        '# 第 1 集',
        '## 场 1｜营地',
        '林舟抬手点亮全息面板，执筷夹起热肉 `[动作默演约 2s]`。',
        '**林舟〔开口〕**　趁热吃。',
        '## 集末状态',
        '- 无。',
      ].join('\n'),
      'utf8',
    );
    const prep = 生成导演备镜包({ id: 'PJSH2', dir: tmpDir }, { 剧本: scriptPath });
    assert.equal(prep.状态, 'ready');
    assert.equal(prep.推荐知识卡.includes('卡53'), false, '卡53 不得再被自动强制塞入推荐列表');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('盲审二轮穿透加固：推进已采用资产必核基于版本、多块前截断后闭合拦截、REJECT附Patch禁写、分段有声弹幕泄密拦截与底稿锚点防省略', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-blind-round2-'));
  try {
    初始化(tmpRoot, { 项目: 'PJR2', 名称: '二轮穿透加固测试' });
    const projDir = path.join(tmpRoot, '项目', 'PJR2');
    fs.mkdirSync(path.join(projDir, '制作资料', '剧情与设定'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '制作资料', '剧本'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '配置', '同步规则.json'),
      JSON.stringify({
        blindReviewRedactions: {
          privateSystemLeakTerms: ['系统积分', '六十万倍'],
          rawSensitiveOriginTerms: ['漂亮国'],
        },
      }),
      'utf8',
    );

    const wRel = '制作资料/剧情与设定/WORLD-001_1.0.0.md';
    fs.writeFileSync(path.join(projDir, wRel), '# 世界规则\n- 冰原试炼。\n', 'utf8');
    运行项目(tmpRoot, 'PJR2', true, ctx => {
      同步设定入库(ctx, {
        条目: [{ 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: wRel, 采用: true, 依据: '初版登记' }],
      });
    });

    // 1) 已采用资产推进到 1.1.0 时若省略 基于版本，无论是 采用版本 还是 同步设定入库 均必须阻断！
    const wRel2 = '制作资料/剧情与设定/WORLD-001_1.1.0.md';
    fs.renameSync(path.join(projDir, wRel), path.join(projDir, wRel2));
    fs.appendFileSync(path.join(projDir, wRel2), '- 新增补给规则。\n', 'utf8');
    运行项目(tmpRoot, 'PJR2', true, ctx => {
      assert.throws(
        () => 同步设定入库(ctx, {
          条目: [{ 类型: 'WORLD', 资产编号: 'PJR2-WORLD-001', 标题: '世界规则', 版本号: '1.1.0', 文件: wRel2, 采用: true, 依据: '漏传基线升级' }],
        }),
        /缺少基线校验|基于版本/u,
      );
    });

    // 2) 多块回执“前块截断缺闭合 + 后块正常闭合”：严禁吞入机器标签落盘
    const scriptAbs = path.join(projDir, '制作资料', '剧本', 'EP01_1.0.0.md');
    fs.writeFileSync(
      scriptAbs,
      [
        '# 第 1 集',
        '## 场 1｜雪坡',
        '林舟紧握冰镐。',
        '**林舟〔开口〕**　别出声。',
        '## 场 2｜木屋',
        '门栓咔哒落下。',
        '## 集末状态',
        '- 安全。',
      ].join('\n'),
      'utf8',
    );
    const multiTruncReply = path.join(projDir, 'multi_trunc.md');
    fs.writeFileSync(
      multiTruncReply,
      [
        '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
        '<<<SEARCH>>>',
        '林舟紧握冰镐。',
        '<<<REPLACE>>>',
        '林舟把冰镐压进雪缝。',
        '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
        '<<<SEARCH>>>',
        '门栓咔哒落下。',
        '<<<REPLACE>>>',
        '铁门栓猛地扣死。',
        '<<<END_SCRIPT_PATCH>>>',
      ].join('\n'),
      'utf8',
    );
    const multiTruncRes = 回填剧本Patch({ id: 'PJR2', dir: projDir }, { 剧本: scriptAbs, 回执: multiTruncReply, 演练: true });
    assert.equal(multiTruncRes.状态, 'blocked');
    assert.match(multiTruncRes.错误.join('\n'), /截断|未闭合/u);

    // 3) VERDICT="REJECT" 附带示范 Patch：必须按 REJECT 阻断，绝不得写盘
    const rejectWithPatchReply = path.join(projDir, 'reject_with_patch.md');
    fs.writeFileSync(
      rejectWithPatchReply,
      [
        '<<<SCRIPT_VERDICT verdict="REJECT" summary="核心因果断裂需重写" />>>',
        '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
        '<<<SEARCH>>>',
        '林舟紧握冰镐。',
        '<<<REPLACE>>>',
        '示范改写不应落盘。',
        '<<<END_SCRIPT_PATCH>>>',
      ].join('\n'),
      'utf8',
    );
    const rejectRes = 回填剧本Patch({ id: 'PJR2', dir: projDir }, { 剧本: scriptAbs, 回执: rejectWithPatchReply, 演练: false });
    assert.equal(rejectRes.状态, 'blocked');
    assert.equal(rejectRes.已写入, false);
    assert.match(rejectRes.错误.join('\n'), /REJECT/);

    // 4) 分段前缀弹幕 `> - 海外段有声` 泄露私域底牌与未架空国名：必须双双硬阻断
    const danmakuLeakReply = path.join(projDir, 'danmaku_leak.md');
    fs.writeFileSync(
      danmakuLeakReply,
      [
        '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
        '<<<SEARCH>>>',
        '**林舟〔开口〕**　别出声。',
        '<<<REPLACE>>>',
        '**林舟〔开口〕**　别出声。',
        '> - 海外段有声 [星旗] 甲：「漂亮国观众发现他藏了六十万倍系统积分！」',
        '<<<END_SCRIPT_PATCH>>>',
      ].join('\n'),
      'utf8',
    );
    const dmLeakRes = 回填剧本Patch({ id: 'PJR2', dir: projDir }, { 剧本: scriptAbs, 回执: danmakuLeakReply, 演练: true });
    assert.equal(dmLeakRes.状态, 'blocked');
    assert.match(dmLeakRes.错误.join('\n'), /双向保密拦截/);
    assert.match(dmLeakRes.错误.join('\n'), /合规称谓拦截.*漂亮国/);

    // 5) 显式要求底稿指纹/版本锚点时，回执省略 base_sha256 / base_version 必须阻断
    const omitShaScriptReply = path.join(projDir, 'omit_sha.md');
    fs.writeFileSync(omitShaScriptReply, '<<<SCRIPT_VERDICT verdict="PASS" />>>\n', 'utf8');
    const omitShaRes = 回填剧本Patch(
      { id: 'PJR2', dir: projDir },
      { 剧本: scriptAbs, 回执: omitShaScriptReply, 底稿版本: '1.0.0', 演练: true },
    );
    assert.equal(omitShaRes.状态, 'blocked');
    assert.match(omitShaRes.错误.join('\n'), /缺少 base_version/);

    assert.throws(
      () => parseMediaAuditReply(
        '<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}<<<END_MEDIA_AUDIT_JSON>>>',
        { expectedClipIds: ['S01.mp4'], expectedBaseSha256: 'abcdef1234567890' },
      ),
      /缺少 base_sha256/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('2026-12-08 五项核心门禁回归：OiiOii已出片保护与退役口径、在线未核远端阻断、非首集前集末态校验、原子派生回滚、禁用OiiOii默认分流', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-fix20261208-'));
  try {
    // 准备通用项目 PJFIX1：验证问题 2（OiiOii保护+退役口径）、问题 3（在线未查远端阻断）、问题 5（原子派生失败零残留与旧产物回滚）
    初始化(tmpRoot, { 项目: 'PJFIX1', 名称: '门禁回归测试剧1' });
    const proj1 = path.join(tmpRoot, '项目', 'PJFIX1');
    fs.mkdirSync(path.join(proj1, '配置'), { recursive: true });
    fs.writeFileSync(
      path.join(proj1, '配置', '同步规则.json'),
      JSON.stringify({ enableOiiOii: true, aspectRatio: '16:9', fps: 24, deliveryResolution: '1080p' }, null, 2),
      'utf8',
    );
    const ws1 = path.join(proj1, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(ws1, '03_资产'), { recursive: true });
    fs.mkdirSync(path.join(proj1, '制作资料', '剧情与设定'), { recursive: true });
    const imgRel1 = '生产过程/制作准备/Toonflow工作区/03_资产/bg.png';
    fs.writeFileSync(path.join(proj1, imgRel1), makeMinimalPng());
    const state1Rel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
    fs.writeFileSync(
      path.join(proj1, state1Rel),
      [
        '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| EP01 | 1.0.0 | 雪林开局 | 取火成功 | 未知外界 | 积分 60 | 深灰冬装 |',
      ].join('\n') + '\n',
      'utf8',
    );

    let ep2Id = '';
    运行项目(tmpRoot, 'PJFIX1', true, ctx => {
      同步设定入库(ctx, {
        条目: [{ 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: state1Rel, 采用: true, 依据: '初版' }],
      });
      ep2Id = 登记(ctx, { 类型: 'EP', 标题: '第2集分镜', 幂等键: 'fix-ep02' }).资产编号;
      保存(ctx, {
        资产编号: ep2Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJFIX1',
          asset_id: ep2Id,
          version: '1.0.0',
          type: 'EP',
          refs: [{ asset_id: 'PJFIX1-STATE-001', version: '1.0.0', role: '前集末态基线' }],
          data: {
            episode: 'EP02',
            canvas_file: '12 制作｜正剧第2集.json',
            oiioii_dir: 'OiiOii_EP02',
            shots: [
              {
                seg: 'EP2-LONG01',
                title: '长镜',
                duration: 22,
                resolution: '720p',
                prompt: '22 秒，16:9，720p。参考 @图片1 雪原疾行。',
                refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }],
              },
              {
                seg: 'EP2-SHORT01',
                title: '短镜',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 炭火微亮。Locked-off tripod shot, no cuts.',
                refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep2Id, 版本号: '1.0.0', 依据: '第2集定版' });

      // 问题 5a：交接单路径越界（../交接单.md）必须在任何写盘前阻断，不留任何画布/OiiOii 半套产物
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: ep2Id, 输出交接单: '../交接单.md' }),
        /越界|非法|路径/u,
      );
      assert.equal(fs.existsSync(path.join(ws1, '12 制作｜正剧第2集.json')), false, '路径非法失败后绝不能残留 Toonflow 画布');
      assert.equal(fs.existsSync(path.join(ws1, 'OiiOii_EP02', 'oiioii_drafts_result.json')), false, '路径非法失败后绝不能残留 OiiOii 台账');

      // 正常首次派生
      const okDerive = 派生采用分集产物(ctx, { 资产: ep2Id });
      assert.equal(okDerive.状态, 'ready');
    });

    // 问题 5b：交付中途报错时，必须完整恢复原有旧产物（不留半套新文件）
    const canvasPath1 = path.join(ws1, '12 制作｜正剧第2集.json');
    const oiDrPath1 = path.join(ws1, 'OiiOii_EP02', 'oiioii_drafts_result.json');
    const oiCompPath1 = path.join(ws1, 'OiiOii_EP02', 'oiioii_composition.json');
    const origCanvasText = fs.readFileSync(canvasPath1, 'utf8');
    const origOiDrText = fs.readFileSync(oiDrPath1, 'utf8');
    const memSnap1Rel = '生产过程/制作准备/mem1.json';
    fs.writeFileSync(path.join(proj1, memSnap1Rel), JSON.stringify({ '12 制作｜正剧第2集.json': JSON.parse(origCanvasText) }), 'utf8');
    运行项目(tmpRoot, 'PJFIX1', false, ctx => {
      assert.throws(
        () => 派生采用分集产物(ctx, {
          资产: ep2Id,
          内存画布: memSnap1Rel,
          _onBeforeCommitStep: ({ index }) => {
            if (index === 2) throw new Error('SIMULATED_MID_COMMIT_IO_FAIL');
          },
        }),
        /SIMULATED_MID_COMMIT_IO_FAIL/,
      );
    });
    assert.equal(fs.readFileSync(canvasPath1, 'utf8'), origCanvasText, '中途落盘失败后必须完整恢复旧画布');
    assert.equal(fs.readFileSync(oiDrPath1, 'utf8'), origOiDrText, '中途落盘失败后必须完整恢复旧 OiiOii 台账');

    // 问题 3：新派生 OiiOii 清单含待生成镜头但缺少 workspaceId -> 在线同步必须阻断且不报 offline local check
    let remoteCalls = 0;
    const liveMissingWs = await 运行项目(tmpRoot, 'PJFIX1', false, ctx => 同步检查(ctx, {
      offline: false,
      oiioii: () => {
        remoteCalls += 1;
        return { ok: true, data: {} };
      },
    }));
    assert.equal(remoteCalls, 0);
    assert.equal(liveMissingWs.模式, 'live');
    assert.equal(liveMissingWs.允许手点, false, '在线模式有待生成 OiiOii 镜头且无 workspaceId 时必须阻断');
    assert.match(liveMissingWs.错误.join('\n'), /在线同步未核远端阻断|workspaceId/u);
    assert.equal(liveMissingWs.通过项.some(p => p.includes('offline local check')), false, 'live 模式严禁输出 offline local check');
    assert.equal(liveMissingWs.通过项.some(p => p.includes('no pending remote check needed')), false, '有待生成分段且未核远端时严禁输出误导性通过项');

    // 问题 2a：台账放入 generated_pending_review + remoteVideoUri 旧段（不在新采用版中）-> 默认重派生必须阻断保护，允许改已出片后保留为 generated_deprecated 且保留 remoteVideoUri
    const drWithPendingReview = JSON.parse(fs.readFileSync(oiDrPath1, 'utf8'));
    const compWithPendingReview = JSON.parse(fs.readFileSync(oiCompPath1, 'utf8'));
    drWithPendingReview.mapping.push({
      seg: 'EP2-OLD_PENDING',
      client_id: 'ep02_old_pending',
      ep: 'EP02',
      status: 'generated_pending_review',
      duration: 6,
      oiioiiAssetId: 'asset-old-pending',
      remoteVideoUri: 'hogi://video/old_pending_review_001.mp4',
      refUris: [],
      refLocalPaths: [],
    });
    compWithPendingReview.nodes.push({
      client_id: 'ep02_old_pending',
      type: 'video',
      title: 'EP2-OLD_PENDING｜旧待审段',
      prompt: '6 秒，16:9，1080p。旧待审回片。',
      generation_config: { duration: 6, resolution: '1080p' },
      references: [],
    });
    fs.writeFileSync(oiDrPath1, JSON.stringify(drWithPendingReview, null, 2) + '\n', 'utf8');
    fs.writeFileSync(oiCompPath1, JSON.stringify(compWithPendingReview, null, 2) + '\n', 'utf8');

    运行项目(tmpRoot, 'PJFIX1', false, ctx => {
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: ep2Id, 内存画布: memSnap1Rel }),
        /EP2-OLD_PENDING.*已出片.*拒绝静默抹除/u,
      );
      const retiredDerive = 派生采用分集产物(ctx, { 资产: ep2Id, 内存画布: memSnap1Rel, 允许改已出片: true });
      assert.equal(retiredDerive.状态, 'ready');
    });
    const afterRetireDr = JSON.parse(fs.readFileSync(oiDrPath1, 'utf8'));
    const retiredRec = afterRetireDr.mapping.find(m => m.seg === 'EP2-OLD_PENDING');
    assert.ok(retiredRec, '允许改已出片重派生后，旧已出片记录仍须保留在台账中用于追溯');
    assert.equal(retiredRec.status, 'generated_deprecated');
    assert.equal(retiredRec.remoteVideoUri, 'hogi://video/old_pending_review_001.mp4');

    // 问题 2b：台账含 generated_deprecated 与 generated_rejected 历史回片 -> 离线同步必须放行不误报偷跑
    afterRetireDr.mapping.push({
      seg: 'EP2-OLD_REJECTED',
      client_id: 'ep02_old_rejected',
      ep: 'EP02',
      status: 'generated_rejected',
      duration: 5,
      oiioiiAssetId: 'asset-old-rejected',
      remoteVideoUri: 'hogi://video/old_rejected_001.mp4',
      refUris: [],
      refLocalPaths: [],
    });
    fs.writeFileSync(oiDrPath1, JSON.stringify(afterRetireDr, null, 2) + '\n', 'utf8');
    const syncWithRetired = await 运行项目(tmpRoot, 'PJFIX1', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(syncWithRetired.允许手点, true, `generated_deprecated/generated_rejected 不得拦住当前集: ${syncWithRetired.错误.join('\n')}`);

    // 问题 4：非首集（EP02）未登记 STATE 且未绑定前集末态 -> 派生与同步双阻断；绑定了缺少上一集记录的 STATE（EP03 仅绑定含 EP01 的 STATE）也阻断！
    初始化(tmpRoot, { 项目: 'PJFIX4', 名称: '前集末态校验剧' });
    const proj4 = path.join(tmpRoot, '项目', 'PJFIX4');
    fs.mkdirSync(path.join(proj4, '生产过程', '制作准备', 'Toonflow工作区', '03_资产'), { recursive: true });
    fs.writeFileSync(path.join(proj4, '生产过程', '制作准备', 'Toonflow工作区', '03_资产', 'bg.png'), makeMinimalPng());
    let noStateEp2Id = '';
    运行项目(tmpRoot, 'PJFIX4', true, ctx => {
      noStateEp2Id = 登记(ctx, { 类型: 'EP', 标题: '无前集态第2集', 幂等键: 'nostate-ep02' }).资产编号;
      保存(ctx, {
        资产编号: noStateEp2Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJFIX4',
          asset_id: noStateEp2Id,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP02',
            epNum: null,
            shots: [{ seg: 'EP2-S01', duration: 22, resolution: '720p', prompt: '22 秒，16:9，720p。参考 @图片1。', refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }] }],
          },
        },
      });
      采用版本(ctx, { 资产编号: noStateEp2Id, 版本号: '1.0.0', 依据: '测试无STATE' });
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: noStateEp2Id }),
        /未在 refs 中绑定前集末态 STATE/u,
      );
    });
    const noStateSync = await 运行项目(tmpRoot, 'PJFIX4', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(noStateSync.允许手点, false);
    assert.match(noStateSync.错误.join('\n'), /未在 refs 中绑定前集末态 STATE/u);

    // 登记只含 EP01 的 STATE 并尝试让 EP03 绑定 -> 必须因缺少上一集 EP02 状态而拦截
    fs.mkdirSync(path.join(proj4, '制作资料', '剧情与设定'), { recursive: true });
    const state4Rel = '制作资料/剧情与设定/STATE-001_1.0.0.md';
    fs.writeFileSync(
      path.join(proj4, state4Rel),
      '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |\n| --- | --- | --- | --- | --- | --- | --- |\n| EP01 | 1.0.0 | 开局 | 守夜 | 未知 | 积分 10 | 冬装 |\n',
      'utf8',
    );
    运行项目(tmpRoot, 'PJFIX4', true, ctx => {
      同步设定入库(ctx, {
        条目: [{ 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: state4Rel, 采用: true, 依据: '仅含EP01' }],
      });
      const ep3Id = 登记(ctx, { 类型: 'EP', 标题: '第3集跳集测试', 幂等键: 'skip-ep03' }).资产编号;
      保存(ctx, {
        资产编号: ep3Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJFIX4',
          asset_id: ep3Id,
          version: '1.0.0',
          type: 'EP',
          refs: [{ asset_id: 'PJFIX4-STATE-001', version: '1.0.0', role: '前集末态基线' }],
          data: {
            episode: 'EP03',
            shots: [{ seg: 'EP3-S01', duration: 22, resolution: '720p', prompt: '22 秒，16:9，720p。参考 @图片1。', refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }] }],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep3Id, 版本号: '1.0.0', 依据: '测试缺EP02末态' });
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: ep3Id }),
        /缺少上一集 EP02（第2集）的有效集末状态记录/u,
      );
    });

    // 问题 6：禁用 OiiOii（enableOiiOii=false）的剧目，默认派生自动将 8s 短镜派往 Toonflow，且离线同步一次绿灯！
    初始化(tmpRoot, { 项目: 'PJFIX6', 名称: '纯Toonflow配置剧' });
    const proj6 = path.join(tmpRoot, '项目', 'PJFIX6');
    fs.mkdirSync(path.join(proj6, '配置'), { recursive: true });
    fs.writeFileSync(
      path.join(proj6, '配置', '同步规则.json'),
      JSON.stringify({ enableOiiOii: false, aspectRatio: '16:9', fps: 24, deliveryResolution: '1080p' }, null, 2),
      'utf8',
    );
    const ws6 = path.join(proj6, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(ws6, '03_资产'), { recursive: true });
    fs.writeFileSync(path.join(ws6, '03_资产', 'bg.png'), makeMinimalPng());
    运行项目(tmpRoot, 'PJFIX6', true, ctx => {
      const ep1Id = 登记(ctx, { 类型: 'EP', 标题: '第1集短镜', 幂等键: 'fix6-ep01' }).资产编号;
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJFIX6',
          asset_id: ep1Id,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: '11 制作｜正剧第1集.json',
            shots: [{
              seg: 'EP1-SHORT01',
              title: '8秒短镜',
              duration: 8,
              resolution: '720p',
              prompt: '8 秒，16:9，720p。参考 @图片1 雪林开局。',
              refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }],
            }],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.0.0', 依据: '纯Toonflow短镜采用' });
      const derived6 = 派生采用分集产物(ctx, { 资产: ep1Id });
      assert.equal(derived6.状态, 'ready');
      assert.equal(derived6.Toonflow镜数, 1, 'enableOiiOii=false 时默认派生应将 8s 短镜派往 Toonflow');
      assert.equal(derived6.OiiOii镜数, 0);
    });
    const sync6 = await 运行项目(tmpRoot, 'PJFIX6', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(sync6.允许手点, true, `enableOiiOii=false 默认派生后离线同步应直接通过: ${sync6.错误.join('\n')}`);
    assert.equal(sync6.已核镜头[0]?.去向, 'toonflow');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('2026-12-08 闭环审查回归①：占位URI阻断上传与在线校验、复杂画布原地保留、前缀VG标签、真实refUris与groups去重、孤立项防绕过与纯Toonflow护栏', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-closed-loop-1-'));
  try {
    // 1. 占位 URI 识别与缓存拒绝
    assert.equal(isPlaceholderOiioiiUri('hogi://image/pending_abcdef0123456789.png'), true);
    assert.equal(isPlaceholderOiioiiUri('hogi://audio/dryrun_voice.wav'), true);
    assert.equal(isPlaceholderOiioiiUri('hogi://image/real_uploaded_asset_01.png'), false);
    assert.equal(cacheHasValidUri({ '03_资产/a.png': 'hogi://image/pending_1234567890abcdef.png' }, '03_资产/a.png', 'image'), false);
    assert.equal(cacheHasValidUri({ '03_资产/a.png': 'hogi://image/dryrun_a.png' }, '03_资产/a.png', 'image'), false);
    assert.equal(cacheHasValidUri({ '03_资产/a.png': 'hogi://image/real_999.png' }, '03_资产/a.png', 'image'), true);

    // 2. 复杂 Toonflow 画布原地保留 + 前缀 VG 标签识别 + OiiOii 真实 refUris 保留 & groups 去重 + 占位 URI 在线阻断
    初始化(tmpRoot, { 项目: 'PJCL1', 名称: '闭环审查回归一' });
    const proj = path.join(tmpRoot, '项目', 'PJCL1');
    const ws = path.join(proj, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(ws, '03_资产'), { recursive: true });
    fs.mkdirSync(path.join(ws, '04_声音'), { recursive: true });
    fs.writeFileSync(path.join(ws, '03_资产', 'hero.png'), makeMinimalPng());
    fs.writeFileSync(path.join(ws, '03_资产', 'prop.png'), makeMinimalPng());
    fs.writeFileSync(path.join(ws, '04_声音', 'v1.wav'), makeMinimalWav(2));

    const canvasRel = '11 制作｜正剧第1集.json';
    const canvasAbs = path.join(ws, canvasRel);
    const complexCanvas = {
      toonflowCanvas: true,
      name: '11 制作｜正剧第1集',
      viewport: { x: 10, y: 20, zoom: 0.9 },
      nodes: [
        {
          id: 'txt-brief-01',
          type: 'remote-textNode',
          position: { x: -320, y: 40 },
          data: { label: '导演批注卡', text: '保留说明节点' },
        },
        {
          id: 'imggen-hero-01',
          type: 'remote-imageGenerationNode',
          position: { x: -120, y: 40 },
          data: {
            label: '主角定妆生图台',
            outputs: { image: { dataType: 'IMAGE', value: { url: '03_资产/hero.png' } } },
          },
        },
        {
          id: 'uuid-vg-fight',
          type: 'remote-videoGenerationNode',
          position: { x: 520, y: 120 },
          data: {
            label: '② 再点出片｜EP1-FIGHT-24S 雪林猎杀',
            duration: 24,
            ratio: '16:9',
            resolution: '720p',
            mode: 'universal',
            prompt: '24 秒，16:9，720p。参考 {{ref 1}} 主角反击雪林异兽。',
            promptModel: { type: 'doc', content: [{ type: 'text', text: 'stale-or-valid' }] },
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['imggen-hero-01', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [
        { id: 'e-txt-imggen', source: 'txt-brief-01', target: 'imggen-hero-01', sourceHandle: 'text', targetHandle: 'in' },
        { id: 'e-img-vg', source: 'imggen-hero-01', target: 'uuid-vg-fight', sourceHandle: 'image', targetHandle: 'in' },
      ],
    };
    fs.writeFileSync(canvasAbs, JSON.stringify(complexCanvas, null, 2), 'utf8');

    const oiDir = path.join(ws, 'OiiOii_EP01');
    fs.mkdirSync(oiDir, { recursive: true });
    // 预置旧 OiiOii 台账（含真实 refUris 与不同组名 grp_legacy），但上传缓存故意写 pending_ 占位符
    fs.writeFileSync(path.join(oiDir, 'oiioii_upload_cache.json'), JSON.stringify({
      '03_资产/prop.png': 'hogi://image/pending_oldstale12345678.png',
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(oiDir, 'oiioii_composition.json'), JSON.stringify({
      nodes: [
        {
          client_id: 'ep1_custom_n1',
          type: 'video',
          title: 'EP1-S01｜开场异动',
          prompt: '8 秒，16:9，1080p。参考 @图片1 旧版提示词（改词后 sameSpec=false）。',
          generation_config: { mcp_method_name: 'generate_video_magi2', model_version: 'magi-2', ratio: '16:9', duration: 8, resolution: '1080p' },
          references: [{ kind: 'media', media_type: 'image', uri: 'hogi://image/real_prop_uploaded_99.png' }],
        },
        {
          client_id: 'ep1_removed_n99',
          type: 'video',
          title: 'EP1-S99｜即将被移除的旧节点',
          prompt: '6 秒，16:9，1080p。参考 @图片1 待移除分段。',
          generation_config: { mcp_method_name: 'generate_video_magi2', model_version: 'magi-2', ratio: '16:9', duration: 6, resolution: '1080p' },
          references: [{ kind: 'media', media_type: 'image', uri: 'hogi://image/real_prop_uploaded_99.png' }],
        },
      ],
      groups: [
        {
          client_id: 'grp_legacy_ep1',
          title: '旧分组',
          members: [{ client_node_id: 'ep1_custom_n1' }, { client_node_id: 'ep1_removed_n99' }],
        },
      ],
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(oiDir, 'oiioii_drafts_result.json'), JSON.stringify({
      workspaceId: 'ws-cl1',
      mapping: [
        {
          seg: 'EP1-S01',
          client_id: 'ep1_custom_n1',
          ep: 'EP01',
          status: 'empty',
          duration: 8,
          resolution: '1080p',
          refUris: ['hogi://image/real_prop_uploaded_99.png'],
          refLocalPaths: ['03_资产/prop.png'],
        },
        {
          seg: 'EP1-S99',
          client_id: 'ep1_removed_n99',
          ep: 'EP01',
          status: 'empty',
          duration: 6,
          resolution: '1080p',
          refUris: ['hogi://image/real_prop_uploaded_99.png'],
          refLocalPaths: ['03_资产/prop.png'],
        },
      ],
    }, null, 2), 'utf8');

    let ep1Id;
    运行项目(tmpRoot, 'PJCL1', true, ctx => {
      ep1Id = 登记(ctx, { 类型: 'EP', 标题: '第1集闭环', 幂等键: 'cl1-ep01' }).资产编号;
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJCL1',
          asset_id: ep1Id,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: canvasRel,
            oiioii_dir: 'OiiOii_EP01',
            shots: [
              {
                seg: 'EP1-S01',
                title: '开场异动',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 展示冰面裂纹。',
                refs: [{ mediaType: 'image', rel: '03_资产/prop.png' }],
              },
              {
                seg: 'EP1-FIGHT-24S',
                title: '雪林猎杀',
                duration: 24,
                resolution: '720p',
                prompt: '24 秒，16:9，720p。参考 @图片1 主角反击雪林异兽。',
                refs: [{ mediaType: 'image', rel: '03_资产/hero.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.0.0', 依据: '闭环测试1.0.0' });

      // 验证 --纯Toonflow 与默认 enableOiiOii=true 冲突护栏
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: ep1Id, 内存画布: complexCanvas, 纯Toonflow: true }),
        /--纯Toonflow 与项目配置\/同步规则\.json 冲突/u,
      );

      // 正常派生（原地保留复杂画布 + 真实 refUris + groups 去重）
      const d1 = 派生采用分集产物(ctx, { 资产: ep1Id, 内存画布: complexCanvas });
      assert.equal(d1.状态, 'ready');
    });

    const afterCanvas1 = JSON.parse(fs.readFileSync(canvasAbs, 'utf8'));
    assert.ok(afterCanvas1.nodes.some(n => n.id === 'txt-brief-01' && n.type === 'remote-textNode'), '复杂画布文本说明节点必须原地保留');
    assert.ok(afterCanvas1.nodes.some(n => n.id === 'imggen-hero-01' && n.type === 'remote-imageGenerationNode'), '复杂画布生图节点必须原地保留');
    assert.ok(afterCanvas1.edges.some(e => e.id === 'e-txt-imggen'), '非视频节点间的原有连线必须保留');
    const vg1 = afterCanvas1.nodes.find(n => n.type === 'remote-videoGenerationNode');
    assert.equal(vg1.id, 'uuid-vg-fight', '原有 VG 节点 UUID 必须原地保留');
    assert.equal(vg1.data.mode, 'universal', '原有 VG 节点 mode 必须保留');
    assert.equal(vg1.data.label, '② 再点出片｜EP1-FIGHT-24S 雪林猎杀', '带步骤前缀的既有 VG 标签应保留');
    assert.ok(vg1.data.promptModel, '提示词未变时应保留 promptModel');
    assert.equal(afterCanvas1.nodes.filter(n => /^ref-\d+$/u.test(n.id)).length, 0, '已有生图输出节点应被直接复用而不重复新建 ref-1');

    const afterComp = JSON.parse(fs.readFileSync(path.join(oiDir, 'oiioii_composition.json'), 'utf8'));
    const afterCache = JSON.parse(fs.readFileSync(path.join(oiDir, 'oiioii_upload_cache.json'), 'utf8'));
    assert.equal(afterCache['03_资产/prop.png'], 'hogi://image/real_prop_uploaded_99.png', '真实 refUri 应回填并取代 pending_ 占位符');
    assert.equal(afterComp.nodes[0].references[0].uri, 'hogi://image/real_prop_uploaded_99.png', '派生不得把真实 refUri 退化为 pending_');
    assert.equal(afterComp.groups.length, 1, '旧空组应被清理，避免同一节点重复出现在多个 group');
    assert.equal(afterComp.groups[0].client_id, 'grp_ep01');

    // 验证换参考图不改字（prompt 相同但 refs 变动）+ 清理旧节点残留 allowShortInToonflow / targetChannel 脏字段
    afterCanvas1.nodes.find(n => n.id === 'uuid-vg-fight').data.allowShortInToonflow = true;
    afterCanvas1.nodes.find(n => n.id === 'uuid-vg-fight').data.targetChannel = 'toonflow';
    fs.writeFileSync(canvasAbs, JSON.stringify(afterCanvas1, null, 2), 'utf8');
    运行项目(tmpRoot, 'PJCL1', true, ctx => {
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.0.1',
        资产正文对象: {
          project_id: 'PJCL1',
          asset_id: ep1Id,
          version: '1.0.1',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: canvasRel,
            oiioii_dir: 'OiiOii_EP01',
            shots: [
              {
                seg: 'EP1-S01',
                title: '开场异动',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 展示冰面裂纹。',
                refs: [{ mediaType: 'image', rel: '03_资产/prop.png' }],
              },
              {
                seg: 'EP1-FIGHT-24S',
                title: '雪林猎杀',
                duration: 24,
                resolution: '720p',
                // 提示词文字不变，但参考图从 hero.png 换成 prop.png
                prompt: '24 秒，16:9，720p。参考 @图片1 主角反击雪林异兽。',
                refs: [{ mediaType: 'image', rel: '03_资产/prop.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.0.1', 基于版本: '1.0.0', 依据: '换图不改字与脏字段清理测试' });
      派生采用分集产物(ctx, { 资产: ep1Id, 内存画布: afterCanvas1 });
    });
    const afterCanvasRefSwap = JSON.parse(fs.readFileSync(canvasAbs, 'utf8'));
    const vgRefSwap = afterCanvasRefSwap.nodes.find(n => n.id === 'uuid-vg-fight');
    assert.equal(vgRefSwap.data.promptModel, undefined, '参考图变化但提示词不变时，旧 promptModel 芯片必须清理');
    assert.equal(vgRefSwap.data.allowShortInToonflow, undefined, '旧节点残留的 allowShortInToonflow 脏字段必须清理');
    assert.equal(vgRefSwap.data.targetChannel, undefined, '旧节点残留的 targetChannel 脏字段必须清理');

    // 验证当提示词变动时：旧 promptModel 被清掉，同时前缀已出片 VG 会被正确识别并拦截
    运行项目(tmpRoot, 'PJCL1', true, ctx => {
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.1.0',
        资产正文对象: {
          project_id: 'PJCL1',
          asset_id: ep1Id,
          version: '1.1.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: canvasRel,
            oiioii_dir: 'OiiOii_EP01',
            shots: [
              {
                seg: 'EP1-S01',
                title: '开场异动',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 展示冰面裂纹与新镜头。',
                refs: [{ mediaType: 'image', rel: '03_资产/prop.png' }],
              },
              {
                seg: 'EP1-FIGHT-24S',
                title: '雪林猎杀',
                duration: 24,
                resolution: '720p',
                prompt: '24 秒，16:9，720p。参考 @图片1 主角二次突刺黑牙猪。',
                refs: [{ mediaType: 'image', rel: '03_资产/hero.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.1.0', 基于版本: '1.0.1', 依据: '改提示词测试' });
      派生采用分集产物(ctx, { 资产: ep1Id, 内存画布: afterCanvasRefSwap });
    });
    const afterCanvas2 = JSON.parse(fs.readFileSync(canvasAbs, 'utf8'));
    const vg2 = afterCanvas2.nodes.find(n => n.id === 'uuid-vg-fight');
    assert.equal(vg2.data.promptModel, undefined, '提示词变更后陈旧 promptModel 必须清理');
    assert.equal(vg2.data.mode, 'universal', '提示词变更后 mode 仍应保留');

    // 把前缀 VG 标记为已出片，再改提示词必须能通过 extractVgSegToken 识别并拦截覆盖
    afterCanvas2.nodes.find(n => n.id === 'uuid-vg-fight').data.outputs = { video: { value: { url: '02_回片/fight_ok.mp4' } } };
    fs.writeFileSync(canvasAbs, JSON.stringify(afterCanvas2, null, 2), 'utf8');
    运行项目(tmpRoot, 'PJCL1', true, ctx => {
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.2.0',
        资产正文对象: {
          project_id: 'PJCL1',
          asset_id: ep1Id,
          version: '1.2.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: canvasRel,
            oiioii_dir: 'OiiOii_EP01',
            shots: [
              {
                seg: 'EP1-FIGHT-24S',
                title: '雪林猎杀',
                duration: 24,
                resolution: '720p',
                prompt: '24 秒，16:9，720p。参考 @图片1 第三版改动。',
                refs: [{ mediaType: 'image', rel: '03_资产/hero.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.2.0', 基于版本: '1.1.0', 依据: '验证前缀已出片保护' });
      assert.throws(
        () => 派生采用分集产物(ctx, { 资产: ep1Id, 内存画布: afterCanvas2 }),
        /分段 EP1-FIGHT-24S 已出片/u,
      );
      // 回滚采用到 1.1.0 以便继续测试 sync 边界
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.1.0', 基于版本: '1.2.0', 允许回退: true, 依据: '恢复1.1.0继续验边界' });
    });

    // 3. --集 边界真正测试 epNum === null 的无集号孤立项偷跑（放在无集号画布与无集号 OiiOii 目录中，Toonflow + OiiOii 双侧均须拦截）
    fs.writeFileSync(path.join(ws, '98 制作｜未分集测试.json'), JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'r-rogue', type: 'remote-imageNode', data: { outputs: { image: { value: { url: '03_资产/hero.png' } } } } },
        {
          id: 'vg-rogue-unscoped',
          type: 'remote-videoGenerationNode',
          position: { x: 900, y: 0 },
          data: {
            label: 'ROGUE-SHOT-99｜偷跑无集号镜',
            duration: 22,
            resolution: '720p',
            model: '["newApiVideo","seedance2.5-301010-face"]',
            prompt: '22 秒，16:9，720p。参考 {{ref 1}} 无集号偷跑。',
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['r-rogue', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e-img-rogue', source: 'r-rogue', target: 'vg-rogue-unscoped', sourceHandle: 'image', targetHandle: 'in' }],
    }, null, 2), 'utf8');
    const unscopedOiDir = path.join(ws, 'OiiOii短段手点入口');
    fs.mkdirSync(unscopedOiDir, { recursive: true });
    fs.writeFileSync(path.join(unscopedOiDir, 'oiioii_composition.json'), JSON.stringify({
      nodes: [{
        client_id: 'rogue_n99',
        type: 'video',
        title: 'ROGUE-OI-99｜无集号短镜',
        prompt: '6 秒，16:9，1080p。参考 @图片1 无集号短镜。',
        generation_config: { mcp_method_name: 'generate_video_magi2', model_version: 'magi-2', ratio: '16:9', duration: 6, resolution: '1080p' },
        references: [{ kind: 'media', media_type: 'image', uri: 'hogi://image/real_prop_uploaded_99.png' }],
      }],
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(unscopedOiDir, 'oiioii_drafts_result.json'), JSON.stringify({
      workspaceId: 'ws-rogue',
      mapping: [{
        seg: 'ROGUE-OI-99',
        client_id: 'rogue_n99',
        status: 'empty',
        duration: 6,
        resolution: '1080p',
        refUris: ['hogi://image/real_prop_uploaded_99.png'],
        refLocalPaths: ['03_资产/prop.png'],
      }],
    }, null, 2), 'utf8');
    const rogueSync = await 运行项目(tmpRoot, 'PJCL1', false, ctx => 同步检查(ctx, { offline: true, 集: 'EP01' }));
    assert.equal(rogueSync.允许手点, false);
    assert.ok(rogueSync.错误.some(e => e.includes('ROGUE-SHOT-99')), `Toonflow 无集号偷跑 (epNum=null) 应被 --集 拦截: ${rogueSync.错误.join('\n')}`);
    assert.ok(rogueSync.错误.some(e => e.includes('ROGUE-OI-99')), `OiiOii 无集号偷跑 (epNum=null) 应被 --集 拦截: ${rogueSync.错误.join('\n')}`);

    // 4. verifyAllSync 在线模式硬阻断 pending_ 占位 URI，离线模式放行；runBuildPipeline 不把 pending_ 当已上传
    const oiStubDir = path.join(tmpRoot, 'oi_placeholder_check');
    fs.mkdirSync(path.join(oiStubDir, 'OiiOii_T'), { recursive: true });
    fs.mkdirSync(path.join(oiStubDir, '03_资产'), { recursive: true });
    fs.writeFileSync(path.join(oiStubDir, '03_资产', 'a.png'), makeMinimalPng());
    const stubComp = {
      nodes: [{
        client_id: 'n1',
        type: 'video',
        title: 'EP1-S01｜测试',
        prompt: '8 秒，16:9，1080p。参考 @图片1 测试画面。',
        generation_config: { mcp_method_name: 'generate_video_magi2', model_version: 'magi-2', ratio: '16:9', duration: 8, resolution: '1080p' },
        references: [{ kind: 'media', media_type: 'image', uri: 'hogi://image/pending_deadbeef12345678.png' }],
      }],
    };
    const stubDr = {
      workspaceId: 'ws-live-test',
      mapping: [{
        seg: 'EP1-S01',
        client_id: 'n1',
        ep: 'EP01',
        status: 'empty',
        duration: 8,
        resolution: '1080p',
        oiioiiAssetId: 'remote-node-1',
        refUris: ['hogi://image/pending_deadbeef12345678.png'],
        refLocalPaths: ['03_资产/a.png'],
      }],
    };
    fs.writeFileSync(path.join(oiStubDir, 'OiiOii_T', 'oiioii_composition.json'), JSON.stringify(stubComp, null, 2), 'utf8');
    fs.writeFileSync(path.join(oiStubDir, 'OiiOii_T', 'oiioii_drafts_result.json'), JSON.stringify(stubDr, null, 2), 'utf8');
    fs.writeFileSync(path.join(oiStubDir, 'OiiOii_T', 'oiioii_upload_cache.json'), JSON.stringify({
      '03_资产/a.png': 'hogi://image/pending_deadbeef12345678.png',
    }, null, 2), 'utf8');

    const livePlaceholderReport = checkOiioiiManifestAndRemote({
      composition: stubComp,
      draftsResult: stubDr,
      toonsDir: oiStubDir,
      offline: false,
      liveAssets: [{
        asset_id: 'remote-node-1',
        status: 'empty',
        metadata: {
          prompt: stubComp.nodes[0].prompt,
          duration: 8,
          resolution: '1080p',
          model_version: 'magi-2',
          references: stubComp.nodes[0].references,
        },
      }],
    });
    assert.equal(livePlaceholderReport.ok, false, '在线模式遇到 pending_ 占位 URI 必须硬阻断');
    assert.ok(
      livePlaceholderReport.errors.some(e => e.includes('占位 URI') && e.includes('pending_')),
      `应明确指出占位 URI 阻断原因: ${livePlaceholderReport.errors.join('\n')}`,
    );

    const offlinePlaceholderReport = checkOiioiiManifestAndRemote({
      composition: stubComp,
      draftsResult: stubDr,
      toonsDir: oiStubDir,
      offline: true,
    });
    assert.equal(offlinePlaceholderReport.ok, true, `离线模式应允许未上传前的 pending_ 占位 URI: ${offlinePlaceholderReport.errors.join('\n')}`);

    const uploadedFiles = [];
    fs.writeFileSync(path.join(oiStubDir, '01 制作｜EP1.json'), JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        {
          id: 'r1',
          type: 'remote-imageNode',
          data: { outputs: { image: { value: { url: '03_资产/a.png' } } } },
        },
        {
          id: 'v1',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'EP1-S01｜测试',
            duration: 8,
            resolution: '1080p',
            prompt: '8 秒，16:9，1080p。参考 {{ref 1}} 测试画面。',
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['r1', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e1', source: 'r1', target: 'v1', sourceHandle: 'image', targetHandle: 'in' }],
    }, null, 2), 'utf8');
    runBuildPipeline({
      toonsDir: oiStubDir,
      files: [{ ep: 'EP01', file: '01 制作｜EP1.json' }],
      cachePath: path.join(oiStubDir, 'OiiOii_T', 'oiioii_upload_cache.json'),
      resultPath: path.join(oiStubDir, 'OiiOii_T', 'oiioii_drafts_result.json'),
      compositionPath: path.join(oiStubDir, 'OiiOii_T', 'oiioii_composition.json'),
      targetWsName: 'TestWS',
      search: 'TestWS',
      idempotencyKey: 'cl1-idem-key',
      dryRun: false,
      oiioii: (args) => {
        if (args[0] === 'points') return { ok: true, data: { points: 1000 } };
        if (args[0] === 'workspaces' && args[1] === 'list') return { ok: true, data: { workspaces: [] } };
        if (args[0] === 'workspace' && args[1] === 'create') return { ok: true, data: { workspace_id: 'ws-fresh-1' } };
        if (args[0] === 'upload' && args[1] === 'resource') {
          uploadedFiles.push(path.basename(args[2]));
          return { ok: true, data: { file_uri: 'hogi://image/real_fresh_upload_001.png' } };
        }
        if (args[0] === 'workspace' && args[1] === 'canvas' && args[2] === 'create') {
          return { ok: true, data: { nodes: [{ client_id: 'ep1_n1', asset_id: 'remote-node-1' }] } };
        }
        if (args[0] === 'workspace' && args[1] === 'open') return { ok: true, data: { url: 'https://oiioii.example/ws-fresh-1' } };
        if (args[0] === 'workspace' && args[1] === 'assets') return { ok: true, data: { assets: [] } };
        return { ok: true, data: {} };
      },
    });
    assert.deepEqual(uploadedFiles, ['a.png'], 'runBuildPipeline 遇到 pending_ 占位缓存必须触发真实上传');
    const updatedUploadCache = JSON.parse(fs.readFileSync(path.join(oiStubDir, 'OiiOii_T', 'oiioii_upload_cache.json'), 'utf8'));
    assert.equal(updatedUploadCache['03_资产/a.png'], 'hogi://image/real_fresh_upload_001.png');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('2026-12-08 闭环审查回归②：已采用EP双端合检与禁用OiiOii零误报、独立SHOT前集末态校验、原子落盘目录防护、盲审在途硬拦截与后期采用清单兼容', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-closed-loop-2-'));
  try {
    // 1. isOiioiiPendingEntry 不把在途 running 任务误判为待生成；commitFileBatchAtomically 拦截目录目标
    assert.equal(isOiioiiPendingEntry({ status: 'running' }), false);
    assert.equal(isOiioiiPendingEntry({ status: 'queued' }), false);
    assert.equal(isOiioiiPendingEntry({ status: 'empty' }), true);
    const dirTarget = path.join(tmpRoot, 'existing_dir');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.throws(
      () => commitFileBatchAtomically([{ targetPath: dirTarget, content: 'oops' }]),
      /目标路径是目录而非文件/u,
    );

    // 2. enableOiiOii=false 时导演体检不再误报 [短镜占长段通道预警]
    const shortRiskPureTf = analyzeShotDirectingRisks(
      {
        seg: 'EP1-S01',
        channel: 'toonflow_seedance25',
        modelLabel: 'Toonflow Seedance 2.5',
        duration: 8,
        resolution: '720p',
        prompt: '8 秒，16:9，720p。中景固定机位，角色收紧衣领推开木门。Locked-off tripod shot, no cuts.',
        refs: [],
      },
      { syncPolicy: { enableOiiOii: false } },
    );
    assert.equal(
      shortRiskPureTf.warnings.some(w => w.includes('短镜占长段通道预警')),
      false,
      `enableOiiOii=false 时不应报短镜占长段通道预警: ${shortRiskPureTf.warnings.join('\n')}`,
    );

    // 3. 质检 分镜工程 --资产 <EP编号>：合并核验 OiiOii + Toonflow 双端全集并自动读取 EP 绑定剧本达到 100% 台词覆盖
    初始化(tmpRoot, { 项目: 'PJCL2', 名称: '双端合检回归剧' });
    const proj2 = path.join(tmpRoot, '项目', 'PJCL2');
    const ws2 = path.join(proj2, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(ws2, '03_资产'), { recursive: true });
    fs.mkdirSync(path.join(proj2, '制作资料', '剧本', '第1集'), { recursive: true });
    fs.writeFileSync(path.join(ws2, '03_资产', 'scene.png'), makeMinimalPng());
    const scriptRel = '制作资料/剧本/第1集/第1集_合检剧本_1.0.0.md';
    const scriptContent = [
      '# 第 1 集《冰河初遇》',
      '',
      '## 场 1｜雪林冰河·日',
      '',
      '林辰蹲在冰窟旁检查绳结。',
      '**林辰**〔画内开口〕：「冰面快裂了，先把鱼笼拉上来！」',
      '**苏岚**〔画内开口〕：「撑住，我从东坡绕过去接应你！」',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(proj2, scriptRel), scriptContent, 'utf8');

    运行项目(tmpRoot, 'PJCL2', true, ctx => {
      const ep1Id = 登记(ctx, { 类型: 'EP', 标题: '第1集双端合检', 幂等键: 'cl2-ep01' }).资产编号;
      保存(ctx, {
        资产编号: ep1Id,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJCL2',
          asset_id: ep1Id,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            script: { path: scriptRel },
            shots: [
              {
                seg: 'EP1-S01',
                title: '拉起鱼笼',
                duration: 8,
                resolution: '1080p',
                prompt: '8 秒，16:9，1080p。参考 @图片1 冰河环境。中景平稳推近，0–8s 林辰拽紧草绳，[画内开口]：“冰面快裂了，先把鱼笼拉上来！” One continuous camera move, no cuts.',
                refs: [{ mediaType: 'image', rel: '03_资产/scene.png' }],
              },
              {
                seg: 'EP1-S02',
                title: '东坡接应',
                duration: 22,
                resolution: '720p',
                prompt: '22 秒，16:9，720p。参考 @图片1 冰河雪坡。全景横移跟拍，0–10s 苏岚提绳跃过雪沟，10–22s 滑步稳身，[画内开口]：“撑住，我从东坡绕过去接应你！”',
                refs: [{ mediaType: 'image', rel: '03_资产/scene.png' }],
              },
            ],
          },
        },
      });
      采用版本(ctx, { 资产编号: ep1Id, 版本号: '1.0.0', 依据: '双端合检采用' });

      const auditRes = 检查分镜工程(ctx, { 资产: ep1Id });
      assert.equal(auditRes.状态, 'passed', `双端合检应直接通过: ${auditRes.错误.join('\n')}`);
      assert.equal(auditRes.来源类型, 'adopted_ep');
      assert.equal(auditRes.统计.总镜数, 2);
      assert.equal(auditRes.统计.通道分布.Magi2短镜, 1);
      assert.equal(auditRes.统计.通道分布.Seedance长段或其他, 1);
      assert.equal(auditRes.剧本对账.coveragePct, 100, '双端合检应自动对账剧本并覆盖 100% 台词');
      // --资产 与 --仅待生成 组合应明确报错，不静默忽略
      assert.throws(
        () => 检查分镜工程(ctx, { 资产: ep1Id, 仅待生成: true }),
        /--仅待生成 仅适用于 --来源/u,
      );
      // 验证 Magi-2 显式声明却误填 720p 时，--资产 合检能抓出 [分辨率违例] P0
      const badMagiEpId = 登记(ctx, { 类型: 'EP', 标题: '第1集Magi错配', 幂等键: 'cl2-badmagi' }).资产编号;
      保存(ctx, {
        资产编号: badMagiEpId,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJCL2',
          asset_id: badMagiEpId,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            script: { path: scriptRel },
            shots: [{
              seg: 'EP1-BADMAGI',
              title: '错配分辨率',
              duration: 8,
              resolution: '720p',
              model: 'magi-2',
              prompt: '8 秒，16:9，720p。参考 @图片1 冰河环境。中景固定机位。Locked-off tripod shot, no cuts.',
              refs: [{ mediaType: 'image', rel: '03_资产/scene.png' }],
            }],
          },
        },
      });
      采用版本(ctx, { 资产编号: badMagiEpId, 版本号: '1.0.0', 依据: '测试Magi-2 720p拦截' });
      const badMagiAudit = 检查分镜工程(ctx, { 资产: badMagiEpId });
      assert.equal(badMagiAudit.状态, 'blocked');
      assert.ok(
        badMagiAudit.错误.some(e => e.includes('[分辨率违例]') && e.includes('Magi-2')),
        `Magi-2 误配 720p 必须触发 P0 分辨率违例: ${badMagiAudit.错误.join('\n')}`,
      );
    });

    // 4. 非首集独立 SHOT（seg 不带 EP 前缀，仅靠 data.episode='EP02'）未绑定前集末态 STATE 必须被 sync --check 阻断
    初始化(tmpRoot, { 项目: 'PJCL3', 名称: '独立SHOT前集校验' });
    const proj3 = path.join(tmpRoot, '项目', 'PJCL3');
    const ws3 = path.join(proj3, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(ws3, '03_资产'), { recursive: true });
    fs.writeFileSync(path.join(ws3, '03_资产', 'bg.png'), makeMinimalPng());
    fs.writeFileSync(path.join(ws3, '12 制作｜正剧第2集.json'), JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'r1', type: 'remote-imageNode', data: { outputs: { image: { value: { url: '03_资产/bg.png' } } } } },
        {
          id: 'vg1',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'SOLO-01｜独立镜头',
            duration: 22,
            resolution: '720p',
            model: '["newApiVideo","seedance2.5-301010-face"]',
            prompt: '22 秒，16:9，720p。参考 {{ref 1}} 独立镜头。',
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['r1', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e1', source: 'r1', target: 'vg1', sourceHandle: 'image', targetHandle: 'in' }],
    }, null, 2), 'utf8');
    运行项目(tmpRoot, 'PJCL3', true, ctx => {
      const shId = 登记(ctx, { 类型: 'SHOT', 标题: '独立镜头无集号标题', 幂等键: 'cl3-sh1' }).资产编号;
      保存(ctx, {
        资产编号: shId,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'PJCL3',
          asset_id: shId,
          version: '1.0.0',
          type: 'SHOT',
          refs: [],
          data: {
            episode: 'EP02',
            seg: 'SOLO-01',
            duration: 22,
            resolution: '720p',
            prompt: '22 秒，16:9，720p。参考 @图片1 独立镜头。',
            refs: [{ mediaType: 'image', rel: '03_资产/bg.png' }],
          },
        },
      });
      采用版本(ctx, { 资产编号: shId, 版本号: '1.0.0', 依据: '测试非首集独立SHOT' });
    });
    const soloSync = await 运行项目(tmpRoot, 'PJCL3', false, ctx => 同步检查(ctx, { offline: true }));
    assert.equal(soloSync.允许手点, false);
    assert.ok(
      soloSync.错误.some(e => e.includes('非首集独立镜头') && e.includes('EP02') && e.includes('STATE')),
      `非首集独立 SHOT 缺少 STATE 绑定必须被阻断: ${soloSync.错误.join('\n')}`,
    );

    // 5. 盲审 回填分镜：对 Toonflow 在途 running 节点即使传 --允许改已出片 也强制硬拦截
    const inflightCanvasRel = '生产过程/制作准备/Toonflow工作区/11 制作｜在途测试.json';
    const inflightCanvasAbs = path.join(proj2, inflightCanvasRel);
    fs.writeFileSync(inflightCanvasAbs, JSON.stringify({
      toonflowCanvas: true,
      nodes: [{
        id: 'vg-running-1',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP1-RUN01｜在途节点',
          duration: 22,
          resolution: '720p',
          prompt: '22 秒，16:9，720p。中景固定机位，角色转身看雪坡。',
          mediaTask: { state: 'running' },
          outputs: {},
        },
      }],
      edges: [],
    }, null, 2), 'utf8');
    const receiptRel = '生产过程/制作准备/inflight_receipt.md';
    fs.writeFileSync(path.join(proj2, receiptRel), [
      '<<<SHOT_PATCH seg="EP1-RUN01" action="replace">>>',
      '22 秒，16:9，720p。中景固定机位，角色俯身拾起木棍。',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const inflightPatchRes = 回填分镜Patch(
      { id: 'PJCL2', dir: proj2 },
      { 目标: inflightCanvasRel, 回执: receiptRel, 允许改已出片: true },
    );
    assert.equal(inflightPatchRes.状态, 'blocked');
    assert.ok(
      inflightPatchRes.错误.some(e => e.includes('在途生成保护拦截') && e.includes('running')),
      `Toonflow 在途 running 节点必须硬拦截: ${inflightPatchRes.错误.join('\n')}`,
    );

    // 6. 后期 起稿：采用清单支持 OiiOii 字段 adoptedLocalFile / downloadedLocalFile
    const bins = resolveMediaBinaries();
    const audioDir = path.join(proj2, '生产过程', '制作准备', 'audio_pick');
    const clipDir = path.join(proj2, '生产过程', '制作准备', 'clips_pick');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(clipDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'EP1-S01_voice.wav'), makeMinimalWav(1));
    for (const fname of ['EP1-S01_takeA.mp4', 'EP1-S01_takeB.mp4']) {
      execFileSync(bins.ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=navy:s=640x360:r=24:d=1.5',
        '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1.5',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-ar', '48000', '-ac', '2', '-c:a', 'aac',
        path.join(clipDir, fname),
      ], { env: bins.env });
    }
    const adoptedManifestRel = '生产过程/制作准备/oiioii_drafts_pick.json';
    fs.writeFileSync(path.join(proj2, adoptedManifestRel), JSON.stringify({
      mapping: [{
        seg: 'EP1-S01',
        status: 'generated_adopted',
        adoptedLocalFile: '生产过程/制作准备/clips_pick/EP1-S01_takeB.mp4',
      }],
    }, null, 2), 'utf8');
    const draftRes = await 起稿时间线(
      { id: 'PJCL2', dir: proj2 },
      {
        工程: '交付/OpenFilm工程/EP1_pick_test',
        音频目录: '生产过程/制作准备/audio_pick',
        底片目录: '生产过程/制作准备/clips_pick',
        采用清单: adoptedManifestRel,
      },
    );
    const draftedTimelinePath = path.isAbsolute(draftRes.时间线文件) ? draftRes.时间线文件 : path.join(proj2, draftRes.时间线文件);
    const draftedTimeline = JSON.parse(fs.readFileSync(draftedTimelinePath, 'utf8'));
    assert.ok(
      String(draftedTimeline.shots[0]?.video?.src || '').endsWith('EP1-S01_takeB.mp4'),
      `采用清单中的 adoptedLocalFile 应选中 takeB，实际: ${draftedTimeline.shots[0]?.video?.src}`,
    );
    // 验证对象字典形式的采用清单同样拦截 status=generated_rejected 条目（不得误选被驳回候选）
    const rejectedDictManifestRel = '生产过程/制作准备/oiioii_dict_rejected.json';
    fs.writeFileSync(path.join(proj2, rejectedDictManifestRel), JSON.stringify({
      'EP1-S01': {
        status: 'generated_rejected',
        adoptedLocalFile: '生产过程/制作准备/clips_pick/EP1-S01_takeA.mp4',
      },
    }, null, 2), 'utf8');
    assert.throws(
      () => 起稿时间线(
        { id: 'PJCL2', dir: proj2 },
        {
          工程: '交付/OpenFilm工程/EP1_pick_reject_test',
          音频目录: '生产过程/制作准备/audio_pick',
          底片目录: '生产过程/制作准备/clips_pick',
          采用清单: rejectedDictManifestRel,
        },
      ),
      /起稿阻断.*采用清单/u,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
