import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MASTER_ENCODE_ARGS, auditReleaseEncoding as audit } from '../源码/后期/交付编码.mjs';

const good = { hasVideo:true, width:1920, height:1080, videoCodec:'h264', videoProfile:'High', pixFmt:'yuv420p' };
function box(type, payload = Buffer.alloc(1), length = payload.length + 8) {
  const extended = typeof length === 'bigint';
  const head = Buffer.alloc(extended ? 16 : 8);
  head.writeUInt32BE(extended ? 1 : length);
  head.write(type, 4, 'latin1');
  if (extended) head.writeBigUInt64BE(length, 8);
  return Buffer.concat([head, payload]);
}
const moov = box('moov'), mdat = box('mdat');
function fixture(t, ...boxes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-encode-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const file = path.join(dir, '母版.MP4');
  fs.writeFileSync(file, Buffer.concat(boxes));
  return { formal:true, file, probe:good };
}

test('片段、旧代理默认免检，不打开文件，显式参数只接受布尔值', t => {
  t.mock.method(fs,'openSync', () => assert.fail('不应打开'));
  for (const formal of [undefined,false]) {
    const r = audit({formal,file:'旧代理.mp4',probe:{width:1280,height:720}});
    assert.deepEqual([r.errors,r.warnings,r.metrics.faststart],[[],[],null]);
  }
  assert.match(audit({formal:'false'}).errors.join(), /布尔/u);
  assert.equal(fs.openSync.mock.callCount(), 0);
});

test('正式母版核探测值和指定方向，不用码率或自报参数推断 CRF', t => {
  const input = fixture(t, box('ftyp'), moov, mdat);
  for (const [aspect,width,height] of [['16:9',1920,1080], ['9:16',1080,1920]]) {
    const probe = {...good,width,height,crf:15,videoBitRate:12000000};
    const r = audit({...input,aspect,probe});
    assert.deepEqual(r.errors,[]);
    assert.equal(r.metrics.faststart,true);
    assert.match(r.warnings.join(), /CRF 15 待核/u);
    assert.match(audit({...input,aspect:aspect==='9:16'?'16:9':'9:16',probe}).errors.join(), /画幅/u);
  }
  for (const [change, reason] of [
    [{videoCodec:'hevc'}, /H\.264/u], [{videoProfile:'Main'},/High/u], [{videoProfile:'High 10'},/High/u],
    [{pixFmt:'yuv420p10le'},/yuv420p/u], [{hasVideo:false},/视频流/u],
    [{width:1280,height:720},/1920/u], [{width:1081,height:1920},/1920/u],
  ]) assert.match(audit({...input,probe:{...good,...change}}).errors.join(), reason);
  assert.ok(audit({...input,probe:undefined}).errors.length);
});

test('扩展长度、零长度延伸至文件末，跳过负载嵌套伪盒，只按偏移读取 8 字节头', t => {
  const body = Buffer.concat([mdat, moov, Buffer.alloc(1024*1024)]);
  const head = box('free',body,BigInt(body.length+16));
  const movie = box('moov',body,BigInt(body.length+16));
  const input = fixture(t, head, movie, box('mdat',body,0));
  const original = fs.readSync;
  const reads = [];
  t.mock.method(fs,'readSync',(fd,buf,start,length,at)=>{
    reads.push([length,Number(at)]);
    return original(fd,buf,start,length,at);
  });
  const result = audit(input);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(reads, [0,8,head.length,head.length+8,head.length+movie.length].map(i=>[8,i]));
});

test('只接受唯一顶层 moov 在首个 mdat 前，不能按负载字符串或最后一个 mdat 放行', t => {
  const input = fixture(t, box('free',moov), box('mdat',moov), moov, mdat);
  const result = audit(input);
  assert.equal(result.metrics.faststart, false);
  assert.match(result.errors.join(), /faststart/u);
  for (const blocks of [[box('mdat',moov,0)], [box('moov',mdat)], [moov,moov,mdat], [box('free',moov),mdat]]) {
    fs.writeFileSync(input.file,Buffer.concat(blocks));
    const r = audit(input);
    assert.equal(r.metrics.faststart,null);
    assert.match(r.errors.join(), /缺少|重复/u);
  }
});

test('即使已有两种盒，也不放过后续截断、非法长度、64 位溢出或无限串盒', t => {
  const input = fixture(t);
  for (const tail of [
    Buffer.alloc(3), box('free',Buffer.alloc(3),1), box('free',Buffer.alloc(0),7),
    box('free',Buffer.alloc(0),15n), box('free',Buffer.alloc(0),0n), box('free',Buffer.alloc(0),0xffffffffffffffffn),
    box('uuid',Buffer.alloc(7)), box('free',Buffer.alloc(1),900),
    Buffer.alloc(8*65536,box('free',Buffer.alloc(0))),
  ]) {
    fs.writeFileSync(input.file,Buffer.concat([moov,mdat,tail]));
    const r = audit(input);
    assert.equal(r.metrics.faststart,null);
    assert.match(r.errors.join(),/截断|长度|过多/u);
  }
});

test('文件异常不回显路径，检测中发生替换不签发', t => {
  const input = fixture(t,moov,mdat);
  const missing = audit({...input,file:path.join(path.dirname(input.file),'内部文件名.mp4')});
  assert.match(missing.errors.join(), /无法读取/u);
  assert.doesNotMatch(JSON.stringify(missing),/内部文件名/u);
  const original = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (fd,opts) => {
    const stat = original(fd,opts);
    stat.ino += 1n;
    return stat;
  });
  assert.match(audit(input).errors.join(), /发生变更/u);
});

test('短读时立即停止并关闭文件，非 MP4 后缀不冒充母版', t => {
  const input = fixture(t,moov,mdat);
  assert.match(audit({...input,file:input.file+'.mov'}).errors.join(), /须为 MP4/u);
  const read = fs.readSync;
  t.mock.method(fs,'readSync',(fd,buf,start,len,at)=>read(fd,buf,start,len-1,at));
  const close = t.mock.method(fs,'closeSync');
  const r = audit(input);
  assert.match(r.errors.join(), /截断/u);
  assert.equal(r.metrics.faststart,null);
  assert.equal(fs.readSync.mock.callCount(),1);
  assert.equal(close.mock.callCount(),1);
  assert.equal(close.mock.calls[0].arguments[0],fs.readSync.mock.calls[0].arguments[0]);
});

test('正式双母版输出参数与模板一致，CRF、编码、像素及前置索引无重复覆盖', () => {
  const pairs = {'-c:v':'libx264','-crf':'15','-profile:v':'high','-pix_fmt':'yuv420p','-movflags':'+faststart','-c:a':'aac','-b:a':'192k'};
  for (const [key,value] of Object.entries(pairs)) {
    const i=MASTER_ENCODE_ARGS.indexOf(key);
    assert.ok(i>=0);
    assert.equal(i,MASTER_ENCODE_ARGS.lastIndexOf(key));
    assert.equal(MASTER_ENCODE_ARGS[i+1],value);
  }
  assert.ok(Object.isFrozen(MASTER_ENCODE_ARGS));
});

test('双出说明只链接现行交付参数，不把旧音轨复制指令带入混音 WAV 管线',()=>{
  const file=new URL('../../docs/1080p-upscale-spec.md',import.meta.url);
  const markdown=fs.readFileSync(file,'utf8');
  const section=markdown.split(/^### 3\.3\s+/mu)[1]?.split(/^##+ |^- \*\*1080p 手机/mu)[0];
  assert.ok(section);
  assert.doesNotMatch(section,/-c:a\s+copy/iu);
  for(const name of ['渲染','交付编码']){
    const link='../工作室/源码/后期/'+name+'.mjs';
    assert.ok(section.includes(']('+link+')'));
    assert.ok(fs.statSync(new URL(link,file)).isFile());
  }
  assert.equal(MASTER_ENCODE_ARGS[MASTER_ENCODE_ARGS.indexOf('-c:a')+1],'aac');
});
