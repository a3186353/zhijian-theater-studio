import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendRoughPass, roughPass } from '../源码/声画试排.mjs';
import { inspectDraft } from '../入口/专项预检.mjs';
import { auditDirectorSheet } from '../源码/导演表核验.mjs';
import { reconcileScriptWithStoryboard, auditSequenceDirecting, auditStoryboardDirecting } from '../源码/导演体检.mjs';

const script = '## 场 1｜码头\n**柳舟〔开口〕**　这是她留下的。\n船工看清针脚，收回右手。[动作默演约 2s]';
const say = { seg: 'S01', duration: 4, prompt: '画外柳舟 [画内开口]：“这是她留下的。”' };
const beat = { line: 3, afterLine: 2, cues: ['望向票角', '手停在半空'] };
const look = { seg: 'S02', duration: 3, prompt: '船工望向票角，手停在半空。', directing: { scriptBeats: [beat] } };
const audit = (...shots) => reconcileScriptWithStoryboard(script, shots);
const fight = '## 场 1｜雨廊\n滑开半步，木棍落空，借势转身，压住手腕。[动作默演 3 秒]';
const setup = { seg: 'S01', duration: 4, prompt: '滑开半步，木棍落空。', directing: { scriptBeats: [{ line: 2, step: 1, cues: ['滑开', '落空'] }] } };
const answer = { seg: 'S02', duration: 3, prompt: '借势转身，压住手腕。', rawData: { directing: { scriptBeats: [{ line: 2, step: 2, cues: ['转身', '手腕'] }] } } };

test('试排沿原镜序选段，折叠镜不入选、不能跨越，隔镜即使引用实尾也不连', () => {
  const shots = [
    { ...say, directing: { risk: '看清票角' } },
    { ...look, collapsed: true, directing: { risk: '已拍' } },
    { ...say, seg: 'S03', refs: [{from:'S01'}], directing: { risk: '手势' } },
    { ...say, seg: 'S04' },
  ];
  const expected = [{from:'S01',to:'S01',reason:'看清票角'}, {from:'S03',to:'S04',reason:'手势'}];
  assert.deepEqual(auditStoryboardDirecting({preloadedItems:shots}).高危试排建议, expected);
  assert.deepEqual(recommendRoughPass(shots, {contacts:[{seg:'S02',line:3}]}), expected);
  assert.deepEqual(recommendRoughPass(shots,null,{partial:true})[1], {...expected[1],to:'S03'});
  assert.throws(()=>roughPass(shots,[{from:'S01',to:'S03'}]),/折叠/);
  assert.deepEqual(roughPass(shots,expected).map(r=>r.shots.length),[1,2]);
});

test('文戏允许同义改写，台词齐全仍可发现默演没定位或反应抢在触发台词之前', () => {
  const good = audit(say, look);
  assert.equal(good.coveragePct, 100);
  assert.deepEqual(good.actionReview.markedLines, [3]);
  assert.deepEqual(good.actionReview.warnings, []);
  const deleted = audit(say);
  assert.equal(deleted.coveragePct, 100);
  assert.deepEqual(deleted.actionReview.unlocatedLines, [3]);
  assert.match(recommendRoughPass([say],deleted.actionReview)[0].reason,/L3 默演未定位/);
  assert.deepEqual(recommendRoughPass([say,look],good.actionReview),[]);
  const crowd=Array.from({length:15},(_,i)=>({seg:'A'+i,hud:i%4?[]:['字']}));
  const picks=recommendRoughPass([...crowd,look,say],audit(look,say).actionReview);
  assert.equal(picks.length,3);
  assert.match(picks.at(-1).reason,/L3.*早于/);
  assert.equal(picks.at(-1).to,'S01');
  assert.match(audit(look, say).actionReview.warnings.join(), /S02.*L3.*早于.*L2/u);
  assert.equal(audit(look).missingCount, 1);
  assert.match(audit(look).actionReview.warnings.join(), /未定位触发台词/u);
});

test('台词、参考职责、声音和禁写动作都不能充当可见表演，缺信息不报硬错误', () => {
  for (const prompt of ['她说：“望向票角，手停在半空。”', '【参考职责】@图片1 船工望向票角，手停在半空。\n【画面与声音】\n下雨。',
    '【声音】望向票角，手停在半空。', '【画外音】望向票角，手停在半空。', '[画内开口]：{望向票角，手停在半空。}', '禁止望向票角。手停在半空。']) {
    const result = audit(say, { ...look, prompt }).actionReview;
    assert.match(result.warnings.join(), /缺少画面词/u, prompt);
    assert.doesNotMatch(JSON.stringify(result), /船工|针脚|票角|柳舟/u);
  }
  assert.match(audit(say, { ...look, rawData: { sceneIndex: 2 } }).actionReview.warnings.join(), /场次不符/u);
  for (const scriptBeats of [{}, [null], [{ line: 99, cues: ['手'] }], [{ line: 3, cues: [1] }]]) {
    assert.match(audit(say, { ...look, directing: { scriptBeats } }).actionReview.warnings.join(), /标注待核/u);
  }
});

test('打斗允许同一回合连拍，分拍时对照实际画面顺序与相邻镜头，反例只提醒', () => {
  const check = items => inspectDraft({ 专项: '导演', script: fight, items });
  const good = check([setup, answer]);
  assert.deepEqual(good.指标.actionReview.warnings, []);
  assert.deepEqual(good.指标.actionReview.markedLines, [2]);
  const swapped = check([answer, setup]);
  assert.match(swapped.警告.join(), /分拍重复或倒序/u);
  assert.doesNotMatch(swapped.错误.join(), /节拍|默演/u);
  const wrong = check([{ ...setup, prompt: '木棍落空才滑开半步。' }]);
  assert.match(wrong.警告.join(), /顺序或重复次数/u);
  const old = prompt => check([{ seg: 'S01', duration: 4, prompt }]).指标.actionReview;
  assert.deepEqual(old(setup.prompt + answer.prompt).candidateLines, [2]);
  assert.deepEqual(old(setup.prompt + answer.prompt).warnings, []);
  assert.match(old(answer.prompt + setup.prompt).warnings.join(), /默演顺序待核.*L2.*S01/u);
  assert.deepEqual(old('只听见大雨。').unlocatedLines, [2]);
});

test('分散在其他镜的环境词、单个前置词和重复描述不组成可靠的倒序证据', () => {
  const check = (...texts) => reconcileScriptWithStoryboard(fight, texts.map((prompt, i) => ({ seg: 'S'+i, prompt }))).actionReview;
  assert.deepEqual(check('压住手腕','借势转身','木棍落空','滑开半步').unlocatedLines, [2]);
  assert.deepEqual(check('压住手腕，滑开半步，木棍落空，借势转身。').warnings, []);
  assert.deepEqual(check('压住手腕，借势转身，木棍落空，滑开半步。', '压住手腕，借势转身。').warnings, []);
});

test('原稿要求眼神转折，净稿在对应段只拍背面才提醒；跨切点不能借用别人的目光', () => {
  const cue = '船工收回手，按住蓝票角。';
  const scan = (prompt, source = '眼底掠过迟疑。') => reconcileScriptWithStoryboard(
    '## 场 1｜码头\n' + cue + source + '[动作默演 2 秒]', [{ seg: 'S03', prompt }],
  ).actionReview.warnings.join();
  const back = '背向镜头，' + cue;
  const cut = '硬切演播室，主播侧脸，目光移向右边。';
  assert.match(scan(back + cut), /眼神转折待核.*L2.*S03/u);
  for (const prompt of [cue + cut, back + '随后转身露出侧脸。' + cut, '纯背面离开。硬切' + cue,
    '背向镜头收回手，硬切按住蓝票角。', '【参考职责】' + back + '\n【画面】河面空荡。']) {
    assert.doesNotMatch(scan(prompt), /眼神转折待核/u, prompt);
  }
  assert.doesNotMatch(scan(back + cut, '手指发抖。'), /眼神转折待核/u);
});

test('导演表显式接点同时看镜号、未完成到已完成、人物换边和有意省略', () => {
  const check = (next, change = '剧本L2 滑开半步，木棍落空。') => auditDirectorSheet({ script: fight, markdown: [
    '依据剧本 版本 1.0.0', '|段号|观众看谁|可见变化|交给下一镜|声源|', '|---|---|---|---|---|',
    '|S01|青年|' + change + '|' + next + '|雨声|', '|S02|老人|回头|停住|脚步|',
  ].join('\n') });
  const from = 'Exit(S01):他正要转身 → Entry(S02):';
  assert.match(check(from+'人已经倒地').warnings.join(), /接续待核/u);
  assert.doesNotMatch(check(from+'人已经倒地，过渡:钟声跳到翌日').warnings.join(), /接续待核/u);
  assert.match(check('Exit(S01):老人站在画左 → Entry(S02):老人站在画右').warnings.join(), /接续待核/u);
  assert.deepEqual(check(from+'他刚开始转身').metrics.silentLinesWithoutMark, []);
  assert.deepEqual(check(from+'他刚开始转身','抬手').metrics.silentLinesWithoutMark, [2]);
  assert.match(check('接视线','剧本L300 抬手').warnings.join(), /行号/u);
  assert.match(check('Exit(S01):低头 → Entry(S09):低头').errors.join(), /镜号/u);
});


test('短导演表需有剧本词序和同一动作编号两重证据，回忆及单纯编号不提示', () => {
  const check = change => auditDirectorSheet({
    script: '## 场 1｜公寓\n先见委托书，才发现旧照片。[动作默演 2s]',
    markdown: ['|段号|观众看谁|可见变化|交给下一镜|声源|','|---|---|---|---|---|',
      '|S05|房东|' + change + '|抬眼|翻页声|'].join('\n'),
  }).warnings.join();
  const back = '翻第三页看到旧照片；翻第二页看到委托书';
  assert.match(check(back), /默演顺序待核.*L2.*S05/u);
  assert.match(check('翻第3页看到旧照片；翻第2页看到委托书'), /默演顺序待核/u);
  for (const text of ['回忆，' + back, '翻第三页看到委托书；翻第二页看到旧照片',
    '看到旧照片；看到委托书', '翻第二页看到委托书；翻第三页看到旧照片']) {
    assert.doesNotMatch(check(text), /默演顺序待核/u);
  }
});

test('同镜分拍不能重复消费或颠倒动作，折叠镜不补判，跨场行号不计落点', () => {
  const scan = (prompt, collapsed = false) => reconcileScriptWithStoryboard(fight, [{
    seg: 'S03', prompt, collapsed, directing: { scriptBeats: [
      { line: 2, step: 1, cues: ['滑开'] }, { line: 2, step: 2, cues: ['压住'] },
      { line: 2, step: 3, cues: ['滑开'] },
    ] },
  }]).actionReview;
  assert.deepEqual(scan('滑开、压住、滑开').markedLines, [2]);
  for (const text of ['滑开、压住','压住、滑开、滑开']) {
    assert.match(scan(text).warnings.join(), /顺序或重复次数/u);
    assert.deepEqual(scan(text).markedLines, []);
  }
  assert.deepEqual(scan('', true).warnings, []);
  const table = scene => auditDirectorSheet({
    script: '## 场 5A｜走廊\n师傅挥棍。[动作默演 1s]\n## 场 5B｜灶台\n徒弟烧水。',
    markdown: ['|段号|场次|观众看谁|可见变化|交给下一镜|声源|','|---|---|---|---|---|---|',
      '|S02|场 '+scene+'|青年|剧本L2 抬手|声桥|雨声|'].join('\n'),
  });
  assert.deepEqual(table('5A').metrics.silentLinesWithoutMark, []);
  assert.deepEqual(table('5B').metrics.silentLinesWithoutMark, [2]);
  assert.match(table('5B').warnings.join(), /行号.*场次/u);
});

test('返修清单的相邻两行不等于相邻镜，跨镜补齐一句须有真实接点',()=>{
  const lines='## 场 1｜渡口\n**柳舟〔开口〕**　请将信物交还船主。';
  const a={seg:'S01',prompt:'柳舟 [画内开口]：“请将信物”',rawData:{partialBoard:true}};
  const b={seg:'S03',prompt:'柳舟 [画内开口]：“交还船主”',rawData:{partialBoard:true}};
  assert.equal(reconcileScriptWithStoryboard(lines,[a,b]).missingCount,1);
  b.refs=[{from:a.seg}];
  assert.equal(reconcileScriptWithStoryboard(lines,[a,b]).missingCount,0);
});

test('返修批不得把隔镜当作跳切，取用只按已知帧率换算',()=>{
  const items=['S01','S03'].map(seg=>({seg,duration:5,prompt:'小舟停靠。',rawData:{partialBoard:true,mode:'firstframe2Video',editFrames:24},
    refs:[{mediaType:'image',role:'首帧',rel:'one.png',sha256:'a'.repeat(64)}]}));
  const audit=()=>auditSequenceDirecting(items,items);
  assert.doesNotMatch(audit().errors.join(),/相邻镜复用/);
  assert.equal(audit().metrics.coverage.planned,0);
  items[1].refs[0].from=items[0].seg;
  items[0].rawData.fps=24;
  assert.match(audit().errors.join(),/相邻镜复用/);
  assert.equal(audit().metrics.coverage.planned,1);
});

test('无正场台词场显式标出 0/0，有台词但漏默演时摘要带出邻镜定位', () => {
  const silentOnly = reconcileScriptWithStoryboard(fight, [setup, answer]);
  assert.equal(silentOnly.hasScriptDialogues, false);
  assert.equal(silentOnly.coveragePct, 100);
  assert.match(silentOnly.coverageSummary, /无正场台词（0\/0）/u);

  const missingBeat = audit(say);
  assert.equal(missingBeat.hasScriptDialogues, true);
  assert.match(missingBeat.coverageSummary, /正场台词 1\/1（100%）；剧本 L3（连看 S01） 默演未定位/u);

  const precheck = inspectDraft({ 专项: '导演', script: fight, items: [setup, answer] });
  assert.equal(precheck.指标.hasScriptDialogues, false);
  assert.match(precheck.指标.coverageSummary, /无正场台词（0\/0）/u);
});
