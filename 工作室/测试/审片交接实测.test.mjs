import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { 初始化 } from '../源码/项目.mjs';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 导出看片盲审包, 解析看片回执, MEDIA_CHECKS } from '../源码/盲审打包与回填.mjs';
import { mediaReviewHeader } from '../源码/红队网页桥/控制与调用.mjs';

const bins = resolveMediaBinaries();
const run = args => execFileSync(bins.ffmpeg,['-v','error', ...args],{env:bins.env,windowsHide:true,maxBuffer:4*1024*1024});
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const seam = {kind:'seam',at_sec:'1.1',roi:[11,13,101,53],audio_index:1};
const tail = {kind:'tail_audio',at_sec:'3.9',audio_index:1};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'studio-evidence-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const {项目目录:dir} = 初始化(root,{项目:'PJ504',名称:'接缝'});
  const ctx = {id:'PJ504',dir};
  const clip_id = '声画.mp4';
  const source = path.join(dir,clip_id);
  run(['-f','lavfi','-i','testsrc2=s=320x180:r=24:d=4','-f','lavfi','-i','sine=frequency=270:duration=3',
    '-f','lavfi','-i','sine=frequency=530:duration=4.5','-map','0:v','-map','1:a','-map','2:a',
    '-c:v','libx264','-preset','ultrafast','-c:a','aac',source]);
  const pack = 导出看片盲审包(ctx,{视频:source,间隔:1});
  const checks = Object.fromEntries(MEDIA_CHECKS.map(k => [k,'unverified']));
  const parse = points => {
    const {materialSha256}=JSON.parse(fs.readFileSync(path.join(dir,pack.附件清单),'utf8')).batches[0];
    const body = {verdict:'PROVISIONAL',material_sha256:materialSha256,base_sha256:pack.底稿哈希,items:[{clip_id,tier:'1_keep',checks,review_evidence:points}]};
    fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(body)+'<<<END_MEDIA_AUDIT_JSON>>>');
    return 解析看片回执(ctx,{回执:'回执.md',清单:pack.附件清单,备审片证据:true});
  };
  return {parse,source,dir,root,pack};
}

test('只改文件名、批号或手填期望片段均不能替代本批首看材料',t=>{
  const {parse,dir,pack}=fixture(t);
  const result=parse([tail]);
  assert.equal(result.已核本批材料,true);
  assert.equal(result.初筛材料,'static');
  assert.equal(result.按条交接[0].可作剪辑候选,false);
  const ctx={dir,id:'PJ504'},清单=pack.附件清单;
  const read=()=>解析看片回执(ctx,{清单,回执:'回执.md',期望片段:'声画.mp4'});
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,清单)));
  const group=manifest.batches[0];
  assert.doesNotMatch(fs.readFileSync(group.firstFile,'utf8'),/objectiveDesc|分镜对照|硬指标体检/u);
  const write=()=>fs.writeFileSync(path.join(dir,清单),JSON.stringify(manifest));
  const compare=fs.readFileSync(group.compareFile);
  fs.appendFileSync(group.compareFile,'换对稿');
  assert.throws(read,/发生变化/);
  fs.writeFileSync(group.compareFile,compare);
  const key='声画.mp4',original=manifest.clipPathMap[key],oldHash=manifest.clipSha256Map[key];
  manifest.clipDurationSecMap[key]+=1;
  write();assert.throws(read,/发生变化/);
  manifest.clipDurationSecMap[key]-=1;
  const swapped=path.join(dir,'另版',key);
  fs.mkdirSync(path.dirname(swapped));
  fs.copyFileSync(original,swapped);
  fs.appendFileSync(swapped,'B');
  manifest.clipPathMap[key]=swapped;
  manifest.clipSha256Map[key]=hash(swapped);
  write();assert.throws(read,/发生变化/);
  manifest.clipPathMap[key]=original;manifest.clipSha256Map[key]=oldHash;
  group.batch++;
  fs.writeFileSync(path.join(dir,清单),JSON.stringify(manifest));
  assert.throws(read,/发生变化/u);
  group.batch--;
  fs.writeFileSync(path.join(dir,清单),JSON.stringify(manifest));
  fs.appendFileSync(group.media[0],'change');
  assert.throws(read,/发生变化/u);
});

test('显式 CLI 备证逐批新建，重复解析不触发备料，不能在另一批复用旧 WAV', t => {
  const {root,dir,pack,parse}=fixture(t);
  const first=parse([tail]).本地复核;
  const input=first.points[0].media.wav.file;
  const engine=fileURLToPath(new URL('../入口/工作室.mjs',import.meta.url));
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[engine,'盲审','解析看片回执','--项目','PJ504',
    '--回执','回执.md','--清单',pack.附件清单,'--json',...args],
    {cwd:dir,windowsHide:true,encoding:'utf8',env:{...process.env,STUDIO_ROOT:root,NODE_NO_WARNINGS:'1'}})).结果;
  const base=path.dirname(path.dirname(first.file));
  const entries=fs.readdirSync(base);
  assert.equal(cli().本地复核.file,undefined);
  assert.deepEqual(fs.readdirSync(base),entries);
  fs.writeFileSync(input,'已人工修改');
  const next=cli('--备审片证据').本地复核;
  assert.notEqual(first.file,next.file);
  assert.equal(fs.readFileSync(input,'utf8'),'已人工修改');
  assert.equal(hash(next.points[0].media.wav.file),first.points[0].media.wav.sha256);
});

test('真实送审回读按接缝分别抽取带声 29 帧动态窗、24fps 拼板和原像素局部条，窗不足不借邻窗', t => {
  const {parse,source} = fixture(t);
  const result = parse([seam,{...seam,at_sec:'0.5'},{...seam,roi:[300,0,40,10]}]);
  const {points,file} = result.本地复核;
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).points,points);
  assert.equal(result.审片能力边界.finalSignoffEligible,false);
  assert.equal(result.全局结论,'PROVISIONAL');
  const [ok,edge,overflow] = points;
  assert.equal(ok.sourceSha256,hash(source));
  assert.ok(ok.media,JSON.stringify(ok));
  const {video,sheet,detail,startSec,endSec} = ok.media;
  assert.deepEqual([startSec,endSec,video.fps,video.frames],[0.5,1.7,24,29]);
  assert.ok(video.audioSec >= 1.199 && video.durationSec >= 1.2);
  for (const f of [video,sheet,detail]) assert.equal(hash(f.file),f.sha256);
  assert.equal(sheet.width,1920);
  assert.deepEqual([detail.width,detail.height],[606,265]);
  const rgb = (file,filter) => run(['-i',file,'-vf',filter,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
  for (const i of [0,14,28]) {
    const src = rgb(source,'select=eq(n\\,'+(12+i)+'),format=rgb24,crop=101:53:11:13');
    const fromGrid = rgb(detail.file,'crop=101:53:'+(i%6)*101+':'+Math.floor(i/6)*53);
    assert.equal(src.length,101*53*3);
    assert.ok(src.equals(fromGrid),'原像素不一致 '+i);
  }
  assert.match(edge.reason,/各 0.6/);
  assert.match(overflow.reason,/局部框越界/);
  assert.equal(edge.media,undefined);
  assert.match(result.交接单预览,/待人工复核/);
});

test('十分秒接缝落在两帧之间时按最近帧取连续 29 帧，片尾和临近首帧均不借帧', t => {
  const {parse,source}=fixture(t);
  const times=['0.7','0.9','1.2','1.4','1.9','3.4'];
  const result=parse(times.map(at_sec=>({...seam,at_sec})));
  const gridRgb=(file,filter)=>run(['-i',file,'-vf',filter,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
  const expected = run(['-i',source,'-vf','format=rgb24,crop=101:53:11:13','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
  const size=101*53*3;
  assert.equal(expected.length,96*size);
  assert.equal(result.本地复核.points.length,times.length);
  for (const [i,p] of result.本地复核.points.entries()) {
    assert.ok(p.media,times[i]+' '+p.reason);
    assert.equal(p.media.video.frames,29);
    assert.ok(p.media.video.audioSec >= 1.199);
    const first=Math.round((Number(times[i])-.6)*24);
    assert.equal(p.media.video.startFrame24,first);
    const rgb=gridRgb(p.media.detail.file,'format=rgb24');
    for(let k=0;k<29;k++){
      const n=first+k;
      const pixels=expected.subarray(n*size,(n+1)*size);
      assert.equal(pixels.length,101*53*3);
      for(let y=0;y<53;y++) {
        const at=((Math.floor(k/6)*53+y)*606+(k%6)*101)*3;
        assert.ok(rgb.subarray(at,at+303).equals(pixels.subarray(y*303,(y+1)*303)),times[i]+' 窗内第 '+k+' 帧不符');
      }
    }
  }
});

test('疑似吞尾从所选音轨独立拆 WAV，保留画面结束后的声音，缺轨或时长不足逐项待补', t => {
  const {parse,source} = fixture(t);
  const {points} = parse([tail,{...tail,audio_index:0},{kind:'tail_audio',at_sec:'1.0'},{...tail,audio_index:2}]).本地复核;
  const [ok,short,ambiguous,absent] = points;
  assert.ok(ok.media,JSON.stringify(ok));
  const {wav,audioIndex,startSec,endSec} = ok.media;
  assert.equal(ok.sourceSha256,hash(source));
  assert.deepEqual([audioIndex,startSec,endSec],[1,1.9,4.5]);
  assert.ok(Math.abs(wav.durationSec-2.6)<0.001);
  assert.equal(hash(wav.file),wav.sha256);
  const pcm = ['-c:a','pcm_s24le','-f','s24le','pipe:1'];
  const expected = run(['-ss','1.9','-i',source,'-map','0:a:1','-t','2.6',...pcm]);
  const actual = run(['-i',wav.file,...pcm]);
  assert.ok(actual.length > 0 && actual.equals(expected));
  assert.match(short.reason,/时长/);
  assert.match(ambiguous.reason,/多音轨/);
  assert.match(absent.reason,/缺所选音轨/);
  for (const p of points.slice(1)) assert.equal(p.media,undefined);
  fs.appendFileSync(source,'changed');
  assert.throws(() => parse([tail]),/源片指纹漂移/);
});

test('分批首看只送纯媒体，对稿核同批原话，回执中的网页信息不进入提示', t => {
  const {dir,source} = fixture(t), ctx = {id:'PJ504',dir};
  const storyboard = path.join(dir,'场次.md');
  fs.writeFileSync(storyboard,'## 暗门\n窗台钥匙转手。');
  const pack=导出看片盲审包(ctx,{视频:source,分镜:storyboard,场次说明:'钥匙转手',输出:'生产过程/制作准备/两步'});
  const read = file=>fs.readFileSync(file,'utf8');
  const {batches:[batch],metricsFile,storyboardFile} = JSON.parse(read(path.join(dir,pack.附件清单)));
  const {firstFile,firstCommand,firstReceipt,compareFile,compareCommand,files,media,materialSha256}=batch;
  assert.deepEqual(pack.推荐命令,[{批次:1,首看命令:firstCommand,对稿命令:compareCommand}]);
  const attachments=cmd=>[...cmd.matchAll(/--附件 "([^"]+)"/gu)].map(m=>m[1]);
  assert.deepEqual(attachments(firstCommand),media);
  assert.deepEqual(attachments(compareCommand),[storyboardFile,metricsFile,...media]);
  assert.ok(firstCommand.includes('--提示文件 "'+firstFile+'"') && firstCommand.endsWith('--输出 "'+firstReceipt+'"'));
  assert.ok(compareCommand.includes('--提示文件 "'+compareFile+'"') && compareCommand.includes('--首看回执 "'+firstReceipt+'"'));
  assert.doesNotMatch(firstCommand,/钥匙转手|中性说明|首看回执 "|体检表|分镜对照/u);
  const first = input => mediaReviewHeader(read(firstFile),input,{firstPass:true});
  assert.throws(()=>first(files),/纯媒体/);
  assert.match(first(media),/FIRST_LOOK_JSON/);
  assert.ok(!first(media).includes('钥匙转手') && !first(media).includes('PJ504'));
  const words='伸手拿走钥匙，门后的影子没看清。';
  const receipt=(key,raw)=>'来源页面：本机私有\n<<<FIRST_LOOK_JSON>>>'+
    JSON.stringify({material_sha256:key,first_look:raw})+'<<<END_FIRST_LOOK_JSON>>>\n无关备注';
  const compare=txt=>mediaReviewHeader(read(compareFile),files,{firstReceipt:txt});
  const original=receipt(materialSha256,words);
  assert.ok(compare(original).includes(words));
  assert.doesNotMatch(compare(original),/本机私有|无关备注/u);
  assert.throws(()=>compare(receipt('0'.repeat(64),words)),/本批材料/);
  assert.throws(()=>compare(receipt(materialSha256,'已看。')),/首看原话/);
  assert.throws(()=>compare(original+original),/唯一完整/);
  fs.writeFileSync(firstReceipt,original);
  const parse=raw=>{
    const checks=Object.fromEntries(MEDIA_CHECKS.map(k=>[k,'unverified']));
    const body={verdict:'PROVISIONAL',items:[{clip_id:'声画.mp4',tier:'1_keep',checks}],
      material_sha256:materialSha256,first_look:raw,base_sha256:pack.底稿哈希};
    fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(body)+'<<<END_MEDIA_AUDIT_JSON>>>');
    return 解析看片回执(ctx,{清单:pack.附件清单,回执:'回执.md'});
  };
  assert.throws(()=>parse('对稿后重写的答案'),/首看原话不符/);
  assert.equal(parse(words).已核本批材料,true);
});

test('首看拼板只烧时间码。说明改动仅进入对稿，3B 提示不等于备料授权',t=>{
  const {source,dir,pack}=fixture(t);
  const ctx={id:'PJ504',dir};
  const second=导出看片盲审包(ctx,{视频:source,间隔:1,场次说明:'钥匙从窗台落下',输出:'生产过程/制作准备/第二批'});
  const manifest=p=>JSON.parse(fs.readFileSync(path.join(dir,p.附件清单)));
  const batch=manifest(second).batches[0],first=manifest(pack).batches[0];
  const sheet=b=>b.media.find(f=>f.endsWith('.jpg') && f.includes('_sheet_'));
  assert.equal(hash(sheet(first)),hash(sheet(batch)));
  assert.notEqual(first.materialSha256,batch.materialSha256);
  assert.match(fs.readFileSync(batch.compareFile,'utf8'),/钥匙从窗台落下/);
  const item={clip_id:'声画.mp4',tier:'3_post_fix',repair_in_sec:.3,repair_out_sec:3.5,flow_pack_hint:'修复背景反光',
    checks:Object.fromEntries(MEDIA_CHECKS.map(k=>[k,'unverified'])),
    review_handoff:{repair_area:'右上背景',protect:'前景路人',recheck:'路人的遮挡与前后衔接'}};
  const parse=flag=>{
    const body={verdict:'PROVISIONAL',items:[item],material_sha256:batch.materialSha256,base_sha256:second.底稿哈希};
    fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(body)+'<<<END_MEDIA_AUDIT_JSON>>>');
    return 解析看片回执(ctx,{回执:'回执.md',清单:second.附件清单,备料Flow:flag});
  };
  assert.equal(parse().Flow备料数,0);
  assert.match(parse(true).Flow待核[0].待核.join(),/OpenFilm/);
  item.openfilm_limit='绕切会剪掉前景表演';
  assert.equal(parse(false).Flow备料数,0);
  assert.equal(parse(true).Flow备料数,1);
  item.flow_pack_hint='';
  assert.equal(parse(true).Flow备料数,0);
});
