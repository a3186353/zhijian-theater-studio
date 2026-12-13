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
    const body = {verdict:'PROVISIONAL',base_sha256:pack.底稿哈希,items:[{clip_id,tier:'1_keep',checks,review_evidence:points}]};
    fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(body)+'<<<END_MEDIA_AUDIT_JSON>>>');
    return 解析看片回执(ctx,{回执:'回执.md',清单:pack.附件清单,备审片证据:true});
  };
  return {parse,source,dir,root,pack};
}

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
