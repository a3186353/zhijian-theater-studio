import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { auditReuseIndex } from '../源码/原片索引核验.mjs';

const clips = [{clipId:'A.mov', videoDurationSec:6.4}, {clipId:'B 镜.mp4', videoDurationSec:70.003}];
const table = s => '| 编号 / 文件名 | 画面内容与可用区间 #t=in,out |\n| --- | --- |\n' + s;
const frame = s => '| 实末帧来源（文件 / 时码） | 集数 / 镜号 |\n| --- | --- |\n' + s;
const check = markdown => auditReuseIndex({markdown, clips});

test('原片索引：模板两表与链接，出点允许落在片尾，截图不要求源片时码', () => {
  const template = fs.readFileSync(new URL('../模板/可复用视频原片索引.md',import.meta.url),'utf8');
  const markdown = template.replace('<文件名>','[片一](../原片/A.mov)').replace('<区间与画面内容>','开场 #t=0.4,6.4')
    .replace('<EPX-SEGXX>','EP5-SEG02_1').replace('<视频路径或截图路径>','![末帧](实拍/末帧.png)');
  assert.deepEqual(check(markdown), {errors:[],warnings:[],metrics:{clips:1,frames:1,scanned:0,matched:1,ranges:1}});
  const mixed = check(table('| [素材](目录/B%20镜.mp4#t=npt:00:00:15,01:10) | 落日 |\n| raw\\A.mov | #t=0,1 与 #t=3,4 |'));
  assert.deepEqual([mixed.errors,mixed.warnings,mixed.metrics.ranges],[[],[],3]);
});

test('原片索引：区间逐个核对，无目录也能查反向、负数与非法时码，不输出文件和正文', () => {
  for (const s of ['2,1','1,1','-1,2','0,-2','1,2,3','NaN,4','0,Infinity']) {
    const r = auditReuseIndex({markdown:table('| 私有/保密文件.mov | 私有片段 #t=' + s + ' |')});
    assert.match(r.errors.join(),/L3.*时码/u);
    assert.doesNotMatch(JSON.stringify(r),/保密|私有/u);
  }
  assert.match(check(table('| A.mov | #t=0,1 #t=0.4,6.41 |')).errors.join(),/超出/u);
  assert.match(check(table('| 目录/未知.mov | #t=1,2 |')).errors.join(),/目录中没有/u);
  const incomplete = check(table('| A.mov | #t=1, |'));
  assert.deepEqual(incomplete.errors,[]);
  assert.match(incomplete.warnings.join(),/未登记/u);
});

test('原片索引：末帧以单帧起点核时，集镜号及无时码仅提示', () => {
  for (const file of ['A.mov / 00:06.36', 'A.mov @ 6.36秒', '[定点](raw/A.mov#t=6.36)']) {
    const good = check(frame('| ' + file + ' | EP05_S01 |'));
    assert.deepEqual([good.errors,good.warnings,good.metrics.matched],[[],[],1],file);
  }
  for (const file of ['A.mov#t=6.4','A.mov / 00:00:09.2']) {
    assert.match(check(frame('| ' + file + ' | EP5-SEG02 |')).errors.join(),/超出/u);
  }
  const incomplete = check(frame('| A.mov | 待填 |'));
  assert.deepEqual(incomplete.errors,[]);
  assert.match(incomplete.warnings.join(),/镜号.*时码/u);
});

test('原片索引：自动扫描按产出时精度核对，不将空表、未识别表头或缺证当已核实', () => {
  const scan = '| 规范镜号 | 文件名 | 时长 | 分辨率/帧率 |\n|:---|:---|---:|:---|\n';
  const ok = check(scan + '| EP1-SEG02 | B 镜.mp4 | 70s | 1920x1080@25fps |');
  assert.deepEqual([ok.errors,ok.warnings,ok.metrics.scanned],[[],[],1]);
  assert.match(check(scan + '| EP1 | A.mov | 6s | — |').warnings.join(),/时长/u);
  assert.match(check(scan + '| EP1 | 未扫描到视频文件.mov | 6s | — |').errors.join(),/目录中没有/u);
  for (const markdown of [scan+'| *(未扫描到视频文件)* | — | — | — |',table(''), '只有标题']) {
    const r=check(markdown);
    assert.deepEqual(r.errors,[]);
    assert.ok(r.warnings.length);
  }
  assert.match(auditReuseIndex({markdown:table('| A.mov | #t=0,1 |')}).warnings.join(),/未核/u);
});

test('原片索引：拒绝损坏的片名目录及大小写重名，不能用最后一条覆盖时长', () => {
  for (const data of [null, {}, [null], [{clipId:'A.mov',videoDurationSec:0}],
    [{clipId:'私有/A.mov',videoDurationSec:2}], [{clipId:'..',videoDurationSec:2}], [...clips,{clipId:'a.MOV',videoDurationSec:100}]]) {
    const r = auditReuseIndex({markdown:table('| A.mov | #t=0,7 |'),clips:data});
    assert.ok(r.errors.length);
    assert.doesNotMatch(JSON.stringify(r),/私有/u);
  }
});

test('原片索引：不把文件名中的井号当裁点，带空格的时间码仍按画面边界核验', () => {
  const named = auditReuseIndex({markdown:table('| A#t=0.4,6.4.mov | #t=1,6 |'),
    clips:[{clipId:'A#t=0.4,6.4.mov', videoDurationSec:6.4}]});
  assert.deepEqual([named.errors,named.warnings,named.metrics.ranges],[[],[],1]);
  assert.match(check(table('| A.mov | 可用 #t=0.4, 8.0 |')).errors.join(),/超出/u);
  assert.match(check(frame('| A.mov / -0.5秒 | EP01-S01 |')).errors.join(),/时码/u);
  assert.match(check(frame('| A.mov / 6.5 | EP01-S01 |')).errors.join(),/超出/u);
  assert.match(check(table('| a.MOV | #t=0,3 |')).warnings.join(),/大小写/u);
});

test('原片索引：自动扫描优先匹配容器，音频长尾不扩展可裁画面', () => {
  const markdown = '| 规范镜号 | 文件名 | 时长 |\n|---|---|---|\n| EP1 | A.mov | 7s |';
  const partial = check(markdown);
  assert.deepEqual(partial.errors, []);
  assert.match(partial.warnings.join(), /容器/u);
  const run = (durationSec, body=markdown) => auditReuseIndex({markdown:body, clips:[{...clips[0],durationSec}]});
  const exact = run(7.003);
  assert.deepEqual([exact.errors,exact.warnings],[[],[]]);
  assert.match(run(7.01).errors.join(), /扫描时长/u);
  assert.match(run(7.01, markdown.replace('7s','6.4s')).errors.join(), /扫描时长/u);
  for (const invalid of [0,-1,null,'7',NaN]) assert.match(run(invalid).errors.join(), /时长/u);
  assert.match(run(7,table('| A.mov | #t=1,6.8 |')).errors.join(), /超出/u);
});

test('原片索引：重复区间中空值不消失，带空格的后续裁点仍验边界', () => {
  const run = value => check(table('| A.mov | ' + value + ' |'));
  assert.match(run('#t=0.4,6.4 #t= 7,8').errors.join(), /超出/u);
  assert.match(run('#t=0,1 #t=').warnings.join(), /未登记/u);
  const mixed = run('#t= #t= 7,8');
  assert.match(mixed.warnings.join(), /未登记/u);
  assert.match(mixed.errors.join(), /超出/u);
  const ok = run('#t=0,1 #t= 2, 6.4');
  assert.deepEqual([ok.errors,ok.warnings,ok.metrics.ranges],[[],[],2]);
});
