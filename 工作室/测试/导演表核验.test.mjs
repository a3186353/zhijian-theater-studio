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
  const markdown=template.replace(/^\| \x60S01\x60 .*$/mu,'$&\n| S01 | 场 1 · A | 小汐 | 由停到走 | 抬手 | 画内开口 | HappyWan |\n| | | | | | | |');
  assert.deepEqual(audit({markdown}),{errors:[],warnings:[],metrics:{shots:1,phases:0,peaks:0,spaces:0}});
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
  assert.deepEqual(audit({markdown,script}),{errors:[],warnings:[],metrics:{shots:1,phases:0,peaks:0,spaces:0,spokenChars:6,silentSec:1.5}});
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
