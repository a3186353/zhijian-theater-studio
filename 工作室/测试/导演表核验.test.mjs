import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditDirectorSheet as audit } from '../源码/导演表核验.mjs';

const template = readFileSync(new URL('../模板/导演分镜与调度表.md', import.meta.url), 'utf8');
const basic = '| 段号 | 观众看谁 | 必须看见什么变化 | 交给下一镜什么 | 机位·声源·参考取舍 |\n| --- | --- | --- | --- | --- |\n| S01 | 小汐 | 她伸掌护住票心 | 右手停在票角 | 固定近景，画内开口 |';
const space = '| 场次 | 固定地标（画左 / 中景 / 画右） | 主光来向 | 180° 观察侧与站位型 |\n| --- | --- | --- | --- |\n| 场 1 | 左：码头｜中：门｜右：船 | 侧光 | 站台侧 |';
function arc(n = 4) {
  const head = '| 情绪段 / 场次 | 视觉强度 | 主色 → 辅色 | 有动机物理光源 | 光比档位 | 空气介质与主导运镜基调 | 换段物理触发动作 |\n| --- | --- | --- | --- | --- | --- | --- |';
  return [head, ...Array.from({length:n}, (_,i) => '| 场 '+(i+1)+' | '+(i===1?'**最高**':'中')+' | 青→白 | 日光 | 4:1 | 水汽、稳跟 | 推门 |')].join('\n');
}
const complex = (a=arc(),s=space) => audit({markdown:[basic,a,s].join('\n\n'),complex:true});

test('真实模板须填焦点，普通场保留示例、空表与空行不误报', () => {
  assert.match(audit({markdown:template}).errors.join(), /焦点/u);
  const markdown=template.replace(/^\| \x60S01\x60 .*$/mu,'$&\n| S01 | 小汐 | 由停到走 | 抬手动作匹配 |');
  assert.deepEqual(audit({markdown}),{errors:[],warnings:[],metrics:{shots:1,phases:0,peaks:0,spaces:0}});
  const expanded=markdown.replace('| <同上镜号> | <方位、声画、知情或状态易错处> | <谁在哪一侧，听到什么才动，物品如何交接，何时读完> |','| S01 | 换侧 | 从门左绕到右 |');
  assert.deepEqual(audit({markdown:expanded,complex:true}).errors,[]);
  assert.match(audit({markdown:expanded.replace('S01 | 换侧','S99 | 换侧')}).errors.join(),/展开镜号/);
});

test('整单按同集段号核对增减与倒序，不以台词匹配推定动作还在', () => {
  const markdown = basic.replace('S01','E02-S01') + '\n| E02-S02 | 旅客 | 收回票 | 握住 | 雨声 |\n| E02-S03 | 小汐 | 转身 | 离开 | 脚步 |';
  const run = items => audit({markdown,items});
  const a = {seg:'EP2-S01'}, b = {seg:'S02',ep:2}, c = {seg:'S03'};
  assert.deepEqual(run([a,b,c]).metrics.shotList, {missing:[],extra:[],reversed:[]});
  const diff = run([c,{seg:'S03B'},a]);
  assert.deepEqual(diff.metrics.shotList, {missing:['E02-S02'],extra:['S03B'],reversed:['E02-S01 → E02-S03']});
  assert.equal(diff.errors.length,0);
  assert.equal(run([]).metrics.shotList.missing.length,3);
  for (const items of [[a,b,c,c],[a,{...b,ep:3},c],[a,{...b,ep:'待定'},c],[a,{...b,collapsed:true},c]]) {
    assert.equal(run(items).metrics.shotList,undefined);
    assert.match(run(items).warnings.join(),/分镜清单待核/u);
  }
  assert.match(run([{}]).errors.join(),/seg/u);
});

test('核心列逐行必填，段号去重，转义竖线和代码示例不污染核验', () => {
  for (const bad of ['小汐','她伸掌护住票心','右手停在票角','S01','必须看见什么变化']) {
    assert.ok(audit({markdown:basic.replace(bad,'待填')}).errors.length,bad);
  }
  assert.match(audit({markdown:basic.replace('票心','票|心')}).errors.join(),/列数/u);
  assert.match(audit({markdown:basic+'\n\n'+basic}).errors.join(),/重复/u);
  assert.equal(audit({markdown:'~~~\n'+basic+'\n~~~\n'+basic.replace('票心','票\\|心')}).errors.length,0);
  assert.match(audit({markdown:basic.replace('固定近景，画内开口','')}).warnings.join(),/声源/u);
  assert.ok(audit({markdown:basic,complex:'false'}).errors.length);
});

test('仅显式复杂场必需两表，平时只给已填部分提建议', () => {
  assert.equal(complex('','').errors.length,2);
  assert.equal(complex(arc(),'').errors.length,1);
  assert.equal(complex('',space).errors.length,1);
  assert.deepEqual(complex(),{errors:[],warnings:[],metrics:{shots:1,phases:4,peaks:1,spaces:1}});
  for (const key of ['青→白','日光','4:1','水汽、稳跟','推门']) {
    assert.match(audit({markdown:basic+'\n\n'+arc().replace(key,'待定')}).warnings.join(),/缺项/u);
  }
  assert.match(complex(arc(),space.replace('站台侧','')).warnings.join(),/空间表缺项/u);
});

test('四至六段且只有一处主峰，强度和段名同标只算一次', () => {
  for (const n of [3,4,6,7]) assert.equal(complex(arc(n)).warnings.length, [4,6].includes(n)?0:1);
  assert.equal(complex(arc().replace('场 2','唯一主峰爆发')).metrics.peaks,1);
  assert.match(complex(arc().replace('最高','中')).warnings.join(),/主峰/u);
  assert.match(complex(arc().replace(' 中 ',' 主峰 ')).warnings.join(),/主峰/u);
});

test('占位符不能豁免自填段号，一列不能冒充两列，局部缺表头会提示', () => {
  const markdown=basic+'\n| S02 | <人物> | <变化> | <交接> | 画外 |';
  assert.match(audit({markdown}).errors.join(),/未填/u);
  assert.match(audit({markdown:basic.replace('观众看谁 | 必须看见什么变化','看谁与可见变化 | 机位')}).errors.join(),/核心列/u);
  assert.match(complex(arc().replace('视觉强度','待填'),space.replace('场次','待填')).warnings.join(),/色段缺项.*空间表缺项/u);
  assert.match(audit({markdown:'依据剧本：甲\n依据剧本：乙\n\n'+basic}).errors.join(),/多行/u);
});

test('导演表中的相对图片和动作稿链接可用，保留占位符或空链接仍按未填处理', () => {
  const check = value => audit({ markdown: basic.replace('她伸掌护住票心', value)
    .replace('固定近景，画内开口', '[KF_E12_S04](<相对图.jpg>) 过程参考，画内开口') });
  const ok = check('[满弓](<分镜净稿/S04 (复核).txt>)');
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
  for (const value of ['[<主角>](<说明>)', '[<主角>](<实图.jpg>)', '[满弓](<说明>)', '[待填](图.png)',
    '[满弓]()', '[满弓](< >)', '[](<图.jpg>)', '[满弓](<图.jpg>) <变化>']) {
    assert.match(check(value).errors.join(), /未填/u, value);
  }
});

test('兼容备镜包的光比合列和地标分列', () => {
  const a='| 场次 / 色段 | 视觉强度 | 主色 → 辅色 | 物理光源与光比 | 换段触发动作 |\n| :--- | :---: | :--- | :--- | :--- |\n| 场 1 | 最高 | 青→白 | 日光 8:1 | 推门 |\n| 场 2 | 待定 | | | |';
  const s='| 场次 | 画左固定地标 | 中景动线 | 画右目标/地标 | 主光来向 | 站位型（I/L/A/O）与观察侧 |\n| :-: | :--- | :--- | :--- | :---: | :--- |\n| 场 1 | 门 | 楼梯 | 灯 | 后方 | 桌前 |\n| 场 2 | | | | | |';
  assert.equal(complex(a,s).errors.length,0);
  assert.equal(complex(a,s).metrics.phases,1);
  assert.match(complex(a.replace('8:1',''),s.replace('楼梯','')).warnings.join(),/未识别光比.*空间表缺项/u);
});

test('剧本数字只与显式声明比对，有声弹幕计入，无声弹幕排除，诊断不泄露正文', () => {
  const script='# 例\n> 目标时长：6–8秒｜版次：1.0.0\n## 场 1\n**小汐〔开口〕**　等等。\n[动作默演 1.5 秒] 海风起。\n> **后期公播弹幕层**：\n> - 有声：小天「还有船吗？」\n> - 无声滚动：小天「来了！」';
  const markdown='- **依据剧本**：EP01.md 版次：1.0.0（纯有声字数 6 字 / 默演累计 1.5s / 目标成片 7s）\n\n'+basic;
  assert.deepEqual(audit({markdown,script}),{errors:[],warnings:[],metrics:{shots:1,phases:0,peaks:0,spaces:0,spokenChars:6,silentSec:1.5,silentLinesWithoutMark:[5]}});
  for (const key of ['6 字','1.5s','7s','1.0.0']) {
    const result=audit({markdown:markdown.replace(key,'9'+key),script});
    assert.equal(result.errors.length,1,key);
    assert.doesNotMatch(JSON.stringify(result),/EP01|船|小汐|等等/u);
  }
  assert.match(audit({markdown,script:script.replace('版次：1.0.0','版本：2.0.0')}).errors.join(),/版次/u);
  assert.equal(audit({markdown}).warnings.length,1);
  assert.ok(audit({markdown,script:'没有场次'}).errors.length);
});

test('原著版本与剧本版次分开，时长摘要表不是分镜焦点行', () => {
  const script='# 测试\n> 剧本版本：1.0.0\n## 场 1\n散步。';
  const markdown='依据剧本：甲 原著版本：2.0.0，剧本版本：1.0.0（纯有声字数 0 字 / 默演累计 0s / 目标成片 7s）\n\n'+basic+
    '\n\n| 镜号 | 主体 | 时长 |\n|---|---|---|\n|S01|甲|5|';
  assert.deepEqual(audit({markdown,script}).errors,[]);
  assert.match(audit({markdown,script:script.replace('1.0.0','3.0.0')}).errors.join(),/版次/u);
});

test('快切三列核对视角/景别/功能，空间提醒看实际换位，长对话不强制回位', () => {
  const head = '| 段号 | 场次·轨别 | 视角 | 景别 | 功能 | 观众看谁 | 必须看见什么变化 | 交给下一镜（接点规则） | 机位·声源·参考取舍 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |';
  const row = (seg, sc, view, size, fn) => `| ${seg} | ${sc} | ${view} | ${size} | ${fn} | 小汐 | 抬头推门 | 动作匹配 | 画内开口 |`;
  // 1) 同场 5 镜连续非建立/非纯全景（含「中全景」推进也不误当回位或计入 establish），无需插入建立镜
  const noReset = [head,
    row('S01', '场 1 · A', '跟拍', '中全景', '推进'),
    row('S02', '场 1 · A', '过肩', '中近景', '推进'),
    row('S03', '场 1 · A', '贴脸', '近景', '反应'),
    row('S04', '场 1 · A', '手部', '特写', '细节插入'),
    row('S05', '场 1 · A', '反打', '近景', '反应'),
  ].join('\n');
  const rNoReset = audit({ markdown: noReset });
  assert.deepEqual(rNoReset.errors, []);
  assert.deepEqual(rNoReset.warnings, []);
  const swap = noReset.replace('反打', '换侧反打');
  assert.match(audit({ markdown: swap }).warnings.join(), /S05.*空间回位提醒/u);
  assert.match(audit({ markdown: swap.replaceAll('反应','回位') }).warnings.join(), /S05.*空间回位提醒/u);
  assert.deepEqual(audit({ markdown: swap.replace('换侧反打', '跟过两人同框换侧反打') }).warnings, []);
  assert.equal(rNoReset.metrics.rhythm.establish, 0);
  assert.equal(rNoReset.metrics.rhythm.maxNonEstablishRun, 5);

  // 2) 第 4 切后补回位镜 + 跨场重启 + 多拍打包含建立 -> 0 警告
  const goodCycle = [head,
    row('S01', '场 1 · A', '广角', '全景', '建立'),
    row('S02', '场 1 · A', '过肩', '中景', '推进'),
    row('S03', '场 1 · A', '主观', '近景', '反应'),
    row('S04', '场 1 · A', '手部', '特写', '细节插入'),
    row('S05', '场 1 · A', '广角', '中全景', '回位'),
    row('S06', '场 2 · B', '多拍', '全景→近景', '建立→推进→反应'),
  ].join('\n');
  const rGood = audit({ markdown: goodCycle });
  assert.deepEqual(rGood.errors, []);
  assert.deepEqual(rGood.warnings, []);
  assert.equal(rGood.metrics.rhythm.maxNonEstablishRun, 4);

  // 3) 缺填三列或未识别功能词给出温和提醒
  const badMeta = [head, row('S01', '场 1 · A', '', '中景', '随便拍')].join('\n');
  const rBad = audit({ markdown: badMeta });
  assert.match(rBad.warnings.join('\n'), /快切三列/u);
  assert.match(rBad.warnings.join('\n'), /镜头功能未识别/u);

  // 4) 含「因果接点（为何发生）」列时，留空给温和提醒
  const missingCausal = head.replace('机位·声源·参考取舍','因果接点（为何发生）') + '\n| S01 | 场 1 · A | 主角跟拍 | 全景 | 建立 | 小汐 | 由停到走 | 抬手动作匹配 | |';
  assert.match(audit({ markdown: missingCausal }).warnings.join('\n'), /因果接点未填/u);
});
