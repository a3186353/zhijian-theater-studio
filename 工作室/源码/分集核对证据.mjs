import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { 本地路径, 读JSON } from './存储.mjs';
import { parseEpisodeNumber, extractCanonicalShotKey } from './连戏与批处理门禁.mjs';
import { isOiioiiActiveTaskStatus, isOiioiiGeneratedEntry, isOiioiiRetiredStatus } from './分集派生与核验.mjs';

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const sha = value => /^[a-f0-9]{64}$/iu.test(value || '');
const token = value => typeof value === 'string' && /^[\p{L}\d_. -]{1,120}$/u.test(value);
const windowOk = pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)
  && pair[0] >= 0 && pair[0] < pair[1];

function record(dir, rel) {
  const file = 本地路径(dir, rel);
  const before = stat(file);
  if (!before) return null;
  if (!before.isFile() || before.nlink !== 1 || before.size > 32 * 1024 * 1024) throw Error('记录不可用');
  const data = 读JSON(file);
  const stable = () => {
    const after = stat(file);
    return after?.ino === before.ino && after.size === before.size && after.mtimeMs === before.mtimeMs;
  };
  if (!stable()) throw Error('记录在更新');
  return { data, time: before.mtime.toISOString(), stable };
}

// 只看既有索引与明确记录的路径。不探测、不打开媒体、不按同名文件认领。
function candidate(dir, rel, source, info) {
  const file = 本地路径(dir, rel);
  if (!/\.(?:mp4|mov|mkv|webm|m4v)$/iu.test(file)) return null;
  const s = stat(file);
  const state = !s ? 'missing' : !s.isFile() || !s.size || Date.now() - s.mtimeMs < 10000 ? 'unstable' : 'present';
  return {
    source, state, name: path.basename(file),
    duration: Number.isFinite(info.durationSec) ? info.durationSec : null,
    resolution: /^\d+x\d+$/u.test(info.resolution) ? info.resolution : null,
    digest: sha(info.downloadedSha256) ? info.downloadedSha256.slice(0, 12) : sha(info.sha256) ? info.sha256.slice(0,12) : null,
    ...(Array.isArray(info.selectedCuts) && sha(info.sha256) ? {
      selectedCuts: info.selectedCuts.filter(c => c?.sha256 === info.sha256 && windowOk(c.sourceFrames) && Number(c.fps)>0)
        .map(c=>({ episode:c.episode, id:c.id, sourceFrames:c.sourceFrames, fps:c.fps, excludedSec:c.excludedSec ?? [], disputed:c.disputed===true })),
    } : {}),
  };
}

function indexCandidates(ctx, ws) {
  const { dir, projectId, current, rows } = ctx;
  const index = (ws && record(ws, '可复用视频原片索引.json'))
    || record(dir, '生产过程/制作准备/可复用视频原片索引.json');
  if (!index) return { state: 'missing' };
  if (index.data.projectId !== projectId || !Array.isArray(index.data.items)) return { state: 'conflict' };
  const groups = new Map();
  for (const row of rows) {
    if (row.change === 'removed') continue;
    const key = extractCanonicalShotKey(row.seg);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let skipped = 0;
  for (const item of index.data.items) {
    if (!item?.key || !item.rel || parseEpisodeNumber(item.key) !== current.episode) continue;
    const key = extractCanonicalShotKey(item.key);
    const hits = groups.get(key);
    if (!hits || hits.length !== 1) continue;
    const parts = item.rel.split(/[\\/]/u);
    if (parts.some(p => /(?:ep\d+|第.+集)/iu.test(p) && (parseEpisodeNumber(p) ?? current.episode) !== current.episode)) continue;
    try {
      const itemInfo = candidate(dir, item.rel, 'index', item);
      if (itemInfo) hits[0].candidates.push(itemInfo);
    } catch { skipped++; }
  }
  return { state: 'found', time: index.time, skipped };
}

function externalState(entry) {
  if (isOiioiiRetiredStatus(entry.status)) return 'retired';
  if (['pending_reconcile', 'orphaned', 'unknown'].includes(entry.status) || entry.reconcileMode === 'pending_reconcile') return 'uncertain';
  if (isOiioiiActiveTaskStatus(entry.status)) return 'running';
  if (isOiioiiGeneratedEntry(entry)) return entry.downloadedLocalFile || entry.adoptedLocalFile || entry.localPath ? 'recorded' : 'generated';
  return entry.status === 'empty' ? 'empty' : 'uncertain';
}

function oiioii(ctx, ws) {
  const { current, episodeId, rows, versions } = ctx;
  if (!ws) return { state: 'unmounted' };
  const folder = 本地路径(ws, current.data.oiioii_dir || 'OiiOii_' + current.data.episode);
  const comp = record(folder, 'oiioii_composition.json');
  const result = record(folder, 'oiioii_drafts_result.json');
  if (!comp || !result) return { state: 'missing' };
  const { derivedFrom, mapping, workspaceId } = result.data;
  const version = versions.find(v => derivedFrom === episodeId + '@' + v);
  const { nodes } = comp.data;
  if (!version || !workspaceId || comp.data.derivedFrom !== derivedFrom ||
      !Array.isArray(mapping) || !Array.isArray(nodes) || !comp.stable() || !result.stable() ||
      [comp.data.workspaceId, current.data.workspaceId, current.data.oiioiiWorkspaceId].some(id => id && id !== workspaceId)) {
    return { state: 'conflict' };
  }
  const nodeMap = new Map(nodes.map(n => [n.client_id, n]));
  if (nodeMap.size !== nodes.length || new Set(mapping.map(m => m.client_id)).size !== mapping.length) return { state: 'conflict' };
  const same = version === current.version;
  for (const row of rows) {
    if (row.change === 'removed') continue;
    const entries = mapping.filter(m => m.seg === row.seg && parseEpisodeNumber(m.ep) === current.episode);
    if (!entries.length) continue;
    const states = [];
    for (const m of entries) {
      const node = nodeMap.get(m.client_id);
      const shot = current.shots.get(row.seg).raw;
      const refMismatch = same && Array.isArray(m.refSha256s) && !equal(m.refSha256s, (shot.refs || []).map(r => r.sha256 || null));
      if (!m.client_id || node?.type !== 'video' || (m.workspaceId && m.workspaceId !== workspaceId)
          || (node.title && node.title.split('｜')[0] !== row.seg) || (!m.oiioiiAssetId && m.status !== 'empty')
          || (refMismatch && !isOiioiiRetiredStatus(m.status))) {
        states.push('uncertain');
        continue;
      }
      const state = externalState(m);
      states.push(state);
      if (state !== 'recorded') continue;
      try {
        const item = candidate(ws, m.downloadedLocalFile || m.adoptedLocalFile || m.localPath, 'mapping', m);
        if (item) row.candidates.push(item);
      } catch { states.push('uncertain'); }
    }
    row.external = { version, same, states: [...new Set(states)] };
  }
  return { state: same ? 'found' : 'other', version, time: result.time };
}

function timeline(ctx) {
  const { dir, projectId, episodeId, current, previous, rows } = ctx;
  const beats = current.data.editorialHandoff?.beats || [];
  const oldBeats = previous?.data.editorialHandoff?.beats || [];
  for (const row of rows) {
    const related = beat => beat.shotIds?.includes(row.seg);
    const assigned = beats.filter(related);
    row.beats = assigned.map(b => b.beatId).filter(token);
    row.beatChanged = !!previous && !equal(assigned, oldBeats.filter(related));
  }
  const result = { state: 'missing', beatCount: beats.length, bindingCount: 0 };
  if (!beats.length) return { ...result, state: 'noHandoff' };
  const base = 本地路径(dir, '交付/OpenFilm工程');
  if (!stat(base)?.isDirectory()) return { ...result, state: 'unmounted' };
  const matches = [];
  let busy = false, conflict = false;
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || (parseEpisodeNumber(entry.name) ?? current.episode) !== current.episode) continue;
    const folder = 本地路径(base, entry.name);
    const locked = () => !!stat(本地路径(folder, '.openfilm-pipeline.write.lock'));
    if (locked()) { busy = true; continue; }
    const rec = record(folder, 'timeline.json');
    if (!rec) continue;
    if (locked() || !rec.stable()) { busy = true; continue; }
    const t = rec.data, id = t.editorialIdentity;
    if (id?.episodeAssetId !== episodeId || id.episodeVersion !== current.version) continue;
    if (id.projectId !== projectId || t.projectId !== projectId || id.episode !== current.episode ||
        t.episodeNumber !== current.episode || id.episodeManifestSha256 !== current.manifest ||
        !Number.isFinite(t.fps) || t.fps <= 0 || !Array.isArray(t.beatBindings)) { conflict = true; continue; }
    matches.push(rec);
  }
  if (busy || conflict || matches.length !== 1) {
    return { ...result, state: busy ? 'busy' : conflict ? 'conflict' : matches.length ? 'multiple' : 'missing' };
  }
  const { data, time } = matches[0];
  const byId = new Map(beats.map(b => [b.beatId, b]));
  if (byId.size !== beats.length) return { ...result, state: 'conflict' };
  const bound = new Set();
  let invalid = 0;
  for (const b of data.beatBindings) {
    const beat = byId.get(b.beatId);
    if (!beat || !token(b.beatId) || !token(b.clipId) || !beat.shotIds?.includes(b.adoptedShotId)
        || !['picture', 'sound', 'subtitle'].includes(b.channel) || !windowOk(b.frames) ||
        !b.frames.every(Number.isSafeInteger) || (b.channel !== 'subtitle' && !sha(b.sourceSha256))) {
      invalid++;
      continue;
    }
    bound.add(b.beatId);
    result.bindingCount++;
    for (const row of rows) {
      if (row.change === 'removed' || !row.beats.includes(b.beatId)) continue;
      row.windows.push({
        beat: b.beatId, channel: b.channel, clip: b.clipId, frames: b.frames,
        shared: beat.shotIds.length > 1, source: b.adoptedShotId,
        digest: sha(b.sourceSha256) ? b.sourceSha256.slice(0, 12) : null,
        sourceSeconds: windowOk(b.sourceWindowSec) ? b.sourceWindowSec : null,
      });
    }
  }
  return { ...result, state: invalid || bound.size < beats.length ? 'partial' : 'bound',
    boundBeats: bound.size, fps: data.fps, time, invalid };
}

export function 关联制作证据(ctx) {
  function optional(fn) {
    try { return fn(); } catch { return { state: 'unavailable' }; }
  }
  const folder = 本地路径(ctx.dir, '生产过程/制作准备/Toonflow工作区');
  const ws = stat(folder)?.isDirectory() ? folder : null;
  return {
    external: optional(() => oiioii(ctx, ws)),
    index: optional(() => indexCandidates(ctx, ws)),
    timeline: optional(() => timeline(ctx)),
  };
}
