import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { prepareFlowFixPack, 导出看片盲审包, parseMediaAuditReply } from '../源码/盲审打包与回填.mjs';

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-hd-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const bins = resolveMediaBinaries();
  const run = (args) => execFileSync(bins.ffmpeg,['-hide_banner','-loglevel','error',...args],{env:bins.env,windowsHide:true});
  const video = path.join(dir,'镜头.mp4');
  run(['-f','lavfi','-i','testsrc2=s=1280x720:r=24:d=5','-c:v','libx264','-preset','ultrafast',video]);
  const verify = (file, at) => {
    const expected = run(['-ss',at.toFixed(3),'-i',video,'-frames:v','1','-q:v','2','-c:v','mjpeg','-f','image2pipe','pipe:1']);
    assert.ok(expected.length);
    assert.equal(hash(file),createHash('sha256').update(expected).digest('hex'));
  };
  return {dir,bins,video,verify,run};
}

test('Flow 参考包按原片返修窗抽两张原尺寸图并登记来源与指纹，抽帧失败不借用旧图', t => {
  const {dir,bins,video,verify}=fixture(t);
  const build = (tools=bins) => prepareFlowFixPack({
    item:{clip_id:'镜头.mp4',tier:'3_post_fix',flow_pack_hint:'只修背景',repair_in_sec:2,repair_out_sec:5},
    srcVideoAbs:video,flowRootDir:path.join(dir,'flow'),bins:tools,
  });
  const pack=build();
  const data=JSON.parse(fs.readFileSync(path.join(pack.dir,'manifest.json'),'utf8'));
  assert.equal(data.sourceSha256,hash(video));
  assert.equal(data.sourceVideo,video);
  assert.equal(data.references.length,2);
  assert.equal(new Set(data.references.map(ref=>ref.file)).size,2);
  assert.equal(data.references[0].atSec,2);
  assert.ok(data.references[1].atSec > 4.9 && data.references[1].atSec < 5);
  for (const ref of data.references) {
    const file=path.join(pack.dir,ref.file);
    assert.equal(hash(file),ref.sha256);
    verify(file,ref.atSec);
  }
  assert.throws(()=>build({...bins,ffmpeg:path.join(dir,'missing-ffmpeg')}),/ENOENT/u);
});

test('Flow 每次另建分段目录，拒穿越联接，源片在抽图前后漂移或窗内仅一帧都不能签出清单', t => {
  const {dir,video,bins,run}=fixture(t);
  const root=path.join(dir,'flow');
  const target=path.join(dir,'别处');
  fs.mkdirSync(target);
  const link=path.join(dir,'联接');
  fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
  const build = patch => prepareFlowFixPack({
    item:{clip_id:'镜头.mp4',repair_in_sec:0,repair_out_sec:3},
    srcVideoAbs:video,flowRootDir:root,bins,...patch,
  });
  assert.throws(()=>build({flowRootDir:path.join(link,'子目录')}),/链接/u);
  assert.deepEqual(fs.readdirSync(target),[]);
  const first=build();
  const old=path.join(first.dir,'reference_start.jpg');
  fs.writeFileSync(old,'旧图');
  const second=build();
  assert.notEqual(first.dir,second.dir);
  assert.equal(fs.readFileSync(old,'utf8'),'旧图');
  const expectedSourceSha256=hash(video);
  const alt=path.join(dir,'替换.mp4');
  run(['-f','lavfi','-i','color=s=320x180:r=24:d=5','-c:v','libx264',alt]);
  let calls=0;
  const changing={...bins,get ffmpeg(){
    if (++calls===2) fs.copyFileSync(alt,video);
    return bins.ffmpeg;
  }};
  assert.throws(()=>build({bins:changing,expectedSourceSha256}),/备料期间源片指纹漂移/u);
  assert.throws(()=>build({expectedSourceSha256}),/备料前源片指纹漂移/u);
  const one=path.join(dir,'单帧.mp4');
  run(['-f','lavfi','-i','color=s=320x180:r=1:d=1','-c:v','libx264',one]);
  assert.throws(()=>build({srcVideoAbs:one,item:{clip_id:'单帧.mp4',repair_in_sec:0,repair_out_sec:1}}),/独立采样点/u);
  const published=fs.readdirSync(root).filter(name=>fs.existsSync(path.join(root,name,'manifest.json')));
  assert.equal(published.length,2);
});

test('送审按镜导出原尺寸多帧，单帧源不靠接触表或同批他镜张数凑齐', t => {
  const {dir,video,verify,run}=fixture(t);
  const ctx={dir,id:'PJ504'};
  const res=导出看片盲审包(ctx,{视频:video,间隔:1,输出:'生产过程/制作准备/盲审包/多帧'});
  const metric=res.硬指标明细[0];
  assert.equal(metric.clipId,'镜头.mp4');
  assert.equal(metric.sha256,hash(video));
  verify(metric.hdFrames.start,0.12);
  verify(metric.hdFrames.mid,2.5);
  verify(metric.hdFrames.end,4.92);
  const one=path.join(dir,'单帧.mp4');
  run(['-f','lavfi','-i','color=s=320x180:r=1:d=1','-c:v','libx264',one]);
  assert.throws(()=>导出看片盲审包(ctx,{视频:dir,间隔:1,输出:'生产过程/制作准备/盲审包/缺帧'}),/单帧.mp4.*原尺寸关键帧不足/u);
});

test('同批扩展名消歧与原片名冲突时，接触表、代理及高清帧逐镜独立且与原帧一致', t => {
  const {dir,run}=fixture(t);
  const inputs=path.join(dir,'输入');
  fs.mkdirSync(inputs);
  for (const [i,name] of ['A.mov','A.mp4','A_mp4.mp4','a_mp4_2.mov','A_mp4_sheet_01.mp4'].entries()) {
    run(['-f','lavfi','-i','color=c='+['red','green','blue','purple','orange'][i]+':s=320x180:r=24:d=1',
      '-c:v','libx264','-preset','ultrafast',path.join(inputs,name)]);
  }
  const res=导出看片盲审包({dir,id:'PJ504'},{视频:inputs,间隔:0.5,代理视频:true,输出:'生产过程/制作准备/盲审包/同名'});
  const records=res.硬指标明细;
  assert.equal(records.length,5);
  const paths=records.flatMap(m=>[...m.sheets,...Object.values(m.hdFrames),m.proxyPath]);
  assert.ok(paths.every(p=>p && fs.statSync(p).size>0));
  assert.equal(new Set(paths.map(p=>p.toUpperCase())).size,paths.length);
  for(const m of records){
    assert.equal(m.sheetCount,1);
    const frame=run(['-ss','0.500','-i',path.join(inputs,m.clipId),'-frames:v','1','-q:v','2','-c:v','mjpeg','-f','image2pipe','pipe:1']);
    assert.equal(hash(m.hdFrames.mid),createHash('sha256').update(frame).digest('hex'));
  }
});

test('MKV 的七秒音轨不能将五秒画面延长，送审清单与回读按视频流标签限制裁切', t => {
  const {dir,video,run}=fixture(t);
  const clip='长尾.mkv', file=path.join(dir,clip);
  run(['-i',video,'-f','lavfi','-i','sine=duration=7','-c:v','copy','-c:a','pcm_s16le',file]);
  const res=导出看片盲审包({dir,id:'PJ504'},{视频:file,间隔:1,输出:'生产过程/制作准备/盲审包/长尾'});
  const {clipDurationSecMap}=JSON.parse(fs.readFileSync(path.join(dir,res.附件清单),'utf8'));
  assert.equal(res.硬指标明细[0].durationSec,7);
  assert.equal(clipDurationSecMap[clip],5);
  const read=end=>parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({
    verdict:'PROVISIONAL',items:[{clip_id:clip,tier:'2_trim',in_sec:0,out_sec:end}]
  })+'<<<END_MEDIA_AUDIT_JSON>>>',{clipDurationSecMap});
  assert.equal(read(5).items[0].out_sec,5);
  assert.throws(()=>read(6),/超过画面时长/u);
});
