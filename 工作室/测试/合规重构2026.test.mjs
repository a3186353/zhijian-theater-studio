import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditContextGovernance } from '../源码/上下文审计.mjs';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 提取按需知识卡 } from '../源码/编剧备稿.mjs';
import { validateStateLedgerSchema } from '../源码/连戏与批处理门禁.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 渲染时间线 } from '../源码/后期/渲染.mjs';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { 回填剧本Patch, 回填分镜Patch } from '../源码/盲审打包与回填.mjs';
import { classifyMediaRisk } from '../源码/看片初筛打包与解析.mjs';
import { checkHandoffSheets } from '../源码/同步检查.mjs';
import { checkOiioiiManifestAndRemote, checkToonflowCanvases } from '../源码/verify_all_sync.mjs';
import { parseScriptForDirector } from '../源码/导演备镜.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const BINS = resolveMediaBinaries();

function makeToneWav(outPath, durSec = 1.2) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${durSec}`,
    '-af', `afade=t=in:st=0:d=0.04,afade=t=out:st=${Math.max(0.1, durSec - 0.12)}:d=0.10`,
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
    outPath,
  ], { env: BINS.env });
}

function makeTestVideo(outPath, { width = 1920, height = 1080, fps = 24, dur = 2.0 } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(BINS.ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=#182436:s=${width}x${height}:r=${fps}:d=${dur}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
    outPath,
  ], { env: BINS.env });
}

test('2026减法重构① 反自我阉割门禁与外置卡50/搏杀分册升级验证', () => {
  const tmp = fs.mkdtempSync(path.join(ROOT, '工作室', '测试', '.审计测试-2026-'));
  try {
    for (const rel of ['.agents', '配置', 'docs']) {
      fs.cpSync(path.join(ROOT, rel), path.join(tmp, rel), { recursive: true });
    }
    for (const sub of ['资料来源', '示例', '源码', '模板']) {
      fs.cpSync(path.join(ROOT, '工作室', sub), path.join(tmp, '工作室', sub), { recursive: true });
    }
    fs.mkdirSync(path.join(tmp, '工作室', '入口'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '工作室', '测试'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '工作室', '测试', '提示词预算.test.mjs'), '// stub\n', 'utf8');
    for (const rel of ['AGENTS.md', 'README.md', 'SCOPE.md', '工作室/制作工作流.md', '工作室/避坑池.md', '工作室/入口/使用.md']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    const baseGov = auditContextGovernance(tmp);
    assert.equal(baseGov.ok, true, baseGov.issues.join('\n'));

    // 往外置知识卡或 Skill 注入宽泛道德自宫词必须被拦截
    const card03Path = path.join(tmp, '工作室', '资料来源', '知识库', '03_人物与危机升级.md');
    const origCard03 = fs.readFileSync(card03Path, 'utf8');
    fs.writeFileSync(card03Path, origCard03 + '\n补充禁令：严禁低俗擦边、禁性感、禁暴力。\n', 'utf8');
    const blocked = auditContextGovernance(tmp);
    assert.equal(blocked.ok, false);
    assert.ok(blocked.issues.some(i => i.includes('反自我阉割门禁拦截') && i.includes('03_人物与危机升级.md')));
    fs.writeFileSync(card03Path, origCard03, 'utf8');

    // 验证卡 50 已原地升级为《灵笼》《剑星》高压荷尔蒙与机能曲线美学卡
    const kb = 提取按需知识卡(path.join(tmp, '项目', 'PJ26'), '50,51,52,02');
    assert.deepEqual(kb.picked, ['卡 50', '卡 51', '卡 52', '卡 02']);
    assert.ok(kb.sections[0].includes('《灵笼》《剑星》'));
    assert.ok(kb.sections[0].includes('露点走光'));
    assert.ok(!kb.sections[0].includes('直男刹车'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2026减法重构② 三类微短剧防提级、限流词预警、具体死线拦截与高级荷尔蒙/异兽非红体液放行', () => {
  // 1. 正向样板：高危倒计时奇观 + 《灵笼》《剑星》贴身战术曲线 + 高压呼吸眼神拉丝 + 陷阱交互 + 异兽荧光蓝体液爆裂 + 高信息差反转集尾 -> 0 错误 0 警告！
  const commercialHitScript = [
    '# 第 1 集《冰渊巨骸：72小时供氧博弈》',
    '',
    '## 场 1｜异星冰渊裂谷 · 夜',
    '> **戏眼**：供氧仅剩十二分钟；百米冰渊巨骸破雾逼近，陆凛与苏璃借精钢绞索设伏反猎。',
    '',
    '百米异星巨骸破开冰雾轰然坠落，狂暴雪浪掀翻前哨残骸 `[动作默演约 3s]`；苏璃贴身战术服勾勒出利落肩腰腿发力曲线，反手将精钢绞索卡入岩缝棘轮，清脆咬合。',
    '',
    '**苏璃〔开口〕**　供氧只剩十二分钟，诱饵归你！',
    '',
    '窄岩掩体内，陆凛极近距离俯身扣住苏璃腕侧战术扣带，滚烫呼吸拂过她耳廓，两人视线紧绷拉丝半拍，陆凛顺势抽走她掌心最后一枚高能晶核 `[动作默演约 2s]`。',
    '',
    '**陆凛〔开口〕**　晶核归我，猎物对半分！',
    '',
    '黑甲异兽扑落踩断触发销，绞索勒入甲缝；陆凛腾跃贯入短矛，异兽荧光冰蓝体液混合木屑岩崩猛烈迸溅 `[动作默演约 3s]`！冰层下方忽然亮起整排深渊母巢竖瞳。',
    '',
    '## 集末状态、数值与道具结余',
    '- 剩余供氧 9 分钟，冰层下母巢苏醒反转。',
  ].join('\n');

  const goodRep = auditScreenplayQuality(commercialHitScript);
  assert.equal(goodRep.状态, 'passed', JSON.stringify(goodRep));
  assert.equal(goodRep.错误.length, 0, JSON.stringify(goodRep.错误));
  assert.equal(goodRep.警告.length, 0, JSON.stringify(goodRep.警告));

  // 2. 负向拦截：算法限流标签 + 一类现实特殊题材 + 具体物理/文本死线 + 空想闭口OS独白墙 + 平淡睡下结尾
  const violatingScript = [
    '# 第 1 集《重生逆袭：霸总甜宠娇妻》',
    '> 简介：穿越归来打脸暴富。',
    '',
    '## 场 1｜市公安局刑警大队 · 昼',
    '警徽高悬，市委书记走入派出所，画面给恶俗怼胸偷窥视角特写，反派被开膛破肚、鲜红人血喷溅满地 `[动作默演约 3s]`。',
    '**反派〔开口〕**　穷逼不配，跪下舔鞋！讲个下三路荤段子！',
    '**林默〔闭口 OS〕**　我心里盘算着怎么对付他。',
    '**林默〔闭口 OS〕**　不如先忍耐一下再找机会。',
    '众人打完收工，各自安心睡下。',
    '## 集末状态',
    '- 休息。',
  ].join('\n');

  const badRep = auditScreenplayQuality(violatingScript);
  assert.equal(badRep.状态, 'blocked');
  assert.ok(badRep.错误.some(e => e.includes('[一类特殊题材提级风险P0]')), badRep.错误.join('\n'));
  assert.ok(badRep.错误.some(e => e.includes('[具体合规死线P0]')), badRep.错误.join('\n'));
  assert.ok(badRep.警告.some(w => w.includes('[算法限流套路词预警]')), badRep.警告.join('\n'));
  assert.ok(badRep.警告.some(w => w.includes('[空想闭口OS独白墙]')), badRep.警告.join('\n'));
  assert.ok(badRep.警告.some(w => w.includes('[集末缺反转或新危机悬念]')), badRep.警告.join('\n'));

  // 3. 分镜提示词端：放行《灵笼》《剑星》曲线 + UE5 干净 PBR + 异兽非红体液；硬阻断一类现实题材与 4 项具体画面死线
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dir-2026-'));
  try {
    const cleanDir = path.join(tmp, 'shots_ok');
    const dirtyDir = path.join(tmp, 'shots_bad');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.mkdirSync(dirtyDir, { recursive: true });

    fs.writeFileSync(path.join(cleanDir, 'EP1-S01_异兽猎杀_8s_Magi2_1080p.txt'), [
      '8 秒，16:9，1080p。UE5 半写实 3D CG 干净无做旧 PBR 质感。承接 @图片1。',
      '0–4s：贴地低仰中景，画左苏璃身穿贴身战术机能服勾勒利落身材曲线与紧绷小臂肌肉，反手扣紧精钢陷阱棘轮；画右黑甲异兽猛扑踩中绞索。',
      '4–8s：短矛贯入异兽颈甲缝隙，荧光冰蓝与暗绿异兽体液连同雪浪岩崩猛烈迸溅，苏璃急撤半步喘息锁死前方。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');

    const dirOk = auditStoryboardDirecting({ projectDir: tmp, sourceAbs: cleanDir });
    assert.equal(dirOk.状态, 'passed', JSON.stringify(dirOk));
    assert.equal(dirOk.错误.length, 0);

    fs.writeFileSync(path.join(dirtyDir, 'EP1-S02_违规死线_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。公安局派出所门口，偷窥视角怼胸特写与走光，随后鲜红人血喷溅、开膛破肚。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');

    const dirBad = auditStoryboardDirecting({ projectDir: tmp, sourceAbs: dirtyDir });
    assert.equal(dirBad.状态, 'blocked');
    assert.ok(dirBad.错误.some(e => e.includes('[一类特殊题材提级风险P0]')), dirBad.错误.join('\n'));
    assert.ok(dirBad.错误.some(e => e.includes('[具体物理/文本死线P0]')), dirBad.错误.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2026减法重构③ OpenFilm 成片三项后期合规硬锁（AI标识 + 首/末集署名槽位 + 方言/外文100%中文字幕）与 Schema 零漂移', async () => {
  // 验证 STATE 台账表头 Schema 一字未漂移
  const validStateMd = [
    '# 动态状态台账',
    '| 集 | 剧本版本 | 入场状态 | 离场状态 | 知情与三方认知差（主角 / 关键配角 / 观众） | 公私双账本数值/能力余额 | 集末外观与道具结余 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| EP01 | 1.0.0 | 冰渊入场 | 母巢苏醒 | 主角不知母巢 / 观众先知 | 供氧 9min | 贴身战术服 01 + 短矛 |',
  ].join('\n');
  const stateCheck = validateStateLedgerSchema(validStateMd);
  assert.equal(stateCheck.ok, true);
  assert.equal(stateCheck.errors.length, 0);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-of-2026-'));
  try {
    const projEp1 = path.join(tmp, '交付', 'OpenFilm工程', 'EP01_首集合规工程');
    makeToneWav(path.join(projEp1, 'raw_audio', 'S01_台词.wav'), 1.5);
    makeTestVideo(path.join(projEp1, 'raw_video', 'S01_台词.mp4'), { dur: 2.2 });

    const ctx = { id: 'PJ2026', dir: tmp };
    const scaf = 起稿时间线(ctx, {
      工程: projEp1,
      音频目录: path.join(projEp1, 'raw_audio'),
      底片目录: path.join(projEp1, 'raw_video'),
    });
    assert.equal(scaf.状态, 'passed');
    const tl = JSON.parse(fs.readFileSync(scaf.时间线文件, 'utf8'));
    assert.equal(tl.compliance.aiNotice, true);
    assert.equal(tl.compliance.creditsSlot, 'intro');
    assert.ok(tl.compliance.credits.some(c => c.role === '编剧'));
    assert.ok(tl.compliance.credits.some(c => c.role === '导演'));

    // 1. 注入未配中文字幕的英文插曲歌词与方言台词 -> 编译后体检必须硬阻断！
    tl.shots[0].voice.text = '[方言] 莫慌，前头有暗扣';
    tl.shots[0].voice.dialect = true;
    tl.audioTracks.bgm = [{
      id: 'bgm_en',
      src: 'raw_audio/S01_台词.wav',
      at: 0.1,
      duration: 1.4,
      lyricCues: [{ start: 0.2, end: 1.3, lang: 'en', text: 'Falling into the frozen abyss' }],
    }];
    tl.subtitles = [
      // 故意只放纯英文字幕、无规范汉字翻译
      { start: 0.2, end: 1.3, text: 'Falling into the frozen abyss' },
    ];
    fs.writeFileSync(scaf.时间线文件, JSON.stringify(tl, null, 2), 'utf8');

    await 标准化媒体(ctx, { 工程: projEp1, 档位: 'preview' });
    await assert.rejects(
      () => 编译时间线(ctx, { 工程: projEp1 }),
      /外文\/方言字幕未对齐规范中文阻断|方言\/外文未100%对齐规范中文字幕阻断/,
    );

    // 2. 补齐 100% 时间对齐的规范中文字幕（含特定外文标识 zhText 自动注入） -> preview 编译通过，且提示主创署名待填
    tl.shots[0].voice.zhText = '别慌，前面有暗扣';
    tl.audioTracks.bgm[0].lyricCues[0].zhText = '坠入冰渊深处';
    tl.shots[0].foreignSigns = [{ start: 0.2, end: 1.4, rawText: 'WARNING: SECTOR 09', zhText: '警告：九号禁区' }];
    tl.subtitles = [
      { start: 0.08, end: 1.58, text: '别慌，前面有暗扣（坠入冰渊深处）' },
    ];
    fs.writeFileSync(scaf.时间线文件, JSON.stringify(tl, null, 2), 'utf8');

    const compPreview = await 编译时间线(ctx, { 工程: projEp1 });
    assert.equal(compPreview.状态, 'passed');
    assert.ok(compPreview.体检警告.some(w => w.includes('主创署名槽位待填实名提示')));

    const filmHtml = fs.readFileSync(path.join(projEp1, 'film.html'), 'utf8');
    assert.ok(filmHtml.includes('id="ov_ai_notice"'));
    assert.ok(filmHtml.includes('id="ov_credits_slot"'));

    // 3. 母版档位（tier: 'master'）下，若编剧/导演仍为「待填」占位符，必须硬阻断禁止漏署名交付
    const masterUnfilled = auditOpenFilmProjectDir(projEp1, { tier: 'master' });
    assert.equal(masterUnfilled.状态, 'blocked');
    assert.ok(masterUnfilled.错误.some(e => e.includes('成片合规硬锁②未填实名阻断')));

    // 4. 填写真实编剧/导演署名并端到端渲染出片 -> master 体检 0 错误 0 署名警告，且纯净母版与手机字幕版均正常导出
    tl.credits = {
      slot: 'intro',
      items: [
        { role: '编剧', name: '林深' },
        { role: '导演', name: '沈拓' },
      ],
    };
    fs.writeFileSync(scaf.时间线文件, JSON.stringify(tl, null, 2), 'utf8');

    await 编译时间线(ctx, { 工程: projEp1, 档位: 'master' });
    const masterFilled = auditOpenFilmProjectDir(projEp1, { tier: 'master' });
    assert.equal(masterFilled.状态, 'passed', JSON.stringify(masterFilled));
    assert.equal(masterFilled.错误.length, 0);
    assert.equal(masterFilled.警告.filter(w => w.includes('主创署名')).length, 0);

    const renderRes = await 渲染时间线(ctx, { 工程: projEp1, 档位: 'preview', 跳过验收: true });
    assert.equal(renderRes.状态, 'passed');
    assert.ok(fs.existsSync(renderRes.纯净母版.路径));
    assert.ok(fs.existsSync(renderRes.手机大字字幕版.路径));

    // 5. 若恶意删去 AI 生成制作提示标识页面引用 -> 体检立即硬阻断
    fs.writeFileSync(
      path.join(projEp1, 'film.html'),
      filmHtml.replace(/<iframe id="ov_ai_notice"[^>]*><\/iframe>\s*/u, ''),
      'utf8',
    );
    fs.rmSync(path.join(projEp1, 'pages', 'ov_ai_notice.html'), { force: true });
    const missingAiRep = auditOpenFilmProjectDir(projEp1);
    assert.equal(missingAiRep.状态, 'blocked');
    assert.ok(missingAiRep.错误.some(e => e.includes('成片合规硬锁①缺失')), missingAiRep.错误.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2026减法重构④ 六大收尾闭环：CLI白名单、反编译防叠层翻倍、overlays实名同步、盲审回填与sync死线拦截、备镜荐卡50与看片稀释', async () => {
  const cliPath = path.join(ROOT, '工作室', '入口', '工作室.mjs');

  // 1. CLI 参数白名单：--档位 / --严格合规2026 / --跳过体检 不再被 parseArgs 拦在门外
  for (const args of [
    [cliPath, '质检', 'OpenFilm工程', '--项目', 'PJ_NO_SUCH_2026', '--档位', 'master', '--严格合规2026'],
    [cliPath, '后期', '编译', '--项目', 'PJ_NO_SUCH_2026', '--工程', 'demo', '--档位', 'master', '--跳过体检'],
  ]) {
    let errMsg = '';
    try {
      execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      errMsg = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
    }
    assert.ok(!errMsg.includes('该动作不接受'), `CLI 参数不应被白名单拒绝: ${errMsg}`);
    assert.ok(errMsg.includes('项目数据库不存在'), `应进入项目加载阶段: ${errMsg}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tail-2026-'));
  try {
    const ctx = { id: 'PJ2026T', dir: tmp };

    // 2 & 3. overlays[] 显式署名/AI提示覆盖同步至 ASS 与 compiled_plan + 反编译 film.html 不把合规页翻倍成 legacy_reference
    const projA = path.join(tmp, '交付', 'OpenFilm工程', 'EP01_叠层与反编译A');
    const projB = path.join(tmp, '交付', 'OpenFilm工程', 'EP01_叠层与反编译B');
    makeToneWav(path.join(projA, 'raw_audio', 'S01_台词.wav'), 1.2);
    makeTestVideo(path.join(projA, 'raw_video', 'S01_台词.mp4'), { dur: 1.8 });

    const scafA = 起稿时间线(ctx, {
      工程: projA,
      音频目录: path.join(projA, 'raw_audio'),
      底片目录: path.join(projA, 'raw_video'),
    });
    const tlA = JSON.parse(fs.readFileSync(scafA.时间线文件, 'utf8'));
    delete tlA.compliance.credits;
    tlA.overlays = [
      {
        type: 'ai_notice',
        text: 'AI生成｜测试自定义提示角标',
      },
      {
        type: 'credits_slot',
        slot: 'intro',
        items: [
          { role: '编剧', name: '云舟' },
          { role: '导演', name: '青峰' },
        ],
      },
    ];
    fs.writeFileSync(scafA.时间线文件, JSON.stringify(tlA, null, 2), 'utf8');

    await 标准化媒体(ctx, { 工程: projA, 档位: 'preview' });
    const compA = await 编译时间线(ctx, { 工程: projA, 档位: 'master' });
    assert.equal(compA.状态, 'passed');

    const compAss = fs.readFileSync(path.join(projA, '.pipeline-cache', 'compliance_overlays.ass'), 'utf8');
    assert.ok(compAss.includes('AI生成｜测试自定义提示角标'), compAss);
    assert.ok(compAss.includes('编剧：云舟') && compAss.includes('导演：青峰'), compAss);
    assert.ok(!compAss.includes('待填'), compAss);

    const masterAuditA = auditOpenFilmProjectDir(projA, { tier: 'master' });
    assert.equal(masterAuditA.状态, 'passed', JSON.stringify(masterAuditA));

    const scafB = 起稿时间线(ctx, {
      工程: projB,
      来源HTML: path.join(projA, 'film.html'),
    });
    assert.equal(scafB.状态, 'passed');
    const tlB = JSON.parse(fs.readFileSync(scafB.时间线文件, 'utf8'));
    assert.equal(
      (tlB.overlays || []).filter(o => /ov_(?:ai_notice|credits_slot)/i.test(String(o.id || o.sourcePage || ''))).length,
      0,
      `反编译不得将自动合规页重复收录为 legacy_reference: ${JSON.stringify(tlB.overlays)}`,
    );

    // 4. 盲审 回填剧本 / 回填分镜 硬拦截网页红队误注入的一类特殊题材或具体物理/文本死线 + 看片初筛异兽体液防拒答路由
    const scriptRel = '制作资料/剧本/第1集/EP01_初稿.md';
    const scriptAbs = path.join(tmp, scriptRel);
    fs.mkdirSync(path.dirname(scriptAbs), { recursive: true });
    fs.writeFileSync(scriptAbs, [
      '# 第 1 集《冰渊博弈》',
      '',
      '## 场 1｜异星裂谷 · 夜',
      '苏璃反手扣紧精钢棘轮 `[动作默演约 2s]`。',
      '**苏璃〔开口〕**　诱饵归你！',
      '',
      '## 集末状态、数值与道具结余',
      '- 正常。',
      '',
      '## 原著逐段对照与删改清单',
      '- 正常。',
    ].join('\n'), 'utf8');

    const badScriptReplyRel = '生产过程/盲审包/EP01_违规剧本回执.md';
    fs.mkdirSync(path.join(tmp, '生产过程', '盲审包'), { recursive: true });
    fs.writeFileSync(path.join(tmp, badScriptReplyRel), [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '苏璃反手扣紧精钢棘轮 `[动作默演约 2s]`。',
      '<<<REPLACE>>>',
      '市公安局刑警冲入现场，反派被开膛破肚、鲜红人血喷溅 `[动作默演约 2s]`。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');

    const scriptPatchRes = 回填剧本Patch(ctx, { 剧本: scriptRel, 回执: badScriptReplyRel, 演练: true });
    assert.equal(scriptPatchRes.状态, 'blocked');
    assert.ok(scriptPatchRes.错误.some(e => e.includes('防提级安全区拦截')), scriptPatchRes.错误.join('\n'));
    assert.ok(scriptPatchRes.错误.some(e => e.includes('具体死线拦截')), scriptPatchRes.错误.join('\n'));

    const shotsRel = '制作资料/剧本/第1集/实送净稿_1.0.0';
    const shotsAbs = path.join(tmp, shotsRel);
    fs.mkdirSync(shotsAbs, { recursive: true });
    fs.writeFileSync(
      path.join(shotsAbs, 'EP1-S01_异星设伏_6s_Magi2_1080p.txt'),
      '6 秒，16:9，1080p。承接 @图片1。固定中景，苏璃反手扣紧精钢棘轮。Locked-off tripod shot, no cuts.\n',
      'utf8',
    );
    const badShotReplyRel = '生产过程/盲审包/EP01_违规分镜回执.md';
    fs.writeFileSync(path.join(tmp, badShotReplyRel), [
      '<<<SHOT_PATCH seg="EP1-S01" mode="update" channel="Magi-2" duration="6" resolution="1080p" ref_change="none">>>',
      '6 秒，16:9，1080p。承接 @图片1。派出所门口偷窥视角怼胸特写，随后开膛破肚。Locked-off tripod shot, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');

    const shotPatchRes = 回填分镜Patch(ctx, { 目标: shotsRel, 回执: badShotReplyRel, 演练: true });
    assert.equal(shotPatchRes.状态, 'blocked');
    assert.ok(shotPatchRes.错误.some(e => e.includes('防提级安全区拦截')), shotPatchRes.错误.join('\n'));
    assert.ok(shotPatchRes.错误.some(e => e.includes('具体死线拦截')), shotPatchRes.错误.join('\n'));

    const alienRisk = classifyMediaRisk('EP1-S04.mp4', '短矛贯入异兽甲缝，荧光冰蓝体液与兽浆猛烈迸溅');
    assert.equal(alienRisk.highRisk, true);
    assert.ok(alienRisk.matchedTags.includes('alien_fluid_combat'));
    assert.equal(alienRisk.recommendedRoute, 'web_mixed_with_context');

    // 5. sync --check 链路：手点交接单与待生成 Toonflow 节点触犯一类题材或具体死线必须在付费前阻断
    fs.writeFileSync(
      path.join(shotsAbs, 'EP1-S02_违规净稿_6s_Magi2_1080p.txt'),
      '6 秒，16:9，1080p。刑警大队门前鲜红人血喷溅。Locked-off tripod shot, no cuts.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmp, '制作资料', '剧本', '第1集', 'EP01_手点交接单.md'),
      '# 手点交接单\n- [S02](./实送净稿_1.0.0/EP1-S02_违规净稿_6s_Magi2_1080p.txt)\n',
      'utf8',
    );
    const handoffErrs = [];
    checkHandoffSheets(ctx, handoffErrs, [], [], {});
    assert.ok(handoffErrs.some(e => e.includes('触犯一类特殊题材现实标识')), handoffErrs.join('\n'));
    assert.ok(handoffErrs.some(e => e.includes('触犯具体画面/文本死线')), handoffErrs.join('\n'));

    const toonsDir = path.join(tmp, '生产过程', '制作准备', 'Toonflow');
    fs.mkdirSync(toonsDir, { recursive: true });
    fs.writeFileSync(path.join(toonsDir, '41 制作｜正剧第1集.json'), JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        {
          id: 'vg1',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'EP1-SEG01',
            duration: 22,
            resolution: '1080p',
            model: ['doubao', 'seedance-2.5'],
            prompt: '22 秒，16:9，1080p。市公安局门口露点走光与开膛破肚。',
          },
        },
      ],
      edges: [],
    }), 'utf8');
    const tfCheck = checkToonflowCanvases({ toonsDir });
    assert.equal(tfCheck.ok, false);
    assert.ok(tfCheck.errors.some(e => e.includes('触犯一类特殊题材现实标识')), tfCheck.errors.join('\n'));
    assert.ok(tfCheck.errors.some(e => e.includes('触犯具体画面/文本死线')), tfCheck.errors.join('\n'));

    const oiCheck = checkOiioiiManifestAndRemote({
      toonsDir,
      draftsResult: {
        mapping: [{ seg: 'EP1-S03', client_id: 'c1', oiioiiAssetId: 'a1', status: 'empty', duration: 8, refUris: [] }],
      },
      composition: {
        nodes: [{
          client_id: 'c1',
          prompt: '8 秒，16:9，1080p。人民检察院门口鲜红人血喷溅。',
          generation_config: { duration: 8, resolution: '1080p', model_version: 'magi-2' },
          references: [],
        }],
      },
    });
    assert.equal(oiCheck.ok, false);
    assert.ok(oiCheck.errors.some(e => e.includes('触犯一类特殊题材现实标识')), oiCheck.errors.join('\n'));
    assert.ok(oiCheck.errors.some(e => e.includes('触犯具体画面/文本死线')), oiCheck.errors.join('\n'));

    // 6. 导演备镜案头拆解：遇到搜身/包扎/窄岩贴耳呼吸压迫/眼神拉丝自动推荐 卡50
    const dirParsed = parseScriptForDirector([
      '# 第 1 集《窄舱博弈》',
      '## 场 2｜窄岩掩体 · 夜',
      '窄岩内陆凛俯身扣住苏璃手腕卸武搜身，滚烫呼吸拂过耳廓，眼神拉丝半拍 `[动作默演约 2s]`。',
      '**陆凛〔开口〕**　晶核交出来！',
    ].join('\n'));
    assert.ok(
      dirParsed.scenes[0].recommendedCards.includes('卡50'),
      `窄距荷尔蒙推拉场次应自动推荐 卡50，实际: ${JSON.stringify(dirParsed.scenes[0].recommendedCards)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
