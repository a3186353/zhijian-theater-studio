import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 生成导演备镜包, parseScriptForDirector } from '../源码/导演备镜.mjs';
import { auditStoryboardDirecting, 检查分镜工程 } from '../源码/导演体检.mjs';
import { 导出分镜盲审包, 回填分镜Patch, analyzePromptSpeechRate, loadStoryboardItems } from '../源码/盲审打包与回填.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 同步设定入库 } from '../源码/编剧备稿.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = path.join(ROOT, '工作室', '入口', '工作室.mjs');
const TEST_BASE = path.join(ROOT, '工作室', '测试');

function writeSilentWav(filePath, seconds, sampleRate = 8000) {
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

function makeTempDramaProject(projId = 'PJ808') {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.director-test-'));
  初始化(temp, { 项目: projId, 名称: '导演测试剧' });
  const projDir = path.join(temp, '项目', projId);
  fs.mkdirSync(path.join(projDir, '制作资料', '剧情与设定', '角色'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '03_资产', '角色定妆'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '03_资产', 'UI'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', '精裁音色母版'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', '候选测试'), { recursive: true });
  return { temp, projDir, ctx: { id: projId, dir: projDir } };
}

test('导演备镜包：拆解戏眼/必拍因果/硬时长账/4红线，并按角色卡别名与优先级盘点本地资产（零特定剧目硬编码）', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ808');
  try {
    // 准备角色卡（带别名：老船长 -> 陈海）、清晰四视图拦截样本、候选 vs 精裁音色排序样本
    fs.writeFileSync(path.join(projDir, '制作资料', '剧情与设定', '角色', '01_林岚.md'), '# 林岚\n', 'utf8');
    fs.writeFileSync(path.join(projDir, '制作资料', '剧情与设定', '角色', '02_老船长_陈海.md'), '# 陈海\n', 'utf8');
    fs.writeFileSync(path.join(projDir, '制作资料', '剧情与设定', 'STATE-001.md'), '| 集数 | 集末状态 |\n| --- | --- |\n| 第 0 集 | 潮水退至栈桥下 |\n', 'utf8');
    运行项目(temp, 'PJ808', true, c => {
      同步设定入库(c, {
        条目: [{ 类型: 'STATE', 标题: 'STATE-001', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001.md', 采用: true, 依据: '开篇基线' }],
      });
    });

    const tfAssets = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '03_资产');
    const tfAudio = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音');
    // 林岚只有未拆清晰四视图 -> 必须标记待补！
    fs.writeFileSync(path.join(tfAssets, '角色定妆', '林岚_清晰四视图.png'), Buffer.from('png'));
    // 陈海通过角色卡别名命中拆分脸特
    fs.writeFileSync(path.join(tfAssets, '角色定妆', '陈海_脸部特写.png'), Buffer.from('png'));
    fs.writeFileSync(path.join(tfAssets, 'UI', 'UI01_灯塔雷达.png'), Buffer.from('png'));
    // 精裁母版(2.5s) 必须排在 候选测试(8.0s) 之前；林岚音色超 15s 须报超限
    writeSilentWav(path.join(tfAudio, '候选测试', '陈海_候选试听.wav'), 8.0);
    writeSilentWav(path.join(tfAudio, '精裁音色母版', '02_陈海_精裁音色.wav'), 2.5);
    writeSilentWav(path.join(tfAudio, '精裁音色母版', '01_林岚_超长样音.wav'), 16.2);

    const scriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_雾海灯塔.md');
    fs.writeFileSync(scriptPath, [
      '# 第 1 集《雾海灯塔》',
      '',
      '## 场 1　灯塔值班室 × 码头栈桥 · 深夜（断电危机与旧账摊牌）',
      '> **戏眼与三方认知差**：观众已见塔外航标灯熄灭，值班室内众人尚不知情。',
      '> **必拍因果链**：林岚按下备用闸刀 → 雷达全息光幕亮起红点 → 老船长递名片逼选。',
      '> **项目专属戏剧锚点**：`[视觉锚点：熄灭的赤红航标]`。',
      '',
      '林岚推开铁门，一道蓝青扫描光带掠过控制台，立体全息面板展开显示「航道告警」。`[动作默演约 4.5s]`',
      '',
      '**林岚〔闭口 OS〕**　备用电只够撑三分钟，绝不能让对面知道！',
      '',
      '**系统提示〔画外〕**　剩余电量百分之十二，入账12,850点数。',
      '',
      '老船长执筷夹起冷饭顿住，双手递名片推过桌面。',
      '',
      '**老船长〔开口〕**　天亮前把灯塔钥匙交出来，否则整条航线的货船全部停运没人救你！',
      '',
      '码头上官兵群众齐声欢呼沸腾。',
      '',
      '## 后期公播弹幕层',
      '- 无声滚动：`观众甲`「千万别交钥匙！」',
      '',
      '## 集末状态',
      '- 钥匙仍在林岚左手暗袋。',
    ].join('\n'), 'utf8');

    const res = 生成导演备镜包(ctx, {
      剧本: scriptPath,
      上集: '第0集',
      输出: '生产过程/制作准备/EP01_导演备镜包.md',
    });

    assert.equal(res.状态, 'ready');
    assert.equal(res.统计.sceneCount, 1);
    assert.equal(res.统计.dialogueCount, 3);
    assert.equal(res.统计.silentActionSec, 4.5);
    assert.equal(res.统计.breathExceededCount, 1, '老船长开口超 24 字须计入气口预警');
    assert.equal(res.场次拆解[0].建议轨别, 'B 轨（高光反差）');
    assert.ok(res.场次拆解[0].拆短红线.some(x => x.includes('红线①跨异地切场')));
    assert.ok(res.场次拆解[0].拆短红线.some(x => x.includes('红线②精细手部')));
    assert.ok(res.场次拆解[0].拆短红线.some(x => x.includes('红线③汉字牌匾')));
    assert.ok(res.场次拆解[0].片内直出.some(x => x.includes('群众中文欢呼')));

    const captain = res.资产盘点.明细.find(x => x.speaker === '老船长');
    assert.equal(captain.ready, true, '老船长应通过角色卡别名命中 陈海_脸部特写.png 与精裁母版');
    assert.equal(captain.faceRef, '陈海_脸部特写.png');
    assert.ok(captain.audioRef.startsWith('02_陈海_精裁音色.wav'), `精裁母版应优先于候选测试: ${captain.audioRef}`);

    const lin = res.资产盘点.明细.find(x => x.speaker === '林岚');
    assert.equal(lin.ready, false);
    assert.ok(lin.gaps.some(g => g.includes('未拆清晰四视图')));
    assert.ok(lin.gaps.some(g => g.includes('超限')));

    const outMd = fs.readFileSync(path.join(projDir, res.输出文件), 'utf8');
    assert.ok(outMd.includes('潮水退至栈桥下'));
    assert.ok(outMd.includes('## 六、导演案头待填骨架'));
    assert.ok(outMd.includes('质检 分镜工程'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('导演体检引擎：精准拦截 P0 硬伤与闭口泄密，并抓出全部专业导演 P1 缺陷与跨镜节奏/越轴问题', () => {
  const { temp, projDir } = makeTempDramaProject('PJ809');
  try {
    const scriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_剧本.md');
    fs.writeFileSync(scriptPath, [
      '# 第 1 集《暗礁》',
      '',
      '## 场 1　灯塔甲板 · 夜',
      '**林岚〔闭口 OS〕**　机密坐标绝不能说出口！',
      '**系统提示〔画外〕**　入账12,850积分。',
      '**老船长〔开口〕**　把备用罗盘交给我。',
      '**大副〔开口〕**　这句剧本台词在分镜里故意漏拍。',
    ].join('\n'), 'utf8');

    const tfAudio = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音');
    writeSilentWav(path.join(tfAudio, '04_女声旁白.wav'), 2.5);
    writeSilentWav(path.join(tfAudio, '99_超长样音.wav'), 16.5);

    const txtDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_bad');
    fs.mkdirSync(txtDir, { recursive: true });

    // S01：P0 闭口OS误改开口 + 激光眼 + 虚词 + 结果词 + 世界坐标 + 否定词 + 强喜悦闭唇 + 缺no cuts + 24fps + 双UI + 男女声混绑
    fs.writeFileSync(path.join(txtDir, 'EP1-S01_坏示范_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p，24fps。电影感氛围感拉满，史诗级 8K 大师作品。',
      '0–3s：中近景缓推，画左林岚向东快步走，眼神闪过一丝霸气侧漏，眼眶通红且冰青光晕映亮眼眸，哈哈大笑却双唇紧闭，不要说话且不流血，@图片1 与 @图片2 全息卡悬浮，林岚 [画内开口]：“机密坐标绝不能说出口！”',
      '3–6s：画右老船长 [画外系统]：“入账一万两千八百五十积分。”官兵群众爆发震天呐喊！',
    ].join('\n'), 'utf8');

    // S02：P0 碎秒表 + 元词 + 爆窗 + 精细交互晃镜 + 疑似 180° 越轴（林岚从画左翻到画右）+ 缓推第 2 镜
    fs.writeFileSync(path.join(txtDir, 'EP1-S02_爆窗越轴_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。UE5 半写实 3D CG。',
      '0–0.4s：中近景缓推，画右林岚执筷夹菜配急甩剧烈晃动，留后期安全区。',
      '1–2s：老船长 [画内开口]：“把备用罗盘交给我马上立刻现在全部拿出来别耽误一秒！”',
      '2–6s：继续稳拍。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');

    // S03–S05：凑成连续 3 镜缓推 + 连续 5 镜均为 6s 等长 + 缺全景建立镜
    for (const id of ['EP1-S03', 'EP1-S04', 'EP1-S05']) {
      fs.writeFileSync(path.join(txtDir, `${id}_均分缓推_6s_Magi2_1080p.txt`), [
        '6 秒，16:9，1080p。UE5 半写实 3D CG。',
        '0–6s：中近景缓推，林岚按住桌沿微顿半拍，窗外风吹动帘角。One continuous camera move, no cuts.',
      ].join('\n'), 'utf8');
    }

    // S06：22s 长段触碰 4 条拆短红线
    fs.writeFileSync(path.join(txtDir, 'EP1-S06_长段触红线_22s整段_即梦2.5.txt'), [
      '参考素材职责：@图片1 定景。',
      '0–10s：全景平稳跟拍，林岚在屋内执筷夹菜并递名片，正中烫金牌匾大字清晰，[画内开口]：“第一句。”[画内开口]：“第二句。”',
      '10–22s：转场至码头仓库，[画内开口]：“第三句。”',
    ].join('\n'), 'utf8');

    // 交接单绑定双 UI + 纯女声参考（测试多UI碰撞与男女声串音）
    fs.writeFileSync(path.join(projDir, '制作资料', '剧本', '第1集', 'EP1_手点交接单.md'), [
      '### 1. `EP1-S01`',
      '- 实送净稿：[S01](实送净稿_bad/EP1-S01_坏示范_6s_Magi2_1080p.txt)',
      '  1. `@图片1`：[UI01_结算.png](../../生产过程/制作准备/Toonflow工作区/03_资产/UI/UI01_结算.png)',
      '  2. `@图片2`：[UI02_预警.png](../../生产过程/制作准备/Toonflow工作区/03_资产/UI/UI02_预警.png)',
      '  3. `@音频1`：[04_女声旁白.wav](../../生产过程/制作准备/Toonflow工作区/04_声音/04_女声旁白.wav)',
    ].join('\n'), 'utf8');

    const rep = auditStoryboardDirecting({
      projectDir: projDir,
      sourceAbs: txtDir,
      scriptAbs: scriptPath,
    });

    assert.equal(rep.状态, 'blocked');
    // P0 验证
    assert.ok(rep.错误.some(e => e.includes('闭口OS误改开口P0')), JSON.stringify(rep.错误));
    assert.ok(rep.错误.some(e => e.includes('碎秒表阻断') && e.includes('0–0.4s')), JSON.stringify(rep.错误));
    assert.ok(rep.错误.some(e => e.includes('违禁元词') && e.includes('后期')), JSON.stringify(rep.错误));
    assert.ok(rep.错误.some(e => e.includes('局部子窗物理爆窗P0')), JSON.stringify(rep.错误));

    assert.ok(rep.错误.some(e => e.includes('剧本台词漏拍阻断P0') && e.includes('剧本台词覆盖率')), JSON.stringify(rep.错误));

    // P1 验证（全部专业导演维度）
    const allW = rep.警告.join('\n');
    for (const kw of [
      '视听虚词脱水',
      '结果表演词',
      '激光眼/红眼泪风险',
      '世界坐标泄露',
      '否定/血腥/后期词风险',
      '群戏外语怪叫风险',
      '强喜悦闭唇冲突',
      '单镜多UI串字风险',
      '男女声混绑串音风险',
      'Magi-2 无效帧率',
      '缺防乱切尾签',
      '精细交互非稳镜',
      '长段触发拆短红线',
      '缓推复读预警',
      '节奏均分平推预警',
      '疑似180°越轴预警',
    ]) {
      assert.ok(allW.includes(kw), `必须检出「${kw}」，实际警告:\n${allW}`);
    }

    // 阿拉伯数字读音归一化匹配验证（12,850 <-> 一万两千八百五十）与漏拍台词定位
    assert.equal(rep.剧本对账.totalScriptDialogues, 4);
    assert.equal(rep.剧本对账.matchedCount, 3, JSON.stringify(rep.剧本对账));
    assert.equal(rep.剧本对账.missingCount, 1);
    assert.ok(rep.剧本对账.missingDialogues[0].spoken.includes('故意漏拍'));

    // 盲审导出联动验证：自动带出共享导演风险短标签
    const blind = 导出分镜盲审包({ id: 'PJ809', dir: projDir }, { 来源: txtDir });
    assert.ok(blind.盲审包正文.includes('[⚠️激光眼风险]'));
    assert.ok(blind.盲审包正文.includes('[⚠️双UI碰撞:2张]'));
    assert.ok(blind.盲审包正文.includes('[碎秒表阻断：0–0.4s]'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('导演体检引擎：干净专业多镜分镜（含直出心声/系统音+光幕续句+多样景别运镜+全覆盖剧本）实现 0 阻断 0 误报，并支持 CLI 端到端', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ810');
  try {
    // 准备合法项目 SQLite 供 CLI 调用（通过 接入 初始化 走真实入口）
    const initDir = path.join(temp, 'PJ810_CLI');
    fs.mkdirSync(initDir, { recursive: true });
    const scriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_净稿剧本.md');
    fs.writeFileSync(scriptPath, [
      '# 第 1 集《灯塔微光》',
      '',
      '## 场 1　灯塔甲板 · 拂晓',
      '**林岚〔闭口 OS〕**　风向变了，潮水退得太快。',
      '**系统提示〔画外〕**　前方暗礁区已显露。',
      '**老船长〔开口〕**　收缆，准备靠岸。',
    ].join('\n'), 'utf8');

    const txtDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_clean');
    fs.mkdirSync(txtDir, { recursive: true });

    // S01：全景平移 + 直出闭口心声 + 直出系统音（后接「光幕平稳悬停」绝不误判丢台词！）
    const p1 = [
      '7 秒，16:9，1080p。电影级半写实三维 CG，拂晓冷蓝海雾配暖白灯塔光束。',
      '0–3.5s：全景平稳横移。画左林岚按住潮湿栏杆望向画右退潮暗礁，海风掀起风衣下摆，双唇自然合拢，响起以 @音频1 清亮女声呈现的 [闭口心声]：“风向变了，潮水退得太快。”',
      '3.5–7s：一道冰青细扫光掠过礁石，全息标识稳稳悬浮，极浅冷光仅轻映在脸颊与衣领边缘，深棕双眸自然明亮；同时响起以 @音频2 播报的 [画外系统]：“前方暗礁区已显露。”光幕平稳悬停半拍。声音：海浪拍岸、风声与清晰人声，无配乐。One continuous camera move, no cuts.',
    ].join('\n');
    fs.writeFileSync(path.join(txtDir, 'EP1-S01_拂晓退潮_7s_Magi2_1080p.txt'), p1, 'utf8');

    // 验证直接语音字速识别：10 字心声 + 8 字系统音 = 18 字，绝不因后接「光幕」归零
    const speechCheck = analyzePromptSpeechRate(p1, 7);
    assert.equal(speechCheck.totalSpokenChars, 18);

    // S02：固定中近景（不同景别+不同运镜+守轴线画左林岚/画右老船长）
    fs.writeFileSync(path.join(txtDir, 'EP1-S02_船长收缆_5s_Magi2_1080p.txt'), [
      '5 秒，16:9，1080p。电影级半写实三维 CG，拂晓侧柔自然光。',
      '0–5s：固定机位中近景。画右老船长双手攥紧湿缆绳稳稳回拉半步，侧眸望向画左林岚，沉声以 @音频1 [画内开口]：“收缆，准备靠岸。”海鸥掠过远空，缆绳滴落水珠。声音：麻绳摩擦与海风实声，无配乐。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');

    const reportPath = '生产过程/制作准备/EP01_体检报告.md';
    const rep = 检查分镜工程(ctx, { 来源: txtDir, 剧本: scriptPath, 输出: reportPath });
    assert.equal(rep.状态, 'passed', JSON.stringify(rep));
    assert.equal(rep.错误.length, 0, JSON.stringify(rep.错误));
    assert.equal(rep.警告.length, 0, JSON.stringify(rep.警告));
    assert.equal(rep.剧本对账.coveragePct, 100);
    assert.ok(fs.existsSync(path.join(projDir, reportPath)));

    // 兼容 OiiOii oiioii_composition.json 格式验证
    const oiDir = path.join(projDir, '生产过程', '制作准备', 'OiiOii测试');
    fs.mkdirSync(oiDir, { recursive: true });
    const compPath = path.join(oiDir, 'oiioii_composition.json');
    fs.writeFileSync(compPath, JSON.stringify({
      nodes: [{
        client_id: 'c1',
        title: 'EP1-S01｜测试',
        prompt: p1,
        generation_config: { duration: 7, resolution: '1080p', model_version: 'magi-2' },
        references: [
          { media_type: 'audio', uri: 'hogi://audio/voice1' },
          { media_type: 'audio', uri: 'hogi://audio/voice2' },
        ],
      }],
    }, null, 2), 'utf8');
    const oiRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: compPath });
    assert.equal(oiRep.状态, 'passed');
    assert.equal(oiRep.来源类型, 'oiioii_composition');
    assert.equal(oiRep.错误.length, 0);
    assert.equal(oiRep.警告.length, 0);

    // 验证工作室 CLI --帮助 包含新命令
    const helpOut = execFileSync('node', [CLI, '--帮助'], { encoding: 'utf8', cwd: ROOT });
    assert.ok(helpOut.includes('导演 备镜包'));
    assert.ok(helpOut.includes('质检 分镜工程'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('导演体检引擎：Toonflow 画布槽位越界/混用阻断、合法跨轴豁免与对白引号内方位词不误杀', () => {
  const { temp, projDir } = makeTempDramaProject('PJ811');
  try {
    const tfDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
    const imgPath = path.join(tfDir, '03_资产', '角色定妆', '林岚_脸部特写.png');
    fs.writeFileSync(imgPath, Buffer.from('png'));

    // 1. Toonflow 画布：槽位混用 + 越界引用 -> 必拦 P0
    const badCanvas = path.join(tfDir, '12 制作｜测试混用.json');
    fs.writeFileSync(badCanvas, JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'img1', type: 'imageNode', data: { label: '林岚', outputs: { image: { value: { url: '03_资产/角色定妆/林岚_脸部特写.png' } } } } },
        {
          id: 'vg1',
          type: 'remote-videoGenerationNode',
          data: {
            label: 'EP1-S01｜混用测试',
            duration: 22,
            resolution: '720p',
            model: ['newApiVideo', 'seedance2.5-720-max'],
            prompt: '参考 {{ref 1}} 与 @图片2，引用越界 {{ref 3}}。0–10s：全景稳定跟拍。10–22s：林岚挥手。',
          },
        },
      ],
      edges: [{ id: 'e1', source: 'img1', target: 'vg1', sourceHandle: 'image', targetHandle: 'in' }],
    }, null, 2), 'utf8');
    const badRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: badCanvas });
    assert.equal(badRep.状态, 'blocked');
    assert.ok(badRep.错误.some(e => e.includes('槽位语法混用')), JSON.stringify(badRep.错误));
    assert.ok(badRep.错误.some(e => e.includes('参考槽越界')), JSON.stringify(badRep.错误));

    // 2. 合法跨轴（转身重建）与对白引号内「向东走」不误杀
    const cleanDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_axis_ok');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.writeFileSync(path.join(cleanDir, 'EP1-S01_前镜_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG。',
      '0–6s：固定中景，画左林岚举起风灯，海风掀起衣角，[画内开口]：“天亮就向东走！”声音：海风实声，无配乐。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(cleanDir, 'EP1-S02_合法转身跨轴_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG。',
      '0–6s：俯拍平稳横移，林岚原地转身跨步后停在画右栏杆旁，海雾漫过栈桥。声音：脚步与海浪声，无配乐。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');
    const okRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: cleanDir });
    assert.equal(okRep.状态, 'passed', JSON.stringify(okRep));
    assert.equal(okRep.错误.length, 0);
    assert.equal(okRep.警告.length, 0, JSON.stringify(okRep.警告));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('盲审回归专项：闭口保密防绕过、UI引文零误算、场内弹幕隔离、06手册双镜标杆与越轴/断连/回填门禁', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ812');
  try {
    // 1. P0-1：同镜前句 [闭口心声] 后接 [画内开口] 仍必须拦 [闭口OS误改开口P0]；{{ref 1}} 不误捕单字数词 OS
    const secrecyScript = [
      '# 第 1 集《保密回归》',
      '',
      '## 场 1　值班室 · 夜',
      '**林岚〔闭口 OS〕**　备用电撑不住了！',
      '**林岚〔闭口 OS〕**　机密坐标绝不能说出口！',
      '**林岚〔闭口 OS〕**　一！',
    ].join('\n');
    const secScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_保密.md');
    fs.writeFileSync(secScriptPath, secrecyScript, 'utf8');

    const secDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_sec');
    fs.mkdirSync(secDir, { recursive: true });
    fs.writeFileSync(path.join(secDir, 'EP1-S01_连写泄密_8s_Magi2_1080p.txt'), [
      '8 秒，16:9，1080p。电影级半写实三维 CG。',
      '0–4s：固定中景，林岚 [闭口心声]：“备用电撑不住了！”随后林岚 [画内开口]：“机密坐标绝不能说出口！”',
      '4–8s：林岚默念：“一！”Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');
    const secRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: secDir, scriptAbs: secScriptPath });
    assert.equal(secRep.状态, 'blocked');
    assert.ok(secRep.错误.some(e => e.includes('闭口OS误改开口P0') && e.includes('机密坐标')), JSON.stringify(secRep.错误));
    assert.ok(!secRep.错误.some(e => e.includes('一！')), '单字 OS 不应误报 P0');

    // 验证 {{ref 1}} 不再被正则拆成 `{ref 1` 触发虚假单字数词泄密
    const refSafeDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_refsafe');
    fs.mkdirSync(refSafeDir, { recursive: true });
    fs.writeFileSync(path.join(refSafeDir, 'EP1-S01_槽位安全_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG。',
      '0–6s：固定中景，林岚 [画内开口] 指向 {{ref 1}} 桌角。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');
    const refSafeScript = '# 第 1 集\n\n## 场 1\n**林岚〔闭口 OS〕**　一！\n';
    const refSafeScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_单字.md');
    fs.writeFileSync(refSafeScriptPath, refSafeScript, 'utf8');
    const refSafeRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: refSafeDir, scriptAbs: refSafeScriptPath });
    assert.ok(!refSafeRep.错误.some(e => e.includes('闭口OS误改开口P0')), JSON.stringify(refSafeRep.错误));

    // 2. P0-2：Toonflow {{ref k}} 的全息光幕/牌匾引文绝不误算开口字速
    const uiSpeech = analyzePromptSpeechRate(
      '0–10s：{{ref 2}} 全息光幕悬浮显示「危急预警系统超载」。\n10–22s：{{ref 1}} 牌匾写着“清风阁正殿”。',
      22,
    );
    assert.equal(uiSpeech.totalSpokenChars, 0, JSON.stringify(uiSpeech));

    // 3. P0-3 + P1-2：标准场内弹幕引用块隔离（不污染红线）+ STATE 语义版本排序（1.10.0 > 1.2.0）+ EP1 不串匹 EP10
    const inlineDanmakuScript = [
      '# 第 2 集《安静夜巡》',
      '',
      '## 场 1　值班室 · 夜',
      '> **戏眼与认知差**：林岚独自巡检旧仪表，识别出脚印走向。',
      '',
      '林岚稳步走过通道，弯腰识别出脚印方向。',
      '**林岚〔开口〕**　值班室一切正常。',
      '',
      '> **后期公播弹幕层（交 OpenFilm，严禁写进视频提示词）**：',
      '> - 无声滚动：`观众A`「全息面板大字结算快看，大家欢呼沸腾！」',
      '> - 有声 `观众B`：「牌匾真气派！」',
    ].join('\n');
    const parsedDanmaku = parseScriptForDirector(inlineDanmakuScript);
    assert.equal(parsedDanmaku.danmakuLayerLines.length, 2, JSON.stringify(parsedDanmaku.danmakuLayerLines));
    assert.equal(parsedDanmaku.scenes[0].redlines.length, 0, `弹幕词与泛词「识别」不得污染场次红线: ${JSON.stringify(parsedDanmaku.scenes[0].redlines)}`);
    assert.equal(parsedDanmaku.scenes[0].directIo.length, 0, `弹幕词不得污染片内直出: ${JSON.stringify(parsedDanmaku.scenes[0].directIo)}`);

    const settingDir = path.join(projDir, '制作资料', '剧情与设定');
    fs.writeFileSync(path.join(settingDir, 'STATE-001_1.2.0.md'), '| 集数 | 状态 |\n| --- | --- |\n| EP1 | 旧版1.2状态 |\n', 'utf8');
    运行项目(temp, 'PJ812', true, c => {
      同步设定入库(c, {
        条目: [{ 类型: 'STATE', 标题: 'STATE-001', 版本号: '1.2.0', 文件: '制作资料/剧情与设定/STATE-001_1.2.0.md', 采用: true, 依据: '初版1.2.0' }],
      });
    });
    fs.rmSync(path.join(settingDir, 'STATE-001_1.2.0.md'));
    fs.writeFileSync(path.join(settingDir, 'STATE-001_1.10.0.md'), '| 集数 | 状态 |\n| --- | --- |\n| EP1 | 最新1.10状态 |\n| EP10 | 第10集状态 |\n', 'utf8');
    运行项目(temp, 'PJ812', true, c => {
      同步设定入库(c, {
        条目: [{ 类型: 'STATE', 资产编号: 'PJ812-STATE-001', 标题: 'STATE-001', 版本号: '1.10.0', 基于版本: '1.2.0', 文件: '制作资料/剧情与设定/STATE-001_1.10.0.md', 采用: true, 依据: '推进1.10.0' }],
      });
    });
    const dmScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP02_弹幕.md');
    fs.writeFileSync(dmScriptPath, inlineDanmakuScript, 'utf8');
    const prepRes = 生成导演备镜包(ctx, { 剧本: dmScriptPath, 上集: 'EP1' });
    assert.ok(prepRes.备镜包正文.includes('最新1.10状态'), '应从已采用快照读取 1.10.0 且精确命中 EP1 而非 EP10');
    assert.ok(!prepRes.备镜包正文.includes('第10集状态'));

    // 4. P0-5：06 手册 §7.3 双镜标杆原样过体检（0 错 0 警，识别 STATIC + M / MS + 9字/7字）+ 正反打越轴必抓 + 「一名青年/老者」不误报
    const showcaseDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_showcase');
    fs.mkdirSync(showcaseDir, { recursive: true });
    fs.writeFileSync(path.join(showcaseDir, 'EP1-S01_木屋推粮_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG，暖橙微暗木屋室内，4:1 侧柔煤油灯光。参考素材职责：@图片1 定深夜木屋桌面布局；@图片2 定画左青年甲的脸部特写面容，不取背景；@图片3 定画右青年乙的脸部特写面容，不取背景。',
      '0–3s：桌前侧平视中景固定机位。画左青年甲垂眼盯住桌面木纹，右手将粗纸包好的半块干粮缓缓推过桌面中线半寸，指尖离纸后停在桌沿半拍未收回；同时以 @音频1 低沉微哑的青年男声 [画内开口]：“明早过山口，你带着它。”',
      '3–6s：画右青年乙视线沉落桌面折了一半的旧车票，喉结轻动却未出声；晨光微光映亮眼眸，暖光在两人指节与衣领边缘轻颤。声音：木桌轻推粗纸摩擦声与灯芯轻响，全程无配乐。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(showcaseDir, 'EP1-S02_过肩压票_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG，暖橙煤油灯骤转冷蓝月光。参考素材职责：@图片1 定木屋旧桌；@图片3 定画右青年乙的脸部特写面容，不取背景；@图片2 仅作画左前景虚化肩背。',
      '0–3s：从画左青年甲肩后切入过肩反打中近景，机位贴桌。画右青年乙伸出右手食指压住旧车票一角向画左推回半寸，微抬下巴以 @音频2 压低男声 [画内开口]：“山路只够一人过。”',
      '3–6s：屋外骤起狂风灌入木窗缝，煤油灯火苗瞬间吹灭，冷蓝月光切落青年乙攥紧的指节与衣领边缘。声音：骤风呼啸与纸张摩擦声，全程无配乐。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');
    const showRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: showcaseDir });
    assert.equal(showRep.状态, 'passed', JSON.stringify(showRep));
    assert.equal(showRep.错误.length, 0, JSON.stringify(showRep.错误));
    assert.equal(showRep.警告.length, 0, JSON.stringify(showRep.警告));
    assert.equal(showRep.逐镜明细[0].shotSize, 'M', '行内职责头里的脸部特写不得污染中景识别');
    assert.equal(showRep.逐镜明细[0].cameraMove, 'STATIC', '缓缓推过不得误判为 PUSH');
    assert.equal(showRep.逐镜明细[0].spokenChars, 9);
    assert.equal(showRep.逐镜明细[1].shotSize, 'MS');
    assert.equal(showRep.逐镜明细[1].cameraMove, 'STATIC', '人物微抬下巴不得误判为 PAN_TILT');
    assert.equal(showRep.逐镜明细[1].spokenChars, 7);

    // OTS 正反打左右翻面必须报 180° 越轴（不可豁免），但「画左一名青年 → 画右一名老者」不误报
    const otsDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_ots');
    fs.mkdirSync(otsDir, { recursive: true });
    fs.writeFileSync(path.join(otsDir, 'EP1-S01_建轴_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n0–6s：固定中景，画左林岚举灯，画右老船长抱臂，画左一名青年掠过远景。Locked-off tripod shot, no cuts.\n', 'utf8');
    fs.writeFileSync(path.join(otsDir, 'EP1-S02_反打越轴_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n0–6s：过肩反打中近景，画右林岚回头，画左老船长蹙眉，画右一名老者路过。Locked-off tripod shot, no cuts.\n', 'utf8');
    const otsRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: otsDir });
    const axisWarn = otsRep.警告.find(w => w.includes('疑似180°越轴预警'));
    assert.ok(axisWarn, `过肩反打左右翻面必须报警: ${JSON.stringify(otsRep.警告)}`);
    assert.ok(axisWarn.includes('林岚') && !axisWarn.includes('一名'), axisWarn);

    // 5. P1-1 / P1-3 / P1-4：断连画布节点拦截、空目录阻断、大写 _28S 段号解析、回填碎秒表拦截、默片带无标签引号冲突
    const tfDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
    const disconnCanvas = path.join(tfDir, '13 制作｜断连测试.json');
    fs.writeFileSync(disconnCanvas, JSON.stringify({
      toonflowCanvas: true,
      nodes: [{
        id: 'vg_dc',
        type: 'remote-videoGenerationNode',
        data: { label: 'EP1-S01｜断连', duration: 22, resolution: '720p', model: ['newApiVideo', 'seedance2.5-720-max'], prompt: '0–22s：{{ref 1}} 林岚挥手。' },
      }],
      edges: [],
    }, null, 2), 'utf8');
    const dcRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: disconnCanvas });
    assert.equal(dcRep.状态, 'blocked');
    assert.ok(dcRep.错误.some(e => e.includes('参考槽越界')), JSON.stringify(dcRep.错误));

    const emptyDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    const emptyRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: emptyDir });
    assert.equal(emptyRep.状态, 'blocked');
    assert.ok(emptyRep.错误.some(e => e.includes('空分镜来源')), JSON.stringify(emptyRep.错误));

    const upperDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_upper');
    fs.mkdirSync(upperDir, { recursive: true });
    fs.writeFileSync(path.join(upperDir, 'EP5-SEG01_28S.txt'), '0–28s：全程无人声，林岚开口道：“怎么回事？”\n', 'utf8');
    const loadedUpper = loadStoryboardItems(projDir, upperDir);
    assert.equal(loadedUpper.items[0].seg, 'EP5-SEG01', '大写 _28S 不得吞入段号');
    const upperRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: upperDir });
    assert.ok(upperRep.警告.some(w => w.includes('声画指令自相矛盾')), JSON.stringify(upperRep.警告));

    // 闲置参考编号精确匹配：仅用 @图片10 时绝不得漏报 @图片1 闲置
    const idleDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_idle');
    fs.mkdirSync(idleDir, { recursive: true });
    fs.writeFileSync(path.join(idleDir, 'EP1-S01_闲置检测_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n0–6s：固定中景，仅用 @图片10 定背景。Locked-off tripod shot, no cuts.\n', 'utf8');
    const idleHandoff = ['### 1. `EP1-S01`', '- 实送净稿：[S01](实送净稿_idle/EP1-S01_闲置检测_6s_Magi2_1080p.txt)'];
    for (let k = 1; k <= 10; k++) {
      idleHandoff.push(`  ${k}. \`@图片${k}\`：[ref_${k}.png](../../生产过程/制作准备/Toonflow工作区/03_资产/角色定妆/ref_${k}.png)`);
    }
    fs.writeFileSync(path.join(projDir, '制作资料', '剧本', '第1集', 'EP1_idle_手点交接单.md'), idleHandoff.join('\n'), 'utf8');
    const idleRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: idleDir });
    const idleWarn = idleRep.警告.find(w => w.includes('闲置绑定参考'));
    assert.ok(idleWarn && idleWarn.includes('@图片1('), `仅用 @图片10 时须抓出 @图片1 闲置: ${JSON.stringify(idleRep.警告)}`);

    // 回填分镜 Patch 拦截 < 1s 碎秒表
    const patchTargetDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_patch');
    fs.mkdirSync(patchTargetDir, { recursive: true });
    fs.writeFileSync(path.join(patchTargetDir, 'EP1-S01_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n0–6s：固定中景。Locked-off tripod shot, no cuts.\n', 'utf8');
    const replyFile = path.join(temp, 'bad_patch_reply.md');
    fs.writeFileSync(replyFile, [
      '<<<SHOT_PATCH seg="EP1-S01" mode="update" duration="6" resolution="1080p" channel="oiioii_magi2">>>',
      '<<<PROMPT_BODY>>>',
      '6 秒，16:9，1080p。',
      '0–0.4s：林岚抬手。',
      '0.4–6s：林岚放下手。Locked-off tripod shot, no cuts.',
      '<<<END_PROMPT_BODY>>>',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const patchRes = 回填分镜Patch(ctx, { 目标: patchTargetDir, 回执: replyFile });
    assert.equal(patchRes.状态, 'blocked');
    assert.ok(patchRes.错误.some(e => e.includes('碎秒表')), JSON.stringify(patchRes.错误));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
