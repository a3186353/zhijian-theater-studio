import {reviewPackets} from '../源码/后期/终审材料.mjs';
import {SHA} from '../源码/存储.mjs';

export const reviewContext = {
  batchKey:SHA('测试批次').slice(0,24),totalFrames:480,
  stems:{full_mix:{sha256:SHA('模拟混音')}},
};

export function testObservation(outputs,ctx=reviewContext) {
  const {first}=reviewPackets({...ctx,outputs});
  return {
    batchKey:ctx.batchKey,
    firstLook:{materialSha256:first.materialSha256,observation:'人转身时门响，回头后镜头切进室内'},
    modelRoute:{task:'成片终审',host:'antigravity',Model:'pro',modelMode:'gemini-4-neon',thinkingLevel:'high',
      modelVerified:true,inputs:['audio','video'],local:true,independent:true,subagent:true,
      EnableWriteTools:false,EnableSubagentTools:false,EnableMCPTools:false},
  };
}
