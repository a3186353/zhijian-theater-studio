import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { markdownTables, rawTableCells } from '../源码/卡片表格.mjs';
import { auditPropLedger, auditWorldStages } from '../源码/台账核验.mjs';

const template = name => fs.readFileSync(new URL('../模板/' + name + '.md',import.meta.url),'utf8');
const ledger = template('PROP_道具与生物台账').trimEnd().split(/\r?\n/u).slice(0,-1).join('\n') + '\n';
const row = '| PROP-001 | 蓝鲸\\|船票 | 第三章 | PJ901-MEDIA-008 | 纸 | 小汐 |';
const markdown = ledger + row;
const ref = {mediaType:'image', asset_id:'PJ901-MEDIA-008', file:'ticket.png', version:'1.0.0'};
const shot = (seg, refs, prop = 'PROP-001') => ({seg,refs,props:[prop]});

test('表格按转义符奇偶分列，保留原始单元格供备稿使用，跳过示例代码围栏', () => {
  const x = 'A\\|B';
  assert.deepEqual(rawTableCells('| '+x+' | '+x),[x,x]);
  assert.deepEqual(rawTableCells('| A\\\\|B |'),['A\\\\','B']);
  const md = ['~~~md','| 示例 | 名称 |','|---|---|','~~~','**编号** | 名称',':---|---:', '001 | '+x,'| 主名 | 别名 |','| --- | --- |','| 小汐 | 汐汐 |'].join('\r\n');
  const tables=markdownTables(md);
  assert.equal(tables.length,2);
  assert.deepEqual(tables[0],{line:5, headers:['编号','名称'],rows:[{line:7,cells:['001','A|B']}]});
  assert.equal(tables[1].line,8);
});

test('实际 PROP 模板按列名查缺、重复和错章号，未填模板与相同编号两行不作完成', () => {
  assert.deepEqual(auditPropLedger({markdown}).errors,[]);
  assert.deepEqual(auditPropLedger({markdown:markdown.replace('小汐','无')}).errors,[]);
  for (const value of [markdown+'\n'+row,markdown.replace('第三章','第0章'),markdown.replace('第三章','EP03'),
    markdown.replace('纸',''),markdown.replace('小汐','<待填>'),markdown.replace('名称','编号'), template('PROP_道具与生物台账')]) {
    assert.ok(auditPropLedger({markdown:value}).errors.length);
  }
  assert.ok(auditPropLedger({markdown:markdown.replace('PJ901-MEDIA-008','待补')}).warnings.length);
  assert.deepEqual(auditPropLedger({markdown:markdown.replace('第三章','Ch003')}).errors,[]);
});

test('核核心道具，跨镜按逐镜实绑提示，普通背景复用不硬要净底母版', () => {
  const missing = markdown.replace('PJ901-MEDIA-008','待补');
  const run = (items, body=missing) => auditPropLedger({markdown:body,items});
  assert.deepEqual(run([shot('S1',[])]).errors,[]);
  assert.deepEqual(run([shot('S1',[]),shot('S2',[])]).errors,[]);
  for (const r of [run([shot('S1',[],{id:'PROP-001',core:true})]),
    run([],missing.replace('蓝鲸','[视觉锚点]蓝鲸')),
    run([],missing.replace('蓝鲸','[情感锚点]蓝鲸'))]) {
    assert.match(r.errors.join(' '),/母版/u);
  }
  const valid=run([shot('S1',[]),shot('S2',[ref])],markdown);
  assert.deepEqual(valid.errors,[]);
  assert.equal(valid.metrics.bound,0);
  assert.equal(valid.metrics.required,0);
  assert.match(valid.warnings.join(' '),/S1 未见单品/u);
  assert.doesNotMatch(valid.warnings.join(' '),/S2 未见单品/u);
  assert.match(run([],markdown).warnings.join(),/未核跨镜/u);
  const mismatch=run([shot('S1',[]),shot('S2',[{...ref,asset_id:'MEDIA-008'}])],markdown);
  assert.match(mismatch.warnings.join(' '),/未见单品/u);
});

test('已合首帧不重复要求单品，未实际挂首帧不算已合，音频不能冒充单品', () => {
  const first={mediaType:'image',role:'首帧',asset_id:'PJ901-MEDIA-005'};
  const run=refs=>auditPropLedger({markdown,items:[shot('S1',refs,{id:'PROP-001',core:true,inStartFrame:true})]});
  assert.match(run([first]).warnings.join(),/状态待看/u);
  assert.match(run([first,ref]).warnings.join(' '),/重复/u);
  assert.match(run([{...ref,mediaType:'audio'}]).warnings.join(' '),/未见首帧/u);
  assert.equal(run([{...ref,mediaType:'audio'}]).metrics.bound,0);
  assert.equal(run([first,ref]).metrics.bound,1);
});

test('道具台账不因缺少元数据猜已绑定，拒绝宣称不清的输入，不泄漏敏感行', () => {
  for (const items of [[null],{},[shot('S1',[],null)],[shot('S1',[null])],[shot('S1',[],'不存在')],
    [shot('S1',[],{id:'PROP-001',core:'是'})],[shot('S1',[]),shot('S1',[])]]) {
    const r = auditPropLedger({markdown,items});
    assert.ok(r.errors.length);
    assert.doesNotMatch(JSON.stringify(r),/蓝鲸|船票|小汐|不存在/u);
  }
});

test('世界观实际模板查起始章递增，重排规则列不串读数值，同章多条提醒合并', () => {
  const initial = template('世界观规则卡');
  assert.deepEqual(auditWorldStages({markdown:initial}).errors,[]);
  assert.ok(auditWorldStages({markdown:initial.replace('第6章','第1章')}).warnings.length);
  const md='| 代价 | 起始章 |\n| --- | --- |\n| 500 | Ch002 |\n| 1 | 第三章 |';
  assert.deepEqual(auditWorldStages({markdown:md}).errors,[]);
  assert.deepEqual(auditWorldStages({markdown:md.replace('Ch002','第1—2章')}).errors,[]);
  for (const value of ['# 空表',md.replace('第三章','第1章'),md.replace('第三章','第0章'),md.replace('第三章','第3.5章')]) {
    assert.ok(auditWorldStages({markdown:value}).errors.length);
  }
});

const cli = fileURLToPath(new URL('../入口/专项预检.mjs',import.meta.url));
const pipe = (input,args=[])=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8',windowsHide:true});
test('五类卡片通过现有格式入口回读，混批失败继续核对，不返回原文或章节片段', () => {
  const batch=['角色卡','逐章索引','世界观','道具台账','原片索引'].map(k=>{
    const result=pipe('',['--格式',k]);
    assert.equal(result.status,0,k);
    return JSON.parse(result.stdout);
  });
  const bad={...batch[1],markdown:batch[1].markdown.replace('明天见。','隐私内容。')};
  const input=[...batch.slice(0,2),bad,...batch.slice(2)].map(x=>JSON.stringify(x)).join('\n');
  const p=pipe(input);
  assert.equal(p.status,1);
  assert.doesNotMatch(p.stdout,/隐私内容|明天见|深海信使/u);
  const out=p.stdout.trim().split(/\r?\n/u).map(JSON.parse);
  assert.deepEqual(out.map(r=>r.状态),['prechecked','prechecked','blocked','prechecked','prechecked','prechecked']);
  assert.equal(out[1].指标.verifiedQuotes,1);
});

test('道具实绑不把扩展名、否定首帧和占位对象当有效素材', () => {
  const run=(refs,inStartFrame=false,master='单品.png')=>auditPropLedger({
    markdown:markdown.replace('PJ901-MEDIA-008',master),
    items:[shot('S1',refs,{id:'PROP-001',core:true,inStartFrame})],
  });
  for (const r of [run([{mediaType:'image',asset_id:'png'}]),run([{mediaType:'image',asset_id:'单品'}]),
    run([{mediaType:'image',role:'非首帧',asset_id:'MEDIA-099'}],true),
    run([{mediaType:'image',role:'首帧'}],true),run([{mediaType:'image',isKeyFrame:true}],true)]) {
    assert.equal(r.metrics.bound,0);
    assert.ok(r.warnings.length);
  }
  assert.equal(run([{mediaType:'image',file:'单品.png'}]).metrics.bound,1);
  assert.equal(run([{mediaType:'image',assetId:'MEDIA-099',role:'首帧'}],true).metrics.bound,0);
});

test('台账兼容旧时点、起始章后缀与特性列，不冒认已确认材质', () => {
  const md = '| 时点 | 生效规则与限制 |\n| --- | --- |\n| 第1—5章 | 乘船 |\n| 第6章起 | 乘车 |';
  assert.deepEqual(auditWorldStages({markdown:md}), {errors:[],warnings:[],metrics:{stages:2}});
  assert.match(auditWorldStages({markdown:md.replace('第6章起','第6章之前')}).errors.join(),/起始章/u);
  assert.ok(auditWorldStages({markdown:md.replace('第1—5章','第九章')}).errors.length);
  const prop = auditPropLedger({markdown:markdown.replace('物理材质、掌尺与开合态','核心特性与使用限制')});
  assert.deepEqual(prop.errors,[]);
  assert.equal(prop.metrics.props,1);
  assert.match(prop.warnings.join(),/未单列材质/u);
});

test('道具首现章允许跟考据或第二次出现章，不接受无效章节或自由正文当作首现', () => {
  for (const text of ['第五章（承 Ch4）','第52章 / 第67章']) {
    const r = auditPropLedger({markdown:markdown.replace('第三章',text)});
    assert.deepEqual(r.errors,[]);
    assert.match(r.warnings.join(),/首现章附注/u);
  }
  for (const text of ['第0章（承 Ch4）','EP4，待核第5章','Ch3.5']) {
    assert.ok(auditPropLedger({markdown:markdown.replace('第三章',text)}).errors.length);
  }
});

test('世界观保留区间两端，拒绝单行倒序与零章，不更改已用章节解析器', () => {
  const run = span => auditWorldStages({markdown:'| 起始章 | 生效规则与限制 |\n| --- | --- |\n| 第三章 | 上船 |\n| '+span+' | 登岸 |'});
  for (const span of ['第4—1章','第肆章至第一章','Ch004–Ch002','Ch4-0','第４—０章','第4—0章']) {
    assert.match(run(span).errors.join(), /区间/u, span);
  }
  for (const span of ['第4—5章','第四章至第十章','Ch004–Ch009','Ch4-11','第４—４章','第四章起']) {
    assert.deepEqual(run(span).errors, [], span);
  }
});
