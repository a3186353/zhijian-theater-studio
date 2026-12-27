import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCRIPT_REVIEW_OPENING,
  STORYBOARD_REVIEW_OPENING,
  MEDIA_AUDIT_OPENING,
  analyzeScriptCapacity,
  analyzePromptSpeechRate,
  classifyMediaRisk,
  parseHandoffRefsForTxtDir,
  parseScriptPatches,
  parseSearchReplacePairs,
  parseShotPatches,
  parseMediaAuditReply,
  prepareFlowFixPack,
  stripScriptForBlindReview,
  validateSplitChildName,
  导出剧本盲审包,
  回填剧本Patch,
  导出分镜盲审包,
  回填分镜Patch,
  解析看片回执,
} from '../源码/盲审打包与回填.mjs';
import { sha256Text, compileOiiOiiPromptTags } from '../源码/同步检查.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { parseScriptForDirector } from '../源码/导演备镜.mjs';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';
import { reconcileScriptWithStoryboard } from '../源码/导演体检.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 同步设定入库 } from '../源码/编剧备稿.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI_PATH = path.join(ROOT, '工作室', '入口', '工作室.mjs');
const BASE = path.join(ROOT, '工作室', '测试');

function 生成局修片段(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-window-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  const srcVideoAbs = path.join(dir, name);
  const opts = { encoding: 'utf8', env: bins.env, windowsHide: true };
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=25:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', name.endsWith('.mkv') ? 'pcm_s16le' : 'aac', srcVideoAbs,
  ], opts);
  const probe = JSON.parse(execFileSync(bins.ffprobe, ['-v','error','-select_streams','v:0','-show_streams','-show_format','-of','json',srcVideoAbs], opts));
  assert.ok(Number(probe.format.duration) >= 7);
  const build = (window = {}) => prepareFlowFixPack({ item: { clip_id: name, repair_in_sec: 3.75, repair_out_sec: 4, ...window },
    srcVideoAbs, flowRootDir: path.join(dir, 'out'), bins });
  return { build, stream: probe.streams[0], bins, opts };
}

function 验证局修末三秒({ build, bins, opts }) {
  const result = build();
  const { startSec, endSec } = JSON.parse(fs.readFileSync(path.join(result.dir, 'manifest.json'), 'utf8'));
  assert.deepEqual([startSec,endSec], [1,4]);
  const video = execFileSync(bins.ffprobe, ['-v','error','-select_streams','v:0','-show_entries','stream=duration','-of','json',result.trimmedClip], opts);
  assert.ok(Math.abs(Number(JSON.parse(video).streams[0].duration) - 3) <= 1/25);
}

test('局修备料按真实画面回拉三秒，声音尾巴不能延长可截区间', t => {
  验证局修末三秒(生成局修片段(t, 'clip.mp4'));
});

test('局修备料在 MKV 缺流时长时读取画面流 DURATION 标签', t => {
  const clip = 生成局修片段(t, 'clip.mkv');
  assert.equal(clip.stream.duration, undefined);
  assert.match(clip.stream.tags.DURATION, /^00:00:04\.0+$/u);
  验证局修末三秒(clip);
});

test('局修备料仅有容器时长时拒绝用音轨尾巴代替画面', t => {
  const { stream, build } = 生成局修片段(t, 'clip.flv');
  assert.equal(stream.duration, undefined);
  assert.equal(stream.tags?.DURATION, undefined);
  assert.throws(build, /没有可核实的画面时长/);
});

test('局修备料以实测视频流复核明确的区间，拒绝把音轨上的位置移到画面尾部', t => {
  const { build } = 生成局修片段(t, 'clip.mkv');
  assert.throws(() => build({ repair_out_sec: 4.001 }), /超过画面时长/u);
  assert.throws(() => build({ repair_in_sec: 5, repair_out_sec: 6 }), /超过画面时长/u);
  assert.throws(() => build({ repair_in_sec: 4 }), /局修区间/u);
  assert.throws(() => build({ repair_out_sec: null }), /局修区间/u);
});
const localPolicy = path.join(ROOT, '项目', 'IP004', '配置', '同步规则.json');
const redactions = fs.existsSync(localPolicy)
  ? JSON.parse(fs.readFileSync(localPolicy, 'utf8').replace(/^\uFEFF/u, '')).blindReviewRedactions
  : {
    privateSystemLeakTerms: ['系统积分', '高级抽奖'],
    publicExemptSpeakers: ['系统小向导'],
    rawSensitiveOriginTerms: ['西八国', '二鬼子'],
    costumeLockKeywords: ['深灰冬装', '宽树皮'],
    objectiveLockReplacements: [['禁血腥入眼特写', '禁近景直拍受击要害']],
    novelSliceReplacements: [['印国选手', '南亚区选手'], ['脖子，菊花，肚皮', '脖子，后臀，肚皮']],
  };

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

function makeFixtureProject({ includeBlindReviewRedactions = true } = {}) {
  const temp = fs.mkdtempSync(path.join(BASE, '.盲审测试-'));
  初始化(temp, { 项目: 'DEMO99', 名称: '盲审测试剧' });
  const projDir = path.join(temp, '项目', 'DEMO99');
  fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '制作资料', '原著分章', '正文'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '制作资料', '剧情与设定', '角色'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第5集', '实送净稿_test'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'OiiOii短段手点入口'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'refs'), { recursive: true });

  fs.writeFileSync(
    path.join(projDir, '配置', '同步规则.json'),
    JSON.stringify({
      aspectRatio: '16:9',
      fps: 24,
      deliveryResolution: '1080p',
      ...(includeBlindReviewRedactions
        ? {
          dualMetrics: ['系统积分', '国运值'],
          clear4ViewPatterns: ['田啸_清晰四视图'],
          extraLeakedMetaPatterns: ['蓝星观众'],
          blindReviewRedactions: redactions,
        }
        : {}),
    }, null, 2),
    'utf8',
  );

  // 原著分章：第 4 章（全书行号 550–555）
  fs.writeFileSync(
    path.join(projDir, '制作资料', '原著分章', '正文', 'Ch004.md'),
    [
      '---',
      'chapter_no: 4',
      'title: "第4章 竹笼捕鱼"',
      'start_line: 550',
      'end_line: 555',
      '---',
      '<!-- ORIGINAL_BODY_START -->',
      '第4章 竹笼捕鱼',
      '田啸提起竹鱼笱，里面有七条银亮小鱼。',
      '一位西八国观众嗤笑：“这破笼也能捕鱼？”',
      '龙国观众怒怼：“刚死人降免疫，闭嘴！”',
      '田啸把小鱼穿枝烤上，心里算账不够一百抽奖。',
      '【未拍到的后续剧透行：第七章才出现的铬锰合金刀绝不能被导出来！】',
    ].join('\n') + '\n',
    'utf8',
  );

  // 第 5 章（供测试跨章钩子前瞻核对窗）
  fs.writeFileSync(
    path.join(projDir, '制作资料', '原著分章', '正文', 'Ch005.md'),
    [
      '---',
      'chapter_no: 5',
      'title: "第5章 求生新规"',
      'start_line: 556',
      'end_line: 572',
      '---',
      '<!-- ORIGINAL_BODY_START -->',
      '第5章 求生新规',
      '章节更新时间：2026-08-22 17:09',
      '“选拔已满三年——新手保护期，正式结束！”',
      '这是第5章开头用于核对断章钩子的第2行正文。',
      '这是第5章开头第3行正文。',
      ...Array.from({ length: 12 }, (_, idx) => `第5章后续第${idx + 4}行新规则细节。`),
      '【绝不能进入12行跨章钩子窗的第16行深水剧透内容！】',
    ].join('\n') + '\n',
    'utf8',
  );

  // 角色卡（含生物卡与超长字段、括号考据注记） & STATE & WORLD
  fs.writeFileSync(
    path.join(projDir, '制作资料', '剧情与设定', '角色', '01_田啸.md'),
    [
      '---',
      'name: "田啸"',
      'aliases: ["田啸", "阿啸"]',
      '---',
      '| 字段 | 内容 |',
      '| --- | --- |',
      '| **身份定位** | 东山普通青年／龙国主角（第19章L2888明确籍贯；第52章称20多岁），绑定私密系统求生并负责供养家人到底绝不丢尾截断测试。 |',
      '| **说话习惯与绝不说的话** | 务实短促；绝不说的话：绝不向外界透露私人系统或抽奖，绝不空喊口号，绝不说违背人设的糙话，务必完整保留这一整句红线不要在120字处被硬切掉。 |',
    ].join('\n') + '\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(projDir, '制作资料', '剧情与设定', '角色', '15_黑牙猪.md'),
    [
      '---',
      'name: "黑牙猪"',
      '---',
      '# 黑牙猪｜重要生物静态卡',
      '| **生物定位** | 重七百千克初级猛兽。 |',
    ].join('\n') + '\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(projDir, '制作资料', '剧情与设定', 'STATE-001_1.0.0.md'),
    [
      '| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| **第 4 集** *(历史目录 `第5集/`)* | 1.0.0 | 暗洞取火 | 湿泥封筒奔赴溪边，且该句刻意拉得很长超过一百四十个字用于确认导出微封时绝不会像过去那样硬切截断在半句话上导致关键交接信息丢失 | 未知家人近况 | 系统积分 60 | 深灰拉严冬装；洞内留有米灰果兜与湿泥封口保火竹筒，空手出洞 |',
    ].join('\n') + '\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(projDir, '制作资料', '剧情与设定', 'WORLD-001_1.0.0.md'),
    [
      '| 原著称谓 | 全剧统一架空称谓 | 适用语境 |',
      '| --- | --- | --- |',
      '| 西八国 / 二鬼子 | **西半岛区** / **崇洋键盘侠** | 弹幕对比 |',
    ].join('\n') + '\n',
    'utf8',
  );

  if (includeBlindReviewRedactions) {
    运行项目(temp, 'DEMO99', true, ctx => {
      同步设定入库(ctx, {
        条目: [
          { 类型: 'STATE', 标题: 'STATE-001', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_1.0.0.md', 采用: true, 依据: '测试夹具采用' },
          { 类型: 'WORLD', 标题: 'WORLD-001', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_1.0.0.md', 采用: true, 依据: '测试夹具采用' },
          { 类型: 'CHAR', 标题: '01_田啸', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/01_田啸.md', 采用: true, 依据: '测试夹具采用' },
          { 类型: 'CHAR', 标题: '15_黑牙猪', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/15_黑牙猪.md', 采用: true, 依据: '测试夹具采用' },
        ],
      });
    });
  }

  // 剧本（含版本背书、顶部导语、场头戏眼与客观硬约束、黑牙猪词汇、未建卡配角“战略部女干事”、以及文末挑卡复盘；刻意让最后一场与 ## 集末状态 之间没有 --- 分隔线，测试边界兼容）
  const scriptPath = path.join(projDir, '制作资料', '剧本', '第5集', 'EP05_测试剧本.md');
  fs.writeFileSync(
    scriptPath,
    [
      '# 第 5 集《竹笼捕鱼》（1.2.1 网页红队终审收净定稿）',
      '',
      '> 本稿已按三轮意见全部收净；全集锁死无针织拉严深灰冬装，不恢复脱羽绒服穿厚毛衣，场 1/3 走蒙太奇省略并于集末标「（幕后留存）」，场 3 保宽树皮裹肉。本稿正文为纯戏剧分场稿，不含镜号、秒数、资产号与机位参数。',
      '',
      '> 依据原著 [第 4 章](../../原著分章/正文/Ch004.md)（L550–L554）改编。',
      '',
      '## 场 1　异星浅滩 · 清晨',
      '',
      '> **戏眼与三方认知差**：破水起鱼钩住观众（编剧自夸说明，不得带入送审稿）。',
      '> **项目专属戏剧锚点**：自然知识点＝古法竹鱼笱；借树干遮挡突刺禁血腥入眼特写；交接标签＝`[视觉锚点：不冻浅滩竹鱼笱]`。',
      '',
      '田啸从浅滩哗啦提起古法竹鱼笱，林子里还有黑牙猪脚印。',
      '',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！  ',
      '',
      '**高菁菁〔画外快报〕**　田啸冰河捞满笼鱼！',
      '',
      '**战略部女干事〔开口叮嘱〕**　有困难随时联系！',
      '',
      '> **后期公播弹幕层（起鱼窗）**：',
      '> - 无声滚动：`[龙国] 老周`「这是古法竹鱼笱！」',
      '> - 有声 `[西半岛区] 朴宰贤`（生硬洋腔中文）：「破笼也能捞鱼？」',
      '> - 有声 `[龙国] 老铁`：「刚死人降免疫，闭嘴！」',
      '',
      '---',
      '',
      '## 场 2　旧巴熊洞 · 午后',
      '',
      '> **戏眼与三方认知差**：烤鱼落袋，决定入林打猎。',
      '',
      '火堆噼啪，烤鱼滋滋冒油。',
      '',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '',
      '## 集末状态、数值与道具结余',
      '',
      '- 系统积分 60。',
      '',
      '## 原著逐段对照与删改清单',
      '',
      '| 原著行号 | 要点 | 处理 | 理由 |',
      '| --- | --- | --- | --- |',
      '| L550-555 | 起鱼烤鱼 | 保留 | 爽点 |',
      '',
      '## 知识库挑卡复盘',
      '',
      '- 用了卡 08。',
    ].join('\r\n') + '\r\n',
    'utf8',
  );

  return { temp, projDir, ctx: { id: 'DEMO99', dir: projDir }, scriptPath };
}

test('剧本导出：纯净盲审剥离 + 微封无截断角色补齐 + 原著内存脱敏与跨章钩子窗 + 纯有声字数统计', () => {
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  try {
    const ch4Path = path.join(projDir, '制作资料', '原著分章', '正文', 'Ch004.md');
    const ch4RawBefore = fs.readFileSync(ch4Path, 'utf8');

    const res = 导出剧本盲审包(ctx, {
      剧本: scriptPath,
      集: '第5集',
      目标时长: '125',
      类型: '连载追更集',
    });
    assert.equal(res.状态, 'ready');
    assert.equal(res.画幅, '16:9');
    // 正场台词：才两三公斤不够一百抽奖(11: "一百"读2字) + 田啸冰河捞满笼鱼(8) + 有困难随时联系(7) + 真香吃饱进林找大货(9) = 35
    // 有声弹幕：破笼也能捞鱼(6) + 刚死人降免疫闭嘴(8) = 14；无声滚动不计入
    assert.equal(res.正场台词字数, 35);
    assert.equal(res.有声弹幕字数, 14);
    assert.equal(res.纯有声总字数, 49);
    assert.equal(res.两档气口长句数, 0);
    assert.equal(res.画内超24字长句数, 0);
    assert.equal(res.画外超30字长句数, 0);
    assert.equal(res.原著切片章数, 1);
    assert.equal(res.含跨章钩子核对窗, true);

    const md = res.盲审包正文;
    assert.equal(md.split('\n')[0], SCRIPT_REVIEW_OPENING);
    assert.ok(md.indexOf('## 二、【待审改编剧本正文】') < md.indexOf('## 三、【原著参考片段】'));

    // 1. 干净盲审稿剥离验证 + 客观服装与防血腥红线自动提炼入微封
    assert.ok(md.includes('# 第 5 集《竹笼捕鱼》\n'));
    assert.ok(!md.includes('网页红队终审收净定稿'), '不得带过审背书与版本号');
    assert.ok(!md.includes('编剧自夸说明'), '不得带入场头戏眼与锚点');
    assert.ok(!md.includes('视觉锚点'), '微封不得带入下游交接标签');
    assert.ok(md.includes('本集锁定服装与审核借位红线'), '微封必须保留提炼后的服装锁与借位红线');
    assert.ok(md.includes('全集锁死无针织拉严深灰冬装'), '固定服装硬锁应提炼进微封');
    assert.ok(md.includes('保宽树皮裹肉'), '逗号并列导语末尾带蒙太奇与机位套话时，不得漏抽宽树皮硬锁');
    assert.ok(md.includes('借树干遮挡突刺禁近景直拍受击要害'), '防血腥借位红线应柔化并提炼进微封');
    assert.ok(!md.includes('原著逐段对照与删改清单'), '不得带入删改对照表');
    assert.ok(!md.includes('知识库挑卡复盘'), '不得带入挑卡复盘');
    assert.ok(md.includes('后期公播弹幕层（起鱼窗）'), '弹幕层必须保留');
    assert.ok(md.includes('## 集末状态、数值与道具结余'), '集末状态结余必须保留');

    // 2. 微封无截断 + 过滤黑牙猪生物卡 + 补齐未建卡配角 + 两档气口参考提示
    assert.ok(md.includes('绝不丢尾截断测试'), '身份定位不得被硬切截断');
    assert.ok(md.includes('不要在120字处被硬切掉'), '说话红线不得被硬切截断');
    assert.ok(md.includes('导致关键交接信息丢失'), 'STATE上集收口不得被硬切截断');
    assert.ok(!md.includes('**黑牙猪**'), '应过滤非人声生物卡');
    assert.ok(md.includes('**战略部女干事（本集未建独立卡配角）**'), '应自动补齐未建卡开口配角');
    assert.ok(md.includes('镜头前〔开口〕超 24 字'), '微封应分档展示气口参考提示');

    // 3. 原著内存脱敏 + 跨章钩子窗（且绝不修改原著磁盘文件）
    assert.ok(md.includes('田啸提起竹鱼笱'));
    assert.ok(!md.includes('西八国'), '微封与原著切片均不得出现敏感原词西八国');
    assert.ok(!md.includes('二鬼子'), '微封不得出现二鬼子原词');
    assert.ok(md.includes('西半岛区'), '原著切片与微封应使用架空词西半岛区');
    assert.ok(!md.includes('铬锰合金刀'), '严禁导出超出 L554 范围的未拍剧透行');
    assert.ok(md.includes('### 【下章开头跨章钩子核对区｜仅供核对集尾钩子原词，严禁超前引入后续新规与道具】'), '触及章尾时应附带醒目围栏的跨章钩子核对窗');
    assert.ok(md.includes('新手保护期，正式结束'), '跨章钩子窗应包含下章开头广播原词');
    assert.ok(!md.includes('绝不能进入12行跨章钩子窗'), '跨章钩子窗严禁超出前12行');
    assert.equal(fs.readFileSync(ch4Path, 'utf8'), ch4RawBefore, '磁盘原著分章母本必须字节不变');

    // 4. 精确 STATE 未命中不兜底末行 + 阿拉伯数字读音折算 + 精准局部脱敏验证（不误伤菊花茶）
    const missStateRes = 导出剧本盲审包(ctx, { 剧本: scriptPath, 集: '第99集', 上集: '第98集' });
    assert.ok(missStateRes.盲审包正文.includes('拒绝静默兜底末行'), 'STATE未命中时严禁静默兜底末行');
    assert.equal(analyzeScriptCapacity('**田啸〔开口〕**　黑牙猪六百二十千克，到账12,850积分。').dialogueChars, 21);
    const ch4WithSensitive = fs.readFileSync(ch4Path, 'utf8').replace('田啸把小鱼穿枝烤上，心里算账不够一百抽奖。', '印国选手陨落；弱点：脖子，菊花，肚皮；桌面留着菊花茶。');
    fs.writeFileSync(ch4Path, ch4WithSensitive, 'utf8');
    const sensRes = 导出剧本盲审包(ctx, { 剧本: scriptPath, 集: '第5集' });
    assert.ok(sensRes.盲审包正文.includes('南亚区选手陨落'));
    assert.ok(sensRes.盲审包正文.includes('弱点：脖子，后臀，肚皮'));
    assert.ok(sensRes.盲审包正文.includes('菊花茶'), '精准上下文替换不得误伤日常词汇菊花茶');
    assert.equal(sensRes.涉外弹幕超16字预警数, 0, '未超 16 字涉外弹幕不得预警');
    const dm14Script = path.join(projDir, 'dm_14.md');
    fs.writeFileSync(dm14Script, [
      '# 第 12 集《涉外14字不预警》',
      '## 场 1｜异星谷地 · 白昼',
      '田啸烤肉。',
      '> **后期公播弹幕层**：',
      '> - 有声：[西半岛区] 朴宰贤「阿西吧！一顿炫三斤虎肉太浪费！」',
      '## 集末状态',
      '- 完。',
    ].join('\n'));
    assert.equal(导出剧本盲审包(ctx, { 剧本: dm14Script, 集: '第12集' }).涉外弹幕超16字预警数, 0, '11-16 字涉外自然普通话弹幕不得触发预警');
    const dmWarnScript = path.join(projDir, 'dm_over16.md');
    fs.writeFileSync(dmWarnScript, [
      '# 第 12 集《涉外16字阈值》',
      '## 场 1｜异星谷地 · 白昼',
      '田啸烤肉。',
      '> **后期公播弹幕层**：',
      '> - 有声：[西半岛区] 朴宰贤「阿西吧！一顿炫三斤虎肉实在太浪费了吧啊！」',
      '## 集末状态',
      '- 完。',
    ].join('\n'));
    const dmWarnExport = 导出剧本盲审包(ctx, { 剧本: dmWarnScript, 集: '第12集' });
    assert.equal(dmWarnExport.涉外弹幕超16字预警数, 1, '17+ 字涉外有声弹幕应触发预警');
    assert.ok(dmWarnExport.盲审包正文.includes('涉外有声弹幕超 16 字'));
    fs.writeFileSync(ch4Path, ch4RawBefore, 'utf8');

    // 验证 --拆附件目录 拆成极简指令 + 剧本正文附件 + 原著切片附件
    const attachDir = path.join(projDir, 'attach_out');
    const splitRes = 导出剧本盲审包(ctx, { 剧本: scriptPath, 集: '第5集', 上集: '第4集', 目标时长: 120, 拆附件目录: attachDir });
    assert.ok(splitRes.附件包, '应返回附件包清单');
    assert.equal(splitRes.附件包.附件文件列表.length, 2, '应拆出剧本附件与原著参考片段附件');
    const scriptAttachText = fs.readFileSync(path.join(projDir, splitRes.附件包.附件文件列表[0]), 'utf8');
    const novelAttachText = fs.readFileSync(path.join(projDir, splitRes.附件包.附件文件列表[1]), 'utf8');
    assert.ok(!scriptAttachText.includes('编剧自夸说明'));
    assert.ok(novelAttachText.includes('一位西半岛区观众嗤笑'));
    assert.ok(!novelAttachText.includes('西八国'));
    assert.ok(novelAttachText.includes('新手保护期，正式结束'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('剧本回填：CRLF/行尾空白容错 + 单块多对替换 + 同场多块叠加 + 无 --- 尾场替换', () => {
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  try {
    const replyPath = path.join(projDir, 'web_reply_ok.md');
    const replyText = [
      '【结论评级】：微调可过',
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！',
      '<<<REPLACE>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，离一百抽奖还差一截！',
      '<<<SEARCH>>>',
      '**高菁菁〔画外快报〕**　田啸冰河捞满笼鱼！',
      '<<<REPLACE>>>',
      '**高菁菁〔画外快报〕**　别国刚折人，田啸却捞了满笼银鱼！',
      '<<<END_SCRIPT_PATCH>>>',
      '',
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，离一百抽奖还差一截！',
      '<<<REPLACE>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，全烤了进林找大货！',
      '<<<END_SCRIPT_PATCH>>>',
      '',
      '<<<SCRIPT_PATCH mode="scene" scene="场 2">>>',
      '## 场 2　旧巴熊洞 · 午后',
      '',
      '> **戏眼与三方认知差**：烤鱼焦香打脸后立即入林。',
      '',
      '篝火噼啪作响，烤鱼滋滋冒油。',
      '',
      '**田啸〔开口〕**　趁热吃完，进林寻大货！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\r\n');
    fs.writeFileSync(replyPath, replyText, 'utf8');

    const patches = parseScriptPatches(replyText);
    assert.equal(patches.length, 3);
    assert.equal(patches[0].pairs.length, 2);

    // 1) 演练模式不落盘
    const origContent = fs.readFileSync(scriptPath, 'utf8');
    const dry = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: replyPath, 演练: true });
    assert.equal(dry.状态, 'checked');
    assert.equal(dry.已写入, false);
    assert.equal(dry.应用替换项数, 4);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), origContent);

    // 2) 实写模式生效，保留文末台账与原 CRLF 换行；验证部分元信息更新、紧贴标题无空行回填、多轮回填均不丢元信息且不粘连 blockquote
    const replyPartialMeta = path.join(projDir, 'web_reply_scene_partial_meta.md');
    fs.writeFileSync(replyPartialMeta, [
      '<<<SCRIPT_PATCH mode="scene" scene="场 1">>>',
      '## 场 1　异星浅滩 · 清晨',
      '> **戏眼与三方认知差**：首轮局部更新戏眼。',
      '田啸从浅滩哗啦提起古法竹鱼笱，顺手将竹鱼笱沉回浅滩压稳。',
      '',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const partialRes = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: replyPartialMeta, 演练: false });
    assert.equal(partialRes.状态, 'checked');

    const replyNoMeta = path.join(projDir, 'web_reply_scene_nometa.md');
    fs.writeFileSync(replyNoMeta, [
      '<<<SCRIPT_PATCH mode="scene" scene="场 1">>>',
      '## 场 1　异星浅滩 · 清晨',
      '田啸从浅滩哗啦提起古法竹鱼笱，顺手将竹鱼笱沉回浅滩压稳并码石块。',
      '',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const keepMetaDry = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: replyNoMeta, 演练: false });
    assert.equal(keepMetaDry.状态, 'checked');
    const afterSceneKeep = fs.readFileSync(scriptPath, 'utf8').replace(/\r\n/gu, '\n');
    assert.ok(afterSceneKeep.includes('首轮局部更新戏眼'), '二轮无元信息 mode="scene" 应保留首轮更新后的【戏眼】');
    assert.ok(afterSceneKeep.includes('项目专属戏剧锚点'), '二轮无元信息 mode="scene" 不应因首轮空行隔断丢失【戏剧锚点】');
    assert.ok(
      afterSceneKeep.includes('> **项目专属戏剧锚点**：自然知识点＝古法竹鱼笱；借树干遮挡突刺禁血腥入眼特写；交接标签＝`[视觉锚点：不冻浅滩竹鱼笱]`。\n\n田啸从浅滩哗啦提起古法竹鱼笱，顺手将竹鱼笱沉回浅滩压稳并码石块。'),
      '保留的场头 > 引用块后必须带空行，严禁与首段正文粘连',
    );

    // 先恢复再跑原有的多块叠加与场2替换测试
    fs.writeFileSync(scriptPath, origContent, 'utf8');
    const real = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: replyPath, 演练: false });
    assert.equal(real.状态, 'checked');
    assert.equal(real.已写入, true);
    const updated = fs.readFileSync(scriptPath, 'utf8');
    assert.ok(updated.includes('\r\n'), '应保留原文件 CRLF 换行符');
    assert.ok(updated.includes('全烤了进林找大货！'), '同场第二块应叠加生效');
    assert.ok(updated.includes('趁热吃完，进林寻大货！'), '无 --- 分隔线的最后一场替换应成功');
    assert.ok(updated.includes('## 集末状态、数值与道具结余'), '集末状态绝不能被截丢');
    assert.ok(updated.includes('## 原著逐段对照与删改清单'), '原著对照表绝不能被截丢');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('剧本回填硬门禁：双向保密拦截（闭口洗开口 & 开口泄私域系统）+ 括号破坏 + 工程词拦截', () => {
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  try {
    // A. 把闭口 OS 洗成开口 -> 阻断
    const r1 = path.join(projDir, 'bad_closed_to_open.md');
    fs.writeFileSync(r1, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！',
      '<<<REPLACE>>>',
      '**田啸〔开口〕**　才两三公斤，全烤了吧！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const res1 = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: r1, 演练: true });
    assert.equal(res1.状态, 'blocked');
    assert.ok(res1.错误.some(e => e.includes('双向保密拦截') && e.includes('闭口')));

    // B. 公播〔开口〕泄露私域系统底牌（高级抽奖/系统积分） -> 阻断
    const r2 = path.join(projDir, 'bad_public_leak.md');
    fs.writeFileSync(r2, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '<<<REPLACE>>>',
      '**田啸〔开口〕**　攒够系统积分我就能开高级抽奖了！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const res2 = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: r2, 演练: true });
    assert.equal(res2.状态, 'blocked');
    assert.ok(res2.错误.some(e => e.includes('双向保密拦截') && e.includes('系统积分')));

    // C. 洗坏全角六角括号降为格式建议（警告），混入机位焦段仍阻断
    const r3 = path.join(projDir, 'bad_format_eng.md');
    fs.writeFileSync(r3, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '火堆噼啪，烤鱼滋滋冒油。',
      '',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '<<<REPLACE>>>',
      '切 85mm 大特写，烤鱼滋滋冒油。',
      '',
      '**田啸(开口)**　真香，吃饱进林找大货。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const res3 = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: r3, 演练: true });
    assert.equal(res3.状态, 'blocked');
    assert.ok(res3.警告.some(w => w.includes('格式建议')));
    assert.ok(res3.错误.some(e => e.includes('纯戏剧边界拦截') && e.includes('85mm')));

    // D. 回填敏感原国名回流（西八国） -> 阻断
    const r4 = path.join(projDir, 'bad_raw_sensitive.md');
    fs.writeFileSync(r4, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '<<<REPLACE>>>',
      '**田啸〔开口〕**　让西八国好好看着吧！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const res4 = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: r4, 演练: true });
    assert.equal(res4.状态, 'blocked');
    assert.ok(res4.错误.some(e => e.includes('合规称谓拦截') && e.includes('西八国')));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('长镜头局部开口字速提取：不双算【声音】段、剔除面板字样与闭口OS、精准抓出 29s 长镜局部爆窗峰值', () => {
  const longPrompt = [
    '29 秒，16:9。',
    '',
    '【时间线与动作】',
    '0.0—12.0 秒：全息光幕展开显示「国家定向通话 // 龙国战略部」，田啸默念“千万别出岔子”，洞外风声“呼呼”掠过。',
    '12.0—15.0 秒：白发专家以 {{ref 6}} 急促直授：“洞外有干竹林找干枯竹片一片压稳另一片反复猛锯擦黑发烫！”',
    '15.0—29.0 秒：田啸点头起身奔向洞口，挂断发出“啪”轻响。',
    '',
    '【声音】',
    '12.0—15.0 秒白发专家复述“洞外有干竹林找干枯竹片一片压稳另一片反复猛锯擦黑发烫！”',
  ].join('\n');

  const stat = analyzePromptSpeechRate(longPrompt, 29);
  // 纯开口台词只有 12.0-15.0s 那 26 字，不得把【声音】段再算一次变成 52 字，也不能把面板字样/默念/呼呼/啪算进去
  assert.equal(stat.totalSpokenChars, 26);
  assert.equal(stat.overallRate, 0.9);
  assert.ok(stat.peakSubWindow, '必须提取到局部说话子窗口峰值');
  assert.equal(stat.peakSubWindow.range, '12-15s');
  assert.equal(stat.peakSubWindow.rate, 8.67);
  assert.ok(stat.warnings.some(w => w.includes('局部子窗偏快提醒')), '全镜均速虽低，但局部子窗 8.67 字/秒必须报偏快提醒');
});

test('分镜导出与回填：PROMPT_BODY 隔离 + audio_plan 防污染 + 违禁词/槽位拦截 + 秒数与哈希/文件名联动 + 拆镜', () => {
  const { temp, ctx, projDir } = makeFixtureProject();
  try {
    // 准备 1：实送净稿目录 + 交接单
    const txtDir = path.join(projDir, '制作资料', '剧本', '第5集', '实送净稿_test');
    const txtFile = path.join(txtDir, 'EP5-NEW01_洞口对话_9s_Magi2_1080p.txt');
    const origTxt = [
      '9 秒，16:9，1080p，24fps。',
      'UE5 半写实 3D CG，参考 @图片1 场景与 @图片2 青年（@音频1 声线）。',
      '0.0—4.0 秒：青年抬头低声开口：“夜里太冷，得抓紧生火。”',
      '4.0—9.0 秒：寒风拂动额发，稳帧收束。One continuous camera move, no cuts.',
    ].join('\n');
    fs.writeFileSync(txtFile, origTxt, 'utf8');
    fs.writeFileSync(
      path.join(projDir, '制作资料', '剧本', '第5集', 'EP5_Magi2_手点交接单.md'),
      [
        '### 1. `EP5-NEW01`',
        '- 实送净稿：[EP5-NEW01](实送净稿_test/EP5-NEW01_洞口对话_9s_Magi2_1080p.txt)',
        '  1. `@图片1`：[洞口空景.png](../../生产过程/制作准备/Toonflow工作区/refs/洞口空景.png)',
      ].join('\n'),
      'utf8',
    );

    // 导出分镜包验证 【镜头提示词正文】 隔离
    const expTxt = 导出分镜盲审包(ctx, { 来源: txtDir });
    assert.equal(expTxt.状态, 'ready');
    assert.equal(expTxt.待审镜数, 1);
    assert.equal(expTxt.盲审包正文.split('\n')[0], STORYBOARD_REVIEW_OPENING);
    assert.ok(expTxt.盲审包正文.includes('【镜头提示词正文】\n9 秒，16:9，1080p，24fps。'));
    assert.ok(expTxt.盲审包正文.includes('【镜头提示词正文结束】'));

    // 回填违禁词拦截（含项目专属禁用词 蓝星观众；引号内对白不误杀，引号外必拦截）
    const badMetaReply = path.join(projDir, 'shot_bad_meta.md');
    fs.writeFileSync(badMetaReply, [
      '<<<SHOT_PATCH seg="EP5-NEW01" mode="replace">>>',
      '<<<SEARCH>>>',
      '4.0—9.0 秒：寒风拂动额发，稳帧收束。One continuous camera move, no cuts.',
      '<<<REPLACE>>>',
      '4.0—9.0 秒：底部留字幕安全区给后期叠字，蓝星观众惊叹，严禁穿模。One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const badMetaRes = 回填分镜Patch(ctx, { 目标: txtDir, 回执: badMetaReply, 演练: true });
    assert.equal(badMetaRes.状态, 'blocked');
    assert.ok(badMetaRes.错误.some(e => e.includes('字幕安全区') && e.includes('蓝星观众') && e.includes('严禁')));

    // 回填槽位丢失拦截
    const badSlotReply = path.join(projDir, 'shot_bad_slot.md');
    fs.writeFileSync(badSlotReply, [
      '<<<SHOT_PATCH seg="EP5-NEW01" mode="update" channel="oiioii_magi2" duration="9" resolution="1080p" ref_change="none">>>',
      '9 秒，16:9，1080p，24fps。参考 @图片1 场景，青年抬头低声开口：“夜里太冷。”One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const badSlotRes = 回填分镜Patch(ctx, { 目标: txtDir, 回执: badSlotReply, 演练: true });
    assert.equal(badSlotRes.状态, 'blocked');
    assert.ok(badSlotRes.错误.some(e => e.includes('参考标签与原绑定不一致') && e.includes('@图片2')));

    // 合规 update + 改秒数 (9 -> 11) + audio_plan="zero_ref_post_tts" + 文件名联动重命名 + 交接单强提醒
    const goodTxtReply = path.join(projDir, 'shot_good_update.md');
    fs.writeFileSync(goodTxtReply, [
      '<<<SHOT_PATCH seg="EP5-NEW01" mode="update" channel="oiioii_magi2" duration="11" resolution="1080p" ref_change="drop @音频1" audio_plan="zero_ref_post_tts">>>',
      '11 秒，16:9，1080p，24fps。',
      'UE5 半写实 3D CG，参考 @图片1 场景与 @图片2 青年。',
      '0.0—5.5 秒：青年双唇自然轻合，低头端详枯竹，目光沉静。',
      '5.5—11.0 秒：寒风拂动黑碎额发，呼吸化作淡白雾气稳帧收束。One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');

    const dryTxt = 回填分镜Patch(ctx, { 目标: txtDir, 回执: goodTxtReply, 演练: true });
    assert.equal(dryTxt.状态, 'checked');
    assert.equal(dryTxt.已写入, false);
    assert.ok(dryTxt.文件名联动提醒.some(m => m.includes('_9s_') && m.includes('_11s_') && m.includes('EP5_Magi2_手点交接单.md')));
    assert.ok(dryTxt.音频方案提醒.some(m => m.includes('0 音净轨')));
    assert.ok(fs.existsSync(txtFile), '演练模式不得重命名或修改文件');

    const realTxt = 回填分镜Patch(ctx, { 目标: txtDir, 回执: goodTxtReply, 演练: false });
    assert.equal(realTxt.状态, 'checked');
    assert.equal(realTxt.已写入, true);
    const renamedFile = path.join(txtDir, 'EP5-NEW01_洞口对话_11s_Magi2_1080p.txt');
    assert.ok(fs.existsSync(renamedFile), '改秒数后应同步重命名带秒数后缀的净稿文件');
    assert.ok(!fs.existsSync(txtFile), '旧秒数文件名应已移除');

    // 准备 2：OiiOii composition + drafts_result 联动更新 duration 与 promptSha256 + 拆镜草稿
    const oiioiiDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'OiiOii短段手点入口');
    const wavRel = 'refs/voice_2s.wav';
    fs.writeFileSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', wavRel), makeWav(2.0));
    const compPath = path.join(oiioiiDir, 'oiioii_composition.json');
    const draftsPath = path.join(oiioiiDir, 'oiioii_drafts_result.json');
    const origOiiPrompt = '8 秒，16:9，1080p，24fps。参考 @图片1 场景与 @音频1 青年低语：“准备动手。”One continuous camera move, no cuts.';
    fs.writeFileSync(compPath, JSON.stringify({
      nodes: [
        {
          client_id: 'ep5_n1',
          title: 'EP5-SEG02｜洞口低语',
          prompt: origOiiPrompt,
          generation_config: { mcp_method_name: 'generate_video_magi2', model_version: '2', ratio: '16:9', duration: 8, resolution: '1080p' },
          references: [
            { kind: 'media', media_type: 'image', uri: 'hogi://image/img1.png' },
            { kind: 'media', media_type: 'audio', uri: 'hogi://audio/aud1.wav' },
          ],
        },
        {
          client_id: 'ep5_n0',
          title: 'EP5-SEG01｜已回片旧段',
          prompt: '【终止状态】\n青年已站定洞口望向雪林。',
          generation_config: { mcp_method_name: 'generate_video_magi2', model_version: '2', ratio: '16:9', duration: 6, resolution: '1080p' },
          references: [],
        },
      ],
    }, null, 2), 'utf8');
    fs.writeFileSync(draftsPath, JSON.stringify({
      mapping: [
        {
          seg: 'EP5-SEG02',
          client_id: 'ep5_n1',
          ep: 'EP5',
          status: 'empty',
          duration: 8,
          resolution: '1080p',
          refUris: ['hogi://image/img1.png', 'hogi://audio/aud1.wav'],
          refLocalPaths: ['refs/scene.png', wavRel],
          promptSha256: 'oldhash',
        },
        {
          seg: 'EP5-SEG01',
          client_id: 'ep5_n0',
          ep: 'EP5',
          status: 'generated_adopted',
          duration: 6,
          resolution: '1080p',
          refUris: [],
          refLocalPaths: [],
        },
      ],
    }, null, 2), 'utf8');

    // --仅待生成：已回片旧段应折叠为 1 行末态摘要
    const expOii = 导出分镜盲审包(ctx, { 来源: compPath, 仅待生成: true });
    assert.equal(expOii.待审镜数, 1);
    assert.equal(expOii.已折旧镜数, 1);
    assert.ok(expOii.盲审包正文.includes('[已回片连戏参考] EP5-SEG01'));
    assert.ok(expOii.盲审包正文.includes('2.00s / ≤15s'));

    const oiiReply = path.join(projDir, 'oii_reply.md');
    const newOiiPrompt = '10 秒，16:9，1080p，24fps。参考 @图片1 场景与 @音频1 青年沉声低语：“风停了，立刻动手。”寒风轻拂衣领，全程保留纯粹现场环境实声。One continuous camera move, no cuts.';
    fs.writeFileSync(oiiReply, [
      '<<<SHOT_PATCH seg="EP5-SEG02" mode="update" channel="oiioii_magi2" duration="10" resolution="1080p" ref_change="none">>>',
      newOiiPrompt,
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const oiiApplied = 回填分镜Patch(ctx, { 目标: compPath, 回执: oiiReply, 演练: false });
    assert.equal(oiiApplied.状态, 'checked');
    assert.equal(oiiApplied.已写入, true);
    const updatedComp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
    const updatedDrafts = JSON.parse(fs.readFileSync(draftsPath, 'utf8'));
    assert.equal(updatedComp.nodes[0].generation_config.duration, 10);
    assert.equal(updatedDrafts.mapping[0].duration, 10);
    const expectedHash = sha256Text(compileOiiOiiPromptTags(newOiiPrompt, ['hogi://image/img1.png', 'hogi://audio/aud1.wav']));
    assert.equal(updatedDrafts.mapping[0].promptSha256, expectedHash);

    // 拆镜校验：合法单字母后缀落盘草稿，非法 _1 后缀拦截
    const splitBad = path.join(projDir, 'split_bad.md');
    fs.writeFileSync(splitBad, [
      '<<<SHOT_PATCH seg="EP5-SEG02" mode="split" split_into="EP5-SEG02_1,EP5-SEG02_2">>>',
      '--- PART EP5-SEG02_1 | channel="oiioii_magi2" | duration="6" | resolution="1080p" ---',
      '6 秒，16:9，1080p，24fps。参考 @图片1 场景，寒风掠过树梢。One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const splitBadRes = 回填分镜Patch(ctx, { 目标: compPath, 回执: splitBad, 演练: true });
    assert.equal(splitBadRes.状态, 'blocked');
    assert.ok(splitBadRes.错误.some(e => e.includes('单字母后缀规范')));

    const splitGood = path.join(projDir, 'split_good.md');
    fs.writeFileSync(splitGood, [
      '<<<SHOT_PATCH seg="EP5-SEG02" mode="split" split_into="EP5-SEG02A,EP5-SEG02B">>>',
      '--- PART EP5-SEG02A | channel="oiioii_magi2" | duration="6" | resolution="1080p" | refs="@图片1" ---',
      '6 秒，16:9，1080p，24fps。参考 @图片1 场景，寒风掠过树梢。One continuous camera move, no cuts.',
      '--- PART EP5-SEG02B | channel="oiioii_magi2" | duration="6" | resolution="1080p" | refs="@图片1,@音频1" ---',
      '6 秒，16:9，1080p，24fps。参考 @图片1 场景与 @音频1 低语：“准备动手。”One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const splitGoodRes = 回填分镜Patch(ctx, { 目标: compPath, 回执: splitGood, 演练: false });
    assert.equal(splitGoodRes.状态, 'checked');
    assert.equal(splitGoodRes.拆镜组数, 1);
    assert.ok(fs.existsSync(path.join(oiioiiDir, '拆镜草稿', 'EP5-SEG02A_6s_1080p.txt')));
    assert.ok(fs.existsSync(path.join(oiioiiDir, '拆镜草稿', 'EP5-SEG02B_6s_1080p.txt')));

    // 验证 parseShotPatches 能正确识别 audio_plan
    const parsedPatches = parseShotPatches(fs.readFileSync(goodTxtReply, 'utf8'));
    assert.equal(parsedPatches[0].audioPlan, 'zero_ref_post_tts');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('工作室 CLI 端到端集成：盲审 导出剧本 / 导出分镜 子命令正常响应', () => {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, '工作室', '入口', '工作室.mjs'), '--帮助'],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true },
  );
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout).结果;
  for (const cmd of ['盲审 导出剧本', '盲审 回填剧本', '盲审 导出分镜', '盲审 回填分镜']) {
    assert.ok(out.命令.includes(cmd), `CLI 帮助列表应包含 ${cmd}`);
  }
});

test('CODE-08① 双向保密/泄密扫描兼容 **角色**〔开口〕：台词 与 **角色**〔闭口 OS〕 写法', () => {
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  try {
    // 1. 容量统计应识别 **角色**〔开口〕：台词
    assert.equal(analyzeScriptCapacity('**田啸**〔开口〕：今日风雪渐大。').dialogueChars, 6);

    // 2. 反例：使用 **角色**〔开口〕：台词 泄露私域关键词 -> 必须拦截
    const leakBoldSplit = path.join(projDir, 'leak_bold_split.md');
    fs.writeFileSync(leakBoldSplit, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '<<<REPLACE>>>',
      '**田啸**〔开口〕：攒够系统积分我就能开高级抽奖了！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const leakRes = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: leakBoldSplit, 演练: true });
    assert.equal(leakRes.状态, 'blocked');
    assert.ok(leakRes.错误.some(e => e.includes('双向保密拦截') && e.includes('系统积分')));

    // 3. 反例：把原有〔闭口 OS〕洗为 **角色**〔开口〕：台词 -> 必须拦截
    const closedToOpenSplit = path.join(projDir, 'closed_to_open_split.md');
    fs.writeFileSync(closedToOpenSplit, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔闭口 OS〕**　才两三公斤，不够一百抽奖！',
      '<<<REPLACE>>>',
      '**田啸**〔开口〕：才两三公斤，全烤了吧！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const c2oRes = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: closedToOpenSplit, 演练: true });
    assert.equal(c2oRes.状态, 'blocked');
    assert.ok(c2oRes.错误.some(e => e.includes('双向保密拦截') && e.includes('闭口')));

    // 4. 正例：**角色**〔开口〕：正常台词 与 豁免角色 **系统小向导**〔画外〕：系统积分 -> 放行
    const okBoldSplit = path.join(projDir, 'ok_bold_split.md');
    fs.writeFileSync(okBoldSplit, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　真香，吃饱进林找大货。',
      '<<<REPLACE>>>',
      '**田啸**〔开口〕：风大，吃饱进林找大货。\n\n**系统小向导**〔画外〕：当前系统积分 60。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const okRes = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: okBoldSplit, 演练: true });
    assert.equal(okRes.状态, 'checked', JSON.stringify(okRes.错误));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-08② validateSplitChildName 严格要求父段号+1位大写字母，拦截小写后缀与偏离父段名', () => {
  // 正例：标准单字母 & 已有大写字母父段号再追加1位大写字母（如 S15B -> S15BA）
  assert.equal(validateSplitChildName('EP5-SEG02', 'EP5-SEG02A'), null);
  assert.equal(validateSplitChildName('EP5-S15B', 'EP5-S15BA'), null);
  assert.equal(validateSplitChildName('S15B', 'S15BA'), null);

  // 反例：小写后缀、偏离父段名、下划线、数字、双字母
  for (const [parent, badChild] of [
    ['EP5-SEG02', 'EP5-SEG02_a'],
    ['EP5-SEG02', 'EP5-SEG02a'],
    ['EP5-SEG02', 'FOO_BARX'],
    ['EP5-SEG02', 'EP5-SEG02_A'],
    ['EP5-SEG02', 'EP5-SEG02AB'],
    ['EP5-SEG02', 'EP5-SEG02_1'],
    ['EP5-SEG02', 'EP5-SEG02'],
  ]) {
    const err = validateSplitChildName(parent, badChild);
    assert.ok(typeof err === 'string' && err.includes('单字母后缀规范'), `${parent} -> ${badChild} 必须返回报错`);
  }

  // 端到端通过 回填分镜Patch 验证
  const { temp, ctx, projDir } = makeFixtureProject();
  try {
    const txtDir = path.join(projDir, '制作资料', '剧本', '第5集', '实送净稿_test');
    fs.writeFileSync(
      path.join(txtDir, 'EP5-S15B_雪林收尾_8s_Magi2_1080p.txt'),
      '8 秒，16:9，1080p。参考 @图片1 场景，寒风掠过林梢。One continuous camera move, no cuts.\n',
      'utf8',
    );
    const badSplitReply = path.join(projDir, 'split_bad_code08.md');
    fs.writeFileSync(badSplitReply, [
      '<<<SHOT_PATCH seg="EP5-S15B" mode="split" split_into="EP5-S15B_a,FOO_BARX">>>',
      '--- PART EP5-S15B_a | channel="oiioii_magi2" | duration="4" | resolution="1080p" ---',
      '4 秒，16:9，1080p。参考 @图片1 场景，寒风掠过树梢。One continuous camera move, no cuts.',
      '--- PART FOO_BARX | channel="oiioii_magi2" | duration="4" | resolution="1080p" ---',
      '4 秒，16:9，1080p。参考 @图片1 场景，雪花飘落。One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const badRes = 回填分镜Patch(ctx, { 目标: txtDir, 回执: badSplitReply, 演练: true });
    assert.equal(badRes.状态, 'blocked');
    assert.ok(badRes.错误.some(e => e.includes('EP5-S15B_a') && e.includes('单字母后缀规范')));
    assert.ok(badRes.错误.some(e => e.includes('FOO_BARX') && e.includes('单字母后缀规范')));

    const goodSplitReply = path.join(projDir, 'split_s15ba.md');
    fs.writeFileSync(goodSplitReply, [
      '<<<SHOT_PATCH seg="EP5-S15B" mode="split" split_into="EP5-S15BA,EP5-S15BB">>>',
      '--- PART EP5-S15BA | channel="oiioii_magi2" | duration="4" | resolution="1080p" ---',
      '4 秒，16:9，1080p。参考 @图片1 场景，寒风掠过树梢。One continuous camera move, no cuts.',
      '--- PART EP5-S15BB | channel="oiioii_magi2" | duration="4" | resolution="1080p" ---',
      '4 秒，16:9，1080p。参考 @图片1 场景，雪花静静飘落。One continuous camera move, no cuts.',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const goodRes = 回填分镜Patch(ctx, { 目标: txtDir, 回执: goodSplitReply, 演练: true });
    assert.equal(goodRes.状态, 'checked', JSON.stringify(goodRes.错误));
    assert.equal(goodRes.拆镜组数, 1);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-08③ parseSearchReplacePairs 与剧本回填保留 REPLACE 段末尾有效空行', () => {
  // 1. 直接解析测试（单对 & 多对末尾带空行）
  const body = '<<<SEARCH>>>\n甲\n<<<REPLACE>>>\n乙\n\n<<<SEARCH>>>\n丙\n<<<REPLACE>>>\n丁\n';
  const pairs = parseSearchReplacePairs(body);
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].replace, '乙\n');
  assert.equal(pairs[1].replace, '丁\n', '末段 REPLACE 末尾空行不得被 \\s*$ 前瞻吞掉');

  // 反例/对照：无尾空行时不额外多加换行
  const compactPairs = parseSearchReplacePairs('<<<SEARCH>>>\n甲\n<<<REPLACE>>>\n乙');
  assert.equal(compactPairs[0].replace, '乙');

  // 2. 端到端剧本回填验证保留尾空行
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  try {
    const replyTrailingBlank = path.join(projDir, 'trailing_blank_reply.md');
    fs.writeFileSync(replyTrailingBlank, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
      '<<<SEARCH>>>',
      '火堆噼啪，烤鱼滋滋冒油。',
      '<<<REPLACE>>>',
      '火堆噼啪，烤鱼滋滋冒油，油星落入炭灰。',
      '',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');

    const res = 回填剧本Patch(ctx, { 剧本: scriptPath, 回执: replyTrailingBlank, 演练: false });
    assert.equal(res.状态, 'checked', JSON.stringify(res.错误));
    const after = fs.readFileSync(scriptPath, 'utf8').replace(/\r\n/g, '\n');
    assert.ok(
      after.includes('火堆噼啪，烤鱼滋滋冒油，油星落入炭灰。\n\n\n**田啸〔开口〕**'),
      'REPLACE 末尾空行应完整保留到回填后的文本中',
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-08④ 交接单附件正则支持 <带空格或括号的路径> 与路径中成对括号', () => {
  const { temp, ctx, projDir } = makeFixtureProject();
  try {
    const txtDir = path.join(projDir, '制作资料', '剧本', '第5集', '实送净稿_test');
    const toonsRefs = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'refs');
    const pairedDir = path.join(toonsRefs, '子目录(测试)');
    fs.mkdirSync(pairedDir, { recursive: true });

    const spacedImg = path.join(toonsRefs, '场景 (带空格 版).png');
    const pairedWav = path.join(pairedDir, '音色(v2).wav');
    fs.writeFileSync(spacedImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(pairedWav, makeWav(2.0));

    fs.writeFileSync(
      path.join(txtDir, 'EP5-SPACE01_路径测试_8s_Magi2_1080p.txt'),
      '8 秒，16:9，1080p。参考 @图片1 场景（@音频1 声线），寒风掠过林梢。One continuous camera move, no cuts.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, '制作资料', '剧本', '第5集', 'EP5_Magi2_手点交接单.md'),
      [
        '### 1. `EP5-SPACE01`',
        '  1. `@图片1`：[场景 (带空格 版).png](<../../../生产过程/制作准备/Toonflow工作区/refs/场景 (带空格 版).png>)（带空格与括号）',
        '  2. `@音频1`：[音色(v2).wav](../../../生产过程/制作准备/Toonflow工作区/refs/子目录(测试)/音色(v2).wav)（路径含成对括号）',
      ].join('\n'),
      'utf8',
    );

    const refMap = parseHandoffRefsForTxtDir(txtDir);
    const refs = refMap.get('EP5-SPACE01') || [];
    assert.equal(refs.length, 2, '必须完整解析 <> 路径与成对括号路径');
    assert.equal(refs[0].absPath, path.resolve(spacedImg));
    assert.equal(refs[1].absPath, path.resolve(pairedWav));

    const exp = 导出分镜盲审包(ctx, { 来源: txtDir });
    assert.equal(exp.状态, 'ready');
    assert.ok(exp.盲审包正文.includes('@图片1(image): 场景 (带空格 版).png'));
    assert.ok(exp.盲审包正文.includes('@音频1(audio/2.00s): 音色(v2).wav'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('STRUCT-01 多剧解耦：无 blindReviewRedactions 时不含任何 IP004 私有词，有配置时注入【剧集微封】并生效', () => {
  // A. 无 blindReviewRedactions 的新剧：零 IP004 硬编码词污染
  const { temp: t1, ctx: c1, projDir: p1, scriptPath: s1 } = makeFixtureProject({ includeBlindReviewRedactions: false });
  try {
    fs.rmSync(path.join(p1, '制作资料', '剧情与设定', 'WORLD-001_1.0.0.md'));
    fs.rmSync(path.join(p1, '制作资料', '剧情与设定', 'STATE-001_1.0.0.md'));
    fs.rmSync(path.join(p1, '制作资料', '剧情与设定', '角色', '01_田啸.md'));
    fs.rmSync(path.join(p1, '制作资料', '剧情与设定', '角色', '15_黑牙猪.md'));
    const scriptText = [
      '# 第 1 集《初入雪原》',
      '',
      '> 依据原著 [第 4 章](../../原著分章/正文/Ch004.md)（L550–L554）改编。',
      '',
      '## 场 1　雪原',
      '',
      '林舟拾起木棍，前面提到系统积分与西八国。',
      '',
      '**林舟〔开口〕**　风很大。',
    ].join('\n');
    fs.writeFileSync(s1, scriptText, 'utf8');

    const expClean = 导出剧本盲审包(c1, { 剧本: s1, 集: '第1集' });
    assert.equal(expClean.状态, 'ready');
    const mdClean = expClean.盲审包正文;
    assert.ok(!mdClean.includes('剧目脱敏与防泄密微封'), '未配置 blindReviewRedactions 时不得注入空壳或默认 IP004 规则');
    const envelopeOnly = mdClean.split('## 二、【待审改编剧本正文】')[0];
    for (const ip004Word of ['西半岛区', '海东区', '星旗联盟', '北熊联邦', '系统积分', '系统小向导', '宇宙意志', '黑牙猪', '抽奖']) {
      assert.ok(!envelopeOnly.includes(ip004Word), `未配置项目【剧集微封】严禁出现 IP004 专有词: ${ip004Word}`);
    }
    assert.ok(mdClean.includes('西八国观众嗤笑'), '未配置原著脱敏表时不得擅自执行 IP004 的西八国->西半岛区替换');

    // 回填时未配置私有泄密词表，不应按 IP004 私域词拦截
    const patchClean = path.join(p1, 'patch_clean.md');
    fs.writeFileSync(patchClean, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**林舟〔开口〕**　风很大。',
      '<<<REPLACE>>>',
      '**林舟〔开口〕**　系统积分够了！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const patchRes = 回填剧本Patch(c1, { 剧本: s1, 回执: patchClean, 演练: true });
    assert.equal(patchRes.状态, 'checked');

    // 分镜导出无配置时不含剧目脱敏注入行
    const txtDir1 = path.join(p1, '制作资料', '剧本', '第5集', '实送净稿_test');
    fs.writeFileSync(
      path.join(txtDir1, 'EP1-S01_开场_8s_Magi2_1080p.txt'),
      '8 秒，16:9，1080p。寒风掠过树梢。One continuous camera move, no cuts.\n',
      'utf8',
    );
    const sbClean = 导出分镜盲审包(c1, { 来源: txtDir1 });
    assert.ok(!sbClean.盲审包正文.includes('剧目微封脱敏与防泄密规则'));
    assert.ok(!sbClean.盲审包正文.includes('蓝星观众'));
  } finally {
    fs.rmSync(t1, { recursive: true, force: true });
  }

  // B. 配置了自定义 blindReviewRedactions 的新剧：读取、注入微封并强制执行
  const { temp: t2, ctx: c2, projDir: p2, scriptPath: s2 } = makeFixtureProject({ includeBlindReviewRedactions: false });
  try {
    fs.rmSync(path.join(p2, '制作资料', '剧情与设定', 'WORLD-001_1.0.0.md'));
    fs.rmSync(path.join(p2, '制作资料', '剧情与设定', 'STATE-001_1.0.0.md'));
    fs.rmSync(path.join(p2, '制作资料', '剧情与设定', '角色', '15_黑牙猪.md'));
    fs.writeFileSync(
      path.join(p2, '配置', '同步规则.json'),
      JSON.stringify({
        aspectRatio: '9:16',
        extraLeakedMetaPatterns: ['仙域弹幕'],
        blindReviewRedactions: {
          privateSystemLeakTerms: ['灵脉值', '秘密藏宝阁'],
          publicExemptSpeakers: ['器灵'],
          rawSensitiveOriginTerms: ['旧称北境'],
          foreignDanmakuPatterns: ['外域口音'],
          costumeLockKeywords: ['宗门道袍'],
          auditRedlineKeywords: ['禁忌禁术'],
          objectiveLockReplacements: [['禁忌禁术', '古阵秘法']],
          novelSliceReplacements: [['西八国', '霜原域']],
          roleSnippetReplacements: [{ source: '旧称禁忌', replace: '古法试炼' }],
        },
      }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(p2, '制作资料', '剧情与设定', '角色', '01_田啸.md'),
      '---\nname: "田啸"\n---\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 宗门弟子（旧称禁忌）。 |\n',
      'utf8',
    );
    运行项目(t2, 'DEMO99', true, ctx => {
      同步设定入库(ctx, {
        条目: [
          { 类型: 'CHAR', 标题: '01_田啸', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/角色/01_田啸.md', 采用: true, 依据: '自定义脱敏角色采用' },
        ],
      });
    });
    fs.writeFileSync(s2, [
      '# 第 1 集《试炼》',
      '',
      '> 服装锁定＝宗门道袍不可破损；禁忌禁术不得直接正拍。',
      '> 依据原著 [第 4 章](../../原著分章/正文/Ch004.md)（L550–L554）改编。',
      '',
      '## 场 1　山门',
      '',
      '**田啸〔开口〕**　上山吧。',
      '',
      '## 集末状态、数值与道具结余',
      '- 无。',
    ].join('\n'), 'utf8');

    const expCustom = 导出剧本盲审包(c2, { 剧本: s2, 集: '第1集' });
    const mdCustom = expCustom.盲审包正文;
    assert.ok(mdCustom.includes('剧目脱敏与防泄密微封（读取自 配置/同步规则.json）'));
    assert.ok(mdCustom.includes('灵脉值、秘密藏宝阁（仅 器灵 除外）'));
    assert.ok(mdCustom.includes('敏感原词防回流守卫：已启用 1 项本地回填拦截'));
    assert.ok(!mdCustom.includes('旧称北境'), '微封不得直接泄露 rawSensitiveOriginTerms 明文敏感原词');
    assert.ok(mdCustom.includes('霜原域观众嗤笑'), '应按新剧配置替换原著切片');
    assert.ok(mdCustom.includes('古法试炼'), '应按新剧配置替换角色卡片段');
    assert.ok(mdCustom.includes('古阵秘法'), '应按新剧配置替换客观锁红线');
    assert.ok(!mdCustom.includes('西半岛区'), '不得混入 IP004 私有替换词');

    // 回填验证新剧自定义泄密词、敏感原词回流拦截与豁免说话人
    const badRawOriginReply = path.join(p2, 'bad_raw_origin.md');
    fs.writeFileSync(badRawOriginReply, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　上山吧。',
      '<<<REPLACE>>>',
      '**田啸〔开口〕**　去旧称北境看看。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const badRawRes = 回填剧本Patch(c2, { 剧本: s2, 回执: badRawOriginReply, 演练: true });
    assert.equal(badRawRes.状态, 'blocked');
    assert.ok(badRawRes.错误.some(e => e.includes('合规称谓拦截') && e.includes('旧称北境')));

    const badCustomReply = path.join(p2, 'bad_custom.md');
    fs.writeFileSync(badCustomReply, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　上山吧。',
      '<<<REPLACE>>>',
      '**田啸**〔开口〕：我的灵脉值够进秘密藏宝阁了！',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const badCustomRes = 回填剧本Patch(c2, { 剧本: s2, 回执: badCustomReply, 演练: true });
    assert.equal(badCustomRes.状态, 'blocked');
    assert.ok(badCustomRes.错误.some(e => e.includes('双向保密拦截') && e.includes('灵脉值')));

    const okExemptReply = path.join(p2, 'ok_exempt.md');
    fs.writeFileSync(okExemptReply, [
      '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
      '<<<SEARCH>>>',
      '**田啸〔开口〕**　上山吧。',
      '<<<REPLACE>>>',
      '**器灵**〔画外〕：灵脉值已充足。',
      '<<<END_SCRIPT_PATCH>>>',
    ].join('\n'), 'utf8');
    const okExemptRes = 回填剧本Patch(c2, { 剧本: s2, 回执: okExemptReply, 演练: true });
    assert.equal(okExemptRes.状态, 'checked', JSON.stringify(okExemptRes.错误));

    // 分镜盲审导出也注入自定义脱敏微封（但不泄露 rawSensitiveOriginTerms 明文）
    const txtDir2 = path.join(p2, '制作资料', '剧本', '第5集', '实送净稿_test');
    fs.writeFileSync(
      path.join(txtDir2, 'EP1-S01_山门_8s_Magi2_1080p.txt'),
      '8 秒，9:16，1080p。寒风掠过山门。One continuous camera move, no cuts.\n',
      'utf8',
    );
    const sbCustom = 导出分镜盲审包(c2, { 来源: txtDir2 });
    assert.ok(sbCustom.盲审包正文.includes('剧目微封脱敏与防泄密规则'));
    assert.ok(sbCustom.盲审包正文.includes('灵脉值'));
    assert.ok(sbCustom.盲审包正文.includes('1 项禁回流 / 1 条脱敏映射'));
    assert.ok(!sbCustom.盲审包正文.includes('旧称北境'));
  } finally {
    fs.rmSync(t2, { recursive: true, force: true });
  }
});


test('成片初筛提示词的静态示例可直接回填，只裁切、不签收口型', () => {
  const prompt = fs.readFileSync(new URL('../源码/红队网页桥/prompts/漫剧成片初筛助手_提示词.md', import.meta.url), 'utf8');
  const example = prompt.match(/^<<<MEDIA_AUDIT_JSON>>>[\s\S]*?<<<END_MEDIA_AUDIT_JSON>>>/mu)?.[0];
  assert.ok(example);
  const sha = sha256Text('静态接触表');
  const reply = example.replace('<微封指纹>', sha).replace('<微封版本，无则省略>', '1.0.0');
  const parsed = parseMediaAuditReply(reply, {
    expectedClipIds: ['EP01_S01.mp4'], expectedBaseVersion: '1.0.0', expectedBaseSha256: sha,
    requireChecks: true, clipDurationSecMap: { 'EP01_S01.mp4': 5 },
    inspectedCapabilities: { sentAudioStream: false, canVerifyLipSyncAndVoiceover: false },
  });
  assert.equal(parsed.verdict, 'PROVISIONAL');
  assert.ok(parsed.summary.includes(`共 ${parsed.items.length} 条`));
  assert.equal(parsed.items[0].tier, '2_trim');
  assert.equal(parsed.items[0].checks.lip_sync_os, 'warn');
});

test('看片初筛：classifyMediaRisk 高误报预筛与六档回执解析（含遇阻跳过闭环）', (t) => {
  assert.equal(MEDIA_AUDIT_OPENING.includes('虚构科幻动画'), false);
  const fireTube = classifyMediaRisk('EP4-EM02.mp4', '用木夹将红炭余烬塞入竹筒保存火种');
  assert.equal(fireTube.highRisk, false);

  const blade = classifyMediaRisk('EP5-SEG03.mp4', '近景利刃穿刺与剧烈爆炸焚烧');
  assert.equal(blade.highRisk, true);
  assert.ok(blade.matchedTags.includes('fire_ember') && blade.matchedTags.includes('blade_weapon') && blade.matchedTags.includes('smoke_blast'));

  const sampleReply = [
    '初筛完成：共 4 条片段，3 条可 0 积分消化，1 条需重抽。',
    '<<<MEDIA_AUDIT_JSON>>>',
    JSON.stringify({
      verdict: 'REVISE',
      summary: 'S02 换脸且越轴须重抽，其余 3 条可通过裁切或剪辑追回。',
      items: [
        { clip_id: 'S01.mp4', tier: '1_keep', summary: '连戏与口型自然', action: '直接入剪' },
        { clip_id: 'S02.mp4', tier: '5_must_reroll', summary: '人物换脸且越轴', root_cause: 'ref_dirty', action: '清理参考图后补拍' },
        { clip_id: 'S03.mp4', tier: '2_trim', summary: '前0.5s僵立', in_sec: 0.5, out_sec: 4.2, action: 'FFmpeg裁切' },
        { clip_id: 'S04.mp4', tier: '6_edit_recover', summary: '原片可用但粗剪漏烧字幕', action: 'timeline.json补字幕' },
      ],
    }, null, 2),
    '<<<END_MEDIA_AUDIT_JSON>>>',
  ].join('\n');

  const parsed = parseMediaAuditReply(sampleReply);
  assert.equal(parsed.verdict, 'REVISE');
  assert.equal(parsed.items.length, 4);
  assert.throws(
    () => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"REVISE","items":[{"clip_id":"a.mp4","tier":"bad_tier"}]}<<<END_MEDIA_AUDIT_JSON>>>'),
    /未知分流档位/,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-media-audit-parse-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const receiptAbs = path.join(tmpDir, 'receipt.md');
  const outAbs = path.join(tmpDir, 'handover.md');
  fs.writeFileSync(receiptAbs, sampleReply, 'utf8');
  const res = 解析看片回执({ id: 'TEST01', dir: tmpDir }, { 回执: receiptAbs, 输出: outAbs });
  assert.equal(res.全局结论, 'REVISE');
  assert.equal(res.零积分消化数, 3);
  assert.equal(res.需拍板或重抽数, 1);

  const skipReceiptAbs = path.join(tmpDir, 'skip_receipt.md');
  const skipOutAbs = path.join(tmpDir, 'skip_handover.md');
  fs.writeFileSync(skipReceiptAbs, [
    '# 遇阻跳过回执（manual_check_safety_blocked）',
    '```json',
    JSON.stringify({ status: 'manual_check_safety_blocked', clip_id: 'EP4-EM02.mp4,EP4-EM03.mp4', code: 'WEB_SAFETY_REFUSAL', reason: '内容安全策略拒答' }, null, 2),
    '```',
  ].join('\n'), 'utf8');
  const skipRes = 解析看片回执({ id: 'TEST01', dir: tmpDir }, { 回执: skipReceiptAbs, 输出: skipOutAbs });
  assert.equal(skipRes.全局结论, 'MANUAL_CHECK_SAFETY_BLOCKED');
  assert.equal(skipRes.遇阻跳过数, 2);
});

test('看片包端到端：960px 接触表、1:1 帧、连戏条、动态冻帧检测、高敏分流混排稀释与 Flow 精准后半段备料', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-watch-e2e-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();

  const makeClip = (outAbs, { dur = 3.5, size = '640x360', color = '#224466' } = {}) => {
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=24:d=${dur}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      outAbs,
    ], { env: bins.env, windowsHide: true });
  };

  const initRes = 初始化(tmpRoot, { 项目: 'PJWATCH', 名称: '看片端到端剧' });
  const projDir = initRes.项目目录;
  const retDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
  makeClip(path.join(retDir, 'EP1-S01_V1.mp4'), { dur: 3.5, color: '#224466' });
  makeClip(path.join(retDir, 'EP1-S02.mp4'), { dur: 3.5, color: '#553322' });

  const runStudio = args => spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_ROOT: tmpRoot },
    encoding: 'utf8',
  });

  const packRun = runStudio([
    '盲审', '导出看片包', '--项目', 'PJWATCH',
    '--视频', '生产过程/制作准备/Toonflow工作区/02_回片',
    '--间隔', '1.5', '--代理视频', '--输出', '生产过程/制作准备/盲审包/看片包', '--json',
  ]);
  assert.equal(packRun.status, 0, packRun.stderr || packRun.stdout);
  const packRes = JSON.parse(packRun.stdout).结果;
  assert.ok(packRes.高清关键帧数 >= 6);
  assert.equal(packRes.跨镜连戏条数, 1);
  const metricMd = fs.readFileSync(path.join(projDir, '生产过程/制作准备/盲审包/看片包/02_本地硬指标体检表.md'), 'utf8');
  assert.ok(metricMd.includes('960px') && metricMd.includes('动态质检（冻帧/频闪）'));
  assert.ok(fs.readdirSync(path.join(projDir, '生产过程/制作准备/盲审包/看片包/proxies')).length >= 2);


  const oldDir=path.join(projDir,packRes.输出目录);
  const protect=['hd_frames/随手记.md','sheets/手绘.jpg','proxies/不要动.mov','continuity/备忘.txt','01_分镜对照摘要.md','04_建议转本地初筛清单.md'];
  for(const f of protect) fs.writeFileSync(path.join(oldDir,f),'手写批注');
  const again=runStudio([
    '盲审','导出看片包','--项目','PJWATCH','--视频','生产过程/制作准备/Toonflow工作区/02_回片',
    '--间隔','1.5','--输出',packRes.输出目录,'--json',
  ]);
  assert.equal(again.status,0,again.stderr||again.stdout);
  const fresh=JSON.parse(again.stdout).结果;
  assert.notEqual(fresh.输出目录,packRes.输出目录);
  for(const f of protect) assert.equal(fs.readFileSync(path.join(oldDir,f),'utf8'),'手写批注');
  const newList=fs.readFileSync(path.join(projDir,fresh.输出目录,'03_附件发送清单.json'),'utf8');
  assert.doesNotMatch(newList,/随手记|手绘|不要动|备忘/u);

  // 高敏镜头转本地 + 混排稀释
  const highDir = path.join(tmpRoot, 'high_clips');
  makeClip(path.join(highDir, 'EP4-EM02_剧烈爆炸焚烧.mp4'), { dur: 2.0 });
  const divertRun = runStudio([
    '盲审', '导出看片包', '--项目', 'PJWATCH',
    '--视频', highDir, '--场次说明', 'EP04 仓库剧烈爆炸与焚烧画面',
    '--高敏转本地', '--输出', '生产过程/制作准备/盲审包/divert', '--json',
  ]);
  assert.equal(divertRun.status, 0, divertRun.stderr || divertRun.stdout);
  assert.equal(JSON.parse(divertRun.stdout).结果.高敏转本地数, 1);

  makeClip(path.join(highDir, 'EP4-SEG01_客厅对话.mp4'), { dur: 2.0 });
  makeClip(path.join(highDir, 'EP4-SEG02_雪地远景.mp4'), { dur: 2.0 });
  const mixedRun = runStudio([
    '盲审', '导出看片包', '--项目', 'PJWATCH',
    '--视频', highDir, '--场次说明', 'EP04 营地日常',
    '--输出', '生产过程/制作准备/盲审包/mixed', '--json',
  ]);
  assert.equal(mixedRun.status, 0, mixedRun.stderr || mixedRun.stdout);
  const mixedManifest = JSON.parse(fs.readFileSync(path.join(projDir, '生产过程/制作准备/盲审包/mixed/03_附件发送清单.json'), 'utf8'));
  assert.equal(mixedManifest.batches[0].mixDiluted, true);
  const commands = JSON.parse(mixedRun.stdout).结果.推荐命令;
  assert.equal(commands.length, mixedManifest.batches.length);
  for (const [i, b] of mixedManifest.batches.entries()) {
    assert.deepEqual(commands[i], {批次:b.batch, 首看命令:b.firstCommand, 对稿命令:b.compareCommand});
    assert.equal(b.recommendedCommand, b.firstCommand);
    assert.match(b.firstCommand, /--期望标记 "<<<FIRST_LOOK_JSON>>>"/);
    assert.doesNotMatch(b.firstCommand, /中性说明|营地日常|体检表|分镜对照|MEDIA_AUDIT_JSON/);
    assert.match(b.compareCommand, /--期望标记 "<<<MEDIA_AUDIT_JSON>>>"/);
  }

  // prepareFlowFixPack：24s 长镜 18-22s 穿帮精准裁切 18-22s（不盲切 0-15s）
  const longVid = path.join(tmpRoot, 'EP02_S05_24s.mp4');
  makeClip(longVid, { dur: 24.0 });
  assert.throws(() => prepareFlowFixPack({
    item: { clip_id: 'EP02_S05_24s.mp4', repair_in_sec: 4, repair_out_sec: 20 },
    srcVideoAbs: longVid,
    flowRootDir: path.join(tmpRoot, 'flow_out'),
    bins,
  }), /Flow.*15.*拆/u);
  const flowPack = prepareFlowFixPack({
    item: {
      clip_id: 'EP02_S05_24s.mp4',
      tier: '3_post_fix',
      summary: '18.0-22.0s 右侧冰壁穿模闪烁',
      flow_pack_hint: '修复 18.0-22.0秒 右侧冰壁局部闪烁',
    },
    srcVideoAbs: longVid,
    flowRootDir: path.join(tmpRoot, 'flow_out'),
    bins,
  });
  const flowManifest = JSON.parse(fs.readFileSync(path.join(flowPack.dir, 'manifest.json'), 'utf8'));
  assert.equal(flowManifest.startSec, 18);
  assert.equal(flowManifest.endSec, 22);
  assert.ok(fs.readFileSync(flowPack.promptPath, 'utf8').includes('0.00s - 4.00s'));
});

test('盲审穿透门禁：四端解析一致、截断/空回执/REJECT禁写/防吞场/底稿锚点与空条目PASS看片回执拦截', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-blind-pen-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1) 四端单一解析一致
  const sampleMd = [
    '# 第 2 集《溪滩》',
    '## 场 1　溪滩',
    '> **后期公播弹幕层**：',
    '> - 有声 `[龙国] 甲`：「第一条有声！」',
    '田啸提笼起身。',
    '> - 龙国段有声 `[龙国] 乙`：「第二条有声！」',
    '**田啸〔开口〕**　今晚有肉吃了。',
    '## 集末状态',
    '- 积分 120。',
  ].join('\n');
  const dirParsed = parseScriptForDirector(sampleMd, {});
  const qaReport = auditScreenplayQuality(sampleMd, {});
  const sbReconcile = reconcileScriptWithStoryboard(sampleMd, [], {});
  const blindCap = analyzeScriptCapacity(sampleMd, {}, {});
  assert.equal(dirParsed.totals.dialogueCount, qaReport.指标.台词总句数);
  assert.equal(dirParsed.totals.dialogueCount, sbReconcile.totalScriptDialogues);
  assert.equal(dirParsed.totals.dialogueCount, blindCap.dialogueLines.length);
  assert.equal(dirParsed.totals.voicedDanmakuCount, qaReport.指标.有声弹幕句数);
  assert.equal(dirParsed.totals.voicedDanmakuCount, 2);

  // 2) 剥离导语戏眼 + ### 【场 1】整场替换绝不误吞后续场
  const wrappedScript = [
    '# 第 3 集《寒渊夺阀》（v1.0.0 定稿）',
    '- **定稿依据**：内部审校备注绝不可外泄',
    '## 一、本集戏眼',
    '- 核心戏眼答案：第三场反转。',
    '## 二、按观看顺序分场剧本正文',
    '### 【场 1】外围雪坡 · 夜',
    '> 戏眼：未加粗戏眼答案须剥离',
    '**戏眼**：漏写引用符的戏眼答案也须剥离',
    '**陆凛〔开口〕**　保持队形前进，这场戏眼看就要收网了。',
    '### 【场 2】气密闸口 · 夜',
    '**苏璃〔开口〕**　密码锁已被焊死！',
    '## 三、集末状态',
    '- 副阀开启。',
  ].join('\n') + '\n';
  const stripped = stripScriptForBlindReview(wrappedScript);
  assert.equal(stripped.includes('内部审校备注'), false);
  assert.equal(stripped.includes('核心戏眼答案'), false);
  assert.equal(stripped.includes('未加粗戏眼答案'), false);
  assert.equal(stripped.includes('漏写引用符的戏眼答案'), false);
  assert.equal(stripped.includes('这场戏眼看就要收网了'), true);
  const scriptFile = path.join(tmpDir, 'EP03_1.0.0.md');
  fs.writeFileSync(scriptFile, wrappedScript, 'utf8');
  const sceneReply = path.join(tmpDir, 'scene_reply.md');
  fs.writeFileSync(sceneReply, [
    '<<<SCRIPT_PATCH mode="scene" scene="场 1">>>',
    '### 【场 1】外围雪坡 · 夜',
    '雪坡冰层骤然炸裂！',
    '**陆凛〔开口〕**　贴岩壁走！',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  const patchOk = 回填剧本Patch({ id: 'PJPEN', dir: tmpDir }, { 剧本: scriptFile, 回执: sceneReply });
  assert.equal(patchOk.状态, 'checked');
  assert.ok(fs.readFileSync(scriptFile, 'utf8').includes('### 【场 2】气密闸口'));

  // 3) 截断块、多块前截断后闭合、散文假通过、REJECT附Patch禁写、底稿版本缺失与空条目看片回执拦截
  const multiTrunc = path.join(tmpDir, 'multi_trunc.md');
  fs.writeFileSync(multiTrunc, [
    '<<<SCRIPT_PATCH mode="replace" scene="场 1">>>',
    '<<<SEARCH>>>',
    '雪坡冰层骤然炸裂！',
    '<<<REPLACE>>>',
    '冰层崩塌！',
    '<<<SCRIPT_PATCH mode="replace" scene="场 2">>>',
    '<<<SEARCH>>>',
    '**苏璃〔开口〕**　密码锁已被焊死！',
    '<<<REPLACE>>>',
    '**苏璃〔开口〕**　密码锁废了！',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  assert.equal(回填剧本Patch({ id: 'PJPEN', dir: tmpDir }, { 剧本: scriptFile, 回执: multiTrunc, 演练: true }).状态, 'blocked');

  const proseReply = path.join(tmpDir, 'prose.md');
  fs.writeFileSync(proseReply, '整体很棒，直接可拍。', 'utf8');
  assert.equal(回填剧本Patch({ id: 'PJPEN', dir: tmpDir }, { 剧本: scriptFile, 回执: proseReply, 演练: true }).状态, 'blocked');

  const rejectReply = path.join(tmpDir, 'reject.md');
  fs.writeFileSync(rejectReply, '<<<SCRIPT_VERDICT verdict="REJECT" summary="重写" />>>\n<<<SCRIPT_PATCH mode="replace" scene="场 1">>>\n<<<SEARCH>>>\n雪坡冰层骤然炸裂！\n<<<REPLACE>>>\n禁写\n<<<END_SCRIPT_PATCH>>>', 'utf8');
  const rejectRes = 回填剧本Patch({ id: 'PJPEN', dir: tmpDir }, { 剧本: scriptFile, 回执: rejectReply, 演练: false });
  assert.equal(rejectRes.状态, 'blocked');
  assert.equal(rejectRes.已写入, false);

  const omitVer = path.join(tmpDir, 'omit_ver.md');
  fs.writeFileSync(omitVer, '<<<SCRIPT_VERDICT verdict="PASS" />>>\n', 'utf8');
  assert.equal(回填剧本Patch({ id: 'PJPEN', dir: tmpDir }, { 剧本: scriptFile, 回执: omitVer, 底稿版本: '1.0.0', 演练: true }).状态, 'blocked');

  assert.throws(() => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[]}<<<END_MEDIA_AUDIT_JSON>>>'), /items 不能为空数组/);
  assert.throws(() => parseMediaAuditReply('```json\n{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}\n```'), /唯一合法机器格式/);
  assert.throws(() => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}<<<END_MEDIA_AUDIT_JSON>>>', { expectedClipIds: ['S01.mp4', 'S02.mp4'] }), /漏审条目：S02\.mp4/);
  assert.throws(() => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"S01.mp4","tier":"1_keep"}]}<<<END_MEDIA_AUDIT_JSON>>>', { expectedClipIds: ['S01.mp4'], expectedBaseSha256: 'abcdef1234567890' }), /缺少 base_sha256/);

  // 4) 尾窗有声闭口心声计入爆窗，裸默念不计字数
  const rateVoicedOs = analyzePromptSpeechRate('8 秒，16:9。0-6s：陆凛静默潜行。最后 2 秒：陆凛眼神骤冷，低沉男声内心独白响起：“三秒之内必须切断主供氧阀否则全员陪葬！”', 8);
  assert.ok(rateVoicedOs.totalSpokenChars >= 16 && rateVoicedOs.peakSubWindow?.rate > 6.0);
  assert.equal(analyzePromptSpeechRate('6 秒，16:9。0-6s：陆凛默念“千万别出岔子”。', 6).totalSpokenChars, 0);
});

test('盲审导出自动反查裸全书行号跨章切片，盲审回填放行文末 ## 后期公播弹幕层', t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-blind-danmaku-lines-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const chDir = path.join(tmpDir, '制作资料', '原著分章', '正文');
  fs.mkdirSync(chDir, { recursive: true });
  fs.writeFileSync(path.join(chDir, 'Ch015.md'), [
    '---',
    'chapter_no: 15',
    'title: "第十五章 雪原猎影"',
    'start_line: 2290',
    'end_line: 2294',
    '---',
    '<!-- ORIGINAL_BODY_START -->',
    '第十五章 雪原猎影',
    '暴雪掠过松林。',
    '猎人弯弓搭箭。',
    '银光劈开寒风。',
    '巨兽重重栽倒。',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(chDir, 'Ch016.md'), [
    '---',
    'chapter_no: 16',
    'title: "第十六章 余温未散"',
    'start_line: 2295',
    'end_line: 2298',
    '---',
    '<!-- ORIGINAL_BODY_START -->',
    '第十六章 余温未散',
    '他拔出长箭擦净。',
    '光柱冲天而起。',
    '远方传来低吼。',
  ].join('\n'), 'utf8');

  const scriptFile = path.join(tmpDir, '制作资料', '剧本', '第11集', 'EP11.md');
  fs.mkdirSync(path.dirname(scriptFile), { recursive: true });
  fs.writeFileSync(scriptFile, [
    '# 第 11 集《雪原猎影》',
    '> 原著起止行号：L2292–L2297 ｜ 目标时长：120s ｜ 版次：1.0.0',
    '',
    '## 场 1｜雪原松林 · 午后',
    '> **戏眼**：一箭封喉。',
    '猎人松弦放箭，巨兽轰然倒地。',
    '**陆凛〔开口〕**　拔箭走人。',
    '',
    '## 后期公播弹幕层',
    '- 有声：网友甲「这箭太稳了！」',
    '- 无声滚动：网友乙「离谱！」',
    '',
    '## 集末状态',
    '- 长箭已收回箭壶。',
  ].join('\n'), 'utf8');

  const exp = 导出剧本盲审包({ id: 'PJLINE', dir: tmpDir }, {
    剧本: '制作资料/剧本/第11集/EP11.md',
    集: 'EP11',
    目标时长: '120',
  });
  assert.equal(exp.状态, 'ready');
  assert.equal(exp.原著切片章数, 2, '应自动反查跨 Ch015 + Ch016 两章切片');
  assert.match(exp.盲审包正文, /\[L2292\] 猎人弯弓搭箭/u);
  assert.match(exp.盲审包正文, /\[L2297\] 光柱冲天而起/u);

  // 1) mode="replace" 回填文末 ## 后期公播弹幕层
  const replyReplace = path.join(tmpDir, 'reply_dm_replace.md');
  fs.writeFileSync(replyReplace, [
    `<<<SCRIPT_PATCH mode="replace" scene="后期公播弹幕层" base_sha256="${exp.底稿哈希}">>>`,
    '<<<SEARCH>>>',
    '- 有声：网友甲「这箭太稳了！」',
    '<<<REPLACE>>>',
    '- 有声：网友甲「好家伙，一箭直接锁喉！」',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  const res1 = 回填剧本Patch({ id: 'PJLINE', dir: tmpDir }, { 剧本: scriptFile, 回执: replyReplace });
  assert.equal(res1.状态, 'checked', JSON.stringify(res1));
  assert.match(fs.readFileSync(scriptFile, 'utf8'), /好家伙，一箭直接锁喉/u);

  // 2) mode="scene" 整段重写文末 ## 后期公播弹幕层
  const nextSha = 导出剧本盲审包({ id: 'PJLINE', dir: tmpDir }, { 剧本: '制作资料/剧本/第11集/EP11.md', 集: 'EP11' }).底稿哈希;
  const replyWhole = path.join(tmpDir, 'reply_dm_scene.md');
  fs.writeFileSync(replyWhole, [
    `<<<SCRIPT_PATCH mode="scene" scene="## 后期公播弹幕层" base_sha256="${nextSha}">>>`,
    '## 后期公播弹幕层',
    '- 有声：网友甲「百步穿杨！」',
    '- 无声滚动：网友丙「封神！」',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  const res2 = 回填剧本Patch({ id: 'PJLINE', dir: tmpDir }, { 剧本: scriptFile, 回执: replyWhole });
  assert.equal(res2.状态, 'checked', JSON.stringify(res2));
  const afterWhole = fs.readFileSync(scriptFile, 'utf8');
  assert.match(afterWhole, /百步穿杨/u);
  assert.match(afterWhole, /## 集末状态/u);

  // 3) 题头同时写“原著章节：第15–16章”与独立行“原著起止行号：L2292–L2297｜目标时长区间：115–140s”时优先按行号精确切片（不退化整章，不误吃 115–140s）
  const splitHeaderScript = afterWhole.replace(
    '> 原著起止行号：L2292–L2297',
    '> 原著章节：第 15–16 章\n> 原著起止行号：L2292–L2297｜目标时长区间：115–140s',
  );
  fs.writeFileSync(scriptFile, splitHeaderScript, 'utf8');
  const expSplit = 导出剧本盲审包({ id: 'PJLINE', dir: tmpDir }, { 剧本: '制作资料/剧本/第11集/EP11.md', 集: 'EP11' });
  assert.equal(expSplit.状态, 'ready');
  assert.ok(!expSplit.盲审包正文.includes('[L2290]'), '应精确按 L2292 起切而非退化为整章从 L2290 切入');
  assert.ok(expSplit.盲审包正文.includes('[L2292] 猎人弯弓搭箭'));

  // 4) Patch 若误删 ## 后期公播弹幕层 标题须触发结构破坏拦截
  const replyDropHeading = path.join(tmpDir, 'reply_drop_dm_h2.md');
  fs.writeFileSync(replyDropHeading, [
    `<<<SCRIPT_PATCH mode="replace" scene="后期公播弹幕层" base_sha256="${expSplit.底稿哈希}">>>`,
    '<<<SEARCH>>>',
    '## 后期公播弹幕层',
    '<<<REPLACE>>>',
    '后期公播弹幕备注：',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');
  const blockedDrop = 回填剧本Patch({ id: 'PJLINE', dir: tmpDir }, { 剧本: scriptFile, 回执: replyDropHeading });
  assert.equal(blockedDrop.状态, 'blocked');
  assert.ok(blockedDrop.错误.some(e => e.includes('后期公播弹幕层')));
});

test('剧本拆附件五种交付都能重跑，五种同名手工批注均不覆盖',t=>{
  const { temp, ctx, projDir, scriptPath } = makeFixtureProject();
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const run=()=>导出剧本盲审包(ctx,{剧本:scriptPath,集:'第5集',上集:'第4集',目标时长:120,拆附件目录:'盲读附件'}).附件包;
  const b=run();
  const files=[b.极简提示文件,b.纯盲读文件,b.声口复核文件,...b.附件文件列表].map(rel=>path.join(projDir,rel));
  assert.equal(files.length,5);
  run();
  for(const f of files){
    const original=fs.readFileSync(f);
    fs.appendFileSync(f,'手工批注');
    const edited=fs.readFileSync(f);
    assert.throws(run,/覆盖/u);
    assert.deepEqual(fs.readFileSync(f),edited);
    fs.writeFileSync(f,original);
  }
  run();
});
