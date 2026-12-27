import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 生成导演备镜包, parseScriptForDirector } from '../源码/导演备镜.mjs';
import {
  auditStoryboardDirecting,
  检查分镜工程,
  reconcileScriptWithStoryboard,
} from '../源码/导演体检.mjs';
import {
  导出分镜盲审包,
  回填分镜Patch,
  analyzePromptSpeechRate,
  loadStoryboardItems,
} from '../源码/盲审打包与回填.mjs';
import { 统计提示词分段预算, 格式化分段超限明细, 扫描镜头导演信号 } from '../源码/镜头正文.mjs';
import { isHeadlessMannequinAsset } from '../源码/连戏与批处理门禁.mjs';
import { DEFAULT_LEAKED_META_RE, findFragmentSecondRanges } from '../源码/同步检查.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 同步设定入库, 提取按需知识卡 } from '../源码/编剧备稿.mjs';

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

function makeTempDramaProject(projId = 'PJ808', { aspectRatio = '16:9' } = {}) {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.director-test-'));
  初始化(temp, { 项目: projId, 名称: '导演测试剧', 画幅: aspectRatio });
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

function makeSlotPrompt(slotCount, charsPerSlot) {
  const slots = [];
  for (let i = 1; i <= slotCount; i++) {
    const header = `【${String(i - 1).padStart(2, '0')}.0–${String(i).padStart(2, '0')}.0 秒｜动作槽${i}】`;
    const body = `固定机位跟拍${i}号位人物侧身抬手取物，@图片1 提供服装轮廓参考，声源在画面右侧落下。`.padEnd(charsPerSlot - header.length, '细');
    slots.push(header + body);
  }
  return slots.join('\n');
}

test('导演备镜包：拆解戏眼/必拍因果/硬时长账/3类真拆短点，并按角色卡别名与优先级盘点本地资产（零特定剧目硬编码）', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ808');
  try {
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
    fs.writeFileSync(path.join(tfAssets, '角色定妆', '林岚_清晰四视图.png'), Buffer.from('png'));
    fs.writeFileSync(path.join(tfAssets, '角色定妆', '陈海_脸部特写.png'), Buffer.from('png'));
    fs.writeFileSync(path.join(tfAssets, 'UI', 'UI01_灯塔雷达.png'), Buffer.from('png'));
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
      '**老船长〔开口〕**　天亮前立刻把灯塔备用钥匙全部交出来否则整条航线货船全部停运！',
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
    assert.ok(res.场次拆解[0].拆短红线.some(x => x.includes('拆短③精细小道具')));
    assert.doesNotMatch(res.场次拆解[0].长视频合拍范式.join(''), /向屏直推|硬切全屏/u, '雷达全息面板不能触发实景大屏转场');
    assert.ok(res.场次拆解[0].长视频合拍范式.some(x => x.includes('单卡HUD')));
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

test('外置知识卡 51/52/53 按需挑卡、区间语法与导演备镜包痛点自动荐卡闭环', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-kb-pick-'));
  try {
    const projDir = path.join(tmpDir, '项目', 'PJ851');
    fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
    const kb = 提取按需知识卡(projDir, '51,52,53');
    assert.deepEqual(kb.picked, ['卡 51', '卡 52', '卡 53']);
    assert.equal(kb.missing.length, 0);
    assert.ok(kb.sections[0].includes('开篇 0–5 秒物理变局钩子五式'));
    assert.ok(kb.sections[1].includes('砍空想水独白转物理动作') && kb.sections[1].includes('独狼保密短心声'));
    assert.ok(kb.sections[2].includes('单镜任务消冲突与参考剥底卡'));

    const kbRange = 提取按需知识卡(projDir, '卡 51、52 - 卡 53');
    assert.deepEqual(kbRange.picked, ['卡 51', '卡 52', '卡 53']);
    assert.throws(() => 提取按需知识卡(projDir, '卡'), /无效的知识卡编号/);

    const scriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01.md');
    fs.writeFileSync(scriptPath, [
      '# 第 1 集《寒林巨兽》',
      '',
      '## 场 1｜异星雪林 · 夜',
      '> **戏眼**：十分钟内必须在七百千克庞然巨兽突刺前抢走全息面板锁匙。',
      '凛冽寒风呼啸，林默急刹伏低，半空展开全息鉴别框 `[动作默演约 3s]`。',
      '**林默〔闭口 OS〕**　十分钟内撬走锁匙就撤！',
      '## 集末状态',
      '- 锁匙已入袋。',
    ].join('\n'), 'utf8');

    const prep = 生成导演备镜包({ id: 'PJ851', dir: projDir }, { 剧本: scriptPath, 挑卡: '53' });
    assert.equal(prep.状态, 'ready');
    assert.deepEqual(prep.命中知识卡, ['卡 53']);
    for (const expectedCard of ['卡51', '卡41', '卡40', '卡46']) {
      assert.ok(prep.推荐知识卡.includes(expectedCard), `应自动推荐 ${expectedCard}: ${prep.推荐知识卡.join(',')}`);
    }
    assert.equal(prep.推荐知识卡.includes('卡53'), false, '不再强制把卡53塞入自动推荐');
    assert.ok(prep.备镜包正文.includes('单镜任务消冲突与参考剥底卡'));

    // “两百斤大米”不得误推巨兽卡 41
    const riceScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'rice.md');
    fs.writeFileSync(riceScriptPath, '# 第 1 集\n## 场 1｜粮铺 · 昼\n掌柜搬起两百斤大米放在柜台旁。\n**掌柜〔开口〕**　小心！\n', 'utf8');
    const ricePrep = 生成导演备镜包({ id: 'PJ851', dir: projDir }, { 剧本: riceScriptPath });
    assert.ok(!ricePrep.推荐知识卡.includes('卡41'), `两百斤大米不得误推巨兽卡: ${ricePrep.推荐知识卡}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('导演体检引擎：精准拦截 P0 硬伤与闭口泄密，并抓出全部专业导演 P1 缺陷与跨镜节奏问题', () => {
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

    fs.writeFileSync(path.join(txtDir, 'EP1-S01_坏示范_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p，24fps。电影感氛围感拉满，史诗级 8K 大师作品。',
      '0–3s：中近景缓推，画左林岚向东快步走，眼神闪过一丝霸气侧漏，眼眶通红且冰青光晕映亮眼眸，哈哈大笑却双唇紧闭，不要说话且不流血，@图片1 与 @图片2 全息卡悬浮，林岚 [画内开口]：“机密坐标绝不能说出口！”',
      '3–6s：画右老船长 [画外系统]：“入账一万两千八百五十积分。”官兵群众爆发震天呐喊！',
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(txtDir, 'EP1-S02_爆窗_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。UE5 半写实 3D CG。',
      '0–0.4s：中近景缓推，画右林岚执筷夹菜配急甩剧烈晃动，留后期安全区。',
      '1–2s：老船长 [画内开口]：“把备用罗盘交给我马上立刻现在全部拿出来别耽误一秒！”',
      '2–6s：继续稳拍。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');

    for (const id of ['EP1-S03', 'EP1-S04', 'EP1-S05']) {
      fs.writeFileSync(path.join(txtDir, `${id}_均分缓推_6s_Magi2_1080p.txt`), [
        '6 秒，16:9，1080p。UE5 半写实 3D CG。',
        '0–6s：中近景缓推，林岚按住桌沿微顿半拍，窗外风吹动帘角。One continuous camera move, no cuts.',
      ].join('\n'), 'utf8');
    }

    fs.writeFileSync(path.join(txtDir, 'EP1-S06_长段触红线_22s整段_即梦2.5.txt'), [
      '参考素材职责：@图片1 定景。',
      '0–10s：全景平稳跟拍，林岚在屋内执筷夹菜并递名片，正中烫金牌匾大字清晰，[画内开口]：“第一句。”[画内开口]：“第二句。”',
      '10–22s：转场至码头仓库，[画内开口]：“第三句。”',
    ].join('\n'), 'utf8');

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
    assert.ok(rep.错误.some(e => e.includes('闭口OS误改开口P0')), JSON.stringify(rep.错误));
    assert.ok(rep.错误.some(e => e.includes('违禁元词') && e.includes('后期')), JSON.stringify(rep.错误));
    assert.ok(rep.警告.some(w => w.includes('局部子窗偏快提醒')), JSON.stringify(rep.警告));
    assert.ok(rep.警告.some(w => w.includes('剧本台词差异提醒') && w.includes('剧本台词覆盖率')), JSON.stringify(rep.警告));

    const allW = rep.警告.join('\n');
    assert.doesNotMatch(allW, /节奏均分平推预警/u, '纯净稿只给出生成秒数');
    for (const kw of [
      '视听虚词脱水',
      '结果表演词',
      '激光眼/红眼泪风险',
      '世界坐标泄露',
      '否定词反向召唤风险',
      '强喜悦闭唇冲突',
      '单镜多UI串字风险',
      '男女声混绑串音风险',
      'Magi-2 无效帧率',
      '缺防乱切尾签',
      '精细交互非稳镜',
      '长段触发拆短红线',
      '缓推复读预警',
    ]) {
      assert.ok(allW.includes(kw), `必须检出「${kw}」，实际警告:\n${allW}`);
    }

    assert.equal(rep.剧本对账.totalScriptDialogues, 4);
    assert.equal(rep.剧本对账.matchedCount, 3, JSON.stringify(rep.剧本对账));
    assert.equal(rep.剧本对账.missingCount, 1);
    assert.ok(rep.剧本对账.missingDialogues[0].spoken.includes('故意漏拍'));

    const blind = 导出分镜盲审包({ id: 'PJ809', dir: projDir }, { 来源: txtDir });
    assert.ok(blind.盲审包正文.includes('[⚠️激光眼风险]'));
    assert.ok(blind.盲审包正文.includes('[⚠️双UI碰撞:2张]'));
    assert.equal(blind.盲审包正文.includes('[碎秒表阻断：0–0.4s]'), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('导演体检引擎：干净多镜分镜 0 阻断 0 误报，兼容 OiiOii 与 CLI 端到端', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ810');
  try {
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

    const p1 = [
      '7 秒，16:9，1080p。电影级半写实三维 CG，拂晓冷蓝海雾配暖白灯塔光束。',
      '0–3.5s：全景平稳横移。画左林岚按住潮湿栏杆望向画右退潮暗礁，海风掀起风衣下摆，双唇自然合拢，响起以 @音频1 清亮女声呈现的 [闭口心声]：“风向变了，潮水退得太快。”',
      '3.5–7s：一道冰青细扫光掠过礁石，全息标识稳稳悬浮，极浅冷光仅轻映在脸颊与衣领边缘，深棕双眸自然明亮；同时响起以 @音频2 播报的 [画外系统]：“前方暗礁区已显露。”光幕平稳悬停半拍。声音：海浪拍岸、风声与清晰人声，无配乐。One continuous camera move, no cuts.',
    ].join('\n');
    fs.writeFileSync(path.join(txtDir, 'EP1-S01_拂晓退潮_7s_Magi2_1080p.txt'), p1, 'utf8');

    const speechCheck = analyzePromptSpeechRate(p1, 7);
    assert.equal(speechCheck.totalSpokenChars, 18);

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

    const helpOut = execFileSync(process.execPath, [CLI, '--帮助'], { encoding: 'utf8', cwd: ROOT });
    assert.ok(helpOut.includes('导演 备镜包'));
    assert.ok(helpOut.includes('质检 分镜工程'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('导演体检引擎：Toonflow 画布槽位越界/混用阻断、闭口防绕过、UI引文零误算、弹幕隔离与标杆零误报', () => {
  const { temp, projDir, ctx } = makeTempDramaProject('PJ812');
  try {
    const tfDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
    fs.writeFileSync(path.join(tfDir, '03_资产', '角色定妆', '林岚_脸部特写.png'), Buffer.from('png'));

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

    // 同镜前句 [闭口心声] 后接 [画内开口] 仍必须拦 [闭口OS误改开口P0]；{{ref 1}} 不误捕单字 OS
    const secScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01_保密.md');
    fs.writeFileSync(secScriptPath, [
      '# 第 1 集《保密回归》',
      '## 场 1　值班室 · 夜',
      '**林岚〔闭口 OS〕**　备用电撑不住了！',
      '**林岚〔闭口 OS〕**　机密坐标绝不能说出口！',
      '**林岚〔闭口 OS〕**　一！',
    ].join('\n'), 'utf8');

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

    const uiSpeech = analyzePromptSpeechRate(
      '0–10s：{{ref 2}} 全息光幕悬浮显示「危急预警系统超载」。\n10–22s：{{ref 1}} 牌匾写着“清风阁正殿”。',
      22,
    );
    assert.equal(uiSpeech.totalSpokenChars, 0, JSON.stringify(uiSpeech));

    // 标准场内弹幕隔离 + STATE 语义版本排序 (1.10.0 > 1.2.0) + EP1 不串匹 EP10
    const inlineDanmakuScript = [
      '# 第 2 集《安静夜巡》',
      '## 场 1　值班室 · 夜',
      '> **戏眼与认知差**：林岚独自巡检旧仪表，识别出脚印走向。',
      '林岚稳步走过通道，弯腰识别出脚印方向。',
      '**林岚〔开口〕**　值班室一切正常。',
      '> **后期公播弹幕层（交 OpenFilm，严禁写进视频提示词）**：',
      '> - 无声滚动：`观众A`「全息面板大字结算快看，大家欢呼沸腾！」',
      '> - 有声 `观众B`：「牌匾真气派！」',
    ].join('\n');
    const parsedDanmaku = parseScriptForDirector(inlineDanmakuScript);
    assert.equal(parsedDanmaku.danmakuLayerLines.length, 2);
    assert.equal(parsedDanmaku.scenes[0].redlines.length, 0);
    assert.equal(parsedDanmaku.scenes[0].directIo.length, 0);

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
    assert.ok(prepRes.备镜包正文.includes('最新1.10状态'));
    assert.ok(!prepRes.备镜包正文.includes('第10集状态'));

    // 双镜标杆原样过体检 + 空目录阻断 + 大写 _28S + 闲置参考 @图片1 vs @图片10 + 回填碎秒警告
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
    assert.equal(showRep.错误.length, 0);
    assert.equal(showRep.警告.length, 0);
    assert.equal(showRep.逐镜明细[0].shotSize, 'M');
    assert.equal(showRep.逐镜明细[0].cameraMove, 'STATIC');
    assert.equal(showRep.逐镜明细[0].spokenChars, 9);
    assert.equal(showRep.逐镜明细[1].shotSize, 'MS');
    assert.equal(showRep.逐镜明细[1].cameraMove, 'STATIC');
    assert.equal(showRep.逐镜明细[1].spokenChars, 7);

    const emptyDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    const emptyRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: emptyDir });
    assert.equal(emptyRep.状态, 'blocked');
    assert.ok(emptyRep.错误.some(e => e.includes('空分镜来源')));

    const upperDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_upper');
    fs.mkdirSync(upperDir, { recursive: true });
    fs.writeFileSync(path.join(upperDir, 'EP5-SEG01_28S.txt'), '0–28s：全程无人声，林岚开口道：“怎么回事？”\n', 'utf8');
    const loadedUpper = loadStoryboardItems(projDir, upperDir);
    assert.equal(loadedUpper.items[0].seg, 'EP5-SEG01');
    const upperRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: upperDir });
    assert.ok(upperRep.警告.some(w => w.includes('声画指令自相矛盾')));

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
    assert.ok(idleWarn && idleWarn.includes('@图片1('));

    const patchTargetDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_patch');
    fs.mkdirSync(patchTargetDir, { recursive: true });
    fs.writeFileSync(path.join(patchTargetDir, 'EP1-S01_6s_Magi2_1080p.txt'), '6 秒，16:9，1080p。\n0–6s：固定中景。Locked-off tripod shot, no cuts.\n', 'utf8');
    const replyFile = path.join(temp, 'bad_patch_reply.md');
    fs.writeFileSync(replyFile, [
      '<<<SHOT_PATCH seg="EP1-S01" mode="update" duration="6" resolution="1080p" channel="oiioii_magi2">>>',
      '<<<PROMPT_BODY>>>',
      '6 秒，16:9，1080p。',
      '0–0.4s：林岚抬手。',
      '0.4–0.9s：林岚侧身。',
      '0.9–1.4s：林岚挥臂。',
      '1.4–6s：林岚放下手。Locked-off tripod shot, no cuts.',
      '<<<END_PROMPT_BODY>>>',
      '<<<END_SHOT_PATCH>>>',
    ].join('\n'), 'utf8');
    const patchRes = 回填分镜Patch(ctx, { 目标: patchTargetDir, 回执: replyFile, 演练: true });
    assert.equal(patchRes.状态, 'checked');
    assert.ok(patchRes.警告.some(w => w.includes('碎秒拍')));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('台词逐句单次消耗对账、字卡引号排除、双向保密与局部补拍豁免清单', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dir-reconcile-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const scriptA = '## 场 1｜裂谷 · 夜\n**陆凛〔开口〕**　立刻切断二号供氧阀！\n';
  const recWrongSpeaker = reconcileScriptWithStoryboard(scriptA, [
    { seg: 'EP1-S01', prompt: '6 秒，16:9，1080p。苏璃开口说：“立刻切断二号供氧阀！”', collapsed: false },
  ]);
  assert.equal(recWrongSpeaker.coveragePct, 0);
  assert.equal(recWrongSpeaker.speakerMismatchHints.length, 1);

  const recPropAndBody = reconcileScriptWithStoryboard(scriptA, [
    { seg: 'EP1-S01', prompt: '6 秒，16:9，1080p。舱壁警示牌匾印着文字“立刻切断二号供氧阀！”，陆凛抬手立刻切断二号供氧阀。', collapsed: false },
  ]);
  assert.equal(recPropAndBody.coveragePct, 0);
  assert.equal(recPropAndBody.bodyOnlyHints.length, 1);

  const scriptRepeat = '## 场 1｜裂谷 · 夜\n**陆凛〔开口〕**　给我趴下别动！\n**陆凛〔开口〕**　给我趴下别动！\n';
  const recRepeat = reconcileScriptWithStoryboard(scriptRepeat, [
    { seg: 'EP1-S01', prompt: '6 秒，16:9，1080p。陆凛怒吼 [画内开口]：“给我趴下别动！”', collapsed: false },
  ]);
  assert.equal(recRepeat.coveragePct, 50);
  assert.equal(recRepeat.missingCount, 1);

  const scriptSecrecy = '## 场 1｜裂谷 · 夜\n**陆凛〔闭口 OS〕**　这枚晶核底牌绝不能露。\n**苏璃〔开口〕**　把备用钩索扔过来！\n';
  const recSecrecy = reconcileScriptWithStoryboard(scriptSecrecy, [
    { seg: 'EP1-S01', prompt: '8 秒，16:9，1080p。陆凛 [画内开口]：“这枚晶核底牌绝不能露。” 苏璃 [闭口心声]：“把备用钩索扔过来！”', collapsed: false },
  ]);
  assert.equal(recSecrecy.coveragePct, 100);
  assert.ok(recSecrecy.secrecyErrors.some(e => e.includes('[闭口OS误改开口P0]')));
  assert.ok(recSecrecy.modeSwitchWarnings.some(w => w.includes('[开口改闭口提醒]')));

  const scriptAbs = path.join(tmp, 'EP05_剧本.md');
  fs.writeFileSync(scriptAbs, [
    '# 第 5 集《裂谷补拍》',
    '## 场 1｜裂谷 · 夜',
    '**陆凛〔开口〕**　前哨铁门已经焊死了！',
    '**苏璃〔开口〕**　从通风竖井破拆进去！',
  ].join('\n'), 'utf8');
  const shotsDir = path.join(tmp, '补拍净稿');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.writeFileSync(
    path.join(shotsDir, 'EP5-S02_竖井破拆_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。承接 @图片1。固定中景，苏璃扣紧液压剪 [画内开口]：“从通风竖井破拆进去！” Locked-off tripod shot, no cuts.\n',
    'utf8',
  );

  const warnedReshoot = auditStoryboardDirecting({ projectDir: tmp, sourceAbs: shotsDir, scriptAbs });
  assert.equal(warnedReshoot.状态, 'passed');
  assert.ok(warnedReshoot.警告.some(w => w.includes('[剧本台词差异提醒]')));

  const strictFullCheck = auditStoryboardDirecting({ projectDir: tmp, sourceAbs: shotsDir, scriptAbs, requireScript: true });
  assert.equal(strictFullCheck.状态, 'blocked');
  assert.ok(strictFullCheck.错误.some(e => e.includes('[剧本台词覆盖不足P0]')));

  const wrongSpkDir = path.join(tmp, '说话人错配净稿');
  fs.mkdirSync(wrongSpkDir, { recursive: true });
  fs.writeFileSync(
    path.join(wrongSpkDir, 'EP5-S01_错人_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。固定中景，苏璃 [画内开口]：“前哨铁门已经焊死了！” 随后苏璃 [画内开口]：“从通风竖井破拆进去！” Locked-off tripod shot, no cuts.\n',
    'utf8',
  );
  const wrongSpkRep = auditStoryboardDirecting({ projectDir: tmp, sourceAbs: wrongSpkDir, scriptAbs, requireScript: true });
  assert.equal(wrongSpkRep.状态, 'blocked');
  assert.ok(wrongSpkRep.错误.some(e => e.includes('[台词说话人错配P0]')));

  const exemptJson = path.join(tmp, '补拍豁免.json');
  fs.writeFileSync(exemptJson, JSON.stringify({
    retainedShots: ['EP5-S01_V1'],
    exemptDialogues: ['L3->EP5-S01_V1'],
  }, null, 2), 'utf8');
  const passedReshoot = auditStoryboardDirecting({
    projectDir: tmp,
    sourceAbs: shotsDir,
    scriptAbs,
    exemptions: exemptJson,
  });
  assert.equal(passedReshoot.状态, 'passed');
  assert.equal(passedReshoot.警告.some(w => w.includes('[剧本台词差异提醒]')), false);
});

test('视频一次成片率 7 类防崩、同首帧跳切/同场跳光、时间轴越界、公播泄密与同行职责头防绕过', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dir-anti-collapse-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const projDir = path.join(tmpDir, '项目', 'PJ853');
  fs.mkdirSync(path.join(projDir, '配置'), { recursive: true });
  fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({
    aspectRatio: '16:9',
    blindReviewRedactions: { privateSystemLeakTerms: ['私域抽奖面板'] },
  }), 'utf8');

  // 1) 7 类防崩检测与盲审标签联动
  const riskDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_risk');
  fs.mkdirSync(riskDir, { recursive: true });
  fs.writeFileSync(path.join(riskDir, 'EP1-S01_首帧复述_6s_Magi2_1080p.txt'), [
    '6 秒，16:9，1080p。从黑屏缓缓淡入，承接 @图片1 首帧。',
    '【空当】画左林默身穿深灰拼黑防寒冬装，留着干净利落短黑发，五官冷峻立体，脚踏深黑防滑靴，下睑聚起薄水膜望向远方。Locked-off tripod shot, no cuts.',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(riskDir, 'EP1-S02_侧脸口型糊脸_6s_Magi2_1080p.txt'), [
    '6 秒，16:9，1080p。固定近景，90度正侧脸拍林默，下睑浮现薄水膜，爆炸火光与电弧粒子糊满整张脸，林默 [画内开口]：“天亮之前必须把整座灯塔的备用闸刀全部拉下来！”Locked-off tripod shot, no cuts.',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(riskDir, 'EP1-S03_短镜混塞过载_5s_Magi2_1080p.txt'), [
    '5 秒，16:9，1080p。全景跟拍，林默下睑聚起水膜，执筷夹菜看着全息鉴别卡，林默 [画内开口]：“快看这张卡！”陈海 [画内开口]：“马上撤离！”随后林默猛地起身狂奔就地翻滚蹿上高枝狠狠突刺。One continuous camera move, no cuts.',
  ].join('\n'), 'utf8');

  const rep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: riskDir });
  const allW = rep.警告.join('\n');
  for (const kw of [
    '首镜0–3s慢热起幅预警',
    'I2V 静态复述偏重',
    '内部拆拍标签泄露',
    '吃重口型角度防崩',
    '高能特效糊脸风险',
    '精细交互混塞多角口型',
    '短镜动作拓扑过载',
    '微表演套话复读预警',
  ]) {
    assert.ok(allW.includes(kw), `必须检出「${kw}」，实际:\n${allW}`);
  }
  const blind = 导出分镜盲审包({ id: 'PJ853', dir: projDir }, { 来源: riskDir });
  for (const tag of ['[⚠️I2V复述静貌]', '[⚠️内部标签泄露]', '[⚠️大侧脸吃重口型]', '[⚠️特效糊脸]', '[⚠️UI/手部混多角口型]', '[⚠️动作过载:']) {
    assert.ok(blind.盲审包正文.includes(tag), `盲审包须注入 ${tag}`);
  }

  // 2) 同首帧跳切 + 同场跳光 + 85mm CU / 微幅缓推 PUSH + UI属性字不误报爆窗
  const kfDir = path.join(projDir, 'shots_kf');
  fs.mkdirSync(kfDir, { recursive: true });
  const ueBoiler = 'UE5 半写实3D电影级CG，干净零做旧PBR材质。';
  fs.writeFileSync(path.join(kfDir, 'EP1-S01_8s_Magi2.txt'), `8 秒，16:9，1080p。${ueBoiler}阴冷暴雪光影。参考 @图片1(KF01_林地.png)。\n0–8s：85mm 近景微幅缓推，林风蹲伏雪坡盯住前方。One continuous camera move, no cuts.\n`, 'utf8');
  fs.writeFileSync(path.join(kfDir, 'EP1-S02_8s_Magi2.txt'), `8 秒，16:9，1080p。${ueBoiler}午后暖阳金色光影。参考 @图片1(KF01_林地.png)。\n0–8s：35mm 中景极缓微推，画面浮现面板显示“获得奖励：力量 +20%，耐力 +30%，速度 +15%，护甲 +10%”。One continuous camera move, no cuts.\n`, 'utf8');
  fs.writeFileSync(path.join(kfDir, 'EP1-S03_8s_Magi2.txt'), `8 秒，16:9，1080p。${ueBoiler}阴冷雪光。\n0–8s：50mm 中近景稳步推进，林风拔出短刃跃起。One continuous camera move, no cuts.\n`, 'utf8');
  const kfRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: kfDir });
  assert.equal(kfRep.状态, 'passed');
  assert.equal(kfRep.逐镜明细[0].shotSize, 'CU');
  assert.equal(kfRep.逐镜明细[0].cameraMove, 'PUSH');
  assert.ok(kfRep.警告.some(w => w.includes('相邻镜同名首帧待核预警')));
  assert.ok(kfRep.警告.some(w => w.includes('同场光色跳变预警')));
  assert.ok(kfRep.警告.some(w => w.includes('缓推复读预警')));
  assert.ok(!kfRep.警告.some(w => w.includes('爆窗')));

  // 2b) 直出台词绑了图片参考却漏绑音色参考判 P0；20s+ 刚体接触只建议核查发力路径
  const noVoiceComp = path.join(projDir, 'oiioii_no_voice.json');
  fs.writeFileSync(noVoiceComp, JSON.stringify({
    nodes: [{
      client_id: 'nv1',
      title: 'EP1-S09｜漏绑音色',
      prompt: '6 秒，16:9，1080p。固定近景，@图片1 林默 [画内开口]：“立刻封锁整条雪谷出口！” Locked-off tripod shot, no cuts.',
      generation_config: { duration: 6, resolution: '1080p', model_version: 'magi-2' },
      references: [{ media_type: 'image', uri: 'hogi://image/lin_face' }],
    }],
  }, null, 2), 'utf8');
  const noVoiceRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: noVoiceComp });
  assert.equal(noVoiceRep.状态, 'blocked');
  assert.ok(noVoiceRep.错误.some(e => e.includes('直出台词缺音色参考P0')));

  const rigidSig = 扫描镜头导演信号({
    seg: 'EP05-FIGHT-24S',
    duration: 24,
    prompt: '24 秒，16:9，720p。0-12s：林默绕过树干逼近巨猪。12-24s：林默双手握紧硬木尖狠狠刺入咽喉，木杆崩断。',
  });
  assert.ok(rigidSig.warnings.some(w => w.includes('[长段接触待核]')));
  assert.ok(!rigidSig.warnings.some(w => w.includes('长段触发拆短红线')));

  // 3) 3 类真拆短点（≥3 角开口 + 实体牌匾）命中 & 长视频三范式（≤2 角 4 切交锋 / 单卡 HUD 柔收）0 误报
  const sig = 扫描镜头导演信号({
    seg: 'EP01-S01',
    duration: 24,
    prompt: '24 秒，16:9，720p。0-10s：在挂着烫金牌匾大字「禁区调度」的矿洞内，@图片1 陆凛开口喝道：“快退后！” @图片2 苏璃回应：“阀芯卡死了！” @图片3 陈默急喊：“顶不住了！” 10-24s：三人抢修闸阀。',
  });
  assert.ok(sig.warnings.some(w => w.includes('拆短②实体牌匾或≥2卡带字UI') && w.includes('拆短③3角开口防串音')), sig.warnings.join('\n'));
  assert.ok(sig.tags.includes('[⚠️20s触红线:2项]'));

  const duoExchangeSig = 扫描镜头导演信号({
    seg: 'EP11-S04',
    duration: 24,
    channel: 'oiioii_happywan',
    prompt: '24 秒，16:9，1080p。0-6s：@图片1 林默开口道：“退路被封了。” 6-12s：@图片2 陆凛反问：“往高坡走？” 12-18s：@图片1 林默回道：“声东击西。” 18-24s：@图片2 陆凛点头：“我引开它。”',
  });
  assert.equal(duoExchangeSig.warnings.some(w => w.includes('长段触发拆短红线')), false, duoExchangeSig.warnings.join('\n'));

  const singleHudLongSig = 扫描镜头导演信号({
    seg: 'EP11-S05',
    duration: 20,
    channel: 'oiioii_happywan',
    refs: [{ mediaType: 'image', tag: '@图片2', file: 'UI01_鉴别卡.png', rel: '03_资产/UI/UI01_鉴别卡.png' }],
    prompt: '20 秒，16:9，1080p。0-8s：@图片1 林默蹲身查验雪地兽痕。8-13s：半空亮起单张半透明全息鉴别卡显示目标弱点，随后鉴别卡柔收消失。13-20s：林默果断抽刀起身转向林深处。',
  });
  assert.equal(singleHudLongSig.warnings.some(w => w.includes('长段触发拆短红线')), false, singleHudLongSig.warnings.join('\n'));

  const p0Dir = path.join(projDir, 'shots_p0');
  fs.mkdirSync(p0Dir, { recursive: true });
  fs.writeFileSync(
    path.join(p0Dir, 'EP01-S01_8s.txt'),
    '8 秒，16:9，1080p。0-12s：特写镜头呈现“LIVE角标”叠层结构，陆凛 [画内开口]：“快看我的私域抽奖面板！”',
    'utf8',
  );
  const p0Rep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: p0Dir, requireScript: false });
  assert.equal(p0Rep.状态, 'blocked');
  assert.ok(p0Rep.错误.some(e => e.includes('时间轴超镜长P0')));
  assert.ok(p0Rep.错误.some(e => e.includes('分镜公播泄密P0')));
  assert.ok(p0Rep.错误.some(e => e.includes('元词')));

  // 4) 同行职责头防绕过、日常方位词 0 误报、单角三副词不误报 3 角红线、无头人台/元词表/碎秒隔离
  const fpDir = path.join(projDir, 'shots_fp');
  fs.mkdirSync(fpDir, { recursive: true });
  fs.writeFileSync(path.join(fpDir, 'EP1-S01_同行职责_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。参考素材职责：@图片1 用于林默五官，剥离白底。固定近景，正侧脸拍林默，电弧粒子糊满整张脸，林默执筷夹菜，沉声 [画内开口]：“天亮前必须把备用闸刀全部拉下！”陈海拍桌，高声 [画内开口]：“绝不能退！”Locked-off tripod shot, no cuts.',
    'utf8');
  fs.writeFileSync(path.join(fpDir, 'EP1-S02_日常词零误报_6s_Magi2_1080p.txt'),
    '6 秒，16:9，1080p。电影级半写实三维 CG。\n0–6s：全景平稳横移，在西方演播室里，北方人主持人朝西装男子小心地推开木门，快走到东家席位旁递上文件夹，远处无头骑士身影隐入风雪（零眼部发光）。声音：脚步实声，全程无配乐。One continuous camera move, no cuts.\n【声音】\n0.0—0.6 秒：指尖轻拍落雪微响。',
    'utf8');
  fs.writeFileSync(path.join(fpDir, 'EP1-S03_单角三副词_22s_即梦2.5.txt'),
    '参考素材职责：{{ref 1}} 定林默。\n0–8s：中景固定，林默沉声 [画内开口]：“第一句稳住。”\n8–15s：林默低声 [画内开口]：“第二句继续。”\n15–22s：林默冷声 [画内开口]：“第三句收尾。”窗外雪花飘落。',
    'utf8');
  const fpRep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: fpDir });
  const s01W = fpRep.逐镜明细.find(x => x.seg === 'EP1-S01').warnings.join('\n');
  assert.ok(s01W.includes('吃重口型角度防崩') && s01W.includes('高能特效糊脸风险') && s01W.includes('精细交互混塞多角口型'));
  assert.equal(fpRep.逐镜明细.find(x => x.seg === 'EP1-S02').warnings.length, 0);
  assert.ok(!fpRep.逐镜明细.find(x => x.seg === 'EP1-S03').warnings.some(w => w.includes('长段触发拆短红线')));

  assert.equal(isHeadlessMannequinAsset('无头骑士冲出浓雾'), false);
  assert.equal(isHeadlessMannequinAsset('03_资产/服装/冬装_无头人台.png'), true);
  assert.equal(DEFAULT_LEAKED_META_RE.test('位于长桌东侧，缓缓闭嘴呼出寒气，一道光丝掠过屏幕浮现「私人积分 +60」'), false);
  assert.equal(DEFAULT_LEAKED_META_RE.test('底部预留字幕安全区，严禁穿模，加载参考样音'), true);
  assert.deepEqual(findFragmentSecondRanges('0.0—3.0 秒：主角停步观察。\n【声音】\n0.0—0.5 秒：指尖轻拍落雪微响；0.5—0.9 秒：木门轻吱。'), []);
});

test('提示词分段预算：15 槽位超限定位、8 段权重配额与自然导演段时长分级建议', () => {
  const overPrompt = makeSlotPrompt(15, 355);
  assert.ok(overPrompt.length > 5000);
  const directReport = 统计提示词分段预算(overPrompt, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(directReport.状态, 'blocked');
  assert.equal(directReport.分段数, 15);
  const formatted = 格式化分段超限明细(directReport, '测试正文');
  assert.ok(formatted.includes('共 15 段'));
  assert.ok(formatted.includes('超目标 +') && formatted.includes('超均分线 +'));

  const slimPrompt = makeSlotPrompt(15, 260);
  const okReport = 统计提示词分段预算(slimPrompt, { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(okReport.状态, 'ready');
  assert.equal(okReport.达标, true);

  const make8Sec = (timelinePad, tailPad = 0) => [
    '【参考资产】\n{{ref 1}} 主角角色身份参考。',
    '【场景与起始状态】\n夜雪木屋门口，主角面向镜头左侧立定。',
    `【时间线与动作】\n${'主角缓步前移推开木门，目光扫过窗台暗影并伸手探查。'.repeat(timelinePad)}`,
    '【摄影机】\n中近景 35mm 固定稳拍，尾拍微摇至门框。',
    '【光线与风格】\n冷青夜雪侧逆光，衣领留微弱暖火反光。',
    `【声音】\n0.2–6.0s @音频1 台词，无配乐，仅雪声。${'细节'.repeat(tailPad)}`,
    '【终止状态】\n主角半转身扶门框定格。',
    '【画面边界】\n画净无字，物理连贯。',
  ].join('\n');
  const ok8Rep = 统计提示词分段预算(make8Sec(30, 0), { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(ok8Rep.状态, 'ready');
  assert.equal(ok8Rep.分配模式, 'weighted_8');
  const bad8Rep = 统计提示词分段预算(make8Sec(180, 600), { 目标长度上限: 4500, 本地长度上限: 5000 });
  assert.equal(bad8Rep.状态, 'blocked');
  assert.match(格式化分段超限明细(bad8Rep, '8段正文'), /按 8 段权重配额分配/);

  const shortRep = 统计提示词分段预算('电影级 UE5 半写实质感。'.repeat(70), { durationSec: 12 });
  assert.equal(shortRep.状态, 'ready');
  assert.match(shortRep.优化建议[0], /建议精简至 800 字内/);
  assert.equal(统计提示词分段预算('电影级 UE5 半写实质感。'.repeat(50), { durationSec: 8 }).优化建议.length, 0);
  const longRep = 统计提示词分段预算('长镜单段无分段连续动作描写。'.repeat(130), { durationSec: 22 });
  assert.match(longRep.优化建议[0], /建议拆为/);
});

test('前沿规则对齐：HappyWan 全息多角/大屏直推快切免强拆、双拍短镜免no cuts、多拍复合镜断缓推、小屏85%中近景与波浪高峰反应镜零误报', () => {
  // 1) HappyWan 29s 全息跨屏五人连线 -> 零长段拆短红线误报
  const holoSig = 扫描镜头导演信号({
    seg: 'EP07-S02',
    duration: 29,
    channel: 'oiioii_happywan',
    prompt: '29 秒，16:9，1080p。河滩风雪与三维立体全息光幕跨界连线。0-10s：@图片1 小悦 [画内开口]：“哥！” @图片2 田啸 [画内开口]：“爸妈！” 10-20s：@图片3 田母 [画内开口]：“冷不冷？” @图片4 田父 [画内开口]：“活着比啥都强！” 20-29s：全息光幕切换至演播室 @图片5 高菁菁 [画内开口]：“眼下最缺什么？”',
  });
  assert.equal(holoSig.warnings.some(w => w.includes('长段触发拆短红线')), false, holoSig.warnings.join('\n'));

  // 2) HappyWan 12s 双拍演播室向大屏直推+快切（未写“硬切”也未附 no cuts.）-> 零缺防乱切尾签误报
  const pushCutSig = 扫描镜头导演信号({
    seg: 'EP09-S03',
    duration: 12,
    channel: 'oiioii_happywan',
    prompt: '12 秒，16:9，1080p。第一镜（0-3.5s）：国运演播室双人中景向背后曲面大屏线性推入。第二镜（3.5-12s）：大湖岸边田啸搭起木窝棚与烤鱼快切。',
  });
  assert.equal(pushCutSig.warnings.some(w => w.includes('缺防乱切尾签')), false, pushCutSig.warnings.join('\n'));

  // 3) 6镜中5镜中近景(83.3%)+1镜远景（小屏高留存合理区间）、中间夹两拍复合镜断缓推、波浪高峰集4处反应镜 -> 0 误报
  const seqItems = [
    { seg: 'EP06-S01', duration: 8, channel: 'oiioii_happywan', prompt: '8 秒，16:9，1080p。远景建立冷库肉山，平稳微推。One continuous camera move, no cuts.', rawData: { ep: 'EP06', directing: { wavePulseHigh: true, reactionSec: 3 } } },
    { seg: 'EP06-S02', duration: 10, channel: 'oiioii_happywan', prompt: '10 秒，16:9，1080p。两拍多镜：0-4s 中近景平稳微推；4-10s 硬切近景欢呼。', rawData: { ep: 'EP06', directing: { reactionSec: 3 } } },
    { seg: 'EP06-S03', duration: 8, channel: 'oiioii_happywan', prompt: '8 秒，16:9，1080p。中近景平稳微推。One continuous camera move, no cuts.', rawData: { ep: 'EP06', directing: { reactionSec: 3 } } },
    { seg: 'EP06-S04', duration: 7, channel: 'oiioii_happywan', prompt: '7 秒，16:9，1080p。近景三脚架固定。Locked-off tripod shot, no cuts.', rawData: { ep: 'EP06', directing: { reactionSec: 2.5 } } },
    { seg: 'EP06-S05', duration: 7, channel: 'oiioii_happywan', prompt: '7 秒，16:9，1080p。特写三脚架固定。Locked-off tripod shot, no cuts.', rawData: { ep: 'EP06' } },
    { seg: 'EP06-S06', duration: 8, channel: 'oiioii_happywan', prompt: '8 秒，16:9，1080p。中近景三脚架固定。Locked-off tripod shot, no cuts.', rawData: { ep: 'EP06' } },
  ];
  const seqRep = auditStoryboardDirecting({ preloadedItems: seqItems });
  assert.equal(seqRep.警告.some(w => w.includes('缓推复读预警')), false, seqRep.警告.join('\n'));
  assert.equal(seqRep.警告.some(w => w.includes('景别偏挤预警')), false, seqRep.警告.join('\n'));
  assert.equal(seqRep.警告.some(w => w.includes('反应镜处数待核')), false, seqRep.警告.join('\n'));

  // 4) 全息连线长镜若同时混塞烫金大匾汉字，仍须触发拆短②提醒
  const holoWithPlaqueSig = 扫描镜头导演信号({
    seg: 'EP07-S02B',
    duration: 24,
    channel: 'oiioii_happywan',
    prompt: '24 秒，16:9，1080p。三维全息光幕跨界连线，客厅墙上挂着烫金大匾“功臣之家”大字，小悦 [画内开口]：“哥你看！”',
  });
  assert.ok(holoWithPlaqueSig.warnings.some(w => w.includes('拆短②实体牌匾或≥2卡带字UI')), holoWithPlaqueSig.warnings.join('\n'));

  // 5) 否定词“全程无硬切”不得误判为有意内切而漏检 no cuts 尾签
  const negatedCutSig = 扫描镜头导演信号({
    seg: 'EP08-S01',
    duration: 8,
    channel: 'oiioii_happywan',
    prompt: '8 秒，16:9，1080p。中景固定跟拍田啸踏雪前行，全程无硬切、不切镜。',
  });
  assert.ok(negatedCutSig.warnings.some(w => w.includes('缺防乱切尾签')), negatedCutSig.warnings.join('\n'));
});

test('防多轮复盘自动检测：无颜色词激光眼、HappyWan全集偏碎与同集道具生物参考漏挂', () => {
  // 1) 无颜色词发光眼（「双眸骤亮」「眼神骤然发亮」）必须触发激光眼预警；否定表述零误报
  const glow1 = 扫描镜头导演信号({
    seg: 'EP08-S05B',
    duration: 6,
    channel: 'oiioii_happywan',
    prompt: '6 秒，16:9，1080p。近景，田啸抬头双眸骤亮，锁定猎物。Locked-off tripod shot, no cuts.',
  });
  assert.ok(glow1.warnings.some(w => w.includes('[激光眼/红眼泪风险]')), glow1.warnings.join('\n'));
  const glow2 = 扫描镜头导演信号({
    seg: 'EP08-S08',
    duration: 6,
    channel: 'oiioii_happywan',
    prompt: '6 秒，16:9，1080p。近景，他眼神骤然发亮，缓缓握紧刀柄。Locked-off tripod shot, no cuts.',
  });
  assert.ok(glow2.warnings.some(w => w.includes('[激光眼/红眼泪风险]')), glow2.warnings.join('\n'));
  const cleanEye = 扫描镜头导演信号({
    seg: 'EP08-S08C',
    duration: 6,
    channel: 'oiioii_happywan',
    prompt: '6 秒，16:9，1080p。近景，他眉骨微压眼神凝定，双眸无发光，缓缓握紧刀柄。Locked-off tripod shot, no cuts.',
  });
  assert.equal(cleanEye.warnings.some(w => w.includes('[激光眼/红眼泪风险]')), false, cleanEye.warnings.join('\n'));

  // 2) 快切解耦阈值核验：22 镜均长 7s 不再误报偏碎；极端 30 镜均长 3.5s 无长段触发 [全集分镜偏碎预警]
  const normalFastCut = Array.from({ length: 22 }, (_, idx) => ({
    seg: `EP10-S${String(idx + 1).padStart(2, '0')}`,
    duration: idx % 2 === 0 ? 6 : 8,
    channel: 'oiioii_happywan',
    prompt: `${idx % 2 === 0 ? 6 : 8} 秒，16:9，1080p。${idx % 4 === 0 ? '全景' : '中近景'}，三脚架固定跟拍人物动作。Locked-off tripod shot, no cuts.`,
  }));
  const normalRep = auditStoryboardDirecting({ preloadedItems: normalFastCut });
  assert.equal(normalRep.警告.some(w => w.includes('[全集分镜偏碎预警]')), false, normalRep.警告.join('\n'));
  assert.equal(normalRep.警告.some(w => w.includes('[空间回位待核]')), false, normalRep.警告.join('\n'));

  const fragmented = Array.from({ length: 30 }, (_, idx) => ({
    seg: `EP10-S${String(idx + 1).padStart(2, '0')}`,
    duration: idx % 2 === 0 ? 3 : 4,
    channel: 'oiioii_happywan',
    prompt: `${idx % 2 === 0 ? 3 : 4} 秒，16:9，1080p。${idx === 0 ? '全景' : '中近景'}，三脚架固定跟拍人物动作。Locked-off tripod shot, no cuts.`,
  }));
  const fragRep = auditStoryboardDirecting({ preloadedItems: fragmented });
  assert.ok(fragRep.警告.some(w => w.includes('[全集分镜偏碎预警]')), fragRep.警告.join('\n'));
  assert.equal(fragRep.警告.some(w => w.includes('[空间回位待核]')), false, '连续近景不单独判定站位不清');

  // 3) 同集其他镜已绑定怪物/道具母版，本镜画面提及却漏挂参考图 -> 触发 [疑似漏挂道具/生物参考]
  const entityItems = [
    {
      seg: 'EP08-S03',
      duration: 8,
      channel: 'oiioii_happywan',
      prompt: '8 秒，16:9，1080p。中景，@图片1 银眼狼 伏低身姿，@图片2 角色 握紧长刀。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', tag: '@图片1', file: '怪物_银眼狼_三视图.png', rel: '03_资产/怪物/怪物_银眼狼_三视图.png' },
        { mediaType: 'image', tag: '@图片2', file: '田啸_正面全身.png', rel: '03_资产/角色/田啸_正面全身.png' },
      ],
    },
    {
      seg: 'EP08-S08',
      duration: 8,
      channel: 'oiioii_happywan',
      prompt: '8 秒，16:9，1080p。中景，@图片1 角色 俯身拖起雪地里双目紧闭的银眼狼尸体。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', tag: '@图片1', file: '田啸_正面全身.png', rel: '03_资产/角色/田啸_正面全身.png' },
      ],
    },
    {
      seg: 'EP08-S09',
      duration: 8,
      channel: 'oiioii_happywan',
      prompt: '8 秒，16:9，1080p。近景，本镜不拍银眼狼，@图片1 角色 独自拢柴生火。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', tag: '@图片1', file: '田啸_正面全身.png', rel: '03_资产/角色/田啸_正面全身.png' },
      ],
    },
  ];
  const entityRep = auditStoryboardDirecting({ preloadedItems: entityItems });
  assert.ok(entityRep.警告.some(w => w.includes('[疑似漏挂道具/生物参考]') && w.includes('EP08-S08') && w.includes('银眼狼')), entityRep.警告.join('\n'));
  assert.equal(entityRep.警告.some(w => w.includes('[疑似漏挂道具/生物参考]') && w.includes('EP08-S09')), false, entityRep.警告.join('\n'));

  // 4) 场景净底/UI鉴别卡/角色人名不误判为道具，长制式前缀（PROP-020_异星巨型树袋熊_无獠牙三视图定版_2K）能抽准“树袋熊”
  const realNamingItems = [
    {
      seg: 'EP07-S01',
      duration: 8,
      channel: 'oiioii_happywan',
      prompt: '8 秒，16:9，1080p。中景，@图片1 田啸 在 @图片2 旧巴熊洞 盯紧 @图片3 树袋熊 与 @图片4 鉴别卡。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', tag: '@图片1', file: 'CHAR-001_田啸_送模四视图.png', rel: '资产/角色/CHAR-001_田啸_送模四视图.png' },
        { mediaType: 'image', tag: '@图片2', file: 'A07_旧巴熊洞内景_净底母版_C5.png', rel: '资产/场景/A07_旧巴熊洞内景_净底母版_C5.png' },
        { mediaType: 'image', tag: '@图片3', file: 'PROP-020_异星巨型树袋熊_无獠牙三视图定版_2K.png', rel: '资产/怪物/PROP-020_异星巨型树袋熊_无獠牙三视图定版_2K.png', role: '参考图3固定巨兽体型与毛色' },
        { mediaType: 'image', tag: '@图片4', file: 'UI45_树袋熊私域全息鉴别卡_1K.png', rel: '资产/UI/UI45_树袋熊私域全息鉴别卡_1K.png' },
      ],
    },
    {
      seg: 'EP07-S02',
      duration: 8,
      channel: 'oiioii_happywan',
      prompt: '8 秒，16:9，1080p。近景，@图片1 田啸 走出旧巴熊洞，回头看倒地双目紧闭的树袋熊。Locked-off tripod shot, no cuts.',
      refs: [
        { mediaType: 'image', tag: '@图片1', file: 'CHAR-001_田啸_送模四视图.png', rel: '资产/角色/CHAR-001_田啸_送模四视图.png' },
      ],
    },
  ];
  const realNamingRep = auditStoryboardDirecting({ preloadedItems: realNamingItems });
  const missingWarns = realNamingRep.警告.filter(w => w.includes('[疑似漏挂道具/生物参考]'));
  assert.equal(missingWarns.length, 1, missingWarns.join('\n'));
  assert.match(missingWarns[0], /EP07-S02 画面提及「树袋熊」/u);
});

test('二轮升级：长视频合拍范式分流、无遮挡收放自如颜艺体检与全身参考打码提醒', () => {
  // 1) 导演备镜包：单卡 HUD 与演播室跨场不再一刀切劝拆，而推荐 HappyWan 12–25s 长镜范式
  const longFitScript = [
    '# 第 11 集《长视频合拍引导测试》',
    '## 场 1｜异星密林 · 白昼',
    '田啸蹲身观察腐叶，半透明全息鉴别卡浮现 3 秒后柔收，田啸果断握刀转身 [动作默演约 4s]。',
    '## 场 2｜异星湖畔 × 龙国演播室 · 白昼',
    '演播室曲面大屏跟拍画面，主持人与专家快速交锋。',
    '**高菁菁〔开口〕**　大家看大屏右侧那道波纹！',
    '**李冰儿〔开口〕**　那是水下巨兽高速转向的尾流！',
    '## 集末状态',
    '- 警戒大湖。',
  ].join('\n');
  const parsedDir = parseScriptForDirector(longFitScript);
  assert.equal(parsedDir.scenes[0].hardSplitPoints.length, 0);
  assert.ok(parsedDir.scenes[0].longShotFit.some(x => x.includes('单卡HUD')));
  assert.equal(parsedDir.scenes[1].hardSplitPoints.length, 0);
  assert.ok(parsedDir.scenes[1].longShotFit.some(x => x.includes('演播室') || x.includes('≤2角')));

  // 2) 颜艺硬切 / 刻意埋树叶挡脸触发提醒；无遮挡重眨眼+抿唇清嗓弹性回正零误报
  const badHardCut = 扫描镜头导演信号({
    seg: 'EP10-S11X',
    duration: 7,
    channel: 'oiioii_happywan',
    prompt: '7 秒，16:9，1080p。近景，田啸夸张颜艺凸眼伸舌，把脸埋进树叶挡脸再抬头变回冷峻正经脸。Locked-off tripod shot, no cuts.',
  });
  assert.ok(badHardCut.warnings.some(w => w.includes('[颜艺硬切或刻意挡脸提醒]')), badHardCut.warnings.join('\n'));

  const goodOpenElastic = 扫描镜头导演信号({
    seg: 'EP10-S02',
    duration: 8,
    channel: 'oiioii_happywan',
    prompt: '8 秒，16:9，1080p。近景，田啸闻声翻白眼石化破功 0.4s，随即全程无遮挡重眨眼一次、抿唇轻咳清嗓呼出一口白气，五官肌肉在 0.8s 内自然收紧回正为冷峻神色拔刀。Locked-off tripod shot, no cuts.',
  });
  assert.equal(goodOpenElastic.warnings.some(w => w.includes('[颜艺硬切或刻意挡脸提醒]')), false, goodOpenElastic.warnings.join('\n'));

  // 3) 全身参考未打码提醒（正面未打码提醒，_面部模糊 与 背面全身 静默）& 双端极端碎剁（30 镜均长 3.5s）触发偏碎预警
  const sixteenFrag = Array.from({ length: 17 }, (_, idx) => ({
    seg: `EP11-S${String(idx + 1).padStart(2, '0')}`,
    duration: idx % 2 === 0 ? 7 : 8,
    channel: 'oiioii_happywan',
    prompt: `${idx % 2 === 0 ? 7 : 8} 秒，16:9，1080p。${idx % 4 === 0 ? '全景' : '中近景'}，@图片1 角色 稳步观察。Locked-off tripod shot, no cuts.`,
    refs: [{
      mediaType: 'image',
      tag: '@图片1',
      file: idx === 0 ? '胡帆_战略部指挥服_正面全身.png' : (idx === 1 ? '胡帆_战略部指挥服_正面全身_面部模糊.png' : '胡帆_战略部指挥服_背面全身.png'),
    }],
  }));
  const rep17 = auditStoryboardDirecting({ preloadedItems: sixteenFrag });
  assert.equal(rep17.警告.some(w => w.includes('[全集分镜偏碎预警]')), false, rep17.警告.join('\n'));
  // 双端混排极端碎剁（18 条 HappyWan + 12 条 Seedance 2.5，均长 3.5s 且无 ≥12s 长段）准确触发偏碎预警
  const mixedFrag = Array.from({ length: 30 }, (_, idx) => ({
    seg: `EP12-S${String(idx + 1).padStart(2, '0')}`,
    duration: idx % 2 === 0 ? 3 : 4,
    channel: idx < 18 ? 'oiioii_happywan' : 'toonflow_seedance25',
    allowShortSeedance: true,
    prompt: `${idx % 2 === 0 ? 3 : 4} 秒，16:9，1080p。${idx % 4 === 0 ? '全景' : '中近景'}，角色稳步观察。Locked-off tripod shot, no cuts.`,
  }));
  const mixedRep = auditStoryboardDirecting({ preloadedItems: mixedFrag });
  assert.ok(mixedRep.警告.some(w => w.includes('[全集分镜偏碎预警]')), mixedRep.警告.join('\n'));
  const unblurredWarns = rep17.逐镜明细.flatMap(s => s.warnings).filter(w => w.includes('[全身参考未打码提醒]'));
  assert.equal(unblurredWarns.length, 1, unblurredWarns.join('\n'));
  assert.match(unblurredWarns[0], /EP11-S01/u);
});

test('对白气口单源按无停顿连气子句判定、空 modelVer 禁错配 OiiOii Seedance 与横屏 HUD 软预警', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'breath-hud-oiioii-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1) P1-28 / P1-29：含自然标点停顿的多短子句（整句 33 字 > 24 字，但最长单子句 12 字 <= 24 字）不报 breathExceeded
  const projDir = path.join(tmp, '项目', 'PJ899');
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  const spPath = path.join(projDir, '制作资料', '剧本', '第1集', 'EP01.md');
  fs.writeFileSync(spPath, [
    '# 第 1 集《气口测试》',
    '## 场 1｜甲板 · 夜',
    '**林岚〔开口〕**　先关左舱阀门，再切备用电源，天亮之前谁都不准撤退半步！',
    '**陈海〔闭口 OS〕**　风向不对，暗礁就在船底三米，再往前冲肯定触礁，必须马上倒车避险！',
    '**大副〔开口〕**　现在马上把整条航线所有备用救生艇全部放下去一秒钟都别耽误快点！',
    '## 集末状态',
    '- 已停船。',
  ].join('\n'), 'utf8');
  const prep = 生成导演备镜包({ id: 'PJ899', dir: projDir }, { 剧本: spPath });
  // 林岚（整句 25 字，单子句最长 12 字 <= 24）与陈海（OS 整句 31 字，单子句最长 10 字 <= 30）均不超限；仅大副无标点 30 字 > 24 字超限
  assert.equal(prep.统计.breathExceededCount, 1);

  // 2) P1-25：oiioii_composition.json 节点 modelVer 为空时按 OiiOii 默认路由识别为 OiiOii HappyWan，严禁错拼为 OiiOii Seedance 2.5
  const oiDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', 'OiiOii_EP01');
  fs.mkdirSync(oiDir, { recursive: true });
  const compPath = path.join(oiDir, 'oiioii_composition.json');
  fs.writeFileSync(compPath, JSON.stringify({
    nodes: [{
      client_id: 'ep1_n1',
      type: 'video',
      title: 'EP01-S01｜测试空模型字段',
      prompt: '15 秒，16:9，1080p。全景跟拍人物沿栈桥稳步前行。',
      generation_config: { mcp_method_name: '', model_version: '', model: '', duration: 15, resolution: '1080p', ratio: '16:9' },
      references: [],
    }],
  }, null, 2), 'utf8');
  const loaded = loadStoryboardItems(projDir, compPath);
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].channel, 'oiioii_happywan');
  assert.equal(loaded.items[0].modelLabel, 'OiiOii HappyWan');
  assert.doesNotMatch(loaded.items[0].modelLabel, /Seedance/i);

  // 3) P2-34：横屏 16:9 单屏结构化 HUD >4 项或持续 >6s 触发软预警，<=4 项且 <=6s 静默放行
  const hudOverRep = auditStoryboardDirecting({
    preloadedItems: [
      {
        seg: 'EP01-H1',
        duration: 10,
        channel: 'oiioii_happywan',
        prompt: '10 秒，16:9，1080p。近景，全息鉴别面板显示：「名称｜等级｜毒性｜倍率｜弱点」并持续 8 秒。Locked-off tripod shot, no cuts.',
      },
      {
        seg: 'EP01-H2',
        duration: 8,
        channel: 'oiioii_happywan',
        hud: { items: ['A', 'B', 'C'], durationSec: 4.5 },
        prompt: '8 秒，16:9，1080p。近景，全息鉴别面板显示：「名称｜等级｜倍率」持续 4 秒。Locked-off tripod shot, no cuts.',
      },
    ],
  });
  const h1Warns = hudOverRep.逐镜明细.find(s => s.seg === 'EP01-H1').warnings.join('\n');
  const h2Warns = hudOverRep.逐镜明细.find(s => s.seg === 'EP01-H2').warnings.join('\n');
  assert.match(h1Warns, /\[HUD超载提醒\].*单屏项数 5 项 > 4 项.*单次停留 8s > 6s/u);
  assert.doesNotMatch(h2Warns, /\[HUD超载提醒\]/u);

  // 4) 未消权全身命名绕过（全身立绘 / 后期妆造候选v3 / 战损派生）在导演体检触发警告，且导演备镜包对缺消权回退清晰全身显式提示 [待消权提醒]
  const bypassAudit = auditStoryboardDirecting({
    preloadedItems: [
      {
        seg: 'EP11-B1',
        duration: 8,
        channel: 'oiioii_happywan',
        prompt: '8 秒，16:9，1080p。中景，@图片1 角色 稳步向前。Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'image', tag: '@图片1', file: '田啸_后期妆造_鞋带局部修正_候选v3.png' }],
      },
      {
        seg: 'EP11-B2',
        duration: 8,
        channel: 'oiioii_happywan',
        prompt: '8 秒，16:9，1080p。中景，@图片1 角色 稳步向前。Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'image', tag: '@图片1', file: '李冰儿_全身立绘_面部模糊.png' }],
      },
    ],
  });
  assert.match(bypassAudit.逐镜明细[0].warnings.join('\n'), /\[全身参考未打码提醒\].*候选v3/u);
  assert.doesNotMatch(bypassAudit.逐镜明细[1].warnings.join('\n'), /\[全身参考未打码提醒\]/u);

  // 导演备镜包：林岚仅有未消权正面全身时显式附带 [待消权提醒]，陈海已有 _面部模糊 全身、大副仅有背面全身时不误报
  const assetsRoot = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '03_资产', '角色定妆');
  const voicesRoot = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', '精裁音色母版');
  fs.mkdirSync(assetsRoot, { recursive: true });
  fs.mkdirSync(voicesRoot, { recursive: true });
  fs.writeFileSync(path.join(assetsRoot, '林岚_脸部特写.png'), Buffer.from('png'));
  fs.writeFileSync(path.join(assetsRoot, '林岚_正面全身.png'), Buffer.from('png'));
  fs.writeFileSync(path.join(assetsRoot, '陈海_脸部特写.png'), Buffer.from('png'));
  fs.writeFileSync(path.join(assetsRoot, '陈海_正面全身_面部模糊.png'), Buffer.from('png'));
  fs.writeFileSync(path.join(assetsRoot, '大副_脸部特写.png'), Buffer.from('png'));
  fs.writeFileSync(path.join(assetsRoot, '大副_背面全身.png'), Buffer.from('png'));
  writeSilentWav(path.join(voicesRoot, '01_林岚.wav'), 3.0);
  writeSilentWav(path.join(voicesRoot, '02_陈海.wav'), 3.0);
  writeSilentWav(path.join(voicesRoot, '03_大副.wav'), 3.0);

  const prepBlurCheck = 生成导演备镜包({ id: 'PJ899', dir: projDir }, { 剧本: spPath });
  const linItem = prepBlurCheck.资产盘点.明细.find(x => x.speaker === '林岚');
  const chenItem = prepBlurCheck.资产盘点.明细.find(x => x.speaker === '陈海');
  const mateItem = prepBlurCheck.资产盘点.明细.find(x => x.speaker === '大副');
  assert.equal(linItem.bodyNeedsFaceBlur, true);
  assert.match(linItem.bodyBlurNotice, /待消权提醒.*--single/u);
  assert.match(prepBlurCheck.备镜包正文, /林岚_正面全身\.png.*\[待消权提醒：当前仅检出未打码全身图/u);
  assert.equal(chenItem.bodyNeedsFaceBlur, false);
  assert.equal(chenItem.bodyBlurNotice, null);
  assert.equal(mateItem.bodyNeedsFaceBlur, false);
  assert.equal(mateItem.bodyBlurNotice, null);
});

test('导演体检：画内开口扣前摇闭口余量与停顿折算防吞尾，拦逗号跨镜断句且不误报OS与打断破折号', () => {
  // 1) 4s 画内开口 18 字（净窗 3.0s = 6.0 字/秒安全）vs 20 字（表观 5.0 绿灯，净窗 3.0s = 6.67 字/秒 -> 命中 [画内净窗吞尾提醒]）
  const onCamSafe18 = analyzePromptSpeechRate(
    '4 秒，16:9，1080p。固定中近景，林岚抬头以 @音频1 [画内开口]：“这笔账今天必须当面算清楚谁都别想跑掉。”Locked-off tripod shot, no cuts.',
    4,
  );
  assert.equal(onCamSafe18.totalSpokenChars, 18);
  assert.equal(onCamSafe18.effectiveOnCamRate, 6);
  const onCamTight20 = analyzePromptSpeechRate(
    '4 秒，16:9，1080p。固定中近景，林岚抬头以 @音频1 [画内开口]：“这笔旧账今天必须当面算清楚谁都别想逃走啦。”Locked-off tripod shot, no cuts.',
    4,
  );
  assert.equal(onCamTight20.totalSpokenChars, 20);
  assert.equal(onCamTight20.effectiveWindowSec, 3);
  assert.equal(onCamTight20.effectiveOnCamRate, 6.67);

  // 2) 同为 4s 20 字但走 [闭口心声] / 〔闭口 OS〕，不触发画内净窗吞尾；句尾打断 —— 不计入句中停顿
  const offCamSame = analyzePromptSpeechRate(
    '4 秒，16:9，1080p。固定中近景，林岚合拢双唇以 @音频1 〔闭口 OS〕：“这笔旧账今天必须当面算清楚谁都别想逃走啦。”Locked-off tripod shot, no cuts.',
    4,
  );
  assert.equal(offCamSame.effectiveOnCamRate, null);
  const interruptDash = analyzePromptSpeechRate(
    '4 秒，16:9，1080p。固定中近景，林岚以 @音频1 [画内开口]：“妈把棉鞋垫都缝厚了——”Locked-off tripod shot, no cuts.',
    4,
  );
  assert.equal(interruptDash.pauseMarksCount, 0);

  // 3) 5s 画内开口 22 字带两处停顿标点（…… 与 —— = 0.7s），净窗 5 - 1.0 - 0.7 = 3.3s -> 6.67 字/秒
  const withPauses = analyzePromptSpeechRate(
    '5 秒，16:9，1080p。固定中近景，林岚以 @音频1 [画内开口]：“这根雪参须……真把老人从鬼门关——硬生生给拉回来了啊！”Locked-off tripod shot, no cuts.',
    5,
  );
  assert.equal(withPauses.totalSpokenChars, 22);
  assert.equal(withPauses.pauseMarksCount, 2);
  assert.equal(withPauses.pauseSec, 0.7);
  assert.equal(withPauses.effectiveWindowSec, 3.3);
  assert.equal(withPauses.effectiveOnCamRate, 6.67);

  // 4) 导演体检端到端：逗号悬空断句预警 + 画内吞尾预警；句号与动作打断破折号不误报
  const rep = auditStoryboardDirecting({
    preloadedItems: [
      {
        seg: 'EP11-T1',
        duration: 4,
        channel: 'oiioii_happywan',
        prompt: '4 秒，16:9，1080p。固定中近景，林岚以 @音频1 [画内开口]：“这笔旧账今天必须当面算清楚谁都别想逃走啦，”Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'audio', tag: '@音频1', file: '林岚.wav' }],
      },
      {
        seg: 'EP11-T2',
        duration: 4,
        channel: 'oiioii_happywan',
        prompt: '4 秒，16:9，1080p。固定中近景，林岚以 @音频1 [画内开口]：“妈把棉鞋垫都缝厚了——”Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'audio', tag: '@音频1', file: '林岚.wav' }],
      },
      {
        seg: 'EP11-T3',
        duration: 4,
        channel: 'oiioii_happywan',
        prompt: '4 秒，16:9，1080p。固定中近景，林岚以 @音频1 [闭口心声]：“这笔旧账今天必须当面算清楚谁都别想逃走啦。”Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'audio', tag: '@音频1', file: '林岚.wav' }],
      },
      {
        seg: 'EP11-T4',
        duration: 4,
        channel: 'oiioii_happywan',
        prompt: '4 秒，16:9，1080p。固定中近景，林岚以 @音频1 [画内开口]：“今天这笔旧账必须当面算清楚不管谁来求情都别想溜走。”Locked-off tripod shot, no cuts.',
        refs: [{ mediaType: 'audio', tag: '@音频1', file: '林岚.wav' }],
      },
    ],
  });
  const w1 = rep.逐镜明细[0].warnings.join('\n');
  const w2 = rep.逐镜明细[1].warnings.join('\n');
  const w3 = rep.逐镜明细[2].warnings.join('\n');
  const w4 = rep.逐镜明细[3].warnings.join('\n');
  assert.match(w1, /\[画内净窗吞尾提醒\]/u);
  assert.match(w1, /\[跨镜悬空断句提醒\]/u);
  assert.doesNotMatch(w2, /\[跨镜悬空断句提醒\]/u);
  assert.doesNotMatch(w2, /\[画内净窗吞尾提醒\]/u);
  assert.doesNotMatch(w3, /\[画内净窗吞尾提醒\]/u);
  assert.doesNotMatch(w3, /\[跨镜悬空断句提醒\]/u);
  assert.match(w4, /\[画内净窗吞尾提醒\]/u);
  assert.doesNotMatch(w4, /\[全镜语速偏快提醒\]/u);
});

test('只算发声，重音和落字不重复计字，连续呼喊仍逐次计入',()=>{
  const q=analyzePromptSpeechRate('0–3s 小岚 [画内开口]：“风声这么大，灯怎么还亮着？”重读“风声”，“着”字收住。',3);
  assert.deepEqual(q.performanceQuotes,['风声','着']);
  assert.equal(q.totalSpokenChars,11);
  assert.equal(q.peakSubWindow.chars,11);
  const calls=analyzePromptSpeechRate('0–3s 小岚 [画内开口]：“停！”[画内开口]：“停！”',3);
  assert.equal(calls.totalSpokenChars,2);
  assert.deepEqual(calls.performanceQuotes,[]);
});

test('单引号发声台词在对账和语速计字器里口径一致，牌匾与无标签默念仍计 0 字', () => {
  const sqScript = '## 场 1｜渡口\n**周衡〔开口〕**　我验的。';
  const sqPrompt = '0–3s 周衡低声问‘我验的。’';
  const rec = reconcileScriptWithStoryboard(sqScript, [{ seg: 'S01', duration: 3, prompt: sqPrompt }]);
  assert.equal(rec.matchedCount, 1);
  assert.equal(analyzePromptSpeechRate(sqPrompt, 3).totalSpokenChars, 3);
  assert.equal(analyzePromptSpeechRate('0–3s 周衡 [画内开口]‘我验的。’', 3).totalSpokenChars, 3);
  assert.equal(analyzePromptSpeechRate('0–3s 牌匾写着‘渡口’。', 3).totalSpokenChars, 0);
  assert.equal(analyzePromptSpeechRate('0–3s 陆凛默念‘别出声’。', 3).totalSpokenChars, 0);
});
