import fs from 'node:fs';
import path from 'node:path';
import { SHA, JSON字节, 本地路径, 文件摘要, 发布文件组, 文字, 读JSON } from './存储.mjs';
import { compareAssetIds } from './连戏与批处理门禁.mjs';
import { assertReferenceInputLabels, hasNumberedInputLabel, referenceMediaType } from './参考图用途.mjs';

function 查找项目媒体工作区(projectDir) {
  const prepDir = path.join(projectDir, '生产过程', '制作准备');
  const roots = [];
  if (fs.existsSync(prepDir)) {
    const ARCHIVE_DIR_RE = /归档|历史|备份|淘汰|废弃|(?:^|[\s._-])(?:bak|backup|old|archive)(?:$|[\s._-])/iu;
    const matched = fs.readdirSync(prepDir, { withFileTypes: true })
      .filter(ent => ent.isDirectory() && /toonflow/iu.test(ent.name) && !ARCHIVE_DIR_RE.test(ent.name))
      .sort((a, b) => (/^Toonflow工作区$/iu.test(b.name) ? 1 : 0) - (/^Toonflow工作区$/iu.test(a.name) ? 1 : 0));
    for (const ent of matched) {
      roots.push(path.join(prepDir, ent.name));
    }
  }
  roots.push(projectDir);
  return roots;
}

function 解析冻结媒体哈希(ctx, ref) {
  if (!ref?.asset_id || !ref?.version) return null;
  const snap = 精确版本(ctx, ref.asset_id, ref.version);
  const fileEntries = Object.entries(snap.files || {}).filter(([k]) => k !== 'asset.json');
  if (!fileEntries.length) {
    const metaSha = String(snap.body?.data?.sha256 || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/u.test(metaSha) ? metaSha : null;
  }
  const wantRaw = String(ref.file ?? ref.rel ?? ref.path ?? '').replace(/\\/g, '/').replace(/^(?:\.\/)+/u, '').trim();
  if (!wantRaw) return fileEntries.length === 1 ? fileEntries[0][1]?.sha256 || null : null;
  const wantBase = path.posix.basename(wantRaw);
  const exact = fileEntries.find(([k]) => k.replace(/\\/g, '/') === wantRaw);
  if (exact) return exact[1]?.sha256 || null;
  const byBase = fileEntries.filter(([k]) => path.posix.basename(k.replace(/\\/g, '/')) === wantBase);
  return byBase.length === 1 ? byBase[0][1]?.sha256 || null : null;
}

export function resolveShotAssetMediaRefs(ctx, sSnap, sData) {
  // 内嵌与顶层的显式媒体槽按同一规则处理。未能解释的媒体留在原位，不能让后面的图音前移。
  const rawRefs = Array.isArray(sData?.refs) ? sData.refs : Array.isArray(sSnap?.body?.refs) ? sSnap.body.refs : [];
  const numbered = rawRefs.some(hasNumberedInputLabel);
  const out = [];
  for (const x of rawRefs) {
    if (!x || typeof x !== 'object') continue;
    if (numbered && String(x.mediaType || '').trim().toLowerCase() === 'text') {
      const owner = sData?.seg || sData?.镜号 || '镜头';
      referenceMediaType(x.mediaType, String(x.rel ?? x.file ?? x.path ?? '').trim(), owner);
      if (hasNumberedInputLabel(x)) throw Error(owner + ' 文字依据不能使用媒体输入标签 ' + x.输入标签);
      continue;
    }
    if (x.file || x.rel || x.path || (x.from && !x.asset_id)) {
      out.push(x);
      continue;
    }
    const asset = x.asset_id ?? x.assetId;
    if (x.mediaType==='text' || !(x.输入标签 || x.mediaType || /-MEDIA-/iu.test(String(asset || '')))) continue;
    if (asset && x.version && ctx?.db) {
      try {
        const snap = 精确版本(ctx,asset,x.version);
        const meta = snap.body?.data || {};
        const files = Object.entries(snap.files || {}).filter(([key]) => key !== 'asset.json');
        const path = meta.rel || meta.file || meta.path;
        const matches = x.sha256 ? files.filter(([,f])=>f.sha256===x.sha256)
          : files.length===1 ? files : files.filter(([name])=>name===path);
        if (matches.length===1) {
          const [[file,entry]]=matches;
          out.push({...x,file,mediaType:x.mediaType || meta.media_type || meta.mediaType,
            sha256:entry.sha256 || x.sha256 || meta.sha256 || null});
          continue;
        }
      } catch { /* 缺档与多解都留空槽。 */ }
    }
    out.push({...x,mediaType:x.mediaType||'image',sha256:null,role:x.role||x.输入标签});
  }
  return out;
}

function 核对镜头输入标签(ctx, body) {
  const check = (shot, fallback) => {
    const refs = Array.isArray(shot?.refs) ? shot.refs : fallback;
    if (!refs?.some(hasNumberedInputLabel)) return;
    const owner = body.asset_id + ' :: ' + (shot.seg || shot.镜号 || shot.段号 || '镜头');
    assertReferenceInputLabels(resolveShotAssetMediaRefs(ctx, null, { refs, seg: owner }), owner);
  };
  if (body.type === 'SHOT') {
    // data.refs 显式给出时（含空数组），顶层 refs 仅作版本依赖。
    check(body.data, body.refs);
  } else {
    for (const rows of [body.data.shots, body.data.serialTailShots, body.data.deferredShots]) {
      if (Array.isArray(rows)) for (const shot of rows) check(shot);
    }
    if (Array.isArray(body.data.separateBatches)) for (const item of body.data.separateBatches) check(item?.shot);
  }
}

function 锁定镜头参考字节哈希(ctx, body) {
  if (body.type !== 'EP' && body.type !== 'SHOT' && body.type !== 'MEDIA') return body;
  const cloned = structuredClone(body);
  const roots = 查找项目媒体工作区(ctx.dir);
  const resolveDiskSha = (relRaw) => {
    const normRel = String(relRaw || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/u, '').trim();
    if (!normRel) return null;
    for (const baseRoot of roots) {
      try {
        const cand = 本地路径(baseRoot, normRel);
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return 文件摘要(cand).sha256;
        }
      } catch { /* ignore invalid relative for this root */ }
    }
    return null;
  };
  if (cloned.type === 'MEDIA') {
    const mediaRel = String(cloned.data?.rel ?? cloned.data?.file ?? cloned.data?.path ?? '').trim();
    if (mediaRel && (path.isAbsolute(mediaRel) || /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(mediaRel))) {
      throw Error(`${cloned.asset_id} 媒体路径禁止使用绝对路径或越界相对路径：${mediaRel}`);
    }
    if (mediaRel && !cloned.data?.sha256) {
      const sha = resolveDiskSha(mediaRel);
      if (sha) {
        cloned.data = { ...(cloned.data || {}), sha256: sha };
      }
    }
    return cloned;
  }
  const lockRefList = (refs, ownerLabel) => {
    if (!Array.isArray(refs)) return;
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') continue;
      const relRaw = String(ref.rel ?? ref.file ?? ref.path ?? '').trim();
      if (relRaw && (path.isAbsolute(relRaw) || /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(relRaw))) {
        throw Error(`${ownerLabel} 参考素材路径禁止使用绝对路径或越界相对路径：${relRaw}`);
      }
      let diskSha = resolveDiskSha(relRaw);
      const frozenSha = 解析冻结媒体哈希(ctx, ref);
      if (!diskSha && !relRaw && ref.asset_id && ref.version) {
        try {
          const mSnap = 精确版本(ctx, ref.asset_id, ref.version);
          const mRel = String(mSnap.body?.data?.rel ?? mSnap.body?.data?.file ?? mSnap.body?.data?.path ?? '').trim();
          if (mRel) diskSha = resolveDiskSha(mRel);
        } catch { /* ignore */ }
      }
      if (ref.sha256) {
        const normSha = String(ref.sha256).trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/u.test(normSha)) {
          throw Error(`${ownerLabel} 参考素材 ${relRaw || ref.asset_id || ''} 的 sha256 格式无效（须为 64 位十六进制）`);
        }
        if (frozenSha && frozenSha !== normSha) {
          throw Error(`${ownerLabel} 参考素材 ${relRaw || ref.asset_id} 的 sha256 与冻结版本 ${ref.asset_id}@${ref.version} 不一致`);
        }
        if (diskSha && diskSha !== normSha) {
          throw Error(`${ownerLabel} 参考素材 ${relRaw} 磁盘当前字节 (${diskSha.slice(0, 12)}) 与声明 sha256 (${normSha.slice(0, 12)}) 不一致`);
        }
        ref.sha256 = normSha;
      } else if (frozenSha) {
        ref.sha256 = frozenSha;
      } else if (diskSha) {
        ref.sha256 = diskSha;
      }
    }
  };
  if (Array.isArray(cloned.data?.shots)) {
    for (const sh of cloned.data.shots) {
      lockRefList(sh?.refs, `${cloned.asset_id} :: ${sh?.seg || sh?.镜号 || '镜头'}`);
    }
  }
  if (Array.isArray(cloned.data?.refs)) {
    lockRefList(cloned.data.refs, cloned.asset_id);
  }
  if (cloned.type === 'SHOT' && Array.isArray(cloned.refs)) {
    const mediaTopRefs = cloned.refs.filter(
      r => r && typeof r === 'object' && (r.rel || r.file || r.path || r.输入标签 || r.mediaType || /-MEDIA-/iu.test(String(r.asset_id || ''))),
    );
    lockRefList(mediaTopRefs, cloned.asset_id);
  }
  核对镜头输入标签(ctx, cloned);
  return cloned;
}

const types = new Set(['CH','CHAR','EP','LOC','MEDIA','PLOT','PROMPT','PROP','REPORT','SC','SHOT','STATE','WORLD']);
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
export function 登记(ctx, r) {
  if (!types.has(r.类型)) throw Error('未知资产类型。');
  文字(r.标题, '资产标题');
  const existingIds = ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 类型=?').all(r.类型);
  let maxNum = 0;
  const prefix = `${ctx.id}-${r.类型}-`;
  for (const row of existingIds) {
    const s = String(row.编号 || '');
    if (s.startsWith(prefix)) {
      const n = Number(s.slice(prefix.length));
      if (Number.isInteger(n) && n > maxNum) maxNum = n;
    }
  }
  const id = prefix + String(maxNum + 1).padStart(3, '0');
  ctx.db.prepare('INSERT INTO 资产 VALUES(?,?,?)').run(id, r.类型, r.标题);
  return { 资产编号: id, 类型: r.类型, 标题: r.标题 };
}
function 取资产(ctx, id, version) {
  if (typeof id !== 'string' || !id.startsWith(ctx.id + '-') || typeof version !== 'string' || !semver.test(version))
    throw Error('请指定本项目资产和三段版本号。');
  const asset = ctx.db.prepare('SELECT * FROM 资产 WHERE 编号=?').get(id);
  if (!asset) throw Error('尚未登记此资产：' + id);
  return asset;
}
export function 精确版本(ctx, id, version) {
  取资产(ctx, id, version);
  const row = ctx.db.prepare('SELECT 清单 FROM 版本 WHERE 资产编号=? AND 版本号=?').get(id, version);
  if (!row) throw Error('版本不存在：' + id + '@' + version);
  const dir = 本地路径(ctx.dir, '冻结快照/' + id + '/' + version + '/' + SHA(row.清单));
  const files = JSON.parse(row.清单);
  for (const [p, expected] of Object.entries(files)) {
    if (文件摘要(本地路径(dir, p)).sha256 !== expected.sha256) throw Error('版本文件校验失败：' + p);
  }
  return { dir, files, 清单SHA256: SHA(row.清单), body: 读JSON(本地路径(dir, 'asset.json')) };
}
export function 保存(ctx, r, { 接入原文 = false } = {}) {
  const { 资产编号: id, 版本号: version } = r;
  const asset = 取资产(ctx, id, version);
  if (asset.类型 === 'CH' && !接入原文) {
    const bound = ctx.db.prepare('SELECT 1 FROM 选章 WHERE 资产编号=?').get(id);
    if (bound) throw Error('原文章节已绑定原稿；改编请另存派生资产。');
  }
  if ((r.资产正文对象 !== undefined) === (r.来源资产JSON路径 !== undefined))
    throw Error('请指定资产正文对象或项目内来源资产JSON路径。');
  const rawBody = r.资产正文对象 ?? 读JSON(本地路径(ctx.dir, r.来源资产JSON路径));
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody))
    throw Error('资产正文须为 JSON 对象。');
  if (rawBody.project_id !== ctx.id || rawBody.asset_id !== id || rawBody.version !== version || rawBody.type !== asset.类型)
    throw Error('资产正文身份与目标项目、类型或版本不一致。');
  if (!Array.isArray(rawBody.refs) || !rawBody.data || typeof rawBody.data !== 'object' || Array.isArray(rawBody.data))
    throw Error('正文需要 data 对象和 refs 数组。');
  if (asset.类型 === 'CH' && !接入原文 && (rawBody.source_kind === '原文事实' || rawBody.data.source_mapping))
    throw Error('原文事实须通过建立章节从正式原稿取得。');
  for (const ref of rawBody.refs) {
    if (!ref || typeof ref !== 'object') throw Error('refs 项须为包含 asset_id 与 version 的对象。');
    if (ref.asset_id === id) throw Error('资产不可引用自身。');
    精确版本(ctx, ref.asset_id, ref.version);
  }
  const declared = new Set(rawBody.refs.map(ref => ref.asset_id + '@' + ref.version));
  const nodes = [rawBody.data];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node !== 'object') continue;
    if ('asset_id' in node && node.asset_id !== null && node.asset_id !== undefined) {
      if (typeof node.asset_id !== 'string' || typeof node.version !== 'string' || !declared.has(node.asset_id + '@' + node.version)) {
        throw Error('data 中的精确资产版本必须在 refs 中声明。');
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') nodes.push(value);
  }
  const body = 锁定镜头参考字节哈希(ctx, rawBody);
  const entries = [{ 名称: 'asset.json', 内容: JSON字节(body) }];
  for (const file of r.文件 ?? []) entries.push({ 名称: file.相对路径, 来源: 本地路径(ctx.dir, file.来源相对路径) });
  if (body.data.files !== undefined) {
    const normSlash = s => String(s ?? '').replaceAll('\\', '/');
    if (!Array.isArray(body.data.files) || body.data.files.some(x => !x || typeof x !== 'object' || !entries.slice(1).some(e => normSlash(e.名称) === normSlash(x.path))))
      throw Error('正文 data.files 声明了未提供的附件。');
  }
  const relative = '冻结快照/' + id + '/' + version;
  const old = ctx.db.prepare('SELECT 清单 FROM 版本 WHERE 资产编号=? AND 版本号=?').get(id, version);
  // 即使在文件发布后、SQLite 提交前中断，不同内容也不会占用同一版本的实体位置。
  const files = 发布文件组(ctx.dir, relative, entries, {
    按清单存放: true, 已登记清单: old?.清单, 本次新目录: ctx.本次新目录
  });
  const manifest = JSON.stringify(files);
  if (!old) ctx.db.prepare('INSERT INTO 版本 VALUES (?,?,?)').run(id, version, manifest);
  return { 资产编号: id, 版本号: version, 清单SHA256: SHA(manifest), 相对路径: relative + '/' + SHA(manifest) + '/asset.json' };
}
export function 当前引用(ctx, id, version, seen = new Map()) {
  const key = id + '@' + version;
  if (seen.has(key)) return seen.get(key);
  if (!ctx.db.prepare('SELECT 1 FROM 采用 WHERE 资产编号=? AND 版本号=?').get(id, version))
    throw Error('所选版本不是当前采用：' + key);
  const snapshot = 精确版本(ctx, id, version);
  seen.set(key, snapshot);
  for (const ref of snapshot.body.refs) 当前引用(ctx, ref.asset_id, ref.version, seen);
  return snapshot;
}
function compareSemverStrict(a, b) {
  const pa = String(a ?? '').split('.').map(Number);
  const pb = String(b ?? '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const da = Number.isFinite(pa[i]) ? pa[i] : 0;
    const db = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

export function 采用版本(ctx, r) {
  const 依据 = 文字(r.依据, '采用依据');
  const version = 精确版本(ctx, r.资产编号, r.版本号);
  const curRow = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(r.资产编号);
  const curVer = curRow?.版本号 ?? null;
  const hasExplicitBase = Object.hasOwn(r, '基于版本') || Object.hasOwn(r, '原版本') || Object.hasOwn(r, 'expectedVersion');
  const rawBase = r.基于版本 ?? r.原版本 ?? r.expectedVersion;
  const expectedBase = (rawBase === '' || rawBase === 'none' || rawBase === undefined || rawBase === null)
    ? null
    : String(rawBase).trim();

  if (curVer !== null && r.版本号 !== curVer && !hasExplicitBase) {
    throw Error(
      `采用版本缺少基线校验（${r.资产编号}）：当前已采用版本为 ${curVer}，推进至 ${r.版本号} 时必须在同一事务显式提供 基于版本="${curVer}"。`,
    );
  }
  if (hasExplicitBase && expectedBase !== curVer) {
    throw Error(
      `采用版本并发/过期冲突（${r.资产编号}）：当前采用版本为 ${curVer ?? '未采用'}，请求所基于的旧版本为 ${expectedBase ?? '未采用'}。`,
    );
  }
  let isRollback = false;
  if (curVer !== null && r.版本号 !== curVer && compareSemverStrict(r.版本号, curVer) < 0) {
    const explicitRollbackOk = r.允许回退 === true && hasExplicitBase && expectedBase === curVer;
    if (!explicitRollbackOk) {
      throw Error(
        `禁止把当前采用版本拨回旧版（${r.资产编号}：当前采用 ${curVer}，拒绝回拨至 ${r.版本号}）。`,
      );
    }
    isRollback = true;
  }

  for (const ref of version.body.refs) {
    if (isRollback) {
      const refAdopted = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(ref.asset_id);
      if (!refAdopted || compareSemverStrict(ref.version, refAdopted.版本号) > 0) {
        throw Error('所选回退版本的依赖资产尚未采用或高于当前采用基线：' + ref.asset_id + '@' + ref.version);
      }
      精确版本(ctx, ref.asset_id, ref.version);
    } else {
      当前引用(ctx, ref.asset_id, ref.version);
    }
  }
  const storedReason = isRollback && !依据.includes('[应急回退:')
    ? `[应急回退:${curVer}->${r.版本号}] ${依据}`
    : 依据;
  ctx.db.prepare(`INSERT INTO 采用 VALUES(?,?,?,?) ON CONFLICT(资产编号) DO UPDATE SET
    版本号=excluded.版本号,依据=excluded.依据,时间UTC=excluded.时间UTC`)
    .run(r.资产编号, r.版本号, storedReason, new Date().toISOString());
  return {
    资产编号: r.资产编号,
    版本号: r.版本号,
    前一采用版本: curVer,
    依据: storedReason,
    ...(isRollback ? { 应急回退: true } : {}),
    清单SHA256: version.清单SHA256,
  };
}
export function 项目状态(ctx, asset) {
  if (asset && !ctx.db.prepare('SELECT 1 FROM 资产 WHERE 编号=?').get(asset)) throw Error('未找到所选资产。');
  const query = `SELECT 资产.编号 AS 资产编号,资产.类型,资产.标题,采用.版本号 AS 当前采用版本,采用.依据
    FROM 资产 LEFT JOIN 采用 ON 资产.编号=采用.资产编号`;
  const assets = asset
    ? ctx.db.prepare(query + ' WHERE 资产.编号=?').all(asset)
    : ctx.db.prepare(query).all().sort((a, b) => compareAssetIds(a.资产编号, b.资产编号));
  return { 项目编号: ctx.id, 名称: ctx.name, 资产: assets, ...(asset ? { 版本: ctx.db.prepare(
    'SELECT 版本号 FROM 版本 WHERE 资产编号=? ORDER BY rowid').all(asset).map(x => x.版本号) } : {}) };
}
