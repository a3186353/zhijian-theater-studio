import { SHA, JSON字节, 本地路径, 文件摘要, 发布文件组, 文字, 读JSON } from './存储.mjs';
import { compareAssetIds } from './连戏与批处理门禁.mjs';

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
  const body = r.资产正文对象 ?? 读JSON(本地路径(ctx.dir, r.来源资产JSON路径));
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw Error('资产正文须为 JSON 对象。');
  if (body.project_id !== ctx.id || body.asset_id !== id || body.version !== version || body.type !== asset.类型)
    throw Error('资产正文身份与目标项目、类型或版本不一致。');
  if (!Array.isArray(body.refs) || !body.data || typeof body.data !== 'object' || Array.isArray(body.data))
    throw Error('正文需要 data 对象和 refs 数组。');
  if (asset.类型 === 'CH' && !接入原文 && (body.source_kind === '原文事实' || body.data.source_mapping))
    throw Error('原文事实须通过建立章节从正式原稿取得。');
  for (const ref of body.refs) {
    if (!ref || typeof ref !== 'object') throw Error('refs 项须为包含 asset_id 与 version 的对象。');
    if (ref.asset_id === id) throw Error('资产不可引用自身。');
    精确版本(ctx, ref.asset_id, ref.version);
  }
  const declared = new Set(body.refs.map(ref => ref.asset_id + '@' + ref.version));
  const nodes = [body.data];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node !== 'object') continue;
    if ('asset_id' in node && 'version' in node && !declared.has(node.asset_id + '@' + node.version))
      throw Error('data 中的精确资产版本必须在 refs 中声明。');
    for (const value of Object.values(node)) if (value && typeof value === 'object') nodes.push(value);
  }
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
  if (curVer !== null && r.版本号 !== curVer && compareSemverStrict(r.版本号, curVer) < 0) {
    const explicitRollbackOk = r.允许回退 === true && hasExplicitBase && expectedBase === curVer;
    if (!explicitRollbackOk) {
      throw Error(
        `禁止把当前采用版本拨回旧版（${r.资产编号}：当前采用 ${curVer}，拒绝回拨至 ${r.版本号}）。`,
      );
    }
  }

  for (const ref of version.body.refs) 当前引用(ctx, ref.asset_id, ref.version);
  ctx.db.prepare(`INSERT INTO 采用 VALUES(?,?,?,?) ON CONFLICT(资产编号) DO UPDATE SET
    版本号=excluded.版本号,依据=excluded.依据,时间UTC=excluded.时间UTC`)
    .run(r.资产编号, r.版本号, 依据, new Date().toISOString());
  return { 资产编号: r.资产编号, 版本号: r.版本号, 前一采用版本: curVer, 依据, 清单SHA256: version.清单SHA256 };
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
