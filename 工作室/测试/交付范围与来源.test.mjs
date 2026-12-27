import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deliveryList, verifyDelivery, archiveDelivery } from '../源码/后期/交付清单.mjs';
import {legacyLastPicture,legacyOverlap} from '../源码/签发线索.mjs';
import {parseOpenFilmDocument} from '../源码/后期/原生工程.mjs';
import {visibleShotUses,sourceEvidence} from '../源码/后期/剪辑精修.mjs';
import { materialSources } from '../源码/后期/素材来源.mjs';
import { SHA } from '../源码/存储.mjs';
import { computeTimelineMediaDigest } from '../源码/后期/编译与分流.mjs';
import { verifyWorkbenchApproval, writeWorkbenchHandoff } from '../源码/后期/渲染.mjs';
import { auditProjectAssetParity } from '../源码/上下文审计.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'openfilm-output-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put = (rel,body) => {
    const dest=path.join(dir,rel);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,typeof body==='string'?body:JSON.stringify(body));
    return dest;
  };
  return {dir, put};
}

test('外发三件白名单只从同批四件生成，缺字幕、同内容、改角色、混入纯净版一律不放',()=>{
  const art = file => ({file:'exports/EP01_'+file,sha256:SHA(file)});
  const outputs={ cleanMaster:art('纯净母版.mp4'), subMaster:art('手机大字字幕版.mp4'),
    subtitles:{ass:art('手机字幕.ass'),vtt:art('手机字幕.vtt')}, stems:{full_mix:'leave.wav'} };
  const d=deliveryList(outputs);
  assert.equal(d.authorized,false);
  assert.deepEqual(d.external.map(x=>x.role),['字幕版','ASS','VTT']);
  assert.deepEqual(d,archiveDelivery([...d.internalOnly,...d.external].map(x=>({...x,path:x.file}))));
  assert.throws(()=>verifyDelivery(outputs,{...d,external:[...d.external,...d.internalOnly]}),/范围|不一致/);
  for (const field of ['ass','vtt']) assert.throws(()=>deliveryList({...outputs,subtitles:{...outputs.subtitles,[field]:null}}));
  assert.throws(()=>deliveryList({...outputs,subMaster:{...outputs.subMaster,sha256:outputs.cleanMaster.sha256}}));
  assert.throws(()=>deliveryList({...outputs,subMaster:outputs.cleanMaster}));
});

test('时间戳、交付政策和无关说明不换批，同长度换音、实用横屏字形要重核',t=>{
  const {dir,put}=fixture(t);
  const file=put('audio.wav','123');
  const tl={shots:[{voice:{src:'audio.wav'}}]};
  const digest=()=>computeTimelineMediaDigest(dir,tl,dir);
  const policy = x=>put('配置/同步规则.json',x);
  policy({note:'旧'}); const before=digest();
  const st=fs.statSync(file);
  fs.utimesSync(file,1,1);
  policy({note:'重写', approvedDurations:[120]});
  assert.equal(digest(),before);
  put('audio.wav','321');fs.utimesSync(file,st.atime,st.mtime);
  assert.notEqual(digest(),before);
  put('audio.wav','123');policy({subtitleStyleDefaults:{fontSize:84}});
  assert.notEqual(digest(),before);
  tl.height=1920;tl.width=1080;
  const vertical=digest();
  policy({subtitleStyleDefaults:{fontSize:44}});
  assert.equal(digest(),vertical);
});

test('原生增益、叠层依赖、字幕或素材变化不能沿用旧的主创确认，预检不替人确认',t=>{
  const {dir,put}=fixture(t);
  const film=volume=>'<html><body><section id="track_bgm"><audio id="a" at="0" volume="'+volume+'" src="assets/a.wav#t=0,1"></audio></section>'+
    '<section id="layer_overlays"><iframe id="b" at="0" duration="1" src="pages/b.html"></iframe></section></body></html>';
  put('assets/a.wav','1');put('pages/b.html','<body>文字</body>');put('film.html',film(1));
  put('sub.ass','字幕');put('sub.vtt','vtt');
  put('.pipeline-cache/compiled_plan.json',{mediaDigest:SHA('media'),assRel:'sub.ass',vttRel:'sub.vtt'});
  const timelineSha256=SHA('tl');
  writeWorkbenchHandoff(dir,{timelineSha256});
  const check=(o={})=>verifyWorkbenchApproval(dir,{timelineSha256,hasFinalReview:true,...o});
  assert.ok(check({confirmed:true,checkOnly:true}).ok);
  assert.equal(check().ok,false);
  assert.ok(check({confirmed:true}).ok);
  assert.ok(check().promoted);
  for(const [file,x,y,group] of [['film.html',film(.2),film(1),'声音'],['pages/b.html','新','<body>文字</body>','引用'],
      ['sub.ass','字','字幕','字幕'],['assets/a.wav','2','1','引用']]){
    put(file,x);
    assert.equal(check().ok,false);assert.ok(check().changes.includes(group));
    put(file,y);assert.ok(check().promoted);
  }
  assert.equal(check({confirmed:true,mediaDigest:SHA('changed')}).ok,false);
});

test('来源只查实引，跨集同摘要可沿用，改名测试曲和缺据不能靠声明洗白',t=>{
  const {dir,put}=fixture(t);
  const html='<body><section id="track_bgm"><audio id="a" src="assets/a.wav#t=0,1"></audio></section><section id="image"><img src="assets/art.png"></section></body>';
  put('assets/a.wav','song');put('assets/ignored.wav','unused');put('assets/art.png','art');put('fonts/b.ttf','font');
  const check=credits=>materialSources({ctx:{dir},projDir:dir,html,plan:{subtitleFontRel:'fonts/b.ttf'},credits});
  const moved=html.replace('track_bgm','track_vo_main');
  const event={section:'track_bgm',srcRel:'assets/a.wav',volume:1,id:'a'};
  const use=(source,events)=>materialSources({ctx:{dir},projDir:dir,html:source,plan:{audioEvents:events}}).items.find(x=>x.file==='assets/a.wav');
  assert.equal(use(moved,[event]).kind,'配乐');
  assert.equal(use(moved,[{...event,volume:0}]),undefined);
  assert.equal(use(moved.replace('<audio ','<audio disabled '),[]),undefined);
  assert.equal(use(moved,[{...event,section:'track_vo_main'}]),undefined);
  const first=check();assert.deepEqual(first.errors,[]);assert.equal(first.pending.length,3);
  const rows=first.items.map(x=>({sha256:x.sha256,source:'测试来源',evidence:'材料单 01'}));
  put('配置/素材来源.json',rows);
  assert.equal(check().pending.length,0);
  put('assets/a.wav','else'); assert.equal(check().pending.length,1);
  assert.equal(check([{sha256:SHA('else'),source:'自制',evidence:'待核'}]).pending.length,1);
  assert.match(check([{...rows[0],source:'另一份'}]).errors.join(''),/冲突/);
});

test('未归队目录缺失、同名异源与启用后缺失的验收看板均不漏报',t=>{
  const {dir,put}=fixture(t);
  const check=()=>auditProjectAssetParity(dir).join('\n');
  put('生产过程/回片素材/A.mp4','aa');assert.match(check(),/尚未归入/);
  const rel='生产过程/制作准备/Toonflow工作区/02_回片/A.mp4';
  put(rel,'bb');assert.match(check(),/同名不同内容/);
  put(rel,'aa');assert.equal(check(),'');
  put('交付/定稿成片/第1集_纯净母版.mp4','1');assert.equal(check(),'');
  put('文档/验收看板/生成验收看板.mjs','');assert.match(check(),/看板缺失/);
  put('文档/验收看板/验收看板.html','HTML');assert.equal(check(),'');
});

test('签发沿用实取画段，跳过隐藏、禁用和被插镜遮全的片尾，保留中间挖空后的两段',()=>{
  const shot=(id,a,b,opts={})=>({id,startFrame:a,endFrame:b,clipIn:1,clipOut:1+(b-a)/24,...opts});
  const main=[shot('a',0,48),shot('b',48,72),shot('c',72,96,{nativeHidden:true}),shot('d',72,96,{videoDisabled:true})];
  const plan={solvedShots:main,solvedCutaways:[shot('overlay',12,36),shot('ending',48,96)],fps:24,totalFrames:96};
  const spans=visibleShotUses(plan,{shots:[{id:'a',adoptedShotId:'EP05-S01'}]});
  assert.deepEqual(spans.map(r=>[r.adoptedShotId,r.frames,r.inSec,r.outSec]),[
    ['EP05-S01',[0,12],1,1.5],['overlay',[12,36],1,2],
    ['EP05-S01',[36,48],2.5,3],['ending',[48,96],1,3],
  ]);
  main[0].impact={atFrame:9,holdTotal:6};
  const audio=frames=>({channel:'sound',sourceSha256:'4'.repeat(64),frames});
  const {sourceUse}=sourceEvidence(plan,{}, {beats:[{bindings:[audio([1,44]),audio([12,56])]}]});
  assert.deepEqual(sourceUse,[
    {sha256:null,fps:24,pictureFrames:96,addedHoldFrames:2,protectedSoundFrames:0},
    {sha256:'4'.repeat(64),fps:24,pictureFrames:0,addedHoldFrames:0,protectedSoundFrames:55},
  ]);
  main[0].nativeReverse=true;
  assert.equal(visibleShotUses(plan)[0].traceable,false);
});

test('旧凭证按同批原生工程核末帧，画面保护窗、隐藏尾镜或双层叠化不能单独认领片尾',()=>{
  const prov={timeline:{fps:24,totalFrames:72},fingerprints:{sourceShots:[{id:'b',inSec:0,outSec:1,assetRel:'b.mp4'}]}};
  const timeline={shots:[{id:'b',adoptedShotId:'EP03-S09'}]};
  const film=(attrs='',other='')=>'<body><section id="track_main_picture" '+attrs+'><video id="b" src="b.mp4#t=0,1" at="2"></video>'+other+'</section></body>';
  assert.equal(legacyLastPicture(prov,film(),timeline).末镜,'EP03-S09');
  assert.equal(legacyLastPicture(prov,film('hidden'),timeline),undefined);
  assert.equal(legacyLastPicture(prov,film('','<video id="c" src="c.mp4#t=0,1" at="2"></video>'),timeline),undefined);
});

test('新批按原件合计主镜与转码插镜，旧批不拿被遮挡的整镜充已签发画面',t=>{
  const {put}=fixture(t);
  const rawVideoAbs=put('原件.mp4','源'),src=put('标准化.mp4','标准');
  const main={id:'a',startFrame:0,endFrame:48,clipIn:0,clipOut:2,rawVideoAbs,absVideoPath:rawVideoAbs};
  const insert={...main,id:'b',startFrame:12,endFrame:36,clipOut:1,absVideoPath:src};
  const plan={solvedShots:[main],solvedCutaways:[insert],fps:24,totalFrames:48};
  const {sourceUse,sourceShots}=sourceEvidence(plan,{},{});
  assert.equal(sourceUse.length,1);
  assert.equal(sourceUse[0].sha256,SHA('源'));
  assert.equal(sourceUse[0].pictureFrames,48);
  assert.equal(sourceShots[1].sha256,SHA('标准'));
  assert.equal(sourceShots[1].rawSha256,SHA('源'));
  const old=(at,flag='')=>legacyOverlap(parseOpenFilmDocument('<body><section id="track_main_picture"><video id="a" src="a.mp4#t=0,2" at="0"></video></section>'
    +'<section id="track_v2_cutaways" '+flag+'><video id="b" src="b.mp4#t=0,1" at="'+at+'"></video></section></body>'),24);
  assert.equal(old(1).has('a'),true);
  assert.equal(old(2).has('a'),false);
  assert.equal(old(1,'hidden').has('a'),false);
});
