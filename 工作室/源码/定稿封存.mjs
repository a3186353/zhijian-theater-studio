import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { 文字, 本地路径, SHA, 文件摘要 } from './存储.mjs';
import { 登记, 保存, 采用版本, 精确版本 } from './资产.mjs';

// 每集只有一份初始封存清单。历史证据不随当前采用链、工程目录或同步规则变化。
const version = '1.0.0';
const roles = { 纯净母版: '纯净母版.mp4', 字幕版: '手机大字字幕版.mp4', ASS: '.ass', VTT: '.vtt' };
const title = n => '定稿封存 EP' + n;
function 集号(input) {
  const m = /^(?:EP0*(\d+)|第0*(\d+)集|0*(\d+))$/iu.exec(String(input));
  const n = Number(m?.[1] ?? m?.[2] ?? m?.[3]);
  if (!['string','number'].includes(typeof input) || !Number.isSafeInteger(n) || n < 1) throw Error('请指定正剧集号，如 EP11。');
  return n;
}
function 历史锚点(ctx, ref, n, initial) {
  const [id, v, ...more] = 文字(ref, '分集').split('@');
  if (!v || more.length) throw Error('分集须为精确的 EP 资产编号@版本。');
  const ep = 精确版本(ctx, id, v);
  const d = ep.body.data;
  const numbers = [d.epNum, d.episode].filter(x => x != null);
  if (ep.body.type !== 'EP' || !numbers.length || numbers.some(x => 集号(x) !== n)) throw Error('分集快照与集号不符。');
  if (initial && ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(id)?.版本号 !== v)
    throw Error('首次封存的分集与已采用版本不符。');
  const scripts = ep.body.refs.filter(r => r.asset_id.startsWith(ctx.id + '-SC-'));
  if (scripts.length !== 1) throw Error('分集快照须明确关联唯一剧本。');
  const sc = scripts[0];
  const script = 精确版本(ctx, sc.asset_id, sc.version);
  return { 分集: ref, 分集清单SHA256: ep.清单SHA256, 剧本: sc.asset_id + '@' + sc.version, 剧本清单SHA256: script.清单SHA256 };
}
function 核对实物(ctx, item, initial) {
  const n = 集号(item.集);
  const anchor = 历史锚点(ctx, item.分集, n, initial);
  const bytes = fs.readFileSync(本地路径(ctx.dir, item.签发单));
  if (SHA(bytes) !== item.签发单SHA256) throw Error('签发单摘要不符。');
  const s = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
  if (集号(s.episode) !== n || (s.project_id ?? s.projectId ?? ctx.id) !== ctx.id ||
      !Number.isFinite(Date.parse(文字(s.signedAt, '签发时间'))) || !Array.isArray(s.files) || s.files.length !== 2)
    throw Error('签发单项目、集号、时间或双母版清单不符。');
  文字(s.signedBy, '签发人');
  if (!Number.isFinite(s.durationSec) || s.durationSec <= 0) throw Error('签发单缺少有效时长。');
  const clean = s.files.find(f => f.file.endsWith('_纯净母版.mp4'));
  const sub = s.files.find(f => f.file.endsWith('_手机大字字幕版.mp4'));
  if (!clean || !sub || clean.sha256 === sub.sha256 ||
      clean.file.replace(/纯净母版\.mp4$/u, '手机大字字幕版.mp4') !== sub.file)
    throw Error('签发单须列出同版且内容不同的纯净母版和手机大字字幕版。');
  const byRole = { 纯净母版: clean, 字幕版: sub };
  const files = [];
  for (const [role, suffix] of Object.entries(roles)) {
    const rel = 文字(item[role], role);
    if (!rel.startsWith('交付/定稿成片/') || !rel.endsWith(suffix)) throw Error(role + '的定稿归档路径或类型不符。');
    const label = rel.split('/').at(-1).match(/第\d+集|EP\d+/iu);
    if (label && 集号(label[0]) !== n) throw Error(role + '归档文件的集号不符。');
    const { sha256, size } = 文件摘要(本地路径(ctx.dir, rel));
    const signed = byRole[role];
    if (!size || (signed && sha256 !== signed.sha256)) throw Error(role + '为空或与签发单不符。');
    // 外挂字幕不在旧签发单内。第一次从同批导出核对，之后只验冻结清单。
    if (initial) {
      // 渲染器只为竖屏 MP4 添加画幅标签，字幕名沿用编译器的前缀。
      const source = signed?.file ?? clean.file.replace(/_9x16竖屏_1080p_纯净母版\.mp4$/u, '_1080p_纯净母版.mp4')
        .replace(/纯净母版\.mp4$/u, '手机字幕' + suffix);
      if (文件摘要(本地路径(ctx.dir, source)).sha256 !== sha256) throw Error(role + '与同批导出不符。');
    }
    files.push({ role, path: rel, size, sha256 });
  }
  return { anchor, files, version: 文字(s.version, '成片版本'), durationSec: s.durationSec };
}
function 查登记(ctx, n) {
  const rows = ctx.db.prepare("SELECT 编号 FROM 资产 WHERE 类型='REPORT' AND 标题=?").all(title(n));
  if (rows.length > 1) throw Error('同集封存记录重复，请核对原始登记。');
  return rows[0]?.编号;
}
function 复验(ctx, n, id, request) {
  if (!id) throw Error('未登记封存。');
  const snap = 精确版本(ctx, id, version);
  const a = snap.body.data.archive;
  if (a?.schema !== 1 || a.episode !== n || 集号(a.item.集) !== n ||
      !a.item.签发单SHA256 || snap.files['签发单.json']?.sha256 !== a.item.签发单SHA256)
    throw Error('封存记录或冻结签发单不符。');
  if (request && !isDeepStrictEqual(request, a.item)) throw Error('已封存，禁止替换历史清单。');
  const evidence = 核对实物(ctx, a.item, false);
  for (const [i, file] of evidence.files.entries()) {
    if (!isDeepStrictEqual(file, a.evidence.files[i])) throw Error(file.role + '与封存清单不符：' + file.path);
  }
  if (!isDeepStrictEqual(evidence, a.evidence)) throw Error('成片版本或分集、剧本摘要已变化。');
  return { 集: n, 结论: '已定稿封存', 资产编号: id, 版本号: version, 清单SHA256: snap.清单SHA256, ...evidence };
}

export function 封存核验(ctx, r = {}) {
  const episodes = r.集 !== undefined ? [集号(r.集)] :
    ctx.db.prepare("SELECT DISTINCT 标题 FROM 资产 WHERE 类型='REPORT' AND 标题 LIKE '定稿封存 EP%'").all()
      .map(row => 集号(row.标题.slice('定稿封存 '.length))).sort((a,b) => a-b);
  if (!episodes.length) throw Error('本项目尚无定稿封存记录。');
  const items = episodes.map(n => {
    try { return 复验(ctx, n, 查登记(ctx, n)); }
    catch (err) { return { 集: n, 结论: '封存核验异常', 错误: err.message }; }
  });
  return { 状态: items.some(x => x.错误) ? 'blocked' : 'archive_verified', 授权发布: false, 条目: items };
}

export function 定稿封存(ctx, r) {
  const basis = 文字(r.依据, '主创定稿封存依据');
  if (r.演练 !== undefined && typeof r.演练 !== 'boolean') throw Error('演练须为布尔值。');
  if (!Array.isArray(r.条目) || !r.条目.length) throw Error('请通过 --请求 提交待封存条目。');
  const seen = new Set();
  const items = r.条目.map(item => {
    const n = 集号(item.集);
    if (seen.has(n)) throw Error('请求内集号重复。');
    seen.add(n);
    const existing = 查登记(ctx, n);
    if (existing) return { ...复验(ctx, n, existing, item), 复用: true };
    const evidence = 核对实物(ctx, item, true);
    if (r.演练) return { 集: n, 结论: '可封存', ...evidence };
    const { 资产编号: id } = 登记(ctx, { 类型: 'REPORT', 标题: title(n) });
    const target = { 资产编号: id, 版本号: version };
    // 只登记封存证据，不生成 data.release 或指向当前生产依赖链的 refs。
    const archive = { schema: 1, episode: n, basis, recordedAt: new Date().toISOString(), item, evidence };
    保存(ctx, { ...target, 资产正文对象: {
      project_id: ctx.id, asset_id: id, type: 'REPORT', version, refs: [], data: { archive },
    }, 文件: [{ 相对路径: '签发单.json', 来源相对路径: item.签发单 }] });
    采用版本(ctx, { ...target, 依据: basis });
    return 复验(ctx, n, id, item);
  });
  return { 状态: r.演练 ? 'dry_run' : 'archived', 授权发布: false, 条目: items };
}
