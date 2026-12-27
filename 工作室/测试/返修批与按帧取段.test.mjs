import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { roughPass,roughSeconds,recommendRoughPass } from '../源码/声画试排.mjs';
import { 初始化,运行项目 } from '../源码/项目.mjs';
import { 登记,保存,采用版本 } from '../源码/资产.mjs';
import { verifyAdoptedShotsAgainstTargets, loadAdoptedEpisodeManifests, loadHeldDrafts, resolveShotAssetMediaRefs } from '../源码/分集派生与核验.mjs';
import { loadAdoptedEpStoryboardItems } from '../源码/导演体检.mjs';
import { SHA } from '../源码/存储.mjs';
import { isShotSegment,episodeScope, describeScope, bindHeldDraft, matchesHeldRecord,readDialogueScope } from '../源码/分集批次.mjs';
import { planRepairBatch, planOmniBatch, 派生采用分集产物 } from '../源码/分集派生与核验.mjs';
import { checkHandoffSheets, compileOiiOiiPromptTags, matchHeldRemote, checkOiioiiManifestAndRemote } from '../源码/同步检查.mjs';
import { linkOutputs } from '../源码/分集核对.mjs';
import {readAdoptedEditorialHandoff} from '../源码/后期/采用版剪辑交接.mjs';
import { frameCandidates, assembleFrameCuts } from '../源码/后期/按帧取段.mjs';
import { inspectRepairs, summarizeAttempts } from '../源码/返修决策.mjs';
import { inspectOiiModePlan } from '../源码/视频内容路由.mjs';
import { normalizeManifestShot, resolveEpisodeShotVideoRoute } from '../源码/分集派生与核验.mjs';

test('只试一轮高危接点，居中插镜的 11.5 秒按拟剪帧测，缺时长不拿整条替代',()=>{
  const shots=Array.from({length:14},(_,i)=>({seg:'S'+(i+1),hud:[],duration:15}));
  assert.deepEqual(recommendRoughPass(shots),[]);
  assert.equal(roughSeconds(shots[0]),null);
  shots[0].editSec=1;shots[1].editSec=6;shots[2].editFrames=132;shots[3].take=2;
  assert.equal(roughSeconds(shots[2]),null);
  assert.equal(roughSeconds({...shots[2],fps:30}),4.4);
  const risk={from:'S1',to:'S4',reason:'动作中断'};
  const [r]=roughPass(shots,[risk],24);
  assert.equal(r.betweenSec,11.5);
  assert.equal(r.estimatedSec,14.5);
  assert.throws(()=>roughPass(shots,[risk,risk]),/重复/);
  assert.throws(()=>roughPass(shots,[risk,risk,risk,risk]),/1–3/);
  for (const i of [0,4,8,12])shots[i].directing={risk:'换手'};
  assert.equal(recommendRoughPass(shots).length,3);
  const partial=[{seg:'S02'},{seg:'S04',mode:'frame2Video'}];
  const local=()=>recommendRoughPass(partial,null,{partial:true})[0];
  assert.deepEqual([local().from,local().to],['S04','S04']);
  partial[1].refs=[{from:'S02'}];
  assert.deepEqual([local().from,local().to],['S02','S04']);
});
test('返修先保好段，缺账不推零，两败改名仍拆，视频参考不可充当平台实选编辑',t=>{
  const {ctx,source,child,parent}=fixture(t);
  const r={seg:parent,recordId:'r',result:'failed',track:'B',source,channel:'渠道甲',unit:'积分',settled:true,charged:10,retry:false};
  const b={...r,recordId:'b',planId:'换名',retry:true};
  const fix={from:parent,scope:'local',openFilm:'绕剪后看不清开锁动作',sourceSha256:source.sha256,badWindowSec:[1,3]};
  const check=(repair,priorTakes=[r],duration=3)=>inspectRepairs(ctx,{episode:'EP30',shots:[{seg:child,duration,repair}],priorTakes},
    {pending:[child]},()=>({hasVideo:true,duration:7})).join();
  assert.match(check(fix,[]),/条次/);
  assert.match(check(fix,[r],7),/短于原片/);
  assert.equal(check(fix,[r],4),'');
  assert.match(check(fix,[{...r,track:'A',result:''}]),/条次/);
  assert.match(check({...fix,openFilm:''}),/OpenFilm/);
  assert.match(check({...fix,scope:'full'}),/禁止整条/);
  assert.match(check({...fix,scope:'local',badWindowSec:[0,7]}),/覆盖整条/);
  const full={...fix,scope:'full',badWindowSec:[0,7]};
  assert.match(check(full),/整条不可用理由/);
  const reason={...full,allUnusable:'全段道具拿反，无法绕剪'};
  assert.equal(check(reason),'');
  assert.match(check({...reason,badWindowSec:[-1,9]}),/坏窗/);
  assert.match(check({...reason,openFilm:'未试'}),/OpenFilm/);
  assert.match(check(fix,[r,b]),/拆短/);
  assert.equal(check({...fix,scope:'split'},[r,b]),'');
  const stats=summarizeAttempts([r,b,{...r,recordId:'free',charged:0},{...b,recordId:'c',unit:'元',channel:'乙'},{settled:false}]);
  assert.equal(stats.unknown,1);
  assert.deepEqual(stats.groups.map(s=>s.retryRate),[0.5,1]);
  assert.throws(()=>summarizeAttempts([r,r]),/重复/);
  for (const refs of [[],[{mediaType:'video',rel:source.path,sha256:source.sha256}]]) {
    const shot={contentProfile:'视频局改',mode:'text2Video',duration:5,refs};
    assert.match(inspectOiiModePlan(shot).errors.join(),/OpenFilm/);
    assert.equal(resolveEpisodeShotVideoRoute(shot).platform,'edit_pending');
  }
});

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'repair-seq-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=(name,s=name)=>{fs.writeFileSync(path.join(dir,name),s);return {path:name,sha256:SHA(s)};};
  const source=file('first.mp4'), other=file('other.mp4');
  const parent='EP30-S01',child='EP30-S02',seg='EP30-S03';
  const ref={role:'过程',rel:'asset.png',mediaType:'image',sha256:file('asset.png').sha256};
  const shot={seg,mode:'omni2Video',refs:[ref],prompt:'@图片1 起身',targetChannel:'oiioii',duration:6,ratio:'9:16',resolution:'720p'};
  const node={seg,type:'video',assetId:'hold',client_id:'one',hasVideo:false,status:'empty',title:seg+'｜起身'};
  const version='X-EP-018@1.0.0',uris=['hogi://image/1.png'],hashes=[ref.sha256];
  const metadata={title:node.title,'agentGen.duration':6,'agentGen.resolution':'720p','agentGen.aspectRatio':'9:16',
    'agentGen.modelVersion':'happywan','agentGen.referenceImages':JSON.stringify(uris),'agentGen.prompt':compileOiiOiiPromptTags(shot.prompt,uris)};
  const remoteHash=(p,u)=>SHA(compileOiiOiiPromptTags(p,u)),promptHash=remoteHash(shot.prompt,uris);
  const draftNode={workspace:'ws',version,mode:shot.mode,model:'happywan',status:'empty',ratio:'9:16',resolution:'720p',title:node.title,uris,hashes};
  const report={项目编号:'X',模式:'live',状态:'checked',核验采用版本:[version],
    已核镜头:[{seg,采用版本:version,去向:'oiioii',画布或目录:'earlier',提示词SHA256:SHA(shot.prompt),时长秒:6}],
    OiiOii明细:[{seg:'earlier/'+seg,assetId:'hold',status:'empty',matched:true,remoteDuration:6,remotePromptHash:promptHash,promptHash,draftNode}]};
  const item={shot,seg,node,version,online:file('report.json',JSON.stringify(report))};
  const data={episode:'EP30',pendingShots:[child],verifiedUpstream:[{seg:parent,status:'generated',file:source,recordId:'r',assetId:'returned'}],
    separateBatches:[item],shots:[{...shot,seg:parent},{...shot,seg:child,refs:[{...ref,from:parent,sourceVideo:source.path}]}]};
  const ctx={dir,id:'X'};
  const ep={episode:data.episode,ownerTag:'X-EP-018@1.0.1',assetId:'X-EP-018',script:{sha256:SHA('script')},oiioiiDir:'now',shots:data.shots,scope:episodeScope(data)};
  const bind=(override={})=>bindHeldDraft({ctx,ep,item,original:{shots:[shot],oiioii_dir:'earlier'},toonsDir:dir,remoteHash,
    shot:{...shot,oiioiiPrompt:shot.prompt,oiioiiSha256:SHA(shot.prompt),videoRoute:{platform:'oiioii',model:'happywan'}},...override});
  return {dir,source,other,ctx,seg,parent,child,data,ep,bind,item,metadata,node};
}

test('整集、执行稿与本批待拍各算各的。旧片只登记时长不能充作实听',t=>{
  const {dir,data,child,parent,source}=fixture(t);
  const write=(name,text)=>{
    fs.writeFileSync(path.join(dir,name),text);
    return {path:name,sha256:SHA(text)};
  };
  const lines=['## 场 1｜夜','**甲〔开口〕** 别走。','**甲〔开口〕** 等等。','**乙〔开口〕** 为什么？'];
  data.fullScript=write('full.md',lines.join('\n'));
  data.script=write('part.md',[lines[0],lines[2],lines[3]].join('\n'));
  data.dialogues=[
    {lineNo:2,seg:'EP30-S09',speaker:'甲',spoken:'别走。'},
    {lineNo:3,seg:parent,speaker:'甲',spoken:'等等。'},
    {lineNo:4,seg:child,speaker:'乙',spoken:'为什么？'},
  ];
  data.retainedClips=[{id:'S09'}];
  const read=()=>readDialogueScope(dir,data,episodeScope(data));
  const r=read();
  assert.deepEqual(r.上游行,[2]);
  assert.deepEqual([r.整集,r.执行稿,r.本批待拍,r.已回待核,r.旧片待核,r.有实听记录],[3,2,1,1,1,0]);
  const sound={frames:[0,48],heardFrames:[5,42],heardSha256:source.sha256,heardBy:'审者'};
  data.editorialHandoff={fps:24,frameCuts:[{seg:parent,source,sound}],beats:[{scriptRef:'L3',channels:['sound'],shotIds:[parent],
    protectedSources:[{sha256:source.sha256,channel:'sound',windowSec:[.4,1.5]}]}]};
  assert.equal(read().有实听记录,1);
  sound.heardFrames=[0,35];
  assert.equal(read().有实听记录,0);
  data.dialogues[1].spoken='新句';
  assert.equal(read().未定位,1);
  assert.deepEqual(read().上游行,[]);
  data.dialogues[1].spoken='等等。';
  data.script=write('part.md',[lines[0],lines[2],lines[2],lines[3]].join('\n'));
  assert.deepEqual(read().上游行,[]);
  fs.appendFileSync(path.join(dir,'full.md'),'漂移');
  assert.match(read().摘要,/待核/);
});

test('单集返修把已回、待拍、留置、等待父镜分别投影，拒绝偷换为首批',t=>{
  const {ep,data,child,parent,seg}=fixture(t);
  const manifests={episodeFilter:'EP30',episodes:[ep],standaloneShots:[]};
  assert.deepEqual([...planRepairBatch(manifests).included],[child]);
  assert.throws(()=>planOmniBatch(manifests,true),/返修/);
  ep.shots[0].refs=[{from:'EP30-S00'}];
  assert.deepEqual([...planRepairBatch(manifests).included],[child]);
  const waiting={seg:'EP30-S04',refs:[{from:parent}]};
  for(const k of ['file','path','asset_id','assetId'])
    assert.throws(()=>episodeScope({...data,deferredShots:[{...waiting,refs:[{from:parent,[k]:'预制'}]}]}),/未绑定实图/);
  const desc=describeScope(episodeScope({...data,deferredShots:[waiting]}));
  assert.deepEqual(desc.已回上游,[parent]);
  assert.equal(desc.串行待取[0].镜号,waiting.seg);
  assert.equal(desc.独立留置[0].镜号,seg);
  for(const patch of [{pendingShots:[parent]},{pendingShots:[]},{pendingShots:[child,seg]},
    {pendingShots:['EP31-S03']},{deferredShots:[{...waiting,refs:[{from:child,rel:'预制'}]}]},
    {verifiedUpstream:[{...data.verifiedUpstream[0],recordId:null}]}]) assert.throws(()=>episodeScope({...data,...patch}));
  const rows=[{seg:parent,change:'changed',linkedFrom:[]},{seg:child,change:'same',linkedFrom:[]}];
  linkOutputs(rows,new Map(data.shots.map(raw=>[raw.seg,{raw}])));
  assert.deepEqual(rows[1].linkedFrom,[parent]);
});

test('返修批按项目实际分流接受渠道别名，单端和越界镜仍阻断', t => {
  const { ep, child } = fixture(t);
  const shot = ep.shots.find(s => s.seg === child);
  const plan = policy => planRepairBatch({ episodeFilter:'EP30', episodes:[ep], standaloneShots:[] }, policy);
  for (const targetChannel of ['oiioii', 'happywan', 'oiioii_happywan']) {
    shot.targetChannel = targetChannel;
    assert.deepEqual([...plan({oiioiiPrimaryModel:'happywan-prime'}).included], [child]);
    assert.throws(() => plan({enableOiiOii:false}), /返修批/);
    assert.throws(() => plan({oiioiiMaxDurationSec:5}), /返修批/);
  }
  for (const targetChannel of ['toonflow', '未知渠道']) {
    shot.targetChannel = targetChannel;
    assert.throws(() => plan(), /返修批/);
  }
});

test('返修批只在空目录或同版双台账派生，残缺、错版及写前变化均保留原件', t => {
  const {dir:root} = fixture(t), project = 'PJREPAIR', seg = 'EP01-S02', name = 'OiiOii_EP01_fix';
  初始化(root,{项目:project,名称:'旧桥'});
  运行项目(root,project,true,ctx=>{
    const {资产编号:id}=登记(ctx,{类型:'EP',标题:'第1集',幂等键:'repair'});
    const script={path:'执行稿.md',sha256:SHA('旧桥')};
    fs.writeFileSync(path.join(ctx.dir,script.path),'旧桥');
    const data={episode:'EP01',script,oiioii_dir:name,pendingShots:[seg],
      shots:[{seg,prompt:'屋檐滴水',duration:6,targetChannel:'oiioii_happywan',mode:'text2Video'}]};
    保存(ctx,{资产编号:id,版本号:'1.0.0',资产正文对象:{project_id:project,asset_id:id,type:'EP',version:'1.0.0',refs:[],data}});
    采用版本(ctx,{资产编号:id,版本号:'1.0.0',依据:'隔离测试'});
    const derive = hook => 派生采用分集产物(ctx,{资产:id,_onBeforeCommitStep:hook});
    const toonsDir=path.join(ctx.dir,'生产过程','制作准备','Toonflow工作区'), dir=path.join(toonsDir,name);
    fs.mkdirSync(dir,{recursive:true});
    const dr=path.join(dir,'oiioii_drafts_result.json'), comp=path.join(dir,'oiioii_composition.json');
    const read = f=>JSON.parse(fs.readFileSync(f,'utf8'));
    const verify=()=>verifyAdoptedShotsAgainstTargets({ctx,toonsDir,oiioiiDir:dir,batch:'返修批',
      manifests:loadAdoptedEpisodeManifests(ctx,{episodeFilter:'EP01'}),
      syncReport:{模式:'offline',OiiOii明细:[{seg:name+'/'+seg,status:'empty',matched:true}]}});
    assert.equal(derive().OiiOii镜数,1);
    assert.equal(derive().状态,'ready');
    assert.deepEqual(verify().errors,[]);
    const original=[read(dr),read(comp)];
    const snapshot=()=>fs.readdirSync(dir).map(f=>[f,fs.readFileSync(path.join(dir,f),'utf8')]);
    for (const [file,other] of [[comp,dr],[dr,comp]]) {
      const value=read(file);
      for (const patch of [{derivedFrom:'另一版'}, {derivedFrom:undefined}, file===dr ? {mapping:[]} : {nodes:[]}]) {
        fs.writeFileSync(file,JSON.stringify({...value,...patch}));
        const before=snapshot();
        assert.throws(()=>derive(),/返修批目录/);
        assert.deepEqual(snapshot(),before);
        assert.equal(verify().ok,false);
      }
      fs.unlinkSync(file);
      const before=snapshot();
      assert.throws(()=>derive(),/返修批目录残缺/);
      assert.ok(fs.existsSync(other));
      assert.deepEqual(snapshot(),before);
      fs.writeFileSync(file,JSON.stringify(value));
    }
    assert.throws(()=>derive(({targetPath})=>{
      if (targetPath===dr) fs.writeFileSync(dr,'外部刚写入');
    }),/返修批台账.*变化/);
    assert.equal(fs.readFileSync(dr,'utf8'),'外部刚写入');
    assert.deepEqual(read(comp),original[1]);
    fs.unlinkSync(dr);
    fs.unlinkSync(comp);
    assert.throws(()=>derive(),/返修批目录残缺/);
  });
});

test('独立留稿精确命中原目录或归档副本才可单列，云端陌生空稿仍拦',t=>{
  const {bind,item,metadata,node,dir}=fixture(t);
  const proof=bind();
  const rec={...proof,clientId:node.client_id,refLocalPaths:proof.rels,promptSha256:proof.localHash};
  assert.ok(matchesHeldRecord(rec,proof));
  for(const patch of [{assetId:'other'},{version:'v'},{workspace:'elsewhere'},{status:'queued'},{recordId:'used'},
    {uris:[]},{hashes:[]},{promptSha256:'drift'}]) assert.equal(matchesHeldRecord({...rec,...patch},proof),false);
  const cloud={...node,metadata};
  assert.ok(matchHeldRemote(proof,[cloud]));
  for(const patch of [{uri:'video'},{assetId:'other'},{status:'running'},{submitted:true},{taskId:17},{task_status:'submitted'},
    {has_result:true},{type:'image'},{metadata:{...metadata,'agentGen.prompt':'drift'}},
    {metadata:{...metadata,'agentGen.referenceImages':'[]'}},{metadata:{...metadata,'agentGen.duration':3}}])
    assert.equal(matchHeldRemote(proof,[{...cloud,...patch}]),false);
  assert.equal(matchHeldRemote(proof,[cloud,cloud]),false);
  const q=checkOiioiiManifestAndRemote({toonsDir:dir,draftsResult:{mapping:[]},composition:{nodes:[]},
    liveAssets:[cloud,{...cloud,assetId:'unknown'}],knownWorkspaceAssetIds:new Set([proof.assetId])});
  assert.match(q.errors.join(),/Unmanaged.*unknown/);
  const stranger=extra=>checkOiioiiManifestAndRemote({toonsDir:dir,draftsResult:{mapping:[]},composition:{nodes:[]},
    liveAssets:[{type:'video',assetId:'extra',...extra}]}).errors.join();
  assert.match(stranger({status:'running',taskId:'x'}),/Unmanaged/);
  assert.match(stranger({status:'empty',submitted:true}),/Unmanaged/);
  assert.equal(stranger({type:'image',status:'running'}),'');
  assert.equal(stranger({status:'generated',hasVideo:true}),'');
  assert.throws(()=>bind({item:{...item,version:'other@1.0.0'}}));
  fs.appendFileSync(path.join(dir,item.online.path),' ');
  assert.throws(()=>bind(),/漂移/);
});

test('同镜旧头和补段五次交织，源出点不取拟剪秒数，声音另保尾字',t=>{
  const {source,other,ctx,dir,parent,child}=fixture(t);
  const old=frameCandidates({episode:'EP30',retainedClips:[{id:'S02',source,frames:[[0,47],[48,118]]}]},{frameConvention:'inclusive'});
  const frameCuts=[{seg:parent,source,frames:[0,9]},{seg:parent,source:other,frames:[1,25]},
    old[0],{seg:parent,source:other,frames:[61,72],take:4},old[1]];
  const sound={source,frames:[0,90],heardFrames:[15,89],heardSha256:source.sha256,heardBy:'主创'};
  frameCuts[0].sound=sound;
  for (const cut of frameCuts.slice(1)) cut.sound='mute';
  const spec={fps:24,editorialIdentity:{episode:30},frameCuts,requiredBeats:[{beatId:'line',shotIds:[parent],
    channels:['sound'],protectedSources:[{channel:'sound',windowSec:[1,3],sha256:source.sha256}]}]};
  const build=()=>assembleFrameCuts({ctx,outProjDir:dir,spec,fps:24,width:1080,height:1920,
    probe:()=>({hasAudio:true,hasVideo:true,fps:24,videoFrames:128,duration:128/24})});
  const result=build();
  delete frameCuts[1].sound;
  assert.throws(build,/同轨重叠/);
  frameCuts[1].sound='mute';
  assert.deepEqual(result.shots.map(x=>x.adoptedShotId),[parent,parent,child,parent,child]);
  assert.deepEqual(result.shots.map(x=>Math.round(x.duration*24)),[9,24,48,11,71]);
  assert.equal(new Set(result.shots.map(x=>x.id)).size,5);
  assert.equal(result.audioTracks.vo_extra[0].out,90/24);
  assert.equal(result.shots[0].video.muted,true);
  assert.deepEqual(result.beatBindings[0].frames,[15,89]); // 纸面保护段外的实听尾字也要带到终审
  for (const patch of [{frames:[1,129]},{seg:'EP31-S02'},{frames:[1.5,10]},{source:{...source,sha256:other.sha256}},
    {sound:{...sound,frames:[0,88]}},{sound:{...sound,source:other}}]) {
    const saved=frameCuts[0];frameCuts[0]={...saved,...patch};assert.throws(build);frameCuts[0]=saved;
  }
});

test('混排内嵌和引用镜，已回上游不代答本批，引用镜同样核返修与竖屏来源',t=>{
  const {dir}=fixture(t);
  const id='PJREPAIR';
  初始化(dir,{项目:id,名称:'补镜'});
  运行项目(dir,id,true,ctx=>{
    const add=(type,title,data,refs=[])=>{
      const {资产编号}=登记(ctx,{类型:type,标题:title,幂等键:title});
      const body={project_id:id,asset_id:资产编号,type,version:'1.0.0',data,refs};
      保存(ctx,{资产编号,版本号:body.version,资产正文对象:body});
      采用版本(ctx,{资产编号,版本号:body.version,依据:'补镜'});
      return {asset_id:资产编号,version:body.version};
    };
    const mediaId=登记(ctx,{类型:'MEDIA',标题:'对应图',幂等键:'对应图'}).资产编号;
    const pinned={asset_id:mediaId,version:'1.0.0',输入标签:'图一'};
    fs.writeFileSync(path.join(ctx.dir,'唯一.png'),'image');
    保存(ctx,{资产编号:mediaId,版本号:pinned.version,资产正文对象:{project_id:id,asset_id:mediaId,type:'MEDIA',version:pinned.version,refs:[],data:{}},
      文件:[{相对路径:'唯一.png',来源相对路径:'唯一.png'}]});
    const ordered=[pinned,{asset_id:'PJREPAIR-CH-011',version:'1.0.0'}, {...pinned,version:'2.0.0'},{file:'三.png'}];
    const refs=resolveShotAssetMediaRefs(ctx,null,{refs:ordered});
    assert.deepEqual(refs,resolveShotAssetMediaRefs(ctx,{body:{refs:ordered}},{}));
    assert.deepEqual(refs.map(r=>r.file),['唯一.png',undefined,'三.png']);
    assert.equal(refs[0].sha256,SHA('image'));
    assert.equal(refs[1].sha256,null);
    const seg='EP01-S02_R2',parent='EP01-S01';
    const file={path:'earlier.mp4',sha256:SHA('earlier')};
    fs.writeFileSync(path.join(ctx.dir,file.path),'earlier');
    const shot=add('SHOT','雨后收手',{段号:'  '+seg+' ',duration:3,画面:'手往回缩',声音:'风声停',ratio:'9:16',
      refs:[{from:parent,role:'首帧',file:'tail.png'}],
      repair:{from:parent,scope:'local',openFilm:'绕剪后动作中断',badWindowSec:[0,1],sourceSha256:file.sha256}});
    const priorTakes=['one','two'].map(recordId=>({seg:parent,track:'B',source:file,recordId,result:'failed'}));
    const ep=add('EP','第1集',{episode:'EP01',shots:[{镜号:' '+parent+' ',prompt:'上游',duration:4},shot.asset_id],
      pendingShots:[seg],verifiedUpstream:[{seg:parent,status:'generated',assetId:'a',recordId:'r',file}],priorTakes},[shot]);
    const manifests=loadAdoptedEpisodeManifests(ctx);
    assert.match(manifests.bindingErrors.join(),/连败两次/);
    assert.deepEqual(manifests.episodes[0].shots.map(r=>r.seg),[parent,seg]);
    const {items}=loadAdoptedEpStoryboardItems(ctx,{assetId:ep.asset_id,manifests});
    assert.deepEqual(items.map(i=>i.seg),[seg]);
    assert.equal(items[0].ratio,'9:16');
    assert.equal(items[0].refs[0].from,parent);
    assert.match(items[0].prompt,/风声停/);
    const editorial=readAdoptedEditorialHandoff(ctx,ep.asset_id);
    assert.deepEqual(editorial.adoptedShots,[parent,seg]);
    assert.deepEqual(editorial.draft.scope.本批候选,[seg]);
    const alien=add('SHOT','别集插镜',{镜号:seg,episodeAssetId:ep.asset_id,duration:3,提示词:'回身'});
    const mixed=add('EP','新的一集',{episode:'EP02',shots:[{seg,prompt:'同名插镜',duration:4},alien.asset_id]},[alien]);
    const errors=readAdoptedEditorialHandoff(ctx,mixed.asset_id).errors.join();
    assert.match(errors,/所属集不符/);
    assert.match(errors,/重号/);
  });
});

test('只核返修采用版交接，旧版坏链接留给全库排查',t=>{
  const {ep,ctx}=fixture(t);
  const prep=path.join(ctx.dir,'生产过程','制作准备');
  fs.mkdirSync(prep,{recursive:true});
  const name=v=>path.join(prep,'EP30_'+v+'_派生手点交接单.md');
  const check=scope=>{
    const errors=[];
    checkHandoffSheets(ctx,errors,[],[],{},undefined,scope);
    return errors.join();
  };
  ep.version='1.0.1';
  fs.writeFileSync(name('1.0.0'),'[旧件](old.png)');
  assert.match(check(),/old\.png/);
  assert.equal(check(ep),'');
  fs.writeFileSync(name('1.0.1'),'[本批](now.png)');
  assert.match(check(ep),/now\.png/);
});

test('冻结 EP 和独立镜分开验版本。历史同版引用镜只留稿，换版独立镜仍阻断',t=>{
  for (const suffix of ['_START','_END']) assert.equal(isShotSegment('EP01-S03'+suffix),false);
  for (const suffix of ['_V2','_R2','-UI']) assert.ok(isShotSegment('EP01-S03'+suffix));
  const {dir,item,seg}=fixture(t), project='PJHOLD';
  const report=JSON.parse(fs.readFileSync(path.join(dir,item.online.path)));
  初始化(dir,{项目:project,名称:'独立留档'});
  运行项目(dir,project,true,ctx=>{
    const ep=登记(ctx,{类型:'EP',标题:'第30集',幂等键:'ep'}).资产编号;
    const shotId=登记(ctx,{类型:'SHOT',标题:seg,幂等键:'镜'}).资产编号;
    const save=(asset_id,type,version,data,refs=[])=>{
      保存(ctx,{资产编号:asset_id,版本号:version,资产正文对象:{project_id:project,asset_id,type,version,data,refs}});
      采用版本(ctx,{资产编号:asset_id,版本号:version,依据:'测试',...(version==='1.0.0'?{}:{基于版本:'1.0.0'})});
    };
    item.shot.title=seg;
    item.shot.episodeAssetId=ep;
    save(shotId,'SHOT','1.0.0',item.shot);
    save(ep,'EP','1.0.0',{episode:'EP30',oiioii_dir:'earlier',shots:[shotId]},[{asset_id:shotId,version:'1.0.0'}]);
    item.version=ep+'@1.0.0';
    report.项目编号=project;
    report.核验采用版本=[item.version];
    report.OiiOii明细[0].draftNode.version=item.version;
    report.已核镜头[0].采用版本=shotId+'@1.0.0';
    const write=()=>{
      const raw=JSON.stringify(report);
      item.online.sha256=SHA(raw);
      fs.writeFileSync(path.join(ctx.dir,item.online.path),raw);
    };
    write();
    const script={path:'part.md',sha256:SHA('script')};
    fs.writeFileSync(path.join(ctx.dir,script.path),'script');
    save(ep,'EP','1.0.1',{episode:'EP30',oiioii_dir:'new',script,separateBatches:[item],
      pendingShots:['EP30-S01'],shots:[{...item.shot,seg:'EP30-S01'}]});
    const read=()=>loadAdoptedEpisodeManifests(ctx,{episodeFilter:'EP30'});
    const m=read();
    assert.deepEqual(m.standaloneShots,[]);
    assert.deepEqual([...planRepairBatch(m).included],['EP30-S01']);
    const held=()=>loadHeldDrafts(ctx,m,dir,{aspectRatio:'9:16'},(p,u)=>SHA(compileOiiOiiPromptTags(p,u)));
    assert.equal(held()[0].seg,seg);
    for (const wrong of [item.version,shotId+'@1.0.1']) {
      report.已核镜头[0].采用版本=wrong;
      write();
      m.episodes[0].scope.held[0].online.sha256=item.online.sha256;
      assert.throws(held,/留稿/);
    }
    save(shotId,'SHOT','1.0.1',{...item.shot,prompt:'另一个版本'});
    assert.throws(()=>planRepairBatch(read()),/返修批/);
  });
});

test('暂接可先备戏，正式交接待核，前集补入结余即到期，重新绑定才结清',t=>{
  const {dir}=fixture(t), project='PJBRIDGE';
  初始化(dir,{项目:project,名称:'雨夜来信'});
  运行项目(dir,project,true,ctx=>{
    const state=登记(ctx,{类型:'STATE',标题:'状态台账',幂等键:'state'}).资产编号;
    const ep=登记(ctx,{类型:'EP',标题:'第三集',幂等键:'ep'}).资产编号;
    const save=(asset_id,type,version,data,refs=[])=>{
      保存(ctx,{资产编号:asset_id,版本号:version,资产正文对象:{project_id:project,asset_id,type,version,data,refs}});
      采用版本(ctx,{资产编号:asset_id,版本号:version,依据:'隔离测试',...(version==='1.0.0'?{}:{基于版本:'1.0.0'})});
    };
    const content=['| 集 | 现行版本 | 入 | 出 | 知情边界 | 数值余额 | 集末外观 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| EP01 | 1.0.0 | 雨夜 | 失去信物 | 门外人未知 | 一封信 | 干衣 |'].join('\n')+'\n';
    const episode=version=>save(ep,'EP',version,{episode:'EP03',allowParallelEpisode:true,
      shots:[{seg:'EP03-S01',duration:4,prompt:'晾衣服'}]},[{asset_id:state,version}]);
    save(state,'STATE','1.0.0',{content});episode('1.0.0');
    const load=()=>loadAdoptedEpisodeManifests(ctx,{episodeFilter:'EP03'});
    const manifests=load();
    assert.deepEqual(manifests.bindingErrors,[]);
    assert.equal(manifests.pendingContinuity.length,1);
    // 直接对核验函数喂空回执，检查暂接这一项的分流。无远端调用。
    const check=模式=>verifyAdoptedShotsAgainstTargets({ctx,manifests,toonsDir:dir,
      syncReport:{模式},syncPolicy:{enableOiiOii:false}}).errors.join();
    assert.doesNotMatch(check('offline'),/暂接未结清/);
    assert.match(check('online'),/暂接未结清/);
    save(state,'STATE','1.0.1',{content:content+'| EP02 | 1.0.1 | 寻信 | 入水 | 门外人看见 | 一封信 | 湿衣 |\n'});
    assert.match(load().bindingErrors.join(),/暂接已到期/);
    episode('1.0.1');
    assert.deepEqual(load().bindingErrors,[]);
    assert.deepEqual(load().pendingContinuity,[]);
  });
});

test('改词后从正文重新计算摘要，旧通道不能再凭继承的签名通过同步',()=>{
  const raw={seg:'EP01-S01',duration:6,ratio:'9:16',resolution:'1080p',prompt:'新稿\r\n落雨',promptSha256:SHA('旧稿')};
  const shot=normalizeManifestShot(raw);
  assert.equal(shot.promptSha256,SHA('新稿\n落雨'));
  const manifests={adoptedEpCount:1,adoptedShotCount:0,episodes:[],allShots:[shot],verifiedVersions:[],bindingErrors:[]};
  const check=promptHash=>verifyAdoptedShotsAgainstTargets({manifests,syncPolicy:{enableOiiOii:false},
    syncReport:{模式:'offline',Toonflow明细:[{seg:raw.seg,canvas:'test.json',nodeId:'n1',duration:6,
      modelId:'seedance2.5',ratio:'9:16',resolution:'1080p',promptHash,refCount:0,refPaths:[]}]}}).errors;
  assert.deepEqual(check(shot.promptSha256),[]);
  assert.match(check(raw.promptSha256).join(),/提示词漂移/);
});
