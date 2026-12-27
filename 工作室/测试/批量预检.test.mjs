import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectDraft } from '../入口/专项预检.mjs';
import { analyzeShotDirectingRisks } from '../源码/导演体检.mjs';
import { mediaReviewContract } from '../源码/盲审打包与回填.mjs';
const cli = fileURLToPath(new URL('../入口/专项预检.mjs', import.meta.url));
const dir = fileURLToPath(new URL('../示例/留一点海/参考/PJ901-PROP-001/1.0.0/', import.meta.url));
const script = '# 渡口\n## 场 1\n**小汐〔开口〕**　等等。';
const pipe = (input, args = []) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', windowsHide: true });

const inspectShots = (...items) => inspectDraft({ 专项: '导演', items });
const ticket = { seg: '票图', duration: 5, prompt: '参考 @图片1 船票。', refs: [{ mediaType: 'image', tag: '@图片1' }] };
const voice = { seg: '小汐', duration: 5, prompt: '小汐以 @音频1 [画内开口]：“等等。”' };

test('导演空槽不把路牌、门牌和招牌文字当作说话', () => {
  for (const prompt of ['全程无声。路牌：“渡口”。', '全程无声。招牌：“面馆”。', '门牌：“暂停营业”。全程无声。']) {
    assert.equal(inspectShots({ ...voice, prompt, refs: [] }).状态, 'prechecked', prompt);
  }
  const spoken = '全程无声。路牌：“渡口”。小汐[画内开口]：“渡口。”';
  assert.match(inspectShots({ ...voice, prompt: spoken, refs: [] }).错误.join(' '), /含 2 字直出台词/u);
});

test('导演显式开口的英文和数字需音色，运镜词与编号保持静默', () => {
  for (const text of ['Help.', '1234', 'A-01']) {
    const shot = { ...voice, prompt: '小汐[画内开口]：“' + text + '”', refs: [] };
    assert.match(inspectShots(shot).错误.join(' '), /直出台词缺音色参考P0/u);
    assert.equal(inspectShots({ ...shot, prompt: '编号：“' + text + '”' }).状态, 'prechecked');
  }
});

test('导演空槽识别分类标签内空格和全角数字，不误算有效实绑', () => {
  for (const tag of ['@图片 1', '＠图片１', '＠音频　１', '@视频 2', '｛｛ref １｝｝']) {
    assert.match(inspectShots({ ...ticket, prompt: '参考 ' + tag + '。', refs: [] }).错误.join(' '), /参考槽越界/u, tag);
  }
  assert.equal(inspectShots({ ...ticket, prompt: '参考 ＠图片 １。' }).状态, 'prechecked');
});

test('导演空槽逐镜核对船票与声槽，不能借用另一镜的参考', () => {
  const voiced = { ...voice, refs: [{ mediaType: 'audio', tag: '@音频1' }] };
  assert.equal(inspectShots(ticket, voiced).状态, 'prechecked');
  assert.match(inspectShots(ticket, { ...voice, refs: [] }).错误.join(' '), /参考槽越界.*小汐.*音越界:1/u);
  assert.match(inspectShots({ ...ticket, refs: [] }, voiced).错误.join(' '), /参考槽越界.*票图.*图越界:1/u);
  assert.match(inspectShots({ ...ticket, prompt: '参考 {{ref 1}} 船票。', refs: [] }).错误.join(' '), /参考槽越界/u);
});

test('导演空槽即使省略标签也要检查直出角色音色', () => {
  const item = { ...voice, prompt: '小汐[画内开口]：“等等。”', refs: [] };
  assert.match(inspectShots(item).错误.join(' '), /直出台词缺音色参考P0/u);
});

test('导演空槽兼容默镜、后配、未提供参考清单及普通体检', () => {
  assert.equal(inspectShots({ ...voice, prompt: '小汐挥手。', refs: [] }).状态, 'prechecked');
  assert.equal(inspectShots({ ...voice, prompt: '小汐[画内开口]：“等等。”', refs: [],
    audioPlan: 'zero_ref_post_tts', postTtsReason: '局部补音' }).状态, 'prechecked');
  assert.equal(inspectShots(voice).状态, 'prechecked');
  assert.deepEqual(analyzeShotDirectingRisks({ ...voice, refs: [] }).errors, []);
});

function happyShot(tags) {
  return {
    seg: '渡口02', duration: 5, channel: 'oiioii_happywan',
    prompt: '5 秒，16:9，1080p。\n@图片1 和 @图片2 为船票正反面，参考 @视频1。小汐以 @音频1 [画内开口]：“等等。”\nLocked-off tripod shot, no cuts.',
    refs: ['image', 'audio', 'image', 'video'].map((mediaType, i) => ({ mediaType, tag: tags[i] })),
  };
}

test('导演实绑按镜内媒体类型编号，音画标签互换即使总数吻合也阻断', () => {
  const swapped = happyShot(['@音频1', '@图片1', '@图片2', '@视频1']);
  const result = inspectShots(swapped);
  assert.equal(result.状态, 'blocked');
  assert.match(result.错误.join(' '), /渡口02.*附件1.*@音频1.*@图片1/u);
  assert.match(result.错误.join(' '), /渡口02.*附件2.*@图片1.*@音频1/u);
});

test('导演实绑同类附件标签不能对调、跨号或重复，正文可以多次引用同一附件', () => {
  const good = happyShot(['@图片1', '@音频1', '@图片2', '@视频1']);
  const repeat = { ...good, seg: '渡口03', prompt: good.prompt.replace('船票正反面', '船票正反面，随后再看 @图片1') };
  assert.equal(inspectShots(good, repeat).状态, 'prechecked');
  for (const [tags, message] of [
    [['@图片2', '@音频1', '@图片1', '@视频1'], /附件1.*@图片2.*@图片1/u],
    [['@图片1', '@音频2', '@图片2', '@视频1'], /附件2.*@音频2.*@音频1/u],
    [['@图片1', '@音频1', '@图片2', '@视频0'], /附件4.*@视频0.*@视频1/u],
    [['@图片1', '@音频1', '@图片1', '@视频1'], /附件3.*重复.*@图片1/u],
    [['@图片1', '@音频1', ' @图片０１ ', '@视频1'], /附件3.*重复/u],
  ]) {
    const r = inspectShots(happyShot(tags));
    assert.equal(r.状态, 'blocked', JSON.stringify(tags));
    assert.match(r.错误.join(' '), message);
  }
});

test('导演实绑兼容无标签和字母别名，未指明渠道或使用 Toonflow 时不套用分类编号', () => {
  for (const tags of [[], ['@图片A', '@音频B', '@图片2', '@视频C'], [null, '旧称', '@图片 2', '@视频1']]) {
    assert.equal(inspectShots(happyShot(tags)).状态, 'prechecked');
  }
  const legacy = happyShot(['@图片1', '@音频2', '@图片3', '@视频4']);
  for (const channel of [undefined, 'oiioii_seedance25', 'standalone_txt']) {
    assert.equal(inspectShots({ ...legacy, channel }).状态, 'prechecked');
  }
  const toon = { ...legacy, channel: 'toonflow_seedance25', duration: 20,
    prompt: '参考 {{ref 1}} 与 {{ref 3}}，小汐以 {{ref 2}} [画内开口]：“等等。”参考 {{ref 4}}。' };
  assert.equal(inspectShots(toon).状态, 'prechecked');
  const mixed = happyShot([undefined, '@音频A', '@图片1', '@视频1']);
  assert.match(inspectShots(mixed).错误.join(' '), /附件3.*@图片1.*@图片2/u);
});

test('导演实绑批量预检只阻断标签错误的记录，保留下一条相同镜号的正确实绑', () => {
  const rows = [['@图片1', '@音频1', '@图片2', '@图片3'], ['@图片1', '@音频1', '@图片2', '@视频1']]
    .map((tags, i) => JSON.stringify({ id: String(i), 专项:'导演', items:[happyShot(tags)] }));
  const p = pipe(rows.join('\n'));
  assert.equal(p.status, 1);
  const reports = p.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(reports.map(x => x.状态), ['blocked', 'prechecked']);
  assert.match(reports[0].错误.join(' '), /附件4.*@图片3.*@视频1/u);
});

test('逐行隔离，单行失败不会吞后续，更不能执行写入、联网或付费指令', () => {
  const good = JSON.stringify({ id: 's', 专项: '编剧', script, targetSec: 3 });
  const bad = JSON.stringify({ id: 'p', 专项: 'sync --check' });
  const r = pipe('\ufeff' + [good, '', bad, '{', good].join('\r\n'));
  assert.equal(r.status, 1);
  const rows = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(rows.map(x => x.行), [1, 3, 4, 5]);
  assert.deepEqual(rows.map(x => x.状态), ['prechecked', 'blocked', 'blocked', 'prechecked']);
  assert.deepEqual(rows[0].指标, rows.at(-1).指标);
  assert.doesNotMatch(r.stdout, /technical_verified/);
  assert.equal(pipe(' \n').status, 1);
  assert.equal(pipe(good).status, 0);
});

test('导演预检不向无场次、弹幕混正场的剧本报出百分百覆盖，禁止读任意引用路径', () => {
  const item = { seg: 'S01', prompt: '接过船票。', duration: 4 };
  const check = script => inspectDraft({ 专项: '导演', script, items: [item] });
  for (const text of ['**小汐〔开口〕**　等等。', '## 场 1\n**弹幕〔画外〕**　等等。']) {
    const r = check(text);
    assert.equal(r.状态, 'blocked');
    assert.notEqual(r.指标.coveragePct, 100);
  }
  assert.throws(() => inspectDraft({ 专项: '导演', items: [{ ...item, refs: [{ absPath: '/nope' }] }] }), /元数据/);
});

test('只允许从指定图片目录取图，内联与文件两种输入的尺寸和格式一致', () => {
  const name = '蓝鲸船票.png';
  const f = fs.readFileSync(path.join(dir, name));
  const data = { 专项: '美术', id: 'p', images: [{ name }] };
  const local = pipe(JSON.stringify(data), ['--图片目录', dir]);
  const inline = inspectDraft({ ...data, images: [{ name, base64: f.toString('base64') }] });
  assert.equal(local.status, 0);
  assert.deepEqual(JSON.parse(local.stdout).指标, inline.指标);
  assert.equal(inline.指标[0].width, 1000);
  for (const n of ['../' + name, 'x\\' + name, 'C:' + name, 'x.png:ads']) {
    assert.throws(() => inspectDraft({ ...data, images: [{ name: n }] }, dir), /单一文件名/);
  }
});

test('剪辑提醒和审片结论不能替代定稿签收', () => {
  const timeline = { fps: 24, shots: [{ id: 'S1', video: { src: 's.mp4', vf: 'minterpolate=fps=30' } }],
    subtitles: [{ start: 0, end: 1, text: '快走。' }, { start: 1.04, end: 2, text: '现在？' }] };
  const r = inspectDraft({ 专项: '剪辑', timeline });
  assert.match(r.警告.join(' '), /光流/);
  assert.match(r.警告.join(' '), /字幕刷新间隔/);
  const sha256 = 'a'.repeat(64);
  const clips = [{ clipId: 'v', videoDurationSec: 1 }];
  const item = { clip_id: 'v', tier: '1_keep', checks: { face_outfit_prop: 'pass', causal_setup: 'pass', axis_hand: 'pass',
    lip_sync_os: 'unverified', artifacts_extra: 'warn', usable_window: 'pass', text_ui_clean: 'pass' } };
  const reply = verdict => '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify({ verdict, items: [item], base_sha256: sha256 }) + '<<<END_MEDIA_AUDIT_JSON>>>';
  const scan = verdict => inspectDraft({ 专项: '审片', reply: reply(verdict), sha256, clips });
  assert.equal(scan('PROVISIONAL').状态, 'prechecked');
  assert.throws(() => scan('PASS'), /越权/);
});

test('拒绝无效档位时给机器可用的七项契约，不混入受限签发选项', () => {
  const sha256 = 'b'.repeat(64);
  const reply = '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify({ verdict: 'PROVISIONAL', base_sha256: sha256,
    items: [{ clip_id: 'v', tier: '4_flow' }] }) + '<<<END_MEDIA_AUDIT_JSON>>>';
  const report = pipe(JSON.stringify({ id: 'r', 专项: '审片', sha256, clips: [{ clipId: 'v', videoDurationSec: 4 }], reply }));
  assert.equal(report.status, 1);
  const { 契约, 错误 } = JSON.parse(report.stdout);
  assert.match(错误[0], /未知分流档位/);
  assert.ok(!契约.verdict.includes('PASS'));
  assert.equal(契约.requiredChecks.length, 7);
  assert.deepEqual(契约.requiredByTier['3_post_fix/3B'], ['repair_in_sec', 'repair_out_sec', 'flow_pack_hint']);
  assert.equal(契约.severity['2_trim'], 'Minor');
});

test('交接结构按需返回可回读的分场模板，符合格式的正文不重复附带模板', () => {
  const check = text => inspectDraft({专项:'编剧', script:text, targetSec:30, syncPolicy:{requireSourceMap:true}});
  const template = check(script).契约.分场格式;
  assert.ok(template);
  const out = check(template);
  assert.equal(out.状态, 'prechecked');
  assert.equal(out.指标.台词总句数, 2);
  assert.equal(out.指标.有声弹幕句数, 1);
  assert.equal(out.指标.无声弹幕句数, 1);
  assert.ok(out.指标.默演累计秒 > 0);
  assert.doesNotMatch(out.警告.join(' '), /缺戏眼|对照|缺集末状态/);
  assert.equal(out.契约, undefined);
});

test('导演短表从同一份 items 带出，两种写法冲突时留空，不用占位话冒签',()=>{
  const items=[
    {seg:'S08',directing:{subjectId:'甲',mustSee:'推开门',handoff:'门缝漏光'}},
    {seg:'S09',directing:{subjectId:'乙',change:'缩回手',handoff:'握住信纸'}},
  ];
  const draft=()=>JSON.parse(pipe(JSON.stringify({id:'short',专项:'导演表',items}),['--起草']).stdout);
  const check=()=>inspectDraft({专项:'导演表',items,markdown:draft().markdown});
  assert.deepEqual(check().错误,[]);
  assert.equal(check().指标.shots,2);
  assert.deepEqual(draft().待核,[]);
  items[1].directing.mustSee='伸手';
  assert.equal(draft().待核.length,1);
  assert.match(check().错误.join(),/可见变化/);
  delete items[1].directing.mustSee;
  items[0].directing.handoff='待填';
  assert.match(check().错误.join(),/承接未填/);
});

for (const role of ['编剧', '美术', '导演', '剪辑', '审片']) {
  test('--格式 ' + role + ' 单行示例可直接回送预检', () => {
    const sample = pipe('{', ['--格式', role]);
    assert.equal(sample.status, 0, sample.stderr);
    assert.equal(sample.stdout.trim().split('\n').length, 1);
    const row = JSON.parse(sample.stdout);
    assert.equal(row.专项, role);
    assert.ok(row.id);
    if (role === '美术') {
      assert.equal(row.argv[0], '--图片目录');
      assert.equal(path.isAbsolute(row.argv[1]), false);
      assert.equal(path.resolve(path.dirname(cli), '../..', row.argv[1]), path.resolve(dir));
      assert.equal(row.images[0].base64, undefined);
      assert.equal(pipe(sample.stdout).status, 1, '标准输入不能授权读图');
    } else assert.equal(row.argv, undefined);
    const replay = spawnSync(process.execPath, [cli, ...(row.argv ?? [])], {
      cwd: path.resolve(path.dirname(cli), '../..'), input: sample.stdout, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(replay.status, 0, replay.stdout || replay.stderr);
    const result = JSON.parse(replay.stdout);
    assert.equal(result.状态, 'prechecked');
    assert.equal(result.id, row.id);
    assert.deepEqual(result.错误, []);
    if (role === '编剧') {
      assert.equal(result.契约, undefined);
      assert.equal(result.指标.台词总句数, 2);
      assert.ok(row.syncPolicy.requireSourceMap);
    }
    if (role === '美术') assert.equal(result.指标[0].sendable, true);
    if (role === '导演') assert.equal(result.指标.coveragePct, 100);
    if (role === '剪辑') assert.deepEqual(result.指标, { shots: 1, subtitles: 1 });
    if (role === '审片') {
      assert.equal(result.指标.verdict, 'PROVISIONAL');
      assert.deepEqual(result.指标.tiers, ['1_keep']);
      const reply = JSON.parse(row.reply.slice('<<<MEDIA_AUDIT_JSON>>>'.length, -'<<<END_MEDIA_AUDIT_JSON>>>'.length));
      assert.deepEqual(Object.keys(reply.items[0].checks), mediaReviewContract().requiredChecks);
      assert.ok(Object.values(reply.items[0].checks).every(status => status === 'unverified'));
    }
  });
}

test('导演与剪辑格式示例实绑单屏卡、原声音色、原速与配乐抽静，修改边界可检出', () => {
  const pick = role => JSON.parse(pipe('', ['--格式',role]).stdout);
  const shot = pick('导演');
  const item = shot.items[0];
  assert.equal(item.channel,'oiioii_happywan');
  assert.match(item.prompt,/^4 秒，16:9，1080p。/u);
  assert.match(item.prompt,/Locked-off tripod shot, no cuts\.$/u);
  assert.ok(item.hud.fields.length);
  assert.equal(inspectDraft(shot).状态, 'prechecked');
  const muted = structuredClone(shot);
  muted.items[0].refs = item.refs.filter(r => r.mediaType !== 'audio');
  assert.equal(inspectDraft(muted).状态,'blocked');
  item.hud.fields = ['一','二','三','四','五'];
  assert.ok(inspectDraft(shot).错误.some(x=>x.includes('单屏HUD超项')));
  const edit = pick('剪辑');
  const drop = edit.timeline.audioMix.silenceDrops[0];
  const first = edit.timeline.shots[0];
  assert.equal(first.video.speed,1);
  assert.equal(first.video.muted,false);
  assert.equal(drop.anchorShotId, first.id);
  assert.deepEqual(drop.tracks,['bgm']);
  assert.equal(inspectDraft(edit).警告.some(x=>x.includes('抽静时长')),false);
  drop.duration=0.401;
  assert.equal(inspectDraft(edit).警告.some(x=>x.includes('抽静时长')),true);
});

test('格式查询只接受一个已知岗位，不接受写入动作或额外路径', () => {
  for (const args of [[], ['constructor'], ['质检 采用'], ['美术', '--图片目录', dir]]) {
    const r = pipe(JSON.stringify({ id: 's', 专项: '编剧', script }), ['--格式', ...args]);
    assert.equal(r.status, 1);
    assert.ok(Array.isArray(JSON.parse(r.stdout)['--格式']));
  }
});

test('完整 JSON 漏结束标记、错写清单、七项同名替换都阻断，保留下一条可用回执', () => {
  const q = JSON.parse(pipe('', ['--格式', '审片']).stdout);
  const end = '<<<END_MEDIA_AUDIT_JSON>>>';
  const lines = [q.reply.slice(0, -end.length), q.reply + q.reply,
    q.reply.replace('"items":', '"clips":'),
    q.reply.replace('"causal_setup":', '"freeze_drop":').replace('"artifacts_extra":', '"audio_bridge":'),
    q.reply.replace('"lip_sync_os":"unverified"', '"lip_sync_os":{"status":"pass","note":"unverified"}'),
    q.reply].map((reply, i) => JSON.stringify({ ...q, id: 'D' + i, reply }));
  const out = pipe(lines.join('\n'));
  assert.equal(out.status, 1);
  const rows = out.stdout.trim().split(/\r?\n/).map(s => JSON.parse(s));
  assert.equal(rows.length, lines.length);
  for (const [i, re] of [/截断/, /多个/, /items/, /causal_setup.*artifacts_extra/, /越权|口型/].entries()) {
    assert.equal(rows[i].状态, 'blocked');
    assert.match(rows[i].错误.join(' '), re);
    assert.equal(rows[i].契约.requiredChecks.length, 7);
  }
  assert.equal(rows.at(-1).指标.verdict, 'PROVISIONAL');
});

const draft = (...rows) => {
  const out = pipe(rows.map(r => JSON.stringify(r)).join('\n'), ['--起草']);
  const data = out.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(data.length, rows.length);
  return data;
};
const sha = 'a'.repeat(64);
const clips = [{ clipId: 'A.mov', videoDurationSec: 6.4 }, { clipId: 'B.mov', videoDurationSec: 8 }];
const review = { id: 'rq1', 专项: '审片', sha256: sha, baseVersion: '2', clips };

test('起草按本批实片生成七项未核，档位保留空，补经手决定后才可过初筛', () => {
  const [r] = draft(review);
  assert.equal(r.状态, 'draft');
  const v = r.草稿;
  assert.deepEqual([v.base_sha256, v.base_version, v.verdict], [sha, '2', 'PROVISIONAL']);
  assert.deepEqual(v.items.map(x => x.clip_id), ['A.mov', 'B.mov']);
  for (const item of v.items) {
    assert.equal(item.tier, null);
    assert.deepEqual(Object.keys(item.checks), mediaReviewContract().requiredChecks);
    assert.deepEqual([...new Set(Object.values(item.checks))], ['unverified']);
  }
  const check = () => inspectDraft({ ...review, reply: '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify(v) + '<<<END_MEDIA_AUDIT_JSON>>>' });
  assert.throws(check, /档位/u);
  Object.assign(v.items[0], { tier: '2_trim', in_sec: .4, out_sec: 6.4 });
  Object.assign(v.items[1], { tier: '3_post_fix', repair_in_sec: 2.25, repair_out_sec: 5.75, flow_pack_hint: '仅修背景白块' });
  assert.equal(check().指标.verdict, 'PROVISIONAL');
  v.items[0].checks.lip_sync_os = 'pass';
  assert.throws(check, /越权/u);
  v.items[0].checks.lip_sync_os = 'unverified';
  v.items.pop();
  assert.throws(check, /漏审/u);
});

test('起草真实发送清单只取指定批次，原路径、指令与分流片均不外带', () => {
  const manifest = { baseSha256: sha, baseVersion: '3.1', requiredChecks: mediaReviewContract().requiredChecks,
    timelineOrder: ['A.mov', '本机.mov', 'B.mov'], localDivertedClips: ['本机.mov'],
    clipDurationSecMap: { 'A.mov': 6.4, 'B.mov': 8, '本机.mov': 5 },
    batches: [{ batch: 1, clips: ['A.mov'] }, { batch: 2, clips: ['B.mov'], recommendedCommand: '本机私有', files: ['不外带'] }] };
  const row = { id: 'b2', 专项: '审片', manifest, batch: 2 };
  const partial = { ...manifest, batches: manifest.batches.slice(0, 1) };
  const [r, all, stale, single] = draft(row, { ...row, batch: undefined }, { ...row, batch: undefined, manifest: partial },
    { ...row, batch: undefined, manifest: { ...partial, timelineOrder: ['A.mov', '本机.mov'] } });
  assert.equal(stale.状态, 'blocked');
  assert.equal(r.状态, 'draft');
  assert.equal(r.草稿.base_version, '3.1');
  assert.deepEqual(r.草稿.items.map(v => v.clip_id), ['B.mov']);
  assert.doesNotMatch(JSON.stringify(r), /本机|不外带|A\.mov/u);
  assert.equal(all.状态, 'blocked');
  assert.deepEqual(single.草稿.items.map(v => v.clip_id), ['A.mov']);
  for (const bad of draft(
    { ...row, batch: 3 }, { ...row, clips }, { ...row, sha256: 'a'.repeat(64) },
    ...[{ baseSha256: 'bad' }, { requiredChecks: ['旧检查'] }, { batches: [...manifest.batches, manifest.batches[1]] },
      { clipDurationSecMap: {} }, { localDivertedClips: ['B.mov'] }, { batches: [{batch:1,clips:['B.mov']}, manifest.batches[1]] }]
      .map(patch => ({ ...row, manifest: { ...manifest, ...patch } }))
  )) assert.equal(bad.状态, 'blocked');
});

test('起草拒绝空片、重名、缺指纹和已有决定，不得将旧回执重置为未核', () => {
  const bad = draft(...[{ sha256: 'a'.repeat(16) }, { clips: [] }, { clips: [clips[0],clips[0]] }, { clips: [{clipId:'A',videoDurationSec:0}] },
    { clips: [{clipId:' ',videoDurationSec:1}] }, { baseVersion: 3 }, { reply:'已有回执' }, { items:[] },
    { clips:[{...clips[0],tier:'5_must_reroll'}] }, { verdict: 'PASS' }].map(v => ({ ...review, ...v })), review);
  assert.equal(bad.pop().状态, 'draft');
  for(const item of bad) assert.equal(item.状态, 'blocked');
});

test('起草编剧交接精确到场头、原表行与列，保留正文及含转义竖线的原话，不代定处理方式', () => {
  const source = ['# 暮色', '## 场 1A｜码头', '她握住票。', '## 场 1B｜甲板', '> **戏眼**：给谁留票？', '她收手。',
    '## 集末状态', '- 票在小汐口袋。', '## 原著逐段对照', '| 理由 | 处理 | 行号 | 原著要点 |', '|---|---|---|---|',
    '| 留白\\|不解释 | 保留动作，压缩旁白 | L1 | 票面 |', '| 旧事 | S1删 | L2 | 昨天 |'].join('\r\n');
  const [r]=draft({id:'s',专项:'编剧',script:source});
  assert.equal(r.状态,'draft');
  assert.deepEqual(r.草稿.戏眼, [{场号:'1A',场头行:2}]);
  assert.deepEqual(r.草稿.处理, [{行:12,列:2,理由列:1,原处理:'保留动作，压缩旁白',原理由:'留白\\|不解释'}]);
  assert.ok(r.草稿.可选处理.includes('保留'));
  assert.ok(r.草稿.可选处理.includes('L1–L2因果修补'));
  assert.doesNotMatch(JSON.stringify(r.草稿),/她握住票/u);
  for (const op of r.草稿.可选处理) {
    const res = inspectDraft({专项:'编剧',script:source.replace('保留动作，压缩旁白',op),syncPolicy:{requireSourceMap:true}});
    assert.doesNotMatch(res.警告.join(' '),/处理方式需核对/u);
  }
});

test('起草编剧拒绝空脚本，表头不明时拒绝猜列，提示缺失与占位戏眼', () => {
  const a={id:'s',专项:'编剧',script:'## 场 1｜渡口\n> **戏眼**：待填。\n她弯腰。\n## 原著逐段对照\n| 行号 | 处理 | 处理 | 要点 |\n| L1 | 保留动作 | 保留 | 票 |'};
  const [bad,none,out]=draft({...a,script:''},{...a,script:'# 未分场'},a);
  assert.equal(bad.状态,'blocked');
  assert.equal(none.状态,'blocked');
  assert.equal(out.草稿.戏眼.length,1);
  assert.deepEqual(out.草稿.处理,[]);
  assert.match(out.警告.join(' '),/重复列/u);
});

test('实绑跨岗预检核图源，明确同文件同版冲突才阻断；跨剧风格、抽静落点仅提醒', () => {
  const ref = { mediaType:'image', assetId:'PJ901-MEDIA-1', version:'1.0.0', role:'画风锚点', rel:'锚图.png', sha256:'a'.repeat(64) };
  const a = { ...ticket, seg:'S1', ownerTag:'PJ902-SHOT-002@1', refs:[ref] };
  const b = { ...ticket, seg:'S2', refs:[{...ref,sha256:'b'.repeat(64)}] };
  assert.equal(inspectShots(a).状态,'prechecked');
  assert.match(inspectShots(a).警告.join(' '),/画风.*PJ901.*PJ902/u);
  assert.match(inspectShots(a,b).错误.join(' '),/S1.*S2.*SHA/u);
  const q = { 专项:'剪辑', timeline: { shots: ['A','B'].map(id => ({id,video:{src:id+'.mov'}})),
    audioMix:{ silenceDrops:[{anchorShotId:'B',offsetSec:-.5,duration:.4,tracks:['bgm']}] } },
    videoTimeline:[{id:'A',start:0},{id:'B',start:.2}] };
  assert.match(inspectDraft(q).警告.join(' '),/早于片头/u);
  q.videoTimeline[1].start=6;
  assert.doesNotMatch(inspectDraft(q).警告.join(' '),/早于片头/u);
});

test('起草新表重新识列，表后备注不混入重排建议', () => {
  const table = ['## 场 1｜渡口', '浪声。', '## 原著逐段对照', '| 行号 | 要点 | 处理 | 理由 |', '|---|---|---|---|',
    '| L1 | 进站 | 保留 | 需要 |', '', '备注 | 与原表无关', '', '| 理由 | 处理 | 行号 | 原著要点 |',
    '|---|---|---|---|', '| 不解释 | 未定 | L2 | 换票 |', '', '备注 | 不外带'].join('\n');
  const [out] = draft({id:'s',专项:'编剧',script:table});
  assert.deepEqual(out.草稿.处理,[{行:12,列:2,理由列:1,原处理:'未定',原理由:'不解释'}]);
  assert.equal(out.警告.length,1);
});

test('起草不接收损坏的本机分流表或带路径的片名', () => {
  const request = (clipId, localDivertedClips) => ({id:'m',专项:'审片',manifest:{baseSha256:sha,
    requiredChecks:mediaReviewContract().requiredChecks, batches:[{batch:1,clips:[clipId]}],
    clipDurationSecMap:{[clipId]:8},localDivertedClips}});
  for (const res of draft(request('A.mov','A.mov'),request('A.mov',[' A.mov ']),request('F:/私有/A.mov',[]),
    request('..\\私有\\A.mov',[]), {...review,clips:[{clipId:'/home/A.mov',videoDurationSec:4}]})) {
    assert.equal(res.状态,'blocked');
    assert.doesNotMatch(JSON.stringify(res),/私有|home/u);
  }
});

test('起草识别反引号列、多项空戏眼，无法识别的表格必须有反馈', () => {
  const a={id:'s',专项:'编剧',script:'## 场 1｜港\n> **戏眼**：待填。\n> **认知差**：待补。\n她抬头。\n## 原著逐段对照\n| 行号 | 要点 | 处理 | 理由 |\n|---|---|---|---|\n| L1 | 港口 | 未定 | 起点 |'};
  const wrap = s => String.fromCharCode(96)+s+String.fromCharCode(96);
  const [one,two]=draft({...a,script:a.script.replace(/行号|要点|处理|理由/gu,wrap)}, {...a,script:a.script.replace(/行号|要点|处理|理由/gu,'未知')});
  assert.equal(one.草稿.处理[0].列,3);
  assert.equal(one.草稿.戏眼.length,1);
  assert.match(two.警告.join(' '),/未识别表头/u);
  assert.deepEqual(two.草稿.处理,[]);
});

test('起草按发送批次顺序取件，完整时间线查漏片和字面错片，分流别名不能混入', () => {
  const manifest = {baseSha256:sha,requiredChecks:mediaReviewContract().requiredChecks,
    clipDurationSecMap:{'A.mov':6.4,'B.mov':8},timelineOrder:['A.mov','B.mov','本机.mov'],
    localDivertedClips:['本机.mov'],batches:[{batch:1,clips:['B.mov','A.mov']}]};
  const sample = patch => ({ id:'static', 专项:'审片', manifest:{...manifest,...patch} });
  const result = draft(sample({}), sample({timelineOrder:['B.mov','本机.mov']}),
    sample({timelineOrder:['A.mov','B.mov','本机.mov','漏片.mov']}),
    sample({timelineOrder:['A.mov','B.mov','B.mov']}),
    sample({timelineOrder:undefined,localDivertedClips:['a.MOV']}),
    sample({timelineOrder:undefined,localDivertedClips:['X.mov','X.mov']}),
    sample({timelineOrder:['a.mov','B.mov','本机.mov']}),
    {...review,clips:[clips[0],{...clips[0],clipId:'a.MOV'}]});
  assert.deepEqual(result.shift().草稿.items.map(x=>x.clip_id),['B.mov','A.mov']);
  for (const r of result) assert.equal(r.状态,'blocked');
});

test('无字幕时损坏或重复的切点显式提醒，不能吞掉原本的突变变速提示', () => {
  const q = { 专项:'剪辑',timeline:{ shots:[{id:'A',video:{src:'a.mov',morphHazard:true,speed:1.1}},{id:'B',video:{src:'b.mov'}}],
    audioMix:{silenceDrops:[{anchorShotId:'B',offsetSec:-.5,duration:.3}]} } };
  for (const videoTimeline of [[{id:'B',start:-2}], [{id:'B',start:2},{id:'B',start:3}], [null], '0']) {
    const r = inspectDraft({...q,videoTimeline});
    assert.equal(r.状态,'prechecked');
    assert.match(r.警告.join(' '),/切点.*未核/u);
    assert.match(r.警告.join(' '),/突变段变速提醒/u);
  }
  assert.doesNotMatch(inspectDraft(q).警告.join(' '), /切点.*未核/u);
  assert.match(inspectDraft({...q,videoTimeline:[{id:'A',start:0},{id:'B',start:.2}]}).警告.join(' '),/早于片头/u);
});

test('剪辑裁点写到审片字段或视频地址里时给出提醒，正确字段及带井号的文件名不误报', () => {
  const check = video => {
    const q = { 专项:'剪辑', timeline:{ shots:[{id:'A',video}] } };
    const copy = structuredClone(q);
    const r = inspectDraft(q);
    assert.deepEqual(q, copy);
    assert.equal(r.状态, 'prechecked');
    return r.警告.filter(w => w.includes('裁点字段'));
  };
  const clip = { src:'A.mov' };
  for (const video of [
    { ...clip, in_sec:0.4, out_sec:6.4 }, { ...clip, out_sec:6.4 },
    { ...clip, in:0, in_sec:0.4 }, { src:'A.mov#t=0.4,6.4' },
  ]) assert.match(check(video).join(' '), /A.*video\.in.*video\.out/u);
  for (const video of [clip, { ...clip, in:0.4, out:6.4 }, { src:'A#t=0.4,6.4.mov' },
    { ...clip, in:0, in_sec:0, out:6.4, out_sec:6.4 }]) assert.deepEqual(check(video), []);
  const sample = JSON.parse(pipe('', ['--格式','剪辑']).stdout);
  const video = sample.timeline.shots[0].video;
  assert.ok(video.in > 0);
  assert.equal(video.out - video.in, 4);
  assert.deepEqual(check(video), []);
});

test('审片草稿独立列出终审三项，既不代签，也不混进七项初筛',()=>{
  const [r]=draft(review);
  assert.deepEqual(r.待终审.map(x=>x.key),['silentStory','isolatedAudio','continuousPlayback']);
  assert.ok(r.待终审.every(x=>x.结论===null));
  assert.match(r.待终审.map(x=>x.核对).join(),/静音.*因果.*独立 WAV.*尾字.*高清.*1×/u);
  assert.equal(r.草稿.passes,undefined);
  assert.equal(r.草稿.verdict,'PROVISIONAL');
  assert.equal(draft({...review,待终审:r.待终审})[0].状态,'blocked');
});

test('仅显式索取审片格式才展开返修枚举，普通失败回包不重复讲解',()=>{
  const q=JSON.parse(pipe('', ['--格式','审片']).stdout);
  assert.deepEqual(q.optionalRepair.reroll_scope,['full','local','split']);
  assert.match(q.optionalEvidence.review_handoff.exit_state,/出点/u);
  assert.match(q.optionalEvidence.review_handoff.recheck,/复查范围/u);
  const [sample]=draft(review);
  assert.deepEqual(sample.可选交接.review_handoff,q.optionalEvidence.review_handoff);
  assert.equal(Object.hasOwn(sample.草稿.items[0],'review_handoff'),false);
  const result=pipe(JSON.stringify({...q,reply:'不成对的回执'}));
  assert.equal(result.status,1);
  const row=JSON.parse(result.stdout);
  assert.ok(row.契约.requiredChecks);
  assert.equal(Object.hasOwn(row.契约,'optionalRepair'),false);
});
