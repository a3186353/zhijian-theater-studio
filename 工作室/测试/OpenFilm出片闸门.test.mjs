import assert from 'node:assert/strict';
import fs from 'node:fs';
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
