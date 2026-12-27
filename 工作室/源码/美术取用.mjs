import {signedFilesOf,wrongProject} from './后期/交付清单.mjs';
import { isShotSegment } from './镜号.mjs';
import fs from 'node:fs';
import { framePosition, frameUse } from './参考图用途.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { 精确版本 } from './资产.mjs';
import { referenceMediaType } from './分集派生与核验.mjs';
import { 本地路径, 文件摘要, SHA } from './存储.mjs';
import { naturalCompare, parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { 核对上集承接, 读取冻结剧本, 分集剧本登记 } from './编剧备稿.mjs';

// 只校验实际命中的冻结媒体。清单是索引，文件缺失或损坏时不能作为采用证据。
function mediaEvidence(ctx, notes) {
  const owners = new Map(), checked = new Map();
  const rows = ctx.db?.prepare("SELECT v.资产编号, v.版本号, v.清单 FROM 采用 c JOIN 版本 v USING(资产编号,版本号) JOIN 资产 a ON a.编号=c.资产编号 WHERE a.类型='MEDIA'").all() || [];
  for (const row of rows) {
    try {
      const manifest = JSON.parse(row.清单);
      if (!manifest?.['asset.json']?.sha256) throw Error();
      for (const [file, info] of Object.entries(manifest)) {
        if (file === 'asset.json' || !info?.sha256) continue;
        if (!owners.has(info.sha256)) owners.set(info.sha256, []);
        owners.get(info.sha256).push(row);
      }
    } catch { notes.push(row.资产编号 + '@' + row.版本号 + ' 媒体清单待核。'); }
  }
  return digest => {
    const matches = new Set();
    for (const row of owners.get(digest) || []) {
      const ref = row.资产编号 + '@' + row.版本号;
      if (!checked.has(ref)) {
        try {
          const { body, 清单SHA256 } = 精确版本(ctx, row.资产编号, row.版本号);
          if (body.project_id !== ctx.id || body.asset_id !== row.资产编号 || body.type !== 'MEDIA'
            || body.version !== row.版本号 || 清单SHA256 !== SHA(row.清单)) throw Error();
          checked.set(ref, true);
        } catch {
          notes.push(ref + ' 冻结实物或清单核验失败，暂停相关取用。');
          checked.set(ref, false);
        }
      }
      if (checked.get(ref)) matches.add(ref);
    }
    return [...matches].sort(naturalCompare);
  };
}

function frozen(ctx, type, notes) {
  const rows = ctx.db?.prepare('SELECT 编号, 标题, 版本号 FROM 资产 JOIN 采用 ON 编号=资产编号 WHERE 类型=?').all(type) || [];
  return rows.map(row => ({
    ep: parseEpisodeNumber(row.标题), ref: row.编号 + '@' + row.版本号,
    read() {
      try {
        const { body } = 精确版本(ctx, row.编号, row.版本号);
        if (body.type !== type || body.project_id !== ctx.id || body.asset_id !== row.编号 || body.version !== row.版本号) throw Error();
        return body.data;
      } catch { notes.push(this.ref + ' 冻结实物或身份不符。'); }
    },
  }));
}

const assetId = s => path.basename(s).match(/^(?:PROP|CHAR|LOC|EXT|GRP|UI)[_-]?[A-Z]?\d+[A-Z0-9]*(?=[_.-]|$)/iu)?.[0];
const clean = s => s.normalize('NFKC').replace(/[\s*]/gu, '').replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '');
export function 屏上读数(text) {
  return [...clean(text).matchAll(/(?:余额[为:：]?|\+|倒计时:?)(\d+)(?:\/(\d+))?/gu)]
    .flatMap(m => m.slice(1).filter(Boolean));
}

// 已有签发时核对签发文件所指的实片。镜头挂图只能作为查找装备的索引。
function previousCut(ctx, episode, proof, notes) {
  if (!proof?.签发?.length) return null;
  if (proof.签发.length !== 1) { notes.push('上集签发记录不唯一，须核对版本。'); return null; }
  const { 版本, 摘要, 路径, 纯净母版, 终审, 末镜, 批次 } = proof.签发[0];
  try {
    const { body } = 精确版本(ctx, ...版本.split('@'));
    const signoff=body.data.release?.signoff ?? body.data.release?.signoffPath ?? body.data.archive?.item?.签发单;
    if (!signoff || (路径 && 路径!==signoff) || !纯净母版 || !终审) throw Error();
    const bytes = fs.readFileSync(本地路径(ctx.dir, signoff));
    const doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
    if (body.project_id !== ctx.id || wrongProject(doc,ctx.id) || body.type !== 'REPORT' || SHA(bytes) !== 摘要 ||
        parseEpisodeNumber(doc.episode) !== episode - 1) throw Error();
    const videos = signedFilesOf(doc.files).filter(x => /\.mp4$/iu.test(x.file));
    const video = videos.find(x => x.file.replaceAll('\\','/')===纯净母版.路径 && x.sha256===纯净母版.sha256);
    if (文件摘要(本地路径(ctx.dir, video.file)).sha256 !== video.sha256) throw Error();
    return { 签发: 版本, 路径: video.file, sha256: video.sha256, 秒数: doc.durationSec, 终审,末镜,批次, 终审范围:proof.签发[0].终审范围 };
  } catch { notes.push('上集签发实片无法核实，暂停沿用跨集画面。'); return null; }
}

// 只读上集的已采用末镜。历史挂图、签发记录和实际画面是三种不同证据。
function history(ctx, episode, notes) {
  const byHash = new Map(), ends = [];
  for (const row of frozen(ctx, 'EP', notes)) {
    if (row.ep && row.ep >= episode) continue;
    const data = row.read(), n = Number(data?.epNum || parseEpisodeNumber(data?.episode));
    if (!n || n >= episode || !Array.isArray(data.shots) || (row.ep && row.ep !== n)) continue;
    const last = data.shots.at(-1), refs = [];
    for (const shot of data.shots) {
      for (const r of shot.refs || []) {
        const rel = r?.rel ?? r?.file ?? r?.path;
        if (!hasText(rel) || !isDigest(r.sha256)) continue;
        try {
          if (referenceMediaType(r.mediaType, rel, shot.seg) !== 'image') continue;
        } catch (err) { notes.push(row.ref + ' ' + err.message); continue; }
        const sha = r.sha256.toLowerCase();
        if (!byHash.has(sha)) byHash.set(sha, new Set());
        byHash.get(sha).add(row.ref);
        if (shot === last) refs.push({ 路径: rel, sha256: sha, 编号: assetId(rel), 用途: r.role });
      }
    }
    if (n === episode - 1 && last) ends.push({ 采用: row.ref, 镜号: last.seg, 参考: refs });
  }
  if (ends.length > 1) notes.push('上集存在多条采用分镜，末镜须消歧。');
  return { byHash, end: ends.length === 1 ? ends[0] : null };
}

// 总单只提供原始线索。按完整资产号建立索引，不能用 PROP-036 给 PROP-036A3 背书。
function registers(ctx, policy, notes) {
  const index = new Map();
  function add(ref, raw) {
    raw?.split(/\r?\n/u).forEach((line, i) => {
      const ids = line.match(/(?<![A-Z0-9])(?:PROP|CHAR|LOC|EXT|GRP|UI)[_-]?[A-Z]?\d+[A-Z0-9]*(?![A-Z0-9])/giu) || [];
      for (const id of new Set(ids)) {
        if (!index.has(id)) index.set(id, []);
        index.get(id).push(ref + ' L' + (i + 1) + (/待建|待补/u.test(line) ? '（含待建记录）' : ''));
      }
    });
  }
  for (const type of ['PROP', 'LOC']) for (const row of frozen(ctx, type, notes)) add(row.ref, row.read()?.content);
  for (const rel of policy.查表 || []) {
    try { add(rel, fs.readFileSync(本地路径(ctx.dir, rel), 'utf8')); }
    catch { notes.push(rel + ' 美术依据缺失，核原表。'); }
  }
  return index;
}

// 视频同步只需同一份图源限制，不重复扫描全剧采用资产和上集成片。
export function 读取图源限制(dir) {
  const file = 本地路径(dir, '配置/美术取用.json');
  const configExists = fs.existsSync(file);
  let policy = {};
  const configErrors = [];
  if (configExists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        configErrors.push('配置/美术取用.json 配置文件顶层须为 JSON 对象，请修复配置文件。');
      } else {
        policy = parsed;
      }
    } catch {
      configErrors.push('配置/美术取用.json 配置文件解析失败，请修复配置文件。');
    }
  }
  const limits = {};
  if (policy.图源 !== undefined && !isMap(policy.图源)) {
    configErrors.push('配置/美术取用.json 配置文件「图源」须为对象。');
    policy.图源 = {};
  }
  for (const [name, ref] of Object.entries(policy.图源 || {})) {
    if (ref?.停用起集 === undefined) continue;
    const start = ref.停用起集;
    const field = '配置/美术取用.json 配置文件「图源.' + name + '」';
    if (!Number.isSafeInteger(start) || start < 1) {
      configErrors.push(field + '停用起集须为正整数。');
      continue;
    }
    try {
      const digest = 文件摘要(本地路径(dir, ref.路径));
      if (!digest.size || !isDigest(ref.sha256) || digest.sha256 !== ref.sha256.toLowerCase()) throw Error();
      // 换名或重复登记不能放宽同一张图的停用范围。
      if (!limits[digest.sha256] || start < limits[digest.sha256].停用起集) {
        limits[digest.sha256] = { 名称: name, 限用: ref.限用, 路径: ref.路径, 停用起集: start };
      }
    } catch {
      configErrors.push(field + '停用图的路径或摘要未通过核对。');
    }
  }
  return { policy, configExists, configErrors, limits };
}

export function 停用图源原因(reviews, limits, sha, episode) {
  if (reviews.byUse?.get(sha)?.size === 0) return '此图已停用，只保留原验收记录，禁止取用';
  const rule = limits[sha];
  if (!rule?.停用起集) return '';
  const ep = parseEpisodeNumber(episode);
  if (ep > 0 && ep < rule.停用起集) return '';
  return (ep ? '' : '集号不明，无法确认能否沿用。') +
    '「' + rule.名称 + '」自第' + rule.停用起集 + '集起停用。' + (rule.限用 || '');
}

// 仅从单剧配置读取全剧通用的通道上限、图源校验、界面母版登记与限用标注；不再按单集剧本原句写死规则。
export function 读取美术取用(ctx, episode, notes, scriptHash, proof) {
  const { policy, configExists, configErrors, limits } = 读取图源限制(ctx.dir);
  const configError = detail => configErrors.push('配置/美术取用.json 配置文件' + detail);
  for (const field of ['通道上限', '界面母版', '组图登记', '历史留档']) {
    if (policy[field] !== undefined && !isMap(policy[field])) {
      configError('「' + field + '」须为对象。');
      policy[field] = {};
    }
  }
  if (policy.查表 !== undefined && (!Array.isArray(policy.查表) || !policy.查表.every(hasText))) {
    configError('「查表」须为路径数组。');
    policy.查表 = [];
  }
  const tools = new Set();
  for (const [name, cap] of Object.entries(policy.通道上限 || {})) {
    const id = name.trim().toLowerCase();
    if (!id || tools.has(id) || name.trim() !== name || !Number.isSafeInteger(cap) || cap < 1) {
      configError('通道名须唯一，上限须为正整数：' + name);
    }
    tools.add(id);
  }
  if (configExists && !configErrors.length && !Object.keys(policy).length) configError('内容为空。');
  if (policy.界面母版 && !Object.keys(policy.界面母版).length) configError('界面母版表为空。');
  for (const err of configErrors) notes.push(err);
  const media = mediaEvidence(ctx, notes);
  const { byHash, end } = history(ctx, episode, notes);
  const index = registers(ctx, policy, notes);
  function classify(sha256, name) {
    const owners = media(sha256), used = [...(byHash.get(sha256) || [])];
    const key = assetId(name), group = policy.组图登记?.[key];
    return {
      同摘要媒体: owners,
      取用身份: owners.length ? '采用媒体' : used.length ? '历史挂图' : '目录候选',
      历史采用: used,
      查表: [...(index.get(key) || []), ...(index.get(group) || []).map(x => group + ' 组 ' + x)],
    };
  }

  const list = { 配置存在: configExists, 上集末镜: end, 对照图: {}, 限用按摘要: limits, 界面母版: [], 待核: [...configErrors] };

  // 1. 兼容正文内嵌与仅冻结 .md 附件两种历史采用剧本（覆盖 EP6/8/9/10 等历史稿）
  if (ctx.db && episode) {
    const scRows = 分集剧本登记(ctx).filter(r => r.版本号 && r.集号 === episode);
    if (scRows.length === 1) {
      try {
        const parsed = 读取冻结剧本(ctx, scRows[0].资产编号, scRows[0].版本号, episode);
        list.剧本 = scRows[0].资产编号 + '@' + scRows[0].版本号;
        list.剧本摘要 = parsed.baseSha256;
        if (scriptHash && scriptHash !== list.剧本摘要) list.待核.push('当前稿与采用剧本不同，须重新对稿。');
      } catch {
        list.待核.push(scRows[0].资产编号 + '@' + scRows[0].版本号 + ' 冻结剧本正文或附件核验失败。');
      }
    } else if (scRows.length > 1) {
      list.待核.push('第' + episode + '集存在多份采用剧本，无法唯一对稿。');
    }
  }

  // 2. 核验配置里登记的通用图源（画风锚点、UI 视觉母版、限用旧图），按 SHA-256 绑定实物
  for (const [key, ref] of Object.entries(policy.图源 || {})) {
    try {
      const digest = 文件摘要(本地路径(ctx.dir, ref.路径));
      if (!digest.size || !isDigest(ref.sha256) || digest.sha256 !== ref.sha256.toLowerCase()) throw Error();
      const verified = { ...ref, sha256: digest.sha256, ...classify(digest.sha256, ref.路径) };
      list.对照图[key] = verified;
      if (ref.限用) list.限用按摘要[digest.sha256] ??= { 名称: key, 限用: ref.限用, 路径: ref.路径 };
    } catch {
      list.待核.push(key + ' 缺核准的对照实物或内容已变，须核实图源。');
    }
  }

  // 3. 整理全剧通用 UI 视觉母版登记（仅核母版与公私域，不再写死单集原句）
  for (const [用途, spec] of Object.entries(policy.界面母版 || {})) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      list.待核.push(`配置/美术取用.json 配置文件「界面母版.${用途}」须为对象。`);
      continue;
    }
    const masterKeys = Array.isArray(spec.母版) ? spec.母版 : (spec.母版 ? [spec.母版] : []);
    if (!hasText(用途) || !masterKeys.length || !masterKeys.every(hasText)
        || !['私域', '公播'].includes(spec.界面)
        || (spec.标识 !== undefined && (!Array.isArray(spec.标识) || !spec.标识.length || !spec.标识.every(hasText)))) {
      list.待核.push('配置/美术取用.json 配置文件界面母版「' + 用途 + '」须指定有效母版、公私域和标识。');
      continue;
    }
    for (const mk of masterKeys) {
      if (!Object.prototype.hasOwnProperty.call(policy.图源 || {}, mk)) {
        list.待核.push(`配置/美术取用.json 配置文件「界面母版.${用途}」引用的母版「${mk}」未在图源登记。`);
      }
    }
    list.界面母版.push({
      用途,
      母版: masterKeys,
      界面: spec.界面 || null,
      标识: Array.isArray(spec.标识) ? spec.标识 : [用途],
    });
  }

  // 4. 若上集存在采用末镜或已签发，附带实片线索供审图对照（不静默替代审图）
  if (ctx.db && episode > 1) {
    try {
      const p = proof ?? 核对上集承接(ctx, {}, episode).proof;
      if (p) {
        list.承接 = p;
        list.上集实片 = previousCut(ctx, episode, p, list.待核);
      }
    } catch (e) { list.待核.push('上集承接待核，未借用任何片源。'+e.message); }
  }

  return { list, classify, media, policy };
}

// 静帧独立审图记录。摘要验证实物，分集、镜号和首尾用途限定审图结论的适用范围。
export const STILL_REVIEW_REL = '生产过程/制作准备/静帧验收记录.json';

const APPROVED_STATUSES = new Set(['approved', 'pass', 'passed', '通过', '1_keep']);
const REJECTED_STATUSES = new Set(['rejected', 'reject', 'fail', 'blocked', '退回', '否决']);
const PENDING_STATUSES = new Set(['pending', '待审', '待复审']);

function verdictOf(value) {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (APPROVED_STATUSES.has(s)) return 'approved';
  if (REJECTED_STATUSES.has(s)) return 'rejected';
  if (PENDING_STATUSES.has(s)) return 'pending';
  return null;
}

const hasText = value => typeof value === 'string' && !!value.trim();
const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/iu.test(value);

function shotKey(episode, seg) {
  const stem=String(seg??'').trim().replace(/^((?:KF|IF)_EP?\d+_)(?=\d)/iu,'$1S').replace(/_(START|END)$/iu,'');
  const m = /^(?:(?:KF|IF|REF_LAYOUT)_)?(?:EP?(\d+)[_-])?S(\d+)(.*)$/iu.exec(stem);
  if (!m) return '';
  const ep = parseEpisodeNumber(episode) ?? Number(m[1]);
  if (!Number.isSafeInteger(ep) || ep < 1 || (m[1] && Number(m[1]) !== ep)) return '';
  if (!isShotSegment('EP'+ep+'-S'+m[2]+m[3].toUpperCase())) return '';
  return 'EP' + ep + '-S' + m[2].replace(/^0+(?=\d)/u, '').padStart(2, '0') + (m[3] || '').toUpperCase();
}

export { framePosition, stripNegatedLockWords, inferRefIsKeyFrame } from './参考图用途.mjs';

const reviewOrder = new WeakMap();
// 通用母版沿用摘要验收。关键帧换镜或改用首尾须另签，已停用的记录只留史实。
export function 匹配静帧验收(reviews, sha, { episode, seg, role, isKeyFrame = false, frame, stateIntent,
  comparisonSha256, comparisonGenerated = false } = {}) {
  const rec = reviews.bySha256.get(sha);
  const shot = shotKey(episode, seg), declared = frameUse(role);
  const position = framePosition(frame) || declared.position || (stateIntent ? 'reference' : '');
  const key = shot && position ? shot + ' ' + position : '';
  const active = reviews.activeSlots?.get(key);
  const scopes = reviews.byUse?.get(sha);
  const signed=scopes?.get(key);
  // 旧清单可能先写一行全图待审，再按用途追加结论。倒序和全图退回均不豁免。
  if(rec && !rec.validApproved && !(rec.verdict==='pending' && !rec.conflict && signed?.validApproved &&
      reviewOrder.get(signed)>reviewOrder.get(rec) && !(Date.parse(signed.reviewedAt)<Date.parse(rec.reviewedAt)))) return rec;
  const block = scopeError => ({ sha256: sha, approved: false, validApproved: false, scopeError });
  if (declared.conflict || (frame && declared.position && position !== declared.position)) return block('首尾用途缺失或冲突，请核对实际槽位');
  if (stateIntent != null && !hasText(stateIntent)) return block('状态要求须为非空文本');
  if (comparisonSha256 != null && !isDigest(comparisonSha256)) return block('对照摘要须为 SHA-256');
  if (scopes?.size === 0) return block('此图已停用，只保留原验收记录，禁止取用');
  if (active && (active.size !== 1 || !active.has(sha))) {
    return block(key + ' 已有其他通过件，请核对摘要并将替换下来的原记录标为 retired:true');
  }
  if (rec && !scopes && (isKeyFrame || position === 'start' || position === 'end' || stateIntent)) {
    return block(shot + ' 关键帧须按实际首尾用途另审，不能沿用通用素材的结论');
  }
  const match = scopes ? scopes.get(key) : rec;
  if (scopes && !match) return block('验收仅适用于 ' + [...scopes.keys()].join('、') +
    '，当前为 ' + (shot || '集号或镜号不明') + ' ' + (position || '首尾用途缺失或冲突') + '，改用须另审');
  if (!match || !match.validApproved) return match || null;
  // 旧件仍可证明看过同一张图。显式带状态/对照的用途绝不退回通用通过。
  if ((stateIntent || match.stateIntent) && stateIntent?.trim() !== match.stateIntent) return block('入口状态或动作与审图记录不符，仅复用盲看，须重对稿');
  if (comparisonSha256 || match.comparisonSha256) {
    if (comparisonGenerated && !match.comparisonSha256 && !stateIntent) return { ...match, legacyComparison: true };
    if (match.comparisonSha256 !== comparisonSha256?.toLowerCase()) return block('对照摘要缺失或已变，仅复用盲看，须重对稿');
  }
  return match;
}

export function 读取静帧验收记录(projectDir) {
  const file = 本地路径(projectDir, STILL_REVIEW_REL);
  if (!fs.existsSync(file)) return { exists: false, bySha256: new Map(), raw: null, error: null };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch (err) {
    return { exists: true, bySha256: new Map(), raw: null, error: '静帧验收记录.json 解析失败：' + err.message };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { exists: true, bySha256: new Map(), raw: null, error: '静帧验收记录.json 结构无效：顶层须为对象且包含 records 或 记录 数组。' };
  }
  const hasRecords = Array.isArray(raw.records);
  const hasChinese = Array.isArray(raw.记录);
  if ((raw.records !== undefined && !hasRecords) || (raw.记录 !== undefined && !hasChinese)) {
    return { exists: true, bySha256: new Map(), raw: null, error: '静帧验收记录.json 结构无效：records / 记录 必须为数组。' };
  }
  if (hasRecords && hasChinese) {
    return { exists: true, bySha256: new Map(), raw: null, error: '静帧验收记录.json 结构无效：不可同时包含 records 与 记录，请合并为单一字段。' };
  }
  if (!hasRecords && !hasChinese) {
    return { exists: true, bySha256: new Map(), raw: null, error: '静帧验收记录.json 结构无效：缺少 records 或 记录 数组。' };
  }
  const entries = hasRecords ? raw.records : raw.记录;
  const bySha256 = new Map();
  const byUse = new Map(), activeSlots = new Map(), scopedShots = new Set();
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { exists: true, bySha256: new Map(), raw, error: `静帧验收记录.json 第 ${i + 1} 条记录须为对象。` };
    }
    const invalid = reason => ({ exists: true, bySha256: new Map(), raw,
      error: '静帧验收记录.json 第 ' + (i + 1) + ' 条' + reason });
    if (!isDigest(item.sha256)) return invalid('缺少合法 64 位 SHA-256 摘要。');
    const sha = item.sha256.toLowerCase();
    const verdicts = ['status', '结论'].filter(k => Object.hasOwn(item, k)).map(k => verdictOf(item[k]));
    if (!verdicts.length || verdicts.includes(null)) return invalid('结论无效，须为 approved/rejected/pending 或 通过/退回/待审。');
    if (new Set(verdicts).size !== 1) return invalid('结论冲突，请核清 status 与结论。');
    const verdict = verdicts[0], status = (item.status ?? item.结论).trim().toLowerCase();
    const names = ['reviewer', '审图者', '审图人'].filter(k => Object.hasOwn(item, k)).map(k => item[k]);
    if (names.some(x => typeof x !== 'string') || new Set(names.map(x => x.trim())).size > 1) {
      return invalid('审图人字段须为一致的文字。');
    }
    const reviewer = names[0]?.trim() || '';
    const details = ['evidence', '依据', '证据', 'note', '意见'].filter(k => Object.hasOwn(item, k)).map(k => item[k]);
    if (details.some(x => typeof x !== 'string')) return invalid('审图依据/意见须为文字。');
    const evidence = details.find(hasText)?.trim() || '';
    const note = (item.note ?? item.意见 ?? evidence).trim();
    const reviewedAt = item.reviewedAt ?? item.时间 ?? null;
    if (reviewedAt !== null && (!hasText(reviewedAt) || !Number.isFinite(Date.parse(reviewedAt)))) {
      return invalid('审图时间格式无效。');
    }
    const validApproved = verdict === 'approved' && !!reviewer && !!evidence;
    if ('retired' in item && typeof item.retired !== 'boolean') return invalid('retired 须为布尔值。');
    const explicit = 'shot' in item || 'position' in item;
    // 迁移前的 scope 仅识别明确标注的单镜和首尾，避免把母版的文字备注当成镜号。
    const legacy = hasText(item.scope) ? [...item.scope.matchAll(/(?<![A-Z0-9])(?:EP\d+[-_])?S\d+[A-Z0-9]*(?:[-_][A-Z0-9]+)*(?![A-Z0-9_-])/giu)] : [];
    const shot = shotKey(item.episode, explicit ? item.shot : legacy.length === 1 ? legacy[0][0] : '');
    const position = explicit ? item.position : framePosition(item.scope);
    if (explicit && (!(hasText(item.episode) || Number.isInteger(item.episode)) || !parseEpisodeNumber(item.episode)
        || !hasText(item.shot) || !shot || !['start', 'end', 'reference'].includes(position))) {
      return invalid('关键帧须完整填写 episode、shot（如 S04）和 position（start/end/reference），集号不得冲突。');
    }
    const comparison = item.comparisonSha256 ?? item.对照摘要;
    if (comparison != null && (!isDigest(comparison) || (item.对照摘要 && comparison !== item.对照摘要))) return invalid('对照摘要缺失、无效或冲突。');
    if (item.stateIntent != null && (!explicit || !hasText(item.stateIntent) || !comparison)) return invalid('状态图须填写镜位、用途、stateIntent 与对照摘要。');
    const nextRec = {
      ...(comparison ? {comparisonSha256: comparison.toLowerCase()} : {}),
      ...(item.stateIntent ? {stateIntent: item.stateIntent.trim()} : {}),
      sha256: sha,
      status,
      verdict,
      approved: verdict === 'approved',
      validApproved,
      rejected: verdict === 'rejected',
      conflict: false,
      conflictDetail: '',
      reviewer: reviewer || null,
      evidence: evidence || '',
      note,
      reviewedAt,
    };
    if (explicit && !item.retired) scopedShots.add(shot);
    // 一张图允许分别审首、尾和过程。全图退回仍能拦全部用途。
    if ((shot && position || item.retired) && !byUse.has(sha)) byUse.set(sha,new Map());
    if (item.retired) continue;
    reviewOrder.set(nextRec,i);
    const scoped=!!(shot && position);
    const target=scoped?byUse.get(sha):bySha256;
    const key=scoped?shot+' '+position:sha;
    const prev=target.get(key);
    if (scoped) {
      Object.assign(nextRec,{episode:item.episode,shot,position});
      if (validApproved && prev?.validApproved &&
          (prev.comparisonSha256!==nextRec.comparisonSha256 || prev.stateIntent!==nextRec.stateIntent))
        return invalid('同一镜位存在多份有效对照，请将旧用途标为 retired:true。');
      if (validApproved && explicit && position!=='reference') {
        if (!activeSlots.has(key)) activeSlots.set(key,new Set());
        activeSlots.get(key).add(sha);
      }
    }
    // 允许同一记录表先登记待审、后追加结论。两种终审结论相反时始终阻断。
    const outOfOrder = prev && Date.parse(reviewedAt) < Date.parse(prev.reviewedAt);
    if (!prev || (!prev.conflict && prev.verdict === 'pending' && !outOfOrder)) {
      target.set(key, nextRec);
    } else if (prev.conflict || prev.verdict !== nextRec.verdict) {
      const detail = prev.conflict
        ? prev.conflictDetail
        : `${prev.verdict}(${prev.reviewedAt || '无时间'}) 与 ${nextRec.verdict}(${nextRec.reviewedAt || '无时间'})`;
      target.set(key, {
        ...nextRec,
        approved: false,
        validApproved: false,
        rejected: false,
        conflict: true,
        conflictDetail: detail,
      });
    } else if (prev.validApproved && !nextRec.validApproved) {
      // 重复的通过记录中有一条缺项，不能靠数组前后顺序隐藏。
      target.set(key, nextRec);
    }
  }
  return { exists: true, bySha256, byUse, activeSlots, scopedShots, raw, error: null };
}

// 签发只证明被冻结的这版分镜，不能把一张图在全剧所有镜头和用途上放行。
function verifyRelease({ dir, id }, ep, release, adoptedMs, ffprobe, legacy = false) {
  const bytes = fs.readFileSync(本地路径(dir, release.signoff));
  if (SHA(bytes) !== release.signoffSha256) return false;
  const doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
  const signedMs = Date.parse(doc.signedAt);
  if (!hasText(doc.signedBy) || !hasText(doc.signedAt) || !Number.isFinite(signedMs)
      || !(adoptedMs <= signedMs) || signedMs > Date.now()
      || !Array.isArray(doc.files) || !doc.files.length) return false;
  if ([release, doc].some(x => (x.project_id !== undefined && x.project_id !== id)
      || (x.projectId !== undefined && x.projectId !== id))) return false;
  if ((!legacy || doc.episode !== undefined)
      && (!(Number.isInteger(doc.episode) || hasText(doc.episode)) || parseEpisodeNumber(doc.episode) !== ep)) return false;
  if (release.reviewSha256 && release.reviewSha256 !== doc.reviewSha256) return false;
  const nameEp = parseEpisodeNumber(path.basename(release.signoff));
  if (nameEp !== null && nameEp !== ep) return false;
  const videos = new Set(), names = new Set();
  for (const item of doc.files) {
    if (!hasText(item?.file) || !isDigest(item.sha256) || names.has(item.file)) return false;
    names.add(item.file);
    const abs = 本地路径(dir, item.file);
    if (文件摘要(abs).sha256 !== item.sha256.toLowerCase()) return false;
    if (!/\.mp4$/iu.test(item.file)) continue;
    for (const part of item.file.split(/[\\/]/u)) {
      const declared = /^(?:[0-9]+)$/u.test(part) ? null : parseEpisodeNumber(part);
      if (declared !== null && declared !== ep) return false;
    }
    const probe = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file',
      '-select_streams', 'V:0', '-show_entries', 'stream=width,height:format=duration,format_name',
      '-of', 'json', abs], { encoding: 'utf8', windowsHide: true, timeout: 15000 }));
    if (!(probe.streams?.[0]?.width > 0 && probe.streams[0].height > 0 && Number(probe.format?.duration) > 0)
        || !probe.format.format_name?.split(',').includes('mp4')) return false;
    videos.add(item.sha256.toLowerCase());
  }
  if (!videos.size) return false;
  if (release.files !== undefined) {
    if (!Array.isArray(release.files) || !release.files.length) return false;
    // 发布归档可另含 ASS、VTT 等附件，逐件核实，只有视频参与成片集合对账。
    const hashes = new Set();
    for (const f of release.files) {
      if (!hasText(f?.file) || !isDigest(f.sha256) || 文件摘要(本地路径(dir, f.file)).sha256 !== f.sha256.toLowerCase()) return false;
      if (/\.mp4$/iu.test(f.file)) hashes.add(f.sha256.toLowerCase());
    }
    if (hashes.size !== videos.size || [...hashes].some(h => !videos.has(h))) return false;
  }
  return true;
}

// 只为本次同步构建按分集版本隔离的索引，按需查验成片，一集最多验一次。
export function 历史静帧核验(ctx, { offline, ffprobe, warnings }) {
  const cache = new Map(), reports = new Map(), reportEpisodes = new Set();
  const rows = ctx.db.prepare("SELECT a.编号 id, a.类型 type, c.版本号 version, c.时间UTC time FROM 采用 c JOIN 资产 a ON a.编号=c.资产编号 WHERE a.类型 IN ('REPORT','EP')").all();
  const adopted = new Map(rows.filter(r => r.type === 'EP').map(r => [r.id + '@' + r.version, r]));
  for (const row of rows.filter(r => r.type === 'REPORT')) {
    const { body } = 精确版本(ctx, row.id, row.version);
    if (!body.data?.release) continue;
    for (const id of [body.data.episode, body.data.release.episode, body.data.release.signoff]) {
      const n = parseEpisodeNumber(id);
      if (n) reportEpisodes.add(n);
    }
    const refs = (body.refs || []).filter(r => /-EP-\d+$/iu.test(r?.asset_id));
    for (const ref of refs) {
      const list = reports.get(ref.asset_id) || [];
      list.push({ body, ref, unique: refs.length === 1 && body.asset_id === row.id && body.version === row.version });
      reports.set(ref.asset_id, list);
    }
  }
  function verify(owner) {
    const row = adopted.get(owner);
    if (!row) return null;
    const { body, 清单SHA256 } = 精确版本(ctx, row.id, row.version);
    const data = body.data, ep = parseEpisodeNumber(data.episode ?? data.epNum);
    if (!ep || body.project_id !== ctx.id || body.type !== 'EP' || body.asset_id !== row.id
        || body.version !== row.version || (data.epNum != null && parseEpisodeNumber(data.epNum) !== ep)) return null;
    const bound = reports.get(row.id);
    if (bound) {
      const { body: report, ref, unique } = bound[0];
      const release = report.data.release;
      if (bound.length !== 1 || !unique || ref.version !== row.version || report.project_id !== ctx.id
          || report.type !== 'REPORT' || release.status !== 'signed_for_release'
          || (report.data.episode != null && parseEpisodeNumber(report.data.episode) !== ep)
          || (release.episode != null && parseEpisodeNumber(release.episode) !== ep)
          || !verifyRelease(ctx, ep, release, Date.parse(row.time), ffprobe)) return null;
    } else {
      // 旧制无 REPORT。只认迁移时逐版核实的冻结清单，禁止凭文件名、时间猜归属。
      if (reportEpisodes.has(ep)) return null;
      const file = 本地路径(ctx.dir, '配置/美术取用.json');
      if (!fs.existsSync(file)) return null;
      const entry = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')).历史留档?.[owner];
      if (entry?.集号 !== ep || entry.清单SHA256 !== 清单SHA256) return null;
      if (entry.仅离线 !== undefined && (entry.仅离线 !== true || entry.签发单SHA256 !== undefined)) return null;
      if (entry.仅离线 === true) {
        if (!offline) return null;
        warnings.push('[历史留档] ' + owner + ' 仅核对冻结分镜，旧档不替代独立审图，不授权付费。');
      } else {
        const signoff = '交付/EP' + String(ep).padStart(2, '0') + '_发布签发单.json';
        if (!verifyRelease(ctx, ep, { signoff, signoffSha256: entry.签发单SHA256 }, Date.parse(row.time), ffprobe, true)) return null;
      }
    }
    return new Map(data.shots.map(s => [s.seg, new Set((s.refs || []).filter(r => isDigest(r.sha256)).map(r => r.sha256.toLowerCase()))]));
  }
  return (shot, sha) => {
    if (!cache.has(shot.ownerTag)) {
      try { cache.set(shot.ownerTag, verify(shot.ownerTag)); }
      catch {
        warnings.push('[历史留档] ' + shot.ownerTag + ' 的冻结记录或签发实物无法读取，请核实原件。');
        cache.set(shot.ownerTag, null);
      }
    }
    return cache.get(shot.ownerTag)?.get(shot.seg)?.has(sha) ?? false;
  };
}
