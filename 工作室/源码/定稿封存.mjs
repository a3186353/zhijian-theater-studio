import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { 文字, 本地路径, SHA, 文件摘要 } from './存储.mjs';
import { 登记, 保存, 采用版本, 精确版本 } from './资产.mjs';

// 每集只有一份初始封存清单。历史证据不随当前采用链、工程目录或同步规则变化。
const version = '1.0.0';
import {readAdoptedEditorialHandoff} from './后期/采用版剪辑交接.mjs';
import {sameEditorialIdentity} from './后期/剪辑交接.mjs';
import { releaseEpisode as 集号, archiveRoles as roles, archiveDelivery, verifyDelivery,signedFilesOf,wrongProject } from './后期/交付清单.mjs';
const title = n => '定稿封存 EP' + n;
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
  if (集号(s.episode) !== n || wrongProject(s,ctx.id) ||
      !Number.isFinite(Date.parse(文字(s.signedAt, '签发时间'))) || !Array.isArray(s.files) || s.files.length !== 2)
    throw Error('签发单项目、集号、时间或双母版清单不符。');
  文字(s.signedBy, '签发人');
  if (!Number.isFinite(s.durationSec) || s.durationSec <= 0) throw Error('签发单缺少有效时长。');
  s.files=signedFilesOf(s.files);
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
  const delivery = archiveDelivery(files);
  if (s.delivery) {
    const signed = [...(s.delivery.internalOnly ?? []), ...(s.delivery.external ?? [])];
    const hashes = list => list.map(f => [f.role, f.sha256]);
    if (s.delivery.authorized !== false || signed.length !== 4 ||
        !isDeepStrictEqual(hashes(s.delivery.internalOnly), hashes(delivery.internalOnly)) ||
        !isDeepStrictEqual(hashes(s.delivery.external), hashes(delivery.external))) throw Error('签发单交付范围或字幕摘要与实物不符。');
  }
  return { anchor, files, version: 文字(s.version, '成片版本'), durationSec: s.durationSec };
}
// 新片沿用发布核验返回的 release，不要求主创重抄双片、字幕、终审和渲染批号。
// 历史封存照旧复验，不去打开可能已经换版的工作工程。
function 首次签发批次(ctx,item,evidence) {
  const read = rel => fs.readFileSync(本地路径(ctx.dir,rel));
  const json = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u,''));
  const doc=json(read(item.签发单));
  doc.files=signedFilesOf(doc.files);
  const out=path.posix.dirname(doc.files[0].file.replaceAll('\\','/'));
  const rel=out+'/render_provenance.json';
  let published;
  if (fs.existsSync(本地路径(ctx.dir,rel))) published=read(rel);
  const prov=published && json(published);
  const legacy=item.历史补登===true;
  const project=path.posix.dirname(out);
  if (path.posix.basename(out)!=='exports' || prov?.schemaVersion!==(legacy?2:3) || prov.tier!=='master' ||
      !/^[a-f0-9]{24}$/u.test(prov.batchKey) || (legacy && (doc.delivery || prov.delivery))) {
    throw Error(legacy?'历史补登须有原 v2 正式双片、字幕及同批终审凭证，不可用于新片。':'新片首次封存须有同批发布核验和渲染凭证。');
  }
  const identity=readAdoptedEditorialHandoff(ctx,item.分集.split('@')[0],item.集).adopted;
  const handoff=prov.editorialHandoff;
  if (!identity?.script || identity.episode!==集号(item.集) || identity.episodeAssetId+'@'+identity.episodeVersion!==item.分集 ||
      identity.script.assetId+'@'+identity.script.version!==evidence.anchor.剧本 ||
      !sameEditorialIdentity(handoff?.adopted,identity) || handoff?.status!=='passed' ||
      !/^[a-f0-9]{64}$/u.test(handoff?.digest)) throw Error('渲染凭证与分集或剧本的当前采用版本不符。');
  const delivery=verifyDelivery(prov.outputs,...(legacy?[]:[prov.delivery]),...(doc.delivery===undefined?[]:[doc.delivery]));
  const byRole=new Map(evidence.files.map(f=>[f.role,f.sha256]));
  for (const f of [...delivery.internalOnly,...delivery.external]) {
    if (f.sha256!==byRole.get(f.role) || 文件摘要(本地路径(ctx.dir,project+'/'+f.file)).sha256!==f.sha256 ||
        (['纯净母版','字幕版'].includes(f.role) && !doc.files.some(x=>x.file===project+'/'+f.file && x.sha256===f.sha256))) {
      throw Error('签发实物与归档来源不符 '+f.role);
    }
  }
  const review=read(out+'/final_review.json');
  const receipt=json(review);
  if (SHA(review)!==prov.finalReview?.receiptSha256 || (!(legacy && receipt.batchKey===undefined) && receipt.batchKey!==prov.batchKey) ||
      receipt.verdict!=='PASS' || receipt.handoffSha256!==handoff.digest || !receipt.reviewedBy?.trim() ||
      receipt.reviewedBy.trim()===doc.signedBy.trim()) throw Error('首次封存缺同批独立终审。');
  const batch={工程:project,批次:prov.batchKey,终审摘要:SHA(review),渲染凭证摘要:SHA(published),...delivery};
  if (legacy) {
    const technical=read(out+'/technical.json'), tech=json(technical);
    const outputs=prov.outputs;
    if (outputs.technicalReceipt?.file!=='exports/technical.json' || SHA(technical)!==outputs.technicalReceipt?.sha256 ||
        tech.status!=='passed' || tech.batchKey!==prov.batchKey || tech.editorialHandoff?.digest!==handoff.digest ||
        ['cleanMaster','subMaster'].some(k=>tech.outputs?.[k]?.sha256!==outputs[k].sha256 || receipt.masters?.[k]?.sha256!==outputs[k].sha256) ||
        ['ass','vtt'].some(k=>tech.subtitles?.[k]?.sha256!==outputs.subtitles[k].sha256)) {
      throw Error('历史补登缺同批技术凭证或实物不符。');
    }
    return batch;
  }
  const refs=ctx.db.prepare("SELECT 资产编号,版本号 FROM 采用 JOIN 资产 ON 编号=资产编号 WHERE 类型='REPORT'").all();
  for (const ref of refs) {
    const {body}=精确版本(ctx,ref.资产编号,ref.版本号);
    const r=body.data?.release;
    if (r?.status!=='signed_for_release' || r.signoff!==item.签发单 || r.signoffSha256!==item.签发单SHA256 ||
        !body.refs.some(x=>x.asset_id+'@'+x.version===item.分集)) continue;
    if (集号(r.episode)===集号(item.集) && r.durationSec===doc.durationSec && r.version===doc.version &&
        isDeepStrictEqual(signedFilesOf(r.files),doc.files) && isDeepStrictEqual(r.batches,[batch])) return batch;
  }
  throw Error('未找到本集采用签发 REPORT，须沿用发布核验返回的签发回执.release。');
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
  if (a.delivery && !isDeepStrictEqual(a.delivery, archiveDelivery(evidence.files))) throw Error("封存交付范围不符。");
  return { 交付清单: archiveDelivery(evidence.files), 集: n, 结论: '已定稿封存', 资产编号: id, 版本号: version, 清单SHA256: snap.清单SHA256, ...evidence };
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
    const delivery = archiveDelivery(evidence.files);
    const batch=首次签发批次(ctx,item,evidence);
    if (r.演练) return { 交付清单: delivery, 集: n, 结论: '可封存', ...evidence };
    const { 资产编号: id } = 登记(ctx, { 类型: 'REPORT', 标题: title(n) });
    const target = { 资产编号: id, 版本号: version };
    // 只登记封存证据，不生成 data.release 或指向当前生产依赖链的 refs。
    const archive = { schema: 1, episode: n, basis, recordedAt: new Date().toISOString(), item, evidence, delivery, ...(batch ? {batch} : {}) };
    保存(ctx, { ...target, 资产正文对象: {
      project_id: ctx.id, asset_id: id, type: 'REPORT', version, refs: [], data: { archive },
    }, 文件: [{ 相对路径: '签发单.json', 来源相对路径: item.签发单 }] });
    采用版本(ctx, { ...target, 依据: basis });
    return 复验(ctx, n, id, item);
  });
  return { 状态: r.演练 ? 'dry_run' : 'archived', 授权发布: false, 条目: items };
}
