import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 项目状态 } from '../源码/资产.mjs';
import { 生成备稿包, 同步设定入库, 导出设定快照 } from '../源码/编剧备稿.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import {
  DEFAULT_EPISODE_CANVAS_RE,
  verifyAllSync,
} from '../源码/verify_all_sync.mjs';
import { collectCompositionPlan } from '../源码/build_oiioii_workspace.mjs';
import {
  导出剧本盲审包,
  回填剧本Patch,
  回填分镜Patch,
  loadStoryboardItems,
  validateSplitChildName,
} from '../源码/盲审打包与回填.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 渲染时间线 } from '../源码/后期/渲染.mjs';
import { resolveMediaBinaries, probeMedia } from '../源码/后期/环境与锁.mjs';
import {
  compareAssetIds,
  extractCanonicalShotKey,
  validateStateLedgerSchema,
} from '../源码/连戏与批处理门禁.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const BINS = resolveMediaBinaries();
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function writeSilentWav(filePath, seconds = 1.0, sampleRate = 8000) {
  const dataSize = Math.max(2, Math.round(seconds * sampleRate));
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

test('30集防崩焊死① 状态库防污染：EP1不串EP10-19、阻断重复集号/章号倒退/负余额/预填连跑与影子设定劫持、识别中文章号防剧透', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-30ep-state-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  初始化(tempRoot, { 项目: 'PJ30A', 名称: '三十集无人值守测试A' });
  const projDir = path.join(tempRoot, '项目', 'PJ30A');
  const setDir = path.join(projDir, '制作资料', '剧情与设定');
  const chDir = path.join(projDir, '制作资料', '原著分章', '正文');
  const idxDir = path.join(projDir, '制作资料', '原著分章', '索引卡');
  fs.mkdirSync(chDir, { recursive: true });
  fs.mkdirSync(idxDir, { recursive: true });

  for (let c = 1; c <= 20; c++) {
    fs.writeFileSync(
      path.join(chDir, `Ch${String(c).padStart(3, '0')}.md`),
      `---\nchapter_no: ${c}\ntitle: "第${c}章"\nstart_line: ${c * 10}\nend_line: ${c * 10 + 5}\n---\n<!-- ORIGINAL_BODY_START -->\n林默在第${c}章握刀潜行。\n`,
      'utf8',
    );
  }

  // 中文章号索引卡与世界观（第十五章、第二十八章）
  fs.writeFileSync(
    path.join(idxDir, 'VOL1_索引.md'),
    [
      '### 第二章 寒林初醒',
      '- 伏笔：林默拾起断矛',
      '### 第十五章 金眼雕吞天',
      '- 伏笔：三十米巨雕毁天灭地奇观',
    ].join('\n'),
    'utf8',
  );
  const worldRel = '制作资料/剧情与设定/WORLD-001_规则_1.0.0.md';
  fs.writeFileSync(
    path.join(projDir, worldRel),
    [
      '# 世界规则',
      '- 第二章：开启基础采集（尚未到第十五章，无空袭规则）。',
      '- 第十五章—第二十章：开启特级抽奖与金眼雕空袭秘辛。',
      '- （第二十八章结界破碎后解锁星际轨道炮）。',
    ].join('\n'),
    'utf8',
  );

  // 含 EP1..EP30 的状态表（EP30 标为唯一允许的下一集规划预填态）
  const stateRows = [
    '# 状态台账',
    '| 集 | 现行剧本版本 | 入 | 出 | 知情边界 | 数值/积分/国运值余额 | 集末外观与道具结余 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (let ep = 1; ep <= 29; ep++) {
    const marker = ep >= 10 ? `EP${ep}_后期十万特级机密资产` : `EP${ep}_早期基础结余`;
    stateRows.push(`| **EP${ep}** | 1.0.0 | 第${ep}章入 | 第${ep}章出 | 仅知当集 | 余额 ${ep * 100} | ${marker} |`);
  }
  stateRows.push('| **EP30** *(规划预填态·尚未开拍)* | 规划 | 第30章入 | 第30章出 | 预填 | 余额 3000 | EP30预填态 |');
  const stateRel = '制作资料/剧情与设定/STATE-001_状态_1.0.0.md';
  fs.writeFileSync(path.join(projDir, stateRel), stateRows.join('\n') + '\n', 'utf8');

  await 运行项目(tempRoot, 'PJ30A', true, (ctx) => {
    同步设定入库(ctx, {
      条目: [
        { 类型: 'WORLD', 标题: 'W1', 文件: worldRel, 版本号: '1.0.0', 采用: true },
        { 类型: 'STATE', 标题: 'S1', 文件: stateRel, 版本号: '1.0.0', 采用: true },
      ],
    });
  });

  // 1) 反例复现验证：--上集 EP1 / EP2 绝不串入 EP10..EP19 / EP20..EP29，且中文章号未来剧透被彻底剥离
  await 运行项目(tempRoot, 'PJ30A', false, (ctx) => {
    const prepEp2 = 生成备稿包(ctx, { 章: '2', 上集: 'EP1' });
    assert.match(prepEp2.备稿正文, /EP1_早期基础结余/);
    assert.doesNotMatch(prepEp2.备稿正文, /EP10_后期十万特级机密资产/, '--上集 EP1 严禁误吞 EP10..EP19');
    assert.doesNotMatch(prepEp2.备稿正文, /EP19_后期十万特级机密资产/);
    assert.doesNotMatch(prepEp2.备稿正文, /特级抽奖与金眼雕空袭秘辛/, '中文数字“第十五章”未来规则必须被屏蔽');
    assert.doesNotMatch(prepEp2.备稿正文, /星际轨道炮/, '中文数字“第二十八章”括号剧透必须被屏蔽');
    assert.doesNotMatch(prepEp2.备稿正文, /三十米巨雕毁天灭地/, '中文数字索引卡“### 第十五章”必须被折叠');
    assert.match(prepEp2.备稿正文, /尚未到第十五章/, '否定句“尚未到第十五章”不得误删');

    // --上集 EP30（仍标规划预填态·尚未开拍）连跑 EP31 时必须硬阻断！
    assert.throws(
      () => 生成备稿包(ctx, { 章: '20', 上集: 'EP30' }),
      /规划预填态\/尚未开拍/,
    );
  });

  // 盲审导出同样严守 EP1 边界与未开拍预填阻断
  const ep2ScriptRel = '制作资料/剧本/EP02.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本'), { recursive: true });
  fs.writeFileSync(path.join(projDir, ep2ScriptRel), '# 第 2 集\n> 原著第 2 章\n\n## 场 1 雪林\n**林默〔开口〕** 继续走。\n', 'utf8');
  const blindEp2 = 导出剧本盲审包({ id: 'PJ30A', dir: projDir }, { 剧本: ep2ScriptRel, 集: 'EP2', 上集: 'EP1' });
  assert.match(blindEp2.盲审包正文, /EP1_早期基础结余/);
  assert.doesNotMatch(blindEp2.盲审包正文, /EP10_后期十万特级机密资产/);
  assert.throws(
    () => 导出剧本盲审包({ id: 'PJ30A', dir: projDir }, { 剧本: ep2ScriptRel, 集: 'EP31', 上集: 'EP30' }),
    /规划预填态\/尚未开拍/,
  );

  // 2) STATE 台账脏数据 Schema 门禁：重复集号、集号倒退、负余额、NaN、批量预填一律硬阻断
  const dupCheck = validateStateLedgerSchema([
    '| 集 | 版本 | 入 | 出 | 知情 | 积分余额 | 结余 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP14 | 1.0 | 第14章 | 第14章 | 无 | 余额 500 | 正常 |',
    '| 第 14 集 | 1.1 | 第14章 | 第14章 | 无 | 余额 600 | 重复追加脏行 |',
  ].join('\n'));
  assert.equal(dupCheck.ok, false);
  assert.match(dupCheck.errors.join('\n'), /第 14 集出现重复状态行/);

  const badBalCheck = validateStateLedgerSchema([
    '| 集 | 版本 | 入 | 出 | 知情 | 积分余额 | 结余 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP12 | 1.0 | 第18—19章 | 第19章 | 无 | 余额 -200 | NaN 脏值 |',
    '| EP13 | 1.0 | 第12章 | 第13章 | 无 | 余额 100 | 章节倒退 |',
  ].join('\n'));
  assert.equal(badBalCheck.ok, false);
  assert.match(badBalCheck.errors.join('\n'), /NaN/);
  assert.match(badBalCheck.errors.join('\n'), /非法负数/);
  assert.match(badBalCheck.errors.join('\n'), /发生异常倒退/);

  // 3) 影子文件劫持拦截：磁盘私自新建 STATE-001_状态_2.0.0.md 试图绕过 SQLite 已采用的 1.0.0.md
  const shadowAbs = path.join(setDir, 'STATE-001_状态_2.0.0.md');
  fs.writeFileSync(shadowAbs, stateRows.join('\n') + '\n', 'utf8');
  await assert.rejects(
    async () => 运行项目(tempRoot, 'PJ30A', true, ctx => 同步设定入库(ctx, {
      条目: [{ 类型: 'STATE', 标题: 'STATE-001', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态_1.0.0.md', 采用: true }],
    })),
    /影子文件/,
  );
  await 运行项目(tempRoot, 'PJ30A', false, async (ctx) => {
    assert.throws(() => 生成备稿包(ctx, { 章: '2', 上集: 'EP1' }), /影子文件/);
    const syncRep = await 同步检查(ctx, { offline: true });
    assert.equal(syncRep.允许手点, false);
    assert.match(syncRep.错误.join('\n'), /影子文件/);
  });
  fs.rmSync(shadowAbs);
});

test('30集防崩焊死② 角色道具与营地防穿帮：未来耗尽不误杀现役道具、废弃洞穴/低阶营地不幽灵复活、stageAssetRules 三端硬阻断', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-30ep-continuity-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  初始化(tempRoot, { 项目: 'PJ30B', 名称: '三十集穿帮拦截测试B' });
  const projDir = path.join(tempRoot, '项目', 'PJ30B');
  const setDir = path.join(projDir, '制作资料', '剧情与设定');
  const roleDir = path.join(setDir, '角色');
  const chDir = path.join(projDir, '制作资料', '原著分章', '正文');
  const tfDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  fs.mkdirSync(roleDir, { recursive: true });
  fs.mkdirSync(chDir, { recursive: true });

  for (const c of [10, 15, 16, 20]) {
    fs.writeFileSync(
      path.join(chDir, `Ch${String(c).padStart(3, '0')}.md`),
      `---\nchapter_no: ${c}\ntitle: "第${c}章"\nstart_line: 1\nend_line: 3\n---\n<!-- ORIGINAL_BODY_START -->\n陈野在湖畔拉弓警戒。\n`,
      'utf8',
    );
  }

  // PROP 台账：含“Ch25才耗尽的现役渔网”与“Ch12已折断损毁的旧木矛”
  fs.writeFileSync(
    path.join(setDir, 'PROP_道具台账.md'),
    [
      '| 编号 | 名称 | 首次出现章 | 视觉参考 | 特性 | 当前持有人与去向 |',
      '| --- | --- | :---: | --- | --- | --- |',
      '| P01 | 精编合金渔网 | 第6章 | ref1 | 捕鱼主力 | Ch6起常驻携带；已在第25章深海兽潮中彻底耗尽 |',
      '| P02 | 简易削尖木矛 | 第3章 | ref2 | 早期木器 | 已在第12章撞击岩甲兽时折断损毁 |',
    ].join('\n'),
    'utf8',
  );

  // LOC 台账：含已迁离的旧巴熊洞 + 大湖营地阶段①②④
  fs.writeFileSync(
    path.join(setDir, 'LOC_营地阶段台账.md'),
    [
      '| 编号 | 场景 / 营地阶段 | 首次出现章 | 视觉资产 | 空间特征 | 演进与禁混用边界 |',
      '| --- | --- | :---: | --- | --- | --- |',
      '| L01 | 旧巴熊洞 | 第3章 | cave_old | 小石洞 | Ch3–6驻地；Ch6末迁离，严禁后期混用 |',
      '| L02 | 大湖营地 · 阶段①（树枝窝棚） | 第10章 | camp_s1 | 简易窝棚 | Ch10–11演进态 |',
      '| L03 | 大湖营地 · 阶段②（暗道地窖） | 第12章 | camp_s2 | 半地下窖 | Ch12–13演进态 |',
      '| L04 | 大湖营地 · 阶段④（巨石围墙完全体） | 第15章 | camp_s4 | 三米石墙木屋 | Ch15–25常驻完全体 |',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(setDir, 'STATE-001_分集动态状态.md'),
    [
      '| 集数 | 对应原著章节 | 积分与物资结余 | 伤损与挂钩 |',
      '| --- | --- | --- | --- |',
      '| 第 9 集 | 第 14 章 | 积分精确余额 600，精编合金渔网×1 | 状态良好 |',
      '| 第 12 集 | 第 19 章 | 积分精确余额 1200，特种皮风衣×1 | 状态良好 |',
    ].join('\n'),
    'utf8',
  );
  await 运行项目(tempRoot, 'PJ30B', true, (ctx) => {
    同步设定入库(ctx, {
      条目: [
        { 类型: 'PROP', 标题: '道具台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PROP_道具台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'LOC', 标题: '营地阶段台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/LOC_营地阶段台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'STATE', 标题: '分集动态状态', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_分集动态状态.md', 采用: true, 依据: '初版采用' },
      ],
    });
  });

  // 1) 在第 10 集（Ch15-16）生成备稿包验证生命周期时序
  await 运行项目(tempRoot, 'PJ30B', false, (ctx) => {
    const prep10 = 生成备稿包(ctx, { 章: '15-16', 上集: 'EP09' });
    // Ch25 才耗尽的精编合金渔网在 Ch15-16 必须存活在常驻速查里！
    assert.match(prep10.备稿正文, /早期已解锁常驻道具\/生物速查：[^\n]*精编合金渔网/);
    // Ch12 已折断的木矛绝不能混入现行常驻速查，而应进入退场禁混用提醒！
    assert.doesNotMatch(prep10.备稿正文, /早期已解锁常驻道具\/生物速查：[^\n]*简易削尖木矛/);
    assert.match(prep10.备稿正文, /已退场\/禁混用历史道具\/生物[^\n]*简易削尖木矛/);
    // 旧巴熊洞与阶段①/②窝棚在阶段④(Ch15)建成后绝不能混入常驻场景速查！
    assert.doesNotMatch(prep10.备稿正文, /早期已解锁常驻场景\/营地阶段速查：[^\n]*(?:旧巴熊洞|阶段①|阶段②)/);
    assert.match(prep10.备稿正文, /已退场\/禁混用历史场景\/营地阶段[^\n]*旧巴熊洞/);
  });

  // 2) 配置 stageAssetRules + danmakuSpeakerPatterns 测试导演备镜阶段选图、导演体检与 sync --check 三端拦截
  fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, '配置', '同步规则.json'),
    JSON.stringify({
      enableOiiOii: false,
      danmakuSpeakerPatterns: ['暴躁老铁'],
      stageAssetRules: [
        {
          id: 'chenye-early-coat',
          label: '陈野前期破旧冬装',
          speaker: '陈野',
          matchPatterns: ['01_陈野_前期破旧冬装'],
          validChRange: [1, 18],
          validEpRange: [1, 12],
          reason: '前期破旧冬装仅限Ch1–18(EP1–12)使用，Ch19(EP13+)已换装特种风衣',
        },
        {
          id: 'chenye-late-coat',
          label: '陈野后期特种皮风衣',
          speaker: '陈野',
          matchPatterns: ['02_陈野_后期特种皮风衣'],
          validChRange: [19, 999],
          validEpRange: [13, 999],
          reason: '后期特种皮风衣于Ch19(EP13)才解锁，前期严禁提前穿帮',
        },
      ],
    }, null, 2),
    'utf8',
  );

  fs.writeFileSync(path.join(roleDir, '01_陈野.md'), '# 陈野\n', 'utf8');
  // 故意把旧衣服命名为 01_（字母序排在 02_ 前面）
  const earlyImgRel = '03_资产/角色定妆/01_陈野_前期破旧冬装_脸部特写.png';
  const lateImgRel = '03_资产/角色定妆/02_陈野_后期特种皮风衣_脸部特写.png';
  fs.mkdirSync(path.dirname(path.join(tfDir, earlyImgRel)), { recursive: true });
  fs.writeFileSync(path.join(tfDir, earlyImgRel), PNG_1X1);
  fs.writeFileSync(path.join(tfDir, lateImgRel), PNG_1X1);
  writeSilentWav(path.join(tfDir, '04_声音', '精裁音色母版', '陈野_精裁音色.wav'), 2.2);

  // EP13 (Ch20) 剧本（故意混入 1 句正场弹幕角色 暴躁老铁）
  const ep13ScriptRel = '制作资料/剧本/第13集/EP13_剧本.md';
  fs.mkdirSync(path.dirname(path.join(projDir, ep13ScriptRel)), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, ep13ScriptRel),
    [
      '# 第 13 集《荣归与烈虎》',
      '> 原著第 20 章',
      '',
      '## 场 1 大湖木屋 · 晨',
      '**陈野〔OS〕** 新风衣足够抗住零下四十度严寒。',
      '**暴躁老铁〔画外〕** 这身新风衣太帅了！',
    ].join('\n'),
    'utf8',
  );

  // 导演备镜包在 EP13(Ch20) 必须跳过字母序第一的 01_前期破旧冬装，精准选中 02_后期特种皮风衣，且把暴躁老铁隔离出正片演员表！
  const dirPrep13 = 生成导演备镜包({ id: 'PJ30B', dir: projDir }, { 剧本: ep13ScriptRel });
  const chenAsset = dirPrep13.资产盘点.明细.find(s => s.speaker === '陈野');
  assert.ok(chenAsset);
  assert.equal(chenAsset.faceRef, '02_陈野_后期特种皮风衣_脸部特写.png', 'EP13(Ch20) 必须按阶段跳过旧冬装选中后期皮风衣');
  assert.equal(dirPrep13.资产盘点.明细.some(s => s.speaker === '暴躁老铁'), false, '公播弹幕角色不得混入正片视频角色音色盘点');

  // 若 EP13 画布误绑了 01_陈野_前期破旧冬装：导演体检 + studio sync --check 双双硬阻断！
  const badEp13Canvas = path.join(tfDir, '55 制作｜正剧第13集.json');
  fs.writeFileSync(
    badEp13Canvas,
    JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'img-old', type: 'remote-imageNode', data: { label: '旧衣', outputs: { image: { dataType: 'IMAGE', value: { url: earlyImgRel } } } } },
        {
          id: 'vg-13',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'EP13-S01｜木屋出门',
            duration: 22,
            resolution: '720p',
            model: '["newApiVideo","seedance2.5-301010-face"]',
            prompt: '22 秒，16:9，720p。\n0–22s：固定全景建立木屋，{{ref 1}} 陈野踏雪出门，双唇紧闭 [OS]：“新风衣足够抗住零下四十度严寒。”Locked-off tripod shot, no cuts.',
            promptModel: [[{ text: '22 秒，16:9，720p。\n0–22s：固定全景建立木屋，{{ref 1}} 陈野踏雪出门，双唇紧闭 [OS]：“新风衣足够抗住零下四十度严寒。”Locked-off tripod shot, no cuts.' }]],
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img-old', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e1', source: 'img-old', sourceHandle: 'image', target: 'vg-13', targetHandle: 'in' }],
    }, null, 2),
    'utf8',
  );

  const audit13 = auditStoryboardDirecting({
    projectDir: projDir,
    sourceAbs: badEp13Canvas,
    scriptAbs: path.join(projDir, ep13ScriptRel),
  });
  assert.equal(audit13.状态, 'blocked');
  assert.ok(audit13.错误.some(e => e.includes('[阶段资产穿帮P0]') && e.includes('01_陈野_前期破旧冬装')), JSON.stringify(audit13.错误));
  assert.ok(audit13.错误.some(e => e.includes('[弹幕混入正场P0]') && e.includes('暴躁老铁')), JSON.stringify(audit13.错误));

  await 运行项目(tempRoot, 'PJ30B', false, async (ctx) => {
    const sync13 = await 同步检查(ctx, { offline: true });
    assert.equal(sync13.允许手点, false);
    assert.ok(sync13.错误.some(e => e.includes('[阶段资产穿帮拦截]') && e.includes('01_陈野_前期破旧冬装')), JSON.stringify(sync13.错误));
  });

  // 3) 独立〔OS〕保密门禁：把 **陈野〔OS〕** 洗成 **陈野〔开口〕** 必须被回填硬拦截
  const osLeakReply = path.join(projDir, '制作资料', '剧本', '第13集', 'os_leak_reply.md');
  fs.writeFileSync(
    osLeakReply,
    [
      '<<<SCRIPT_PATCH scene="场1" mode="replace">>>',
      '<<<SEARCH>>>',
      '**陈野〔OS〕** 新风衣足够抗住零下四十度严寒。',
      '<<<REPLACE>>>',
      '**陈野〔开口〕** 新风衣足够抗住零下四十度严寒。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'),
    'utf8',
  );
  const osPatchRes = 回填剧本Patch({ id: 'PJ30B', dir: projDir }, { 剧本: ep13ScriptRel, 回执: osLeakReply, 演练: true });
  assert.equal(osPatchRes.状态, 'blocked');
  assert.ok(osPatchRes.错误.some(e => e.includes('双向保密拦截')), JSON.stringify(osPatchRes.错误));
});

test('30集防崩焊死③ 双端同步、画布破百、--集EP1边界、跨集裸S01隔离、多级拆镜配对、资产破千排序与Windows百轨FFmpeg渲染', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-30ep-downstream-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  // 1) 画布编号 11-16 盲区修复与 99 / 100+ 破百画布识别
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('11 制作｜正剧第11集.json'), true, '第11-16集正剧画布不得漏检');
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('16_EP16_石荆龙.json'), true);
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('99 制作｜正剧第22集.json'), true);
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('128 制作｜正剧第30集_大结局.json'), true, '破百画布编号必须正常纳入预检');
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('13 制作｜EP06新角色_2K四视图出图台.json'), false, '出图台/四视图仍须排除');
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('00 首屏索引.json'), false);
  assert.equal(DEFAULT_EPISODE_CANVAS_RE.test('99 归档总览.json'), false);

  // 2) 资产破 1,000 时自然数值递增排序（MEDIA-999 < MEDIA-1000）
  assert.ok(compareAssetIds('IP004-MEDIA-999', 'IP004-MEDIA-1000') < 0);
  assert.ok(compareAssetIds('IP004-MEDIA-101', 'IP004-MEDIA-1000') < 0);
  初始化(tempRoot, { 项目: 'PJ30C', 名称: '破千排序测试' });
  await 运行项目(tempRoot, 'PJ30C', true, (ctx) => {
    ctx.db.prepare('INSERT INTO 资产 VALUES (?,?,?)').run('PJ30C-MEDIA-099', 'MEDIA', '图99');
    ctx.db.prepare('INSERT INTO 资产 VALUES (?,?,?)').run('PJ30C-MEDIA-999', 'MEDIA', '图999');
    ctx.db.prepare('INSERT INTO 资产 VALUES (?,?,?)').run('PJ30C-MEDIA-1000', 'MEDIA', '图1000');
    const st = 项目状态(ctx);
    const ids = st.资产.map(a => a.资产编号);
    assert.deepEqual(ids, ['PJ30C-MEDIA-099', 'PJ30C-MEDIA-999', 'PJ30C-MEDIA-1000']);
  });

  // 3) 跨集共享工作区：--集 EP1 不吞 EP10..EP19、--集 EP05 命中 EP5-S01、跨集裸 S01 / 同名节点不撞车、破百画布 deriveEpisodeTag
  const toonsDir = path.join(tempRoot, 'toons30');
  const oiioiiDir = path.join(toonsDir, 'OiiOii短段手点入口');
  fs.mkdirSync(path.join(toonsDir, 'refs'), { recursive: true });
  fs.mkdirSync(oiioiiDir, { recursive: true });
  fs.writeFileSync(path.join(toonsDir, 'refs', 'bg.png'), PNG_1X1);

  const imgUri = 'hogi://image/bg_001.png';
  fs.writeFileSync(path.join(oiioiiDir, 'oiioii_upload_cache.json'), JSON.stringify({ 'refs/bg.png': imgUri }));
  fs.writeFileSync(
    path.join(oiioiiDir, 'oiioii_composition.json'),
    JSON.stringify({
      nodes: [
        { client_id: 'ep1_n1', type: 'video', title: 'S01｜清晨出发', prompt: '6 秒，16:9，1080p。清晨 @图片1。', generation_config: { duration: 6, resolution: '1080p', model_version: 'magi-2' }, references: [{ media_type: 'image', uri: imgUri }] },
        { client_id: 'ep5_n1', type: 'video', title: 'EP5-S01｜浅滩', prompt: '6 秒，16:9，1080p。浅滩 @图片1。', generation_config: { duration: 6, resolution: '1080p', model_version: 'magi-2' }, references: [{ media_type: 'image', uri: imgUri }] },
        { client_id: 'ep10_n1', type: 'video', title: 'EP10-S01｜围墙', prompt: '6 秒，16:9，1080p。围墙 @图片1。', generation_config: { duration: 6, resolution: '1080p', model_version: 'magi-2' }, references: [{ media_type: 'image', uri: imgUri }] },
      ],
    }, null, 2),
  );
  const existingDrafts = {
    workspaceId: 'ws-30ep',
    mapping: [
      { seg: 'S01', client_id: 'ep1_n1', ep: 'EP1', title: 'S01｜清晨出发', oiioiiAssetId: 'id-ep1-s01', status: 'generated_adopted', duration: 6, resolution: '1080p', model: 'magi-2', refUris: [imgUri], refLocalPaths: ['refs/bg.png'] },
      { seg: 'EP5-S01', client_id: 'ep5_n1', ep: 'EP5', title: 'EP5-S01｜浅滩', oiioiiAssetId: 'id-ep5-s01', status: 'generated_adopted', duration: 6, resolution: '1080p', model: 'magi-2', refUris: [imgUri], refLocalPaths: ['refs/bg.png'] },
      { seg: 'EP10-S01', client_id: 'ep10_n1', ep: 'EP10', title: 'EP10-S01｜围墙', oiioiiAssetId: 'id-ep10-s01', status: 'generated_adopted', duration: 6, resolution: '1080p', model: 'magi-2', refUris: [imgUri], refLocalPaths: ['refs/bg.png'] },
    ],
  };
  fs.writeFileSync(path.join(oiioiiDir, 'oiioii_drafts_result.json'), JSON.stringify(existingDrafts, null, 2));

  // --集 EP1 只命中 EP1 的 S01，绝不吞进 EP10-S01；--集 EP05 精准命中 EP5-S01
  const onlyEp1 = loadStoryboardItems(tempRoot, path.join(oiioiiDir, 'oiioii_composition.json'), { 集: 'EP1' });
  assert.deepEqual(onlyEp1.items.map(i => i.seg), ['S01']);
  const onlyEp05 = loadStoryboardItems(tempRoot, path.join(oiioiiDir, 'oiioii_composition.json'), { 集: 'EP05' });
  assert.deepEqual(onlyEp05.items.map(i => i.seg), ['EP5-S01']);

  // 第 15 集新画布（画布号 105）也有一个长段叫 S01（与 EP1 的 OiiOii S01 同名但不同集）+ 一个短段也叫 S01｜清晨出发
  fs.writeFileSync(
    path.join(toonsDir, '105 制作｜正剧第15集.json'),
    JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'img15', type: 'remote-imageNode', data: { label: '图', outputs: { image: { dataType: 'IMAGE', value: { url: 'refs/bg.png' } } } } },
        {
          id: 'vg15-long',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'S01｜第15集开场长镜',
            duration: 24,
            resolution: '720p',
            prompt: '24 秒，16:9，720p。石屋远景 {{ref 1}}。',
            promptModel: [[{ type: 'Write', text: '24 秒，16:9，720p。石屋远景 {{ref 1}}。' }]],
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img15', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e15', source: 'img15', sourceHandle: 'image', target: 'vg15-long', targetHandle: 'in' }],
    }, null, 2),
  );
  const crossEpSync = verifyAllSync({ toonsDir, oiioiiDir, offline: true });
  assert.equal(crossEpSync.允许手点, true, `EP15 的 S01 不得与 EP1 的 OiiOii S01 误报跨集重复: ${crossEpSync.错误.join('\n')}`);

  // collectCompositionPlan：105_画布短段同名 S01｜清晨出发 不得劫持 EP1 的 ep1_n1 client_id！
  fs.writeFileSync(
    path.join(toonsDir, '106_第15集短段.json'),
    JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'img15s', type: 'remote-imageNode', data: { label: '图', outputs: { image: { dataType: 'IMAGE', value: { url: 'refs/bg.png' } } } } },
        {
          id: 'vg15-short-new-uuid',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'S01｜清晨出发',
            duration: 8,
            resolution: '1080p',
            prompt: '8 秒 {{ref 1}}',
            referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img15s', 'image']))] },
            outputs: {},
          },
        },
      ],
      edges: [{ id: 'e15s', source: 'img15s', sourceHandle: 'image', target: 'vg15-short-new-uuid', targetHandle: 'in' }],
    }, null, 2),
  );
  const plan15 = collectCompositionPlan({
    toonsDir,
    episode: '106_第15集短段.json',
    cache: { 'refs/bg.png': imgUri },
    existingResult: existingDrafts,
    dryRun: true,
  });
  assert.equal(plan15.mapping[0].ep, 'EP15');
  assert.equal(plan15.mapping[0].client_id, 'ep15_n1', 'EP15 同名节点必须分配 ep15_n1，严禁跨集劫持 ep1_n1');

  // 4) 多级拆镜键保真（S04B1 != S04B2、S15BA != S15BB）与自然数值排镜（S1 < S2 < S10）
  assert.notEqual(
    extractCanonicalShotKey('EP12-S04B1_仰扫蓝果_5s_1080p.mp4'),
    extractCanonicalShotKey('EP12-S04B2_再撞巨树_8s_1080p.mp4'),
  );
  assert.notEqual(
    extractCanonicalShotKey('S15BA_前半拍.mp4'),
    extractCanonicalShotKey('S15BB_后半拍.mp4'),
  );
  assert.equal(extractCanonicalShotKey('EP5-S10A_V2_冷库标牌_6s.mp4'), 'EP5-S10A');
  assert.equal(extractCanonicalShotKey('EP10-FIGHT-24S_整段打斗.mp4'), 'EP10-FIGHT-24S');
  assert.equal(validateSplitChildName('EP10-S04', 'EP10-S04A'), null);
  assert.equal(validateSplitChildName('EP10-S04B', 'EP10-S04B1'), null);
  assert.equal(validateSplitChildName('EP10-S04B', 'EP10-S04BA'), null);
  assert.match(validateSplitChildName('EP10-S04', 'EP10-S041'), /单字母后缀规范/);

  const scafProj = path.join(tempRoot, 'ep12_scaffold');
  fs.mkdirSync(path.join(scafProj, 'vid'), { recursive: true });
  for (const name of ['EP12-S1_开场', 'EP12-S2_推进', 'EP12-S4B1_拆一', 'EP12-S4B2_拆二', 'EP12-S10_收钩']) {
    writeSilentWav(path.join(scafProj, 'aud', `${name}.wav`), 1.0, 48000);
    execFileSync(BINS.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=1.6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
      path.join(scafProj, 'vid', `${name}_1080p.mp4`),
    ], { env: BINS.env });
  }
  const scafRes = 起稿时间线({ id: 'PJ30C', dir: tempRoot }, {
    工程: scafProj,
    音频目录: path.join(scafProj, 'aud'),
    底片目录: path.join(scafProj, 'vid'),
  });
  assert.equal(scafRes.镜头总数, 5, 'S4B1 与 S4B2 不得碰撞丢片产生第 6 条孤儿镜头');
  assert.equal(scafRes.缺陷待兜底数, 0);
  const scafTl = JSON.parse(fs.readFileSync(scafRes.时间线文件, 'utf8'));
  assert.deepEqual(
    scafTl.shots.map(s => s.id),
    ['S01_EP12-S1', 'S02_EP12-S2', 'S03_EP12-S4B1', 'S04_EP12-S4B2', 'S05_EP12-S10'],
    'S10 必须自然排在 S2/S4 之后，且 S4B1/S4B2 必须各自 1:1 绑定正确底片',
  );
  assert.match(scafTl.shots[2].video.src, /EP12-S4B1/);
  assert.match(scafTl.shots[3].video.src, /EP12-S4B2/);

  // 5) Windows CreateProcessW >32,767 字符极限压力测试：125 条音频事件（>42KB 滤镜图）通过 -/filter_complex 文件模式零崩溃出片，且 9:16 不覆盖 16:9 母版
  const stressProj = path.join(tempRoot, '交付', 'OpenFilm工程', 'EP25_STRESS_125TRACKS');
  fs.mkdirSync(path.join(stressProj, 'raw'), { recursive: true });
  const baseClip = path.join(stressProj, 'raw', 'v1.mp4');
  const shortTone = path.join(stressProj, 'raw', 'ding.wav');
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=#102030:s=320x180:r=24:d=2.0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
    baseClip,
  ], { env: BINS.env });
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=0.25',
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
    shortTone,
  ], { env: BINS.env });

  const manySfx = Array.from({ length: 120 }, (_, idx) => ({
    id: `sfx_stress_very_long_identifier_ep25_battle_${String(idx + 1).padStart(3, '0')}`,
    src: 'raw/ding.wav',
    at: Number(((idx % 15) * 0.1).toFixed(3)),
    pan: idx % 2 === 0 ? -0.45 : 0.45,
    af: 'highpass=f=120,lowpass=f=14000,acompressor=threshold=-16dB:ratio=2.5:attack=8:release=90',
    volume: 0.15,
  }));
  const cleanDanmaku = [0.05, 0.45, 0.85, 1.25].map((at, idx) => ({
    id: `dm_ep25_${idx + 1}`,
    src: 'raw/ding.wav',
    at,
    preset: idx % 2 === 0 ? 'danmaku_l' : 'danmaku_r',
    volume: 0.5,
  }));
  const bgmItems = [{ id: 'bgm_main', src: 'raw/ding.wav', at: 0, volume: 0.25 }];

  fs.writeFileSync(
    path.join(stressProj, 'timeline.json'),
    JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP25_MEGA',
      fps: 24,
      width: 1920,
      height: 1080,
      audioMix: { duckBgm: { ratio: 4, attackMs: 20, releaseMs: 250 } },
      shots: [{ id: 'S01', duration: 2.0, silentOk: true, video: { src: 'raw/v1.mp4', in: 0, out: 2.0, muted: true } }],
      overlays: [],
      audioTracks: { sfx: manySfx, danmakuVoices: cleanDanmaku, bgm: bgmItems },
      subtitles: [{ start: 0.2, end: 1.6, text: '百轨混音极限不爆命令行' }],
    }, null, 2),
    'utf8',
  );

  const render16x9 = await 渲染时间线({ id: 'PJ30C', dir: tempRoot }, {
    工程: stressProj,
    档位: 'preview',
    跳过验收: true,
  });
  assert.equal(render16x9.状态, 'passed');
  assert.ok(fs.existsSync(render16x9.纯净母版.路径));
  assert.match(path.basename(render16x9.纯净母版.路径), /^EP25_MEGA_1080p_纯净母版\.mp4$/);

  // 同一工程切换 9:16 竖屏渲染：输出独立 _9x16竖屏_ 文件名，绝不静默覆盖刚才生成的 16:9 横屏母版！
  const tlVert = JSON.parse(fs.readFileSync(path.join(stressProj, 'timeline.json'), 'utf8'));
  tlVert.width = 1080;
  tlVert.height = 1920;
  fs.writeFileSync(path.join(stressProj, 'timeline.json'), JSON.stringify(tlVert, null, 2), 'utf8');
  const render9x16 = await 渲染时间线({ id: 'PJ30C', dir: tempRoot }, {
    工程: stressProj,
    档位: 'preview',
    跳过验收: true,
  });
  assert.equal(render9x16.状态, 'passed');
  assert.match(path.basename(render9x16.纯净母版.路径), /^EP25_MEGA_9x16竖屏_1080p_纯净母版\.mp4$/);
  assert.equal(fs.existsSync(render16x9.纯净母版.路径), true, '9:16 竖屏出片严禁覆盖 16:9 横屏母版');
  const vertProbe = probeMedia(BINS.ffprobe, render9x16.纯净母版.路径, BINS.env);
  assert.equal(vertProbe.width, 1080);
  assert.equal(vertProbe.height, 1920);
});
