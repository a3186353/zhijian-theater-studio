import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { 文件摘要 } from '../源码/存储.mjs';
import { checkMasterLoudness, collectOpenFilmQualityWindows, parseOpenFilmLook } from '../源码/后期/Look质检.mjs';
import { applyVerifiedUsableBands, auditUsableBands } from '../源码/后期/可用带.mjs';
import { parseOpenFilmCards, syncOpenFilmProjectSkill, OPENFILM_CARD_SOURCE } from '../源码/后期/工程技能.mjs';
import { hasPendingPublish, publishRenderBatch, recoverRenderBatch } from '../源码/后期/发布批次.mjs';
import { auditContextGovernance } from '../源码/上下文审计.mjs';

const PREAMBLE = 'film  320×180 · 6s · 2 sounds\n♪ mix     -14.1 LUFS integrated · true peak -2.0 dBTP\n';
const VERIFIED = '✓ 12 frames drawn twice, in two shuffled orders: same t, same picture\n';

test('OpenFilm Look 对退出 0 的告警逐项判定，并在缺测值或乱序证据时阻断', () => {
  assert.equal(parseOpenFilmLook({ stdout: PREAMBLE + VERIFIED, mode: 'preflight' }).status, 'passed');
  const warned = parseOpenFilmLook({ stdout: PREAMBLE + VERIFIED + '! page: the override of #title finds nothing in page', mode: 'preflight' });
  assert.equal(warned.status, 'passed');
  assert.equal(warned.warnings.length, 1);
  for (const issue of [
    '! nothing is drawn from 1s to 2s: the film is black there',
    '! clips overlap on a track (clips on one track follow each other)',
    '✗ the same t drew two different pictures at 2s',
    '✗ font failed to load: NotoSans',
  ]) assert.equal(parseOpenFilmLook({ stdout: PREAMBLE + VERIFIED + issue, mode: 'preflight' }).status, 'blocked');
  const black = [{ type: 'black_card', startFrame: 24, endFrame: 48 }];
  assert.equal(parseOpenFilmLook({ stdout: PREAMBLE + VERIFIED + '! nothing is drawn from 1s to 2s: intended', mode: 'preflight', windows: black }).status, 'passed');
  assert.equal(parseOpenFilmLook({ stdout: VERIFIED, mode: 'preflight' }).status, 'blocked');
  assert.equal(parseOpenFilmLook({ stdout: PREAMBLE, mode: 'preflight' }).status, 'blocked');
  assert.match(checkMasterLoudness({ integratedLufs: -14 }), /缺少/);
  assert.match(checkMasterLoudness({ integratedLufs: -14, truePeakDb: -0.9 }), /超出/);
  assert.equal(checkMasterLoudness({ integratedLufs: -15.5, truePeakDb: -1 }), null);
});

test('逐帧 Look 只豁免计划内实际帧，截断与缺工具不能放行', () => {
  const scan = { stderr: '  watching every frame (0s–5s)…\n', mode: 'full' };
  const windows = [{ type: 'impact', startFrame: 24, endFrame: 26 }];
  const valid = '! white flash at 1.042s: one bright frame';
  const result = parseOpenFilmLook({ ...scan, windows, stdout: valid });
  assert.equal(result.status, 'passed');
  assert.equal(result.findings[0].startFrame, 25);
  assert.equal(result.findings[0].exempt, 'impact');
  assert.equal(parseOpenFilmLook({ ...scan, windows, stdout: valid + '\n! jumping frame at 1.083s: outside' }).status, 'blocked');
  assert.equal(parseOpenFilmLook({ ...scan, windows, stdout: valid + '\n! … and 1 more' }).status, 'blocked');
  assert.equal(parseOpenFilmLook({ ...scan, windows, stdout: '! black at 1s–1.25s: near black' }).status, 'blocked');
  assert.equal(parseOpenFilmLook({ ...scan, windows, stdout: valid, exitError: 'missing binary' }).status, 'blocked');
});

test('片尾黑卡凭证绑定现场工程和证据文件，失效和禁用的冲击不豁免', t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-quality-window-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const evidence = path.join(project, 'card.png');
  fs.writeFileSync(evidence, 'fixture card evidence');
  const timeline = { pictureBlackOk: true, pictureQualityWindows: [{
    type: 'black_card', startFrame: 24, endFrame: 48, approvedBy: 'fixture', reason: '片尾',
    evidenceRel: 'card.png', evidenceSha256: 文件摘要(evidence).sha256, nativeStateSha256: 'live',
  }] };
  const plan = { totalFrames: 48, nativeState: { hash: 'live' }, solvedShots: [{
    id: 'disabled_impact', startFrame: 0, nativeHidden: true,
    impact: { flashMode: 'white', flashFrames: 1 }, impactFramePlan: { hitAtFrame: 2, flashAssetRel: 'impact.png' },
  }] };
  assert.deepEqual(collectOpenFilmQualityWindows(plan, timeline, project), timeline.pictureQualityWindows);
  assert.deepEqual(collectOpenFilmQualityWindows({ ...plan, nativeState: { hash: 'edited' } }, timeline, project), []);
  fs.writeFileSync(evidence, 'different evidence');
  assert.deepEqual(collectOpenFilmQualityWindows(plan, timeline, project), []);
});

test('可用带保留显式裁点，并拦下护声冲突、源替换和缺批准的废帧裁点', t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-bands-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const source = path.join(project, 'a.mp4');
  fs.writeFileSync(source, 'original');
  const hash = 文件摘要(source).sha256;
  fs.mkdirSync(path.join(project, '.pipeline-cache'));
  fs.writeFileSync(path.join(project, '.pipeline-cache', 'usable_bands.json'), JSON.stringify({
    schemaVersion: '1.0',
    clips: { 'a.mp4': { status: 'verified', srcSha256: hash, safeIn: 0.25, safeOut: 2.5, fps: 24,
      durationSec: 3, verifiedBy: 'fixture', verifiedAt: '2026-12-11T00:00:00Z' } },
  }));
  const timeline = { shots: [
    { id: 'fit', duration: 2, video: { src: 'a.mp4' } },
    { id: 'protected', duration: 2, video: { src: 'a.mp4', muted: false, protectedWindows: [[0.4, 2.2]] } },
    { id: 'explicit', duration: 2, video: { src: 'a.mp4', in: 0, out: 2, usableBandOverrideOk: true } },
  ] };
  const applied = applyVerifiedUsableBands({ projDir: project, timeline });
  assert.deepEqual(applied.applied, ['fit']);
  assert.equal(applied.pending[0].shotId, 'protected');
  assert.equal(timeline.shots[2].video.in, 0);
  assert.match(auditUsableBands({ projDir: project, timeline, formal: true }).errors.join('\n'), /裁点进入废帧带（explicit）/);
  fs.writeFileSync(source, 'replaced');
  assert.match(auditUsableBands({ projDir: project, timeline, formal: true }).errors.join('\n'), /源片已变更/);
});

test('可用带拒绝无效帧率，并用切镜原片坐标复核最终裁点', t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-cutaway-bands-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const source = path.join(project, 'a.mp4');
  fs.writeFileSync(source, 'original');
  const cache = path.join(project, '.pipeline-cache');
  fs.mkdirSync(cache);
  const band = { status: 'verified', srcSha256: 文件摘要(source).sha256, safeIn: 1, safeOut: 3,
    durationSec: 5, verifiedBy: 'fixture', verifiedAt: '2026-12-11T00:00:00Z' };
  const ledger = fps => fs.writeFileSync(path.join(cache, 'usable_bands.json'), JSON.stringify({
    schemaVersion: '1.0', clips: { 'a.mp4': { ...band, fps } },
  }));
  const timeline = { cutaways: [{ id: 'reaction', src: 'a.mp4', duration: 1 }] };
  ledger(-24);
  const invalid = applyVerifiedUsableBands({ projDir: project, timeline });
  assert.deepEqual(invalid.applied, []);
  assert.equal(invalid.pending[0].shotId, 'reaction');
  assert.match(auditUsableBands({ projDir: project, timeline, formal: true }).errors.join('\n'), /可用带待核（reaction）/u);
  ledger(24);
  assert.deepEqual(applyVerifiedUsableBands({ projDir: project, timeline }).applied, ['reaction']);
  assert.equal(timeline.cutaways[0].in, 1);
  const active = { id: 'c1_reaction', clipIn: 0.25, clipOut: 0.75, sourceOffset: 0.5, timeScale: 0.5 };
  const plan = { solvedCutaways: [active] };
  assert.deepEqual(auditUsableBands({ projDir: project, timeline, plan, formal: true }).errors, []);
  active.clipOut = 1.5;
  assert.match(auditUsableBands({ projDir: project, timeline, plan, formal: true }).errors.join('\n'), /裁点进入废帧带（reaction）/u);
});

test('正式交付按最终原片裁点查可用带，获批只放宽废帧带，不豁免片长和必保窗', t => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-band-review-'));
  t.after(() => fs.rmSync(projDir, { recursive: true, force: true }));
  const src = 'take.mp4';
  fs.writeFileSync(path.join(projDir, src), 'take');
  const srcSha256 = 文件摘要(path.join(projDir, src)).sha256;
  const video = { src, in: 1, out: 4, muted: false, protectedAudioWindows: [[2, 3]] };
  const timeline = { shots: [{ id: 'S1', video }] };
  const active = { id: 'S1', clipIn: 0.25, clipOut: 1.75, sourceOffset: 0.5, timeScale: 0.5 };
  const plan = { solvedShots: [active] };
  const audit = (formal = true) => auditUsableBands({ projDir, timeline, plan, formal });
  assert.deepEqual(audit(false), { errors: [], warnings: [] });
  assert.match(audit().errors.join(), /可用带待核（S1）/u);

  const cache = path.join(projDir, '.pipeline-cache');
  fs.mkdirSync(cache);
  const band = { status: 'verified', srcSha256, safeIn: 1, safeOut: 4, durationSec: 5, fps: 24,
    verifiedBy: 'fixture', verifiedAt: '2026-12-11T00:00:00Z' };
  const save = changes => fs.writeFileSync(path.join(cache, 'usable_bands.json'), JSON.stringify({
    schemaVersion: '1.0', clips: { [src]: { ...band, ...changes } },
  }));
  for (const change of [{ status: 'pending' }, { verifiedBy: ' ' }, { verifiedAt: 'bad' }, { safeOut: 5.1 }]) {
    save(change);
    assert.match(audit().errors.join(), /可用带待核（S1）/u);
  }
  save({});
  assert.deepEqual(audit().errors, []); // 有效原片区间 [1, 4]，恰好卡在可用带两端。
  active.clipIn = 0; // 实际从 0.5 秒起，不能沿用时间线声明的 1 秒。
  const approval = { srcSha256, approvedBy: 'fixture', reason: '保留入画动作' };
  for (const change of [{ approvedBy: ' ' }, { reason: '' }, { srcSha256: '0'.repeat(64) }]) {
    video.usableBandOverride = { ...approval, ...change };
    assert.match(audit().errors.join(), /裁点进入废帧带（S1）/u);
  }
  assert.match(audit(false).warnings.join(), /裁点进入废帧带（S1）/u);
  video.usableBandOverride = approval;
  assert.deepEqual(audit().errors, []);
  active.clipOut = 1;
  assert.match(audit().errors.join(), /裁点跨过必保窗口（S1）/u);
  active.clipOut = 2.25;
  assert.deepEqual(audit().errors, []); // 原片 5 秒片尾。
  active.clipOut += 1 / 24;
  assert.match(audit().errors.join(), /可用带越过源片可解码区（S1）/u);
});

test('首尾接触表复用缓存，分别改首窗、尾窗和同路径换源各重抽一次，换源撤销旧确认', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-sheet-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projDir = path.join(dir, 'edit');
  fs.mkdirSync(projDir);
  const source = path.join(projDir, 'take.mp4');
  fs.writeFileSync(source, 'take-A');
  fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
    shots: ['S1', 'S2'].map(id => ({ id, video: { src: 'take.mp4' } })),
  }));

  // 仅替换本次导入的探测值与锁路径。仍走实际排雷、文件锁和原生 CLI 参数组装。
  const target = new URL('../源码/后期/可用带.mjs?sheet-test', import.meta.url);
  const environment = new URL('./环境与锁.mjs', target);
  const stub = `
    export * from ${JSON.stringify(environment.href)};
    export const getDefaultGpuLockPath = () => ${JSON.stringify(path.join(dir, '.gpu-render.lock'))};
    export const probeMedia = () => ({ hasVideo: true, videoDuration: 5, duration: 7, fps: 24 });
  `;
  let isolated = false;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === target.href && specifier === './环境与锁.mjs') {
      isolated = true;
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  let 排查可用带;
  try { ({ 排查可用带 } = await import(target)); } finally { hook.deregister(); }
  assert.ok(isolated, '排雷入口未隔离，禁止使用工作区的 GPU 锁');

  const cli = path.join(dir, 'look.mjs');
  fs.writeFileSync(cli, `
    import fs from 'node:fs';
    const [cmd, sub, media, ...args] = process.argv.slice(2);
    if (cmd === '--version') console.log('0.5.5');
    else if (cmd === 'film' && sub === 'look') {
      const record = [fs.readFileSync(media, 'utf8'), ...args].join(' ');
      fs.appendFileSync(new URL('./calls', import.meta.url), record + '\\n');
      fs.writeFileSync('sheet.png', record);
      console.log('→ sheet.png');
    } else process.exit(1);
  `);
  const _bins = { openfilmCmd: process.execPath, openfilmArgsPrefix: [cli], ffprobe: 'unused' };
  const ledger = path.join(projDir, '.pipeline-cache', 'usable_bands.json');
  const calls = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
  const scan = async (首窗, 尾窗, 仅待排 = true) => {
    const result = await 排查可用带({ dir }, { 工程: 'edit', 首窗, 尾窗, 仅待排, _bins });
    assert.equal(result.状态, 'passed');
    const band = JSON.parse(fs.readFileSync(ledger, 'utf8')).clips['take.mp4'];
    assert.equal(band.srcSha256, 文件摘要(source).sha256);
    assert.equal(fs.readFileSync(path.join(projDir, band.sheetRel), 'utf8'), calls().at(-1));
    return { band, rows: result.明细.length };
  };
  const initial = await scan(0.8, 0.8);
  assert.equal(initial.band.status, 'pending');
  assert.equal((await scan(0.8, 0.8)).rows, 1);
  assert.equal(calls().length, 1);
  const data = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  const confirmed = { status: 'verified', safeIn: 0.25, safeOut: 4.75,
    verifiedBy: 'fixture', verifiedAt: '2026-12-11T00:00:00Z' };
  Object.assign(data.clips['take.mp4'], confirmed);
  fs.writeFileSync(ledger, JSON.stringify(data));
  assert.equal((await scan(0.8, 0.8)).rows, 0);
  assert.equal((await scan(0.8, 0.8, false)).rows, 1);
  assert.equal(calls().length, 1);
  const head = await scan(1, 0.8);
  const tail = await scan(1, 1.5);
  for (const { band } of [head, tail]) assert.partialDeepStrictEqual(band, confirmed);
  fs.writeFileSync(source, 'take-B');
  const changed = await scan(1, 1.5);
  assert.partialDeepStrictEqual(changed.band, { status: 'pending', safeIn: null, safeOut: null });
  assert.equal(changed.band.verifiedBy, undefined);
  assert.equal(changed.band.verifiedAt, undefined);
  assert.equal(new Set([initial, head, tail, changed].map(r => r.band.sheetRel)).size, 4);
  assert.deepEqual(calls(), [
    'take-A 0-0.800 4.200-5.000 --count=3',
    'take-A 0-1.000 4.200-5.000 --count=3',
    'take-A 0-1.000 3.500-5.000 --count=3',
    'take-B 0-1.000 3.500-5.000 --count=3',
  ]);
});

test('发布中途失败时恢复上一组双母版与提交凭证', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'exports');
  const stagedDir = path.join(root, 'candidate');
  const rollbackDir = path.join(root, 'rollback');
  fs.mkdirSync(outputDir);
  fs.mkdirSync(stagedDir);
  const files = ['clean.mp4', 'sub.mp4', 'render_provenance.json'];
  for (const file of files) fs.writeFileSync(path.join(outputDir, file), 'old-' + file);
  fs.writeFileSync(path.join(stagedDir, files[0]), 'new-clean');
  assert.throws(() => publishRenderBatch({ outputDir, stagedDir, rollbackDir, files }), /ENOENT/);
  for (const file of files) assert.equal(fs.readFileSync(path.join(outputDir, file), 'utf8'), 'old-' + file);
  assert.equal(fs.readFileSync(path.join(stagedDir, files[0]), 'utf8'), 'new-clean');
  for (const file of files) fs.writeFileSync(path.join(stagedDir, file), 'new-' + file);
  publishRenderBatch({ outputDir, stagedDir, rollbackDir, files });
  for (const file of files) assert.equal(fs.readFileSync(path.join(outputDir, file), 'utf8'), 'new-' + file);
});

test('恢复中断的发布并保留中断前的候选，已提交则只清理备份', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-interrupted-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'exports');
  const stagedDir = path.join(root, 'candidate');
  const rollbackDir = path.join(root, 'rollback');
  for (const dir of [outputDir, stagedDir, rollbackDir]) fs.mkdirSync(dir);
  const files = ['clean.mp4', 'sub.mp4', 'render_provenance.json'];
  const manifest = JSON.stringify({ stagedDir, rollbackDir, files, managed: [...files, 'old.wav'] });
  const marker = path.join(outputDir, '.publish-transaction.json');
  fs.writeFileSync(marker, manifest);
  fs.writeFileSync(path.join(outputDir, 'clean.mp4'), 'new clean');
  fs.writeFileSync(path.join(stagedDir, 'sub.mp4'), 'new sub');
  fs.writeFileSync(path.join(stagedDir, 'render_provenance.json'), 'new provenance');
  fs.writeFileSync(path.join(rollbackDir, 'clean.mp4'), 'old clean');
  fs.writeFileSync(path.join(rollbackDir, 'sub.mp4'), 'old sub');
  fs.writeFileSync(path.join(rollbackDir, 'old.wav'), 'old stem');
  fs.writeFileSync(path.join(outputDir, 'render_provenance.json'), 'old provenance');
  assert.equal(hasPendingPublish(outputDir), true);
  recoverRenderBatch(outputDir);
  recoverRenderBatch(outputDir);
  assert.equal(hasPendingPublish(outputDir), false);
  assert.equal(fs.readFileSync(path.join(outputDir, 'clean.mp4'), 'utf8'), 'old clean');
  assert.equal(fs.readFileSync(path.join(outputDir, 'sub.mp4'), 'utf8'), 'old sub');
  assert.equal(fs.readFileSync(path.join(outputDir, 'old.wav'), 'utf8'), 'old stem');
  assert.equal(fs.readFileSync(path.join(stagedDir, 'clean.mp4'), 'utf8'), 'new clean');
  publishRenderBatch({ outputDir, stagedDir, rollbackDir, files, previousManaged: ['old.wav'] });
  fs.mkdirSync(rollbackDir);
  fs.writeFileSync(path.join(rollbackDir, 'clean.mp4'), 'old clean');
  fs.writeFileSync(path.join(outputDir, '.publish-cleanup.json'), manifest);
  recoverRenderBatch(outputDir);
  assert.equal(fs.readFileSync(path.join(outputDir, 'clean.mp4'), 'utf8'), 'new clean');
  assert.equal(fs.readFileSync(path.join(outputDir, 'render_provenance.json'), 'utf8'), 'new provenance');
  assert.equal(fs.existsSync(rollbackDir), false);
});

test('知识卡 54–58 自动投影但保留工程手改，正文卡守卫阻断超限', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-skill-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = syncOpenFilmProjectSkill(root);
  assert.equal(first.status, 'synced');
  const filename = path.join(root, first.path);
  assert.deepEqual(parseOpenFilmCards(fs.readFileSync(filename, 'utf8')).map(card => card.id), [54, 55, 56, 57, 58]);
  const before = fs.statSync(filename).mtimeMs;
  assert.equal(syncOpenFilmProjectSkill(root).status, 'unchanged');
  assert.equal(fs.statSync(filename).mtimeMs, before);
  fs.appendFileSync(filename, '<!-- MANUAL-LOCK -->\n');
  assert.equal(syncOpenFilmProjectSkill(root).status, 'manual');
  fs.mkdirSync(path.join(root, path.dirname(OPENFILM_CARD_SOURCE)), { recursive: true });
  fs.mkdirSync(path.join(root, '.agents', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(root, OPENFILM_CARD_SOURCE), '### 卡 54｜超限\n' + '字'.repeat(301));
  assert.throws(() => syncOpenFilmProjectSkill(path.join(root, 'new'), root), /300/);
  assert.ok(auditContextGovernance(root, { includeProjects: false }).issues.some(issue => /301 字符/u.test(issue)));
});
