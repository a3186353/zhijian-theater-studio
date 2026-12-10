import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { 精确版本 } from '../资产.mjs';
import { extractCanonicalShotKey, parseEpisodeNumber } from '../连戏与批处理门禁.mjs';
import { 本地路径, 文件摘要 } from '../存储.mjs';

export const isEditorialSha = value => /^[\da-f]{64}$/iu.test(String(value ?? ''));
export const editorialSourceWindow = value => Array.isArray(value) && value.length === 2
  && value.every(Number.isFinite) && value[0] >= 0 && value[1] > value[0];
export const editorialText = value => typeof value === 'string' && value.trim().length > 0;

function openReadOnlyProjectDb(projectDir) {
  if (!projectDir) return null;
  const file = 本地路径(projectDir, '项目数据库.sqlite');
  if (!fs.existsSync(file)) return null;
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const state = fs.lstatSync(本地路径(projectDir, path.basename(file) + suffix), { throwIfNoEntry: false });
    if (state && (!state.isFile() || state.nlink !== 1)) {
      throw Error('数据库及旁文件必须是本项目独立普通文件。');
    }
  }
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF');
  return db;
}

export function readAdoptedEditorialHandoff(ctx, episodeAssetId, episodeHint = null) {
  let ownedDb = null;
  let activeCtx = ctx;
  if (!ctx?.db && ctx?.dir) {
    try {
      ownedDb = openReadOnlyProjectDb(ctx.dir);
      if (ownedDb) activeCtx = { ...ctx, db: ownedDb };
    } catch (err) {
      return { errors: [`无法只读打开项目数据库核对剪辑采用版：${err.message}`] };
    }
  }
  try {
    return readAdoptedEditorialHandoffWithDb(activeCtx, episodeAssetId, episodeHint);
  } finally {
    if (ownedDb) {
      try { ownedDb.close(); } catch {}
    }
  }
}

function readAdoptedEditorialHandoffWithDb(ctx, episodeAssetId, episodeHint = null) {
  const errors = [];
  if (!ctx?.db) return { errors: ['缺少项目数据库，无法核对剪辑采用版'] };
  const episodeNumber = parseEpisodeNumber(episodeHint);
  const rows = ctx.db.prepare(`
    SELECT a.编号 AS id, a.标题 AS title, c.版本号 AS version
    FROM 资产 a JOIN 采用 c ON c.资产编号 = a.编号
    WHERE a.类型 = 'EP'
  `).all();
  const candidates = episodeAssetId
    ? rows.filter(row => row.id === episodeAssetId)
    : (episodeNumber === null ? [] : rows.filter(row => {
      const snap = 精确版本(ctx, row.id, row.version);
      return parseEpisodeNumber(snap.body.data.epNum ?? snap.body.data.episode ?? row.title) === episodeNumber;
    }));
  if (candidates.length !== 1) {
    return { errors: [`未锁定唯一采用分集（${episodeAssetId || episodeHint || '缺少分集编号'}，匹配 ${candidates.length} 条）`] };
  }
  const row = candidates[0];
  const snap = 精确版本(ctx, row.id, row.version);
  const { data } = snap.body;
  const episode = parseEpisodeNumber(data.epNum ?? data.episode ?? row.title);
  if (!episode) errors.push(`采用版 ${row.id}@${row.version} 缺少播出集号`);
  if (episodeNumber !== null && episode !== episodeNumber) {
    errors.push(`播出集号漂移：工程第 ${episodeNumber} 集，采用快照第 ${episode} 集`);
  }
  const editorial = data.editorialHandoff;
  const script = editorial?.script ?? {};
  const scriptPath = data.script?.path ?? data.script_file;
  const declaredScriptSha = data.script?.sha256 ?? data.script_sha256;
  let frozenScript = null;
  if (editorialText(script.assetId) && editorialText(script.version)) {
    const current = ctx.db.prepare(`
      SELECT c.版本号 AS version
      FROM 采用 c JOIN 资产 a ON a.编号 = c.资产编号
      WHERE c.资产编号 = ? AND a.类型 = 'SC'
    `).get(script.assetId);
    if (current?.version !== script.version
      || !snap.body.refs.some(ref => ref.asset_id === script.assetId && ref.version === script.version)) {
      errors.push(`剧本 ${script.assetId}@${script.version} 未被分集引用或与剧本当前采用版不符`);
    } else {
      const scriptSnap = 精确版本(ctx, script.assetId, script.version);
      const matches = Object.entries(scriptSnap.files).filter(([file, { sha256 }]) =>
        /\.md$/iu.test(file) && sha256 === script.sha256);
      if (matches.length !== 1) errors.push('剧本 SHA-256 未匹配唯一冻结剧本文件');
      else frozenScript = { assetId: script.assetId, version: script.version, sha256: script.sha256 };
    }
  } else {
    errors.push(`采用版 ${row.id}@${row.version} 缺少采用剧本资产及其冻结版本`);
  }
  if (scriptPath && (!isEditorialSha(declaredScriptSha)
    || (frozenScript && frozenScript.sha256 !== declaredScriptSha)
    || !fsHashMatches(ctx.dir, scriptPath, declaredScriptSha))) {
    errors.push(`采用版绑定剧本文件与冻结字节不一致：${scriptPath}`);
  }
  const adopted = {
    projectId: ctx.id,
    episode,
    episodeAssetId: row.id,
    episodeVersion: row.version,
    episodeManifestSha256: snap.清单SHA256,
    snapshot: path.relative(ctx.dir, snap.dir).replaceAll('\\', '/'),
    script: frozenScript,
  };
  const adoptedShots = (data.shots ?? []).map(shot => shot.seg).filter(editorialText);
  for (const ref of snap.body.refs) {
    const asset = ctx.db.prepare(`
      SELECT a.标题 AS title, c.版本号 AS version
      FROM 资产 a LEFT JOIN 采用 c ON c.资产编号 = a.编号
      WHERE a.编号 = ? AND a.类型 = 'SHOT'
    `).get(ref.asset_id);
    if (!asset) continue;
    if (asset.version !== ref.version) errors.push(`镜头 ${ref.asset_id}@${ref.version} 与当前采用版不符`);
    else adoptedShots.push(精确版本(ctx, ref.asset_id, ref.version).body.data.seg ?? asset.title);
  }
  if (!editorialText(editorial?.approvedBy) || !Array.isArray(editorial?.beats) || !editorial.beats.length) {
    errors.push(`采用版 ${row.id}@${row.version} 缺少导演确认的必兑现节拍清单`);
    return { adopted, adoptedShots, errors };
  }
  const shotKeys = new Set(adoptedShots.map(extractCanonicalShotKey));
  const beatIds = new Set();
  let requiredCount = 0;
  for (const beat of editorial.beats) {
    const id = beat?.beatId;
    if (!editorialText(id) || beatIds.has(id)) {
      errors.push(`必兑现节拍 ID 缺失或重复：${id || '(空)'}`);
      continue;
    }
    beatIds.add(id);
    if (!editorialText(beat.fact) || !editorialText(beat.scriptRef)
      || !['required', 'replaceable', 'optional', 'migrated'].includes(beat.kind)) {
      errors.push(`节拍 ${id} 缺少剧情事实、采用剧本引用或有效取舍类型`);
    }
    if (beat.kind === 'migrated') {
      if (!editorialText(beat.migration?.approvedBy) || !Number.isInteger(beat.migration?.targetEpisode)
        || beat.migration.targetEpisode < 1 || beat.migration.targetEpisode === episode
        || !editorialText(beat.migration?.continuity)) {
        errors.push(`节拍 ${id} 跨集迁移缺拍板人、接续集号或承接信息`);
      }
      continue;
    }
    if (beat.kind === 'optional') continue;
    requiredCount++;
    if (!Array.isArray(beat.shotIds) || !beat.shotIds.length
      || beat.shotIds.some(shotId => !shotKeys.has(extractCanonicalShotKey(shotId)))) {
      errors.push(`节拍 ${id} 绑定的镜头缺失或越出采用版`);
    }
    if (!Array.isArray(beat.channels) || !beat.channels.length
      || beat.channels.some(channel => !['picture', 'sound', 'subtitle'].includes(channel))
      || !beat.channels.some(channel => channel !== 'subtitle')) {
      errors.push(`节拍 ${id} 缺少需兑现的画面/声音通道`);
    }
    if (!Array.isArray(beat.protectedSources) || (beat.kind === 'required' && !beat.protectedSources.length)
      || beat.protectedSources.some(source => !isEditorialSha(source?.sha256)
        || !editorialSourceWindow(source.windowSec) || !beat.channels?.includes(source.channel))) {
      errors.push(`节拍 ${id} 缺少合法保护片源、哈希或源秒窗`);
    }
  }
  if (!requiredCount) errors.push('导演剪辑交接缺少本集要兑现的节拍');
  return { adopted, adoptedShots, editorial, errors };
}

function fsHashMatches(base, relative, expected) {
  try {
    return 文件摘要(本地路径(base, relative)).sha256 === expected;
  } catch {
    return false;
  }
}
