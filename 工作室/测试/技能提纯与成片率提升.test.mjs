import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditContextGovernance } from '../源码/上下文审计.mjs';
import { auditScreenplayQuality, 检查剧本工程 } from '../源码/剧本体检.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 提取按需知识卡 } from '../源码/编剧备稿.mjs';
import { 导出分镜盲审包 } from '../源码/盲审打包与回填.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = path.join(ROOT, '工作室', '入口', '工作室.mjs');

test('核心 Skill 与网页盲审助手砍半减负门禁：主提示词与整树均削减 ≥50% 且 28KB 红线生效', () => {
  const gov = auditContextGovernance(ROOT);
  assert.equal(gov.ok, true, `上下文审计失败:\n${gov.issues.join('\n')}`);
  // 整树原 42,712 B -> 须 ≤ 21,356 B（实测 ~21.2 KB），且新硬顶 28,000 B 生效
  assert.ok(gov.totalBytes <= 21356, `.agents/skills 整树 (${gov.totalBytes} B) 未达原 42,712 B 砍半目标`);

  const preCutSkillBytes = {
    'comic-studio/SKILL.md': 3266,
    'jimeng-video-prompts/SKILL.md': 3549,
    'openfilm/SKILL.md': 3040,
    'comic-media-review/SKILL.md': 2513,
    'comic-image-assets/SKILL.md': 2268,
    'comic-audio/SKILL.md': 1959,
    'comic-production/SKILL.md': 1550,
    'comic-rights-release/SKILL.md': 1358,
    'blender-mcp/SKILL.md': 897,
  };
  let mainSum = 0;
  for (const [rel, oldBytes] of Object.entries(preCutSkillBytes)) {
    const curBytes = fs.statSync(path.join(ROOT, '.agents', 'skills', rel)).size;
    mainSum += curBytes;
    assert.ok(
      curBytes <= Math.floor(oldBytes * 0.5),
      `${rel} 当前 ${curBytes} B 未达原 ${oldBytes} B 的 50% 瘦身线 (≤${Math.floor(oldBytes * 0.5)} B)`,
    );
  }
  assert.ok(mainSum <= 10200, `9 份主 SKILL.md 总量 (${mainSum} B) 未达原 20,400 B 砍半线`);

  const webScriptBytes = fs.statSync(path.join(ROOT, 'docs', '漫剧剧本审校助手_SKILL.md')).size;
  const webShotBytes = fs.statSync(path.join(ROOT, 'docs', '漫剧分镜质检助手_SKILL.md')).size;
  assert.ok(webScriptBytes <= Math.floor(11090 * 0.5), `漫剧剧本审校助手_SKILL.md (${webScriptBytes} B) 未砍半`);
  assert.ok(webShotBytes <= Math.floor(14848 * 0.5), `漫剧分镜质检助手_SKILL.md (${webShotBytes} B) 未砍半`);
});

test('外置知识卡 51/52/53 按需挑卡与导演备镜包痛点自动荐卡闭环', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-kb-pick-'));
  try {
    const projDir = path.join(tmpDir, '项目', 'PJ851');
    fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
    const kb = 提取按需知识卡(projDir, '51,52,53');
    assert.deepEqual(kb.picked, ['卡 51', '卡 52', '卡 53']);
    assert.equal(kb.missing.length, 0);
    assert.ok(kb.sections[0].includes('开篇 0–3 秒物理变局钩子五式'));
    assert.ok(kb.sections[1].includes('台词极限脱水四刀法'));
    assert.ok(kb.sections[2].includes('双引擎视频一次成片防崩卡'));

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
    for (const expectedCard of ['卡51', '卡41', '卡40', '卡46', '卡53']) {
      assert.ok(prep.推荐知识卡.includes(expectedCard), `应自动推荐 ${expectedCard}: ${prep.推荐知识卡.join(',')}`);
    }
    assert.ok(prep.备镜包正文.includes('双引擎视频一次成片防崩卡'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('质检 剧本工程：精准阻断慢热注水坏初稿，高留存脱水印证稿 0 误报高分通过', () => {
  const badScript = [
    '# 第 1 集《注水坏稿》',
    '',
    '## 场 1｜基地会议室 · 夜',
    '数名官员围坐在长桌旁，35mm 镜头缓缓推近，眼神中闪过一丝凝重，喉结滚动。',
    '**周部[开口]**　看来这次新规则比我们想象中更复杂，每公斤配额必须精打细算。',
    '**周部〔开口〕**　看来局面比大家想象的更严峻，不得不说我们必须立刻开会讨论全部细节条款并制定周密预案！',
    '**周部〔开口〕**　毫无疑问这是唯一的办法。',
    '**周部〔开口〕**　总而言之大家先听我说完。',
    '专家推了推眼镜，喉结滚动，嘴角勾起一抹弧度。',
    '**专家〔开口〕**　专家推了推眼镜，嘴角勾起一抹弧度！竟然如此严苛！',
    '**系统提示〔画外〕**　建议宿主立刻撤退，你不是它的对手，当前剩余积分九百一十点。',
    '**林默〔闭口 OS〕**　当前剩余积分九百一十点，建议立刻撤退。',
    '林默喉结滚动，再次喉结滚动，后期叠 ov_live_hud。',
  ].join('\n');

  const badRep = auditScreenplayQuality(badScript);
  assert.equal(badRep.状态, 'blocked');
  assert.equal(badRep.指标.首屏抓人度, 'blocked');
  assert.ok(badRep.指标.台词脱水率 < 45, `注水稿脱水率应低于 45%，实际 ${badRep.指标.台词脱水率}%`);
  for (const errKw of ['首屏坐桌开会P0', '工程参数越界P0', '台词标签非全角P0']) {
    assert.ok(badRep.错误.some(e => e.includes(errKw)), `应检出 P0「${errKw}」:\n${badRep.错误.join('\n')}`);
  }
  for (const warnKw of [
    'AI书面翻译腔',
    '不可拍心理套话',
    '单句超气口上限',
    '同角连说独白墙',
    '画面动作复述嘴替',
    '系统越界保姆令',
    '系统台词同义复读',
    '微动作套话复读',
    '缺集末状态结余',
  ]) {
    assert.ok(badRep.警告.some(w => w.includes(warnKw)), `应检出 P1「${warnKw}」:\n${badRep.警告.join('\n')}`);
  }

  // 对照：高留存快节奏脱水定稿（含合法 35mm 机炮口径豁免）
  const goodScript = [
    '# 第 1 集《寒林暗雷》',
    '',
    '## 场 1｜冻林火堆旁 ↔ 地下指挥室 · 夜',
    '> **戏眼**：积分仅够一次配额；洞外黑影逼近，林默咬果尚不知情。',
    '',
    '洞外风雪草丛里黑影悄然伏低逼近，35mm 高射机炮残骸覆满薄冰 `[动作默演约 3s]`；洞内林默一口咬下泛着微光的淬体果，骨节清脆爆响。',
    '',
    '**系统提示〔画外〕**　体质加三，当前积分一千二百一十。',
    '',
    '林默抹净嘴角果渍拎起兽肉。',
    '',
    '**林默〔闭口 OS〕**　热武器全废……先换一把趁手冷兵器！',
    '',
    '指挥室主屏旁，周部把批示按在联络员肩头，目光锁死九百一十积分标牌。',
    '',
    '**周部〔开口〕**　配额只有两斤，一分钟内听他选！',
    '',
    '枯枝脆断从身后黑暗炸响 `[动作默演约 2s]`，林默目光钉死洞外幽绿竖瞳。',
    '',
    '> **后期公播弹幕层**：',
    '> - 有声：`观众甲`「哥快选兵器！」',
    '',
    '## 集末状态、数值与道具结余',
    '- 定妆 01 冬装，积分 1,210，洞外幽绿竖瞳逼近。',
  ].join('\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-script-audit-'));
  try {
    const projDir = path.join(tmpDir, '项目', 'PJ852');
    const scriptRel = '制作资料/剧本/EP01_好稿.md';
    fs.mkdirSync(path.dirname(path.join(projDir, scriptRel)), { recursive: true });
    fs.writeFileSync(path.join(projDir, scriptRel), goodScript, 'utf8');

    const goodRep = 检查剧本工程({ id: 'PJ852', dir: projDir }, {
      剧本: scriptRel,
      输出: '生产过程/盲审包/EP01_剧本体检.md',
    });
    assert.equal(goodRep.状态, 'passed', JSON.stringify(goodRep));
    assert.equal(goodRep.错误.length, 0, JSON.stringify(goodRep.错误));
    assert.equal(goodRep.警告.length, 0, JSON.stringify(goodRep.警告));
    assert.equal(goodRep.指标.首屏抓人度, 'strong');
    assert.ok(goodRep.指标.台词脱水率 >= 95, `脱水定稿评分应 ≥95，实际 ${goodRep.指标.台词脱水率}`);
    assert.ok(fs.existsSync(path.join(projDir, goodRep.报告文件)));

    const helpOut = execFileSync(process.execPath, [CLI, '--帮助'], { encoding: 'utf8', cwd: ROOT });
    assert.ok(helpOut.includes('质检 剧本工程'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('视频一次成片率 7 类新增防崩检测与盲审标签联动（UI/手部混多角口型、侧脸长句口型、I2V静貌复述、短镜动作过载、特效糊脸、内部标签、首镜慢热与套话复读）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-vpass-audit-'));
  try {
    const projDir = path.join(tmpDir, '项目', 'PJ853');
    const txtDir = path.join(projDir, '制作资料', '剧本', '第1集', '实送净稿_risk');
    fs.mkdirSync(txtDir, { recursive: true });

    // S01：黑屏渐显慢热开篇 + 首帧 I2V 静态外貌复述 + 内部标签泄露 + 下睑水膜 #1
    fs.writeFileSync(path.join(txtDir, 'EP1-S01_首帧复述_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。从黑屏缓缓淡入，承接 @图片1 首帧。',
      '【空当】画左林默身穿深灰拼黑防寒冬装，留着干净利落短黑发，五官冷峻立体，脚踏深黑防滑靴，下睑聚起薄水膜望向远方。Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');

    // S02：近景 90° 正侧脸吃重长句画内开口 + 高能特效糊满整张脸 + 下睑水膜 #2
    fs.writeFileSync(path.join(txtDir, 'EP1-S02_侧脸口型糊脸_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。固定近景，90度正侧脸拍林默，下睑浮现薄水膜，爆炸火光与电弧粒子糊满整张脸，林默 [画内开口]：“天亮之前必须把整座灯塔的备用闸刀全部拉下来！”Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');

    // S03：5s 极短镜混塞精细执筷夹菜/全息面板 + 双人交替画内开口 + 4 类全身大位移拓扑切换 + 下睑水膜 #3
    fs.writeFileSync(path.join(txtDir, 'EP1-S03_短镜混塞过载_5s_Magi2_1080p.txt'), [
      '5 秒，16:9，1080p。全景跟拍，林默下睑聚起水膜，执筷夹菜看着全息鉴别卡，林默 [画内开口]：“快看这张卡！”陈海 [画内开口]：“马上撤离！”随后林默猛地起身狂奔就地翻滚蹿上高枝狠狠突刺。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');

    const rep = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: txtDir });
    const allW = rep.警告.join('\n');
    for (const expectedKw of [
      '首镜0–3s慢热起幅预警',
      'I2V 静态复述偏重',
      '内部拆拍标签泄露',
      '吃重口型角度防崩',
      '高能特效糊脸风险',
      '精细交互混塞多角口型',
      '短镜动作拓扑过载',
      '微表演套话复读预警',
    ]) {
      assert.ok(allW.includes(expectedKw), `必须检出「${expectedKw}」，实际警告:\n${allW}`);
    }

    const blind = 导出分镜盲审包({ id: 'PJ853', dir: projDir }, { 来源: txtDir });
    for (const tag of ['[⚠️I2V复述静貌]', '[⚠️内部标签泄露]', '[⚠️大侧脸吃重口型]', '[⚠️特效糊脸]', '[⚠️UI/手部混多角口型]', '[⚠️动作过载:']) {
      assert.ok(blind.盲审包正文.includes(tag), `盲审包须联动注入风险标签 ${tag}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('盲审红队深挖回归：无状态正则、同行职责头防绕过、说话人精准去副词、短台词防撞动作词、子串复读连续性与挑卡/沙箱边界', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-redteam-reg-'));
  try {
    const projDir = path.join(tmpDir, '项目', 'PJ854');
    fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });

    // 1. 连续长后接短系统保姆令（验证无 /g lastIndex 漏检）+ 粗体在括号前 **周部**[开口] + 长动作逐字子串复读 + 心血来潮不误判强钩子
    const regScript = [
      '# 第 1 集《红队回归》',
      '## 场 1｜清晨街道 · 晨',
      '清晨的阳光洒在街道上，林默心血来潮在街边慢慢散步。',
      '**周部**[开口]　先看一眼情况。',
      '**系统提示〔画外〕**　前方极度危险，请宿主立刻撤离这片污染区域不要停留！',
      '**系统提示〔画外〕**　建议宿主逃！',
      '林默弯腰掀开覆满灰尘的破旧帆布与铁皮箱盖，赫然露出整箱军用压缩饼干。',
      '**林默〔开口〕**　露出整箱军用压缩饼干！',
      '## 集末状态',
      '- 正常。',
    ].join('\n');
    const sRep = auditScreenplayQuality(regScript);
    assert.equal(sRep.状态, 'blocked');
    assert.ok(sRep.错误.some(e => e.includes('台词标签非全角P0') && e.includes('**周部**[开口]')), sRep.错误.join('\n'));
    assert.equal(sRep.指标.首屏抓人度, 'weak', `心血来潮+清晨散步应判 weak，实际: ${sRep.指标.首屏抓人度} (${sRep.指标.首屏钩子锚点})`);
    const nannyWarns = sRep.警告.filter(w => w.includes('系统越界保姆令'));
    assert.equal(nannyWarns.length, 2, `长句后紧接短句保姆令必须两条全检出: ${sRep.警告.join('\n')}`);
    assert.ok(sRep.警告.some(w => w.includes('画面动作复述嘴替')), `逐字照抄长动作子串必须检出嘴替: ${sRep.警告.join('\n')}`);

    // 跨题材通用强动作首屏应判 strong
    const strongGeneric = auditScreenplayQuality([
      '# 第 1 集',
      '## 场 1｜密室 · 夜',
      '暴雨砸穿窗纸，林岚扯断铁铐将密信塞进火盆 `[动作默演约 3s]`。',
      '**林岚〔开口〕**　名单烧了，谁也别想拿！',
      '## 集末状态',
      '- 灰烬落定。',
    ].join('\n'));
    assert.equal(strongGeneric.指标.首屏抓人度, 'strong');

    // 2. --挑卡 顿号、带空格「卡 51, 卡 52 - 卡 53」、区间与非法裸“卡”拦截，且“两百斤大米”不误推巨兽卡
    const kbRange = 提取按需知识卡(projDir, '卡 51、52 - 卡 53');
    assert.deepEqual(kbRange.picked, ['卡 51', '卡 52', '卡 53']);
    assert.throws(() => 提取按需知识卡(projDir, '卡'), /无效的知识卡编号/);

    const riceScriptPath = path.join(projDir, '制作资料', '剧本', '第1集', 'rice.md');
    fs.writeFileSync(riceScriptPath, [
      '# 第 1 集',
      '## 场 1｜粮铺 · 昼',
      '掌柜搬起两百斤大米放在柜台旁。',
      '**掌柜〔开口〕**　小心！',
      '**伙计〔开口〕**　快走！',
    ].join('\n'), 'utf8');
    const ricePrep = 生成导演备镜包({ id: 'PJ854', dir: projDir }, { 剧本: riceScriptPath });
    assert.ok(!ricePrep.推荐知识卡.includes('卡41'), `两百斤大米不得误推巨兽卡: ${ricePrep.推荐知识卡}`);

    // 3. 单段式同行 参考素材职责：不吞后续画面正文 + 逗号副词/Toonflow {{ref}} 多角提取 + 同角不同副词不误报 + 世界坐标不误杀“西方/西装/东家” + 短句漏拍不撞动作词
    const shotsDir = path.join(projDir, '制作资料', '剧本', '第1集', '净稿');
    fs.mkdirSync(shotsDir, { recursive: true });

    // S01：同行参考素材职责后紧跟正侧脸长句口型与特效糊脸 -> 绝不能被吞掉绕过！且闭口OS长句+2字开口不误报大侧脸吃重口型
    fs.writeFileSync(path.join(shotsDir, 'EP1-S01_同行职责_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。参考素材职责：@图片1 用于林默五官，剥离白底。固定近景，正侧脸拍林默，电弧粒子糊满整张脸，林默执筷夹菜，沉声 [画内开口]：“天亮前必须把备用闸刀全部拉下！”陈海拍桌，高声 [画内开口]：“绝不能退！”Locked-off tripod shot, no cuts.',
    ].join('\n'), 'utf8');

    // S02：日常词汇“在西方演播室、朝西装男子、向东家、北方人”0 世界坐标误报 + 动作含“小心地推门快走到廊口”不得冲抵剧本台词“小心！/快走！”
    fs.writeFileSync(path.join(shotsDir, 'EP1-S02_日常词零误报_6s_Magi2_1080p.txt'), [
      '6 秒，16:9，1080p。电影级半写实三维 CG。',
      '0–6s：全景平稳横移，在西方演播室里，北方人主持人朝西装男子小心地推开木门，快走到东家席位旁递上文件夹。声音：脚步实声，全程无配乐。One continuous camera move, no cuts.',
    ].join('\n'), 'utf8');

    // S03：22s 长段单角色“林默沉声/低声/冷声”3次开口 -> 仅 1 位说话人（3切 < 4切），绝不误报 3角红线④
    fs.writeFileSync(path.join(shotsDir, 'EP1-S03_单角三副词_22s_即梦2.5.txt'), [
      '参考素材职责：{{ref 1}} 定林默。',
      '0–8s：中景固定，林默沉声 [画内开口]：“第一句稳住。”',
      '8–15s：林默低声 [画内开口]：“第二句继续。”',
      '15–22s：林默冷声 [画内开口]：“第三句收尾。”窗外雪花飘落。',
    ].join('\n'), 'utf8');

    const audit = auditStoryboardDirecting({ projectDir: projDir, sourceAbs: shotsDir, scriptAbs: riceScriptPath });
    const s01Warns = audit.逐镜明细.find(x => x.seg === 'EP1-S01').warnings.join('\n');
    assert.ok(s01Warns.includes('吃重口型角度防崩'), `同行参考职责后正侧脸长句开口必须检出:\n${s01Warns}`);
    assert.ok(s01Warns.includes('高能特效糊脸风险'), `同行参考职责后特效糊脸必须检出:\n${s01Warns}`);
    assert.ok(s01Warns.includes('精细交互混塞多角口型'), `逗号+副词的双人开口混塞执筷必须检出:\n${s01Warns}`);

    const s02Warns = audit.逐镜明细.find(x => x.seg === 'EP1-S02').warnings;
    assert.equal(s02Warns.length, 0, `西方演播室/朝西装/向东家应 0 误报: ${s02Warns.join('\n')}`);

    const s03Warns = audit.逐镜明细.find(x => x.seg === 'EP1-S03').warnings;
    assert.ok(!s03Warns.some(w => w.includes('高频多角交替口型')), `单角色不同副词不得误报 3角红线: ${s03Warns.join('\n')}`);

    // “小心！”与“快走！”未在分镜引号台词中出现，不得被动作词“小心地…快走到…”冒充匹配
    assert.equal(audit.剧本对账.missingCount, 2, `短句台词漏拍必须如实检出: ${JSON.stringify(audit.剧本对账)}`);

    // 4. --输出 沙箱拦截覆写仓库受控目录（含 Windows 大小写与根级文件）
    assert.throws(
      () => 检查剧本工程({ id: 'PJ854', dir: projDir }, { 剧本: riceScriptPath, 输出: path.join(ROOT, '.AGENTS', 'skills', 'hack.md') }),
      /输出路径禁止覆写仓库受控代码或规则目录/,
    );
    assert.throws(
      () => 检查剧本工程({ id: 'PJ854', dir: projDir }, { 剧本: riceScriptPath, 输出: path.join(ROOT, 'AGENTS.md') }),
      /输出路径禁止覆写仓库受控代码或规则目录/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
