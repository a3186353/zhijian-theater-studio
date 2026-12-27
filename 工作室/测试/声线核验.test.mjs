import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { auditVoiceTable } from '../源码/声线核验.mjs';

const table = (binding='小汐.wav',mode='视频原生直出',settings='1.35 / 0.72') =>
  '| 角色 / 声域 | 默认出声策略 | 锁定母版 / voice_id | 推荐 cfg / temp |\n|---|---|---|---|\n| 小汐 | '+mode+' | '+binding+' | '+settings+' |';
const sample = {file:'小汐.wav',durationSec:4,source:'frozen',integratedLufs:-16,group:false};
const run = (markdown, patch={}) => auditVoiceTable({markdown,samples:[{...sample,...patch}]});

test('声线：模板替换后实测元数据可核，拒绝空表和占位，缺元数据或路径不符只提示', () => {
  const tpl = fs.readFileSync(new URL('../模板/角色声线总表.md',import.meta.url),'utf8');
  const md = tpl.replace(/^\| .*<角色名>.*$/mu,'| 小汐 | 清脆 | 视频原生直出 | [录音](./小汐.wav) | 1.35 / 0.72 | 全片 -14 LUFS | 禁用群声 |');
  const r = run(md);
  assert.deepEqual([r.errors,r.warnings,r.metrics.matched],[[],[],1]);
  for (const doc of [tpl, '# 声线', table().replace('小汐 |','小汐 | 漏列 |')]) {
    assert.match(run(doc).errors.join(),/未找到|列数/u);
  }
  for (const q of [auditVoiceTable({markdown:table()}),run(table('错目录/小汐.wav'))]) {
    assert.deepEqual(q.errors,[]);
    assert.ok(q.warnings.length);
    assert.equal(q.metrics.matched,0);
  }
});

test('声线：冻结单条干声目标与全片分开，3–6 秒只约束同集来源且仅提示', () => {
  for (const d of [2.99,3,6,6.01]) {
    const r=run(table(),{durationSec:d,source:'episode'});
    assert.deepEqual(r.errors,[]);
    assert.equal(r.warnings.some(w=>w.includes('3–6')),d<3||d>6);
    assert.deepEqual(run(table(),{durationSec:d}).warnings,[]);
  }
  assert.match(run(table(),{integratedLufs:-14}).warnings.join(),/-16/u);
  assert.doesNotMatch(run(table(),{source:'episode',integratedLufs:-14}).warnings.join(),/-16/u);
  assert.match(run(table(),{source:'guide'}).warnings.join(),/预演/u);
});

test('声线：样本时长守 15 秒上限，无关录音不串绑，重复相对路径和非法元数据拦截', () => {
  assert.deepEqual(run(table(),{durationSec:15}).errors,[]);
  assert.match(run(table(),{durationSec:15.001}).errors.join(),/15/u);
  assert.deepEqual(run(table('另一人.wav'),{durationSec:16}).errors,[]);
  for (const patch of [{durationSec:0},{durationSec:'4'},{durationSec:Infinity},{integratedLufs:'-16'},{source:'unknown'},{group:0},{file:'  '}]) {
    assert.ok(run(table(),patch).errors.length);
  }
  const duplicate=auditVoiceTable({markdown:table(),samples:[sample,{...sample,file:'./小汐.WAV'}]});
  assert.match(duplicate.errors.join(),/重复/u);
});

test('声线：明确多人母版不能绑单人弹幕或固化，现场齐喊、禁用提示和未知声源不误判', () => {
  for (const mode of ['单人弹幕','固定克隆','固化 .breeze']) {
    assert.match(run(table('小汐.wav',mode),{group:true}).errors.join(),/群声/u);
    assert.deepEqual(run(table('小汐.wav',mode),{group:false}).errors,[]);
  }
  for (const mode of ['实景现场群声','视频原生直出','现场齐喊，禁止单人弹幕或固化 .breeze']) {
    assert.deepEqual(run(table('小汐.wav',mode),{group:true}).errors,[]);
  }
  assert.deepEqual(auditVoiceTable({markdown:table('小汐.wav','单人弹幕')}).errors,[]);
});

test('声线：仅有 ID 可单列，强情绪无锚点不要求母版，推荐参数只提示，禁止回显', () => {
  assert.equal(run(table('voice_id=private_code','固定克隆','1.0 / 0.72')).metrics.ids,1);
  assert.deepEqual(run(table('—','强情绪单人无锚点设计')).warnings,[]);
  assert.match(run(table('voice_id=private_code','强情绪单人无锚点设计')).errors.join(),/voice_id/u);
  assert.deepEqual(run(table('voice_id=private_code','固定克隆（原为强情绪单人无锚点设计）')).errors,[]);
  assert.match(run(table('小汐.wav','平叙','2.1 / 0.72')).warnings.join(),/cfg/u);
  assert.match(run(table('小汐.wav','平叙','abc / 0.72')).warnings.join(),/参数/u);
  assert.match(run(table('—','固定克隆')).warnings.join(),/母版/u);
  const secret=run(table('private/秘密.wav','固定克隆'),{file:'private/秘密.wav',group:true});
  assert.doesNotMatch(JSON.stringify(secret),/private|秘密|小汐/u);
});

test('声线：不把否定语、条件文案及备选策略硬判为群声克隆', () => {
  for (const mode of ['实景群声，不固化 .breeze', '非单人弹幕', '现场齐喊 / 固定克隆', '若改为单人弹幕则另选音源', '现场齐喊（排除固定克隆）']) {
    assert.deepEqual(run(table('小汐.wav', mode), {group:true}).errors, []);
  }
  assert.match(run(table('小汐.wav', '用于单人弹幕'), {group:true}).errors.join(), /群声/u);
  assert.match(run(table('小汐.wav', '固定克隆'), {group:undefined}).warnings.join(), /单人/u);
});

test('声线：路径分隔符与相对路径归一，同名跨目录不误绑，多行只报出错行', () => {
  const markdown = table('甲/小汐.wav', '单人弹幕') + '\n| 小叶 | 单人弹幕 | 乙/小汐.wav | 1.35 / 0.72 |';
  const r = auditVoiceTable({markdown, samples:[
    {...sample, file:'./甲\\小汐.wav'},
    {...sample, file:'乙/小汐.wav', group:true},
  ]});
  assert.equal(r.metrics.matched, 2);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /第 4 行/u);
  assert.deepEqual(run('~~~md\n' + markdown + '\n~~~').metrics.matched, 0);
  for (const samples of [null, '音频.wav', [null]]) assert.ok(auditVoiceTable({markdown, samples}).errors.length);
});

test('声线：仅复核各模式明确给出的推荐参数，省略可选列不报错', () => {
  for (const [mode, low, high] of [['平叙',1.15,1.4], ['强情绪 Voice Design',1.35,1.75], ['固定克隆',1,1.75]]) {
    for (const n of [low-0.01,low,high,high+0.01]) {
      const r = run(table('小汐.wav', mode, 'cfg='+n+' / temp=0.72'));
      assert.deepEqual(r.errors, []);
      assert.equal(r.warnings.some(w=>w.includes('cfg')), n < low || n > high);
    }
  }
  assert.deepEqual(run(table('母版：`小汐.wav`（`BreezeBlue` 精裁）', '固定克隆', '`1.15–1.35`')).warnings, []);
  assert.match(run(table('小汐.wav', '固定克隆', '1.15–1.90')).warnings.join(), /cfg/u);
  const r = auditVoiceTable({markdown:'| 锁定母版 |\n|---|\n| 小汐.wav |',samples:[{file:'小汐.wav',durationSec:5}]});
  assert.deepEqual([r.errors,r.warnings,r.metrics.matched], [[],[],1]);
});

test('声线：候选和禁用列不抢占实绑列，否定说明不冒充实际用途', () => {
  const mixed = '| 默认出声策略 | 候选 voice_id | 锁定母版 |\n|---|---|---|\n| 单人弹幕 | aa | 小汐.wav |';
  assert.match(run(mixed,{durationSec:21}).errors.join(),/15/u);
  assert.deepEqual(run(mixed.replace('锁定母版','禁用 voice_id')+'\n\n'+table(),{group:true}).errors,[]);
  const design='强情绪单人弹幕走无锚点 Voice Design';
  assert.match(run(table('voice_id=aa',design)).errors.join(),/voice_id/u);
  assert.match(run(table('aa',design).replace('锁定母版 / voice_id','voice_id')).errors.join(),/voice_id/u);
  for (const mode of ['**固定克隆**','BreezeBlue 固定克隆（常驻）']) {
    assert.match(run(table('小汐.wav',mode),{group:true}).errors.join(),/群声/u);
  }
  const r=run(table('小汐.wav','实景群声。禁止以下用法，单人弹幕，固定克隆'),{group:true});
  assert.deepEqual(r.errors,[]);
  assert.match(r.warnings.join(),/复核/u);
});

test('声线：实采样本旧表头可核，多来源合写不猜单条音频', () => {
  const old = binding => table(binding).replace('锁定母版 / voice_id','锁定母版 / voice_id / 实采样本');
  assert.equal(run(old('小汐.wav')).metrics.matched, 1);
  assert.match(run(old('小汐.wav'),{durationSec:16}).errors.join(),/15/u);
  const r=run(old('原声或小汐.wav'));
  assert.equal(r.metrics.rows,1);
  assert.equal(r.metrics.matched,0);
  assert.match(r.warnings.join(),/未匹配/u);
  const angled = auditVoiceTable({
    markdown: table('[小汐](<../04 声音/小汐.wav>)'),
    samples: [{ ...sample, file: '../04 声音/小汐.wav' }],
  });
  assert.deepEqual([angled.errors, angled.warnings, angled.metrics.matched], [[], [], 1]);
});

test('换源仅对同一角色、阶段、声场提示并听，原母版不重复填',()=>{
  const make=(seg,sha256,voiceField='现场',voiceStage='成年')=>({seg,refs:[{mediaType:'audio',voiceKey:'小汐',sha256,voiceField,voiceStage}]});
  const shots=[make('S01','a'),make('S02','b','电话'),make('S03','c','现场','少年'),make('S04','a'),make('S05','d')];
  const {metrics,warnings}=auditVoiceTable({markdown:table(),samples:[sample],shots});
  assert.deepEqual(metrics.换源.map(c=>[c.prev.seg,c.next.seg]),[['S04','S05']]);
  assert.equal(warnings.length,1);
});
