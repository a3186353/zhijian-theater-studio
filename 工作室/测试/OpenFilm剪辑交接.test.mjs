import { reviewContext, testObservation } from './终审样例.mjs';
import { MASTER_ENCODE_ARGS } from '../源码/后期/交付编码.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { registeredTake,priorTakeWarnings } from '../源码/分集派生与核验.mjs';
import { 定稿封存, 封存核验 } from '../源码/定稿封存.mjs';
import { 签发依据 } from '../源码/签发线索.mjs';
import { 保存, 采用版本, 登记 } from '../源码/资产.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { auditOpenFilmProjectDir, 核验平台发布包 } from '../源码/OpenFilm体检.mjs';
import { auditOpenFilmHandoff, auditOpenFilmReleaseEvidence, collectSkippedPictureWarnings } from '../源码/后期/剪辑交接.mjs';
import { directorPictureWindows, readAdoptedEditorialHandoff } from '../源码/后期/采用版剪辑交接.mjs';
import { applyOpenFilmRuntimeEdits, nativeClipBaseline } from '../源码/后期/原生工程.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { snapshotRenderEffects } from '../源码/后期/剪辑精修.mjs';
import { legacyTimelineMediaDigest } from '../源码/后期/编译与分流.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { OPENFILM_LOOK_VERSION } from '../源码/后期/原生CLI.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 一键出片, 渲染时间线, writeWorkbenchHandoff, requiredAudioStemRoles } from '../源码/后期/渲染.mjs';
import { SHA, 文件摘要 } from '../源码/存储.mjs';

const projectId = 'PJOFM0';
const oldRows = [
  ['water', 'EP05-S00R', '田啸鉴水', 'picture'],
  ['weave', 'EP05-S00A_V2', '田啸编笼', 'picture'],
];
const approvedAlternative = [
  ['bait', 'EP05-S01', '果饵入笼', 'picture'],
  ['lift', 'EP05-S02', '提笼离水揭晓鱼获', 'picture'],
  ['fish-ui', 'EP05-S03', '读到鱼种鉴定', 'picture'],
  ['grill-response', 'EP05-S04', '烤鱼触发民居反应', 'sound'],
  ['hunt-response', 'EP05-S05', '猎猪触发演播室反应', 'sound'],
];

function fixture(t, makeClip = (name, id) => fs.writeFileSync(name, id), prompt = '2s 单镜', extend = ()=>({})) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { 项目目录: dir } = 初始化(root, { 项目: projectId, 名称: '剪辑交接夹具' });
  const projDir = path.join(dir, '交付', 'OpenFilm工程', 'EP05_工作副本');
  fs.mkdirSync(projDir, { recursive: true });
  const script = '# 场1\n田啸鉴水，随后编笼。\n# 场2\n果饵、起笼和鉴鱼。\n# 场3\n民居和演播室对直播结果作出反应。\n';
  fs.writeFileSync(path.join(dir, 'EP05.md'), script);
  const clipHashes = new Map();
  for (const [, id] of [...oldRows, ...approvedAlternative]) {
    const name = path.join(projDir, `${id}.mp4`);
    makeClip(name, id);
    clipHashes.set(id, 文件摘要(name).sha256);
  }
  let assetId;
  let scriptId;
  const frozenScript = () => ({ assetId: scriptId, version: '1.0.0', sha256: SHA(script) });
  const beats = rows => rows.map(([beatId, id, fact, channel]) => ({
    beatId, scriptRef: '场1', fact, kind: 'required', shotIds: [id], channels: [channel],
    protectedSources: [{ sha256: clipHashes.get(id), channel, windowSec: [0, 1] }],
  }));
  运行项目(root, projectId, true, ctx => {
    scriptId = 登记(ctx, { 类型: 'SC', 标题: '第五集定稿剧本', 原因: '冻结剧本夹具' }, 'test-script').资产编号;
    保存(ctx, { 资产编号: scriptId, 版本号: '1.0.0', 资产正文对象: {
      project_id: projectId, asset_id: scriptId, version: '1.0.0', type: 'SC', refs: [], data: {},
    }, 文件: [{ 相对路径: 'EP05.md', 来源相对路径: 'EP05.md' }] });
    采用版本(ctx, { 资产编号: scriptId, 版本号: '1.0.0', 依据: '测试冻结剧本' });
    assetId = 登记(ctx, { 类型: 'EP', 标题: '旧编号映射第五集', 原因: '冻结分集夹具' }, 'test-ep').资产编号;
    for (const [version, rows] of [['3.0.0', oldRows], ['5.2.0', approvedAlternative]]) {
      保存(ctx, { 资产编号: assetId, 版本号: version, 资产正文对象: {
        project_id: projectId, asset_id: assetId, version, type: 'EP',
        refs: [{ asset_id: scriptId, version: '1.0.0' }], data: {
          epNum: 5, episode: 'EP05', shots: rows.map(([, id]) => ({ seg: id, duration: 2, prompt })),
          editorialHandoff: { approvedBy: '导演夹具', script: frozenScript(), publicOverlayDomains: ['live'], beats: beats(rows) },
          ...extend({rows,clipHashes,dir,projDir,beats:beats(rows),script:frozenScript()}),
        },
      } });
    }
    采用版本(ctx, { 资产编号: assetId, 版本号: '3.0.0', 依据: '旧版夹具' });
  });
  const adoptAlternative = () => 运行项目(root, projectId, true, ctx =>
    采用版本(ctx, { 资产编号: assetId, 版本号: '5.2.0', 基于版本: '3.0.0', 依据: '已批准新版夹具' }));
  return { dir, projDir, assetId, clipHashes, adoptAlternative, write: callback=>运行项目(root, projectId, true, callback), read: callback => 运行项目(root, projectId, false, callback) };
}

function cut(rows) {
  const fps = 24;
  const shots = rows.map(([, id], idx) => ({
    id, pictureDomain: idx === 3 ? 'home' : (idx === 4 ? 'studio' : 'live'),
    video: { src: `${id}.mp4`, in: 0, out: 2, muted: false },
  }));
  const solvedShots = shots.map((shot, idx) => ({
    id: shot.id, at: idx * 2, startFrame: idx * 48, endFrame: (idx + 1) * 48,
    assetRel: `assets/${shot.id}.mp4`, clipIn: 0, clipOut: 2, speed: 1,
  }));
  const plan = { fps, totalFrames: rows.length * 48, solvedShots, editorialOverlays: [], audioEvents: [] };
  const html = (overlay = '', audio = '') => `<!doctype html><html><head></head><body>${overlay}<section id="track_main_picture">${solvedShots.map(s =>
    `<video id="${s.id}" src="${s.assetRel}#t=0,2" at="${s.at}"></video>`).join('')}</section>${audio}</body></html>`;
  return { plan, html, timeline: { episodeId: 'EP05', fps, shots, beatBindings: rows.map(([beatId, clipId, , channel], idx) => ({
    beatId, clipId, channel, aspect: '16:9', sourceWindowSec: [0, 1],
    frames: [idx * 48, idx * 48 + 24], sourceSha256: SHA(clipId),
  })) } };
}

function usableBands(timeline, clipHashes) {
  return { schemaVersion: '1.0', clips: Object.fromEntries(timeline.shots.map(shot => [
    shot.video.src, { status: 'verified', verifiedBy: '可用带夹具', verifiedAt: '2026-12-11',
      safeIn: 0, safeOut: 2, durationSec: 2, fps: 24, srcSha256: clipHashes.get(shot.id) },
  ])) };
}

test('留戏待核按原片秒段查情绪拍和整镜，拆段、切镜可补回，声音和相邻帧不能顶替画面', () => {
  const seg = 'EP12-S13';
  const pictureWindows = directorPictureWindows([
    { seg, prompt: '【画面与声音】\n0–2.2s 手指停在裂口。\n2.2–10s 切进演播室。' },
    { seg: 'EP12-S08B', 提示词: '0秒至1秒 主击。\n【声音】\n1–2s 鼓响。' },
  ]);
  const timeline = {
    shots: [{ id: 'S13', video: { src: 'night.mp4', in: 2.3333333, out: 9.5 } }],
    beatBindings: [{ clipId: 'S13', adoptedShotId: seg, channel: 'picture', sourceWindowSec: [2.333333, 8.916667] }],
    audioTracks: { sfx: [{ id: 'wind', src: 'night.mp4', in: 0, out: 2.2 }] },
  };
  const check = (beats = []) => collectSkippedPictureWarnings({ pictureWindows, timeline, beats });
  assert.equal(check().length, 1);
  assert.match(check()[0], /EP12-S13 0–2\.2（实取 2\.333–9\.5）.*EP12-S08B 0–1（整镜未取）/u);
  const short = { shots: [{ id: 'S08B', video: { src: 'hit.mp4', in: 0, out: 1 } }] };
  const audit = extra => collectSkippedPictureWarnings({ pictureWindows: pictureWindows.slice(1), timeline: short, ...extra });
  assert.deepEqual(audit({}), []);
  assert.match(audit({ plan: { solvedShots: [{ id: 'S08B', assetRel: 'hit.mp4' }] },
    clips: [{ id: 'S08B', src: 'other.mp4', tag: 'video', visible: true, visual: true, in: 0, out: 1 }] })[0], /整镜未取/u);
  short.shots[0].id = 'EP11-S08B';
  assert.match(audit({})[0], /整镜未取/u);
  timeline.shots[0].video.in = 2.2;
  assert.match(check()[0], /EP12-S13 0–2\.2/u);
  timeline.cutaways = [{ id: 'insert', adoptedShotId: seg, src: 'night.mp4', in: 1.2, out: 1.7 }];
  assert.doesNotMatch(check()[0], /EP12-S13/u);
  for (const kind of ['optional', 'migrated']) assert.deepEqual(check([{ kind, shotIds: ['EP12-S08B'] }]), []);
  const choice = { kind: 'replaceable', shotIds: ['EP12-S08B'], channels: ['picture'] };
  assert.deepEqual(check([choice]), []);
  assert.match(check([choice, { ...choice, kind: 'required' }])[0], /EP12-S08B/u);
});

test('留戏待核回读冻结稿和工作台裁点，保护窗仍满足时只提醒，不改签发摘要', t => {
  const f = fixture(t, undefined, '0–1s 动作。\n1–2s 受力回身。');
  const { timeline, html, plan } = cut(oldRows);
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = film => auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, plan, html: film, formal: true });
    const full = assess(html());
    assert.deepEqual(full.warnings, []); // 绑定只含前一秒，完整镜头仍保留后一拍。
    const cutBack = assess(html().replace('#t=0,2"', '#t=0,1"'));
    assert.equal(cutBack.status, 'passed', cutBack.errors.join());
    assert.match(cutBack.warnings.join(), /留戏待核.*EP05-S00R 1–2/u);
    assert.doesNotMatch(cutBack.warnings.join(), /受力回身/u);
    assert.equal(cutBack.digest, full.digest);
    assert.equal(assess(html().replace('#t=0,2"', '#t=0,0.5"')).status, 'blocked');
  });
});

test('EP05 采用版锁到 3.0.0 时挡漏鉴水/编笼，采用后才接受果饵、起笼、鉴鱼', t => {
  const f = fixture(t);
  const newer = cut(approvedAlternative);
  f.read(ctx => {
    const { adopted } = readAdoptedEditorialHandoff(ctx, f.assetId);
    newer.timeline.editorialIdentity = adopted;
    const rep = auditOpenFilmHandoff({ ctx, projDir: f.projDir, ...newer, html: newer.html(), formal: true });
    assert.equal(rep.status, 'blocked');
    assert.match(rep.errors.join('\n'), /water.*鉴水/u);
    assert.match(rep.errors.join('\n'), /weave.*编笼/u);
    const old = cut(oldRows);
    old.timeline.editorialIdentity = adopted;
    assert.equal(auditOpenFilmHandoff({ ctx, projDir: f.projDir, ...old, html: old.html(), formal: true }).status, 'passed');
  });
  f.adoptAlternative();
  f.read(ctx => {
    const assess = (html = newer.html()) => auditOpenFilmHandoff({ ctx, projDir: f.projDir, ...newer, html, formal: true });
    assert.match(assess().errors.join('\n'), /3\.0\.0.*5\.2\.0/u);
    newer.timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    assert.equal(assess().status, 'passed', assess().errors.join('\n'));
    assert.match(assess(newer.html().replace('#t=0,2" at="0"', '#t=0,0.5" at="0"')).errors.join('\n'), /bait.*裁掉/u);
    assert.match(assess(newer.html().replace('at="6"', 'at="6" muted')).errors.join('\n'), /grill-response.*静音/u);
    newer.timeline.beatBindings[0].sourceSha256 = '0'.repeat(64);
    assert.match(assess().errors.join('\n'), /bait.*哈希|bait.*SHA-256/u);
  });
});

test('已登记反应切镜按实际轨绑定，拒绝隐藏、越界、短裁和同 ID 换源', t => {
  const f = fixture(t,undefined,undefined,({rows,clipHashes,dir,projDir})=>{
    const seg=rows[0][1];
    return {selectedTakes:[{seg,sourceFrames:[[0,48]],source:{
      path:path.relative(dir,path.join(projDir,seg+'.mp4')).replaceAll('\\','/'),sha256:clipHashes.get(seg)}}]};
  });
  const { plan, html, timeline } = cut(oldRows);
  const [water] = timeline.shots.splice(0, 1);
  const [solved] = plan.solvedShots.splice(0, 1);
  const rawId = 'water-check';
  const filmId = 'c1_water-check';
  timeline.cutaways = [{ id: rawId, adoptedShotId: water.id, src: water.video.src, in: 0, out: 2 }];
  timeline.beatBindings[0].clipId = rawId;
  plan.solvedCutaways = [{ ...solved, id: filmId, clipOut: 1, speed: 0.5, timeScale: 0.5 }];
  const source = solved.assetRel;
  const film = html().replace('<section id="track_main_picture">',
    `<section id="track_v2_cutaways"><video id="${filmId}" src="${source}#t=0,1" at="0" speed="0.5" muted></video></section>`
    + '<section id="track_main_picture">');
  plan.nativeClipBaseline = nativeClipBaseline(film);
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = (current, effectivePlan = plan) => auditOpenFilmHandoff({
      ctx, projDir: f.projDir, timeline, plan: effectivePlan, html: current, formal: true,
    });
    assert.equal(assess(film).status, 'passed',assess(film).errors.join('\n'));
    assert.match(assess(film.replace('#t=0,1"', '#t=0,1.25"')).errors.join('\n'), /超出选定源帧.*water-check/u);
    timeline.cutaways[0].adoptedShotId='EP5-S00R';
    assert.equal(assess(film).status,'passed');
    assert.match(assess(film.replace('#t=0,1"', '#t=0,1.25"')).errors.join('\n'), /超出选定源帧.*water-check/u);
    timeline.cutaways[0].adoptedShotId=water.id;
    assert.match(assess(film,{...plan,solvedCutaways:[]}).errors.join('\n'), /最终轨缺已登记取段 water-check/u);
    assert.match(assess(film.replace('id="track_v2_cutaways"', 'id="track_v2_cutaways" hidden')).errors.join('\n'), /water.*water-check/u);
    assert.match(assess(film.replace('#t=0,1"', '#t=0,0.25"')).errors.join('\n'), /water.*裁掉/u);
    const replacement = 'assets/replacement.mp4';
    const edited = { ...plan, solvedCutaways: [{ ...plan.solvedCutaways[0], assetRel: replacement }] };
    assert.match(assess(film.replace(source, replacement), edited).errors.join('\n'), /water.*保护窗/u);
  });
});

test('弹幕按揭晓帧、可见画域和原声保护校验，降纯字与同动作声桥可放行', t => {
  const f = fixture(t);
  f.adoptAlternative();
  const { plan, html, timeline } = cut(approvedAlternative);
  const comment = {
    commentId: 'piao', text: '笼里真有鱼？', textFrames: [6, 48], phase: 'beforeReveal',
    trigger: { beatId: 'bait', frame: 4, action: '果饵入笼', audience: 'visible' },
    revealBeatId: 'lift', revealFrame: 48, voice: { disposition: 'text-only', reason: 'mix-failed', reviewedBy: '声音审片' },
  };
  const cue = { commentId: 'piao', msg: comment.text, user: '朴宰贤', at: 0.25, end: 2 };
  plan.editorialOverlays = [{ id: 'hud', windows: [{ start: 0, end: 4, comments: [cue] }] }];
  timeline.comments = [comment];
  const overlay = '<section id="layer_overlays"><iframe id="hud" src="pages/hud.html" at="0"></iframe></section>';
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = (audio = '') => auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, plan, html: html(overlay, audio), formal: true });
    assert.equal(assess().status, 'passed', assess().errors.join('\n'));
    assert.equal(assess().comments[0].reason, 'mix-failed');
    cue.end = 2.2;
    assert.match(assess().errors.join('\n'), /piao.*揭晓帧 48/u);
    cue.end = 2;
    cue.at = 2.1;
    cue.end = 3;
    assert.match(assess().errors.join('\n'), /piao.*实际文字帧.*揭晓帧/u);
    plan.editorialOverlays[0].windows[0] = { start: 8, end: 9, comments: [{ ...cue, at: 8.1, end: 8.8 }] };
    assert.match(assess().errors.join('\n'), /piao.*画域 studio.*触发帧 4.*实际帧/u);

    cue.at = 1.5;
    cue.end = 2;
    cue.voiceVip = true;
    plan.editorialOverlays[0].windows[0] = { start: 1, end: 4, comments: [cue] };
    comment.phase = 'afterTrigger';
    comment.textFrames = [36, 48];
    comment.voice = { disposition: 'voiced', eventId: 'piao-voice', speaker: '朴宰贤', sourceSha256: SHA('voice'),
      allowedFrames: [36, 60], bridge: { sameAction: true, shotIds: ['EP05-S02'], evidence: '仍在回应鱼笼，避开其余人声' } };
    fs.writeFileSync(path.join(f.projDir, 'piao.wav'), 'voice');
    timeline.audioTracks = { danmakuVoices: [{ id: 'piao-voice', commentId: 'piao', speaker: '朴宰贤', src: 'piao.wav' }] };
    plan.audioEvents = [{ id: 'piao-voice', srcRel: 'assets/piao.wav' }];
    const audio = '<section id="track_vo_danmaku"><audio id="piao-voice" src="assets/piao.wav#t=0,1" at="1.5"></audio></section>';
    assert.equal(assess(audio).status, 'passed', assess(audio).errors.join('\n'));
    comment.voice.bridge.sameAction = false;
    assert.match(assess(audio).errors.join('\n'), /piao.*有声帧.*越出许可/u);
  });
});

test('弹幕声明失败降为纯字时核验原因、复核人、残留发声轨和终审一致性，原生静字可放行', t => {
  const f = fixture(t);
  const { plan, html, timeline } = cut(oldRows);
  const comment = {
    commentId: 'water-chat', text: '他在验水？', textFrames: [6, 24],
    trigger: { beatId: 'water', frame: 4, action: '田啸鉴水', audience: 'visible' },
  };
  const cue = { commentId: comment.commentId, msg: comment.text, at: 0.25, end: 1 };
  plan.editorialOverlays = [{ id: 'hud', windows: [{ start: 0, end: 2, comments: [cue] }] }];
  const overlay = '<section id="layer_overlays"><iframe id="hud" src="pages/hud.html" at="0"></iframe></section>';
  const outputs = { cleanMaster: { sha256: SHA('clean') }, subMaster: { sha256: SHA('subtitles') } };
  const reviewed = { commentId: comment.commentId, verdict: 'PASS', evidence: '鉴水后弹出静字', textFrames: comment.textFrames };
  const review = (handoff, item) => auditOpenFilmReleaseEvidence({ ...reviewContext,
    projDir: f.projDir, handoff, outputs, receipt: {
      ...testObservation(outputs), reviewedBy: '独立盲审', reviewedAt: '2026-12-11T10:00:00+08:00', verdict: 'PASS', handoffSha256: handoff.digest,
      masters: outputs, passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
      beats: handoff.beats.map(beat => ({ beatId: beat.beatId, verdict: 'PASS', evidence: beat.fact, windows: beat.bindings })),
      comments: [item],
    },
  });
  const blocked = (report, pattern) => {
    assert.equal(report.status, 'blocked');
    assert.match(report.errors.join('\n'), pattern);
  };
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = (voice, audio = '') => auditOpenFilmHandoff({
      ctx, projDir: f.projDir, plan, html: html(overlay, audio), formal: true,
      timeline: { ...timeline, comments: [voice ? { ...comment, voice } : comment] },
    });
    const native = assess();
    assert.equal(native.status, 'passed', native.errors.join('\n'));
    assert.equal(native.comments[0].reason, null);
    assert.equal(review(native, reviewed).status, 'passed');

    for (const reason of ['dry-failed', 'mix-failed']) {
      const voice = { disposition: 'text-only', reason, reviewedBy: '声音审片' };
      const handoff = assess(voice);
      assert.equal(handoff.status, 'passed', handoff.errors.join('\n'));
      assert.equal(handoff.comments[0].reason, reason);
      assert.equal(handoff.comments[0].voice.reviewedBy, voice.reviewedBy);
      for (const reviewedBy of [undefined, null, '  ']) {
        blocked(assess({ ...voice, reviewedBy }), /water-chat.*语音降级.*复核人/u);
      }
      const item = { ...reviewed, disposition: 'text-only', reason };
      assert.equal(review(handoff, item).status, 'passed');
      const other = reason === 'dry-failed' ? 'mix-failed' : 'dry-failed';
      for (const change of [{ disposition: 'voiced' }, { disposition: undefined }, { reason: other }, { reason: undefined }]) {
        blocked(review(handoff, { ...item, ...change }), /water-chat.*降级回执/u);
      }
    }
    const fallback = { disposition: 'text-only', reviewedBy: '声音审片' };
    assert.equal(assess({ disposition: 'text-only' }).status, 'passed');
    for (const incomplete of [fallback, { ...fallback, reason: '' }, { ...fallback, reason: null },
      { disposition: 'text-only', eventId: 'water-voice', sourceSha256: SHA('voice') }]) {
      blocked(assess(incomplete), /water-chat.*语音降级.*原因/u);
    }
    blocked(review(native, { ...reviewed, disposition: 'text-only', reason: 'mix-failed' }), /water-chat.*降级回执/u);
    blocked(assess({ ...fallback, reason: 'other' }), /water-chat.*语音降级.*原因/u);
    const audio = '<section id="track_vo_danmaku"><audio id="water-voice" src="assets/water.wav#t=0,0.5" at="0.25"></audio></section>';
    blocked(assess({ ...fallback, reason: 'mix-failed', eventId: 'water-voice' }, audio), /water-chat.*降为纯字后仍有发声轨/u);
  });
});

test('未绑节拍的缺片占位可预览，正式交接和签发须等补片', t => {
  const f = fixture(t);
  const { timeline, plan, html } = cut([...oldRows, ['extra', 'EP05-S01']]);
  timeline.beatBindings.pop();
  const shot = plan.solvedShots.at(-1);
  const source = shot.assetRel;
  Object.assign(shot, { mode: 'defect', status: 'defect', assetRel: 'assets/defect_EP05-S01.mp4' });
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = formal => auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, plan, html: html(), formal });
    assert.deepEqual(assess(false).errors, []);
    const draft = formal => auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, formal });
    timeline.shots.at(-1).mode = 'defect';
    assert.deepEqual(draft(false).errors, []);
    assert.match(draft(true).errors.join(), /EP05-S01.*缺片占位/u);
    delete timeline.shots.at(-1).mode;
    const missing = assess(true);
    assert.equal(missing.status, 'blocked');
    assert.match(missing.errors.join(), /EP05-S01.*缺片占位/u);
    Object.assign(shot, { mode: 'direct', status: 'ok', assetRel: source });
    const fixed = assess(true);
    assert.equal(fixed.status, 'passed', fixed.errors.join());
    const outputs = { cleanMaster: { sha256: SHA('clean') }, subMaster: { sha256: SHA('subtitles') } };
    const sign = handoff => auditOpenFilmReleaseEvidence({ ...reviewContext, projDir: f.projDir, handoff, outputs, receipt: {
      ...testObservation(outputs), reviewedBy: '独立审片', reviewedAt: '2026-12-11', verdict: 'PASS', handoffSha256: handoff.digest,
      masters: outputs, passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
      beats: handoff.beats.map(b => ({ beatId: b.beatId, verdict: 'PASS', evidence: b.fact, windows: b.bindings })),
    } });
    assert.equal(sign(missing).status, 'blocked');
    assert.equal(sign(fixed).status, 'passed');
  });
});

test('终审逐节拍核对并绑定两份独立母版，任一替换后旧回执失效', t => {
  const f = fixture(t);
  f.adoptAlternative();
  const { plan, timeline, html } = cut(approvedAlternative);
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const handoff = auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, plan, html: html(), formal: true });
    assert.equal(handoff.status, 'passed', handoff.errors.join('\n'));
    const outputs = { cleanMaster: { sha256: SHA('clean') }, subMaster: { sha256: SHA('subtitles') } };
    const receipt = {
      ...testObservation(outputs), reviewedBy: '隔离盲审', reviewedAt: '2026-12-11T10:00:00+08:00', verdict: 'PASS', handoffSha256: handoff.digest,
      masters: structuredClone(outputs), passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
      beats: handoff.beats.map(beat => ({ beatId: beat.beatId, verdict: 'PASS', evidence: beat.fact, windows: beat.bindings })),
    };
    const assess = () => auditOpenFilmReleaseEvidence({ ...reviewContext, projDir: f.projDir, handoff, outputs, receipt, signedBy: '签发人' });
    assert.equal(assess().status, 'passed', assess().errors.join('\n'));
    for (const key of Object.keys(receipt.passes)) {
      for (const value of [null, false, 'true', undefined]) {
        receipt.passes[key] = value;
        const failed=assess();
        assert.equal(failed.status,'blocked');
        assert.ok(failed.errors.some(s=>s.includes(key)));
      }
      receipt.passes[key]=true;
    }
    outputs.subMaster.sha256 = SHA('another rendition');
    assert.match(assess().errors.join('\n'), /subMaster.*哈希/u);
    receipt.beats = receipt.beats.filter(beat => beat.beatId !== 'hunt-response');
    assert.match(assess().errors.join('\n'), /hunt-response.*猎猪/u);
  });
});

test('独立声轨可触发公播弹幕，实景反应须覆盖登记帧窗并入终审', t => {
  const f = fixture(t);
  f.adoptAlternative();
  const { plan, html, timeline } = cut(approvedAlternative);
  const comment = {
    commentId: 'grill', text: '听见鱼下锅了', textFrames: [150, 162],
    trigger: { beatId: 'grill-response', frame: 147, action: '听见烤鱼提示', audience: 'heard' },
    reactionWindows: [{ shotId: 'EP05-S05', frames: [200, 230] }],
  };
  timeline.comments = [comment];
  timeline.shots[3].pictureDomain = 'live';
  fs.copyFileSync(path.join(f.projDir, 'EP05-S04.mp4'), path.join(f.projDir, 'grill.wav'));
  timeline.audioTracks = { vo_main: [{ id: 'grill-speech', src: 'grill.wav' }] };
  const binding = timeline.beatBindings.find(item => item.beatId === 'grill-response');
  Object.assign(binding, { clipId: 'grill-speech', adoptedShotId: 'EP05-S04' });
  plan.audioEvents = [{ id: 'grill-speech', srcRel: 'assets/grill.wav', speed: 1, sourceSpeed: 1 }];
  plan.editorialOverlays = [{ id: 'hud', windows: [{ start: 0, end: 1,
    comments: [{ commentId: 'grill', msg: comment.text, at: 0.25, end: 0.75 }] }] }];
  const overlay = '<section id="layer_overlays"><iframe id="hud" src="pages/hud.html" at="6"></iframe></section>';
  const audio = '<section id="track_vo_main"><audio id="grill-speech" src="assets/grill.wav#t=0,2" at="6"></audio></section>';
  const film = html(overlay, audio);
  f.read(ctx => {
    timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted;
    const assess = (picture = film) => auditOpenFilmHandoff({ ctx, projDir: f.projDir, timeline, plan, html: picture, formal: true });
    const handoff = assess();
    assert.equal(handoff.status, 'passed', handoff.errors.join('\n'));
    assert.match(assess(film.replace('#t=0,2" at="8"', '#t=0,1.25" at="8"')).errors.join('\n'), /实景反应镜 EP05-S05.*被剪掉/u);
    assert.match(assess(film.replace('EP05-S04.mp4#t=0,2" at="6"', 'EP05-S04.mp4#t=0,2" at="6" disabled'))
      .errors.join('\n'), /缺少有效的观众可见\/可听动作锚点/u);
    const outputs = { cleanMaster: { sha256: SHA('clean') }, subMaster: { sha256: SHA('subtitles') } };
    const receipt = {
      ...testObservation(outputs), reviewedBy: '隔离盲审', reviewedAt: '2026-12-11T10:00:00+08:00', verdict: 'PASS', handoffSha256: handoff.digest,
      masters: outputs, passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
      beats: handoff.beats.map(beat => ({ beatId: beat.beatId, verdict: 'PASS', evidence: beat.fact, windows: beat.bindings })),
      comments: [{ commentId: 'grill', verdict: 'PASS', evidence: '提示响起后，弹幕与观众反应接上', textFrames: comment.textFrames }],
    };
    assert.match(auditOpenFilmReleaseEvidence({ ...reviewContext, projDir: f.projDir, handoff, outputs, receipt }).errors.join('\n'), /实景反应帧窗/u);
    receipt.comments[0].reactionWindows = comment.reactionWindows;
    assert.equal(auditOpenFilmReleaseEvidence({ ...reviewContext, projDir: f.projDir, handoff, outputs, receipt }).status, 'passed');
  });
});

test('签发分轨按生效工程核对，缺声源时不要求空轨', () => {
  const plan = { solvedShots: [], audioEvents: [{ section: 'track_bgm', duration: 0 }] };
  assert.deepEqual(requiredAudioStemRoles(plan), ['full_mix']);
  plan.audioEvents.push({ id: 'v', section: 'track_vo_main', duration: 2 }, { id: 'm', section: 'track_bgm', duration: 1 });
  plan.nativeAudioEvents = [{ id: 'a', section: 'track_ambience', in: 0, out: 2 }];
  assert.deepEqual(requiredAudioStemRoles(plan), ['full_mix', 'dialogue', 'sfx_amb', 'bgm']);
});

for (const oldExport of [false, true]) test(oldExport ?
  '发布核验即使双母版及回执指纹全对也拒签不合规成片，显式 false 不得绕过' :
  '发布核验对实编码双文件、采用版、工程依赖与独立终审联合签发', async t => {
  const f = fixture(t);
  const { projDir } = f;
  const { timeline, plan, html } = cut(oldRows);
  const bins = resolveMediaBinaries();
  f.read(ctx => { timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted; });
  const write = (relative, value) => {
    const name = path.join(projDir, relative);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, typeof value === 'string' ? value : JSON.stringify(value));
    return name;
  };
  const fileStamp = file => 文件摘要(file).sha256;
  const timelineSha256 = fileStamp(write('timeline.json', timeline));
  const film = html();
  const filmSha256 = fileStamp(write('film.html', film));
  const outputs = {};
  for (const [role, filename, color] of [
    ['cleanMaster', 'EP05_16x9_纯净母版.mp4', '#223344'],
    ['subMaster', 'EP05_16x9_手机大字字幕版.mp4', '#244466'],
  ]) {
    const relative = `exports/${filename}`;
    const actual = path.join(projDir, relative);
    fs.mkdirSync(path.dirname(actual), { recursive: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=1920x1080:r=24:d=4`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-af', 'loudnorm=I=-14:TP=-1.5:LRA=7', ...(oldExport ? [
        '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:a','aac',
      ] : MASTER_ENCODE_ARGS), '-ar', '48000', '-shortest', actual,
    ], { env: bins.env, windowsHide: true });
    outputs[role] = { file: relative, sha256: fileStamp(actual) };
  }
  for (const shot of plan.solvedShots) {
    fs.mkdirSync(path.join(projDir, 'assets'), { recursive: true });
    fs.copyFileSync(path.join(projDir, outputs.cleanMaster.file), path.join(projDir, shot.assetRel));
    shot.durationFrames = shot.endFrame - shot.startFrame;
    shot.duration = shot.durationFrames / plan.fps;
    shot.endAt = shot.endFrame / plan.fps;
    shot.absVideoPath = path.join(projDir, shot.assetRel);
    shot.mode = 'direct';
    shot.volume = 1;
  }
  const lutFile = 'config/grade.cube';
  const originalLut = 'LUT_3D_SIZE 2\n';
  write(lutFile, originalLut);
  const bandsFile = '.pipeline-cache/usable_bands.json';
  const bands = usableBands(timeline, f.clipHashes);
  bands.clips['EP05-S00R.mp4'].durationSec = 4;
  write(bandsFile, bands);
  plan.solvedShots[0].grade = { lut: lutFile };
  const cachedPlan = { ...plan, episodeId: 'EP05', totalDuration: 4, timelineSha256, nativeClipBaseline: nativeClipBaseline(film) };
  const planFile = '.pipeline-cache/compiled_plan.json';
  write(planFile, cachedPlan);
  const effective = applyOpenFilmRuntimeEdits({ projDir, plan: cachedPlan, bins, tier: 'master' });
  const studioEdited = film.replace('EP05-S00R.mp4#t=0,2', 'EP05-S00R.mp4#t=0.25,2.25');
  const projectAudit = () => f.read(ctx => auditOpenFilmProjectDir(projDir, { tier: 'master', ctx, bins }));
  write('film.html', studioEdited);
  assert.match(projectAudit().错误.join('\n'), /裁点进入废帧带（EP05-S00R）/u);
  write('film.html', film);
  write(planFile, { ...cachedPlan, nativeClipBaseline: nativeClipBaseline(studioEdited), solvedShots: [
    { ...cachedPlan.solvedShots[0], clipIn: 0.25, clipOut: 2.25 }, ...cachedPlan.solvedShots.slice(1),
  ] });
  assert.doesNotMatch(projectAudit().错误.join('\n'), /裁点进入废帧带（EP05-S00R）|生效剪辑无法复验/u);
  write(planFile, cachedPlan);
  const handoff = f.read(ctx => auditOpenFilmHandoff({ ctx, projDir, timeline, plan: effective, html: film, formal: true }));
  assert.equal(handoff.status, 'passed', handoff.errors.join('\n'));
  const receipt = {
    reviewedBy: '独立审片夹具', reviewedAt: '2026-12-11T10:00:00+08:00', verdict: 'PASS',
    handoffSha256: handoff.digest, masters: outputs, passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
    beats: handoff.beats.map(beat => ({ beatId: beat.beatId, verdict: 'PASS', evidence: beat.fact, windows: beat.bindings })),
  };
  const receiptSha256 = fileStamp(write('exports/final_review.json', receipt));
  const openfilmLook = { windows: [], outputs: Object.fromEntries(Object.entries(outputs).map(([role, media]) =>
    [role, { status: 'passed', sha256: media.sha256, version: OPENFILM_LOOK_VERSION }])) };
  const qualityGates = { openfilmLook };
  const stampWritten = (file, value) => ({ file, sha256: fileStamp(write(file, value)) });
  const subtitles = {
    ass: stampWritten('exports/EP05_手机字幕.ass', '[Script Info]\nScriptType: v4.00+\n'),
    vtt: stampWritten('exports/EP05_手机字幕.vtt', 'WEBVTT\n\n'),
  };
  const stemFile = 'exports/stems/EP05_stem_full_mix.wav';
  const stems = { full_mix: stampWritten(stemFile, 'fixture audio stream'),
    dialogue: stampWritten('exports/stems/EP05_stem_dialogue.wav', 'fixture dialogue') };
  const batchKey = 'a'.repeat(24);
  const legacyArtifacts = artifacts => Object.fromEntries(Object.entries(artifacts).map(([role, media]) => [role, {
    ...media, file: media.file.replace(/^exports\//u, `render_reviews/${batchKey}/candidate/`),
  }]));
  const stampTechnical = () => stampWritten('exports/technical.json', {
    batchKey, status: 'passed', filmSha256, qualityGates, editorialHandoff: handoff,
    outputs: legacyArtifacts(outputs), subtitles: legacyArtifacts(subtitles), stems: legacyArtifacts(stems),
  });
  const writeBatch = technicalReceipt => write('exports/render_provenance.json', {
    schemaVersion: 2, batchKey, tier: 'master',
    outputs: { ...outputs, subtitles, stems: Object.fromEntries(Object.entries(stems).map(([role, s]) => [role, s.file])),
      stemFingerprints: stems, technicalReceipt },
    editorialHandoff: handoff, finalReview: { receiptSha256 },
    timeline: { timelineSha256, filmSha256, dependencyHash: effective.nativeState.dependencySha256,
      mediaDigest: legacyTimelineMediaDigest(projDir, timeline, f.dir) },
    fingerprints: snapshotRenderEffects(projDir, effective),
    qualityGates,
  });
  const sign = {
    signedBy: '发行签发夹具', signedAt: '2026-12-11T11:00:00+08:00',
    files: Object.values(outputs).map(media => ({ ...media, file: path.relative(f.dir, path.join(projDir, media.file)).replaceAll('\\', '/') })),
  };
  const 签发单 = path.relative(f.dir, write('签发.json', sign)).replaceAll('\\', '/');
  const 工程 = path.relative(f.dir, projDir).replaceAll('\\', '/');
  const assess = () => f.read(ctx => 核验平台发布包(ctx, { 工程, 签发单, _bins: bins }));
  if (!oldExport) {
    const { dialogue } = stems;
    delete stems.dialogue;
    writeBatch(stampTechnical());
    const incomplete = await assess();
    assert.equal(incomplete.状态, 'blocked');
    assert.match(incomplete.错误.join(), /缺少.*分轨 dialogue/u);
    stems.dialogue = dialogue;
  }
  const technicalReceipt = stampTechnical();
  writeBatch(technicalReceipt);
  if (oldExport) {
    const bad = await f.read(ctx => 核验平台发布包(ctx, { 工程, 签发单, 正式母版:false, _bins:bins }));
    assert.equal(bad.状态,'blocked');
    assert.equal(bad.签发回执, undefined);
    assert.equal(bad.成片明细.length,2);
    assert.equal(bad.错误.filter(e=>/faststart/u.test(e)).length,2);
    assert.equal(bad.错误.filter(e=>/H\.264 High/u.test(e)).length,2);
    assert.ok(bad.错误.every(e=>e.startsWith('[母版编码P0]')),bad.错误.join());
    return;
  }
  const accepted = await assess();
  assert.equal(accepted.状态, 'signed_for_release', accepted.错误.join('\n'));
  assert.equal(accepted.签发回执.verifiedFileCount, 2);
  for (const rel of ['film.html',stemFile]) {
    const p=path.join(projDir,rel);
    const original=fs.readFileSync(p);
    const 输出=path.relative(f.dir,p);
    await assert.rejects(f.read(ctx=>核验平台发布包(ctx,{工程,签发单,输出,_bins:bins})),/覆盖/u);
    assert.deepEqual(fs.readFileSync(p),original);
  }
  assert.ok(accepted.成片明细.every(r=>r.encoding.faststart && r.encoding.profile==='High' && r.encoding.crfRecord==='unverified'));
  assert.match(accepted.待核项.join(),/CRF 15/u);
  const record = (args) => {
    const p=path.join(projDir,'exports/render_provenance.json');
    const prov=JSON.parse(fs.readFileSync(p,'utf8'));
    const tech=JSON.parse(fs.readFileSync(path.join(projDir,'exports/technical.json'),'utf8'));
    prov.qualityGates.masterEncodeArgs=args;
    tech.qualityGates.masterEncodeArgs=args;
    Object.assign(technicalReceipt,stampWritten('exports/technical.json',tech));
    prov.outputs.technicalReceipt=technicalReceipt;
    write('exports/render_provenance.json',prov);
  };
  record(MASTER_ENCODE_ARGS.map(s=>s==='15'?'25':s));
  const mismatch=await assess();
  assert.match(mismatch.错误.join(),/同批母版编码参数/u);
  assert.equal(mismatch.签发回执,undefined);
  record(MASTER_ENCODE_ARGS);
  const withCrf=await assess();
  assert.equal(withCrf.状态,'signed_for_release',withCrf.错误.join());
  assert.ok(withCrf.成片明细.every(r=>r.encoding.crfRecord==='batch_crf_15'));
  write('final_review.json', { ...receipt, verdict: 'PENDING' });
  assert.equal((await assess()).状态, 'signed_for_release');

  for (const artifact of [subtitles.vtt, stems.full_mix, technicalReceipt]) {
    const actual = path.join(projDir, artifact.file);
    const original = fs.readFileSync(actual);
    fs.appendFileSync(actual, '\nchanged');
    assert.match((await assess()).错误.join('\n'), /发布批次不符/u);
    fs.writeFileSync(actual, original);
  }

  const subMaster = path.join(projDir, outputs.subMaster.file);
  const original = fs.readFileSync(subMaster);
  const raced = await f.read(ctx => {
    const run = 核验平台发布包(ctx, { 工程, 签发单, _bins: bins });
    setImmediate(() => fs.appendFileSync(subMaster, 'changed during measurement'));
    return run;
  });
  assert.equal(raced.状态, 'blocked');
  assert.match(raced.错误.join('\n'), /发布核验期间发生变更/u);
  fs.writeFileSync(subMaster, original);
  write(lutFile, originalLut + '# changed');
  assert.match((await assess()).错误.join('\n'), /渲染调色或混响依赖/u);
  write(lutFile, originalLut);

  const band = bands.clips['EP05-S00R.mp4'];
  band.safeOut = 1.5;
  write(bandsFile, bands);
  assert.match((await assess()).错误.join('\n'), /裁点进入废帧带（EP05-S00R）/u);
  band.safeOut = 2;
  write(bandsFile, bands);

  const rawInput = path.join(projDir, 'EP05-S00R.mp4');
  fs.appendFileSync(rawInput, 'changed unnormalized input');
  const stale = await assess();
  assert.equal(stale.状态, 'blocked');
  assert.match(stale.错误.join('\n'), /时间线输入摘要与发布批次不符/u);
  write('assets/EP05-S00R.mp4', 'changed dependency');
  const rejected = await assess();
  assert.equal(rejected.状态, 'blocked');
  assert.match(rejected.错误.join('\n'), /依赖已变化/u);
});

test('历史同号须唯一命中先前冻结镜号、节点、条次、文件和摘要，不能拿当前版或他镜解除重号',t=>{
  const f=fixture(t);f.adoptAlternative();
  const seg=oldRows.at(-1)[1], source={path:path.relative(f.dir,path.join(f.projDir,seg+'.mp4')).replaceAll('\\','/'),sha256:f.clipHashes.get(seg)};
  const take={seg,sourceVersion:'3.0.0',recordId:'a1',sourceAssetId:'asset1',source};
  const ep={episode:'EP05',version:'5.2.0',assetId:f.assetId,ownerTag:f.assetId+'@5.2.0',priorTakes:[take],oiioiiDir:'新版'};
  const hit={seg,status:'generated',hasGenerated:true,recordId:'a1',assetId:'asset1',
    file:source.path,downloadedSha256:source.sha256,sourceDir:'旧版',version:f.assetId+'@3.0.0'};
  const check=(change={},priorTakes=[take])=>f.read(ctx=>registeredTake(ctx,f.dir,{...ep,priorTakes},{...hit,...change}));
  assert.equal(check(),true);
  for (const d of [{sourceDir:'新版'},{version:ep.ownerTag},{recordId:'a2'},{assetId:'other'},{pending:true},{status:'empty'},
    {downloadedSha256:'0'.repeat(64)},{file:'bad.mp4'}]) assert.equal(check(d),false);
  assert.equal(check({},[take,take]),false);
  const other='EP05-S78';
  assert.equal(check({seg:other},[{...take,seg:other}]),false);
  assert.match(f.read(ctx=>priorTakeWarnings(ctx,{...ep,priorTakes:[{...take,seg:other}]})).join(),/历史来源/);
  fs.appendFileSync(path.join(f.dir,source.path),'!');
  assert.equal(check(),false);
});

test('没有旧片表也逐一核已回片的实际来源，不能改名换条、越过登记帧或将未登记镜号混入定剪',t=>{
  const f=fixture(t,undefined,undefined,({rows,clipHashes,dir,projDir})=>{
    const seg='EP05-S99',id=rows[0][1],file=path.join(projDir,id+'.mp4');
    return { completedShots:[{seg,sourceFrames:[[1,50]],file:{path:path.relative(dir,file).replaceAll('\\','/'),sha256:clipHashes.get(id)}}] };
  });
  const truth=()=>f.read(ctx=>readAdoptedEditorialHandoff(ctx,f.assetId));
  const bound=truth();
  assert.deepEqual(bound.errors,[]);
  const [one]=bound.draft.candidates;
  assert.deepEqual(one.frames,[1,50]);
  const shot={id:'take',adoptedShotId:one.seg,sourceSha256:one.source.sha256,sourceFrames:[2,49],video:{
    in:2/24,out:49/24,src:oldRows[0][1]+'.mp4',muted:true}};
  const timeline={sourceMode:'frame_cuts',fps:24,episodeId:'EP05',editorialIdentity:bound.adopted,shots:[shot]};
  const check=()=>f.read(ctx=>auditOpenFilmHandoff({ctx,projDir:f.projDir,timeline,formal:true})).errors.join('\n');
  assert.doesNotMatch(check(),/登记来源|选条镜号|选条来源/);
  shot.sourceFrames[0]=0;
  shot.video.in=0;
  assert.match(check(),/登记来源/);
  delete timeline.sourceMode;
  assert.match(check(),/登记来源/);
  delete shot.sourceFrames;
  assert.match(check(),/登记来源/);
  shot.sourceFrames=[2,49];
  shot.video.in=2/24;
  shot.sourceSha256=f.clipHashes.get(oldRows[1][1]);
  shot.video.src=oldRows[1][1]+'.mp4';
  assert.match(check(),/登记来源/);
  shot.adoptedShotId='EP05-S777';
  assert.match(check(),/选条镜号/);
  fs.appendFileSync(path.resolve(f.dir,one.source.path),'漂移');
  assert.match(truth().errors.join(),/取段依据无效/);
});

test('按帧清单经起稿编译和最终轨复核，9 帧短画、164 帧拼画、168 帧原声跨画面且不能剪掉实听尾字',async t=>{
  const bins=resolveMediaBinaries();
  const f=fixture(t,(name,id)=>{
    if (!approvedAlternative.some(row=>row[1]===id)) return fs.writeFileSync(name,id);
    execFileSync(bins.ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=gray:s=320x180:r=24:d=8',
      '-f','lavfi','-i','sine=frequency='+(300+Number(id.slice(-2))*30)+':sample_rate=48000:duration=8',
      '-c:v','libx264','-preset','ultrafast','-threads','2','-c:a','aac','-shortest',name],{env:bins.env,windowsHide:true});
  });
  f.adoptAlternative();
  const 工程=path.relative(f.dir,f.projDir).replaceAll('\\','/');
  const frameCuts=approvedAlternative.map(([,seg,,kind])=>{
    const source={path:工程+'/'+seg+'.mp4',sha256:f.clipHashes.get(seg)};
    return {seg,source,frames:[0,48],editSec:1,pictureDomain:'live',
      sound:kind==='sound'?{frames:[0,48],heardFrames:[0,24],heardBy:'夹具',heardSha256:source.sha256}:'mute'};
  });
  const bridge=frameCuts.at(-2);
  bridge.frames=[0,81];
  bridge.sound.frames=[0,168];
  bridge.sound.heardFrames=[0,165];
  frameCuts.splice(-1,0,{...bridge,frames:[100,183],sound:'mute'});
  frameCuts.splice(1,0,{...frameCuts[0],frames:[96,105]});
  const editorialIdentity=f.read(ctx=>readAdoptedEditorialHandoff(ctx,f.assetId).adopted);
  const 采用清单={fps:24,editorialIdentity,frameCuts};
  const req={工程,采用清单,画幅:'16:9',档位:'master'};
  const start=()=>f.read(ctx=>起稿时间线(ctx,req));
  assert.throws(()=>f.read(ctx=>起稿时间线(ctx,{...req,分集资产:f.assetId,采用清单:{fps:24,frameCuts}})),/剪辑凭证/);
  assert.throws(()=>f.read(ctx=>起稿时间线(ctx,{...req,采用清单:{...采用清单,fps:30}})),/帧率/);
  // 尾镜原声与画面同长。让前一句先收声，单独验证关键声拍不能省略实听记录。
  const last = frameCuts.at(-1), originalSound = last.sound;
  bridge.sound.frames[1]=164;
  bridge.sound.heardFrames[1]=164;
  delete last.sound;
  assert.throws(start,/关键声拍 hunt-response.*显式填写 sound.*heardFrames/u);
  last.sound=originalSound;
  start();
  bridge.sound.frames[1]=168;
  bridge.sound.heardFrames=[0,1];
  assert.throws(start,/实听/);
  bridge.sound.heardFrames=[1,165];
  assert.throws(start,/实听/);
  bridge.sound.heardFrames=[0,165];
  bridge.sound.frames[1]=146;
  assert.throws(start,/实听/);
  bridge.sound.frames[1]=168;
  assert.throws(start,/同轨重叠/);
  Object.assign(frameCuts.at(-1).sound,{atFrame:321,frames:[0,44]});
  start();
  const file=rel=>path.join(f.projDir,rel);
  const timeline=JSON.parse(fs.readFileSync(file('timeline.json')));
  const whole=Object.fromEntries(approvedAlternative.map(([,id])=>[id+'.mp4',{
    status:'pending',srcSha256:f.clipHashes.get(id),durationSec:8,fps:24,
  }]));
  Object.assign(whole[bridge.seg+'.mp4'],{status:'verified',verifiedBy:'夹具',verifiedAt:'2026-12-12',
    safeIn:0,safeOut:8,excludedSec:[[81/24,100/24]]});
  const ledger={schemaVersion:'1.0',clips:whole,fullLength:{verifiedBy:'夹具',verifiedAt:'2026-12-12',
    sources:Object.values(whole).map(c=>c.srcSha256)}};
  fs.mkdirSync(file('.pipeline-cache'),{recursive:true});
  fs.writeFileSync(file('.pipeline-cache/usable_bands.json'),JSON.stringify(ledger));
  await f.read(ctx=>编译时间线(ctx,req));
  const plan=JSON.parse(fs.readFileSync(file('.pipeline-cache/compiled_plan.json')));
  const film=fs.readFileSync(file('film.html'),'utf8');
  assert.deepEqual(plan.solvedShots.map(s=>s.endFrame-s.startFrame),[48,9,48,48,81,83,48]);
  const voice=timeline.audioTracks.vo_extra[0];
  const audio=plan.audioEvents.find(a=>a.id===voice.id);
  assert.equal(Math.round((audio.out-audio.in)*24),168);
  assert.equal(plan.totalFrames,365);
  const check=html=>f.read(ctx=>auditOpenFilmHandoff({ctx,projDir:f.projDir,timeline,plan,html,formal:true})).errors.join('\n');
  assert.equal(check(film),'');
  const short=plan.solvedShots[1],oldIn=short.clipIn;
  short.clipIn-=1/24;
  assert.match(check(film),/最终画面超出选定源帧/);
  short.clipIn=oldIn;
  const originalHeard=voice.heardFrames;
  voice.heardFrames=[0,1];
  assert.match(check(film),/实际听到/);
  voice.heardFrames=originalHeard;
  const muted=film.replace('id="'+voice.id+'"','id="'+voice.id+'" muted');
  assert.notEqual(muted,film);
  assert.match(check(muted),/实听尾字|静音/);
  voice.heardSha256='9'.repeat(64);
  assert.match(check(film),/实听确认|实际听到/);
});

test('正式渲染待独立终审后成组发布，一份技术失败时保留上次母版，所有 look 调用禁用 --apply', async t => {
  const baseBins = resolveMediaBinaries();
  const f = fixture(t, (filename, id) => {
    if (!oldRows.some(row => row[1] === id)) {
      fs.writeFileSync(filename, id);
      return;
    }
    execFileSync(baseBins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=24:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-c:a', 'aac', '-shortest', filename,
    ], { env: baseBins.env, windowsHide: true });
  });
  const { projDir } = f;
  const openfilmStub = path.join(projDir, 'test-openfilm.mjs');
  fs.writeFileSync(openfilmStub, `
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(new URL('./openfilm-argv.jsonl', import.meta.url), JSON.stringify(args) + '\\n');
if (args[0] === '--version') console.log('${OPENFILM_LOOK_VERSION}');
else if (args[0] === 'film' && args[1] === 'look' && args[2] === '--loudness=-14') {
  console.log('✓ 95 frames drawn twice, in two shuffled orders: same t, same picture');
  console.log('♪ mix -14.0 LUFS integrated · true peak -1.2 dBTP');
} else if (args[0] === 'film' && args[1] === 'look' && args.includes('--full')) {
  if (fs.existsSync('look-fail') && args[2].includes('字幕')) {
    console.log('watching every frame (24 fps)');
    console.log('! jumping frame at 0.5s: test fixture');
  } else console.log('✓ every frame watched at 24 fps');
} else process.exit(2);`);
  const _bins = { openfilmCmd: process.execPath, openfilmArgsPrefix: [openfilmStub] };
  const { timeline } = cut(oldRows);
  timeline.episodeNumber = 5;
  timeline.title = 'OpenFilm 技术与终审夹具';
  timeline.subtitles = [{ start: 0.25, end: 1.75, text: '田啸先检查溪水' }];
  timeline.beatBindings.forEach(binding => { binding.sourceSha256 = f.clipHashes.get(binding.clipId); });
  timeline.shots.forEach(shot => { shot.duration = 2; });
  f.read(ctx => { timeline.editorialIdentity = readAdoptedEditorialHandoff(ctx, f.assetId).adopted; });
  const timelinePath = path.join(projDir, 'timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  const usable = usableBands(timeline, f.clipHashes);
  fs.mkdirSync(path.join(projDir, '.pipeline-cache'), { recursive: true });
  fs.writeFileSync(path.join(projDir, '.pipeline-cache', 'usable_bands.json'), JSON.stringify(usable));
  const 工程 = path.relative(f.dir, projDir).replaceAll('\\', '/');
  const submit = async () => {
    const req = { 工程, 档位: 'preview', _bins };
    await f.read(ctx => 标准化媒体(ctx, req));
    const comp = await f.read(ctx => 编译时间线(ctx, req));
    writeWorkbenchHandoff(projDir, { timelineSha256: comp._timelineSha256, filmSha256: comp._filmSha256 });
  };
  const render = (run = 渲染时间线, confirmed = true) =>
    f.read(ctx => run(ctx, { 工程, 档位: 'master', 工作台已确认: confirmed, _bins }));
  assert.equal((await render()).工作台门禁, 'awaiting_workbench_approval');
  await submit();
  const first = await render();
  assert.equal(first.状态, 'pending_review', JSON.stringify(first));
  const candidates = Object.values(first.待审母版);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every(media => fs.existsSync(path.join(projDir, media.file))));
  const technicalPath = path.join(first.证据目录, 'technical.json');
  const candidateTechnical = JSON.parse(fs.readFileSync(technicalPath, 'utf8'));
  assert.deepEqual(candidateTechnical.qualityGates.masterEncodeArgs, MASTER_ENCODE_ARGS);
  const dialogue = candidateTechnical.stems.dialogue;
  assert.ok(dialogue);
  const { dialogue: _omitted, ...remainingStems } = candidateTechnical.stems;
  fs.writeFileSync(technicalPath, JSON.stringify({ ...candidateTechnical, stems: remainingStems }));
  const rebuiltReceipt = await render();
  assert.equal(rebuiltReceipt.状态, 'pending_review', JSON.stringify(rebuiltReceipt));
  assert.ok(JSON.parse(fs.readFileSync(technicalPath, 'utf8')).stems.dialogue);
  const dialoguePath = path.join(projDir, dialogue.file);
  fs.rmSync(dialoguePath);
  const rebuiltStem = await render();
  assert.equal(rebuiltStem.状态, 'pending_review', JSON.stringify(rebuiltStem));
  assert.ok(fs.existsSync(dialoguePath));
  const writeReview = candidate => {
    const { editorialHandoff: handoff } = JSON.parse(fs.readFileSync(path.join(candidate.证据目录, 'technical.json'), 'utf8'));
    const receipt = {
      ...testObservation(candidate.待审母版),...JSON.parse(fs.readFileSync(candidate.对稿底单,'utf8')),
      modelRoute:testObservation(candidate.待审母版).modelRoute,
      firstLook:{...JSON.parse(fs.readFileSync(candidate.首看材料,'utf8')),observation:'门响后回头，切到室内'},
      reviewedBy: '独立审片夹具', reviewedAt: '2026-12-11T10:00:00+08:00', verdict: 'PASS', handoffSha256: handoff.digest,
      masters: candidate.待审母版, passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
      beats: handoff.beats.map(beat => ({ beatId: beat.beatId, verdict: 'PASS', evidence: beat.fact, windows: beat.bindings })),
    };
    fs.writeFileSync(path.join(projDir, 'final_review.json'), JSON.stringify(receipt));
  };
  writeReview(rebuiltStem);
  const final = await render(一键出片, false);
  assert.equal(final.状态, 'passed', JSON.stringify({ reviewed: first.待审母版, final }));
  assert.equal(final.复用候选母版, true);
  assert.equal(final.OpenFilm透明叠层窗口.本次渲染, 0);
  const exportsDir = path.join(projDir, 'exports');
  const provenanceFile = path.join(exportsDir, 'render_provenance.json');
  const provenance = JSON.parse(fs.readFileSync(provenanceFile, 'utf8'));
  for (const role of ['cleanMaster', 'subMaster']) {
    assert.equal(provenance.outputs[role].sha256, rebuiltStem.待审母版[role].sha256);
  }
  const technical = JSON.parse(fs.readFileSync(path.join(exportsDir, 'technical.json'), 'utf8'));
  assert.deepEqual(technical.delivery, provenance.delivery);
  assert.deepEqual(final.交付清单, provenance.delivery);
  assert.deepEqual(provenance.delivery.external.map(x=>x.role), ['字幕版','ASS','VTT']);
  assert.equal(provenance.delivery.authorized, false);
  assert.ok(provenance.approvedCut.声音);
  assert.equal(provenance.fingerprints.sourceUse.reduce((n,r)=>n+r.pictureFrames,0),96);
  assert.deepEqual(technical.qualityGates.masterEncodeArgs, MASTER_ENCODE_ARGS);
  assert.deepEqual(provenance.qualityGates.masterEncodeArgs, MASTER_ENCODE_ARGS);
  const publishedArtifacts = [...Object.values(technical.outputs), ...Object.values(technical.subtitles), ...Object.values(technical.stems)];
  for (const artifact of publishedArtifacts) {
    assert.match(artifact.file, /^exports\//u);
    assert.equal(文件摘要(path.join(projDir, artifact.file)).sha256, artifact.sha256);
  }
  // 真实合成双片、字幕与 WAV 一路走到签发、封存和下集定位。无额外手抄终审摘要。
  const 签发单='交付/签发.json';
  const sourceCredits=f.read(ctx=>auditOpenFilmProjectDir(projDir,{ctx,bins:baseBins})).素材来源.pending
    .map(({sha256})=>({sha256,source:'本地合成夹具',evidence:'测试生成记录'}));
  const sign={signedBy:'测试签发人',signedAt:new Date().toISOString(),episode:5,version:'V1',durationSec:4,sourceCredits,
    files:['cleanMaster','subMaster'].map(role=>({file:工程+'/'+provenance.outputs[role].file,sha256:provenance.outputs[role].sha256}))};
  const verify=async doc=>{
    fs.writeFileSync(path.join(f.dir,签发单),JSON.stringify(doc));
    return f.read(ctx=>核验平台发布包(ctx,{工程,签发单,_bins:baseBins}));
  };
  const initial=fs.readFileSync(provenanceFile);
  const forged=structuredClone(provenance);
  forged.fingerprints.sourceShots.at(-1).adoptedShotId='EP05-S99';
  fs.writeFileSync(provenanceFile,JSON.stringify(forged));
  assert.match((await verify(sign)).错误.join(),/实际取段/);
  fs.writeFileSync(provenanceFile,initial);
  const invalid=await verify({...sign,durationSec:6});
  assert.match(invalid.错误.join(),/时长与本轮双片/);
  const wrong=await verify({...sign,projectId:'PJOTHER'});
  assert.match(wrong.错误.join(),/签发单项目/);
  for(const episode of ['第五集','EP05 预审',[5]]) {
    const bad=await verify({...sign,episode});
    assert.match(bad.错误.join(),/正剧集号/);
  }
  sign.files=sign.files.map(x=>({file:x.file.replaceAll('/','\\'),sha256:x.sha256.toUpperCase()}));
  const valid=await verify(sign);
  assert.equal(valid.状态,'signed_for_release',valid.错误.join('\n'));
  const release=valid.签发回执.release;
  const item={集:5,分集:f.assetId+'@3.0.0',签发单,签发单SHA256:SHA(JSON.stringify(sign))};
  for (const entry of [...provenance.delivery.internalOnly,...provenance.delivery.external]) {
    item[entry.role]='交付/定稿成片/'+path.basename(entry.file);
    fs.copyFileSync(path.join(projDir,entry.file),path.join(f.dir,item[entry.role]));
  }
  const seal=()=>f.write(ctx=>定稿封存(ctx,{依据:'测试确认封存',条目:[item]}));
  assert.throws(seal,/签发 REPORT/);
  item.历史补登=true;
  assert.throws(seal,/历史补登/);
  delete item.历史补登;
  f.write(ctx=>{
    const target=登记(ctx,{类型:'REPORT',标题:'签发 EP05'});
    const v={资产编号:target.资产编号,版本号:'1.0.0'};
    保存(ctx,{...v,资产正文对象:{project_id:projectId,asset_id:v.资产编号,version:v.版本号,type:'REPORT',
      refs:[{asset_id:f.assetId,version:'3.0.0'}],data:{release}}});
    采用版本(ctx,{...v,依据:'已核发布包'});
  });
  const original=fs.readFileSync(provenanceFile);
  for(const patch of [{episodeVersion:'2.0.0'},{projectId:'PJOTHER'},{script:{...provenance.editorialHandoff.adopted.script,sha256:'a'.repeat(64)}}]){
    const altered=structuredClone(provenance);
    Object.assign(altered.editorialHandoff.adopted,patch);
    fs.writeFileSync(provenanceFile,JSON.stringify(altered));
    assert.throws(seal,/渲染.*采用/);
  }
  fs.writeFileSync(provenanceFile,original);
  fs.appendFileSync(provenanceFile,' ');
  assert.throws(seal,/签发 REPORT/);
  fs.truncateSync(provenanceFile,fs.statSync(provenanceFile).size-1);
  const archived=seal().条目[0];
  assert.deepEqual(archived.交付清单.external.map(x=>x.role),['字幕版','ASS','VTT']);
  const proof=f.read(ctx=>签发依据(ctx,5))[0];
  assert.equal(proof.工程,工程);
  assert.equal(proof.末镜,timeline.shots.at(-1).id);
  assert.equal(proof.末帧,provenance.timeline.totalFrames-1);
  const exportHashes = () => Object.fromEntries(fs.readdirSync(exportsDir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(exportsDir, file), 文件摘要(file).sha256];
    }));
  const signedHashes = exportHashes();
  assert.ok(Object.keys(signedHashes).length >= 8);

  fs.writeFileSync(path.join(projDir, 'look-fail'), '');
  timeline.subtitles[0].text = '改动后的待审字幕';
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  assert.equal((await render()).工作台门禁, 'awaiting_workbench_approval');
  await submit();
  const rejected = await render();
  assert.equal(rejected.状态, 'blocked', JSON.stringify(rejected));
  assert.ok(rejected.错误.some(message => message.includes('jumping frame')));
  for (const frame of ['000011', '000012', '000013']) {
    assert.ok(fs.statSync(path.join(rejected.证据目录, 'subMaster', `frame-${frame}.png`)).size > 0);
  }
  assert.deepEqual(exportHashes(), signedHashes);

  fs.rmSync(path.join(projDir, 'look-fail'));
  const notes = path.join(exportsDir, '制作备忘.txt');
  fs.writeFileSync(notes, '手工附件');
  timeline.episodeId = 'EP05_REVISED';
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  await submit();
  const renamed = await render();
  assert.equal(renamed.状态, 'blocked', JSON.stringify(renamed));
  assert.ok(renamed.待审母版);
  writeReview(renamed);
  const manifestPath = path.join(projDir, '.pipeline-cache', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const validMediaDigest = manifest.lastMediaDigest;
  assert.match(validMediaDigest, /^[a-f0-9]{64}$/u);
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, lastMediaDigest: '0'.repeat(64) }));
  const replaced = await render();
  assert.equal(replaced.状态, 'passed', JSON.stringify(replaced));
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).lastMediaDigest, validMediaDigest);
  assert.equal(fs.readFileSync(notes, 'utf8'), '手工附件');
  assert.ok(publishedArtifacts.every(artifact => !fs.existsSync(path.join(projDir, artifact.file))));
  assert.ok(fs.existsSync(path.join(first.证据目录, 'technical.json')));

  assert.equal(f.read(ctx=>封存核验(ctx,{集:5})).状态,'archive_verified');
  const calls = fs.readFileSync(path.join(projDir, 'openfilm-argv.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const looks = calls.filter(args => args[0] === 'film' && args[1] === 'look');
  assert.ok(looks.some(args => args.includes('--loudness=-14')), '未捕获响度预检');
  for (const media of candidates) {
    const target = path.resolve(projDir, media.file);
    assert.ok(looks.some(args => args.includes('--full') && args.includes(target)), `未捕获母版逐帧检查 ${target}`);
  }
  for (const args of calls) {
    for (const arg of args) assert.doesNotMatch(arg, /^--apply(?:=|$)/u, JSON.stringify(args));
  }
});

test('采用版定剪不能靠旧模式或删标记免核帧。未指定保护源的可替换声拍按实听与绑定窗核对',t=>{
  const f=fixture(t,undefined,undefined,({rows,clipHashes,dir,projDir,beats,script})=>({
    editorialHandoff:{approvedBy:'导演',script,fps:24,beats:beats.map(b=>({...b,kind:'replaceable',channels:['sound'],protectedSources:[]})),
      frameCuts:rows.map(([,seg])=>({seg,source:{path:path.relative(dir,path.join(projDir,seg+'.mp4')).replaceAll('\\','/'),
        sha256:clipHashes.get(seg)},frames:[0,48]}))},
  }));
  const {timeline}=cut(oldRows);
  f.read(ctx=>{
    const truth=readAdoptedEditorialHandoff(ctx,f.assetId);
    assert.deepEqual(truth.errors,[]);
    timeline.editorialIdentity=truth.adopted;
    timeline.sourceMode='decompiled_film_html';
    for(const b of timeline.beatBindings) b.channel='sound';
    const check=()=>auditOpenFilmHandoff({ctx,projDir:f.projDir,timeline,formal:true}).errors;
    assert.match(check().join(),/选条来源/);
    assert.match(check().join(),/关键声拍/);
    for(const shot of timeline.shots) {
      Object.assign(shot,{adoptedShotId:shot.id,sourceSha256:SHA(shot.id),sourceFrames:[0,48]});
      Object.assign(shot.video,{heardBy:'审者',heardSha256:SHA(shot.id),heardFrames:[0,24]});
    }
    assert.deepEqual(check(),[]);
    timeline.shots[0].video.heardFrames[1]=23;
    assert.match(check().join(),/关键声拍/);
    timeline.shots[0].video.heardFrames[1]=24;
    timeline.shots[0].video.heardSha256=SHA('换条');
    assert.match(check().join(),/关键声拍/);
  });
});
