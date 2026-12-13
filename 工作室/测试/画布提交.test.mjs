import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripMigratedVgNodes, commitFileBatchAtomically, runBuildPipeline } from '../源码/分集派生与核验.mjs';
import { 刷新画布预览, 构建原片索引 } from '../源码/画布预览.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'canvas-write-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('迁移在调用远端前验快照，空稿返回后拒绝改动过的原画布', t => {
  const toonsDir = fixture(t);
  const file = path.join(toonsDir,'EP02.json');
  const graph = {toonflowCanvas:true,nodes:[
    {id:'vg',type:'remote-videoGenerationNode',data:{label:'EP2-SEG05｜短片',duration:12,
      prompt:'晴空',model:'["newApiVideo","seedance2.5-720-max"]'}},
  ],edges:[]};
  fs.writeFileSync(file,JSON.stringify(graph));
  const newer = JSON.stringify({...graph,name:'并发改名'});
  let calls = 0;
  function run(memoryCanvases) {
    return runBuildPipeline({
      toonsDir, files:[{ep:'ep2',title:'EP2',file:'EP02.json'}],
      updateExisting:true, workspaceId:'test', stripToonflowVg:true, memoryCanvases,
      oiioii(args) {
        if (++calls === 1) fs.writeFileSync(file,newer);
        if (args[0] === 'points') return { ok:true,data:{points:100} };
        if (args[1] === 'assets') return { ok:true,data:{assets:[
          {assetId:'asset-ep2-seg05',status:'empty',title:'EP2-SEG05｜短片'},
        ]} };
        return {ok:true,data:{}};
      },
    });
  }
  assert.throws(() => run(null), /写前校验/u);
  assert.throws(() => run(file), /独立/u);
  assert.equal(calls,0);
  assert.throws(() => run(graph), /画布发生变化/u);
  assert.ok(calls > 0);
  assert.equal(fs.readFileSync(file,'utf8'),newer);
});

function migration(t, {create, remote = [], previous, status = true} = {}) {
  const toonsDir = fixture(t), file = path.join(toonsDir,'EP01.json');
  const resultPath = path.join(toonsDir,'result.json');
  if (previous) fs.writeFileSync(resultPath,JSON.stringify(previous));
  const graph = {nodes:['01','02'].map(n => ({
    id:'vg-ep01-s'+n, type:'remote-videoGenerationNode',
    data:{label:'EP01-S'+n, duration:12, prompt:'晴空', model:'["newApiVideo","seedance2.5-720-max"]'},
  })),edges:[]};
  graph.nodes.push({id:'slot-vg-ep01-s01',type:'remote-textNode',data:{label:'已有备注'}});
  fs.writeFileSync(file,JSON.stringify(graph));
  const updates = [];
  let created = false;
  const run = () => runBuildPipeline({
    toonsDir, resultPath, idempotencyKey:'replay', workspaceId:'ws', stripToonflowVg:true,
    files:[{ep:'ep1',title:'EP1',file:'EP01.json'}], memoryCanvases:graph, updateExisting:!create,
    oiioii(args) {
      if (args[0] === 'points') return {ok:true,data:{points:10}};
      if (args[1] === 'assets') return {ok:status,data:{assets:create && !created ? [] : remote}};
      if (args[2] === 'create') {
        const {nodes} = JSON.parse(fs.readFileSync(args[args.indexOf('--input')+1],'utf8'));
        created = true;
        return {ok:true, data:{nodes:create(nodes.map(({client_id},i) => ({client_id,asset_id:'a'+i})))}};
      }
      if (args[3] === 'update') updates.push(args[4]);
      return {ok:true,data:{}};
    },
  });
  return {run,updates,graph,read:() => JSON.parse(fs.readFileSync(file,'utf8'))};
}

const remoteDrafts = [0,1].map(i => ({assetId:'a'+i,status:'empty',title:'EP01-S0'+(i+1)}));

test('迁移同集多镜回片槽位不重号，保留既有备注', t => {
  const {run,read} = migration(t,{create:rows => rows,remote:remoteDrafts});
  assert.equal(run().strippedFromToonflow.strippedCount,2);
  const nodes = read().nodes;
  assert.equal(nodes.length,3);
  assert.equal(new Set(nodes.map(n => n.id)).size,3);
  assert.equal(nodes.find(n => n.id === 'slot-vg-ep01-s01').data.label,'已有备注');
});

test('迁移在创建回执漏报、重复、错配或缺少远端草稿时保留全部原节点', t => {
  for (const create of [()=>[], ([a])=>[a], ([a,b])=>[a,a,b], ([a,b])=>[a,{...b,asset_id:a.asset_id}],
    ([a,b])=>[a,{...b,asset_id:' '}], ([a,b])=>[{...a,asset_id:b.asset_id},{...b,asset_id:a.asset_id}]]){
    const {run,read,graph} = migration(t,{create,remote:remoteDrafts});
    assert.throws(run,/资产编号|草稿|其他镜头/u);
    assert.deepEqual(read(),graph);
  }
  const missing = migration(t,{create:rows=>rows,remote:[]});
  assert.throws(missing.run,/草稿|资产编号/u);
  assert.deepEqual(missing.read(),missing.graph);
});

test('迁移更新只移动已确认空草稿，跳过在途，拒绝旧账占位与不唯一目标', t => {
  const old = {workspaceId:'ws',mapping:[{toonflowNodeId:'vg-ep01-s01',oiioiiAssetId:'old',client_id:'ep1_n1'}]};
  for (const opts of [{previous:old}, {remote:[remoteDrafts[0],{...remoteDrafts[0],assetId:'b0'}]},
    {remote:remoteDrafts,status:false}, {previous:{...old,workspaceId:'other'},remote:remoteDrafts}]) {
    const f = migration(t,opts);
    assert.throws(f.run,/草稿|工作区|匹配/u);
    assert.deepEqual(f.updates,[]);
    assert.deepEqual(f.read(),f.graph);
  }
  const fresh = migration(t,{remote:[{...remoteDrafts[0],status:'running'},remoteDrafts[1]]});
  assert.equal(fresh.run().strippedFromToonflow.strippedCount,1);
  assert.deepEqual(fresh.updates,['a1']);
  assert.ok(fresh.read().nodes.some(n=>n.id==='vg-ep01-s01'));
});

test('迁移先核全批画布，后一张快照缺失时前一张也不动', t => {
  const toonsDir = fixture(t);
  const graph = {nodes:[{id:'vg',type:'remote-videoGenerationNode',data:{label:'EP1-SEG01'}}],edges:[]};
  const mapping = ['A.json','B.json'].map(toonflowCanvas => {
    fs.writeFileSync(path.join(toonsDir,toonflowCanvas),JSON.stringify(graph));
    return {toonflowCanvas,toonflowNodeId:'vg',seg:'EP1-SEG01',oiioiiAssetId:'asset-'+toonflowCanvas};
  });
  const memoryCanvases = {'A.json':graph};
  const strip = () => stripMigratedVgNodes({toonsDir,mapping,memoryCanvases});
  assert.throws(strip,/写前校验/u);
  for (const {toonflowCanvas} of mapping) {
    assert.equal(fs.readFileSync(path.join(toonsDir,toonflowCanvas),'utf8'),JSON.stringify(graph));
  }
  memoryCanvases['B.json'] = graph;
  assert.equal(strip().strippedCount,2);
});

test('批量写入撤回本批已落盘项，保留冲突项的新内容', t => {
  const dir = fixture(t);
  const a = path.join(dir,'a.json'), b = path.join(dir,'b.json');
  fs.writeFileSync(a,'旧');
  assert.throws(() => commitFileBatchAtomically([
    {targetPath:a,content:'新'}, {targetPath:b,content:'画布',expectedSha256:null},
  ], {onBeforeCommitStep:({index}) => { if (index === 1) fs.writeFileSync(b,'同期创建'); }}),/画布.*变化/u);
  assert.equal(fs.readFileSync(a,'utf8'),'旧');
  assert.equal(fs.readFileSync(b,'utf8'),'同期创建');
  assert.deepEqual(fs.readdirSync(dir).sort(),['a.json','b.json']);
});

test('刷新预览只在改写既有画布时要求独立快照，演练、无变更和新建均免', t => {
  const dir = fixture(t), sub = path.join(dir,'Toonflow','回片');
  fs.mkdirSync(sub,{recursive:true});
  const refresh = req => 刷新画布预览({dir,id:'PJTEST'},{工作区:'Toonflow',...req});
  fs.writeFileSync(path.join(sub,'a.mp4'),'stub');
  assert.equal(refresh().新建画布数,1);
  assert.equal(refresh().新增挂载节点数,0);
  const file = path.join(sub,'00 预览.json'), before = fs.readFileSync(file,'utf8');
  fs.writeFileSync(path.join(sub,'b.mp4'),'stub');
  assert.equal(refresh({演练:true}).更新画布数,1);
  assert.throws(() => refresh(),/内存画布/u);
  assert.throws(() => refresh({内存画布:path.relative(dir,file)}),/独立/u);
  assert.throws(() => refresh({内存画布:{nodes:[],edges:[]}}),/写前校验/u);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  fs.writeFileSync(path.join(dir,'读回.json'),JSON.stringify({'回片/00 预览.json':JSON.parse(before)}));
  assert.equal(refresh({内存画布:'读回.json'}).更新画布数,1);
  assert.equal(refresh().新增挂载节点数,0);
});

test('下游预览和原片索引的默认输出也不能写入冻结快照', t => {
  const dir = fixture(t), ctx = {dir,id:'PJTEST'};
  const frozen = path.join(dir,'冻结快照'), clips = path.join(frozen,'02_回片');
  fs.mkdirSync(clips,{recursive:true});
  assert.throws(() => 构建原片索引(ctx,{工作区:frozen}), /禁止覆写项目主源或冻结快照/u);
  fs.writeFileSync(path.join(clips,'a.mp4'),'stub');
  assert.throws(() => 刷新画布预览(ctx,{工作区:'冻结快照'}), /禁止覆写项目主源或冻结快照/u);
  assert.deepEqual(fs.readdirSync(frozen),['02_回片']);
  assert.deepEqual(fs.readdirSync(clips),['a.mp4']);
});

test('刷新预览不改非画布的 00 文件，也不留下前面目录的半批结果', t => {
  const dir = fixture(t);
  for (const name of ['A','B']) {
    const sub = path.join(dir,'Toonflow',name);
    fs.mkdirSync(sub,{recursive:true});
    fs.writeFileSync(path.join(sub,'a.mp4'),'stub');
  }
  const file = path.join(dir,'Toonflow','B','00 清单.json');
  fs.writeFileSync(file,'{"清单":true}');
  assert.throws(() => 刷新画布预览({dir,id:'PJTEST'},{工作区:'Toonflow'}), /画布/u);
  assert.equal(fs.readFileSync(file,'utf8'),'{"清单":true}');
  assert.deepEqual(fs.readdirSync(path.join(dir,'Toonflow','A')),['a.mp4']);
});
