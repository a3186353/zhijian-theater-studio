import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SHA } from '../源码/存储.mjs';
import {
  auditBoundImageRefs,
  auditKeyframeImageGenNodes,
  classifyOmniImageRef,
  extractKfStem,
  extractLayoutStem,
  isOmniReferenceMode,
} from '../源码/制作送模四视图.mjs';
import { 挂图编号 } from '../源码/美术联检.mjs';
import { framePosition, inferRefIsKeyFrame, stripNegatedLockWords, 匹配静帧验收, 读取静帧验收记录, STILL_REVIEW_REL } from '../源码/美术取用.mjs';
import { auditDirectorSheet } from '../源码/导演表核验.mjs';
import { inspectOiiModePlan } from '../源码/视频内容路由.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { scanProjectDirectorAssets, 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { analyzeShotDirectingRisks, auditSequenceDirecting, auditStoryboardDirecting, reconcileScriptWithStoryboard } from '../源码/导演体检.mjs';
import { inspectDraft } from '../入口/专项预检.mjs';
import { 扫描镜头导演信号, 统计提示词分段预算 } from '../源码/镜头正文.mjs';
import { analyzePromptSpeechRate, loadStoryboardItems, 导出分镜盲审包, 回填分镜Patch } from '../源码/盲审打包与回填.mjs';

const pngA = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAASwAAAEsAQAAAABRBrPYAAAAIklEQVR42u3BMQEAAADCoPVPbQo/oAAAAAAAAAAAAAAAeBkttAABAZVTBAAAAABJRU5ErkJggg==', 'base64');
const pngB = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-layout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('REF_LAYOUT 与 KF_STEM 解耦，不误吃前缀且导演挂图正确识别', () => {
  assert.equal(extractKfStem('REF_LAYOUT_E13_S09'), '');
  assert.equal(extractLayoutStem('REF_LAYOUT_E13_S09'), 'REF_LAYOUT_E13_S09');
  assert.equal(extractLayoutStem('REF_LAYOUT_EP13_S09A 桌面布置'), 'REF_LAYOUT_EP13_S09A');
  assert.equal(extractKfStem('KF_E13_S09_START'), 'KF_E13_S09_START');
  assert.equal(extractLayoutStem('KF_E13_S09_START'), '');
  assert.deepEqual(
    挂图编号('[REF_LAYOUT_E13_S09](<REF_LAYOUT_E13_S09_桌面.png>) 布局参考；停用 REF_LAYOUT_E13_S08'),
    ['REF_LAYOUT_E13_S09'],
  );
});

test('framePosition 与静帧验收识别布局参考/构图参考为 reference 且拦冲突', t => {
  assert.equal(framePosition('布局参考'), 'reference');
  assert.equal(framePosition('构图参考'), 'reference');
  assert.equal(framePosition('REF_LAYOUT_E13_S09'), 'reference');
  assert.equal(framePosition('REF_LAYOUT_E13_S09 起幅'), '');
  assert.equal(framePosition('布局参考首帧'), '');
  assert.equal(framePosition('构图参考尾帧'), '');

  const dir = tempDir(t);
  const reviewFile = path.join(dir, STILL_REVIEW_REL);
  fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
  fs.writeFileSync(reviewFile, JSON.stringify({
    records: [{
      sha256: SHA(pngA),
      status: 'approved',
      reviewer: '审图官',
      evidence: '已核桌面陈醋与辣椒酱分层摆放',
      episode: '新EP13 1.3.13',
      shot: 'S09',
      position: 'reference',
    }],
  }));
  const reviews = 读取静帧验收记录(dir);
  assert.equal(reviews.error, null);
  assert.equal(
    匹配静帧验收(reviews, SHA(pngA), { episode: 13, seg: 'EP13-S09', role: '布局参考' }).validApproved,
    true,
  );
  assert.match(
    匹配静帧验收(reviews, SHA(pngA), { episode: 13, seg: 'EP13-S09', role: '首帧' }).scopeError,
    /验收仅适用于/u,
  );
});

test('inspectOiiModePlan 对布局参考不触发锁帧意图', () => {
  const plan = inspectOiiModePlan({
    seg: 'EP13-S09',
    mode: 'auto',
    refs: [
      { mediaType: 'image', role: '布局参考', file: 'REF_LAYOUT_E13_S09_桌面.png' },
      { mediaType: 'image', role: '脸部特写', file: '田啸_脸部特写.png' },
      { mediaType: 'audio', role: '音色', file: '02_田啸.wav' },
    ],
  });
  assert.equal(plan.required, null);
  assert.equal(plan.mode, 'omni2Video');
  assert.deepEqual(plan.errors, []);
});

test('REF_LAYOUT 纯无人道具布局图豁免人物双锁与必见，但保留槽位/四视图/道具/容量核查与整单对账', t => {
  const dir = tempDir(t);
  const cfgPath = path.join(dir, '配置/美术取用.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify({ 通道上限: { imagegen: 2 } }));
  fs.writeFileSync(path.join(dir, 'prop_sauce.png'), pngA);
  fs.writeFileSync(path.join(dir, 'prop_crab.png'), pngA);
  fs.writeFileSync(path.join(dir, 'prop_extra.png'), pngA);

  const catalog = {
    characters: ['田啸'],
    props: [
      { key: 'PROP-035C1', label: 'PROP-035C1（老干爹）', patterns: ['老干爹'] },
      { key: 'PROP-030C', label: 'PROP-030C（大湖蟹）', patterns: ['大湖蟹'] },
    ],
  };
  const directorMarkdown = [
    '# 第 13 集',
    '| 段号 | 机位·声源·参考取舍 |',
    '|---|---|',
    '| E13-S09 | 必见：田啸；[REF_LAYOUT_E13_S09](<REF_LAYOUT_E13_S09_桌面.png>) 布局参考 |',
  ].join('\n');

  const okSheet = [
    '# 第 13 集',
    '- 核验范围：整单',
    '## REF_LAYOUT_E13_S09 无人纯桌面道具布局',
    '- 制作方式：整图',
    '- 工具：imagegen',
    '- 参考上限：2',
    '- @图片1：[PROP-035C1老干爹](<prop_sauce.png>)',
    '- @图片2：[PROP-030C大湖蟹](<prop_crab.png>)',
    '```text',
    '16:9 无人纯桌面布局，石墩桌摆放开盖 @图片1 老干爹与 @图片2 清蒸大湖蟹。',
    '```',
  ].join('\n');

  const okRes = auditKeyframeImageGenNodes({ projectDir: dir, text: okSheet, catalog, directorMarkdown, onlyPending: true });
  assert.deepEqual(okRes.errors, []);

  // 整单（非 onlyPending）同样通过：导演表只点名 REF_LAYOUT 也算合法
  const fullRes = auditKeyframeImageGenNodes({
    text: okSheet, catalog, directorMarkdown,
  });
  assert.deepEqual(fullRes.errors, []);

  // 仍拦槽位悬空
  const dangling = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 无人纯桌面布局',
      prompt: '纯桌面 @图片3 碗碟。',
      refs: [{ file: 'prop_sauce.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.match(dangling.errors.join(' '), /KF槽位引用悬空/u);

  // 仍拦四视图拼板
  const fourView = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 无人纯桌面布局',
      prompt: '纯桌面 @图片1 道具。',
      refs: [{ file: '田啸_清晰四视图.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.match(fourView.errors.join(' '), /KF禁喂四视图拼板/u);

  // 仍拦漏绑固定道具母版
  const missingProp = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 无人纯桌面布局',
      prompt: '纯桌面摆放 @图片1 老干爹与一只大湖蟹。',
      refs: [{ file: 'prop_sauce.png', label: 'PROP-035C1老干爹', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.match(missingProp.errors.join(' '), /KF漏挂出镜道具.*PROP-030C/u);

  // 仍拦参考容量上限
  const overCap = okSheet
    .replace('- @图片2：[PROP-030C大湖蟹](<prop_crab.png>)', '- @图片2：[PROP-030C大湖蟹](<prop_crab.png>)\n- @图片3：[多余](<prop_extra.png>)');
  const overCapRes = auditKeyframeImageGenNodes({ projectDir: dir, text: overCap, catalog, directorMarkdown, onlyPending: true });
  assert.match(overCapRes.errors.join(' '), /参考容量/u);
});

test('auditBoundImageRefs 与 checkCastImages：双场景/小脸 P1 预警只发 warning，锁帧不报，原 isKeyFrame 跳过保留', () => {
  const kfWithFace = {
    seg: 'EP15-S09',
    mode: 'omni2Video',
    refs: [
      { mediaType: 'image', rel: 'LOC-B10_演播室空景_2K.png', role: '空景' },
      { mediaType: 'image', rel: 'KF_E13_02_沙发三人.jpg', role: '过程参考', isKeyFrame: true },
      { mediaType: 'image', rel: '田父_脸部特写.png', role: '脸部特写' },
    ],
  };
  const r1 = auditBoundImageRefs([kfWithFace]);
  assert.deepEqual(r1.errors, []);
  assert.match(r1.warnings.join('\n'), /\[全能参考双场景提醒\]/u);
  assert.match(r1.warnings.join('\n'), /\[全能参考小脸抢权提醒\]/u);

  // 纯无人桌面布局图不报双场景与小脸抢权
  const unmannedDesktop = {
    seg: 'EP13-S09',
    mode: 'omni2Video',
    refs: [
      { mediaType: 'image', rel: 'LOC_A11_小院空景_2K.png', role: '空景' },
      { mediaType: 'image', rel: 'REF_LAYOUT_E13_S09_纯桌面布局_2K.png', role: '布局参考' },
      { mediaType: 'image', rel: '田啸_脸部特写.png', role: '脸部特写' },
    ],
  };
  const r2 = auditBoundImageRefs([unmannedDesktop]);
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.warnings, []);

  // 锁帧模式不报全能参考提醒
  const locked = {
    seg: 'EP13-H01',
    mode: 'frame2Video',
    refs: [
      { mediaType: 'image', rel: 'KF_E13_H01_START.png', role: '首帧', isKeyFrame: true },
      { mediaType: 'image', rel: 'KF_E13_H01_END.png', role: '尾帧', isKeyFrame: true },
    ],
  };
  const r3 = auditBoundImageRefs([locked]);
  assert.deepEqual(r3.errors, []);
  assert.deepEqual(r3.warnings, []);

  // 原 checkCastImages 跳过 isKeyFrame 逻辑保持不变：仅有 isKeyFrame 图不能替代角色脸特母版
  const castCheck = auditBoundImageRefs([{
    seg: 'EP13-S99',
    mode: 'omni2Video',
    onScreenCast: [{ asset_id: 'PJ901-CHAR-001', closeUpFace: true }],
    refs: [
      { mediaType: 'image', asset_id: 'PJ901-CHAR-001', rel: 'KF_E13_S99_起幅.png', role: '脸部特写', isKeyFrame: true },
    ],
  }]);
  assert.match(castCheck.errors.join(' '), /PJ901-CHAR-001 脸部特写 缺失/u);
});

test('auditSequenceDirecting 与 auditStoryboardProject：omni 相邻复用带人图只发 warning，纯无人不报，锁帧保持 P0', t => {
  const sharedHuman = { mediaType: 'image', rel: 'KF_E13_S1B_夜宴.jpg', role: '过程参考', sha256: '1'.repeat(64) };
  const sharedUnmanned = { mediaType: 'image', rel: 'REF_LAYOUT_E13_S09_无人纯桌面.png', role: '布局参考', sha256: '2'.repeat(64) };

  const omniHumanItems = [
    { seg: 'EP13-S02A', mode: 'omni2Video', duration: 5, prompt: '5秒，16:9，720p。', refs: [sharedHuman] },
    { seg: 'EP13-S02B', mode: 'omni2Video', duration: 5, prompt: '5秒，16:9，720p。', refs: [sharedHuman] },
  ];
  const rHuman = auditSequenceDirecting(omniHumanItems.map(it => ({ seg: it.seg })), omniHumanItems);
  assert.deepEqual(rHuman.errors, []);
  assert.match(rHuman.warnings.join('\n'), /\[相邻镜复用带人构图参考提醒\]/u);

  const omniUnmannedItems = [
    { seg: 'EP13-S09A', mode: 'omni2Video', duration: 5, prompt: '5秒，16:9，720p。', refs: [sharedUnmanned] },
    { seg: 'EP13-S09B', mode: 'omni2Video', duration: 5, prompt: '5秒，16:9，720p。', refs: [sharedUnmanned] },
  ];
  const rUnmanned = auditSequenceDirecting(omniUnmannedItems.map(it => ({ seg: it.seg })), omniUnmannedItems);
  assert.deepEqual(rUnmanned.errors, []);
  assert.ok(!rUnmanned.warnings.some(w => w.includes('相邻镜复用带人构图参考提醒')));

  const lockedItems = [
    { seg: 'EP13-S10A', mode: 'firstframe2Video', duration: 4, prompt: '4秒，16:9，720p。', refs: [{ mediaType: 'image', rel: 'KF_E13_S10_START.png', role: '首帧', sha256: '3'.repeat(64) }] },
    { seg: 'EP13-S10B', mode: 'firstframe2Video', duration: 4, prompt: '4秒，16:9，720p。', refs: [{ mediaType: 'image', rel: 'KF_E13_S10_START.png', role: '首帧', sha256: '3'.repeat(64) }] },
  ];
  const rLocked = auditSequenceDirecting(lockedItems.map(it => ({ seg: it.seg })), lockedItems);
  assert.match(rLocked.errors.join('\n'), /\[相邻镜复用相同首帧阻断P0\]/u);

  // auditStoryboardDirecting 端到端也能触发全能参考 P1 提醒
  const dir = tempDir(t);
  const projReport = auditStoryboardDirecting({
    projectDir: dir,
    preloadedItems: [{
      seg: 'EP15-S09',
      mode: 'omni2Video',
      duration: 5,
      prompt: '5秒，16:9，720p。参考 @图片1 空景、@图片2 过程参考、@图片3 脸部特写。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', rel: 'LOC-B10_演播室空景_2K.png', role: '空景' },
        { mediaType: 'image', rel: 'KF_E13_02_沙发三人.jpg', role: '过程参考' },
        { mediaType: 'image', rel: '田父_脸部特写.png', role: '脸部特写' },
      ],
    }],
  });
  assert.match(projReport.警告.join('\n'), /\[全能参考双场景提醒\]/u);
  assert.match(projReport.警告.join('\n'), /\[全能参考小脸抢权提醒\]/u);
});

test('带人 REF_LAYOUT 提示词写背景空无一人不得误豁免双锁；导演表纯文字起幅/尾幅冲突必拦', t => {
  const catalog = { characters: ['田啸'], props: [] };
  const humanStreet = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S19',
      label: 'REF_LAYOUT_E13_S19 街头定调图',
      prompt: '16:9 田啸站在空无一人的雪街中央抬头凝望，街道无人。',
      refs: [{ file: 'LOC_B14_雪街空景_2K.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.match(humanStreet.errors.join(' '), /KF角色参考不全.*田啸.*脸部特写/u);

  const unmannedTitle = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 无人纯桌面布局',
      prompt: '16:9 纯桌面摆放石墩与陶碗。',
      refs: [{ file: 'LOC_A11_小院空景_2K.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.deepEqual(unmannedTitle.errors, []);

  // 导演表纯文字 REF_LAYOUT_E13_S09 起幅 / 过程参考 REF_LAYOUT_E13_S09 起幅 / 带逗号绕过必须被美术联检拦截
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'layout.png'), pngA);
  const sheet = [
    '# 第 13 集',
    '## REF_LAYOUT_E13_S09 无人纯桌面布局',
    '成图 · [实图](layout.png)',
    '```text',
    '纯桌面。',
    '```',
  ].join('\n');
  for (const cell of [
    'REF_LAYOUT_E13_S09 起幅',
    '过程参考 REF_LAYOUT_E13_S09 起幅',
    '[REF_LAYOUT_E13_S09](layout.png) 尾幅',
    '[REF_LAYOUT_E13_S09](layout.png)，首帧',
  ]) {
    const directorMarkdown = `# 第 13 集\n| 段号 | 参考取舍 |\n|---|---|\n| E13-S09 | ${cell} |`;
    const rep = auditKeyframeImageGenNodes({ projectDir: dir, text: sheet, directorMarkdown });
    assert.match(rep.errors.join(' '), /REF_LAYOUT 布局图不得声明为起幅或尾幅/u, cell);
  }

  // 并列 KF_E13_S09_START 起幅、REF_LAYOUT_E13_S09 布局参考 及 免首帧挂 REF_LAYOUT 不得误杀
  const sheetWithKf = [
    '# 第 13 集',
    '## KF_E13_S09_START 起幅',
    '成图 · [实图](layout.png)',
    '```text',
    '桌面。',
    '```',
    '## REF_LAYOUT_E13_S09 无人纯桌面布局',
    '成图 · [实图](layout.png)',
    '```text',
    '纯桌面。',
    '```',
  ].join('\n');
  for (const cell of [
    'KF_E13_S09_START 起幅、REF_LAYOUT_E13_S09 布局参考',
    'KF_E13_S09_START 起幅 / REF_LAYOUT_E13_S09 布局参考',
    '免首帧挂 REF_LAYOUT_E13_S09 布局参考',
  ]) {
    const directorMarkdown = `# 第 13 集\n| 段号 | 参考取舍 |\n|---|---|\n| E13-S09 | ${cell} |`;
    const rep = auditKeyframeImageGenNodes({ projectDir: dir, text: sheetWithKf, directorMarkdown });
    assert.ok(!rep.errors.some(e => e.includes('REF_LAYOUT 布局图不得声明为起幅或尾幅')), cell + ': ' + rep.errors.join(' '));
  }

  // 空白 ## REF_LAYOUT_E13_S09 也能被识别并报空出图项
  const emptyLayoutRep = auditKeyframeImageGenNodes({
    projectDir: dir,
    text: '# 第 13 集\n## REF_LAYOUT_E13_S09\n',
  });
  assert.match(emptyLayoutRep.errors.join(' '), /空出图项.*REF_LAYOUT_E13_S09/u);
});

test('P1 回归：isUnmannedLayoutItem 防标题短路、collapsed 过滤、NON_PROP 防穿透、classifyOmni 边界与 6b 不漏报', t => {
  // 1) 标题含桌面布局但正文正向描写田啸且无角色图 -> 必须拦双锁；仅“田啸的碗”或画外 -> 放行
  const catalog = { characters: ['田啸'], props: [] };
  const bypassAttempt = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 桌面布局',
      prompt: '纯桌面布局。田啸坐在桌前低头盯碗。',
      refs: [{ file: 'LOC_A11_小院空景_2K.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.match(bypassAttempt.errors.join(' '), /KF角色参考不全.*田啸.*脸部特写/u);

  const possessiveOnly = auditKeyframeImageGenNodes({
    catalog,
    items: [{
      id: 'REF_LAYOUT_E13_S09',
      label: 'REF_LAYOUT_E13_S09 桌面布局',
      prompt: '纯桌面布局，桌上摆着田啸的碗与木勺。',
      refs: [{ file: 'LOC_A11_小院空景_2K.png', tag: '@图片1' }],
      tagStyle: 'oiioii',
    }],
  });
  assert.deepEqual(possessiveOnly.errors, []);

  // 2) auditStoryboardDirecting 对 collapsed: true 的历史镜不发全能参考提醒
  const dir = tempDir(t);
  const collapsedRep = auditStoryboardDirecting({
    projectDir: dir,
    preloadedItems: [{
      seg: 'EP15-S09',
      mode: 'omni2Video',
      collapsed: true,
      duration: 5,
      prompt: '5秒，16:9，720p。',
      refs: [
        { mediaType: 'image', rel: 'LOC-B10_演播室空景_2K.png', role: '空景' },
        { mediaType: 'image', rel: 'KF_E13_02_沙发三人.jpg', role: '过程参考' },
        { mediaType: 'image', rel: '田父_脸部特写.png', role: '脸部特写' },
      ],
    }],
  });
  assert.ok(!collapsedRep.警告.some(w => w.includes('全能参考')));

  // 3) REF_LAYOUT_E13_S09_纯桌面道具布局.png 不穿透 NON_PROP_ASSET_RE 误报同集疑似漏挂道具
  const propLeakCheck = auditSequenceDirecting(
    [{ seg: 'EP13-S09' }, { seg: 'EP13-S10' }],
    [
      {
        seg: 'EP13-S09',
        mode: 'omni2Video',
        duration: 5,
        prompt: '5秒，16:9，720p。桌面摆放陶碗。',
        refs: [{ mediaType: 'image', rel: 'REF_LAYOUT_E13_S09_纯桌面道具布局.png', role: '布局参考' }],
      },
      {
        seg: 'EP13-S10',
        mode: 'omni2Video',
        duration: 5,
        prompt: '5秒，16:9，720p。镜头切回纯桌面布局。',
        refs: [{ mediaType: 'image', rel: 'LOC_A11_小院空景_2K.png', role: '空景' }],
      },
    ],
  );
  assert.ok(!propLeakCheck.warnings.some(w => w.includes('疑似漏挂道具')));

  // 4) classifyOmniImageRef 边界与 channel/image2Video 过滤
  const faceLoose = auditBoundImageRefs([{
    seg: 'EP13-S01',
    mode: 'omni2Video',
    refs: [
      { mediaType: 'image', rel: 'KF_E13_S05_田啸看UI01面板.png', role: '过程参考' },
      { mediaType: 'image', rel: '田啸-脸部特写.png', role: '田啸脸部特写' },
    ],
  }]);
  assert.match(faceLoose.warnings.join('\n'), /\[全能参考小脸抢权提醒\]/u);

  const emptyBoxHuman = auditBoundImageRefs([{
    seg: 'EP15-S03',
    mode: 'omni2Video',
    refs: [
      { mediaType: 'image', rel: 'KF_E15_S03_田啸盯空箱.png', role: '过程参考' },
      { mediaType: 'image', rel: '田啸_脸部特写.png', role: '脸部特写' },
    ],
  }]);
  assert.match(emptyBoxHuman.warnings.join('\n'), /\[全能参考小脸抢权提醒\]/u);

  const desktopUnmanned = auditBoundImageRefs([{
    seg: 'EP13-S09',
    mode: 'omni2Video',
    refs: [
      { mediaType: 'image', rel: 'LOC_A11_小院空景_2K.png', role: '空景' },
      { mediaType: 'image', rel: 'REF_LAYOUT_E13_S09_无人桌面道具布局.png', role: '布局参考' },
    ],
  }]);
  assert.ok(!desktopUnmanned.warnings.some(w => w.includes('双场景提醒')));

  const magiSkipped = auditBoundImageRefs([{
    seg: 'EP13-S09',
    channel: 'oiioii_magi2',
    modelLabel: 'OiiOii Magi-2',
    refs: [
      { mediaType: 'image', rel: 'LOC_A11_小院空景_2K.png', role: '空景' },
      { mediaType: 'image', rel: 'KF_E13_02_沙发三人.jpg', role: '过程参考' },
      { mediaType: 'image', rel: '田父_脸部特写.png', role: '脸部特写' },
    ],
  }]);
  assert.deepEqual(magiSkipped.warnings, []);

  const i2vSkipped = auditBoundImageRefs([{
    seg: 'EP13-S09',
    mode: 'image2Video',
    refs: [
      { mediaType: 'image', rel: 'LOC_A11_小院空景_2K.png', role: '空景' },
      { mediaType: 'image', rel: 'KF_E13_02_沙发三人.jpg', role: '过程参考' },
    ],
  }]);
  assert.deepEqual(i2vSkipped.warnings, []);

  // 5) 6b：相邻镜各有不同主首帧（未显式写 mode 走步骤 6，prevPrimary && curPrimary 均非空但不等），共用同一张带人 REF_LAYOUT 时仍发 warning
  const sharedLayout = { mediaType: 'image', rel: 'REF_LAYOUT_E13_S18_三人站位.png', role: '布局参考', sha256: '9'.repeat(64) };
  const diffPrimarySameLayout = auditSequenceDirecting(
    [{ seg: 'EP13-S18A' }, { seg: 'EP13-S18B' }],
    [
      {
        seg: 'EP13-S18A',
        duration: 5,
        prompt: '5秒，16:9，720p。',
        refs: [
          { mediaType: 'image', rel: 'KF_E13_S18A_START.png', role: '首帧', sha256: '7'.repeat(64) },
          sharedLayout,
        ],
      },
      {
        seg: 'EP13-S18B',
        duration: 5,
        prompt: '5秒，16:9，720p。',
        refs: [
          { mediaType: 'image', rel: 'KF_E13_S18B_START.png', role: '首帧', sha256: '8'.repeat(64) },
          sharedLayout,
        ],
      },
    ],
  );
  assert.equal(diffPrimarySameLayout.errors.length, 0);
  assert.match(diffPrimarySameLayout.warnings.join('\n'), /\[相邻镜复用带人构图参考提醒\]/u);
});

test('导演备镜保留历史路径，按停用起集过滤候选图', t => {
  const root = tempDir(t);
  const ws = path.join(root, '生产过程/制作准备/Toonflow工作区');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(path.join(root, '配置'));
  const 图源 = {};
  for (const [name, start] of [['旧副本', 1], ['旧道具', 3], ['现用', null]]) {
    const file = path.join(ws, name + '.png');
    fs.writeFileSync(file, name);
    if (start) 图源[name] = { 路径: path.relative(root, file), sha256: SHA(Buffer.from(name)), 停用起集: start };
  }
  fs.writeFileSync(path.join(root, '配置/美术取用.json'), JSON.stringify({ 图源 }));
  fs.copyFileSync(path.join(ws, '旧道具.png'), path.join(ws, '副本.png'));
  fs.writeFileSync(path.join(ws, '同尺寸.png'), '新道具');
  const scan = epNum => scanProjectDirectorAssets(root, [], ws, { epNum }, true).files.map(f => f.base).sort();
  assert.deepEqual(scan(2), ['副本.png', '同尺寸.png', '旧道具.png', '现用.png']);
  assert.deepEqual(scan(3), ['同尺寸.png', '现用.png']);
  assert.equal(fs.readdirSync(ws).length, 5);
});

test('导演备镜 scanProjectDirectorAssets 与 核对分集复用 真实识别 REF_LAYOUT 前缀与旧数告警', t => {
  const root = tempDir(t);
  const pid = 'PJREF01';
  初始化(root, { 项目: pid, 名称: '布局图复用验证', 画幅: '16:9' });
  const projDir = path.join(root, '项目', pid);
  const ws = path.join(projDir, '生产过程/制作准备/Toonflow工作区');
  const write = (abs, body) => {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };
  const draft = '# 第2集\n## 场 1｜石桌\n桌上摆着老干爹。\n**甲〔开口〕**　开吃。\n## 集末状态\n余额 500。';
  const prev = '# 第1集\n## 场 1｜门前\n他回屋。\n## 集末状态\n余额 500。';
  write(path.join(projDir, '当前.md'), draft);
  write(path.join(projDir, '上集.md'), prev);
  write(path.join(ws, '03_资产/旧帧/新第2集_1.0.0/REF_LAYOUT_E02_S01_桌面布局.png'), pngA);
  // 独立字节 + 合规数字标签，真正触发 L368 旧数告警且保留 S02 镜号
  write(path.join(ws, '03_资产/旧帧/新第2集_1.0.0/REF_LAYOUT_E02_S02_余额999.png'), pngB);
  // 第 1 集含关键词老干爹，真正走到 L283 的 REF_LAYOUT 排除分支
  write(path.join(ws, '03_资产/新第1集_1.0.0/REF_LAYOUT_E01_S01_老干爹.png'), Buffer.concat([pngA, Buffer.from('diff')]));

  const assets = scanProjectDirectorAssets(projDir, [{ speaker: '甲', categories: ['画内开口'] }], ws, { epNum: 2 });
  assert.equal(assets.kfAssetCount, 3);

  运行项目(root, pid, true, ctx => {
    const sc = 登记(ctx, { 类型: 'SC', 标题: '第2集' }).资产编号;
    保存(ctx, {
      资产编号: sc,
      版本号: '1.0.0',
      资产正文对象: { project_id: pid, asset_id: sc, type: 'SC', version: '1.0.0', refs: [], data: { content: draft.replace('500', '999') } },
    });
    保存(ctx, {
      资产编号: sc,
      版本号: '1.1.0',
      资产正文对象: { project_id: pid, asset_id: sc, type: 'SC', version: '1.1.0', refs: [], data: { content: draft } },
    });
    采用版本(ctx, { 资产编号: sc, 版本号: '1.1.0', 依据: '测试' });
  });
  const prep = 运行项目(root, pid, false, ctx => 生成导演备镜包(ctx, { 剧本: '当前.md', 上集剧本: '上集.md' }));
  const notes = prep.复用核对.待核.join('\n');
  assert.match(notes, /未定位场次的旧帧.*REF_LAYOUT_E02/u);
  assert.match(notes, /REF_LAYOUT_E02_S02 文件名命中旧数.*999/u);
  assert.ok(!prep.复用核对.候选.some(c => /REF_LAYOUT_E01/u.test(c.路径)));
});

test('复盘回归：现网形象或场景参考不误报空景、主角正面脸特识别、Toonflow全能参考开启与引用共存', t => {
  // 1) 形象或场景参考 + 脸特不得误判为空景；主角正面脸部特写_候选v4 必须命中脸特
  const tianFace = classifyOmniImageRef({ mediaType: 'image', rel: '03_资产/田啸_正面脸部特写_候选v4.png', role: '形象或场景参考' });
  assert.equal(tianFace.isFaceCloseUp, true);
  assert.equal(tianFace.isEmptyScene, false);
  const whiteBgBody = classifyOmniImageRef({ mediaType: 'image', rel: '03_资产/田啸_正面全身_面部模糊.png', role: '角色正面（纯白背景）' });
  assert.equal(whiteBgBody.isEmptyScene, false);
  const mannedDesert = classifyOmniImageRef({ mediaType: 'image', rel: 'KF_E13_S19_田啸独站无人雪街.png', role: '过程参考' });
  assert.equal(mannedDesert.isUnmannedLayout, false);
  const compWithUi = classifyOmniImageRef({ mediaType: 'image', rel: 'KF_E13_S05_田啸看面板.png', role: '过程参考（含UI界面）' });
  assert.equal(compWithUi.isCompositeRef, true);

  // 2) Toonflow Seedance 2.5 多参考开启双场景与小脸抢权预警，Magi-2 排除
  assert.equal(isOmniReferenceMode({ channel: 'toonflow_seedance25' }), true);
  assert.equal(isOmniReferenceMode({ channel: 'oiioii_magi2', modelLabel: 'OiiOii Magi-2' }), false);
  assert.equal(isOmniReferenceMode({ mode: 'FIRSTFRAME2VIDEO' }), false);
  const tfWarn = auditBoundImageRefs([{
    seg: 'EP15-S01',
    channel: 'toonflow_seedance25',
    refs: [
      { mediaType: 'image', rel: 'KF_E15_01_雪原营地.png', role: '过程参考' },
      { mediaType: 'image', rel: '田啸_正面脸部特写_候选v4.png', role: '形象或场景参考' },
    ],
  }]);
  assert.match(tfWarn.warnings.join('\n'), /\[全能参考小脸抢权提醒\]/u);
  assert.doesNotMatch(tfWarn.warnings.join('\n'), /\[全能参考双场景提醒\]/u);

  // 3) activeSlots 允许同镜两张 reference 并存，通用无人 REF_LAYOUT 可跨镜复用
  const dir = tempDir(t);
  const revFile = path.join(dir, STILL_REVIEW_REL);
  fs.mkdirSync(path.dirname(revFile), { recursive: true });
  const shaLayout = SHA(pngA);
  const shaProc = SHA(pngB);
  const shaStart = SHA(Buffer.concat([pngA, Buffer.from('s')]));
  fs.writeFileSync(revFile, JSON.stringify({
    records: [
      { sha256: shaLayout, status: 'approved', reviewer: '甲', evidence: '核桌面道具', episode: 'EP16', shot: 'S03', position: 'reference' },
      { sha256: shaProc, status: 'approved', reviewer: '甲', evidence: '核站位', episode: 'EP16', shot: 'S03', position: 'reference' },
      { sha256: shaStart, status: 'approved', reviewer: '甲', evidence: '核首帧', episode: 'EP16', shot: 'S04', position: 'start' },
      { sha256: SHA(Buffer.concat([pngB, Buffer.from('g')])), status: 'approved', reviewer: '甲', evidence: '通用无人布局' },
    ],
  }));
  const reviews = 读取静帧验收记录(dir);
  assert.equal(匹配静帧验收(reviews, shaLayout, { episode: 16, seg: 'S03', role: '布局参考' }).validApproved, true);
  assert.equal(匹配静帧验收(reviews, shaProc, { episode: 16, seg: 'S03', role: '过程参考' }).validApproved, true);
  assert.equal(
    匹配静帧验收(reviews, SHA(Buffer.concat([pngB, Buffer.from('g')])), { episode: 16, seg: 'S04', role: '布局参考' }).validApproved,
    true,
  );

  // 4) REF_LAYOUT 标题冲突无导演表直接拦截；0-KF 纯原子整单不误杀
  const conflictTitle = auditKeyframeImageGenNodes({
    text: '# 第16集\n## REF_LAYOUT_E16_S03 首帧\n```text\n空木桌\n```',
    onlyPending: true,
  });
  assert.match(conflictTitle.errors.join('\n'), /\[KF用途冲突\]/u);
  const pureAtomicSheet = auditKeyframeImageGenNodes({
    text: '# 第16集\n- 核验范围：整单\n## LOC-001 空景\n```text\n木屋空景\n```',
    directorMarkdown: '# 第16集\n| 段号 | 参考取舍 |\n|---|---|\n| S01 | 空景+脸特 |',
  });
  assert.deepEqual(pureAtomicSheet.errors, []);

  // 5) 跨模式 6b：firstframe2Video 紧邻 omni2Video 共用带人构图仍预警
  const crossMode = auditSequenceDirecting(
    [{ seg: 'EP16-S01' }, { seg: 'EP16-S02' }],
    [
      {
        seg: 'EP16-S01',
        mode: 'firstframe2Video',
        duration: 5,
        prompt: '5秒，16:9，720p。',
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_双人.png', role: '首帧', sha256: 'c'.repeat(64) }],
      },
      {
        seg: 'EP16-S02',
        mode: 'omni2Video',
        duration: 5,
        prompt: '5秒，16:9，720p。',
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_双人.png', role: '过程参考', sha256: 'c'.repeat(64) }],
      },
    ],
  );
  assert.equal(crossMode.errors.length, 0);
  assert.match(crossMode.warnings.join('\n'), /\[相邻镜复用带人构图参考提醒\]/u);

  // 6) loadStoryboardItems 从派生 oiioii_drafts_result 读回 refRoles/mode 不触发假 P0
  const oiDir = path.join(dir, 'OiiOii短段手点入口_EP16');
  fs.mkdirSync(oiDir, { recursive: true });
  fs.writeFileSync(path.join(oiDir, 'oiioii_composition.json'), JSON.stringify({
    nodes: [
      { client_id: 'c1', title: 'EP16-S01', prompt: '5秒，16:9，720p。', generation_config: { duration: 5, resolution: '720p', mcp_method_name: 'generate_video_wan' }, references: [{ kind: 'media', media_type: 'image', uri: 'hogi://1' }] },
      { client_id: 'c2', title: 'EP16-S02', prompt: '5秒，16:9，720p。', generation_config: { duration: 5, resolution: '720p', mcp_method_name: 'generate_video_wan' }, references: [{ kind: 'media', media_type: 'image', uri: 'hogi://1' }] },
    ],
  }));
  fs.writeFileSync(path.join(oiDir, 'oiioii_drafts_result.json'), JSON.stringify({
    mapping: [
      { client_id: 'c1', seg: 'EP16-S01', mode: 'omni2Video', refLocalPaths: ['KF_E16_01_双人.png'], refRoles: ['过程参考'], refHasCharacters: [true], refCharacterIds: [['CHAR-001', 'CHAR-002']] },
      { client_id: 'c2', seg: 'EP16-S02', mode: 'omni2Video', refLocalPaths: ['KF_E16_01_双人.png'], refRoles: ['过程参考'], refHasCharacters: [true] },
    ],
  }));
  const loaded = loadStoryboardItems(dir, path.join(oiDir, 'oiioii_composition.json'));
  assert.equal(loaded.items[0].refs[0].isKeyFrame, false);
  assert.equal(loaded.items[0].refs[0].role, '过程参考');
  assert.deepEqual(loaded.items[0].refs[0].characterIds, ['CHAR-001', 'CHAR-002']);
  assert.equal(loaded.items[0].mode, 'omni2Video');

  // 7) 导演底层排雷回归：3人常规开口动词 subjectCount=3、音色内联词触发同源冲突与静音冲突、混合声态有效语速不混算 OS
  const sig3 = 扫描镜头导演信号({
    seg: 'EP16-S05',
    duration: 6,
    prompt: '6 秒，16:9，720p。张三说道：“走。”李四问道：“哪去？”王五喊道：“快！”',
  });
  assert.equal(sig3.subjectCount, 3);
  const voiceInlineRec = reconcileScriptWithStoryboard(
    '## 场 1\n**林岚〔开口〕**　等等。\n**陈海〔开口〕**　快走。',
    [{
      seg: 'S01',
      duration: 6,
      prompt: '林岚以 @音频1 清脆克制青年女声微带急切 [画内开口]：“等等。”\n陈海以 @音频1 低沉青年男声 [画内开口]：“快走。”',
      refs: [{ mediaType: 'audio', tag: '@音频1', uri: 'hogi://audio/1' }],
    }],
  );
  assert.match(voiceInlineRec.voiceBindingErrors.join('\n'), /同源音色冲突P0/u);
  const mutedInline = analyzeShotDirectingRisks({
    seg: 'S01',
    duration: 5,
    prompt: '全程无人声。林岚以 @音频1 清脆克制青年女声 [画内开口]：“等等。”',
    refs: [{ mediaType: 'audio', tag: '@音频1', uri: 'hogi://audio/1' }],
  });
  assert.match(mutedInline.errors.join('\n'), /直出人声与静音冲突P0/u);
  const mixedSpeech = analyzePromptSpeechRate(
    '5 秒，16:9，720p。林岚 [画内开口]：“等等。”陈海 [闭口心声]：“这一大段内心独白其实不应该被计入画内开口吞尾语速分子当中才对啊！”',
    5,
  );
  assert.equal(mixedSpeech.effectiveOnCamRate, null);
  assert.doesNotMatch(mixedSpeech.warnings.join('\n'), /画内净窗吞尾提醒/u);

  // 8) 12–19s 显式多拍打包镜不误报 [短镜偏长]，但仍检 ≥3 角开口拆短红线
  const pack14 = 扫描镜头导演信号({
    seg: 'EP16-S06',
    duration: 14,
    channel: 'oiioii_happywan',
    prompt: '14 秒，16:9，720p。第一镜：林岚走入房间。' + '描写。'.repeat(330) + '第二镜：硬切，陈海回头接话。',
  });
  assert.doesNotMatch(pack14.warnings.join('\n'), /\[短镜偏长\]/u);
  const pack14Three = 扫描镜头导演信号({
    seg: 'EP16-S07',
    duration: 14,
    channel: 'oiioii_happywan',
    prompt: '14 秒，16:9，720p。张三 [画内开口]：“走。”李四 [画内开口]：“好。”王五 [画内开口]：“慢。”',
  });
  assert.match(pack14Three.warnings.join('\n'), /长段触发拆短红线/u);
});

test('二轮复盘回归：Toonflow videoMode、分类路径与hasCharacter、非角色资产排除、否定锁词、quote保护、OS标准化与6b尾帧跳过', t => {
  // 1) Toonflow 原生能力数组字符串 data.mode 不屏蔽 P0 邻镜同首帧检查，且 loadStoryboardItems 优先读取 videoMode
  const dir = tempDir(t);
  const tfPath = path.join(dir, 'canvas.json');
  fs.writeFileSync(tfPath, JSON.stringify({
    toonflowCanvas: true,
    nodes: [
      {
        id: 'vg1',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP16-S01｜起势',
          mode: '["imageReference:30","audioReference:10"]',
          videoMode: 'firstframe2Video',
          duration: 5,
          resolution: '720p',
          refRoles: ['首帧'],
          prompt: '5秒，16:9，720p。',
          referenceOrder: { in: [] },
        },
      },
      {
        id: 'vg2',
        type: 'remote-videoGenerationNode',
        data: {
          label: 'EP16-S02｜延续',
          mode: '["imageReference:30","audioReference:10"]',
          duration: 5,
          resolution: '720p',
          refRoles: ['首帧'],
          prompt: '5秒，16:9，720p。',
          referenceOrder: { in: [] },
        },
      },
    ],
    edges: [],
  }));
  const tfLoaded = loadStoryboardItems(dir, tfPath);
  assert.equal(tfLoaded.items[0].mode, 'firstframe2Video');
  assert.equal(tfLoaded.items[1].mode, undefined);
  assert.equal(isOmniReferenceMode({ rawData: { mode: '["imageReference:30"]', videoMode: 'firstframe2Video' } }), false);
  assert.equal(isOmniReferenceMode({ rawData: { mode: '["imageReference:30"]' } }), true);

  const dupWithNativeMode = auditSequenceDirecting(
    [{ seg: 'EP16-S01' }, { seg: 'EP16-S02' }],
    [
      {
        seg: 'EP16-S01',
        duration: 5,
        rawData: { mode: '["imageReference:30","audioReference:10"]' },
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_START.png', role: '首帧', sha256: 'a'.repeat(64) }],
      },
      {
        seg: 'EP16-S02',
        duration: 5,
        rawData: { mode: '["imageReference:30","audioReference:10"]' },
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_START.png', role: '首帧', sha256: 'a'.repeat(64) }],
      },
    ],
  );
  assert.match(dupWithNativeMode.errors.join('\n'), /相邻镜复用相同首帧阻断P0/u);

  // 2) classifyOmniImageRef 优先 rel 且尊重 hasCharacter: true
  const effInfo = classifyOmniImageRef({ rel: '03_资产/技能特效关键帧/KF_E16_效应.png', file: 'KF_E16_效应.png', role: '过程参考' });
  assert.equal(effInfo.isEffectOrLocalProp, true);
  assert.equal(effInfo.isCompositeRef, false);
  const explicitHuman = classifyOmniImageRef({ rel: 'REF_LAYOUT_E16_S03_无人街道.png', hasCharacter: true, role: '布局参考' });
  assert.equal(explicitHuman.isUnmannedLayout, false);

  // 3) 非角色资产 UI/LOC 不误判为角色参考（无人桌面布局挂 UI18/LOC 仍豁免人物双锁）
  const unmannedWithUi = auditKeyframeImageGenNodes({
    catalog: { characters: ['田啸', '菲儿'], props: [] },
    items: [{
      id: 'REF_LAYOUT_E16_S04',
      label: 'REF_LAYOUT_E16_S04 无人纯桌面布局',
      prompt: '纯桌面摆放。',
      refs: [
        { file: 'LOC_雪原林海空景.png', tag: '@图片1' },
        { file: 'UI18_区域消息_田啸收菲儿.png', tag: '@图片2' },
      ],
      tagStyle: 'oiioii',
    }],
  });
  assert.deepEqual(unmannedWithUi.errors, []);

  // 4) 否定锁词与相邻 REF_LAYOUT + KF_START 导演表参考取舍不误拦
  assert.equal(framePosition('REF_LAYOUT_E13_S09 布局参考（免首帧）'), 'reference');
  assert.equal(stripNegatedLockWords('不可作首帧、不得作尾帧、不能挂起幅').includes('首帧'), false);
  assert.equal(stripNegatedLockWords('不可作首帧、不得作尾帧、不能挂起幅').includes('尾帧'), false);
  assert.equal(inferRefIsKeyFrame({ role: '布局参考', rel: 'KF_E16_S01.png', mode: 'omni2Video', mediaType: 'image' }), false);
  assert.equal(inferRefIsKeyFrame({ role: '首帧', rel: 'a.wav', mode: 'firstframe2Video', mediaType: 'audio' }), false);

  const imgFile = path.join(dir, 'layout2.png');
  fs.writeFileSync(imgFile, pngA);
  const adjSheet = [
    '# 第 13 集',
    '## REF_LAYOUT_E13_S09 无人纯桌面布局',
    '成图 · [实图](layout2.png)',
    '```text',
    '纯桌面。',
    '```',
    '## KF_E13_S09_START 起幅',
    '成图 · [实图](layout2.png)',
    '```text',
    '起幅。',
    '```',
  ].join('\n');
  const adjRep = auditKeyframeImageGenNodes({
    projectDir: dir,
    text: adjSheet,
    directorMarkdown: '# 第 13 集\n| 段号 | 参考取舍 |\n|---|---|\n| E13-S09 | REF_LAYOUT_E13_S09 布局参考，首帧 KF_E13_S09_START |',
  });
  assert.ok(!adjRep.errors.some(e => e.includes('REF_LAYOUT 布局图不得声明为起幅或尾幅')), adjRep.errors.join(' '));

  // 5) speechScanText 保护含“不要/不得”的对白引号，后续说话人不被吃掉
  const quoteProtectSig = 扫描镜头导演信号({
    seg: 'EP16-S08',
    duration: 12,
    channel: 'oiioii_happywan',
    prompt: '12 秒，16:9，720p。张三 [画内开口]：“不要慌！”李四 [画内开口]：“好。”王五 [画内开口]：“快走。”',
  });
  assert.match(quoteProtectSig.warnings.join('\n'), /3角开口防串音/u);

  // 6) analyzePromptSpeechRate 内置标准化〔闭口心声〕与〔开口〕，且 pauseMarks 不计 OS 停顿
  const osBurst = analyzePromptSpeechRate('2 秒，16:9，720p。甲〔闭口心声〕：“一二三四五六七八九十甲乙丙丁戊己”', 2);
  assert.equal(osBurst.totalSpokenChars, 16);
  assert.match(osBurst.warnings.join('\n'), /全镜物理爆窗P0/u);
  const osPause = analyzePromptSpeechRate('6 秒，16:9，720p。甲 [画内开口]：“走……快走！”乙 [闭口心声]：“别动……等等——看清楚！”', 6);
  assert.equal(osPause.pauseMarksCount, 1);

  // 7) 6b 跳过前镜尾帧续接（合法 omni2Video 延续）
  const tailCont = auditSequenceDirecting(
    [{ seg: 'EP16-S01' }, { seg: 'EP16-S02' }],
    [
      {
        seg: 'EP16-S01',
        mode: 'omni2Video',
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_END_双人.png', role: '尾帧', sha256: 'b'.repeat(64) }],
      },
      {
        seg: 'EP16-S02',
        mode: 'omni2Video',
        refs: [{ mediaType: 'image', rel: 'KF_E16_S01_END_双人.png', role: '过程参考', hasCharacter: true, sha256: 'b'.repeat(64) }],
      },
    ],
  );
  assert.ok(!tailCont.warnings.some(w => w.includes('相邻镜复用带人构图参考提醒')));

  // 8) 导演表核验将裸「左：｜中：｜右：」视作未填
  const dirCheckEmpty = auditDirectorSheet({
    complex: true,
    markdown: [
      '| 段号 | 观众看谁 | 可见变化 | 交给下一镜 | 声源 |',
      '|---|---|---|---|---|',
      '| S01 | 田啸 | 起身 | 切走 | 现场 |',
      '| 场次 | 固定地标 | 主光 | 观察侧 |',
      '|---|---|---|---|',
      '| 场 1 | 左：｜中：｜右： | | |',
    ].join('\n'),
  });
  assert.equal(dirCheckEmpty.metrics.spaces, 0);
  const dirCheckPartial = auditDirectorSheet({
    complex: true,
    markdown: [
      '| 段号 | 观众看谁 | 可见变化 | 交给下一镜 | 声源 |',
      '|---|---|---|---|---|',
      '| S01 | 田啸 | 起身 | 切走 | 现场 |',
      '| 场次 | 固定地标 | 主光 | 观察侧 |',
      '|---|---|---|---|',
      '| 场 1 | 左：｜中：｜右： | 窗光 | 左侧 |',
    ].join('\n'),
  });
  assert.match(dirCheckPartial.warnings.join('\n'), /空间表缺项/u);
});

test('盲审按用途区分首尾、布局和过程，换模式、顺序、用途、路径或原图后旧回执失效', t => {
  const dir = tempDir(t), ctx = { id: 'TEST', dir };
  fs.mkdirSync(path.join(dir, '03_资产'));
  const src = 'oiioii_composition.json', reply = 'reply.md';
  const files = ['KF_E16_S01_START.png', 'KF_E16_S01_END.png'];
  const roles = ['首帧', '尾帧'];
  const refs = ['00', '01'].map(id => ({ kind: 'media', media_type: 'image', uri: 'hogi://' + id }));
  fs.writeFileSync(path.join(dir, files[0]), pngA);
  function make(mode = 'frame2Video', refRoles = roles, refLocalPaths = files, references = refs) {
    fs.writeFileSync(path.join(dir, src), JSON.stringify({ nodes: [{
      client_id: 'c1', title: 'EP16-S01', prompt: '5 秒，16:9，1080p。木门闭合。',
      generation_config: { duration: 5, resolution: '1080p', mcp_method_name: 'generate_video_wan' }, references,
    }] }));
    fs.writeFileSync(path.join(dir, 'oiioii_drafts_result.json'), JSON.stringify({
      mapping: [{ client_id: 'c1', seg: 'EP16-S01', mode, refLocalPaths, refRoles }],
    }));
    return 导出分镜盲审包(ctx, { 来源: src });
  }
  const base = make(), hash = base.底稿哈希;
  assert.match(base.盲审包正文, /@图片1\(image\/首帧KF\).*@图片2\(image\/尾帧KF\)/u);
  fs.writeFileSync(path.join(dir, reply), '<<<SHOT_VERDICT verdict="PASS" base_sha256="' + hash + '" />>>');
  const check = () => 回填分镜Patch(ctx, { 目标: src, 回执: reply, 演练: true });
  assert.notEqual(check().状态, 'blocked');
  assert.equal(make().底稿哈希, hash);
  assert.notEqual(make('omni2Video').底稿哈希, hash);
  assert.notEqual(make(undefined, roles.toReversed()).底稿哈希, hash);
  assert.notEqual(make(undefined, roles, files, [{ ...refs[0], role: '尾帧' }, refs[1]]).底稿哈希, hash);
  assert.notEqual(make(undefined, roles, files, refs.toReversed()).底稿哈希, hash);
  assert.notEqual(make(undefined, roles, [files[0], '另图.png']).底稿哈希, hash);
  const omni = make('omni2Video', ['布局参考', '过程参考'], ['REF_LAYOUT_E16_S01.png', files[1]]);
  assert.match(omni.盲审包正文, /@图片1\(image\/布局参考\).*@图片2\(image\/过程参考\)/u);
  fs.writeFileSync(path.join(dir, files[0]), pngB);
  assert.notEqual(make().底稿哈希, hash);
  const stale = check();
  assert.equal(stale.状态, 'blocked');
  assert.equal(stale.已写入, false);
  assert.match(stale.错误.join('\n'), /指纹|base_sha256/u);
});

test('整单按完整子镜及首尾方向对账，纯 UI 不要求虚构帧号', () => {
  const check = (label, required) => auditKeyframeImageGenNodes({
    text: ['# 第13集', '- 核验范围：整单', '## ' + label, '```text', '木屋空景', '```'].join('\n'),
    directorMarkdown: '# 第13集\n| 段号 | 参考取舍 |\n|---|---|\n| S08B-UI | ' + required + ' |',
  }).errors.join('\n');
  for (const [a, b] of [['REF_LAYOUT_E13_S08B', 'REF_LAYOUT_E13_S08B-UI'],
    ['KF_E13_S08B', 'KF_E13_S08B-UI_START'], ['IF_E13_S08B-UI_START', 'IF_E13_S08B-UI_END']]) {
    assert.match(check(a, b), /KF整单.*缺项/u);
    assert.match(check(b, a), /KF整单.*缺项/u);
    assert.doesNotMatch(check(b, b), /KF整单/u);
  }
  assert.doesNotMatch(check('UI01 片内界面', '空景、脸特与 UI01'), /KF整单/u);
  assert.match(check('REF_LAYOUT_E13_S08B', 'REF_LAYOUT_E13_S08B 作首帧'), /KF用途冲突/u);
  assert.match(check('KF_E13_S08B 布局参考', 'KF_E13_S08B'), /KF用途冲突/u);
  assert.doesNotMatch(check('REF_LAYOUT_E13_S08B', 'REF_LAYOUT_E13_S08B 禁止作为首帧'), /KF用途冲突/u);
});

test('导演预检区分布局禁锁与真实锁帧冲突，只报一次', () => {
  const check = (role, mode = 'omni2Video') => inspectDraft({ 专项: '导演', items: [{
    seg: 'EP16-S01', duration: 5, channel: 'oiioii_happywan', mode, resolution: '1080p',
    prompt: '5 秒，16:9，1080p。\n@图片1 锚定桌面。\n镜头对准桌面，蜡烛渐渐燃尽。Locked-off tripod shot, no cuts.',
    refs: [{ mediaType: 'image', tag: '@图片1', role, rel: 'REF_LAYOUT_E16_S01.png' }],
  }] });
  for (const role of ['布局参考（禁止作为首帧）', '布局参考（不作为首帧或尾帧）', '布局参考（禁止作为起幅与尾幅）']) {
    assert.equal(framePosition(role), 'reference');
    assert.equal(inferRefIsKeyFrame({ role, isKeyFrame: true }), false);
    assert.equal(check(role).状态, 'prechecked');
  }
  for (const result of [check('首帧', 'firstframe2Video'), check('布局参考（作首帧）')]) {
    assert.equal(result.状态, 'blocked');
    assert.equal(result.错误.filter(e => /KF用途冲突/u.test(e)).length, 1);
  }
});

test('小脸抢权只提醒同人或身份未明，已知异人和无人构图跳过', () => {
  const warning = meta => auditBoundImageRefs([{
    seg: 'S01', mode: 'omni2Video', refs: [
      { mediaType: 'image', rel: 'REF_LAYOUT_E13_S01.png', role: '布局参考', ...meta },
      { mediaType: 'image', rel: '高清.png', role: '脸部特写', characterId: 'CHAR-002' },
    ],
  }]).warnings.filter(w => w.includes('小脸抢权')).join('\n');
  assert.match(warning({ characterIds: ['CHAR-001', 'CHAR-002'] }), /同一角色/u);
  assert.match(warning({}), /身份未标全/u);
  assert.equal(warning({ characterId: 'CHAR-001' }), '');
  assert.equal(warning({ role: '布局参考（无人物）' }), '');
  assert.equal(warning({ hasCharacter: false }), '');
});

test('按模板绑定音色后识别人名，语气变化不增加人数，硬静音冲突不重复提醒', () => {
  const line = (name, audio, tone) => name + '以 @音频' + audio + ' 的音色（清脆女声，' + tone + '）[画内开口]：“等等。”';
  const warnings = lines => 扫描镜头导演信号({
    duration: 14, seg: 'S01', prompt: '14 秒，16:9，1080p。\n' + lines.join('\n'),
  }).warnings.join('\n');
  assert.match(warnings(['林岚', '陈海', '王五'].map((name, i) => line(name, i + 1, '语气急切'))), /3角开口防串音/u);
  assert.doesNotMatch(warnings(['气急', '冷淡', '微怒'].map(tone => line('林岚', 1, tone))), /3角开口防串音/u);
  const muted = analyzeShotDirectingRisks({
    seg: 'S01', duration: 5, prompt: '全程无人声。' + line('林岚', 1, '气急'),
    refs: [{ mediaType: 'audio', tag: '@音频1', uri: 'hogi://audio/1' }],
  });
  assert.match(muted.errors.join('\n'), /直出人声与静音冲突P0/u);
  assert.doesNotMatch(muted.warnings.join('\n'), /声画指令自相矛盾/u);
});

test('提示词长度预算和导演体检沿用同一长段判断，模型路由不参与判断', () => {
  const check = (durationSec, action) => {
    const prompt = durationSec + ' 秒，16:9，1080p。\n' + action + '望向门边。'.repeat(220);
    const budget = 统计提示词分段预算(prompt, { durationSec });
    const risks = 扫描镜头导演信号({ seg: 'S01', duration: durationSec, prompt });
    const short = budget.优化建议.some(w => w.includes('短镜自然导演段'));
    assert.equal(risks.warnings.some(w => w.includes('短镜偏长')), short);
    return short;
  };
  const cuts = '0–5s 近景，切至听者。5–10s 反打，10–15s 收回。';
  assert.equal(check(15, cuts), false);
  assert.equal(check(12, cuts), false);
  assert.equal(check(11.9, cuts), true);
  assert.equal(check(15, '固定机位，一镜到底，不切镜。'), true);
  assert.equal(check(20, '固定机位。'), false);
});
test('Toonflow 槽配置与生成模式分开读，人物身份与同路径图像变化可追溯', t => {
  const dir = tempDir(t), source = 'canvas.json', file = path.join(dir, source);
  const image = path.join(dir, '同名.png');
  fs.writeFileSync(image, pngA);
  const data = {
    label: 'EP16-S01', duration: 5, resolution: '720p', mode: '["imageReference:30"]',
    generateMode: 'omni2Video', refRoles: ['布局参考'], refHasCharacters: [true],
    refCharacterIds: [['CHAR-001']], prompt: '5 秒，16:9，720p。木门闭合。',
  };
  const make = () => {
    fs.writeFileSync(file, JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'photo', type: 'imageNode', data: { outputs: { image: { value: { url: '同名.png' } } } } },
        { id: 'vg', type: 'remote-videoGenerationNode', data },
      ],
      edges: [{ id: 'e1', source: 'photo', sourceHandle: 'image', target: 'vg', targetHandle: 'in' }],
    }));
    return 导出分镜盲审包({ id: 'TEST', dir }, { 来源: source }).底稿哈希;
  };
  const base = make(), [item] = loadStoryboardItems(dir, file).items;
  assert.equal(item.mode, 'omni2Video');
  assert.equal(isOmniReferenceMode(item), true);
  assert.deepEqual(item.refs[0].characterIds, ['CHAR-001']);
  assert.equal(item.refs[0].hasCharacter, true);
  assert.equal(make(), base);
  fs.writeFileSync(image, pngB);
  assert.notEqual(make(), base);
  fs.writeFileSync(image, pngA);
  data.generateMode = 'firstframe2Video';
  assert.notEqual(make(), base);
  assert.equal(isOmniReferenceMode(loadStoryboardItems(dir, file).items[0]), false);
});
