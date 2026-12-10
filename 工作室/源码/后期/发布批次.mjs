import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { 文件摘要, 本地路径 } from '../存储.mjs';

const PENDING = '.publish-transaction.json';
const COMMITTED = '.publish-cleanup.json';

export function fingerprintRenderOutputs(projDir, cleanMaster, subMaster) {
  const inspect = file => ({ file: path.relative(projDir, file).split(path.sep).join('/'), sha256: 文件摘要(file).sha256 });
  return { cleanMaster: inspect(cleanMaster), subMaster: inspect(subMaster) };
}

export function findPreviousManagedRenderFiles({ projDir, outputDir, outputs, files }) {
  const videoName = /^[^/]+_1080p_(?:纯净母版|手机大字字幕版)\.mp4$/u;
  const subtitleName = /^[^/]+_1080p_手机字幕\.(?:ass|vtt)$/u;
  const stemName = /^stems\/[^/]+_stem_(?:full_mix|dialogue|sfx_amb|bgm)\.wav$/u;
  const stems = outputs.stemFingerprints ?? {};
  const previous = [
    ...[outputs.cleanMaster, outputs.subMaster].map(artifact => ({ artifact, name: videoName })),
    ...Object.values(outputs.subtitles ?? {}).map(artifact => ({ artifact, name: subtitleName })),
    ...Object.values(stems).map(artifact => ({ artifact, name: stemName })),
    ...Object.entries(outputs.stems ?? {}).filter(([role]) => !Object.hasOwn(stems, role))
      .map(([, file]) => ({ artifact: { file }, name: stemName, legacy: true })),
  ];
  const nextFiles = new Set(files.map(file => path.normalize(file)));
  const managed = [];
  for (const { artifact, name, legacy } of previous) {
    if (typeof artifact?.file !== 'string' || (!legacy && !/^[a-f0-9]{64}$/u.test(artifact.sha256))) continue;
    try {
      const absolute = 本地路径(projDir, artifact.file);
      const relative = path.relative(outputDir, absolute);
      if (nextFiles.has(relative) || !name.test(relative.split(path.sep).join('/')) || !fs.lstatSync(absolute).isFile()) continue;
      if (legacy || 文件摘要(absolute).sha256 === artifact.sha256) managed.push(relative);
    } catch { /* Preserve paths that cannot be verified. */ }
  }
  return managed;
}

export function hasPendingPublish(outputDir) {
  return fs.existsSync(path.join(outputDir, PENDING));
}

function validateBatch(outputDir, { stagedDir, rollbackDir, files, managed }) {
  const root = path.resolve(outputDir, path.basename(outputDir) === 'preview' ? '../..' : '..');
  for (const dir of [stagedDir, rollbackDir]) {
    const rel = path.relative(root, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !path.relative(outputDir, dir).startsWith('..' + path.sep)) {
      throw new Error('交片暂存目录越界 ' + dir);
    }
  }
  if (stagedDir === rollbackDir) throw new Error('交片暂存与回滚目录重合');
  for (const rel of [...files, ...managed]) {
    if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/u).some(part => !part || part === '..' || part === '.')
        || [PENDING, COMMITTED].includes(rel)) throw new Error('交片路径越界 ' + rel);
  }
}

function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
}

export function recoverRenderBatch(outputDir) {
  const pending = hasPendingPublish(outputDir);
  const marker = path.join(outputDir, pending ? PENDING : COMMITTED);
  if (!fs.existsSync(marker)) return;
  const batch = JSON.parse(fs.readFileSync(marker, 'utf8'));
  validateBatch(outputDir, batch);
  const { stagedDir, rollbackDir, files, managed } = batch;
  if (pending) {
    for (const rel of files) {
      const target = path.join(outputDir, rel);
      const source = path.join(stagedDir, rel);
      if (!fs.existsSync(source) && fs.existsSync(target)) moveFile(target, source);
    }
    for (const rel of managed) {
      const backup = path.join(rollbackDir, rel);
      if (fs.existsSync(backup)) moveFile(backup, path.join(outputDir, rel));
    }
  }
  fs.rmSync(rollbackDir, { recursive: true, force: true });
  fs.rmSync(marker);
}

// Write provenance last. A pending journal can roll the whole batch back after an interrupted process.
export function publishRenderBatch({ outputDir, stagedDir, rollbackDir, files, previousManaged = [] }) {
  recoverRenderBatch(outputDir);
  fs.mkdirSync(outputDir, { recursive: true });
  if (fs.existsSync(rollbackDir)) throw new Error('上一次发布的回滚证据仍在，请先检查 ' + rollbackDir);
  const managed = [...new Set([...files, ...previousManaged])];
  const batch = { stagedDir: path.resolve(stagedDir), rollbackDir: path.resolve(rollbackDir), files, managed };
  validateBatch(outputDir, batch);
  for (const rel of files) {
    const source = path.join(stagedDir, rel);
    if (!fs.statSync(source).isFile()) throw new Error('交片文件无效 ' + source);
  }
  const pending = path.join(outputDir, PENDING);
  const scratch = pending + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(scratch, JSON.stringify(batch), { flag: 'wx', flush: true });
    fs.renameSync(scratch, pending);
  } finally {
    fs.rmSync(scratch, { force: true });
  }
  try {
    for (const rel of managed) {
      const filename = path.join(outputDir, rel);
      if (fs.existsSync(filename)) moveFile(filename, path.join(rollbackDir, rel));
    }
    for (const rel of files) moveFile(path.join(stagedDir, rel), path.join(outputDir, rel));
    fs.renameSync(pending, path.join(outputDir, COMMITTED));
  } catch (error) {
    recoverRenderBatch(outputDir);
    throw error;
  }
  recoverRenderBatch(outputDir);
}
