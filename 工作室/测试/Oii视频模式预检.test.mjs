import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkOiiVideoModes } from '../源码/Oii视频模式预检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { inspectOiiModePlan } from '../源码/视频内容路由.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { loadAdoptedEpisodeManifests, verifyAdoptedShotsAgainstTargets } from '../源码/分集派生与核验.mjs';

const FIRST = { mediaType: 'image', role: '首帧' };
const LAST = { mediaType: 'image', role: '尾帧' };
const CONTACT = { seg: 'S06B', contentProfile: '刚体接触', duration: 4, mode: 'frame2Video',
  prompt: '4 秒，16:9，720p。虎掌拍断脚下树枝。', refs: [FIRST, LAST] };

test('普通参考、自动和单尾都不能充当锁帧，单首帧、首尾帧排除混槽和倒序', () => {
  const inspect = patch => inspectOiiModePlan({ ...CONTACT, ...patch });
  assert.deepEqual(inspect({}).errors, []);
  for (const mode of [undefined, 'auto', 'omni2Video', 'image2Video', 'firstframe2Video', 'endframe2Video']) {
    assert.ok(inspect({ mode }).errors.length);
  }
  for (const refs of [[FIRST], [LAST, FIRST], [FIRST, FIRST], [FIRST, LAST, FIRST],
    [FIRST, LAST, { mediaType: 'audio' }], [FIRST, LAST, { mediaType: 'video' }]]) {
    assert.ok(inspect({ refs }).errors.length);
  }
  const single = { mode: 'firstframe2Video', refs: [FIRST], contentProfile: '精确分镜' };
  assert.deepEqual(inspect(single).errors, []);
  assert.ok(inspect({ ...single, refs: [FIRST, { mediaType: 'audio' }] }).errors.length);
  assert.match(inspect({ ...single, mode: 'endframe2Video', refs: [LAST] }).errors.join(), /不支持单尾帧/u);
  assert.deepEqual(inspect({ contentProfile: null, mode: 'auto', refs: [
    { mediaType: 'image', role: '场景参考' }, { mediaType: 'audio' },
  ] }), { required: null, mode: 'omni2Video', errors: [] });
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oii-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), Buffer.isBuffer(data) ? data : JSON.stringify(data));
  const refs = [
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=',
  ].map((data, i) => {
    const bytes = Buffer.from(data, 'base64');
    const file = String(i) + '.png';
    write(file, bytes);
    return { ...CONTACT.refs[i], uri: 'hogi://image/ref' + i, file, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const shot = { ...CONTACT, refs, dryRun: '回执.json' };
  const result = { valid: true, resolved: { media_type: 'video', model_id: 90,
    arguments: { generateMode: 'frame2Video', prompt: shot.prompt, duration: 4, aspectRatio: '16:9', resolution: '720p',
      imageUrl: refs.map(ref => ref.uri) },
    references: refs.map(ref => ({ kind: 'media', mediaType: 'image', uri: ref.uri })),
  } };
  const source = path.join(dir, '分镜.json');
  const check = (patch = {}) => {
    write('分镜.json', { modelId: 90, ratio: '16:9', resolution: '720p', shots: [shot], ...patch });
    write('回执.json', { ok: true, data: result });
    return checkOiiVideoModes(source);
  };
  return { source, dir, shot, result, check, write };
}

test('缺上游实帧和干跑证据只能报待补，命令只读，退出码非零', t => {
  const { dir, source, shot, check } = fixture(t);
  delete shot.dryRun;
  shot.refs[0] = { ...FIRST, from: 'S06A' };
  const report = check();
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors, []);
  assert.match(report.pending.join(), /S06A.*空草稿/u);
  const before = fs.readdirSync(dir);
  const cli = fileURLToPath(new URL('../源码/Oii视频模式预检.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [cli, '--来源', source], { encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout), report);
  assert.deepEqual(fs.readdirSync(dir), before);
});

function actualTail(dir, first) {
  const { ffmpeg, env } = resolveMediaBinaries();
  const run = args => {
    const r = spawnSync(ffmpeg, ['-v', 'error', '-nostdin', ...args], { env, cwd: dir, windowsHide: true });
    assert.equal(r.status, 0, r.stderr?.toString());
  };
  const video = '回片.mp4';
  run(['-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=24:duration=2', '-threads', '1', video]);
  run(['-i', video, '-vf', 'select=eq(n\\,46)', '-frames:v', '1', '-threads', '1', '实尾.png']);
  const sha256 = createHash('sha256').update(fs.readFileSync(path.join(dir, '实尾.png'))).digest('hex');
  return { ...first, file: '实尾.png', sourceVideo: video, sha256 };
}

test('首取上镜实尾时，模式和槽序全对也不能同批并发或用预制图顶替，抽到实尾再放行', t => {
  const { shot, check, dir, write } = fixture(t);
  shot.seg = 'S08B';
  const first = shot.refs[0];
  first.from = 'S08A';
  assert.match(check().pending.join(), /S08A.*sourceVideo/u);
  const tail = actualTail(dir, first);
  first.sourceVideo = tail.sourceVideo;
  assert.match(check().errors.join(), /预制图.*复审/u);
  shot.refs[0] = tail;
  const verified=check();
  assert.equal(verified.ok,true,JSON.stringify(verified));
  assert.ok(verified.shots[0].tailEvidence.possible.includes(46));
  tail.sourceFrame=4;
  assert.match(check().errors.join(),/取帧位置/);
  tail.sourceFrame=46;
  tail.sourceVideoSha256='1'.repeat(64);
  assert.match(check().errors.join(),/原片摘要/);
  const hidden={...shot,mode:'omni2Video',contentProfile:'精确分镜',refs:[{...tail,role:'构图参考'}]};
  assert.match(check({shots:[hidden]}).errors.join(),/原片摘要/);
  hidden.refs.unshift({...tail,from:undefined,role:'位置参考'});
  assert.match(check({shots:[hidden]}).errors.join(),/错槽/);
  delete tail.sourceVideoSha256;
  const prior = { ...CONTACT, seg: 'EP12-S08A', refs: [FIRST, LAST] };
  assert.match(check({ shots: [shot, prior] }).errors.join(), /S08A.*不可同批/u);
  delete tail.from;
  const board = { directorSource: '导演.md' };
  const set = text => write(board.directorSource, Buffer.from('| 段号 | 参考取舍（核心图件） |\n|---|---|\n| E12-S08A | 另起 |\n| E12-S08B | ' + text + ' |'));
  assert.throws(() => check(board), /ENOENT/u);
  for (const cue of ['首取 S08A 的实际尾帧','首帧：S08A实尾','接 S08A 的实尾','使用 S08A 实尾作为首帧']) {
    set(cue);
    assert.match(check({ ...board, shots: [prior, shot] }).errors.join(), /不可同批/u, cue);
  }
  set('尾幅双锁，首取 S08A 实尾');
  assert.match(check({ ...board, shots: [prior, shot] }).errors.join(), /不可同批/u);
  assert.equal(check(board).ok, true);
  tail.from = 'S07B';
  assert.match(check(board).errors.join(), /与导演表/u);
  delete tail.from;
  shot.seg = 'EP12-S08B';
  tail.from = 'EP11-S08B';
  assert.equal(check().ok, true);
  assert.match(check({ shots: [{ ...prior, seg: 'EP11-S08B' }, shot] }).errors.join(), /不可同批/u);
  delete tail.from;
  delete tail.sourceVideo;
  delete tail.sourceFrame;
  set('CHAIN_TAIL_FRAME，接上镜实尾');
  assert.match(check(board).pending.join(), /上镜 from/u);
  set('ANGLE_CUT_REFRAME，不接上镜实尾，S08A 实尾作过程参考');
  assert.equal(check(board).ok, true);
  set(' ');
  assert.match(check(board).errors.join(), /未找到本镜参考取舍/u);
});

test('旧清单漏写来源时，他镜 END 图不能自动放行，独立切角和本镜图正常', t => {
  const { shot, check, dir } = fixture(t);
  const first = shot.refs[0];
  const use = file => {
    fs.copyFileSync(path.join(dir, '0.png'), path.join(dir, file));
    first.file = file;
  };
  use('KF_E02_S06A_END_预制图.png');
  assert.match(check().pending.join(), /S06A.*directorSource/u);
  shot.参考取舍 = '双锁';
  assert.match(check().pending.join(), /S06A.*directorSource/u);
  shot.参考取舍 = '接上一镜的实际尾帧';
  assert.match(check().pending.join(), /上镜 from/u);
  shot.参考取舍 = '切角另起，不接上镜实尾';
  assert.equal(check().ok, true);
  delete shot.参考取舍;
  use('KF_E02_S06B_START_起幅.png');
  assert.equal(check().ok, true);
});

test('核对干跑实际模式、模型、实绑顺序、音频偷挂、提示词漂移和实物变化', t => {
  const { result, shot, check, write } = fixture(t);
  assert.equal(check().ok, true);
  const original = structuredClone(result.resolved);
  for (const drift of [
    r => { r.arguments.generateMode = 'omni2Video'; },
    r => { r.model_id = 91; },
    r => { r.references.reverse(); },
    r => { r.arguments.imageUrl.reverse(); },
    r => { r.arguments.audioUrl = ['hogi://audio/extra']; },
    r => { r.arguments.prompt += '旧版'; },
    r => { r.arguments.duration = 5; },
    r => { r.arguments.resolution = '1080p'; },
  ]) {
    drift(result.resolved);
    assert.equal(check().ok, false);
    result.resolved = structuredClone(original);
  }
  delete shot.refs[0].sha256;
  assert.match(check().pending.join(), /SHA-256/u);
  shot.refs[0].uri = 'hogi://image/dryrun_old';
  assert.match(check().errors.join(), /占位符/u);
  write(shot.refs[1].file, Buffer.from('坏图'));
  assert.match(check().errors.join(), /PNG.*SHA-256/u);
});

test('采用版在线签发不能把两槽空稿当作已锁定；离线标待核，普通镜头和已成片保留原行为', t => {
  const { dir, shot, write } = fixture(t);
  const entry = { seg: shot.seg, client_id: 's', status: 'empty', duration: 4, refLocalPaths: shot.refs.map(r => r.file) };
  const sourceShot = { ...shot, epNum: null, ratio: '16:9', resolution: '720p', resolutionExplicit: true,
    refs: shot.refs.map(ref => ({ ...ref, rel: ref.file })) };
  write('oiioii_composition.json', { nodes: [{ client_id: 's', prompt: shot.prompt,
    generation_config: { mcp_method_name: 'generate_video_wan', model_version: '4.0', ratio: '16:9', resolution: '720p' },
  }] });
  const verify = (mode = 'live') => {
    write('oiioii_drafts_result.json', { mapping: [entry] });
    return verifyAdoptedShotsAgainstTargets({ manifests: { adoptedEpCount: 1, allShots: [sourceShot] },
      syncReport: { 模式: mode }, toonsDir: dir, oiioiiDir: dir });
  };
  assert.match(verify().errors.join(), /空草稿.*frame2Video/u);
  assert.equal(verify('offline').verifiedShots[0].待核锁帧模式, 'frame2Video');
  entry.status = 'generated';
  assert.deepEqual(verify().errors, []);
  entry.status = 'empty';
  sourceShot.mode = 'auto';
  assert.match(verify('offline').errors.join(), /显式选择/u);
  sourceShot.contentProfile = '精确分镜';
  sourceShot.refs.forEach(ref => { ref.role = '场景参考'; });
  assert.deepEqual(verify().errors, []);
});

test('采用快照保留首帧来源，空稿和在途不能借旧回片并发，已生成上镜按登记原片比对', t => {
  const { dir, shot, write } = fixture(t);
  const { sourceVideo, ...tail } = actualTail(dir, shot.refs[0]);
  shot.ratio = '16:9';
  shot.resolution = '720p';
  const a = { ...shot, seg: 'EP01-S06A', contentProfile: '精确分镜', mode: 'text2Video', refs: [] };
  const b = { ...shot, seg: 'EP01-S06B', refs: [{ ...tail, from: 'S06A' }, shot.refs[1]] };
  const id = 'PJTAIL';
  初始化(dir, { 项目: id, 名称: '实尾' });
  const manifests = 运行项目(dir, id, true, ctx => {
    const { 资产编号 } = 登记(ctx, { 类型: 'EP', 标题: '第1集', 幂等键: 'ep01' });
    const body = { project_id: id, asset_id: 资产编号, version: '1.0.0', type: 'EP', data: { episode: 'EP01', shots: [a, b] }, refs: [] };
    保存(ctx, { 资产编号, 版本号: body.version, 资产正文对象: body });
    采用版本(ctx, { 资产编号, 版本号: body.version, 依据: '首版' });
    return loadAdoptedEpisodeManifests(ctx);
  });
  const config = { mcp_method_name: 'generate_video_wan', model_version: '4.0', ratio: '16:9', resolution: '720p' };
  const mapping = [a, b].map(s => ({ seg: s.seg, client_id: s.seg, status: 'empty', duration: s.duration, refLocalPaths: s.refs.map(r => r.file) }));
  write('oiioii_composition.json', { nodes: [a, b].map(s => ({ client_id: s.seg, prompt: s.prompt, generation_config: config })) });
  const check = status => {
    write('oiioii_drafts_result.json', { mapping: [{ ...mapping[0], status, downloadedLocalFile: sourceVideo }, mapping[1]] });
    return verifyAdoptedShotsAgainstTargets({ manifests, syncReport: { 模式: 'offline' }, toonsDir: dir, oiioiiDir: dir }).errors;
  };
  for (const status of ['empty', 'running', 'failed']) assert.match(check(status).join(), /S06A.*不可同批/u);
  assert.deepEqual(check('generated'), []);
  mapping[1].downloadedLocalFile = sourceVideo;
  mapping[1].status = 'failed';
  assert.match(check('running').join(), /S06A.*不可同批/u);
  mapping[1].status = 'generated';
  assert.deepEqual(check('empty'), []);
});
