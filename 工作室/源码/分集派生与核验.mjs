import fs from 'node:fs';
import path from 'node:path';
import { SHA, 安全输出路径, 本地路径, 文件摘要, 读取项目同步规则 } from './存储.mjs';
import { 当前引用, 精确版本 } from './资产.mjs';
import { checkToonflowWriteGuard } from './Toonflow写前校验.mjs';
import { matchesEpisodeFilter, naturalCompare, parseEpisodeNumber, parseStateLedger } from './连戏与批处理门禁.mjs';

export const SHORT_SHOT_THRESHOLD_SEC = 20;

const ACTIVE_TASK_STATES = new Set(['running', 'queued', 'processing', 'pending', 'submitting', 'generating', 'submitted', 'in_progress']);
const COMPLETED_TASK_STATES = new Set(['succeeded', 'completed', 'success']);
const OIIOII_RETIRED_EMPTY_STATUSES = new Set(['cancelled_empty', 'superseded_empty']);
const OIIOII_RETIRED_GENERATED_STATUSES = new Set(['generated_deprecated', 'generated_rejected']);
export const OIIOII_RETIRED_STATUSES = new Set([
  ...OIIOII_RETIRED_EMPTY_STATUSES,
  ...OIIOII_RETIRED_GENERATED_STATUSES,
]);

export function isOiioiiRetiredEmptyStatus(status) {
  return OIIOII_RETIRED_EMPTY_STATUSES.has(String(status ?? '').trim().toLowerCase());
}

export function isOiioiiRetiredStatus(status) {
  return OIIOII_RETIRED_STATUSES.has(String(status ?? '').trim().toLowerCase());
}

export function isOiioiiGeneratedEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const rawSt = String(entry.status ?? '').trim().toLowerCase();
  if (COMPLETED_TASK_STATES.has(rawSt) || rawSt === 'generated' || rawSt.startsWith('generated_')) {
    return true;
  }
  return Boolean(
    entry.videoUrl
    || entry.resultUri
    || entry.outputUri
    || entry.remoteVideoUri
    || entry.adoptedLocalFile
    || entry.downloadedLocalFile
    || entry.localPath
  );
}

export function isOiioiiActiveTaskStatus(status) {
  return ACTIVE_TASK_STATES.has(String(status ?? '').trim().toLowerCase());
}

export function isOiioiiPendingEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const rawSt = String(entry.status ?? '').trim().toLowerCase();
  if (isOiioiiRetiredStatus(rawSt) || isOiioiiActiveTaskStatus(rawSt)) return false;
  if (rawSt === 'empty') return true;
  if (isOiioiiGeneratedEntry(entry)) return false;
  return true;
}

function isPlaceholderUri(uri) {
  return typeof uri === 'string' && /^hogi:\/\/(?:image|audio|video)\/(?:pending_|dryrun_)/iu.test(uri.trim());
}

function parseExplicitEpNum(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * 将多份派生文件先写入目标同目录临时文件，再统一原子替换；
 * 任一步骤失败时自动恢复已被覆盖的旧文件并清理新创建的临时文件与空目录。
 */
export function commitFileBatchAtomically(writes, { onBeforeCommitStep = null } = {}) {
  const uniqueTargets = new Set();
  for (const w of writes) {
    const resolved = path.resolve(w.targetPath);
    const dedupKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (uniqueTargets.has(dedupKey)) {
      throw Error(`原子落盘冲突：目标文件重复 (${resolved})`);
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      throw Error(`原子落盘拦截：目标路径是目录而非文件 (${resolved})`);
    }
    uniqueTargets.add(dedupKey);
  }

  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const createdDirs = [];
  const tempFiles = [];
  const backups = [];

  const ensureDirTracked = (dir) => {
    const missing = [];
    let cur = path.resolve(dir);
    while (!fs.existsSync(cur)) {
      missing.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (let i = missing.length - 1; i >= 0; i--) {
      fs.mkdirSync(missing[i]);
      createdDirs.push(missing[i]);
    }
  };

  const cleanupEmptyDirs = () => {
    for (let i = createdDirs.length - 1; i >= 0; i--) {
      try {
        if (fs.existsSync(createdDirs[i]) && fs.readdirSync(createdDirs[i]).length === 0) {
          fs.rmdirSync(createdDirs[i]);
        }
      } catch {
        // ignore cleanup errors on non-empty or already removed directories
      }
    }
  };

  // Phase 1: write all staged payloads to sibling temp files
  try {
    for (let idx = 0; idx < writes.length; idx++) {
      const { targetPath, content } = writes[idx];
      ensureDirTracked(path.dirname(targetPath));
      const tmpPath = `${targetPath}.derive-tmp-${stamp}-${idx}`;
      tempFiles.push({ targetPath, tmpPath });
      fs.writeFileSync(tmpPath, content, 'utf8');
    }
  } catch (err) {
    for (const tf of tempFiles) {
      try {
        if (fs.existsSync(tf.tmpPath)) fs.rmSync(tf.tmpPath, { force: true });
      } catch {}
    }
    cleanupEmptyDirs();
    throw err;
  }

  // Phase 2: backup existing targets and rename temp files into place
  try {
    for (let idx = 0; idx < tempFiles.length; idx++) {
      const { targetPath, tmpPath } = tempFiles[idx];
      if (typeof onBeforeCommitStep === 'function') {
        onBeforeCommitStep({ index: idx, targetPath, tmpPath });
      }
      const existed = fs.existsSync(targetPath);
      let backupPath = null;
      if (existed) {
        backupPath = `${targetPath}.derive-bak-${stamp}-${idx}`;
        fs.renameSync(targetPath, backupPath);
      }
      backups.push({ targetPath, backupPath, existed });
      fs.renameSync(tmpPath, targetPath);
    }
  } catch (err) {
    for (let i = backups.length - 1; i >= 0; i--) {
      const b = backups[i];
      try {
        if (fs.existsSync(b.targetPath)) fs.rmSync(b.targetPath, { force: true });
      } catch {}
      if (b.existed && b.backupPath && fs.existsSync(b.backupPath)) {
        try {
          fs.renameSync(b.backupPath, b.targetPath);
        } catch {}
      }
    }
    for (const tf of tempFiles) {
      try {
        if (fs.existsSync(tf.tmpPath)) fs.rmSync(tf.tmpPath, { force: true });
      } catch {}
    }
    cleanupEmptyDirs();
    throw err;
  }

  // Phase 3: remove backup copies after full batch commit
  for (const b of backups) {
    if (b.backupPath) {
      try {
        if (fs.existsSync(b.backupPath)) fs.rmSync(b.backupPath, { force: true });
      } catch {}
    }
  }
}

/**
 * 唯一 `< 20s` 双端平台分流裁决函数（消除 `<= 19s` 与 `< 20s` 的多处阈值裂缝）。
 */
export function routeVideoShotPlatform(arg = {}) {
  const opts = typeof arg === 'number' ? { duration: arg } : (arg || {});
  const {
    duration,
    targetChannel = null,
    allowShortInToonflow = false,
    enableOiioii = true,
    shortThresholdSec = SHORT_SHOT_THRESHOLD_SEC,
  } = opts;
  const dur = Number(duration);
  const cleanChannel = targetChannel ? String(targetChannel).trim().toLowerCase() : '';
  if (!enableOiioii) return 'toonflow';
  if (cleanChannel && cleanChannel !== 'oiioii' && cleanChannel !== 'oiioii_magi2') return cleanChannel === 'toonflow_seedance25' ? 'toonflow' : cleanChannel;
  if (allowShortInToonflow) return 'toonflow';
  if (Number.isFinite(dur) && dur > 0 && dur < shortThresholdSec) return 'oiioii';
  return 'toonflow';
}

/**
 * 统一判定 Toonflow 视频节点是否处于在途生成（running/queued/processing/pending）或已出片态。
 */
export function inspectToonflowNodeLifecycle(node) {
  const rawState = String(node?.data?.mediaTask?.status ?? node?.data?.mediaTask?.state ?? '').trim().toLowerCase();
  const inFlight = ACTIVE_TASK_STATES.has(rawState);
  const hasGenerated = Boolean(node?.data?.outputs?.video?.value?.url || COMPLETED_TASK_STATES.has(rawState));
  return { state: rawState || 'idle', rawStatus: rawState || 'idle', inFlight, hasGenerated };
}

function extractVgSegToken(labelOrId) {
  const raw = String(labelOrId ?? '').trim();
  if (!raw) return '';
  const parts = raw.split(/[｜|]/u).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*$/iu.test(part)) return part;
  }
  for (const part of parts) {
    const m = part.match(/^((?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*)/iu);
    if (m) return m[1];
  }
  return (parts[0] || raw).split(/\s+/u)[0].trim();
}

function normalizeSlash(p) {
  return String(p ?? '').replace(/\\/g, '/').trim();
}

function sha256Str(text) {
  return SHA(Buffer.from(String(text ?? '').replace(/\r\n/g, '\n'), 'utf8'));
}

/**
 * 根据参考素材顺序（image/audio/video）在 Toonflow `{{ref k}}` 与 OiiOii `@图片i/@音频j/@视频k` 之间做确定性互转。
 */
export function compileDualPlatformPrompts(rawPrompt, refs = []) {
  const normPrompt = String(rawPrompt ?? '').replace(/\r\n/g, '\n');
  const mediaRefs = (refs || []).filter(r => r && r.mediaType !== 'text');
  const counts = { image: 0, audio: 0, video: 0 };
  const slotToTag = new Map();
  const tagToSlot = new Map();
  const prefixByType = { image: '@图片', audio: '@音频', video: '@视频' };

  mediaRefs.forEach((r, idx) => {
    const slotNo = idx + 1;
    const mType = r.mediaType === 'audio' ? 'audio' : (r.mediaType === 'video' ? 'video' : 'image');
    counts[mType] += 1;
    const tag = `${prefixByType[mType]}${counts[mType]}`;
    slotToTag.set(slotNo, tag);
    tagToSlot.set(tag, `{{ref ${slotNo}}}`);
  });

  const toonflowPrompt = normPrompt.replace(/@(?:图片|音频|视频)\d+/gu, m => tagToSlot.get(m) ?? m);
  const oiioiiPrompt = toonflowPrompt.replace(/\{\{ref\s+(\d+)\}\}/gu, (full, n) => slotToTag.get(Number(n)) ?? full);

  return {
    toonflowPrompt,
    toonflowSha256: sha256Str(toonflowPrompt),
    oiioiiPrompt,
    oiioiiSha256: sha256Str(oiioiiPrompt),
  };
}

function normalizeManifestShot(rawShot, fallbackEp = null, ownerTag = '') {
  if (!rawShot || typeof rawShot !== 'object') {
    throw Error(`采用镜头清单项须为对象 (${ownerTag})`);
  }
  const seg = String(rawShot.seg ?? rawShot.镜号 ?? rawShot.段号 ?? '').trim();
  if (!seg) throw Error(`采用镜头清单项缺少 seg/镜号 (${ownerTag})`);
  const duration = Number(rawShot.duration ?? rawShot.时长 ?? rawShot.时长秒);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw Error(`采用镜头 ${seg} (${ownerTag}) 缺少合法正数时长 duration`);
  }
  const prompt = String(rawShot.prompt ?? rawShot.提示词 ?? rawShot.画面 ?? '').replace(/\r\n/g, '\n');
  if (!prompt.trim()) {
    throw Error(`采用镜头 ${seg} (${ownerTag}) 提示词正文不能为空`);
  }
  const refs = (Array.isArray(rawShot.refs) ? rawShot.refs : []).map((ref, idx) => {
    const rel = normalizeSlash(ref.rel ?? ref.file ?? ref.path ?? '');
    const ext = path.posix.extname(rel).toLowerCase();
    const inferredType = /\.(?:wav|mp3|m4a|flac|ogg)$/iu.test(ext)
      ? 'audio'
      : (/\.(?:mp4|mov|webm|mkv)$/iu.test(ext) ? 'video' : 'image');
    return {
      slot: idx + 1,
      mediaType: ref.mediaType || inferredType,
      rel,
      sha256: ref.sha256 || null,
      asset_id: ref.asset_id || null,
      version: ref.version || null,
    };
  });
  const epNum = parseEpisodeNumber(seg) ?? parseEpisodeNumber(rawShot.ep ?? fallbackEp ?? '');
  const dual = compileDualPlatformPrompts(prompt, refs);
  return {
    seg,
    title: String(rawShot.title ?? rawShot.标题 ?? seg).trim(),
    ep: rawShot.ep || fallbackEp || (epNum !== null ? `EP${String(epNum).padStart(2, '0')}` : null),
    epNum,
    duration,
    ratio: String(rawShot.ratio ?? '16:9'),
    resolution: String(rawShot.resolution ?? (duration >= SHORT_SHOT_THRESHOLD_SEC ? '720p' : '1080p')),
    model: rawShot.model ?? null,
    targetChannel: rawShot.targetChannel ?? rawShot.channel ?? null,
    allowShortInToonflow: Boolean(rawShot.allowShortInToonflow || rawShot.allowShortSeedance),
    prompt,
    promptSha256: rawShot.promptSha256 || sha256Str(prompt),
    toonflowPrompt: dual.toonflowPrompt,
    toonflowSha256: dual.toonflowSha256,
    oiioiiPrompt: dual.oiioiiPrompt,
    oiioiiSha256: dual.oiioiiSha256,
    refs,
    ownerTag,
  };
}

function validatePrevEpisodeStateBinding({
  ctx,
  ownerTag,
  ownerKind = '分集',
  epLabel,
  epNum,
  refs = [],
  data = {},
  adoptedStates = [],
}) {
  const errors = [];
  const stateRefs = (refs || []).filter(ref => /-STATE-\d+$/iu.test(String(ref?.asset_id || '')));
  if (epNum !== null && epNum > 1 && stateRefs.length === 0) {
    const curStateDesc = adoptedStates.map(s => `${s.资产编号}@${s.版本号}`).join(', ') || '项目尚未登记采用 STATE';
    errors.push(`已采用非首集${ownerKind} ${ownerTag}（${epLabel}）未在 refs 中绑定前集末态 STATE 状态台账（当前采用：${curStateDesc}）`);
  }
  const declaredPrevId = data?.prev_state?.asset_id || data?.prev_state_asset || null;
  const declaredPrevVer = data?.prev_state?.version || data?.prev_state_version || null;
  if (declaredPrevId && declaredPrevVer) {
    const hasMatchingRef = stateRefs.some(
      r => r.asset_id === declaredPrevId && r.version === declaredPrevVer,
    );
    if (!hasMatchingRef) {
      errors.push(`已采用${ownerKind} ${ownerTag} 声明的 prev_state (${declaredPrevId}@${declaredPrevVer}) 未在 refs 中同步绑定`);
    }
  }
  let hasPrevEpisodeStateCoverage = false;
  let checkedValidStateRef = false;
  for (const sRef of stateRefs) {
    const curState = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(sRef.asset_id);
    if (!curState || curState.版本号 !== sRef.version) {
      errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 版本 (${sRef.asset_id}@${sRef.version}) 与当前采用 (${curState?.版本号 ?? '未采用'}) 不一致`);
      continue;
    }
    checkedValidStateRef = true;
    if (epNum !== null && epNum > 1) {
      const expectedPrevEp = epNum - 1;
      try {
        const stateSnap = 精确版本(ctx, sRef.asset_id, sRef.version);
        const sData = stateSnap.body?.data || {};
        let stateText = typeof sData.content === 'string' ? sData.content : '';
        if (!stateText && sData.source_file) {
          const diskStateAbs = 本地路径(ctx.dir, sData.source_file);
          if (!fs.existsSync(diskStateAbs)) {
            errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 磁盘文件缺失 (${sRef.asset_id}@${sRef.version}): ${sData.source_file}`);
            continue;
          }
          if (sData.sha256 && 文件摘要(diskStateAbs).sha256 !== sData.sha256) {
            errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 磁盘哈希与冻结快照漂移 (${sRef.asset_id}@${sRef.version}): ${sData.source_file}`);
            continue;
          }
          stateText = fs.readFileSync(diskStateAbs, 'utf8');
        }
        if (stateText.trim()) {
          const parsedState = parseStateLedger(stateText);
          if (!parsedState.ok) {
            errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 台账校验未通过 (${sRef.asset_id}@${sRef.version}): ${parsedState.errors.join('；')}`);
          } else if (parsedState.rows.some(row => row.epNum === expectedPrevEp && !row.isPreFilled)) {
            hasPrevEpisodeStateCoverage = true;
          }
        } else {
          const jsonEp = parseExplicitEpNum(sData.epNum)
            ?? parseEpisodeNumber(sData.episode ?? sData.ep ?? '');
          if (jsonEp === expectedPrevEp) {
            hasPrevEpisodeStateCoverage = true;
          }
        }
      } catch (err) {
        errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 快照读取失败 (${sRef.asset_id}@${sRef.version}): ${err.message}`);
      }
    }
  }
  if (epNum !== null && epNum > 1 && checkedValidStateRef && !hasPrevEpisodeStateCoverage) {
    const prevLabel = `EP${String(epNum - 1).padStart(2, '0')}`;
    const boundDesc = stateRefs.map(r => `${r.asset_id}@${r.version}`).join(', ');
    errors.push(
      `已采用非首集${ownerKind} ${ownerTag}（${epLabel}）绑定的前集末态 STATE (${boundDesc}) 中缺少上一集 ${prevLabel}（第${epNum - 1}集）的有效集末状态记录`,
    );
  }
  return errors;
}

/**
 * 从 SQLite `采用` 表与 `冻结快照/` 读取当前已采用的分集（EP）与独立镜头（SHOT）清单。
 */
export function loadAdoptedEpisodeManifests(ctx, { episodeFilter = null } = {}) {
  const adoptedRows = ctx.db.prepare(`
    SELECT c.资产编号, c.版本号, a.类型, a.标题
    FROM 采用 c
    JOIN 资产 a ON a.编号 = c.资产编号
    WHERE a.类型 IN ('EP', 'SHOT')
    ORDER BY c.资产编号
  `).all();

  const epRows = adoptedRows.filter(r => r.类型 === 'EP');
  const shotRows = adoptedRows.filter(r => r.类型 === 'SHOT');
  const adoptedStates = ctx.db.prepare(`
    SELECT c.资产编号, c.版本号
    FROM 采用 c
    JOIN 资产 a ON a.编号 = c.资产编号
    WHERE a.类型 = 'STATE'
    ORDER BY c.资产编号
  `).all();
  const shotSnapById = new Map();
  for (const sr of shotRows) {
    shotSnapById.set(sr.资产编号, { row: sr, snap: 精确版本(ctx, sr.资产编号, sr.版本号) });
  }

  const consumedShotIds = new Set();
  const episodes = [];
  const bindingErrors = [];

  for (const er of epRows) {
    const ownerTag = `${er.资产编号}@${er.版本号}`;
    const snap = 精确版本(ctx, er.资产编号, er.版本号);
    const data = snap.body?.data || {};
    const epLabel = String(data.episode ?? data.ep ?? er.标题 ?? er.资产编号).trim();
    const epNum = parseExplicitEpNum(data.epNum)
      ?? parseEpisodeNumber(epLabel)
      ?? parseEpisodeNumber(er.标题);
    const epBindingErrors = [];

    if (episodeFilter && !matchesEpisodeFilter(epLabel, er.标题, episodeFilter)) {
      for (const ref of snap.body?.refs || []) {
        if (shotSnapById.has(ref?.asset_id)) consumedShotIds.add(ref.asset_id);
      }
      continue;
    }

    // 校验绑定的定稿剧本哈希（若声明了 data.script）
    if (data.script?.path) {
      const scriptRel = normalizeSlash(data.script.path);
      const scriptAbs = 本地路径(ctx.dir, scriptRel);
      if (!fs.existsSync(scriptAbs)) {
        epBindingErrors.push(`已采用分集 ${ownerTag} 绑定的定稿剧本缺失: ${scriptRel}`);
      } else if (data.script.sha256) {
        const curSha = 文件摘要(scriptAbs).sha256;
        if (curSha !== data.script.sha256) {
          epBindingErrors.push(`已采用分集 ${ownerTag} 绑定的剧本与磁盘发生漂移: ${scriptRel} (${curSha.slice(0, 12)} != ${String(data.script.sha256).slice(0, 12)})`);
        }
      }
    }

    // 校验前集末态引用（非首集必须绑定已采用的 STATE 状态台账，且须包含对应上一集的有效集末状态）
    epBindingErrors.push(
      ...validatePrevEpisodeStateBinding({
        ctx,
        ownerTag,
        ownerKind: '分集',
        epLabel,
        epNum,
        refs: snap.body?.refs || [],
        data,
        adoptedStates,
      }),
    );

    const shots = [];
    if (Array.isArray(data.shots) && data.shots.length > 0) {
      for (const sh of data.shots) {
        shots.push(normalizeManifestShot(sh, epLabel, ownerTag));
      }
    }
    for (const ref of snap.body?.refs || []) {
      if (!shotSnapById.has(ref?.asset_id)) continue;
      consumedShotIds.add(ref.asset_id);
      const { row: sr, snap: sSnap } = shotSnapById.get(ref.asset_id);
      if (sr.版本号 !== ref.version) {
        epBindingErrors.push(`已采用分集 ${ownerTag} 引用的镜头 ${ref.asset_id}@${ref.version} 与当前采用 ${sr.版本号} 不一致`);
        continue;
      }
      const sData = sSnap.body?.data || {};
      if (!shots.some(existing => existing.seg === (sData.seg || sr.标题))) {
        shots.push(normalizeManifestShot({
          seg: sData.seg || sr.标题,
          duration: sData.duration ?? sData.时长,
          resolution: sData.resolution,
          ratio: sData.ratio,
          model: sData.model,
          targetChannel: sData.targetChannel,
          allowShortInToonflow: sData.allowShortInToonflow,
          prompt: sData.prompt ?? [sData.画面, sData.声音].filter(Boolean).join('\n'),
          refs: (sData.refs || sSnap.body?.refs || []).filter(x => x.file || x.rel),
        }, epLabel, `${sr.资产编号}@${sr.版本号}`));
      }
    }

    if (shots.length === 0) {
      epBindingErrors.push(`已采用分集 ${ownerTag} 未包含任何镜头清单（data.shots 为空且未引用已采用 SHOT 资产）`);
    }

    bindingErrors.push(...epBindingErrors);
    episodes.push({
      assetId: er.资产编号,
      version: er.版本号,
      ownerTag,
      episode: epLabel,
      epNum,
      canvasFile: data.canvas_file ? normalizeSlash(data.canvas_file) : null,
      oiioiiDir: data.oiioii_dir ? normalizeSlash(data.oiioii_dir) : null,
      prevState: data.prev_state || null,
      script: data.script || null,
      shots,
      bindingErrors: epBindingErrors,
    });
  }

  // 兼容未挂在 EP 下但已单独采用的 SHOT 资产（非首集独立镜头同样须绑定前集末态 STATE）
  const standaloneShots = [];
  for (const [shotId, { row: sr, snap: sSnap }] of shotSnapById.entries()) {
    if (consumedShotIds.has(shotId)) continue;
    const sData = sSnap.body?.data || {};
    const segCandidate = String(sData.seg || sr.标题 || shotId).trim();
    const standaloneEpFallback = sData.episode ?? sData.ep ?? null;
    if (episodeFilter && !matchesEpisodeFilter(segCandidate, standaloneEpFallback || sr.标题, episodeFilter)) continue;
    const normalizedShot = normalizeManifestShot({
      seg: segCandidate,
      duration: sData.duration ?? sData.时长 ?? 6,
      resolution: sData.resolution,
      ratio: sData.ratio,
      model: sData.model,
      targetChannel: sData.targetChannel,
      allowShortInToonflow: sData.allowShortInToonflow,
      prompt: sData.prompt ?? [sData.画面, sData.声音].filter(Boolean).join('\n'),
      refs: (sData.refs || sSnap.body?.refs || []).filter(x => x.file || x.rel),
    }, standaloneEpFallback, `${sr.资产编号}@${sr.版本号}`);
    const standaloneEpNum = parseExplicitEpNum(sData.epNum) ?? normalizedShot.epNum;
    bindingErrors.push(
      ...validatePrevEpisodeStateBinding({
        ctx,
        ownerTag: `${sr.资产编号}@${sr.版本号}`,
        ownerKind: '独立镜头',
        epLabel: normalizedShot.ep || segCandidate,
        epNum: standaloneEpNum,
        refs: sSnap.body?.refs || [],
        data: sData,
        adoptedStates,
      }),
    );
    standaloneShots.push(normalizedShot);
  }

  const allShots = [
    ...episodes.flatMap(ep => ep.shots),
    ...standaloneShots,
  ];
  const verifiedVersions = [
    ...episodes.map(ep => ep.ownerTag),
    ...standaloneShots.map(s => s.ownerTag),
  ];

  return {
    episodeFilter: episodeFilter || null,
    adoptedEpCount: epRows.length,
    adoptedShotCount: shotRows.length,
    episodes,
    standaloneShots,
    allShots,
    verifiedVersions: [...new Set(verifiedVersions)],
    bindingErrors,
  };
}

function loadOiioiiPromptsBySeg(toonsDir, oiioiiDir) {
  const byScoped = new Map();
  const unscopedBySeg = new Map();
  const allRecords = [];
  const duplicateErrors = [];
  const dirs = [];
  if (oiioiiDir && fs.existsSync(oiioiiDir)) dirs.push(oiioiiDir);
  if (toonsDir && fs.existsSync(toonsDir)) {
    for (const ent of fs.readdirSync(toonsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^(?:oiioii|magi)/iu.test(ent.name)) continue;
      if (/归档|历史|备份|淘汰|废弃/iu.test(ent.name)) continue;
      const abs = path.join(toonsDir, ent.name);
      if (!dirs.some(d => path.resolve(d) === path.resolve(abs))) dirs.push(abs);
    }
  }
  for (const dir of dirs) {
    const drPath = path.join(dir, 'oiioii_drafts_result.json');
    const compPath = path.join(dir, 'oiioii_composition.json');
    const cachePath = path.join(dir, 'oiioii_upload_cache.json');
    if (!fs.existsSync(drPath)) continue;
    let dr;
    let comp = null;
    let cache = {};
    try {
      dr = JSON.parse(fs.readFileSync(drPath, 'utf8'));
      if (fs.existsSync(compPath)) comp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
      if (fs.existsSync(cachePath)) cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {
      continue;
    }
    const revCache = new Map(Object.entries(cache || {}).map(([rel, uri]) => [uri, normalizeSlash(rel)]));
    const compByCid = new Map((comp?.nodes || []).map(n => [n?.client_id, n]));
    const dirName = path.basename(dir);
    const dirEp = parseEpisodeNumber(dirName);
    for (const m of dr?.mapping || []) {
      if (!m || isOiioiiRetiredStatus(m.status)) continue;
      const seg = String(m.seg || '').trim();
      if (!seg) continue;
      const cNode = m.client_id ? compByCid.get(m.client_id) : null;
      const prompt = String(cNode?.prompt ?? '');
      const epNum = parseEpisodeNumber(seg) ?? parseEpisodeNumber(m.ep || '') ?? dirEp;
      const refLocalPaths = Array.isArray(m.refLocalPaths)
        ? m.refLocalPaths.map(normalizeSlash)
        : (Array.isArray(m.refUris) ? m.refUris.map(u => revCache.get(u) || '').filter(Boolean) : []);
      const rec = {
        _key: `${dirName}::${m.client_id || seg}`,
        seg,
        epNum,
        duration: Number(m.duration),
        prompt,
        promptSha256: sha256Str(prompt),
        refLocalPaths,
        sourceDir: dirName,
      };
      allRecords.push(rec);
      if (epNum !== null) {
        const sk = `ep${epNum}::${seg}`;
        if (byScoped.has(sk)) {
          duplicateErrors.push(`OiiOii 清单存在重复分段 [${sk}]：${byScoped.get(sk).sourceDir} 与 ${dirName}`);
        } else {
          byScoped.set(sk, rec);
        }
      } else if (unscopedBySeg.has(seg)) {
        duplicateErrors.push(`OiiOii 清单存在重复未分集分段 [${seg}]：${unscopedBySeg.get(seg).sourceDir} 与 ${dirName}`);
      } else {
        unscopedBySeg.set(seg, rec);
      }
    }
  }
  return { byScoped, unscopedBySeg, allRecords, duplicateErrors };
}

/**
 * 从已采用版本的镜头清单起查，逐条核对每个镜头的实际平台去向、时长、提示词哈希与绑定素材；
 * 同时反向核验工作区不存在未登记采用的偷跑视频节点/分段。
 */
export function verifyAdoptedShotsAgainstTargets({
  ctx,
  totalAdoptedCount = 0,
  manifests,
  toonsDir,
  oiioiiDir = null,
  syncReport,
  syncPolicy = {},
}) {
  const errors = [...(manifests.bindingErrors || [])];
  const verifiedShots = [];

  if (manifests.adoptedEpCount === 0 && manifests.adoptedShotCount === 0) {
    errors.push(
      `主源缺少已采用的分集/镜头清单（当前采用资产 ${totalAdoptedCount} 条，EP=0、SHOT=0）：同步门禁必须从已采用版本的镜头清单起查，禁止在未冻结采用本集镜头清单时放行！`,
    );
    return { ok: false, errors, verifiedVersions: [], verifiedShots: [] };
  }

  if (manifests.allShots.length === 0) {
    errors.push('当前筛选范围内未命中任何已采用分集/镜头记录，无法签发手点绿灯。');
    return { ok: false, errors, verifiedVersions: manifests.verifiedVersions, verifiedShots: [] };
  }

  const enableOiioii = syncPolicy.enableOiiOii !== false;
  const tfByScoped = new Map();
  const tfUnscopedBySeg = new Map();
  const allTfRecords = [];
  for (const vg of syncReport?.Toonflow明细 || []) {
    const ep = parseEpisodeNumber(vg.seg) ?? vg.epNum ?? null;
    const rec = { ...vg, epNum: ep, _key: `${vg.canvas}::${vg.nodeId || vg.seg}` };
    allTfRecords.push(rec);
    if (ep !== null) {
      const sk = `ep${ep}::${vg.seg}`;
      if (tfByScoped.has(sk)) {
        errors.push(`Toonflow 活跃画布存在重复视频分段 [${sk}]：${tfByScoped.get(sk).canvas} 与 ${vg.canvas}`);
      } else {
        tfByScoped.set(sk, rec);
      }
    } else if (tfUnscopedBySeg.has(vg.seg)) {
      errors.push(`Toonflow 活跃画布存在重复未分集视频分段 [${vg.seg}]：${tfUnscopedBySeg.get(vg.seg).canvas} 与 ${vg.canvas}`);
    } else {
      tfUnscopedBySeg.set(vg.seg, rec);
    }
  }
  const oiioiiIdx = loadOiioiiPromptsBySeg(toonsDir, oiioiiDir);
  if (enableOiioii && oiioiiIdx.duplicateErrors.length > 0) {
    errors.push(...oiioiiIdx.duplicateErrors);
  }

  const matchedTfKeys = new Set();
  const matchedOiKeys = new Set();

  const findUniqueBySeg = (records, seg) => {
    const hits = records.filter(r => r.seg === seg);
    return hits.length === 1 ? hits[0] : null;
  };

  for (const shot of manifests.allShots) {
    const expectedTarget = routeVideoShotPlatform({
      duration: shot.duration,
      targetChannel: shot.targetChannel,
      allowShortInToonflow: shot.allowShortInToonflow,
      enableOiioii,
    });
    const tfHit = shot.epNum !== null
      ? (tfByScoped.get(`ep${shot.epNum}::${shot.seg}`) ?? tfUnscopedBySeg.get(shot.seg) ?? null)
      : (tfUnscopedBySeg.get(shot.seg) ?? findUniqueBySeg(allTfRecords, shot.seg));
    const oiHit = shot.epNum !== null
      ? (oiioiiIdx.byScoped.get(`ep${shot.epNum}::${shot.seg}`) ?? oiioiiIdx.unscopedBySeg.get(shot.seg) ?? null)
      : (oiioiiIdx.unscopedBySeg.get(shot.seg) ?? findUniqueBySeg(oiioiiIdx.allRecords, shot.seg));
    if (tfHit) matchedTfKeys.add(tfHit._key);
    if (oiHit) matchedOiKeys.add(oiHit._key);

    if (expectedTarget === 'toonflow') {
      if (!tfHit) {
        const wrongHint = oiHit ? '（实际却落入了 OiiOii 清单）' : '（Toonflow 活跃画布中未找到该节点）';
        errors.push(`已采用镜头缺失去向阻断 [${shot.ownerTag} :: ${shot.seg}]：应路由至 Toonflow (${shot.duration}s)${wrongHint}`);
        continue;
      }
      if (oiHit) {
        errors.push(`已采用镜头双端重复阻断 [${shot.ownerTag} :: ${shot.seg}]：同时存在于 Toonflow (${tfHit.canvas}) 与 OiiOii (${oiHit.sourceDir})`);
        continue;
      }
      if (Number(tfHit.duration) !== Number(shot.duration)) {
        errors.push(`已采用镜头时长漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.duration}s != Toonflow 画布 (${tfHit.canvas})=${tfHit.duration}s`);
        continue;
      }
      if (tfHit.promptHash !== shot.toonflowSha256 && tfHit.promptHash !== shot.promptSha256) {
        errors.push(`已采用镜头提示词漂移 [${shot.ownerTag} :: ${shot.seg}]：Toonflow 画布 (${tfHit.canvas}) 提示词哈希与采用快照不一致`);
        continue;
      }
      if (tfHit.refCount !== shot.refs.length) {
        errors.push(`已采用镜头参考素材数漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.refs.length} != Toonflow 画布=${tfHit.refCount}`);
        continue;
      }
      const expectedTfRels = shot.refs.map(r => r.rel).filter(Boolean);
      const actualTfRels = Array.isArray(tfHit.refPaths) ? tfHit.refPaths.map(normalizeSlash) : null;
      if (actualTfRels && (actualTfRels.length !== expectedTfRels.length || expectedTfRels.some((rel, idx) => actualTfRels[idx] !== rel))) {
        errors.push(`已采用镜头参考素材漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=[${expectedTfRels.join(', ')}] != Toonflow 画布 (${tfHit.canvas})=[${actualTfRels.join(', ')}]`);
        continue;
      }
      verifiedShots.push({
        seg: shot.seg,
        采用版本: shot.ownerTag,
        去向: 'toonflow',
        画布或目录: tfHit.canvas,
        时长秒: shot.duration,
        提示词SHA256: tfHit.promptHash,
      });
    } else if (expectedTarget === 'oiioii') {
      if (!oiHit) {
        const wrongHint = tfHit ? `（实际却滞留在 Toonflow 画布 ${tfHit.canvas}）` : '（OiiOii 清单中未找到该分段）';
        errors.push(`已采用镜头缺失去向阻断 [${shot.ownerTag} :: ${shot.seg}]：应路由至 OiiOii (${shot.duration}s < ${SHORT_SHOT_THRESHOLD_SEC}s)${wrongHint}`);
        continue;
      }
      if (tfHit) {
        errors.push(`已采用镜头双端重复阻断 [${shot.ownerTag} :: ${shot.seg}]：同时存在于 OiiOii (${oiHit.sourceDir}) 与 Toonflow (${tfHit.canvas})`);
        continue;
      }
      if (Number(oiHit.duration) !== Number(shot.duration)) {
        errors.push(`已采用镜头时长漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.duration}s != OiiOii 清单=${oiHit.duration}s`);
        continue;
      }
      if (oiHit.promptSha256 !== shot.oiioiiSha256 && oiHit.promptSha256 !== shot.promptSha256) {
        errors.push(`已采用镜头提示词漂移 [${shot.ownerTag} :: ${shot.seg}]：OiiOii 清单 (${oiHit.sourceDir}) 提示词哈希与采用快照不一致`);
        continue;
      }
      const expectedOiRels = shot.refs.map(r => r.rel).filter(Boolean);
      if (
        (expectedOiRels.length > 0 || oiHit.refLocalPaths.length > 0)
        && (oiHit.refLocalPaths.length !== expectedOiRels.length || expectedOiRels.some((rel, idx) => oiHit.refLocalPaths[idx] !== rel))
      ) {
        errors.push(`已采用镜头参考附件漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=[${expectedOiRels.join(', ')}] != OiiOii 清单=[${oiHit.refLocalPaths.join(', ')}]`);
        continue;
      }
      verifiedShots.push({
        seg: shot.seg,
        采用版本: shot.ownerTag,
        去向: 'oiioii',
        画布或目录: oiHit.sourceDir,
        时长秒: shot.duration,
        提示词SHA256: oiHit.promptSha256,
      });
    }

    // 校验本地参考素材磁盘字节完整性（若采用清单记录了素材 sha256）
    for (const ref of shot.refs) {
      if (!ref.rel || !toonsDir) continue;
      const absRef = path.isAbsolute(ref.rel) ? ref.rel : path.resolve(toonsDir, ref.rel);
      if (!fs.existsSync(absRef)) {
        errors.push(`已采用镜头素材缺失 [${shot.ownerTag} :: ${shot.seg}]：找不到 ${ref.rel}`);
      } else if (ref.sha256 && 文件摘要(absRef).sha256 !== ref.sha256) {
        errors.push(`已采用镜头素材字节漂移 [${shot.ownerTag} :: ${shot.seg}]：${ref.rel} 磁盘哈希与采用快照不一致`);
      }
    }
  }

  // 反向全覆盖核验：拦截工作区中未登记采用的活跃视频节点或 OiiOii 分段偷跑（无集号孤立项在 --集 筛选下同样拦截）
  const epFilter = manifests.episodeFilter;
  for (const vg of allTfRecords) {
    if (matchedTfKeys.has(vg._key)) continue;
    const inScope = !epFilter
      || vg.epNum === null
      || matchesEpisodeFilter(`EP${vg.epNum}`, vg.canvas, epFilter);
    if (inScope) {
      errors.push(`未采用镜头滞留/偷跑阻断 [Toonflow ${vg.canvas} :: ${vg.seg}]：工作区存在未绑定到任何当前采用 EP/SHOT 版本的视频节点！`);
    }
  }
  if (enableOiioii) {
    for (const rec of oiioiiIdx.allRecords) {
      if (matchedOiKeys.has(rec._key)) continue;
      const inScope = !epFilter
        || rec.epNum === null
        || matchesEpisodeFilter(`EP${rec.epNum}`, rec.sourceDir, epFilter);
      if (inScope) {
        errors.push(`未采用镜头滞留/偷跑阻断 [OiiOii ${rec.sourceDir} :: ${rec.seg}]：工作区存在未绑定到任何当前采用 EP/SHOT 版本的分段！`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    verifiedVersions: manifests.verifiedVersions,
    verifiedShots,
  };
}

/**
 * 从单一已采用分集快照（`当前引用`）单向派生 Toonflow 画布、OiiOii 清单与手点交接单。
 * 若目标 Toonflow 画布已存在：绝不触碰任何在途（running/queued/processing/pending）或已出片节点，且覆盖前强制核对写前校验。
 */
export function 派生采用分集产物(ctx, r = {}) {
  const assetId = String(r.资产 ?? r.资产编号 ?? '').trim();
  if (!assetId) throw Error('请通过 --资产 指定已采用的分集资产编号（如 PJ001-EP-001）。');
  const adoptedRow = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(assetId);
  if (!adoptedRow) throw Error(`所选分集资产尚未采用：${assetId}`);
  const ver = r.版本 ? String(r.版本).trim() : adoptedRow.版本号;
  if (ver !== adoptedRow.版本号) {
    throw Error(`只能从当前采用版本派生（${assetId} 当前采用 ${adoptedRow.版本号}，请求版本 ${ver}）`);
  }
  const snap = 当前引用(ctx, assetId, ver);
  if (snap.body?.type !== 'EP') throw Error(`派生源须为 EP 类型资产，实际为 ${snap.body?.type}`);

  const manifests = loadAdoptedEpisodeManifests(ctx);
  const epManifest = manifests.episodes.find(e => e.assetId === assetId && e.version === ver);
  if (!epManifest) throw Error(`未能加载已采用分集清单：${assetId}@${ver}`);
  if (epManifest.bindingErrors?.length > 0) {
    throw Error(`采用分集绑定校验未通过：${epManifest.bindingErrors.join('；')}`);
  }

  const syncPolicy = 读取项目同步规则(ctx.dir, { strict: true });
  const toonsDir = r.工作区
    ? (path.isAbsolute(r.工作区) ? r.工作区 : 本地路径(ctx.dir, r.工作区))
    : path.join(ctx.dir, '生产过程', '制作准备', 'Toonflow工作区');

  const enableOiioii = r.纯Toonflow
    ? false
    : (r.OiiOii目录 ? true : syncPolicy.enableOiiOii !== false);
  if (r.纯Toonflow && syncPolicy.enableOiiOii !== false) {
    const conflictSegs = epManifest.shots
      .filter(sh => routeVideoShotPlatform({
        duration: sh.duration,
        targetChannel: sh.targetChannel,
        allowShortInToonflow: sh.allowShortInToonflow,
        enableOiioii: true,
      }) === 'oiioii')
      .map(sh => `${sh.seg}(${sh.duration}s)`);
    if (conflictSegs.length > 0) {
      throw Error(
        `--纯Toonflow 与项目配置/同步规则.json 冲突：当前项目未设置 "enableOiiOii": false，${conflictSegs.join('、')} 按双端规则应走 OiiOii，强行派生到 Toonflow 将导致 sync --check 失败。请先在 配置/同步规则.json 显式配置 "enableOiiOii": false，或为特例镜头声明 allowShortInToonflow: true。`,
      );
    }
  }
  const toonflowShots = [];
  const oiioiiShots = [];
  for (const sh of epManifest.shots) {
    const dest = routeVideoShotPlatform({
      duration: sh.duration,
      targetChannel: sh.targetChannel,
      allowShortInToonflow: sh.allowShortInToonflow,
      enableOiioii,
    });
    if (dest === 'oiioii') oiioiiShots.push(sh);
    else toonflowShots.push(sh);
  }

  const allowOverwriteGenerated = Boolean(r.允许改已出片 || r.允许覆盖已出片);

  // 0. 落盘前先完成全部输出路径合法性校验（防止中途路径非法留下半套产物）
  const epTag = epManifest.epNum !== null ? `第${epManifest.epNum}集` : epManifest.episode;
  const canvasRel = normalizeSlash(
    r.画布文件 || epManifest.canvasFile || `${String(10 + (epManifest.epNum || 1)).padStart(2, '0')} 制作｜正剧${epTag}.json`,
  );
  const canvasAbs = 安全输出路径(toonsDir, canvasRel);
  const oiDir = r.OiiOii目录
    ? (path.isAbsolute(r.OiiOii目录) ? r.OiiOii目录 : 安全输出路径(ctx.dir, r.OiiOii目录))
    : 安全输出路径(toonsDir, epManifest.oiioiiDir || `OiiOii_${epManifest.episode}`);
  const handoffRel = r.输出交接单 || `生产过程/制作准备/${epManifest.episode}_派生手点交接单.md`;
  const handoffAbs = 安全输出路径(ctx.dir, handoffRel);
  const handoffDir = path.dirname(handoffAbs);

  // 1a. 预校验已存在 Toonflow 画布（在途节点拒绝破坏，已出片节点受保护，写盘前强制过写前哈希校验）
  const canvasExisted = fs.existsSync(canvasAbs);
  let existingCanvas = null;
  const existingGeneratedBySeg = new Map();
  const existingVgBySeg = new Map();
  if (canvasExisted) {
    existingCanvas = JSON.parse(fs.readFileSync(canvasAbs, 'utf8'));
    const inFlightNodes = (existingCanvas.nodes || []).filter(n => inspectToonflowNodeLifecycle(n).inFlight);
    if (inFlightNodes.length > 0) {
      throw Error(`目标画布 ${canvasRel} 存在 ${inFlightNodes.length} 个在途生成节点（${inFlightNodes.map(n => n.id).join(', ')}），拒绝覆盖！`);
    }
    if (!r.内存画布) {
      throw Error(`目标 Toonflow 画布 ${canvasRel} 已存在，覆盖写盘前必须通过 --内存画布 提供 MCP 读回快照完成写前哈希校验！`);
    }
    const rawMem = typeof r.内存画布 === 'string'
      ? JSON.parse(fs.readFileSync(本地路径(ctx.dir, r.内存画布), 'utf8'))
      : r.内存画布;
    const memCanvas = (rawMem && typeof rawMem === 'object' && !Array.isArray(rawMem.nodes))
      ? (rawMem[canvasRel] ?? rawMem[path.posix.basename(canvasRel)] ?? null)
      : rawMem;
    if (!memCanvas) {
      throw Error(`Toonflow 写前校验拦截 (${canvasRel})：--内存画布 中未找到该画布的节点快照！`);
    }
    const guard = checkToonflowWriteGuard({ diskPath: canvasAbs, memoryCanvas: memCanvas });
    if (!guard.允许写入) {
      throw Error(`Toonflow 写前校验拦截 (${canvasRel})：${guard.结论}`);
    }
    const existingNodeById = new Map((existingCanvas.nodes || []).map(n => [n.id, n]));
    const extractExistingRefRels = (vgNode) => {
      const orderKeys = Array.isArray(vgNode?.data?.referenceOrder?.in) ? vgNode.data.referenceOrder.in : [];
      const incoming = (existingCanvas.edges || []).filter(e => e.target === vgNode.id);
      const orderedEdges = orderKeys.length > 0
        ? orderKeys.map((k) => {
          try {
            const [src, sh] = JSON.parse(decodeURIComponent(k));
            return incoming.find(e => e.source === src && (!sh || e.sourceHandle === sh));
          } catch {
            return null;
          }
        }).filter(Boolean)
        : incoming;
      return orderedEdges.map((e) => {
        const srcNode = existingNodeById.get(e.source);
        const h = e.sourceHandle || 'image';
        return normalizeSlash(srcNode?.data?.outputs?.[h]?.value?.url || '');
      }).filter(Boolean);
    };
    const nextSegMap = new Map(toonflowShots.map(sh => [sh.seg, sh]));
    for (const n of existingCanvas.nodes || []) {
      if (n.type !== 'remote-videoGenerationNode') continue;
      const seg = extractVgSegToken(n.data?.label || n.id);
      if (!existingVgBySeg.has(seg)) existingVgBySeg.set(seg, n);
      if (!inspectToonflowNodeLifecycle(n).hasGenerated) continue;
      const nextShot = nextSegMap.get(seg);
      const oldRefRels = extractExistingRefRels(n);
      const nextRefRels = nextShot ? nextShot.refs.map(x => x.rel).filter(Boolean) : [];
      const refsSame = oldRefRels.length === nextRefRels.length && oldRefRels.every((rel, i) => rel === nextRefRels[i]);
      if (
        !nextShot
        || String(n.data?.prompt || '') !== nextShot.toonflowPrompt
        || Number(n.data?.duration) !== Number(nextShot.duration)
        || !refsSame
      ) {
        if (!allowOverwriteGenerated) {
          throw Error(`目标画布 ${canvasRel} 中分段 ${seg} 已出片（含生成视频产物），拒绝静默抹除或覆写已出片节点 outputs！`);
        }
      } else {
        existingGeneratedBySeg.set(seg, n);
      }
    }
  }

  // 1b. 预校验已存在 OiiOii 台账（对称保护在途与已出片分段，保留跨集/已退役回片地址，在任何文件落盘前完成阻断校验）
  const oiDrPath = path.join(oiDir, 'oiioii_drafts_result.json');
  const oiCompPath = path.join(oiDir, 'oiioii_composition.json');
  const oiDrExisted = fs.existsSync(oiDrPath);
  let existingOiDr = null;
  let existingOiComp = null;
  const existingOiBySeg = new Map();
  const preservedHistoryEntries = [];
  if (oiDrExisted) {
    existingOiDr = JSON.parse(fs.readFileSync(oiDrPath, 'utf8'));
    existingOiComp = fs.existsSync(oiCompPath) ? JSON.parse(fs.readFileSync(oiCompPath, 'utf8')) : null;
    const oldCompByCid = new Map((existingOiComp?.nodes || []).map(n => [n?.client_id, n]));
    const nextOiBySeg = new Map(oiioiiShots.map(sh => [sh.seg, sh]));
    for (const m of existingOiDr?.mapping || []) {
      if (!m || typeof m !== 'object') continue;
      const seg = String(m.seg || '').trim();
      const rawSt = String(m.status || '').trim().toLowerCase();
      const oldCompNode = m.client_id ? oldCompByCid.get(m.client_id) : null;

      if (ACTIVE_TASK_STATES.has(rawSt)) {
        throw Error(`目标 OiiOii 清单 (${path.basename(oiDir)}) 存在在途生成分段 ${seg} (${m.status})，拒绝覆盖！`);
      }

      const mEpNum = parseEpisodeNumber(seg)
        ?? parseEpisodeNumber(m.ep || '')
        ?? parseEpisodeNumber(m.toonflowCanvas || '')
        ?? parseEpisodeNumber(m.client_id || '');
      const isOtherEpisode = epManifest.epNum !== null && mEpNum !== null && mEpNum !== epManifest.epNum && !nextOiBySeg.has(seg);
      if (isOtherEpisode) {
        preservedHistoryEntries.push({ mapping: structuredClone(m), compNode: oldCompNode ? structuredClone(oldCompNode) : null });
        continue;
      }

      const isRetired = isOiioiiRetiredStatus(rawSt);
      const isOiGenerated = isOiioiiGeneratedEntry(m);
      if (isRetired) {
        if (isOiGenerated || m.oiioiiAssetId) {
          preservedHistoryEntries.push({ mapping: structuredClone(m), compNode: oldCompNode ? structuredClone(oldCompNode) : null });
        }
        continue;
      }

      const nextSh = nextOiBySeg.get(seg);
      const hasOldRefList = Array.isArray(m.refLocalPaths);
      const oldRefs = hasOldRefList ? m.refLocalPaths.map(normalizeSlash) : [];
      const nextRefs = nextSh ? nextSh.refs.map(x => x.rel).filter(Boolean) : [];
      const refsMatch = hasOldRefList
        ? (oldRefs.length === nextRefs.length && oldRefs.every((rel, i) => rel === nextRefs[i]))
        : (!isOiGenerated || nextRefs.length === 0);
      const promptMatch = oldCompNode
        ? (String(oldCompNode.prompt || '') === nextSh?.oiioiiPrompt)
        : !isOiGenerated;
      const sameSpec = Boolean(nextSh)
        && Number(m.duration) === Number(nextSh.duration)
        && promptMatch
        && refsMatch;
      if (isOiGenerated && !sameSpec) {
        if (!allowOverwriteGenerated) {
          throw Error(`目标 OiiOii 清单 (${path.basename(oiDir)}) 中分段 ${seg} 已出片（status=${m.status || 'generated'}），拒绝静默抹除或覆写已出片台账！`);
        }
        preservedHistoryEntries.push({
          mapping: {
            ...structuredClone(m),
            status: 'generated_deprecated',
            deprecationNote: m.deprecationNote || `由 ${epManifest.ownerTag} 重新派生时退役并保留回片记录`,
          },
          compNode: oldCompNode ? structuredClone(oldCompNode) : null,
        });
        continue;
      }
      if (sameSpec) {
        existingOiBySeg.set(seg, m);
      } else if (nextSh && m.oiioiiAssetId && !isOiGenerated) {
        existingOiBySeg.set(seg, {
          client_id: m.client_id,
          oiioiiAssetId: m.oiioiiAssetId,
          oiioiiAssetUri: m.oiioiiAssetUri || null,
          status: m.status || 'empty',
        });
      }
    }
  }

  // 2. 在内存中构建全部待写入产物，随后一次原子交付（失败自动回滚）
  const stagedWrites = [];

  // 2a. 构建 Toonflow 画布（原地保留已有非视频节点、自定义连线、节点 UUID/promptModel/mode，并清理已移除分段的孤立自动 ref-* 节点）
  let derivedCanvasRel = null;
  if (toonflowShots.length > 0 || canvasExisted) {
    const AUTO_REF_ID_RE = /^ref-\d+$/u;
    const AUTO_REF_NODE_TYPES = new Set(['remote-imageNode', 'remote-audioNode', 'remote-videoNode']);
    const preservedNonVgNodes = canvasExisted
      ? (existingCanvas?.nodes || [])
        .filter(n => n?.type !== 'remote-videoGenerationNode')
        .map(n => structuredClone(n))
      : [];
    const preservedNonVgIds = new Set(preservedNonVgNodes.map(n => n.id));
    const nodes = [...preservedNonVgNodes];
    const edges = canvasExisted
      ? (existingCanvas?.edges || [])
        .filter(e => preservedNonVgIds.has(e.source) && preservedNonVgIds.has(e.target))
        .map(e => structuredClone(e))
      : [];
    const usedNodeIds = new Set(nodes.map(n => n.id));
    const usedEdgeIds = new Set(edges.map(e => e.id));
    const refNodeIdByRel = new Map();

    // 优先索引非自动 ref-* 的既有画布媒体/生图输出节点，避免覆盖破坏用户原有生图管线连线
    const orderedPreserved = [
      ...preservedNonVgNodes.filter(n => !AUTO_REF_ID_RE.test(String(n.id || ''))),
      ...preservedNonVgNodes.filter(n => AUTO_REF_ID_RE.test(String(n.id || ''))),
    ];
    for (const n of orderedPreserved) {
      const outs = n?.data?.outputs;
      if (!outs || typeof outs !== 'object') continue;
      for (const [handleId, outObj] of Object.entries(outs)) {
        const rawUrl = outObj?.value?.url;
        if (!rawUrl || typeof rawUrl !== 'string') continue;
        const normRel = normalizeSlash(rawUrl);
        if (normRel && !refNodeIdByRel.has(normRel)) {
          refNodeIdByRel.set(normRel, { id: n.id, handleId });
        }
      }
    }

    let nextRefSeq = 1;
    const allocRefId = () => {
      while (usedNodeIds.has(`ref-${nextRefSeq}`)) nextRefSeq += 1;
      const id = `ref-${nextRefSeq}`;
      usedNodeIds.add(id);
      nextRefSeq += 1;
      return id;
    };
    const allocVgId = (seg) => {
      const base = `vg-${seg.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`;
      if (!usedNodeIds.has(base)) {
        usedNodeIds.add(base);
        return base;
      }
      let seq = 2;
      while (usedNodeIds.has(`${base}-${seq}`)) seq += 1;
      const id = `${base}-${seq}`;
      usedNodeIds.add(id);
      return id;
    };
    const allocEdgeId = (base) => {
      if (!usedEdgeIds.has(base)) {
        usedEdgeIds.add(base);
        return base;
      }
      let seq = 2;
      while (usedEdgeIds.has(`${base}-${seq}`)) seq += 1;
      const id = `${base}-${seq}`;
      usedEdgeIds.add(id);
      return id;
    };

    let refY = preservedNonVgNodes.reduce((maxY, n) => {
      const y = Number(n?.position?.y);
      return Number.isFinite(y) ? Math.max(maxY, y + 180) : maxY;
    }, 0);

    const keptGenVgIds = new Set(
      toonflowShots
        .map(sh => existingGeneratedBySeg.get(sh.seg)?.id)
        .filter(Boolean),
    );
    const preservedValidSourceIds = new Set([...preservedNonVgIds, ...keptGenVgIds]);

    toonflowShots.forEach((sh, sIdx) => {
      const preservedGenVg = existingGeneratedBySeg.get(sh.seg);
      if (preservedGenVg && !usedNodeIds.has(preservedGenVg.id)) {
        usedNodeIds.add(preservedGenVg.id);
        nodes.push(structuredClone(preservedGenVg));
        for (const e of existingCanvas?.edges || []) {
          if (e.target === preservedGenVg.id && preservedValidSourceIds.has(e.source)) {
            const clonedEdge = structuredClone(e);
            if (!clonedEdge.id || usedEdgeIds.has(clonedEdge.id)) {
              clonedEdge.id = allocEdgeId(`e-${clonedEdge.source}-${clonedEdge.target}`);
            } else {
              usedEdgeIds.add(clonedEdge.id);
            }
            edges.push(clonedEdge);
          }
        }
        return;
      }

      const oldVg = existingVgBySeg.get(sh.seg);
      const vgId = (oldVg && !usedNodeIds.has(oldVg.id))
        ? (() => { usedNodeIds.add(oldVg.id); return oldVg.id; })()
        : allocVgId(sh.seg);
      const refOrderIn = [];
      sh.refs.forEach((ref) => {
        if (!refNodeIdByRel.has(ref.rel)) {
          const nid = allocRefId();
          const handleId = ref.mediaType === 'audio' ? 'audio' : (ref.mediaType === 'video' ? 'video' : 'image');
          const nodeType = ref.mediaType === 'audio' ? 'remote-audioNode' : (ref.mediaType === 'video' ? 'remote-videoNode' : 'remote-imageNode');
          nodes.push({
            id: nid,
            type: nodeType,
            position: { x: 0, y: refY },
            data: {
              label: path.posix.basename(ref.rel),
              handles: [{ id: handleId, type: 'source', dataType: handleId.toUpperCase() }],
              outputs: { [handleId]: { dataType: handleId.toUpperCase(), value: { url: ref.rel } } },
            },
          });
          refY += 180;
          refNodeIdByRel.set(ref.rel, { id: nid, handleId });
        }
        const srcInfo = refNodeIdByRel.get(ref.rel);
        edges.push({
          id: allocEdgeId(`e-${srcInfo.id}-${vgId}-${ref.slot}`),
          source: srcInfo.id,
          target: vgId,
          sourceHandle: srcInfo.handleId,
          targetHandle: 'in',
        });
        refOrderIn.push(encodeURIComponent(JSON.stringify([srcInfo.id, srcInfo.handleId])));
      });

      const oldData = oldVg?.data ? structuredClone(oldVg.data) : {};
      const oldRefOrderIn = Array.isArray(oldVg?.data?.referenceOrder?.in) ? oldVg.data.referenceOrder.in : [];
      const promptAndRefsUnchanged = Boolean(oldVg)
        && String(oldVg.data?.prompt || '') === sh.toonflowPrompt
        && oldRefOrderIn.length === refOrderIn.length
        && oldRefOrderIn.every((val, idx) => val === refOrderIn[idx]);
      if (!promptAndRefsUnchanged) delete oldData.promptModel;
      delete oldData.mediaTask;
      delete oldData.allowShortSeedance;
      delete oldData.allowShortInToonflow;
      delete oldData.targetChannel;
      const keepPrefixedLabel = Boolean(
        oldVg?.data?.label
        && /^[①②③④⑤⑥⑦⑧⑨⑩\d]/u.test(String(oldVg.data.label).trim())
        && extractVgSegToken(oldVg.data.label) === sh.seg
        && (!sh.title || String(oldVg.data.label).includes(sh.title)),
      );
      nodes.push({
        ...(oldVg ? structuredClone(oldVg) : {}),
        id: vgId,
        type: 'remote-videoGenerationNode',
        position: oldVg?.position ? structuredClone(oldVg.position) : { x: 480, y: sIdx * 260 },
        data: {
          ...oldData,
          label: keepPrefixedLabel ? oldVg.data.label : `${sh.seg}｜${sh.title}`,
          duration: sh.duration,
          ratio: sh.ratio,
          resolution: sh.resolution,
          generateAudio: oldData.generateAudio ?? false,
          model: sh.model || oldData.model || '["newApiVideo","seedance2.5-301010-face"]',
          prompt: sh.toonflowPrompt,
          referenceOrder: { in: refOrderIn },
          ...(sh.targetChannel ? { targetChannel: sh.targetChannel } : {}),
          ...(sh.allowShortInToonflow ? { allowShortSeedance: true } : {}),
          outputs: {},
        },
      });
    });

    // 清理已失去所有连线的自动派生 ref-* 占位节点（用户自定义非 ref-* 节点与生图/文本节点完整保留）
    const connectedNodeIds = new Set();
    for (const e of edges) {
      if (e?.source) connectedNodeIds.add(e.source);
      if (e?.target) connectedNodeIds.add(e.target);
    }
    const finalNodes = nodes.filter(n => !(
      AUTO_REF_ID_RE.test(String(n?.id || ''))
      && AUTO_REF_NODE_TYPES.has(n?.type)
      && !connectedNodeIds.has(n.id)
    ));
    const { nodes: _oldCanvasNodes, edges: _oldCanvasEdges, ...preservedCanvasTop } = existingCanvas || {};

    stagedWrites.push({
      targetPath: canvasAbs,
      content: JSON.stringify({
        ...preservedCanvasTop,
        toonflowCanvas: true,
        name: existingCanvas?.name || path.basename(canvasRel, '.json'),
        nodes: finalNodes,
        edges,
      }, null, 2) + '\n',
    });
    if (toonflowShots.length > 0) {
      derivedCanvasRel = path.relative(ctx.dir, canvasAbs).replace(/\\/g, '/');
    }
  }

  // 2b. 构建 OiiOii 本地双清单（< 20s 短镜；保留历史已出片/跨集记录与远端 workspace 元信息）
  let derivedOiioiiRel = null;
  if (oiioiiShots.length > 0 || oiDrExisted) {
    const cachePath = path.join(oiDir, 'oiioii_upload_cache.json');
    const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
    const uriMatchesMediaType = (uri, mediaType) => {
      const scheme = mediaType === 'audio' ? 'audio' : (mediaType === 'video' ? 'video' : 'image');
      return typeof uri === 'string' && uri.startsWith(`hogi://${scheme}/`) && !isPlaceholderUri(uri);
    };
    const inferRelMediaType = (rel) => {
      const ext = path.posix.extname(rel).toLowerCase();
      if (/\.(?:wav|mp3|m4a|flac|ogg)$/iu.test(ext)) return 'audio';
      if (/\.(?:mp4|mov|webm|mkv)$/iu.test(ext)) return 'video';
      return 'image';
    };
    // 从既有台账全部条目（含改词未出片、跨集与退役条目）中回收路径与类型严格匹配的真实 URI
    for (const oldEntry of existingOiDr?.mapping || []) {
      if (!Array.isArray(oldEntry?.refLocalPaths) || !Array.isArray(oldEntry?.refUris)) continue;
      oldEntry.refLocalPaths.forEach((rawRel, idx) => {
        const rel = normalizeSlash(rawRel);
        const uri = oldEntry.refUris[idx];
        if (!rel || !uri) return;
        const expectedType = inferRelMediaType(rel);
        if (uriMatchesMediaType(uri, expectedType) && (!cache[rel] || isPlaceholderUri(cache[rel]))) {
          cache[rel] = uri;
        }
      });
    }
    for (const sh of oiioiiShots) {
      for (const ref of sh.refs) {
        if (ref.rel && !cache[ref.rel]) {
          const scheme = ref.mediaType === 'audio' ? 'audio' : (ref.mediaType === 'video' ? 'video' : 'image');
          cache[ref.rel] = `hogi://${scheme}/pending_${sha256Str(ref.rel).slice(0, 16)}${path.posix.extname(ref.rel)}`;
        }
      }
    }
    const epKey = (epManifest.episode || 'ep1').toLowerCase().replace(/[^a-z0-9]/g, '');
    const usedCids = new Set([
      ...[...existingOiBySeg.values()].map(x => x?.client_id),
      ...preservedHistoryEntries.map(x => x.mapping?.client_id),
      ...preservedHistoryEntries.map(x => x.compNode?.client_id),
    ].filter(Boolean));
    let nextCidSeq = 1;
    const allocNextCid = () => {
      while (usedCids.has(`${epKey}_n${nextCidSeq}`)) nextCidSeq += 1;
      const cid = `${epKey}_n${nextCidSeq}`;
      usedCids.add(cid);
      nextCidSeq += 1;
      return cid;
    };
    const compNodes = [];
    const mapping = [];
    for (const hist of preservedHistoryEntries) {
      if (hist.compNode) compNodes.push(hist.compNode);
      mapping.push(hist.mapping);
    }
    const newEpisodeCids = [];
    [...oiioiiShots].sort((a, b) => naturalCompare(a.seg, b.seg)).forEach((sh) => {
      const preservedOi = existingOiBySeg.get(sh.seg);
      const cid = preservedOi?.client_id || allocNextCid();
      const refUris = sh.refs.map((ref, rIdx) => {
        const cached = cache[ref.rel];
        const prevRel = Array.isArray(preservedOi?.refLocalPaths) ? normalizeSlash(preservedOi.refLocalPaths[rIdx] || '') : '';
        const prevUri = Array.isArray(preservedOi?.refUris) ? preservedOi.refUris[rIdx] : null;
        if (prevRel === ref.rel && uriMatchesMediaType(prevUri, ref.mediaType) && (!cached || isPlaceholderUri(cached))) {
          cache[ref.rel] = prevUri;
          return prevUri;
        }
        return cached;
      });
      const references = sh.refs.map((ref, rIdx) => ({
        kind: 'media',
        media_type: ref.mediaType,
        uri: refUris[rIdx],
      }));
      newEpisodeCids.push(cid);
      compNodes.push({
        client_id: cid,
        type: 'video',
        title: `${sh.seg}｜${sh.title}`,
        prompt: sh.oiioiiPrompt,
        generation_config: {
          mcp_method_name: sh.resolution === '1080p' ? 'generate_video_magi2' : 'generate_video_seedance25',
          model_version: sh.resolution === '1080p' ? 'magi-2' : 'seedance2.5',
          ratio: sh.ratio,
          duration: sh.duration,
          resolution: sh.resolution,
        },
        references,
      });
      mapping.push({
        ...(preservedOi || {}),
        seg: sh.seg,
        client_id: cid,
        ep: epManifest.episode,
        status: preservedOi?.status || 'empty',
        duration: sh.duration,
        resolution: sh.resolution,
        refUris,
        refLocalPaths: sh.refs.map(ref => ref.rel),
      });
    });
    const newEpisodeCidSet = new Set(newEpisodeCids);
    const preservedCompCidSet = new Set(preservedHistoryEntries.map(h => h.compNode?.client_id).filter(Boolean));
    const preservedGroups = Array.isArray(existingOiComp?.groups)
      ? existingOiComp.groups
        .filter(g => g?.client_id !== `grp_${epKey}`)
        .map((g) => {
          if (!Array.isArray(g?.members)) return g;
          const keptMembers = g.members.filter(m =>
            preservedCompCidSet.has(m?.client_node_id) && !newEpisodeCidSet.has(m?.client_node_id),
          );
          return { ...g, members: keptMembers };
        })
        .filter(g => !Array.isArray(g?.members) || g.members.length > 0)
      : [];
    const nextGroups = [
      ...preservedGroups,
      ...(newEpisodeCids.length > 0
        ? [{ client_id: `grp_${epKey}`, title: epManifest.episode, members: newEpisodeCids.map(cid => ({ client_node_id: cid })) }]
        : []),
    ];
    const { mapping: _oldMapping, derivedFrom: _oldDerivedFrom, ...preservedDrTop } = existingOiDr || {};
    stagedWrites.push({
      targetPath: cachePath,
      content: JSON.stringify(cache, null, 2) + '\n',
    });
    stagedWrites.push({
      targetPath: oiCompPath,
      content: JSON.stringify({
        derivedFrom: epManifest.ownerTag,
        nodes: compNodes,
        groups: nextGroups,
      }, null, 2) + '\n',
    });
    stagedWrites.push({
      targetPath: oiDrPath,
      content: JSON.stringify({
        ...preservedDrTop,
        derivedFrom: epManifest.ownerTag,
        mapping,
      }, null, 2) + '\n',
    });
    if (oiioiiShots.length > 0) {
      derivedOiioiiRel = path.relative(ctx.dir, oiDir).replace(/\\/g, '/');
    }
  }

  // 2c. 构建手点交接单
  const mdLines = [
    `# ${ctx.id} ${epManifest.episode} 派生手点交接单（真源：\`${epManifest.ownerTag}\`）`,
    '',
    `- **采用版本**：\`${epManifest.ownerTag}\` ｜ 总镜数：**${epManifest.shots.length}**（Toonflow **${toonflowShots.length}** / OiiOii **${oiioiiShots.length}**）`,
    ...(epManifest.script?.path ? [`- **绑定剧本**：\`${epManifest.script.path}\`（SHA256: \`${String(epManifest.script.sha256 || '').slice(0, 16)}\`）`] : []),
    '',
  ];
  epManifest.shots.forEach((sh, idx) => {
    const dest = oiioiiShots.includes(sh)
      ? 'OiiOii (<20s)'
      : (sh.duration >= SHORT_SHOT_THRESHOLD_SEC ? 'Toonflow (>=20s)' : 'Toonflow');
    mdLines.push(`### ${idx + 1}. \`${sh.seg}\`（${sh.duration}s · ${sh.resolution} · ${dest}）`);
    sh.refs.forEach((ref, rIdx) => {
      const absMedia = path.resolve(toonsDir, ref.rel);
      const relLink = path.relative(handoffDir, absMedia).replace(/\\/g, '/');
      const labelPrefix = ref.mediaType === 'audio' ? '@音频' : (ref.mediaType === 'video' ? '@视频' : '@图片');
      const perTypeNo = sh.refs.slice(0, rIdx + 1).filter(x => x.mediaType === ref.mediaType).length;
      mdLines.push(`  ${rIdx + 1}. \`${labelPrefix}${perTypeNo}\`：[${path.posix.basename(ref.rel)}](<${relLink}>)`);
    });
    mdLines.push('', '```text', oiioiiShots.includes(sh) ? sh.oiioiiPrompt : sh.toonflowPrompt, '```', '');
  });
  stagedWrites.push({
    targetPath: handoffAbs,
    content: mdLines.join('\n'),
  });

  // 3. 统一原子落盘（任一写入/替换失败时自动恢复既有旧产物）
  commitFileBatchAtomically(stagedWrites, {
    onBeforeCommitStep: typeof r._onBeforeCommitStep === 'function' ? r._onBeforeCommitStep : null,
  });

  return {
    状态: 'ready',
    采用版本: epManifest.ownerTag,
    总镜数: epManifest.shots.length,
    Toonflow镜数: toonflowShots.length,
    OiiOii镜数: oiioiiShots.length,
    画布文件: derivedCanvasRel,
    OiiOii清单目录: derivedOiioiiRel,
    交接单文件: path.relative(ctx.dir, handoffAbs).replace(/\\/g, '/'),
  };
}
