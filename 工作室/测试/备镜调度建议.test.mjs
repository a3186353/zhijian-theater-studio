import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { 生成导演备镜包, parseScriptForDirector } from '../源码/导演备镜.mjs';
import { recommendScreenwriterCard } from '../源码/编剧备稿.mjs';

function scene(...lines) {
  return parseScriptForDirector(['# 第 1 集', '## 场 1｜候车室', ...lines].join('\n')).scenes[0];
}

test('调度区分独白、真实对话、私域心声与动作，提起打斗不改变拍法', () => {
  const quiet = scene('窗台放着《巷口拼刀》。本场不拍搏杀。',
    '**阿池〔开口〕**　他说枪尖刺入护盾？', '**阿池〔开口〕**　不信你看牌匾上签字的人。');
  assert.deepEqual(quiet.hardSplitPoints, []);
  assert.equal(quiet.suggestedTrack, 'A 轨（快爽稳态）');
  assert.deepEqual(quiet.directIo, []);
  assert.doesNotMatch(quiet.longShotFit.join(''), /正反打/u);
  assert.doesNotMatch(quiet.stagingAdvice.join(''), /受力|刚体/u);
  const duet = scene('**阿池〔开口〕**　要走吗？', '**小兰〔开口〕**　再等等。');
  assert.match(duet.longShotFit.join(''), /正反打/u);
  assert.match(duet.stagingAdvice.join(''), /听者/u);
  const inner = scene('**阿池〔闭口 OS〕**　她没带车票。');
  assert.match(inner.stagingAdvice.join(''), /知情/u);
  assert.doesNotMatch(inner.stagingAdvice.join(''), /听者/u);
});

test('武器接触按场提示，文武同场兼顾听者，真正的多人开口和精细操作仍须拆分', () => {
  const action = '刀刃劈断护盾，他退半步借力反击。';
  const duo = ['**叶师傅〔开口〕**　收手。', '**小兰〔开口〕**　别追。'];
  const fight = scene(action, ...duo);
  assert.equal(fight.redlines.length, 0);
  assert.deepEqual(fight.hardSplitPoints, []);
  assert.match(fight.stagingAdvice.join(''), /听者/u);
  assert.match(fight.stagingAdvice.join(''), /受力/u);
  assert.match(fight.stagingAdvice.join(''), /刚体接触.*3–5s.*双锁/u);
  const crowd = scene(action, ...duo, '**阿池〔开口〕**　先顾眼前。', '阿池签字。');
  assert.equal(crowd.hardSplitPoints.length, 2);
  assert.match(crowd.hardSplitPoints.join(''), /手部/u);
  assert.match(crowd.hardSplitPoints.join(''), /3角开口/u);
  const plaque = scene('镜头对准门口的牌匾。');
  assert.equal(plaque.hardSplitPoints.length, 1);
  assert.match(plaque.directIo.join(''), /牌匾/u);
});

test('备镜包对照本场默演行号，保留两段不同用时，生成与全场估时分开', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'director-staging-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '剧本.md'), [
    '# 第 1 集', '## 场 1｜书房', '他合上日记。[动作默演约 2s]',
    '## 场 2｜廊下', '有人挥拳，他靠墙闪避。[动作默演约 1.5s]',
  ].join('\n'));
  const { 备镜包正文: md, 场次拆解: plans } = 生成导演备镜包({ dir, id: 'PJ860' }, { 剧本: '剧本.md' });
  assert.equal(plans.length, 2);
  assert.match(md, /剧本L3（约 2s）[\s\S]*剧本L5（约 1.5s）/u);
  assert.match(md, /整场估时/u);
  assert.doesNotMatch(md, /四镜循环|每 .*切补/u);
  assert.notDeepEqual(plans[0].调度建议, plans[1].调度建议);
  for (const plan of plans) assert.ok(md.includes(plan.调度建议.join('')));
});

test('嘴角微抽和眼神发直进入表演提示，罗盘与浮卡不再漏掉片内 UI', () => {
  for (const cue of ['嘴角抽了一下', '嘴角微抽', '唇角轻轻颤了颤', '眼神发直', '目光一下发直', '他侧头憋笑']) {
    assert.equal(scene(cue + '。').hasYanYiWindow, true, cue);
  }
  assert.equal(scene('**小兰〔开口〕**　你眼神发直了？', '他没有憋笑。').hasYanYiWindow, false);
  const cards = scene('鉴别卡隐去，结算面板亮起。');
  assert.doesNotMatch(cards.redlines.join(''), /4–7s|全屏|稳镜/u);
  assert.match(cards.longShotFit.join(''), /视线.*追踪目标.*退净/u);
  for (const cue of ['罗盘', '浮卡', '危险感知', '导航箭头']) {
    const item = scene(cue + '从余光里出现。');
    assert.match(item.directIo.join(''), /片内 UI/u, cue);
    assert.match(item.longShotFit.join(''), /前景与纵深.*退净/u);
    assert.deepEqual(item.hardSplitPoints, []);
  }
});

test('牌匾和叙事界面同场分别处理，跨场直推只推荐给实景大屏', () => {
  const sign=scene('门口的实体牌匾露出大字。');
  assert.match(sign.redlines.join(''), /实体牌匾.*稳机/u);
  assert.doesNotMatch(sign.longShotFit.join(''), /追踪目标/u);
  assert.doesNotMatch(sign.directIo.join(''), /片内 UI/u);
  const both=scene('门口有牌匾，片内叙事界面随视线标记出口。');
  assert.match(both.redlines.join(''), /实体牌匾.*稳机/u);
  assert.match(both.longShotFit.join(''), /Diegetic UI.*视线.*退净/u);
  const cut=parseScriptForDirector('# 第 1 集\n## 场 1｜站台 × 会场\n站台大屏正在转播会场。').scenes[0];
  assert.match(cut.longShotFit.join(''), /实景大屏.*向屏直推/u);
});

test('伏击、扑杀与弓箭要有受力提示，大屏文字或转播不算现场打斗', () => {
  for (const cue of ['伏击', '扑杀', '搭弓射箭', '搭箭上弦', '弓手松弦', '林间一箭离弦']) {
    const action = scene('猎手' + cue + '。');
    assert.match(action.stagingAdvice.join(''), /受力/u, cue);
    assert.ok(action.recommendedCards.includes('卡40'));
    assert.match(action.stagingAdvice.join(''), /晚进早出.*1–2.*生死主峰/u);
    assert.deepEqual(action.hardSplitPoints, []);
  }
  for (const cue of ['背景大屏上，画面里扑杀不断。', '大屏字幕，搭弓射箭。', '背景大屏滚动播出选手与猎豹搏杀的画面。', '大屏文字：伏击、扑杀、搭弓射箭。', '背景屏回放枪尖刺入护盾。', '墙上挂着《伏击》。本场不拍扑杀。', '**小兰〔开口〕**　他们在搭弓射箭。']) {
    const quiet = scene(cue);
    assert.doesNotMatch(quiet.stagingAdvice.join(''), /受力|刚体/u, cue);
    assert.ok(!quiet.recommendedCards.includes('卡40'), cue);
    assert.match(quiet.suggestedTrack, /A 轨/u);
  }
  assert.match(scene('大屏写着伏击，猎手搭弓射箭。').stagingAdvice.join(''), /受力/u);
  assert.match(scene('大屏前两人拼刀。').stagingAdvice.join(''), /受力/u);
  assert.match(scene('猎手挥拳击碎身后的大屏。').stagingAdvice.join(''), /受力/u);
});

test('跨场转场、B轨电影感光影、打斗环境反馈与特效两给一不挡按场自动提示', () => {
  const multi = parseScriptForDirector([
    '# 第 1 集',
    '## 场 1｜书房 · 夜',
    '他合上日记。',
    '## 场 2｜林道 · 晨',
    '他踏进薄雾。',
    '## 场 3｜林道 · 晨',
    '他继续前行。',
  ].join('\n')).scenes;
  assert.doesNotMatch(multi[0].stagingAdvice.join(''), /跨场转场/u);
  assert.match(multi[1].stagingAdvice.join(''), /跨场转场/u);
  assert.doesNotMatch(multi[2].stagingAdvice.join(''), /跨场转场/u);

  const bTrack = scene('两人迎来生死对决。');
  assert.match(bTrack.stagingAdvice.join(''), /电影感光影与纵深/u);
  const quiet = scene('他喝了一口温水。');
  assert.doesNotMatch(quiet.stagingAdvice.join(''), /电影感光影与纵深/u);

  const fight = scene('猎手伏击。');
  assert.match(fight.stagingAdvice.join(''), /防过家家.*环境反馈/u);
  const broadcast = scene('大屏文字：伏击');
  assert.doesNotMatch(broadcast.stagingAdvice.join(''), /防过家家/u);

  const vfx = scene('冰青扫光掠过树干。');
  assert.match(vfx.stagingAdvice.join(''), /特效两给一不挡/u);
  assert.match(vfx.directIo.join(''), /片内原生特效直出/u);
  for (const line of ['**小兰〔开口〕**　刚才有扫光？','本场不拍能量波纹。','没有扫光。','背景屏回放闪电。','她翻开《星环》。']) {
    const quiet = scene(line);
    assert.doesNotMatch(quiet.stagingAdvice.join(''), /特效两给一不挡/u, line);
    assert.doesNotMatch(quiet.directIo.join(''), /特效/u, line);
  }
  assert.match(scene('本场不拍能量波纹，闪电照亮树干。').directIo.join(''), /特效/u);
  assert.match(scene('他没有躲过闪电。').directIo.join(''), /特效/u);
});

test('旧场头按地点识别转场，三册同时命中只细查特效与光影，转场仍给提示', () => {
  const tips = parseScriptForDirector([
    '# 第 1 集', '## 场 1 书房', '他推开窗。', '## 场 2 林道', '他踏进林道。',
    '## 第 3 场｜林道', '他回头。', '### 场 4A 山门', '生死对决，闪电划过。',
    '## 场 5｜城墙', '星环升起。', '## 场 6', '他停下。',
  ].join('\n')).scenes.map(s => s.stagingAdvice.join(''));
  assert.doesNotMatch(tips[0], /跨场转场/u);
  assert.match(tips[1], /细查 04/u);
  assert.doesNotMatch(tips[2], /跨场转场/u);
  assert.deepEqual(tips[3].match(/细查 \d+/gu), ['细查 07','细查 01']);
  assert.match(tips[3], /跨场转场.*声.*动作/u);
  assert.deepEqual(tips[4].match(/细查 \d+/gu), ['细查 07','细查 04']);
  assert.doesNotMatch(tips[5], /跨场转场/u);
});

test('编剧荐卡与导演备镜消除单字截胡、UI词表分裂、模板误推与否定误判', t => {
  // 编剧自动荐卡：非首章不因“夜/扑/刀”截胡
  assert.equal(recommendScreenwriterCard('夜里，妹妹把半碗饭推给父亲。', { minCh: 3 })?.id, '32');
  assert.equal(recommendScreenwriterCard('他收好刀，扑去接住落下的杯子。', { minCh: 3 }), null);
  assert.equal(recommendScreenwriterCard('巨兽扑杀而来，猎手借力拆招。', { minCh: 3 })?.id, '43');
  assert.equal(recommendScreenwriterCard('平凡的午后。', { minCh: 1 })?.id, '51');

  // 导演备镜：鉴定卡统一归入片内 UI
  const idCard = scene('鉴定卡，从眼前退净。');
  assert.match(idCard.directIo.join(''), /片内 UI/u);
  assert.match(idCard.longShotFit.join(''), /Diegetic UI.*退净/u);

  // 同类 UI 异名刷新不误报多张；显式第二张才拆读
  const sameClass = scene('鉴定卡亮起，识别框随之亮起。');
  assert.equal(sameClass.redlines.length, 0);
  const twoCards = scene('鉴定卡亮起。随后又出现一张鉴定卡。');
  assert.match(twoCards.redlines.join(''), /多张带字 UI/u);

  // 手部拆短与片内 UI 同场时保留先后提示
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'director-ui-overlap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '剧本.md'), '# 第 1 集\n## 场 1｜柜台\n她在识别框边签字。');
  const { 备镜包正文: md, 场次拆解: plans } = 生成导演备镜包({ dir, id: 'PJ861' }, { 剧本: '剧本.md' });
  assert.match(plans[0].调度建议.join(''), /先定先读框还是先看手/u);
  assert.match(md, /精细小道具.*同场含片内 UI：先定读框与手部\/对话先后/u);

  // 模板占位词“承接上场结果”不误推卡 61；否定“包扎”不误推卡 50
  const templateEye = parseScriptForDirector('# 第 2 集\n## 场 1｜屋内\n> **戏眼**：承接上场结果｜她开门。').scenes[0];
  assert.ok(!templateEye.recommendedCards.includes('卡61'));
  assert.ok(!scene('他没有包扎。').recommendedCards.includes('卡50'));
  assert.ok(!scene('她没有替队友包扎。').recommendedCards.includes('卡50'));
  assert.ok(scene('她替队友包扎。').recommendedCards.includes('卡50'));

  // 群声直出：过滤屏息、禁令台词与否定语境，保留真实群戏发声
  for (const silentCrowd of ['群众屏息。', '人群不再欢呼。', '屋里没人鼓掌。', '**教练〔开口〕**　谁也不许欢呼。']) {
    assert.doesNotMatch(scene(silentCrowd).directIo.join(''), /群众中文欢呼/u, silentCrowd);
  }
  assert.match(scene('人群哗然议论，全场鼓掌欢呼。').directIo.join(''), /群众中文欢呼/u);
});
