import { SHA } from '../存储.mjs';
import { auditModelRoute } from '../模型路由核验.mjs';
import { observation } from '../审片交接核验.mjs';

const sha = value => /^[a-f0-9]{64}$/u.test(value);

// 首看包没有目标、人物解释、节拍或参考答案。同一批实物移入 exports 后身份不变。
export function reviewPackets({batchKey,totalFrames,outputs,stems,handoff}) {
  const files = {cleanMaster:outputs?.cleanMaster, subMaster:outputs?.subMaster,
    ...Object.fromEntries(Object.keys(stems || {}).sort().map(k=>['wav_'+k,stems[k]]))};
  const hashes = Object.entries(files).map(([k,v])=>[k,v?.sha256]);
  const materialSha256 = hashes.every(([,v])=>sha(v)) && files.wav_full_mix &&
    Number.isSafeInteger(totalFrames) && totalFrames>0 ? SHA(JSON.stringify([totalFrames,hashes])) : null;
  return {
    first:{files,totalFrames,materialSha256,instruction:'先静音看、单听 WAV，再 1× 带声看。留下自己看懂了什么、哪里没跟上，再开对稿单。'},
    compare:{
      batchKey, handoffSha256:handoff?.digest, firstLook:{materialSha256,observation:''},
      masters:{cleanMaster:{sha256:files.cleanMaster?.sha256},subMaster:{sha256:files.subMaster?.sha256}},
      reviewedBy:'',reviewedAt:'',modelRoute:null,verdict:'PENDING',
      passes:{silentStory:false,isolatedAudio:false,continuousPlayback:false},
      beats:(handoff?.beats ?? []).map(({beatId,fact,bindings})=>({
        beatId,fact,windows:bindings.map(({channel,frames})=>({channel,frames})),verdict:'PENDING',evidence:''
      })),
      comments:(handoff?.comments ?? []).map(({commentId,textFrames,voiceFrames,reactionWindows,reason})=>({
        commentId,textFrames,voiceFrames,reactionWindows,reason,...(reason ? {disposition:'text-only'} : {}),
        ...(voiceFrames ? {dryAudio:'PENDING',mixedAudio:'PENDING'} : {}),verdict:'PENDING',evidence:''
      })),
    },
  };
}

export function reviewScopeErrors({batchKey,totalFrames,outputs,stems,handoff,receipt,legacy}) {
  const errors=[];
  if (!/^[a-f0-9]{24}$/u.test(batchKey) || (!(legacy && receipt?.batchKey===undefined) && receipt?.batchKey!==batchKey)) errors.push('终审批次未核或与实际批次不一致');
  const bounded=Number.isSafeInteger(totalFrames) && totalFrames>0;
  if (!bounded) errors.push('缺少实测成片总帧数');
  if (!legacy || receipt?.modelRoute!=null) {
    errors.push(...auditModelRoute(receipt?.modelRoute,'成片终审').errors);
    if (!legacy && receipt?.modelRoute?.modelVerified!==true) errors.push('终审实际模型与隔离凭证未核，须从宿主回执带入');
  }
  if (!legacy) {
    const {first}=reviewPackets({totalFrames,outputs,stems});
    if (!first.materialSha256 || first.materialSha256!==receipt?.firstLook?.materialSha256 ||
        !observation(receipt?.firstLook?.observation)) errors.push('缺本批双片与 WAV 的独立首看记录或所看材料已变');
  }
  const inRange=v=>Array.isArray(v) && v.length===2 && v.every(Number.isSafeInteger) && v[0]>=0 && v[0]<v[1] && v[1]<=totalFrames;
  for (const [key,id] of [['beats','beatId'],['comments','commentId']]) {
    const items=receipt?.[key] ?? [],required=handoff?.[key] ?? [];
    const wanted=new Set(required.map(x=>x[id]));
    if (!Array.isArray(items) || items.length!==required.length || wanted.size!==required.length ||
        new Set(items.map(x=>x?.[id])).size!==items.length || items.some(x=>!wanted.has(x?.[id]))) {
      errors.push('终审 '+key+' 编号重复、缺失或多出，不能合并相反结论');
    }
    for (const item of Array.isArray(items)?items:[]) {
      if (!observation(item?.evidence) || item?.verdict!=='PASS') errors.push('终审 '+item?.[id]+' 缺实看证据或有退回');
      const windows=key==='beats' ? item?.windows : item?.reactionWindows ?? [];
      if (!Array.isArray(windows) || windows.some(w=>!inRange(w?.frames) ||
        (key==='beats' && !['picture','sound','subtitle'].includes(w.channel))) ||
        (key==='comments' && (!inRange(item?.textFrames) || (item?.voiceFrames!=null && !inRange(item.voiceFrames))))) {
        errors.push('终审 '+item?.[id]+' 帧窗越界或通道错误');
      }
    }
  }
  return errors;
}
