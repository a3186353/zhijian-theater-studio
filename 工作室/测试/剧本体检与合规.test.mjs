import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  scanAbstractMoralCensorship,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from '../源码/合规刻度2026.mjs';
import { parseScreenplayMarkdown } from '../源码/剧本解析.mjs';
import { auditScreenplayQuality, 检查剧本工程 } from '../源码/剧本体检.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 回填剧本Patch } from '../源码/盲审打包与回填.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = path.join(ROOT, '工作室', '入口', '工作室.mjs');

test('合规刻度2026：仅拦极简真违法文本底线与平台易拒视觉词提醒，支持否定豁免与反自我阉割扫描', () => {
  assert.ok(scanAbstractMoralCensorship('本规则严禁性感和低俗擦边内容').length >= 1);
  assert.equal(scanAbstractMoralCensorship('保护角色机能曲线、成年近距呼吸与异兽非红体液').length, 0);

  // 真违法底线拦截，不误杀正常武打、主流题材、修仙或反派台词
  assert.ok(scanConcreteTextDeadlines('这段出现嫖娼交易').length > 0);
  assert.equal(scanConcreteTextDeadlines('都市重生霸总逆袭甜宠修仙科幻，反派冷笑使出下三路扫堂腿').length, 0);
  assert.equal(scanConcreteTextDeadlines('本片严禁嫖娼或未成年人色情描写').length, 0);

  // 平台易拒视觉词支持否定语境免疫
  assert.ok(scanConcreteVisualDeadlines('画面呈现鲜红人血喷溅与开膛破肚').length >= 2);
  assert.equal(scanConcreteVisualDeadlines('禁止鲜红人血，仅见荧光蓝异兽体液迸溅与雪浪爆裂').length, 0);
});

test('剧本解析与剧本体检：兼容 5A/5B 拆场、非全角括号、自然句换气，精准拦工程词/泄密/弹幕入侵/爆窗', () => {
  const dirtyScript = [
    '# 第 3 集《寒夜破局》',
    '## 场 1A｜地堡门口 · 夜',
    '镜头推近 35mm，OpenFilm 叠字幕，看来比想象中更危险，他眼神闪过一丝寒光。',
    '**林渊〔开口〕**　老子靠系统面板百倍返还才拿到这箱矿石的！',
    '**直播间观众〔画外〕**　卧槽真牛逼！',
    '**苏璃(开口)**　别废话，赶紧把阀门拧死，后面追兵三秒内就冲过来了，再不关门我们全都得死在冰窖里！',
    '',
    '> **后期公播弹幕层**：',
    '> - 有声：`路人甲`「原来他真的有百倍返还系统面板！」',
  ].join('\n');

  const syncPolicy = {
    blindReviewRedactions: {
      privateSystemLeakTerms: ['百倍返还', '系统面板'],
      rawSensitiveOriginTerms: ['原始禁词'],
    },
  };
  const parsed = parseScreenplayMarkdown(dirtyScript);
  assert.equal(parsed.scenes.length, 1);
  assert.ok(String(parsed.scenes[0].header || parsed.scenes[0].title || '').includes('1A') || String(parsed.scenes[0].index) === '1');

  const audit = auditScreenplayQuality(dirtyScript, { targetDurationSec: 12, syncPolicy });
  assert.equal(audit.状态, 'blocked');
  assert.ok(audit.错误.some(e => e.includes('工程参数越界P0')), audit.错误.join('\n'));
  assert.ok(audit.错误.some(e => e.includes('私域底牌泄密P0')), audit.错误.join('\n'));
  assert.ok(audit.错误.some(e => e.includes('弹幕混入正场P0')), audit.错误.join('\n'));
  assert.ok(audit.警告.some(w => w.includes('AI书面腔') || w.includes('心理套话')), audit.警告.join('\n'));

  // 干净快节奏分场稿 0 阻断通过
  const cleanScript = [
    '# 第 3 集《寒夜破局》',
    '## 场 1｜地堡门口 · 夜',
    '冰碴砸在防爆门上，林渊反手别断门闩，靴底猛蹬雪堆侧翻入舱。',
    '**林渊〔开口〕**　阀门冻死了，拿撬棍。',
    '**苏璃〔开口〕**　接着！',
    '**林渊〔闭口 OS〕**　百倍返还还有三秒冷却，必须先撑过这一撞。',
    '',
    '## 场 2｜补给舱 · 夜',
    '铁门轰然凹陷，红灯骤亮，暗门后露出半截陌生金属铭牌。',
    '**苏璃〔无线电〕**　等等，这编号不是我们的！',
  ].join('\n');

  const cleanAudit = auditScreenplayQuality(cleanScript, { targetDurationSec: 18, syncPolicy });
  assert.equal(cleanAudit.状态, 'passed', JSON.stringify(cleanAudit, null, 2));
  assert.equal(cleanAudit.错误.length, 0);
});

test('剧本回填保密防误伤：删冗余闭口 OS 并同步润色普通开口台词不误判闭口改开口泄密', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'script-sec-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const initRes = 初始化(tmp, { 项目: 'PJSEC1', 名称: '保密回归测试剧' });
  const scriptRel = '制作资料/剧本/EP01.md';
  const scriptAbs = path.join(initRes.项目目录, scriptRel);
  fs.mkdirSync(path.dirname(scriptAbs), { recursive: true });
  fs.writeFileSync(scriptAbs, [
    '# 第 1 集《破冰》',
    '## 场 1｜雪坡 · 夜',
    '**林渊〔闭口 OS〕**　先稳住呼吸。',
    '**林渊〔开口〕**　把火折子递给我。',
  ].join('\n') + '\n', 'utf8');

  const replyRel = '生产过程/制作准备/回执.md';
  const replyAbs = path.join(initRes.项目目录, replyRel);
  fs.mkdirSync(path.dirname(replyAbs), { recursive: true });
  fs.writeFileSync(replyAbs, [
    '<<<SCRIPT_PATCH mode="scene" scene="场 1">>>',
    '## 场 1｜雪坡 · 夜',
    '林渊吐出一口白气，压低身形。',
    '**林渊〔开口〕**　火折子扔过来！',
    '<<<END_SCRIPT_PATCH>>>',
  ].join('\n'), 'utf8');

  const res = 运行项目(tmp, 'PJSEC1', false, ctx => 回填剧本Patch(ctx, { 剧本: scriptRel, 回执: replyRel }));
  assert.ok(['applied', 'checked', 'passed'].includes(res.状态), JSON.stringify(res));
  const updated = fs.readFileSync(scriptAbs, 'utf8');
  assert.ok(updated.includes('火折子扔过来！'));
  assert.ok(!updated.includes('先稳住呼吸'));
});


test('质检 剧本工程：阻断慢热注水与受控目录覆写，高留存脱水稿 0 误报通过并验证 CLI 入口', (t) => {
  const badScript = [
    '# 第 1 集《注水坏稿》',
    '## 场 1｜基地会议室 · 夜',
    '数名官员围坐在长桌旁，35mm 镜头缓缓推近，眼神中闪过一丝凝重，喉结滚动。',
    '**周部[开口]**　看来这次新规则比我们想象中更复杂，每公斤配额必须精打细算。',
    '**周部〔开口〕**　看来局面比大家想象的更严峻，不得不说我们必须立刻开会讨论全部细节条款并制定周密预案！',
    '**周部〔开口〕**　毫无疑问这是唯一的办法。',
    '专家推了推眼镜，喉结滚动，嘴角勾起一抹弧度。',
    '**专家〔开口〕**　专家推了推眼镜，嘴角勾起一抹弧度！竟然如此严苛！',
    '**系统提示〔画外〕**　建议宿主立刻撤退，你不是它的对手，当前剩余积分九百一十点。',
    '**林默〔闭口 OS〕**　当前剩余积分九百一十点，建议立刻撤退。',
    '林默喉结滚动，再次喉结滚动，后期叠 ov_live_hud。',
  ].join('\n');

  const badRep = auditScreenplayQuality(badScript);
  assert.equal(badRep.状态, 'blocked');
  assert.equal('首屏抓人度' in badRep.指标, false);
  assert.equal('台词脱水率' in badRep.指标, false);
  assert.ok(badRep.指标.说话最低净窗秒 > 0);
  assert.ok(badRep.错误.some(e => e.includes('工程参数越界P0')));
  for (const warnKw of ['首屏坐桌开会', '台词标签格式建议', 'AI书面翻译腔', '不可拍心理套话', '单句超气口上限', '画面动作复述嘴替', '系统台词同义复读', '微动作套话复读', '缺集末状态结余']) {
    assert.ok(badRep.警告.some(w => w.includes(warnKw)), `应检出 P1「${warnKw}」`);
  }

  const goodScript = [
    '# 第 1 集《寒林暗雷》',
    '## 场 1｜冻林火堆旁 ↔ 地下指挥室 · 夜',
    '> **戏眼**：积分仅够一次配额；洞外黑影逼近，林默咬果尚不知情。',
    '洞外风雪草丛里黑影悄然伏低逼近，35mm 高射机炮残骸覆满薄冰 `[动作默演约 3s]`；洞内林默一口咬下泛着微光的淬体果，骨节清脆爆响。',
    '**系统提示〔画外〕**　体质加三，当前积分一千二百一十。',
    '林默抹净嘴角果渍拎起兽肉。',
    '**林默〔闭口 OS〕**　热武器全废……先换一把趁手冷兵器！',
    '指挥室主屏旁，周部把批示按在联络员肩头，目光锁死九百一十积分标牌。',
    '**周部〔开口〕**　配额只有两斤，一分钟内听他选！',
    '枯枝脆断从身后黑暗炸响 `[动作默演约 2s]`，林默目光钉死洞外幽绿竖瞳。',
    '> **后期公播弹幕层**：',
    '> - 有声：`观众甲`「哥快选兵器！」',
    '## 集末状态、数值与道具结余',
    '- 定妆 01 冬装，积分 1,210，洞外幽绿竖瞳逼近。',
  ].join('\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-script-audit-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const projDir = path.join(tmpDir, '项目', 'PJ852');
  const scriptRel = '制作资料/剧本/EP01_好稿.md';
  fs.mkdirSync(path.dirname(path.join(projDir, scriptRel)), { recursive: true });
  fs.writeFileSync(path.join(projDir, scriptRel), goodScript, 'utf8');

  const goodRep = 检查剧本工程({ id: 'PJ852', dir: projDir }, { 剧本: scriptRel, 输出: '生产过程/盲审包/EP01_剧本体检.md' });
  assert.equal(goodRep.状态, 'passed', JSON.stringify(goodRep));
  assert.equal(goodRep.错误.length, 0);
  assert.equal(goodRep.警告.length, 0);
  assert.equal(goodRep.指标.有声弹幕句数, 1);
  assert.ok(fs.existsSync(path.join(projDir, goodRep.报告文件)));

  // --输出 沙箱拦截覆写仓库受控目录（含 Windows 大小写）
  assert.throws(
    () => 检查剧本工程({ id: 'PJ852', dir: projDir }, { 剧本: scriptRel, 输出: path.join(ROOT, '.AGENTS', 'skills', 'hack.md') }),
    /输出路径禁止覆写仓库受控代码或规则目录/,
  );
  assert.throws(
    () => 检查剧本工程({ id: 'PJ852', dir: projDir }, { 剧本: scriptRel, 输出: path.join(ROOT, 'AGENTS.md') }),
    /输出路径禁止覆写仓库受控代码或规则目录/,
  );

  const helpOut = execFileSync(process.execPath, [CLI, '--帮助'], { encoding: 'utf8', cwd: ROOT });
  assert.ok(helpOut.includes('质检 剧本工程'));
});

test('质检 剧本工程：交接缺项进入 CLI 与报告，保持旧稿可过和原稿不变', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-script-handoff-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const { 项目目录 } = 初始化(root, { 项目:'PJ970', 名称:'试验' });
  const draft = '# 晚渡\n> 目标时长：60–90 秒\n## 场 1｜渡口 ·\n她移掌。\n## 集末状态\n- 道具去向：待补';
  fs.writeFileSync(path.join(项目目录, '稿.md'), draft);
  const output = execFileSync(process.execPath, [CLI, '质检', '剧本工程', '--项目', 'PJ970', '--剧本', '稿.md',
    '--目标时长', '95', '--输出', '报告.md'], { encoding:'utf8', cwd:root, env:{ ...process.env, STUDIO_ROOT:root, NODE_NO_WARNINGS:'1' } });
  const { 结果 } = JSON.parse(output);
  assert.equal(结果.状态, 'passed');
  const report = fs.readFileSync(path.join(项目目录, 结果.报告文件), 'utf8');
  for (const topic of ['剧本题头', '场头待补', '集末明细']) {
    assert.ok(结果.警告.some(w => w.includes(topic)));
    assert.ok(report.includes(topic));
  }
  assert.equal(fs.readFileSync(path.join(项目目录, '稿.md'), 'utf8'), draft);
});

test('弹幕体检与独狼主角 OS 阈值：加粗/混合/自由格式弹幕零重报泄密拦截，soloProtagonistSpeakers 放行高比例 OS', () => {
  const syncPolicy = {
    hasPublicLivestreamShell: true,
    soloProtagonistSpeakers: ['田啸'],
    blindReviewRedactions: {
      privateSystemLeakTerms: ['温馨提示系统', '系统积分'],
      rawSensitiveOriginTerms: ['东瀛'],
    },
  };

  const dmScript = [
    '# 第 6 集《弹幕体检回归》',
    '## 场 1｜异星雪林 · 夜',
    '田啸扑倒滚进树根缝隙。',
    '**田啸〔开口〕**　稳住呼吸。',
    '> **后期公播弹幕层**：',
    '> - **有声**：[龙国] 老王「这人肯定有温馨提示系统！」',
    '> - **无声**：[海东区] 网友「东瀛必胜」',
    '## 后期公播弹幕层',
    '- **有声**：[龙国] 小李「他的系统积分肯定破万了」',
    '- [龙国] 小张「东瀛人又破防了」',
    '自由格式未分类弹幕：东瀛人慌了',
    '## 集末状态',
    '- 完。',
  ].join('\n');

  const dmAudit = auditScreenplayQuality(dmScript, { syncPolicy });
  assert.equal(dmAudit.错误.length, 5, dmAudit.错误.join('\n'));
  assert.equal(dmAudit.错误.filter(e => e.includes('L7')).length, 1);

  const soloLines = [
    '# 第 6 集《独狼荒野回归》',
    '## 场 1｜雪林 · 夜',
    '暴雪砸落，田啸反手卡住木栓。',
    '**田啸〔开口〕**　别动。',
    '他压低肩膀贴近树干。',
    '**田啸〔开口〕**　过来。',
  ];
  for (let i = 1; i <= 8; i++) {
    soloLines.push(`田啸顺手拨开积雪标记第 ${i} 处脚印。`);
    soloLines.push(`**田啸〔闭口 OS〕**　第 ${i} 处绕左走。`);
  }
  soloLines.push('## 集末状态', '- 夜幕降临，巨兽逼近。');
  const soloScript = soloLines.join('\n');

  assert.ok(auditScreenplayQuality(soloScript, { syncPolicy: {} }).警告.some(w => w.includes('[高比例报幕OS预警]')));
  assert.ok(!auditScreenplayQuality(soloScript, { syncPolicy }).警告.some(w => w.includes('[高比例报幕OS预警]')));
});
