import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { 生成导演备镜包, parseScriptForDirector } from '../源码/导演备镜.mjs';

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
