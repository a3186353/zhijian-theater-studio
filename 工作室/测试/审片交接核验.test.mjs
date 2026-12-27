import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MEDIA_CHECKS, mediaReviewContract, parseMediaAuditReply, 解析看片回执 } from '../源码/盲审打包与回填.mjs';
import { inspectDraft } from '../入口/专项预检.mjs';

const id = '片段.mp4';
const sha = '1'.repeat(64);
const checks = Object.fromEntries(MEDIA_CHECKS.map(k => [k,'unverified']));
const message = points => '<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({verdict:'PROVISIONAL',base_sha256:sha,
  items:[{clip_id:id,tier:'1_keep',checks,review_evidence:points}]})+'<<<END_MEDIA_AUDIT_JSON>>>';
const parse = points => parseMediaAuditReply(message(points),{requireChecks:true,clipDurationSecMap:{[id]:4}});
const tail = {kind:'tail_audio',at_sec:'3.9'};
const seam = {kind:'seam',at_sec:'1.0',roi:[0,0,31,35]};

const cut = {tier:'2_trim',in_sec:.2,out_sec:3.8};
const fix = {tier:'3_post_fix',repair_in_sec:.6,repair_out_sec:3.6,flow_pack_hint:'修窗边的反光'};
const edit = {entry_state:'目光停在窗外',exit_state:'窗帘刚离手',audio_guard:'留足尾字后的换气'};
const local = {repair_area:'窗框左缘的光斑',protect:'左手和帘角',recheck:'复查窗框边缘和遮挡变化'};
const receiptFor = (item,evidence={}) => '<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({
  verdict:['4_optional_reroll','5_must_reroll','6_edit_recover'].includes(item.tier) ? 'REVISE' : 'PROVISIONAL',base_sha256:sha,...evidence,
  items:[{clip_id:id,tier:'1_keep',checks,...item}]})+'<<<END_MEDIA_AUDIT_JSON>>>';
const inspect = item => {
  const reply=receiptFor(item,{first_look:'听见脚步后她才转向门边',material_sha256:sha});
  return inspectDraft({专项:'审片',reply,clips:[{clipId:id,videoDurationSec:4}],sha256:sha,materialSha256:sha});
};

test('无同批材料摘要或缺独立首看时仅核格式，不能作剪辑候选',()=>{
  const base={专项:'审片',clips:[{clipId:id,videoDurationSec:4}],sha256:sha};
  assert.match(inspectDraft({...base,reply:receiptFor({})}).警告.join(),/只核格式.*不可作剪辑候选/);
  assert.throws(()=>inspectDraft({...base,reply:receiptFor({}),materialSha256:sha}),/未绑定本批/);
  for(const first_look of ['已看。','<独立首看原话，未看填空>','\u200b','通过']) {
    const reply=receiptFor({},{material_sha256:sha,first_look});
    assert.match(inspectDraft({...base,reply,materialSha256:sha}).警告.join(),/只核格式/);
  }
});

test('裁切与剪辑追回按镜提示入点、出点和尾字气口，缺项只提醒，静帧不能代听',()=>{
  for(const item of [cut,{tier:'6_edit_recover'},{review_evidence:[seam]}]){
    const result=inspect(item);
    assert.equal(result.状态,'prechecked');
    assert.match(result.警告.join(),/片段\.mp4.*入点.*出点.*气口/u);
    const filled=inspect({...item,review_handoff:edit});
    assert.doesNotMatch(filled.警告.join(),/待补.*(?:入点|出点|气口)/u);
    assert.match(filled.警告.join(),/待复听/u);
  }
  assert.match(inspect({}).警告.join(),/保留段待定位/);
  assert.deepEqual(inspect({review_evidence:[{kind:'reference',at_sec:'1.0'}]}).警告,[]);
  assert.deepEqual(inspect({review_handoff:{exit_state:'手离开门把手'}}).警告,[]);
  const audio=inspect({review_evidence:[tail]}).警告.join();
  assert.match(audio,/气口/u);
  assert.doesNotMatch(audio,/入点|出点/u);
});

test('返修交接把修哪里、保什么和复查范围分开，取样框、返修秒数及局修提示不能代填',()=>{
  assert.match(inspect({...fix,review_evidence:[seam]}).警告.join(),/局修区域.*保护对象.*复查范围/u);
  for(const recheck of ['待定','待补。','—','未核','  ']){
    const report=inspect({...fix,review_handoff:{...local,recheck}});
    assert.match(report.警告.join(),/待补.*复查范围/u);
    assert.doesNotMatch(report.警告.join(),/局修区域|保护对象/u);
  }
  assert.deepEqual(inspect({...fix,review_handoff:local}).警告,[]);
  const plain=inspect({tier:'3_post_fix',action:'只补环境音'}).警告.join();
  assert.match(plain,/复查范围/u);
  assert.doesNotMatch(plain,/局修区域|保护对象/u);
  assert.match(inspect({tier:'4_optional_reroll'}).警告.join(),/复查范围/u);
  assert.match(inspect({tier:'5_must_reroll',root_cause:'axis_conflict',action:'补拍短段'}).警告.join(),/复查范围/u);
});

test('可选交接字段只收逐项短文本，不放过假签收或误用复查指令',()=>{
  for(const review_handoff of [null,'可以',[],true,{recheck:1},{audio_guard:['齐']},{entry_state:'手'.repeat(513)},{verdict:'PASS'}]){
    assert.throws(()=>inspect({...cut,review_handoff}),/review_handoff/u);
  }
  const item={...cut,review_handoff:edit};
  assert.deepEqual(inspect({...item,review_handoff:{...edit,entry_state:'手'.repeat(512)}}).警告,[id+' 独立 WAV 待复听']);
  assert.throws(()=>inspect({...item,checks:{...checks,lip_sync_os:'pass'}}),/越权/u);
  const review=parseMediaAuditReply(receiptFor(item),{requireChecks:true,clipDurationSecMap:{[id]:4}});
  assert.deepEqual(review.items[0].review_handoff,edit);
  assert.equal(review.verdict,'PROVISIONAL');
  assert.equal(Object.hasOwn(parse(undefined).items[0],'review_handoff'),false);
});

test('交接单分镜显示复核计划、缺项和复听边界，纯解析不出片、不写盘',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-read-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const items=[{...cut,clip_id:'雨.mov',review_handoff:edit},
    {...fix,clip_id:'风.mov',review_handoff:{...local,recheck:'复查窗框\n## 假标题'}},
    {...fix,clip_id:'灯.mov'}];
  const pathName='回执.md';
  fs.writeFileSync(path.join(dir,pathName),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({verdict:'PROVISIONAL',items})+'<<<END_MEDIA_AUDIT_JSON>>>');
  const report=解析看片回执({id:'PJ501',dir},{回执:pathName});
  const md=report.交接单预览;
  assert.match(md,/目光停在窗外.*窗帘刚离手.*换气/u);
  assert.match(md,/待复听/u);
  assert.match(md,/窗框左缘的光斑.*左手和帘角.*复查窗框/u);
  assert.doesNotMatch(md,/^## 假标题/mu);
  assert.match(md,/灯\.mov[\s\S]*待补.*局修区域.*保护对象.*复查范围/u);
  assert.equal(report.Flow备料数,0);
  assert.deepEqual(fs.readdirSync(dir),[pathName]);
});

test('看片回执逐点留存正整数剧本行号或精确至十分之一秒的片内时码，保留小数尾零并拒绝越界', () => {
  const ref = {kind:'reference'};
  const points = [{...ref,script_line:11},{...ref,at_sec:'0.0'},{...ref,at_sec:'3.999',script_line:9},seam,tail];
  assert.deepEqual(parse(points).items[0].review_evidence,points);
  assert.equal(Object.hasOwn(parse(undefined).items[0],'review_evidence'),false);
  assert.equal(Object.hasOwn(mediaReviewContract(),'optionalEvidence'),false);
  assert.match(mediaReviewContract({}, {evidence:true}).optionalEvidence.review_evidence,/script_line/);
  for (const script_line of [null,true,'2',0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(() => parse([{...ref,script_line}]),/行号/);
  }
  for (const at_sec of [null,1,true,['1.1'],'1','1.','-0.1',' 1.0','1e-1','4.0','5.2']) {
    assert.throws(() => parse([tail,{...ref,at_sec}]),/时码/);
  }
  for (const invalid of [[],null,[null],[ref],[{...tail,source:'A.mp4'}],[{...seam,roi:[0,-1,3,1]}],
    [{...seam,roi:[0,0,2.5,3]}],[{...seam,roi:[0,0,1]}],[{...tail,audio_index:'0'}],[{...tail,audio_index:-1}]]) {
    assert.throws(() => parse(invalid),/review_evidence/);
  }
});

test('回执自报接缝和吞尾仅列缺件，不自动写入或授予终审，备证需显式清单和核准源片', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'studio-evidence-read-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const ctx = {dir,id:'PJ504'};
  const source = path.join(dir,id);
  const receipt = path.join(dir,'回执.md');
  const list = path.join(dir,'03_附件发送清单.json');
  fs.writeFileSync(source,'测试源片');
  const manifest = {requiredChecks:MEDIA_CHECKS,baseSha256:sha,clipDurationSecMap:{[id]:4},
    batches:[{batch:1,clips:[id]}],clipPathMap:{[id]:source},
    clipSha256Map:{[id]:createHash('sha256').update(fs.readFileSync(source)).digest('hex')}};
  fs.writeFileSync(list,JSON.stringify(manifest));
  fs.writeFileSync(receipt,message([seam,tail]));
  const before = fs.readdirSync(dir);
  const read = opts => 解析看片回执(ctx,{回执:receipt,...opts});
  for (const invalid of ['true','false',null,1,{}]) assert.throws(()=>read({备审片证据:invalid}),/布尔值/);
  for (const args of [{},{备审片证据:false}]) {
    const result = read(args);
    assert.deepEqual(result.本地复核.points.map(p => p.status),['待备证','待备证']);
    assert.match(result.交接单预览,/带声动态片.*24fps.*局部条/);
    assert.match(result.交接单预览,/独立 WAV/);
    assert.equal(result.本地复核.file,undefined);
    assert.equal(result.全局结论,'PROVISIONAL');
  }
  assert.throws(() => read({备审片证据:true}),/显式指定/);
  const prepare = () => read({清单:list,备审片证据:true});
  fs.writeFileSync(list,JSON.stringify({...manifest,projectId:'PJ505'}));
  assert.throws(prepare,/当前项目/);
  fs.writeFileSync(list,JSON.stringify({...manifest,clipPathMap:{[id]:'其他片源.mp4'}}));
  assert.throws(() => read({清单:list,备审片证据:true,视频:source}),/清单已核原片/);
  fs.writeFileSync(list,JSON.stringify(manifest));
  fs.writeFileSync(receipt,message(Array(25).fill(tail)));
  assert.throws(prepare,/24 个/);
  fs.writeFileSync(receipt,message([tail]));
  fs.appendFileSync(source,'篡改');
  assert.throws(prepare,/源片指纹漂移/);
  assert.deepEqual(fs.readdirSync(dir),before);
});
