import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { 精确版本 } from '../资产.mjs';
import { extractCanonicalShotKey, parseEpisodeNumber } from '../连戏与批处理门禁.mjs';
import { 剥离参考职责头 } from '../镜头正文.mjs';
import { findFragmentSecondRanges } from '../同步检查.mjs';
import { 本地路径, 文件摘要, 读JSON, SHA } from '../存储.mjs';
import { episodeShotRows,episodeScope, describeScope, verifiedFile,readDialogueScope } from '../分集批次.mjs';
import {shotSegment} from '../镜号.mjs';
import {manifestPrompt} from '../分集派生与核验.mjs';
import { frameCandidates } from './按帧取段.mjs';

export const isEditorialSha = value => /^[\da-f]{64}$/iu.test(String(value ?? ''));
export const editorialSourceWindow = value => Array.isArray(value) && value.length === 2
  && value.every(Number.isFinite) && value[0] >= 0 && value[1] > value[0];
export const editorialText = value => typeof value === 'string' && value.trim().length > 0;

// 复用动作段提取器，只带出本集镜号和导演秒段，提示词不进剪辑回执。
export function directorPictureWindows(shots) {
  return shots.filter(shot => editorialText(shot.seg)).map(({ seg, prompt, 提示词, 画面 }) => {
    const text = 剥离参考职责头(prompt ?? 提示词 ?? 画面 ?? '').normalize('NFKC')
      .replace(/(\d)[ \t]*(?:s|秒钟?)?[ \t]*[—\-–~至][ \t]*(?=\d+(?:\.\d+)?[ \t]*(?:s|秒))/giu, '$1–');
    const windows = findFragmentSecondRanges(text, { minSpan: Infinity })
      .map(range => range.match(/\d+(?:\.\d+)?/gu).map(Number));
    return { seg, windows };
  }).filter(shot => shot.windows.length);
}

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

// 豁免清单的括注常含原集镜号。只取行首的新集镜号，避免把旧片名当成当前镜号。
function frozenRetainedKeys(ctx, snap) {
  const rel = snap.body.data.exempt_path;
  if (!editorialText(rel)) throw Error('未声明 exempt_path');
  const name = path.posix.basename(rel.replaceAll('\\', '/'));
  const frozen = snap.files[name];
  if (!frozen || name === 'asset.json' || !fsHashMatches(ctx.dir, rel, frozen.sha256)) {
    throw Error('缺少同名冻结附件或磁盘清单哈希已漂移');
  }
  const list = 读JSON(本地路径(snap.dir, name))?.retainedShots;
  if (!Array.isArray(list) || !list.length) throw Error('缺少 retainedShots 镜号列表');
  const keys = new Set();
  for (const entry of list) {
    const seg = typeof entry === 'string' && entry.trim().match(/^(EP\d+[-_]S\d+[a-z0-9]*)(?:\s*[（(].*[）)])?$/iu)?.[1];
    if (!seg) throw Error('镜号无效，须以本集镜号开头，说明放入括号');
    const key = extractCanonicalShotKey(seg);
    if (keys.has(key)) throw Error(`镜号重复：${seg}`);
    keys.add(key);
  }
  return keys;
}

// 仅给剪辑交接补充已拍原片。拍摄派生仍只读取 data.shots 和已采用的 SHOT。
function retainedShotIds(ctx, snap, episode, adoptedShots, errors) {
  const { retainedShots, beats } = snap.body.data.editorialHandoff;
  if (retainedShots === undefined) return [];
  if (!Array.isArray(retainedShots) || !retainedShots.length) {
    errors.push('剪辑交接 retainedShots 须为非空的留用镜头列表');
    return [];
  }
  let pending;
  try {
    pending = frozenRetainedKeys(ctx, snap);
  } catch (err) {
    errors.push('留用镜头豁免清单校验失败：' + err.message);
    return [];
  }
  const existing = new Set(adoptedShots.map(extractCanonicalShotKey));
  const ids = [];
  for (const shot of retainedShots) {
    const { seg, sha256 } = shot ?? {};
    if (!editorialText(seg) || !/^EP\d+[-_]S\d+[a-z0-9]*$/iu.test(seg) || parseEpisodeNumber(seg) !== episode) {
      errors.push(`留用镜头编号无效或跨集：${seg ?? '(空)'}`);
      continue;
    }
    const key = extractCanonicalShotKey(seg);
    if (existing.has(key) || existing.has(key.replace(/^EP\d+-/u, ''))) {
      errors.push(`留用镜头重复或与已拍清单冲突：${seg}`);
      continue;
    }
    existing.add(key);
    if (!pending.delete(key)) {
      errors.push(`留用镜头 ${seg} 未列入冻结豁免清单`);
      continue;
    }
    // 单镜必兑现节拍保证该原片不能被同一节拍内的其他备选画面替代。
    const protectedPicture = beats.some(beat => {
      if (beat?.kind !== 'required' || !Array.isArray(beat.shotIds) || beat.shotIds.length !== 1
        || extractCanonicalShotKey(beat.shotIds[0]) !== key || !Array.isArray(beat.channels)
        || !beat.channels.includes('picture') || !Array.isArray(beat.protectedSources)) return false;
      const pictures = beat.protectedSources.filter(source => source?.channel === 'picture');
      return pictures.length > 0 && pictures.every(source => source.sha256 === sha256 && editorialSourceWindow(source.windowSec));
    });
    if (!editorialText(sha256) || !isEditorialSha(sha256) || !protectedPicture) {
      errors.push(`留用镜头 ${seg} 缺少单镜必兑现画面节拍，或原片哈希、保护秒窗不符`);
      continue;
    }
    ids.push(seg);
  }
  if (pending.size) errors.push(`剪辑交接漏列冻结豁免清单中的留用镜头：${[...pending].join('、')}`);
  return ids;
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
  const episodes = episodeAssetId
    ? rows.filter(row => row.id === episodeAssetId)
    : (episodeNumber === null ? [] : rows.filter(row => {
      const snap = 精确版本(ctx, row.id, row.version);
      return parseEpisodeNumber(snap.body.data.epNum ?? snap.body.data.episode ?? row.title) === episodeNumber;
    }));
  if (episodes.length !== 1) {
    return { errors: [`未锁定唯一采用分集（${episodeAssetId || episodeHint || '缺少分集编号'}，匹配 ${episodes.length} 条）`] };
  }
  const row = episodes[0];
  const snap = 精确版本(ctx, row.id, row.version);
  const { data } = snap.body;
  const episode = parseEpisodeNumber(data.epNum ?? data.episode ?? row.title);
  if (!episode) errors.push(`采用版 ${row.id}@${row.version} 缺少播出集号`);
  if (episodeNumber !== null && episode !== episodeNumber) {
    errors.push(`播出集号漂移：工程第 ${episodeNumber} 集，采用快照第 ${episode} 集`);
  }
  const editorial = data.editorialHandoff;
  const scriptPath = data.fullScript?.path ?? data.script?.path ?? data.script_file;
  const declaredScriptSha = data.fullScript?.sha256 ?? data.script?.sha256 ?? data.script_sha256;
  const refs = snap.body.refs.filter(ref => ctx.db.prepare("SELECT 1 FROM 资产 WHERE 编号=? AND 类型='SC'").get(ref.asset_id));
  const script = editorial?.script ?? (refs.length === 1 && declaredScriptSha ?
    { assetId:refs[0].asset_id, version:refs[0].version, sha256:declaredScriptSha } : {});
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
      const embedded = scriptSnap.body.data;
      const exactMarkdown = embedded?.format === 'markdown' && typeof embedded.content === 'string' &&
        embedded.source_file === scriptPath && embedded.sha256 === script.sha256 && SHA(embedded.content) === script.sha256;
      if (matches.length !== 1 && !(matches.length === 0 && exactMarkdown)) errors.push('剧本 SHA-256 未匹配唯一冻结剧本文件');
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
  const shots = [];
  for (const {raw,ref} of episodeShotRows(data,snap.body.refs)) {
    if(!ref) { shots.push({...raw,seg:shotSegment(raw),prompt:manifestPrompt(raw)}); continue; }
    const asset = ctx.db.prepare(`
      SELECT a.标题 AS title, c.版本号 AS version
      FROM 资产 a LEFT JOIN 采用 c ON c.资产编号 = a.编号
      WHERE a.编号 = ? AND a.类型 = 'SHOT'
    `).get(ref.asset_id);
    if (!asset) throw Error('分集镜头缺失 '+ref.asset_id);
    if (asset.version !== ref.version) errors.push(`镜头 ${ref.asset_id}@${ref.version} 与当前采用版不符`);
    else {
      const body = 精确版本(ctx,ref.asset_id,ref.version).body, shot=body.data;
      const owner=shot.episodeAssetId??shot.episodeId??shot.所属集;
      if (body.project_id!==ctx.id || body.asset_id!==ref.asset_id || body.type!=='SHOT' || body.version!==ref.version ||
          (owner && (owner.assetId??owner.id??owner)!==row.id)) errors.push('采用镜头身份或所属集不符 '+ref.asset_id);
      shots.push({...shot,seg:shotSegment(shot,asset.title),prompt:manifestPrompt(shot,true)});
    }
  }
  if (shots.some(s=>!s.seg) || new Set(shots.map(s=>s.seg)).size!==shots.length)
    errors.push('分集内嵌镜与引用镜缺少镜号或重号');
  const batch = episodeScope(data, shots);
  if (batch.repair || batch.waiting.length) shots.push(...batch.completed, ...batch.held.map(r => r.shot), ...batch.waiting);
  const adoptedShots = shots.map(shot => shot.seg).filter(editorialText);
  let candidates = [];
  if (data.retainedClips || data.selectedTakes || data.editorialPlan || editorial?.frameCuts ||
      [...batch.upstream,...batch.completed].some(s=>s.sourceFrames!==undefined)) {
    try {
      const plan = data.editorialPlan?.path ? 读JSON(verifiedFile(ctx.dir, data.editorialPlan, '取段依据')) : {};
      const inconsistent=[plan.full,plan.script].filter(r=>r?.sha256 && r.sha256!==declaredScriptSha);
      if (inconsistent.length) errors.push('取段依据与整集剧本不一致，已核片源只列候选，重核落点后再定剪');
      const checked = frameCandidates({...data,episode:data.episode ?? 'EP'+String(episode).padStart(2,'0')}, plan);
      const files = new Set();
      for (const cut of checked) {
        const key = JSON.stringify(cut.source);
        if (!files.has(key)) verifiedFile(ctx.dir,cut.source,cut.seg);
        files.add(key);
        candidates.push(cut);
        if (!inconsistent.length && !adoptedShots.includes(cut.seg) && cut.origin!=='定剪') adoptedShots.push(cut.seg);
      }
      for (const cut of editorial?.frameCuts ?? []) {
        if (!adoptedShots.includes(cut.seg)) errors.push('定剪镜号未登记在采用版 '+cut.seg);
        const src = cut.sound?.source;
        if (src && !files.has(JSON.stringify(src))) {
          verifiedFile(ctx.dir,src,cut.seg+' 声音');
          files.add(JSON.stringify(src));
        }
      }
    } catch (err) { errors.push('剪辑取段依据无效 ' + err.message); }
  }
  if (batch.repair) batch.speech=readDialogueScope(ctx.dir,data,batch);
  const draft = { candidates, scope:describeScope(batch), frameCuts:editorial?.frameCuts, fps:editorial?.fps };
  if (!editorialText(editorial?.approvedBy) || !Array.isArray(editorial?.beats) || !editorial.beats.length) {
    errors.push(`采用版 ${row.id}@${row.version} 缺少导演确认的必兑现节拍清单`);
    return { adopted, adoptedShots, draft, errors };
  }
  adoptedShots.push(...retainedShotIds(ctx, snap, episode, adoptedShots, errors));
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
      || !beat.channels.some(channel => channel !== 'subtitle') || (beat.listen===true && !beat.channels.includes('sound'))) {
      errors.push(`节拍 ${id} 缺少需兑现的画面/声音通道`);
    }
    if (!Array.isArray(beat.protectedSources) || (beat.kind==='required' && (!beat.protectedSources.length ||
        (Array.isArray(beat.channels) && beat.channels.some(c=>c!=='subtitle'&&!beat.protectedSources.some(p=>p?.channel===c)))))
      || beat.protectedSources.some(source => !isEditorialSha(source?.sha256)
        || !editorialSourceWindow(source.windowSec) || !beat.channels?.includes(source.channel))) {
      errors.push(`节拍 ${id} 缺少合法保护片源、哈希或源秒窗`);
    }
  }
  if (!requiredCount) errors.push('导演剪辑交接缺少本集要兑现的节拍');
  return { adopted, adoptedShots, editorial, draft, pictureWindows: directorPictureWindows(shots), errors };
}

export function 剪辑取段草案(ctx, req) {
  const r = readAdoptedEditorialHandoff(ctx,req.分集资产,req.集);
  return { 状态:r.errors.length ? 'pending' : 'bound', editorialIdentity:r.adopted, requiredBeats:r.editorial?.beats,
    ...r.draft, 取段口径:'源帧从 0 起，含入帧、不含出帧。候选不是次序，缺画面或实听证据不得代签。', 待核:r.errors };
}

function fsHashMatches(base, relative, expected) {
  try {
    return 文件摘要(本地路径(base, relative)).sha256 === expected;
  } catch {
    return false;
  }
}
