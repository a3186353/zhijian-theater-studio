import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditModelRoute } from '../源码/模型路由核验.mjs';
import { SHA } from '../源码/存储.mjs';
import { auditOpenFilmReleaseEvidence } from '../源码/后期/剪辑交接.mjs';
import { requestReviewViaMcp } from '../源码/红队网页桥/控制与调用.mjs';

const neon = 'gemini-4-neon', carbon = 'gemini-4-carbon', hydrogen = 'gemini-4-hydrogen';
const final = {
  task: '成片终审', host: 'antigravity', Model: 'pro', modelMode: neon, thinkingLevel: 'high',
  inputs: ['audio', 'video'], local: true, independent: true, subagent: true,
  EnableWriteTools: false, EnableSubagentTools: false, EnableMCPTools: false,
};

test('网页桥实际档位自相矛盾不能标记已核，保留请求与实际回执', async () => {
  for (const [model, expected] of [
    ['4 Carbon xhigh',false], ['gemini-4-neon-xhigh',false], ['4 Neon High',true],
    ['4 Carbon',true], ['gemini-4-carbon-high',true], [null,false], [['4 Neon'],false],
  ]) {
    const client = { callTool: () => ({ response: '已完成纸面核对', model, thinking_level: 'high' }) };
    const {data} = await requestReviewViaMcp(client, { prompt: '离线测试', modelMode: 'neon' }, { onWarn() {} });
    assert.equal(data.modelVerified, expected, String(model));
    assert.equal(data.modelMode, typeof model === 'string' ? model : null);
    assert.equal(data.requestedModel, '4 Neon');
  }
});

test('终审文件按实际路由拦截静默降档、网页和越权子任务，未记录路由的旧稿兼容', t => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-route-'));
  t.after(() => fs.rmSync(projDir, { recursive: true, force: true }));
  const handoff = { status: 'passed', digest: SHA('paper') };
  const outputs = { cleanMaster: {sha256: SHA('clean')}, subMaster: {sha256: SHA('sub')} };
  const check = modelRoute => {
    const item = { modelRoute, handoffSha256: handoff.digest, reviewedBy: '盲审样例',
      reviewedAt: '2026-01-01T00:00:00Z', verdict: 'PASS', masters: outputs,
      passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true } };
    fs.writeFileSync(path.join(projDir,'final_review.json'), JSON.stringify(item));
    return auditOpenFilmReleaseEvidence({ projDir, handoff, outputs, signedBy: '签发样例' });
  };
  assert.equal(check(undefined).status, 'passed');
  assert.equal(check(final).status, 'passed');
  assert.equal(check({...final, Model:'inherit'}).status, 'passed');
  for (const patch of [
    {local:false}, {local:undefined}, {modelVerified:false}, {modelVerified:'true'},
    {host:'web',authorized:true}, {task:'编剧'}, {modelMode:carbon}, {modelMode:hydrogen},
    {modelMode:undefined,requestedModel:neon}, {thinkingLevel:'xhigh'}, {thinkingLevel:null},
    {EnableMCPTools:true}, {EnableWriteTools:'false'}, {EnableSubagentTools:undefined},
    {independent:0}, {subagent:false}, {Model:'flash'}, {inputs:['video']}, {inputs:['audio']},
  ]) {
    const r = check({...final, ...patch});
    assert.equal(r.status,'blocked',JSON.stringify(patch));
    assert.equal(r.review,null);
    assert.match(r.errors.join(' '),/路由/u);
  }
  for (const empty of [{}, null, false, 'neon', []]) assert.equal(check(empty).status,'blocked');
});

const base = { task: '编剧', host: 'local', modelMode: neon, thinkingLevel: 'high', inputs: ['text'] };
const check = (patch, allowed) => {
  const r = auditModelRoute({...base,...patch});
  assert.equal(r.status, allowed ? 'prechecked' : 'blocked', JSON.stringify({patch,r}));
};
test('创作高档矩阵覆盖实际模型、降档、别名、未知型号与宿主枚举', () => {
  for (const task of ['编剧','分镜','视觉设计','声画剪辑','剧本盲审','分镜质检','成片初筛']) {
    for (const modelMode of [neon,carbon,hydrogen,'gemini-pro-orchestrator','gemini-pro-orchestrator-neon',
      'gemini-4-argon','gemini-3.8-flash','claude-opus-5-5',null,[neon]]) {
      for (const thinkingLevel of ['low','medium','high','xhigh','auto',null,['high']]) {
        check({task,modelMode,thinkingLevel}, (modelMode === neon && ['high','xhigh'].includes(thinkingLevel)) ||
          (modelMode === carbon && thinkingLevel === 'high'));
      }
    }
  }
  for (const Model of ['pro','inherit','flash','flash_lite','neon','constructor',null]) {
    check({...final,task:'分镜',Model}, ['pro','inherit'].includes(Model));
  }
  check({...final,task:'机械校验',Model:'flash_lite',modelMode:hydrogen,thinkingLevel:'low'},true);
  check({task:'架构统筹',modelMode:carbon,thinkingLevel:'medium'},true);
  check({task:'非创作答疑',modelMode:carbon,thinkingLevel:'medium'},true);
  check({task:'参数小改',modelMode:carbon,thinkingLevel:'medium'},true);
});

test('机械校验限 Hydrogen 低中档用途，自动调度仅排期查账', () => {
  for (const thinkingLevel of ['auto','low','medium','high','xhigh']) {
    check({task:'机械校验',modelMode:hydrogen,thinkingLevel}, ['low','medium'].includes(thinkingLevel));
    check({task:'非创作答疑',modelMode:hydrogen,thinkingLevel}, false);
    check({task:'机械校验',modelMode:carbon,thinkingLevel:'low'},false);
    for (const modelMode of ['gemini-pro-orchestrator','gemini-pro-orchestrator-neon']) {
      for (const task of ['排期','查账','架构统筹','机械校验','剧本盲审']) {
        check({task,modelMode,thinkingLevel}, ['排期','查账'].includes(task) && thinkingLevel === 'auto');
      }
    }
  }
});

test('异构文本任务限单轮白名单，禁音视频，替补须记原型号与原因', () => {
  const opus = {task:'重点集文稿盲审',modelMode:'claude-opus-5-5',rounds:1};
  const sonnet = {...opus,modelMode:'claude-sonnet-5-5',fallbackFrom:opus.modelMode,fallbackReason:'限额'};
  for (const route of [opus,sonnet]) {
    for (const task of ['重点集文稿盲审','核心对白比稿','规则冲突裁决','同章小样']) check({...route,task,inputs:['text','image']},true);
    for (const task of ['编剧','剧本盲审','声画剪辑','机械校验','成片初筛','归档']) check({...route,task},false);
    for (const inputs of [['text','video'],['image','audio'],['unknown'],[null],null,[],['.mp4']]) check({...route,inputs},false);
    for (const rounds of [0,2,'1',undefined]) check({...route,rounds},false);
  }
  check({...sonnet,fallbackReason:' '},false);
  check({...sonnet,fallbackFrom:neon},false);
});

test('网页授权独立核验，禁迁执笔、改库、排镜、剪辑和签收', () => {
  const web = {host:'web',authorized:true};
  for (const task of ['编剧','设定主库修改','分镜','声画剪辑','成片终审']) check({...web,task},false);
  for (const task of ['剧本盲审','分镜质检','成片初筛']) {
    for (const authorized of [true,1,'true',undefined,false]) check({...web,task,authorized},authorized === true);
  }
  check({subagent:'true',EnableWriteTools:true}, false);
  for (const host of ['local','antigravity','agy']) {
    const route = {...final,task:'剧本盲审',host,requestedModel:neon+'-high'};
    check(route,true);
    for (const key of ['EnableWriteTools','EnableSubagentTools']) {
      for (const value of [0,'false',undefined,true]) check({...route,[key]:value},false);
    }
  }
});

test('直调请求需档位后缀且与实际回执一致，离线命令不回显无关正文', () => {
  const agy = {...base, host:'agy',requestedModel:neon+'-high'};
  for (const requestedModel of [neon,neon+'-xhigh',carbon+'-high',null,{},undefined]) check({...agy,requestedModel},false);
  check({...agy,modelMode:neon+'-high'},true);
  check({...agy,modelMode:neon+'-xhigh'},false);
  check({...agy,modelMode:null},false);
  const file = fileURLToPath(new URL('../源码/模型路由核验.mjs', import.meta.url));
  const run = input => spawnSync(process.execPath,[file],{input,encoding:'utf8',windowsHide:true});
  const good = run(JSON.stringify(agy));
  assert.equal(good.status,0);
  assert.equal(JSON.parse(good.stdout).status,'prechecked');
  for (const input of ['{"text":"纸面测试原文"',JSON.stringify({...agy,modelMode:'纸面测试原文'}),'null']) {
    const bad = run(input);
    assert.equal(bad.status,1);
    assert.equal(JSON.parse(bad.stdout).status,'blocked');
    assert.doesNotMatch(bad.stdout+bad.stderr,/纸面测试原文/u);
  }
});

test('网页异构文稿兜底核实降级原因与图文输入，成片初筛仍可带声画', () => {
  const web = {host:'web',authorized:true,task:'核心对白比稿',fallbackReason:'前序模型不可用'};
  for (const inputs of [['video'],['audio'],['text','video','audio']]) {
    check({...web, inputs},false);
    check({...web, task:'成片初筛', inputs},true);
  }
  for (const fallbackReason of [null,undefined,' ',true]) check({...web, fallbackReason},false);
  for (const modelMode of [neon,carbon]) check({...web, modelMode, inputs:['text','image']},true);
});

test('异构高配白名单与常规创作共用宿主档位门禁，Flash 请求不能以 Opus 回执越权', () => {
  const opus = { ...final, task:'核心对白比稿', inputs:['text'],modelMode:'claude-opus-5-5',rounds:1 };
  const sonnet = { ...opus, modelMode:'claude-sonnet-5-5',fallbackFrom:opus.modelMode,fallbackReason:'限额' };
  for (const patch of [opus,sonnet]) {
    for (const Model of ['flash','flash_lite','pro','inherit']) check({...patch,Model}, ['pro','inherit'].includes(Model));
  }
});
