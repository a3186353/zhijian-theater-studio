import test from 'node:test';
import assert from 'node:assert/strict';
import {SHA} from '../源码/存储.mjs';
import {reviewPackets} from '../源码/后期/终审材料.mjs';
import {auditOpenFilmReleaseEvidence as verify} from '../源码/后期/剪辑交接.mjs';
import {reviewContext,testObservation} from './终审样例.mjs';

test('首看没有节拍答案，对稿单只预填实物与帧窗，不能自动通过',()=>{
  const handoff={status:'passed',digest:SHA('切点'),beats:[{beatId:'B1',fact:'门后有伏兵',bindings:[{channel:'picture',frames:[88,106]}]}]};
  const outputs={cleanMaster:{sha256:SHA('净')},subMaster:{sha256:SHA('字')}};
  const input={...reviewContext,projDir:'.',handoff,outputs};
  const {first,compare}=reviewPackets(input);
  assert.doesNotMatch(JSON.stringify(first),/伏兵|B1|handoff|evidence/u);
  assert.equal(verify({...input,receipt:compare}).status,'blocked');
  const receipt={...compare,...testObservation(outputs),reviewedAt:'2026-01-01',reviewedBy:'隔离审片者',verdict:'PASS',
    passes:{silentStory:true,isolatedAudio:true,continuousPlayback:true}};
  Object.assign(receipt.beats[0],{verdict:'PASS',evidence:'开门前能看到墙上的人影'});
  const check=(r,args)=>verify({...input,...args,receipt:r});
  assert.deepEqual(check(receipt).errors,[]);
  for (const mutate of [
    r=>r.beats.push({...r.beats[0],verdict:'BLOCK'}),
    r=>r.beats[0].windows[0].frames=[0,50000],
    r=>r.beats[0].evidence='已看',r=>r.batchKey='b'.repeat(24),
    r=>r.beats=[null],r=>r.comments=[{}],r=>r.beats[0].windows=[null],
    r=>r.modelRoute.inputs=['image'],r=>delete r.modelRoute,r=>delete r.firstLook,
  ]) {
    const changed=structuredClone(receipt);
    mutate(changed);
    assert.equal(check(changed).status,'blocked',String(mutate));
  }
  assert.equal(check(receipt,{stems:{full_mix:{sha256:SHA('换音')}}}).status,'blocked');
  assert.equal(check(receipt,{totalFrames:undefined}).status,'blocked');
});
