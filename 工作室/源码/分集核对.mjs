import { isDeepStrictEqual as equal } from 'node:util';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { 精确版本 } from './资产.mjs';
import { 本地路径, 读取项目同步规则 } from './存储.mjs';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { shotSegment as segOf } from './镜号.mjs';
import { shotAssetInput,manifestPrompt,prepareEpisodeShotVideoTarget } from './分集派生与核验.mjs';
import { 关联制作证据 } from './分集核对证据.mjs';
import { episodeScope,episodeShotRows } from './分集批次.mjs';

const versionRe = /^\d+\.\d+\.\d+$/u;
const sha = value => /^[a-f0-9]{64}$/iu.test(value || '');
const changedKeys = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .filter(k => !equal(a[k], b[k]));
const infoKeys = new Set(['title', '标题', 'note', 'notes', 'sceneCode', 'description', 'track', '轨道']);
const refInput = ({ rel, ...rest }) => sha(rest.sha256) ? rest : { ...rest, rel };

// SQLite 的普通只读连接仍可能创建 -wal 和 -shm。此入口只读稳定的主库，
// 如有未合并事务则提示稍后再核对，不忽略日志、不请求检查点，也不持有工程锁。
function readSnapshot(root, id, read) {
  if (!/^[A-Z][A-Z0-9_-]{1,39}$/u.test(id)) throw Error('项目编号无效');
  const dir = 本地路径(root, '项目/' + id);
  const name = '项目数据库.sqlite';
  const stamp = () => {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const s = fs.lstatSync(本地路径(dir, name + suffix), { throwIfNoEntry: false });
      if (s && (!s.isFile() || s.nlink !== 1 || (['-journal', '-wal'].includes(suffix) && s.size))) {
        throw Error('项目库忙');
      }
    }
    const s = fs.statSync(本地路径(dir, name), { bigint: true });
    return [s.ino, s.size, s.mtimeNs].join('/');
  };
  const before = stamp();
  const db = new DatabaseSync(pathToFileURL(本地路径(dir, name)).href + '?immutable=1', { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY');
    const projects = db.prepare('SELECT 编号, UUID FROM 项目 LIMIT 2').all();
    if (projects.length !== 1 || projects[0].编号 !== id || !projects[0].UUID?.trim()) throw Error('项目身份不符');
    const result = read({ db, dir, id, uuid: projects[0].UUID });
    if (stamp() !== before) throw Error('项目库忙');
    return result;
  } finally { db.close(); }
}

function snapshot(ctx, id, version, type) {
  const snap = 精确版本(ctx, id, version);
  const b = snap.body;
  if (!snap.files['asset.json'] || b.project_id !== ctx.id || b.asset_id !== id ||
      b.version !== version || b.type !== type || !b.data) throw Error('快照身份冲突');
  return snap;
}

function loadEpisode(ctx, id, version) {
  const { body: { data, refs = [] }, 清单SHA256: manifest } = snapshot(ctx, id, version, 'EP');
  const episode = parseEpisodeNumber(data.epNum) ?? parseEpisodeNumber(data.episode ?? data.ep);
  const shots = new Map();
  const rows=episodeShotRows(data,refs);
  if (!episode || !rows.length) throw Error('缺少分集镜头');
  for (const {raw:item,ref} of rows) {
    const assetId = ref?.asset_id;
    let raw = item, assetVersion = version;
    if (assetId) {
      assetVersion = ref.version;
      const snap=snapshot(ctx, assetId, assetVersion, 'SHOT');
      const title=segOf(snap.body.data) || ctx.db.prepare('SELECT 标题 FROM 资产 WHERE 编号=?').get(assetId)?.标题;
      raw=shotAssetInput(ctx,snap,title);
      const owner = raw.episodeAssetId || raw.episodeId || raw.所属集;
      if (owner && (owner.assetId || owner.id || owner) !== id) throw Error('镜头归属冲突');
    }
    const seg = segOf(raw);
    if (typeof seg !== 'string' || !seg.trim() || shots.has(seg) ||
        [seg, raw.ep, data.episode].some(s => (parseEpisodeNumber(s) ?? episode) !== episode)) {
      throw Error('镜号缺失、重复或跨集');
    }
    shots.set(seg, { raw, assetId: assetId || id, assetVersion });
  }
  const scope = episodeScope(data, [...shots.keys()].map(seg => ({seg})),data.episode??data.ep??('EP'+String(episode).padStart(2,'0')));
  for (const [seg, item] of shots) {
    const source = scope.upstream.find(s => s.seg === seg);
    if (source) {
      item.role = '已回上游';
      item.take = source.file.sha256;
    } else if (scope.repair) item.role = '本批候选';
  }
  for (const [rows, role] of [[scope.completed,'已回片'],[scope.held,'独立留置'],[scope.waiting,'待实尾']]) {
    for (const row of rows) {
      const raw = role === '独立留置' ? row.shot : row;
      if (!raw?.seg || shots.has(raw.seg)) throw Error('分集镜号缺失或重复');
      shots.set(raw.seg,{raw,role,assetId:id,assetVersion:role === '独立留置'?row.version.split('@')[1]:version,
        take:row.file?.sha256 || row.source?.sha256});
    }
  }
  return { data, refs, episode, shots, scope, manifest, version };
}

function prepare(shot, policy) {
  try {
    const target = prepareEpisodeShotVideoTarget({
      ...shot, duration: Number(shot.duration ?? shot.时长 ?? shot.时长秒),
      prompt: manifestPrompt(shot), refs: shot.refs || [],
    }, policy);
    const { platform, model, resolution, reason } = target.videoRoute;
    return {
      route: { platform, model, resolution, reason },
      promptHash: platform === 'oiioii' ? target.oiioiiSha256 : target.toonflowSha256,
    };
  } catch { return { route: { platform: 'unknown', reason: '分流依据不完整' } }; }
}

function refChanges(oldRefs = [], refs = []) {
  const result = [];
  for (let i = 0; i < Math.max(oldRefs.length, refs.length); i++) {
    const a = oldRefs[i], b = refs[i];
    if (equal(a, b)) continue;
    const kind = !a ? '新增' : !b ? '移除' : equal(refInput(a), refInput(b)) ? '仅路径变化'
      : a.role !== b.role && sha(a.sha256) && a.sha256 === b.sha256 ? '职责变化' : '内容或顺序变化';
    const short = x => sha(x?.sha256) ? x.sha256.slice(0, 12) : null;
    result.push({ slot: i + 1, kind, from: short(a), to: short(b) });
  }
  return result;
}

function diffRow(seg, before, after, comparing, policy) {
  const { raw, assetId, assetVersion } = after || before;
  const { route, promptHash } = prepare(raw, policy);
  const previous = before?.raw;
  const fields = before && after ? changedKeys(previous, raw) : [];
  if (before && after && before.take !== after.take) fields.push('sourceTake');
  const slots = fields.includes('refs') ? refChanges(previous.refs, raw.refs) : [];
  const pathOnly = slots.length > 0 && slots.every(s => s.kind === '仅路径变化');
  const inputChanged = fields.some(k => !infoKeys.has(k) && !(k === 'refs' && pathOnly));
  const change = !comparing ? 'uncompared' : !after ? 'removed' : !before ? 'added'
    : inputChanged ? 'changed' : fields.length ? 'metadata' : 'same';
  const refs = raw.refs || [];
  return {
    seg, assetId, assetVersion, change, fields, pathOnly, slots, route,
    batchRole:after?.role, previousRole:before?.role,
    promptChanged: !!(before && after && promptHash && prepare(previous, policy).promptHash !== promptHash),
    refCount: refs.length, incompleteRefs: refs.filter(r => !r?.mediaType || !sha(r.sha256)).length,
    linkedFrom: [], beats: [], windows: [], candidates: [], external: null,
  };
}

// 仅追有明确来源的依赖，不把相邻镜号或共用场景当作接帧证据。
export function linkOutputs(rows, shots) {
  const downstream = new Map();
  for (const [seg, { raw }] of shots) {
    const parents = [raw.firstFrame, raw.lastFrame, ...(raw.refs || [])]
      .flatMap(r => [r?.sourceSeg, r?.sourceShotId, r?.fromSeg, r?.from]);
    for (const key of [...parents, raw.continueFrom, raw.previousShotId]) {
      if (!key || key === seg) continue;
      if (!downstream.has(key)) downstream.set(key, []);
      downstream.get(key).push(seg);
    }
  }
  const bySeg = new Map(rows.map(r => [r.seg, r]));
  for (const row of rows.filter(r => ['changed', 'added', 'removed'].includes(r.change))) {
    const seen = new Set([row.seg]);
    for (const key of seen) {
      for (const next of downstream.get(key) || []) {
        if (seen.has(next)) continue;
        seen.add(next);
        bySeg.get(next).linkedFrom.push(row.seg);
      }
    }
  }
}

export function 查询分集核对(root, { projectId, episodeId, target = '', base = '', expected = '' }) {
  if (!episodeId.startsWith(projectId + '-EP-') || !/^\d+$/u.test(episodeId.slice(projectId.length + 4))
      || [base, target, expected].some(v => v && !versionRe.test(v))) throw Error('分集或版本无效');
  const source = readSnapshot(root, projectId, ctx => {
    const { db, dir, uuid } = ctx;
    const adopted = db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(episodeId)?.版本号;
    if (!uuid || !adopted || (expected && adopted !== expected)) throw Error('采用版已变化');
    const versions = db.prepare('SELECT 版本号 FROM 版本 WHERE 资产编号=?').all(episodeId)
      .map(v => v.版本号).filter(v => versionRe.test(v)).sort((a,b) => b.localeCompare(a, 'en', { numeric: true }));
    const current = loadEpisode(ctx, episodeId, target || adopted);
    const previous = base ? loadEpisode(ctx, episodeId, base) : null;
    if (previous && current.episode !== previous.episode) throw Error('播出集号冲突');
    const single = db.prepare("SELECT count(*) AS n FROM 资产 WHERE 类型='EP'").get().n === 1;
    return { dir, uuid, adopted, current, previous, versions, single };
  });
  const { dir, uuid, adopted, current, previous, versions, single } = source;
  本地路径(dir, '配置/同步规则.json');
  const policy = 读取项目同步规则(dir, { strict: true });
  const keys = new Set([...current.shots.keys(), ...(previous?.shots.keys() || [])]);
  const rows = [...keys].map(seg => diffRow(seg, previous?.shots.get(seg), current.shots.get(seg), !!previous, policy));
  for (const row of rows) {
    row.bindingKey = row.assetId !== episodeId ? 'shot:' + row.assetId
      : 'shot:' + (single ? '' : episodeId + ':') + row.seg;
    row.pendingRetake = current.scope.repair ? current.scope.pending.includes(row.seg) :
      !!current.data.retakePlan?.pending?.includes(row.seg);
  }
  linkOutputs(rows, current.shots);
  const dataFields = previous ? changedKeys(previous.data, current.data).filter(k => k !== 'shots') : [];
  const handoffChanged = dataFields.includes('editorialHandoff');
  const orderChanged = !!previous && !equal(current.data.canonicalOrder || [...current.shots.keys()],
    previous.data.canonicalOrder || [...previous.shots.keys()]) &&
    rows.every(r => !['added','removed'].includes(r.change));
  const counts = {};
  for (const row of rows) counts[row.change] = (counts[row.change] || 0) + 1;
  const evidence = 关联制作证据({ dir, projectId, episodeId, current, previous, rows, versions });
  return {
    readOnly: true, projectId, projectUuid: uuid, episodeId, episode: current.episode, adopted, versions,
    historical: !!target, base, target: current.version, checkedAt: new Date().toISOString(),
    counts, rows, evidence, orderChanged, handoffChanged, dataFields,
    contextChanged: !!previous && !equal(previous.refs, current.refs),
    editorialOnly: handoffChanged && equal(previous.refs,current.refs) && dataFields.length === 1 && !orderChanged && counts.same === rows.length,
  };
}
