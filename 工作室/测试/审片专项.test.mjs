import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectDraft } from '../入口/专项预检.mjs';
import { MEDIA_CHECKS, parseMediaAuditReply, SIX_TIER_META, 解析看片回执, mediaReviewContract } from '../源码/盲审打包与回填.mjs';
const sha = 'c'.repeat(64);
const clip = '晚渡.mp4';
const checks = Object.fromEntries(MEDIA_CHECKS.map(k => [k, k === 'lip_sync_os' ? 'unverified' : 'pass']));
const trim = { tier: '2_trim', in_sec: 0.25, out_sec: 6 };
const repair = { tier: '3_post_fix', repair_in_sec: 1, repair_out_sec: 4, flow_pack_hint: '玻璃后文字在手掌后，不改表演。' };
const read = (item, extra = {}, opts = {}) => parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify({
  verdict: 'PROVISIONAL', base_sha256: sha, items: [{ clip_id: clip, checks, ...item }], ...extra,
}) + '<<<END_MEDIA_AUDIT_JSON>>>', { requireChecks: true, expectedBaseSha256: sha, clipDurationSecMap: { [clip]: 6 }, ...opts });
test('按每片原始画面时长核裁切和修补窗，禁止用容器音轨尾巴扩窗', () => {
  for (const v of [trim, repair]) assert.equal(read(v).items.length, 1);
  for (const v of [{ ...trim, out_sec: 6.001 }, { ...repair, repair_out_sec: 6.01 }]) assert.throws(() => read(v), /超过.*时长/);
  for (const limit of [undefined, -1, 0, '6', true]) assert.throws(() => read(trim, {}, { clipDurationSecMap: { [clip]: limit } }), /画面时长/);
  for (const v of [true, [], ' ', null, '0.5']) assert.throws(() => read({ ...trim, in_sec: v }), /起止秒|数值/);
});
test('严格回读拒绝局修只在自然语言定位，旧回执仍可按旧协议读取', () => {
  const byText = { tier: '3_post_fix', flow_pack_hint: '处理 1–4s 手部遮挡' };
  assert.throws(() => read(byText), /repair_in_sec/);
  assert.equal(read(byText, {}, { requireChecks: false, clipDurationSecMap: null }).items.length, 1);
  assert.equal(read({ tier: '3_post_fix', action: 'OpenFilm 补音' }).items.length, 1);
  assert.throws(() => read({ ...repair, flow_pack_hint: {} }), /备料提示/);
});

test('局修备料单段上限 15 秒，严格预检不放过会被截断的后半段', () => {
  const opts = { clipDurationSecMap: { [clip]: 24 } };
  const window = { ...repair, repair_in_sec: 2.1, repair_out_sec: 17.1 };
  const overflow = { ...window, repair_out_sec: 17.101 };
  assert.equal(read(window, {}, opts).items[0].repair_out_sec, 17.1);
  for (const [start,end] of [[0.351,15.351],[2.01,17.01]]) {
    assert.equal(read({...repair,repair_in_sec:start,repair_out_sec:end},{},opts).items.length,1);
  }
  assert.throws(() => read(overflow, {}, opts), /Flow.*15.*拆/u);
  assert.equal(read(overflow, {}, { ...opts, requireChecks: false }).items.length, 1);
  assert.equal(read({ ...overflow, flow_pack_hint: '', action: 'OpenFilm 补音' }, {}, opts).items.length, 1);
});

test('长段交接单保留明确修补窗，只对局部重抽给出不越界的 3–5 秒候选', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reroll-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, clip);
  fs.writeFileSync(file, 'test-clip');
  const manifest = { baseSha256: sha, requiredChecks: MEDIA_CHECKS, clipPathMap: { [clip]: file },
    clipSha256Map: { [clip]: createHash('sha256').update('test-clip').digest('hex') } };
  const preview = (length, start, end, tier = '5_must_reroll') => {
    const item = { clip_id: clip, tier, checks, root_cause: 'text_blur', action: '复核片中投影',
      repair_in_sec: start, repair_out_sec: end, in_sec: 1, out_sec: 9 };
    const body = { verdict: 'REVISE', base_sha256: sha, items: [item] };
    fs.writeFileSync(path.join(dir, '回执.md'), '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify(body) + '<<<END_MEDIA_AUDIT_JSON>>>');
    fs.writeFileSync(path.join(dir, '03_附件发送清单.json'), JSON.stringify({ ...manifest, clipDurationSecMap: { [clip]: length } }));
    return 解析看片回执({ id: 'PJ504', dir }, { 回执: '回执.md', 期望片段: clip }).交接单预览;
  };
  const early = preview(15, 0, 0.5, '4_optional_reroll');
  assert.match(early, /返修窗 0s–0.5s/u);
  assert.match(early, /局部补拍候选 0s–3s/u);
  assert.match(preview(45, 44.8, 45), /局部补拍候选 42s–45s/u);
  assert.match(preview(20, 5, 10), /局部补拍候选 5s–10s/u);
  assert.match(preview(20, 5, 10.001), /返修窗 5s–10.001s.*拆段/u);
  for (const args of [[14.999, 0, 3], [45.001, 0, 3], [20, 0, 20], [20], [20, 2, 5, '3_post_fix']]) {
    assert.doesNotMatch(preview(...args), /局部补拍候选|拆段/u);
  }
});
test('新协议验证完整底稿哈希，严重度与档位一致，重拍或回剪不得标暂定', () => {
  assert.throws(() => read(trim, { base_sha256: sha.slice(0, 12) }), /指纹/);
  assert.equal(read(trim, { base_sha256: sha.slice(0, 12) }, { requireChecks: false }).items.length, 1);
  assert.throws(() => read({ ...trim, severity: 'Blocker' }), /严重度/);
  for (const tier of ['4_optional_reroll', '5_must_reroll', '6_edit_recover']) {
    const item = { tier, action: '仅修对应镜头', root_cause: 'text_blur', severity: SIX_TIER_META[tier].severity };
    assert.throws(() => read(item), /PROVISIONAL/);
    assert.equal(read(item, { verdict: 'REVISE' }).items[0].tier, tier);
  }
});


test('新回执不允许拿待核和无意义值签 PASS，空白模板不能直接签发', () => {
  const inspectedCapabilities = { sentAudioStream: true, sentContinuousVideo: true, canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true };
  const item = { tier: '1_keep', checks: { ...checks, lip_sync_os: 'pass' } };
  const sign = variant => read({ ...item, checks: { ...item.checks, ...variant } }, { verdict: 'PASS' }, { inspectedCapabilities });
  assert.equal(sign({ text_ui_clean: 'warn', face_outfit_prop: 'na' }).verdict, 'PASS');
  for (const value of ['unverified', '未知', '???', '待核', { status: 'pending' }]) {
    assert.throws(() => sign({ axis_hand: value }), /未核|状态无效/);
  }
  assert.equal(sign({ face_outfit_prop: { status: 'pass', notes: '连续' } }).verdict, 'PASS');
  assert.equal(read({ ...trim, checks: { ...item.checks, usable_window: 'trim' } }, { verdict: 'PASS' }, { inspectedCapabilities }).verdict, 'PASS');
});

const fullAudio = { sentAudioStream:true, sentContinuousVideo:true,
  canVerifyLipSyncAndVoiceover:true, canVerifySilenceDropAndAudioBridge:true };
const signKeep = (extraChecks={}, caps={}, requireChecks=true) => read({
  tier:'1_keep', checks:{ ...checks, lip_sync_os:'pass', ...extraChecks },
}, { verdict:'PASS' }, { inspectedCapabilities:{ ...fullAudio, ...caps }, requireChecks });

test('严格初筛不得自授终审签收资格，旧离线回执仍按原协议读', () => {
  const extra = { finalSignoffEligible:true };
  assert.throws(() => signKeep({}, extra), /越权.*终审/u);
  assert.ok(!mediaReviewContract({ ...fullAudio, ...extra }).verdict.includes('PASS'));
  assert.equal(signKeep({}, { finalSignoffEligible:false }).verdict, 'PASS');
  assert.equal(signKeep({}, extra, false).verdict, 'PASS');
});

test('严格初筛七项均不适用不能直接签 PASS，部分不适用与待复核仍可读', () => {
  assert.throws(()=>signKeep(Object.fromEntries(MEDIA_CHECKS.map(k=>[k,'warn']))),/只有警告/u);
  const empty = Object.fromEntries(MEDIA_CHECKS.map((key,i) => [key, [' NA ', 'n/a', {status:'不适用'}][i%3]]));
  assert.throws(() => signKeep(empty), /全部不适用/u);
  assert.throws(() => read({...trim, checks:empty}, {verdict:'PASS'}, {inspectedCapabilities:fullAudio}), /全部不适用/u);
  assert.equal(signKeep({...empty, usable_window:'pass'}).verdict, 'PASS');
  assert.equal(read({tier:'1_keep', checks:empty}, {}, {inspectedCapabilities:fullAudio}).verdict, 'PROVISIONAL');
  assert.equal(signKeep(empty, {}, false).verdict, 'PASS');
});

test('严格初筛直接采用不兼容明示声桥或抽静失败，补充说明及其他档位不推断', () => {
  for (const key of ['audio_bridge', 'jl_bridge', 'silence_drop', '声桥', '抽静']) {
    for (const value of ['fail', false, {status:'失败'}, {pass:false}]) {
      assert.throws(() => signKeep({[key]:value}), /直接采用与失败项冲突/u);
    }
  }
  assert.equal(signKeep({audio_bridge:{status:'warn', notes:'待核'}, audio_notes:false}).verdict, 'PASS');
  assert.equal(signKeep({audio_bridge:'失败后已经修复'}).verdict, 'PASS');
  assert.equal(signKeep({audio_bridge:'fail'}, {}, false).verdict, 'PASS');
  assert.equal(read({...trim, checks:{...checks, audio_bridge:'fail'}}, {verdict:'REVISE'}).verdict, 'REVISE');
});

test('代理失败、无画面和无音轨均不得因请求开关拥有审听权限', async () => {
  const { inspectSubmittedStream } = await import('../源码/盲审打包与回填.mjs');
  const source = { hasAudio: true, width: 720, height: 1280, durationSec: 6, videoDurationSec: 6 };
  const probe = proxyInfo => inspectSubmittedStream(clip, source, { includeProxyVideo: true, proxyInfo });
  assert.throws(() => probe(null), /代理/);
  assert.throws(() => probe({ ...source, width: null }), /画面/);
  assert.throws(() => probe({ ...source, videoDurationSec: 3 }), /截断/);
  assert.equal(probe({ ...source, hasAudio: false }).hasAudio, false);
  assert.equal(probe(source).hasAudio, true);
  assert.equal(inspectSubmittedStream(clip, source, {}), null);
  assert.equal(inspectSubmittedStream(clip, source, { includeVideo: true, includeProxyVideo: true }), source);
});


test('裁切和后期微修不能用布尔假冒签，完整哈希按十六进制比较', () => {
  const inspectedCapabilities = { sentAudioStream: true, sentContinuousVideo: true, canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true };
  for (const tier of [trim, { tier: '3_post_fix', action: '平面补字' }]) {
    for (const value of [false, { pass: false }, { result: false }]) {
      assert.throws(() => read({ ...tier, checks: { ...checks, lip_sync_os: value } }, { verdict: 'PASS' }, { inspectedCapabilities }), /未核|失败/);
    }
  }
  assert.equal(read(trim, { base_sha256: sha.toUpperCase() }).items.length, 1);
  assert.equal(read({ ...trim, in_sec: '0.25' }, { base_sha256: sha.slice(0, 12) }, { clipDurationSecMap: null }).items.length, 1);
});

test('严格回读拒绝同项状态互相矛盾，单值和含义相同的别名保留兼容', () => {
  const review = lip_sync_os => read({ tier: '1_keep', checks: { ...checks, lip_sync_os } });
  for (const value of [{ status: 'na', result: 'n/a' }, { status: 'n/a', result: 'na' }]) {
    assert.throws(() => review(value), /冲突|越权/);
  }
  for (const value of [{ status: 'unverified', pass: true }, { status: 'na', verdict: 'PASS' }, { result: 'warn', pass: true }]) {
    assert.throws(() => review(value), /冲突.*lip_sync_os/);
  }
  for (const value of [{ status: 'unverified', notes: '待听' }, { result: 'warn' }, { verdict: 'na', status: ' NA ' }]) {
    assert.equal(review(value).verdict, 'PROVISIONAL');
  }
  const inspectedCapabilities = { sentAudioStream: true, sentContinuousVideo: true, canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true };
  const sign = axis_hand => read({ tier: '1_keep', checks: { ...checks, lip_sync_os: 'pass', axis_hand } }, {verdict:'PASS'}, {inspectedCapabilities});
  assert.throws(() => sign({ status: 'pass', result: 'fail' }), /冲突.*axis_hand/);
  assert.equal(sign({ verdict: 'PASS', pass: true }).verdict, 'PASS');
  assert.equal(read({ tier: '1_keep', checks: { ...checks, axis_hand: { status: 'warn', pass: true } } }, {}, { requireChecks: false }).verdict, 'PROVISIONAL');
});

test('严格回读拒绝伪装成单个字段的数组，不把数值当作补拍说明', () => {
  for (const broken of [{ verdict: ['PROVISIONAL'] }, { base_sha256: [sha] }]) assert.throws(() => read(trim, broken), /须为文字/);
  for (const broken of [{ clip_id: [clip] }, { tier: ['2_trim'] }]) assert.throws(() => read({ ...trim, ...broken }), /须为文字/);
  assert.throws(() => read({ tier: '5_must_reroll', root_cause: 'text_blur', action: 123 }, { verdict: 'REVISE' }), /须为文字/);
  assert.equal(read({ ...trim, summary: '保留上半场。' }).items[0].clip_id, clip);
});

test('静帧阶段优先于互相矛盾的能力声明，契约与回执边界一致', () => {
  const caps = { reviewStage: 'contact_sheet_static_pre_screen', sentAudioStream: true, sentContinuousVideo: true,
    canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true };
  assert.ok(!mediaReviewContract(caps).verdict.includes('PASS'));
  const item = { tier: '1_keep', checks: { ...checks, lip_sync_os: 'pass' } };
  assert.throws(() => read(item, { verdict:'PASS' }, { inspectedCapabilities:caps }), /越权/);
  assert.throws(() => read(item, {}, { inspectedCapabilities:caps }), /越权/);
  const full = { ...caps, reviewStage: 'continuous_video_pre_screen' };
  assert.equal(read(item, { verdict:'PASS' }, { inspectedCapabilities:full }).verdict,'PASS');
});

test('未知或损坏的阶段不授予连续视频审听权限，未写阶段的旧包仍兼容', () => {
  const full = { sentAudioStream:true, sentContinuousVideo:true, canVerifyLipSyncAndVoiceover:true, canVerifySilenceDropAndAudioBridge:true };
  const sign = inspectedCapabilities => read({ tier:'1_keep', checks:{ ...checks, lip_sync_os:'pass' } }, { verdict:'PASS' }, { inspectedCapabilities });
  assert.equal(sign(full).verdict, 'PASS');
  for (const reviewStage of [null, 'unknown', ['continuous_video_pre_screen'], 'contact_sheet_static_pre_screen ']) {
    const caps = { ...full, reviewStage };
    assert.ok(!mediaReviewContract(caps).verdict.includes('PASS'));
    assert.throws(() => sign(caps), /越权/);
    assert.equal(read(trim, {}, { inspectedCapabilities:caps }).verdict, 'PROVISIONAL');
  }
});

test('缺音轨清单必须逐条列出片名', () => {
  const full = { sentAudioStream:true, sentContinuousVideo:true, canVerifyLipSyncAndVoiceover:true, canVerifySilenceDropAndAudioBridge:true };
  for (const missingAudioClips of [[null], ['  '], [false], [[clip]], {}, null]) {
    const inspectedCapabilities = { ...full, missingAudioClips };
    assert.ok(!mediaReviewContract(inspectedCapabilities).verdict.includes('PASS'));
    assert.throws(() => read(trim, {}, { inspectedCapabilities }), /能力声明/);
  }
  assert.equal(read(trim, {}, { inspectedCapabilities:{...full, missingAudioClips:[clip]} }).verdict, 'PROVISIONAL');
  const inspectedCapabilities = { ...full, missingAudioClips:['另一个片段.mp4'] };
  const signed = { tier:'1_keep', checks:{ ...checks, lip_sync_os:'pass' } };
  assert.ok(!mediaReviewContract(inspectedCapabilities).verdict.includes('PASS'));
  assert.throws(() => read(signed, {verdict:'PASS'}, {inspectedCapabilities}), /越权/);
  assert.throws(() => read(signed, {}, {inspectedCapabilities}), /越权/);
  assert.equal(read(trim, {}, {inspectedCapabilities}).verdict, 'PROVISIONAL');
});

test('底稿版本和预检指纹禁止用单项数组或数字代替文本', () => {
  const req = { 专项:'审片', sha256:sha, baseVersion:'1', clips:[{ clipId:clip, videoDurationSec:6 }],
    reply:'<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify({ verdict:'PROVISIONAL', base_sha256:sha, base_version:'1',
      items:[{ clip_id:clip, checks, ...trim }] }) + '<<<END_MEDIA_AUDIT_JSON>>>' };
  assert.equal(inspectDraft(req).状态, 'prechecked');
  assert.throws(() => inspectDraft({...req, sha256:[sha]}), /sha256/);
  for (const v of [['1'], 1, false]) {
    assert.throws(() => read(trim, {base_version:v}), /base_version/);
    assert.throws(() => inspectDraft({...req, baseVersion:v}), /baseVersion|底稿版本/);
  }
  assert.equal(read(trim, {base_version:1}, {requireChecks:false}).baseVersion, '1');
  assert.equal(read(trim, {base_version:null}).baseVersion, null);
});

test('全集覆盖必须由完整且唯一的片名逐一证明，单批数量相同仍可能漏片', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-receipt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, clip);
  fs.writeFileSync(file, 'test-clip');
  const body = { verdict:'PROVISIONAL', base_sha256:sha, items:[{clip_id:clip,tier:'1_keep',checks}] };
  fs.writeFileSync(path.join(dir, '单据.md'), '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify(body) + '<<<END_MEDIA_AUDIT_JSON>>>');
  const request = (extra = {}) => 解析看片回执({id:'PJ504',dir},{回执:'单据.md',期望片段:clip,...extra});
  assert.equal(request().全集完整覆盖, false);
  const manifest = { baseSha256:sha, timelineOrder:[clip], requiredChecks:MEDIA_CHECKS, clipPathMap:{[clip]:file},
    clipSha256Map:{[clip]:createHash('sha256').update('test-clip').digest('hex')},
    clipDurationSecMap:{[clip]:6}, inspectedCapabilities:{sentContinuousVideo:false,sentAudioStream:false} };
  const probe = (delta, params) => {
    fs.writeFileSync(path.join(dir,'03_附件发送清单.json'), JSON.stringify({...manifest,...delta}));
    return request(params);
  };
  assert.equal(probe({}).全集完整覆盖,true);
  assert.equal(probe({requiredChecks:[...MEDIA_CHECKS].reverse()}).全集完整覆盖,true);
  for (const requiredChecks of [null, {}, [], MEDIA_CHECKS.slice(1), [...MEDIA_CHECKS.slice(1),MEDIA_CHECKS[1]]]) {
    assert.throws(() => probe({requiredChecks}), /requiredChecks/);
  }
  for (const inspectedCapabilities of [undefined, {}, {sentAudioStream:false}, {sentContinuousVideo:'false',sentAudioStream:false}]) {
    const legacy = probe({inspectedCapabilities});
    assert.equal(legacy.完整覆盖核验,true);
    assert.equal(legacy.全集完整覆盖,false);
  }
  assert.equal(probe({clipDurationSecMap:undefined}).全集完整覆盖,false);
  assert.equal(probe({ timelineOrder:['漏片.mp4'] }).全集完整覆盖,false);
  assert.equal(probe({ timelineOrder:[clip,'漏片.mp4'] }, {期望片段:clip+','+clip}).全集完整覆盖,false);
  assert.equal(probe({localDivertedClips:['移交.mp4']}).全集完整覆盖,false);
  assert.equal(probe({timelineOrder:[clip,'漏片.mp4']}).完整覆盖核验,true);
  const validBatch = {batch:1, clips:[clip]};
  assert.equal(probe({batches:[validBatch]}).全集完整覆盖,true);
  assert.equal(probe({batches:[validBatch, {batch:2, clips:[clip]}]}).全集完整覆盖,true);
  for (const delta of [
    {batches:[validBatch, {batch:2, clips:['漏片.mp4']}]}, {batches:[null]}, {batches:[]},
    {clipPathMap:{...manifest.clipPathMap, '漏片.mp4':file}},
    {clipDurationSecMap:{...manifest.clipDurationSecMap, '漏片.mp4':6}},
    {clipSha256Map:{...manifest.clipSha256Map, '漏片.mp4':sha}},
    {localDivertedClips:false},
  ]) {
    const result = probe(delta);
    assert.equal(result.全集完整覆盖,false);
    assert.equal(result.完整覆盖核验,true);
  }
  assert.throws(() => probe({baseSha256:[sha]}), /指纹/);
});

test('成片初筛提示里的示例须能实际回读，七项与当前回执一致，撤掉音轨后不可签收口型',()=>{
  const file=new URL('../源码/红队网页桥/prompts/漫剧成片初筛助手_提示词.md',import.meta.url);
  const src = fs.readFileSync(file,'utf8');
  const matches=[...src.matchAll(/^<<<MEDIA_AUDIT_JSON>>>\s*([\s\S]*?)\s*<<<END_MEDIA_AUDIT_JSON>>>/gmu)];
  assert.equal(matches.length,1);
  const raw=matches[0][0].replace('<微封指纹>',sha);
  const known = {expectedBaseSha256:sha,requireChecks:true,inspectedCapabilities:{
    sentContinuousVideo:true,sentAudioStream:true,canVerifyLipSyncAndVoiceover:true,canVerifySilenceDropAndAudioBridge:true
  }};
  const result=parseMediaAuditReply(raw,known);
  for (const item of result.items) assert.deepEqual(Object.keys(item.checks).sort(),[...MEDIA_CHECKS].sort());
  const muted={...known, inspectedCapabilities:{...known.inspectedCapabilities, sentAudioStream:false}};
  assert.equal(parseMediaAuditReply(raw,muted).items[0].checks.lip_sync_os,'warn');
  const signed=JSON.parse(matches[0][1].replace('<微封指纹>',sha));
  signed.items[0].checks.lip_sync_os='pass';
  const claim='<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(signed)+'<<<END_MEDIA_AUDIT_JSON>>>';
  assert.equal(parseMediaAuditReply(claim,known).items[0].checks.lip_sync_os,'pass');
  assert.throws(()=>parseMediaAuditReply(claim,muted),/lip_sync_os/u);
  const missing=JSON.parse(matches[0][1].replace('<微封指纹>',sha));
  delete missing.items[0].checks[MEDIA_CHECKS[1]];
  assert.throws(()=>parseMediaAuditReply('<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(missing)+'<<<END_MEDIA_AUDIT_JSON>>>',known),/检查项缺失/u);
});

const retake = (patch, seconds=20) => read({
  tier:'5_must_reroll', action:'按核定范围处理', root_cause:'text_blur', ...patch,
}, {verdict:'REVISE'}, {clipDurationSecMap:{[clip]:seconds}}).items[0];

test('B 轨同镜连续两次失败后重抽必须拆短，旧回执不从处置文字猜次数', () => {
  for (const tier of ['4_optional_reroll','5_must_reroll']) {
    for (const n of [2,3]) {
      const item = {tier,b_track_failure_streak:n};
      for (const reroll_scope of [undefined,'full','local']) {
        assert.throws(()=>retake({...item,reroll_scope}),/B 轨.*拆短/u);
      }
      assert.equal(retake({...item,reroll_scope:'split'}).b_track_failure_streak,n);
    }
    assert.equal(retake({tier,b_track_failure_streak:1,reroll_scope:'full'}).reroll_scope,'full');
    assert.ok(!Object.hasOwn(retake({tier,action:'B 轨连续失败两次'}),'b_track_failure_streak'));
  }
  for (const n of ['2',true,-1,1.5,null]) assert.throws(()=>retake({b_track_failure_streak:n}),/b_track_failure_streak/u);
  assert.equal(read({...trim,b_track_failure_streak:2}).items[0].tier,'2_trim');
});

test('长段已标局部坏窗不得全重抽，核原片时长不拿可用窗冒充修补窗', () => {
  for (const tier of ['4_optional_reroll','5_must_reroll']) {
    const item = {tier,root_cause:'text_blur',action:'复核',reroll_scope:'full',repair_in_sec:0,repair_out_sec:3};
    for (const seconds of [15,20,45]) {
      for (const start of [0,seconds-5]) {
        const patch = {...item,repair_in_sec:start,repair_out_sec:start+(start ? 5 : 3)};
        assert.throws(()=>retake(patch,seconds),/局部.*整条/u);
        for (const reroll_scope of ['local','split']) assert.equal(retake({...patch,reroll_scope},seconds).reroll_scope,reroll_scope);
      }
      assert.equal(retake({...item,repair_out_sec:seconds},seconds).reroll_scope,'full');
      assert.equal(retake({tier,reroll_scope:'full',in_sec:0,out_sec:3},seconds).reroll_scope,'full');
    }
    for (const n of [14.999,45.001]) assert.equal(retake(item,n).reroll_scope,'full');
    assert.throws(()=>retake({...item,reroll_scope:'FULL'}),/reroll_scope/u);
    assert.throws(()=>read(item,{verdict:'REVISE'},{clipDurationSecMap:null,requireChecks:false}),/画面时长/u);
  }
});

test('Flow 单镜拟局修轮次只接受第一或第二轮，原 3A 后期和未标旧稿兼容', () => {
  for (const n of [1,2]) assert.equal(read({...repair,flow_round:n}).items[0].flow_round,n);
  for (const n of [3,0,-1,'1',1.5,true,null]) assert.throws(()=>read({...repair,flow_round:n}),/flow_round/u);
  assert.throws(()=>read({tier:'3_post_fix',action:'补音',flow_round:1}),/flow_round/u);
  assert.ok(!Object.hasOwn(read(repair).items[0],'flow_round'));
  assert.equal(Object.hasOwn(mediaReviewContract(),'optionalRepair'),false);
  assert.deepEqual(mediaReviewContract({}, { repair:true }).optionalRepair.flow_round,[1,2]);
});

test('同批返修逐片核对并在交接单保留拆短和轮次，不串镜累计', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-split-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const items = [
    {clip_id:'1.mp4',tier:'4_optional_reroll',b_track_failure_streak:2,reroll_scope:'split'},
    {clip_id:'2.mp4',tier:'4_optional_reroll',b_track_failure_streak:1,reroll_scope:'full'},
    {clip_id:'3.mp4',...repair,flow_round:2},
  ];
  const preview=()=>{
    const body='<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({verdict:'REVISE',items})+'<<<END_MEDIA_AUDIT_JSON>>>';
    fs.writeFileSync(path.join(dir,'回执.md'),body);
    return 解析看片回执({id:'PJ504',dir},{回执:'回执.md'}).交接单预览;
  };
  const text=preview();
  assert.match(text,/1\.mp4.*B 轨.*2.*拆短/u);
  assert.match(text,/2\.mp4.*B 轨.*1.*整条/u);
  assert.match(text,/3\.mp4.*Flow.*第 2 轮/u);
  items[2].flow_round=3;
  assert.throws(preview,/flow_round/u);
});

test('B 轨按本镜连续结果核验，成功清零，方案改名不能绕过拆短', () => {
  const fail = {plan_id:'方案甲',result:'failed'};
  const pass = {...fail,result:'passed'};
  const other = {...fail,plan_id:'方案乙'};
  const attempts = (...b_track_attempts)=>({b_track_attempts,reroll_scope:'full'});
  assert.throws(()=>retake(attempts(pass,fail,fail)),/拆短/u);
  assert.equal(retake(attempts(fail,pass,fail)).b_track_failure_streak,1);
  assert.throws(()=>retake(attempts(fail,other)),/拆短/u);
  assert.equal(retake(attempts(fail,fail,pass)).b_track_failure_streak,0);
  assert.throws(()=>retake({...attempts(fail,fail),b_track_failure_streak:1}),/不一致/u);
  const history = {b_track_attempts:[fail,fail]};
  assert.deepEqual(retake({...history,reroll_scope:'split'}).b_track_attempts,history.b_track_attempts);
  assert.equal(read({...repair,...history,flow_round:1}).items[0].b_track_failure_streak,2);
  for (const bad of [null,[],{},[null],[{plan_id:' ',result:'failed'}],[{...pass,result:'pending'}]]) {
    assert.throws(()=>retake({b_track_attempts:bad}),/b_track_attempts/u);
  }
});

test('返修交接逐档标记待补时码，裁切窗不替代坏窗，越过本镜画面末端即拒收', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-review-time-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const preview = patch => {
    const item = {clip_id:clip, root_cause:'text_blur', action:'核对字幕', ...patch};
    const body = {verdict:'REVISE', items:[item]};
    fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify(body)+'<<<END_MEDIA_AUDIT_JSON>>>');
    return 解析看片回执({id:'PJ504',dir},{回执:'回执.md'}).交接单预览;
  };
  for (const tier of ['3_post_fix','4_optional_reroll','5_must_reroll','6_edit_recover']) {
    const item = {tier, in_sec:0, out_sec:6, root_cause:'text_blur', action:'复查'};
    assert.match(preview(item), /晚渡\.mp4.*待补返修窗.*0\.1s/u);
    const ok = {...item,repair_in_sec:5.9,repair_out_sec:6};
    assert.match(preview(ok), /返修窗 5\.9s–6s/u);
    assert.doesNotMatch(preview(ok), /待补返修窗/u);
    assert.equal(read(ok,{verdict:'REVISE'}).items[0].repair_out_sec,6);
    assert.throws(()=>read({...ok,repair_out_sec:6.001},{verdict:'REVISE'}),/超过画面时长/u);
    assert.throws(()=>read({...ok,repair_in_sec:null},{verdict:'REVISE'}),/局修区间非法/u);
  }
  assert.doesNotMatch(preview(trim),/待补返修窗/u);
  assert.doesNotMatch(preview({tier:'1_keep'}),/待补返修窗/u);
  assert.throws(()=>read({...trim,out_sec:null}),/合法起止秒/u);
  assert.throws(()=>read({...repair,repair_in_sec:null,repair_out_sec:null}),/repair_in_sec/u);
});

test('付费重拍前交接单按镜号分开必须补与建议省钱，剪辑追回不混入拍板队列', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-review-paid-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const items = [
    {clip_id:'A.mp4',tier:'5_must_reroll',root_cause:'text_blur',action:'重拍字幕'},
    {clip_id:'B.mp4',tier:'4_optional_reroll'},
    {clip_id:'C.mp4',tier:'6_edit_recover'},
  ].map(it=>({...it,repair_in_sec:0,repair_out_sec:1.1}));
  fs.writeFileSync(path.join(dir,'回执.md'),'<<<MEDIA_AUDIT_JSON>>>'+JSON.stringify({verdict:'REVISE',items})+'<<<END_MEDIA_AUDIT_JSON>>>');
  const result=解析看片回执({id:'PJ504',dir},{回执:'回执.md'});
  const sections=result.交接单预览.split('## ').slice(1);
  assert.equal(result.需拍板或重抽数,2);
  for (const [heading,id] of [['建议省钱','B.mp4'],['必须补','A.mp4']]) {
    const part=sections.find(section=>section.split('\n')[0].includes(heading));
    assert.match(part,/重拍前请拍板/u);
    assert.deepEqual(part.match(/[ABC]\.mp4/gu),[id]);
    assert.match(part,/返修窗 0s–1\.1s/u);
  }
});
