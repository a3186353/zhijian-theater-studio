import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 初始化 } from '../源码/项目.mjs';
import { inspectDraft } from '../入口/专项预检.mjs';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';

const sample = ['# 晚渡','> 原著行号：L1–L50｜目标时长：6–10s','## 场 1｜渡口 · 夜','> **戏眼**：末班船能不能赶上？',
  '她抓住船票。','**小汐〔开口〕**　等等。','## 集末状态','票在她手里。','## 原著逐段对照',
  '| 理由 | 处理 | 行号 | 原著要点 | 补桥落点 |','|---|---|---|---|---|',
  '| 减少重复 | S1删 | L1–L5 | 重报时间 | 场1 末班船汽笛 |','| 压缩转场 | S2 剪 | L6–L9 | 半日排队 | 场1 票根湿透 |',
  '| 补上弯腰 | L1因果修补 | L10 | 拾票 | 场1 抓票 |','| 保持转折 | 保留 | L11–L12 | 叫住船家 | — |'].join('\n');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'studio-final-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const { 项目目录:dir } = 初始化(root, { 项目:'PJ501', 名称:'末班船' });
  fs.writeFileSync(path.join(dir,'稿.md'),sample);
  const run = (parts,cmd=['质检','剧本工程','--剧本','稿.md']) => {
    const cli=fileURLToPath(new URL('../入口/工作室.mjs',import.meta.url));
    const ret=spawnSync(process.execPath,[cli,...cmd,'--项目','PJ501','--json',...parts],{
      env:{...process.env,STUDIO_ROOT:root,NODE_NO_WARNINGS:'1'},cwd:root,encoding:'utf8',windowsHide:true,
    });
    const r=JSON.parse(ret.stdout||ret.stderr);
    assert.equal(ret.status,r.成功?0:1);
    return r;
  };
  return {dir,run};
}

test('正式定稿经真实命令和 JSON 拒绝缺目标，题头与预估不能补缺，初稿仍兼容', t => {
  const {dir,run}=fixture(t);
  assert.ok(run([]).成功);
  const help=run(['--帮助']).结果;
  assert.equal(help.参数['--正式定稿'],'boolean');
  assert.equal(help.参数['--改编清单'],'string');
  assert.equal(run(['--帮助'],['盲审','解析看片回执']).结果.参数['--备审片证据'],'boolean');
  assert.match(run(['--正式定稿'],['接入','状态']).错误,/不接受/);
  const missing=run(['--正式定稿','--输出','报告.md']);
  assert.equal(missing.成功,false);
  assert.match(missing.结果.错误.join(' '),/正式定稿.*目标时长/);
  assert.match(fs.readFileSync(path.join(dir,'报告.md'),'utf8'),/正式定稿.*目标时长/);
  fs.writeFileSync(path.join(dir,'请求.json'),JSON.stringify({正式定稿:true,目标时长:null}));
  const check=(...args)=>run(['--请求','请求.json',...args]);
  assert.equal(check().成功,false);
  const good=check('--目标时长','8.25','--输出','终验.md');
  assert.equal(good.成功,true);
  assert.equal(good.结果.指标.定稿目标秒,8.25);
  assert.match(fs.readFileSync(path.join(dir,'终验.md'),'utf8'),/正式定稿.*8\.25.*秒/);
  fs.writeFileSync(path.join(dir,'请求.json'),JSON.stringify({正式定稿:'false',目标时长:8}));
  assert.match((check().结果?.错误??[]).join(),/布尔/);
  assert.equal(check('--正式定稿').成功,true);
  assert.equal(fs.readFileSync(path.join(dir,'稿.md'),'utf8'),sample);
});

test('定稿入口同检目标秒值、默演和气口，草稿保留未核提示，批检逐条隔离', () => {
  const inspect=opts=>inspectDraft({专项:'编剧',script:sample,finalDraft:true,...opts});
  for(const targetSec of [undefined,null,false,0,-1,'',' ',' 0x10 ','1e3',Infinity,NaN,[],{},'8s','5-8']){
    assert.match(inspect({targetSec}).错误.join(),/目标时长/);
  }
  for(const targetSec of [6,10,' 8.5 '])assert.equal(inspect({targetSec}).状态,'prechecked');
  assert.match(inspect({targetSec:2,script:sample.replace('她抓住','[动作默演 2 秒] 她抓住')}).错误.join(),/净窗/);
  for(const finalDraft of [0,'true',null,{},[]])assert.match(inspect({finalDraft}).错误.join(),/布尔/);
  const draft=inspect({finalDraft:false});
  assert.match(draft.警告.join(),/未核目标时长/);
  assert.equal(draft.状态,'prechecked');
  assert.equal(inspect({targetSec:7}).指标.定稿目标秒,7);
});

test('对白博弈码和情感诊断只拦明确标记，保留日常英文、检票口、画外标头和对照表', () => {
  const inspect=s=>auditScreenplayQuality(sample.replace('等等。',s));
  for(const code of ['G 夺目标','I 放/套信息','L 换筹码','W 精准刺伤','C 逼选择','R 改写理解','A 触发行动',
    'T 推拉','H 泄露','Y 余震','功能码：I+G','诊断码 T/H/Y']){
    assert.match(inspect('快点。〔'+code+'〕').错误.join(),/诊断标记.*L6/);
  }
  for(const s of ['A区。','【A】','[H]','C 口。','T 恤。','I love you.','【C 推拉】','【A 触发行动前】','你选A还是B？']){
    assert.doesNotMatch(inspect(s).错误.join(),/诊断标记/);
  }
  assert.match(auditScreenplayQuality(sample.replace('她抓住','【功能码：G】她抓住')).错误.join(),/诊断标记.*L5/);
  const mixed=sample.replace('她抓住船票。\n','**0–4s** [动作默演 1s] 【功能码：G】她抓住船票。');
  assert.match(auditScreenplayQuality(mixed).错误.join(),/诊断标记.*L5/);
  assert.doesNotMatch(inspect('等等。<!--【功能码：G】-->').错误.join(),/诊断标记/);
  assert.doesNotMatch(inspect('等等。**旁人〔有声弹幕〕**【功能码：G】').错误.join(),/诊断标记/);
  assert.doesNotMatch(auditScreenplayQuality(sample.replace('叫住船家','[功能码:G]叫住船家')).错误.join(),/诊断标记/);
});

const marked=(adaptations,script=sample,finalDraft=true)=>auditScreenplayQuality(script,{adaptations,targetSec:8,finalDraft});
const item={分级:'S2',行号:'L6-9',单段快剪秒:3};
test('改编清单逐区间对照已标 S1 删除与 L1 微补，兼容换列，不能拿相邻行顶替', () => {
  for(const entry of [{分级:'S1',行号:'L1至L5'},{分级:'L1',行号:'L10'}]){
    assert.deepEqual(marked([entry]).错误,[]);
    assert.match(marked([{...entry,行号:'L11–12'}]).错误.join(),/处理不符/);
    assert.match(marked([{...entry,行号:'L13'}]).错误.join(),/未登记/);
    assert.match(marked([entry],sample.split('## 原著')[0]).错误.join(),/未登记/);
  }
  for(const 行号 of ['L9–L6','L0','L2-2.5','L1至L50x','L999999999999999999999']){
    assert.match(marked([{...item,行号}]).错误.join(),/行号/);
  }
  assert.match(marked([item],sample.replace('S2 剪','S2不剪')).错误.join(),/处理不符/);
  assert.match(marked([item],sample.replace('压缩转场','')).错误.join(),/缺理由/);
  assert.match(marked([item],sample.replace('L10 |','L6–L9 |')).错误.join(),/不唯一/);
  assert.equal(marked([item],sample.replace('S2 剪','保留'),false).状态,'passed');
  assert.match(marked([item],sample.replace('S2 剪','保留'),false).警告.join(),/处理不符/);
});

test('S2 单段快剪常用秒数提示，不作硬门槛，时间跳切和潜台词沿用原规则', () => {
  for(const 单段快剪秒 of [3,3.1,12])assert.deepEqual(marked([{...item,单段快剪秒}]).错误,[]);
  for(const 单段快剪秒 of [2.999,12.001])assert.match(marked([{...item,单段快剪秒}]).警告.join(),/快剪/);
  for(const 单段快剪秒 of [null,'',true,0,-1,Infinity,'3s'])assert.match(marked([{...item,单段快剪秒}]).错误.join(),/单段快剪/);
  assert.deepEqual(marked([{行号:'L6–L9',分级:'S2'}]).错误,[]);
});

test('S3 与跨集改动查两套不同方案及确认记录，比例仅作线索，任何记录均不自动签发', () => {
  const request={行号:'L11–12',分级:'S3',方案:['留人','留事'],确认记录:'回执 23'};
  const check=p=>marked([{...request,...p}]);
  assert.match(check({}).警告.join(),/人工核对.*确认/);
  for(const 方案 of [[],['甲'],['甲',' 甲 '],['待补','乙'],['甲',42],['甲','甲。']]) assert.match(check({方案}).错误.join(),/两套/);
  for(const 确认记录 of [true,undefined,'','待填','待确认','主创未确认','待确认。','待定。','无。','已确认','—','未获主创确认','待主创拍板','尚未得到批准']) assert.match(check({确认记录}).错误.join(),/确认记录/);
  const change=改幅百分比=>check({分级:'L2',改幅百分比,方案:undefined,确认记录:undefined});
  for(const p of [0,19.9,20])assert.deepEqual(change(p).错误,[]);
  for(const p of [20.1,100])assert.deepEqual(change(p).错误,[]);
  for(const p of [-1,101,false,'20%',Infinity,null])assert.match(change(p).错误.join(),/改幅百分比/);
});

test('L3 复核依据要有总纲定位或明确连续章号，缺方案和记录不放行', () => {
  const item={分级:'L3',行号:'L14',方案:['保留限制','核实上限'],确认记录:'原稿审阅 5'};
  const check=复核依据=>marked([{...item,复核依据}]);
  for(const x of [{总纲:'第六节'},{后续章:[5,6,7]},{后续章:[1,2]},{后续章:[11,12,13,14,15]}])assert.deepEqual(check(x).错误,[]);
  for(const x of [null,{},true,{总纲:'待补'},{后续章:[]},{后续章:[1,1,2]},{后续章:[1,2,0]},{后续章:[1,3]}]){
    assert.match(check(x).错误.join(),/复核依据/);
  }
  assert.match(marked([{...item,复核依据:{总纲:'第六节'},方案:[]}]).错误.join(),/两套/);
});

test('定稿命令与流式预检共用同一份改编判定，拒绝畸形清单和项目外路径', t => {
  const {dir,run}=fixture(t);
  const cli=()=>run(['--正式定稿','--目标时长','8','--改编清单','改编.json']);
  fs.writeFileSync(path.join(dir,'改编.json'),JSON.stringify([item]));
  assert.equal(cli().成功,true);
  const bad=[{...item,单段快剪秒:0}];
  fs.writeFileSync(path.join(dir,'改编.json'),JSON.stringify(bad));
  const batch=inspectDraft({专项:'编剧',script:sample,adaptations:bad,finalDraft:true,targetSec:8});
  assert.deepEqual(cli().结果.错误,batch.错误);
  assert.match(batch.错误.join(),/单段快剪/);
  for(const entries of [[{...item,分级:'S12'}],null,42,{},[null],['S1']])assert.match(marked(entries).错误.join(),/改编清单/);
  assert.equal(run(['--改编清单','../清单.json']).成功,false);
});

test('定稿批检实跑 JSONL 混流，沿用样板原词、题头范围，拒绝无效拍板文本和占位总纲', () => {
  const cli=fileURLToPath(new URL('../入口/专项预检.mjs',import.meta.url));
  const source=sample.replace('S2 剪','S2 压缩转场').replace('L1因果修补','L1 逻辑微补');
  const request={专项:'编剧',script:source,finalDraft:true,targetSec:8,
    adaptations:[item,{行号:'L10',分级:'L1'}]};
  const decision={分级:'S3',行号:'L8',方案:['移到下集','删掉支线'],确认记录:'主创未确认'};
  const cases=[request,{...request,targetSec:null},{...request,adaptations:[decision]},
    {...request,adaptations:[{...decision,分级:'L3',确认记录:'回执 123',复核依据:{总纲:'有'}}]},
    {...request,script:source.replace('L1–L50','L1–L7')},{...request,finalDraft:false,targetSec:null},request];
  const result=spawnSync(process.execPath,[cli],{input:cases.map((c,i)=>JSON.stringify({id:String(i),...c})).join('\n'),
    encoding:'utf8',windowsHide:true});
  assert.equal(result.status,1);
  const rows=result.stdout.trim().split(/\r?\n/u).map(JSON.parse);
  assert.deepEqual(rows.map(x=>x.状态),['prechecked','blocked','blocked','blocked','blocked','prechecked','prechecked']);
  assert.doesNotMatch(rows[0].警告.join(),/处理方式需核对/);
  for (const [i,issue] of [/目标时长/,/确认记录/,/复核依据/,/题头/].entries()) assert.match(rows[i+1].错误.join(),issue);
  assert.match(rows[5].警告.join(),/未核目标时长/);
  assert.deepEqual(rows[6].指标,rows[0].指标);
});

test('定稿核取材行、补桥与跨集去向，注释不掩盖越界，普通重排无需改幅审批',()=>{
  const full=sample.replace('L1–L50','L1–L50（过渡段）');
  assert.deepEqual(marked(undefined,full).错误,[]);
  for(const [source,pattern] of [
    [full.split('## 原著')[0],/缺原著对照/u],
    [full.replace('L1–L50','L1–L8'),/超出题头/u],
    [full.replace('场1 抓票','场99 撕票'),/不存在的场次/u],
    [full.replace('场1 抓票','……'),/缺补桥/u],
    [full.replace('场1 抓票','交 EP02 开场'),/跨集挪位/u],
    [full.replace('L1–L50','待商定'),/可核的全书行号/u]
  ])assert.match(marked(undefined,source).错误.join(),pattern);
});

test('原著对照表兼容 S3/L3 拍板词，并与改编清单双向防漏防降级', () => {
  const s3Table = sample.replace('S2 剪', 'S3删').replace('L1因果修补', 'L3重构');
  const s3Draft = marked(undefined, s3Table, false);
  assert.doesNotMatch(s3Draft.警告.join(), /处理方式需核对/u);
  assert.match(s3Draft.警告.join(), /S3拍板.*改编清单/u);
  assert.match(s3Draft.警告.join(), /L3拍板.*改编清单/u);

  const s3FinalMissing = marked(undefined, s3Table, true);
  assert.match(s3FinalMissing.错误.join(), /S3拍板.*改编清单/u);
  assert.match(s3FinalMissing.错误.join(), /L3拍板.*改编清单/u);

  const s3FinalOk = marked([
    { 分级: 'S3', 行号: 'L6–L9', 方案: ['留人', '留事'], 确认记录: '主创回执 201' },
    { 分级: 'L3', 行号: 'L10', 方案: ['保规则', '改前提'], 确认记录: '主创回执 202', 复核依据: { 总纲: '第三节' } },
  ], s3Table, true);
  assert.deepEqual(s3FinalOk.错误, []);

  // 防止同一区间把 S3 偷写成 S1删
  const downgraded = marked([
    { 分级: 'S3', 行号: 'L1–L5', 方案: ['留人', '留事'], 确认记录: '主创回执 203' },
  ], sample, true);
  assert.match(downgraded.错误.join(), /不可降级标为 S1删/u);
});
