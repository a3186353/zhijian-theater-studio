import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { classifyMediaRisk, MEDIA_AUDIT_OPENING, parseMediaAuditReply, 解析看片回执 } from '../源码/看片初筛打包与解析.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(HERE, '../..');
const CLI_PATH = path.join(STUDIO_ROOT, '工作室', '入口', '工作室.mjs');

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/u);
  assert.ok(m, '缺少 YAML frontmatter');
  const out = {};
  for (const line of m[1].split(/\r?\n/u)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/u);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/gu, '');
  }
  return out;
}

test('全部 5 份网页端 SKILL.md 符合官方 name 与 description <= 1024 字符规范', () => {
  const expectedSkills = [
    '漫剧剧本审校助手_SKILL.md',
    '漫剧分镜质检助手_SKILL.md',
    '漫剧成片初筛助手_SKILL.md',
    '原著宏观拆书助手_SKILL.md',
    '竞品逆向拉片助手_SKILL.md',
  ];
  for (const fileName of expectedSkills) {
    const abs = path.join(STUDIO_ROOT, 'docs', fileName);
    assert.ok(fs.existsSync(abs), `缺少网页端 Skill 文件: docs/${fileName}`);
    const raw = fs.readFileSync(abs, 'utf8');
    const fm = parseFrontmatter(raw);
    assert.ok(fm.name && fm.name.length > 0, `${fileName} 缺少 name`);
    assert.ok(fm.description && fm.description.length > 0, `${fileName} 缺少 description`);
    assert.ok(
      fm.description.length <= 1024,
      `${fileName} 的 description 长度 (${fm.description.length}) 超出 Google 官方 1,024 字符硬上限`,
    );
  }
});

test('classifyMediaRisk 高误报预筛与客观中性开场白校验（去防御性免责话术）', () => {
  assert.equal(MEDIA_AUDIT_OPENING.includes('虚构科幻动画'), false, '开场白不得包含防御性“虚构科幻动画”免责字眼');
  const fireTube = classifyMediaRisk('EP4-EM02.mp4', '用木夹将红炭余烬塞入竹筒保存火种');
  assert.equal(fireTube.highRisk, true);
  assert.ok(fireTube.matchedTags.includes('fire_ember'));
  assert.ok(fireTube.matchedTags.includes('tube_loading'));

  const blade = classifyMediaRisk('EP5-SEG03.mp4', '近景冷兵器匕首劈砍与烟雾炸裂');
  assert.equal(blade.highRisk, true);
  assert.ok(blade.matchedTags.includes('blade_weapon'));
  assert.ok(blade.matchedTags.includes('smoke_blast'));

  const normal = classifyMediaRisk('EP4-SEG01.mp4', '主角在客厅递过热汤与家人平淡对话');
  assert.equal(normal.highRisk, false);
  assert.equal(normal.matchedTags.length, 0);
});

test('parseMediaAuditReply 与 解析看片回执：严格校验六档分流并输出返修交接单', () => {
  const sampleReply = [
    '初筛完成：共 4 条片段，3 条可 0 积分消化，1 条需重抽。',
    '',
    '<<<MEDIA_AUDIT_JSON>>>',
    '{',
    '  "verdict": "REVISE",',
    '  "summary": "S02 换脸且越轴须重抽，其余 3 条可通过裁切或剪辑追回。",',
    '  "items": [',
    '    { "clip_id": "S01.mp4", "tier": "1_keep", "summary": "连戏与口型自然", "action": "直接入剪" },',
    '    { "clip_id": "S02.mp4", "tier": "5_must_reroll", "summary": "人物换脸且越轴", "root_cause": "ref_dirty", "action": "清理参考图后补拍" },',
    '    { "clip_id": "S03.mp4", "tier": "2_trim", "summary": "前0.5s僵立", "in_sec": 0.5, "out_sec": 4.2, "action": "FFmpeg裁切" },',
    '    { "clip_id": "S04.mp4", "tier": "6_edit_recover", "summary": "原片可用但粗剪漏烧字幕", "action": "timeline.json补字幕" }',
    '  ]',
    '}',
    '<<<END_MEDIA_AUDIT_JSON>>>',
  ].join('\n');

  const parsed = parseMediaAuditReply(sampleReply);
  assert.equal(parsed.verdict, 'REVISE');
  assert.equal(parsed.items.length, 4);
  assert.equal(parsed.items[2].in_sec, 0.5);
  assert.equal(parsed.items[2].out_sec, 4.2);

  assert.throws(
    () => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"REVISE","items":[{"clip_id":"a.mp4","tier":"bad_tier"}]}<<<END_MEDIA_AUDIT_JSON>>>'),
    /未知分流档位/,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-media-audit-parse-'));
  try {
    const receiptAbs = path.join(tmpDir, 'receipt.md');
    const outAbs = path.join(tmpDir, 'handover.md');
    fs.writeFileSync(receiptAbs, sampleReply, 'utf8');
    const res = 解析看片回执({ id: 'TEST01', dir: tmpDir }, { 回执: receiptAbs, 输出: outAbs });
    assert.equal(res.全局结论, 'REVISE');
    assert.equal(res.总条数, 4);
    assert.equal(res.零积分消化数, 3);
    assert.equal(res.需拍板或重抽数, 1);
    assert.ok(fs.existsSync(outAbs));
    const md = fs.readFileSync(outAbs, 'utf8');
    assert.match(md, /0 积分消化 3 条/);
    assert.match(md, /可用窗口: 0\.5s–4\.2s/);
    assert.match(md, /根因: `ref_dirty`/);

    // 遇阻跳过回执（manual_check_safety_blocked）下游解析闭环校验
    const skipReceiptAbs = path.join(tmpDir, 'skip_receipt.md');
    const skipOutAbs = path.join(tmpDir, 'skip_handover.md');
    fs.writeFileSync(
      skipReceiptAbs,
      [
        '# 遇阻跳过回执（manual_check_safety_blocked）',
        '',
        '```json',
        JSON.stringify({
          status: 'manual_check_safety_blocked',
          clip_id: 'EP4-EM02.mp4,EP4-EM03.mp4',
          code: 'WEB_SAFETY_REFUSAL',
          reason: '内容安全策略拒答',
          blockedLogPath: '工作室/缓存/运行日志/红队网页桥/安全拦截跳过日志.jsonl',
          lastReply: '我无法提供这方面的帮助。',
        }, null, 2),
        '```',
      ].join('\n'),
      'utf8',
    );
    const skipRes = 解析看片回执({ id: 'TEST01', dir: tmpDir }, { 回执: skipReceiptAbs, 输出: skipOutAbs });
    assert.equal(skipRes.状态, 'ok');
    assert.equal(skipRes.全局结论, 'MANUAL_CHECK_SAFETY_BLOCKED');
    assert.equal(skipRes.遇阻跳过数, 2);
    const skipMd = fs.readFileSync(skipOutAbs, 'utf8');
    assert.match(skipMd, /网页端安全拦截跳过，转本地多模态初筛（2）/);
    assert.match(skipMd, /EP4-EM02\.mp4/);
    assert.match(skipMd, /EP4-EM03\.mp4/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('端到端 CLI：导出看片包（ffmpeg 接触表+硬指标+旧件清理）与 编剧 导出设定快照（方案 A 全量/截断过滤）', () => {
  const tmpProjRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-webcoop-'));
  const projId = `PJWEB${process.pid % 1000}`;
  const projDir = path.join(STUDIO_ROOT, '项目', projId);
  try {
    // 1) 初始化一个隔离的临时测试项目（测试结束后立即删除）
    execFileSync(process.execPath, [CLI_PATH, '接入', '初始化', '--项目', projId, '--名称', '网页协同测试剧', '--json'], {
      cwd: STUDIO_ROOT,
      encoding: 'utf8',
    });

    // 2) 准备测试设定文档（含第 1 章与第 30 章未来剧透）并测试 编剧 导出设定快照
    const settingDir = path.join(projDir, '制作资料', '剧情与设定');
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则_1.0.0.md'),
      [
        '# 世界规则',
        '',
        '| 章节 | 规则 |',
        '| --- | --- |',
        '| 第 1 章 | 初始极寒零下三十度 |',
        '| 第 30 章 | 终极火山隐藏关卡开启 |',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'STATE-001_状态_1.0.0.md'),
      [
        '# 集末状态与连续性台账',
        '',
        '| 集数 | 原著章节 | 核心结余 |',
        '| --- | --- | --- |',
        '| EP01 | 第 1 章 | 取得初始寒霜衣与火种 |',
        '| EP08 | 第6—17章 | 区间写法未来进展（必须屏蔽） |',
        '| EP12 | 第 30 章 | 解锁终极熔岩核心（未来剧透） |',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_主线_1.0.0.md'),
      [
        '# 首季主线规划',
        '',
        '| 篇章 | 集数区间 | 原著覆盖 | 核心转折 |',
        '| --- | --- | --- | --- |',
        '| 第一篇 | EP01–04 | Ch1–5 | 初次求生开局立威 |',
        '| 第二篇 | EP14–26 | Ch21–39 | 未来篇章剧透（必须屏蔽） |',
        '| 终章 | EP40 | 第 30 章 | 熔岩深处终极决战（未来剧透） |',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, '角色', '01_主角.md'),
      '# 主角\n- 外观：深灰冲锋衣。\n',
      'utf8',
    );
    const syncReqAbs = path.join(projDir, 'sync_settings_req.json');
    fs.writeFileSync(
      syncReqAbs,
      JSON.stringify({
        条目: [
          { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md', 采用: true, 依据: '初版采用' },
          { 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态_1.0.0.md', 采用: true, 依据: '初版采用' },
          { 类型: 'PLOT', 标题: '主线规划', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PLOT-001_主线_1.0.0.md', 采用: true, 依据: '初版采用' },
        ],
      }, null, 2),
      'utf8',
    );
    execFileSync(
      process.execPath,
      [CLI_PATH, '接入', '同步设定', '--项目', projId, '--请求', 'sync_settings_req.json', '--json'],
      { cwd: STUDIO_ROOT, encoding: 'utf8' },
    );

    const snapAllOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '编剧', '导出设定快照', '--项目', projId, '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(snapAllOut.成功, true);
    const snapAllText = fs.readFileSync(path.join(projDir, snapAllOut.结果.输出文件), 'utf8');
    assert.match(snapAllText, /SSOT 只读边界声明/);
    assert.match(snapAllText, /终极火山隐藏关卡开启/);
    assert.match(snapAllText, /解锁终极熔岩核心（未来剧透）/);
    assert.match(snapAllText, /熔岩深处终极决战（未来剧透）/);

    const snapCh5Out = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '编剧', '导出设定快照', '--项目', projId, '--最大章', '5', '--输出', '生产过程/制作准备/网页端同步/ch5_snapshot.md', '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(snapCh5Out.成功, true);
    const snapCh5Text = fs.readFileSync(path.join(projDir, '生产过程/制作准备/网页端同步/ch5_snapshot.md'), 'utf8');
    assert.match(snapCh5Text, /初始极寒零下三十度/);
    assert.match(snapCh5Text, /取得初始寒霜衣与火种/);
    assert.match(snapCh5Text, /初次求生开局立威/);
    assert.doesNotMatch(snapCh5Text, /终极火山隐藏关卡开启/);
    assert.doesNotMatch(snapCh5Text, /区间写法未来进展/);
    assert.doesNotMatch(snapCh5Text, /解锁终极熔岩核心/);
    assert.doesNotMatch(snapCh5Text, /未来篇章剧透/);
    assert.doesNotMatch(snapCh5Text, /熔岩深处终极决战/);
    assert.doesNotMatch(snapCh5Text, /未提供 `--上集` 参数/);

    // 3) 使用本地 ffmpeg 生成 2 秒合成视频，端到端跑通 盲审 导出看片包 + 解析看片回执
    const bins = resolveMediaBinaries();
    const rawVideoDir = path.join(tmpProjRoot, 'clips');
    fs.mkdirSync(rawVideoDir, { recursive: true });
    const sampleMp4 = path.join(rawVideoDir, 'EP01_SEG01.mp4');
    execFileSync(
      bins.ffmpeg,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        sampleMp4,
      ],
      { env: bins.env, windowsHide: true },
    );

    const sbFile = path.join(tmpProjRoot, 'sb.md');
    fs.writeFileSync(sbFile, '# EP01_SEG01\n主角推门观察风雪，2 秒。', 'utf8');

    const packDir = path.join(projDir, '生产过程', '制作准备', '盲审包', 'test_watch');
    const packOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '盲审', '导出看片包', '--项目', projId, '--视频', rawVideoDir, '--分镜', sbFile, '--包含视频', '--输出', packDir, '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(packOut.成功, true);
    assert.equal(packOut.结果.视频条数, 1);
    assert.ok(packOut.结果.接触表总数 >= 1);
    assert.ok(fs.existsSync(path.join(packDir, '00_看片指令.txt')));
    assert.ok(fs.existsSync(path.join(packDir, '01_分镜对照摘要.md')));
    assert.ok(fs.existsSync(path.join(packDir, '02_本地硬指标体检表.md')));
    const manifest = JSON.parse(fs.readFileSync(path.join(packDir, '03_附件发送清单.json'), 'utf8'));
    assert.equal(manifest.batches.length, 1);
    assert.ok(manifest.batches[0].fileCount <= 10);
    assert.ok(manifest.batches[0].files.some(f => f.endsWith('.jpg')));
    assert.ok(manifest.batches[0].files.some(f => f.endsWith('EP01_SEG01.mp4')));

    const metricsMd = fs.readFileSync(path.join(packDir, '02_本地硬指标体检表.md'), 'utf8');
    assert.match(metricsMd, /EP01_SEG01\.mp4/);
    assert.match(metricsMd, /LUFS/);

    // 4) 重复跑一次导出看片包（不带 --分镜），并加入同名不同后缀文件验证残留清理与同名防撞
    fs.writeFileSync(path.join(packDir, 'sheets', 'stale_sheet_99.jpg'), 'stale', 'utf8');
    fs.copyFileSync(sampleMp4, path.join(rawVideoDir, 'EP01_SEG01.mov'));
    const packRerunOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '盲审', '导出看片包', '--项目', projId, '--视频', rawVideoDir, '--输出', packDir, '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(packRerunOut.成功, true);
    assert.equal(packRerunOut.结果.视频条数, 2);
    assert.equal(packRerunOut.结果.接触表总数, 2);
    assert.equal(fs.existsSync(path.join(packDir, 'sheets', 'stale_sheet_99.jpg')), false);
    assert.equal(fs.existsSync(path.join(packDir, '01_分镜对照摘要.md')), false);
    const manifestRerun = JSON.parse(fs.readFileSync(path.join(packDir, '03_附件发送清单.json'), 'utf8'));
    assert.equal(manifestRerun.batches[0].files.some(f => f.includes('stale_sheet_99')), false);
    assert.equal(manifestRerun.batches[0].files.some(f => f.includes('EP01_SEG01_mp4_sheet_')), true);
    assert.equal(manifestRerun.batches[0].files.some(f => f.includes('EP01_SEG01_mov_sheet_')), true);

    // 5) 高敏镜头预筛分流（--高敏转本地）与多镜头混排稀释验证
    const highOnlyDir = path.join(tmpProjRoot, 'high_only');
    fs.mkdirSync(highOnlyDir, { recursive: true });
    fs.copyFileSync(sampleMp4, path.join(highOnlyDir, 'EP4-EM02_保存火种竹筒.mp4'));
    const divertPackDir = path.join(projDir, '生产过程', '制作准备', '盲审包', 'test_divert');
    const divertOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '盲审', '导出看片包', '--项目', projId, '--视频', highOnlyDir, '--场次说明', 'EP04 古法保存火种竹筒特写', '--高敏转本地', '--输出', divertPackDir, '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(divertOut.成功, true);
    assert.equal(divertOut.结果.高敏转本地数, 1);
    assert.equal(divertOut.结果.发送批次数, 0);
    assert.ok(fs.existsSync(path.join(divertPackDir, '04_建议转本地初筛清单.md')));
    const promptTxt = fs.readFileSync(path.join(divertPackDir, '00_看片指令.txt'), 'utf8');
    assert.match(promptTxt, /EP04 古法保存火种竹筒特写/);
    assert.doesNotMatch(promptTxt, /虚构科幻动画/);

    const mixedDir = path.join(tmpProjRoot, 'mixed_clips');
    fs.mkdirSync(mixedDir, { recursive: true });
    fs.copyFileSync(sampleMp4, path.join(mixedDir, 'EP4-EM02_竹筒火种.mp4'));
    fs.copyFileSync(sampleMp4, path.join(mixedDir, 'EP4-SEG01_客厅对话.mp4'));
    fs.copyFileSync(sampleMp4, path.join(mixedDir, 'EP4-SEG02_雪地远景.mp4'));
    const mixedPackDir = path.join(projDir, '生产过程', '制作准备', '盲审包', 'test_mixed');
    const mixedOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, '盲审', '导出看片包', '--项目', projId, '--视频', mixedDir, '--场次说明', 'EP04 营地日常与保火', '--输出', mixedPackDir, '--json'],
        { cwd: STUDIO_ROOT, encoding: 'utf8' },
      ),
    );
    assert.equal(mixedOut.成功, true);
    assert.equal(mixedOut.结果.发送批次数, 1);
    const mixedManifest = JSON.parse(fs.readFileSync(path.join(mixedPackDir, '03_附件发送清单.json'), 'utf8'));
    assert.equal(mixedManifest.batches[0].mixDiluted, true);
    assert.match(mixedManifest.batches[0].recommendedCommand, /--期望标记 "<<<MEDIA_AUDIT_JSON>>>"/);
    assert.match(mixedManifest.batches[0].recommendedCommand, /--遇阻跳过/);
  } finally {
    fs.rmSync(tmpProjRoot, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});
