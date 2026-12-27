import {productionAspect} from './画幅.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { SHA, 安全输出路径, 本地路径, 文件摘要, 读取项目同步规则 } from './存储.mjs';
import { 当前引用, 精确版本 } from './资产.mjs';
import { readAdoptedEditorialHandoff } from './后期/采用版剪辑交接.mjs';
import { assertIndependentSnapshot, checkToonflowWriteGuard, orderIncomingEdges } from './Toonflow写前校验.mjs';
export { parseReferenceOrderKey, orderIncomingEdges } from './Toonflow写前校验.mjs';
import { matchesEpisodeFilter, naturalCompare, parseChapterSpecToRange, parseEpisodeNumber, parseStateLedger } from './连戏与批处理门禁.mjs';
import { inferRefIsKeyFrame, refCharacterIds } from './参考图用途.mjs';
import { inspectOiiModePlan, selectHappyWanContentRoute } from './视频内容路由.mjs';
import { inspectTailFrame } from './Oii视频模式预检.mjs';
import { verifyWebFrames } from './网页锁帧核验.mjs';
import { collectDerivedOiioiiPlan } from './OiiOii派生计划.mjs';
import { assertDraftCommand } from './草稿命令.mjs';
import { shotSegment } from './镜号.mjs';
import { episodeScope, episodeShotRows, handoffPath, verifiedFile, matchesHeldRecord, bindHeldDraft, isShotSegment,readDialogueScope,isNodeNonEmptyOrSubmitted } from './分集批次.mjs';
export {isNodeNonEmptyOrSubmitted};
import { inspectRepairs, summarizeAttempts } from './返修决策.mjs';

export const SHORT_SHOT_THRESHOLD_SEC = 20;
export const MIN_SHOT_DURATION_SEC = 4;
export const MAX_SHOT_DURATION_SEC = 30;
export const HAPPYWAN_MIN_DURATION_SEC = 2;
export const HAPPYWAN_MAX_DURATION_SEC = 45;

export function isLegacyMagi2OiioiiPolicy(syncPolicy = {}, modelOrChannel = '') {
  const prim = String(syncPolicy?.oiioiiPrimaryModel || '').trim().toLowerCase();
  const mc = String(modelOrChannel || '').trim().toLowerCase();
  return /^(?:legacy|magi[-_]?2|old)$/u.test(prim)
    || syncPolicy?.legacyMagi2 === true
    || /magi[-_]?2|\blegacy\b/iu.test(mc);
}

export function isHappyWanOiioiiPolicy(syncPolicy = {}, modelOrChannel = '') {
  if (syncPolicy?.enableOiiOii === false) return false;
  if (isLegacyMagi2OiioiiPolicy(syncPolicy, modelOrChannel)) return false;
  const mc = String(modelOrChannel || '').trim().toLowerCase();
  if (/^(?:toonflow(?:_seedance25)?|seedance|veo)/iu.test(mc)) {
    const prim = String(syncPolicy?.oiioiiPrimaryModel || '').trim().toLowerCase();
    const maxDur = Number(syncPolicy?.oiioiiMaxDurationSec || 0);
    return !prim || /^(happywan|wan)/.test(prim) || maxDur > SHORT_SHOT_THRESHOLD_SEC;
  }
  return true;
}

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
      tempFiles.push({ targetPath, tmpPath, expectedSha256: writes[idx].expectedSha256 });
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
      const { targetPath, tmpPath, expectedSha256 } = tempFiles[idx];
      if (typeof onBeforeCommitStep === 'function') {
        onBeforeCommitStep({ index: idx, targetPath, tmpPath });
      }
      const existed = fs.existsSync(targetPath);
      const guarded = expectedSha256 !== undefined;
      const conflict = () => Error((path.basename(targetPath).startsWith('oiioii_') ? '返修批台账' : '画布') +
        '在写前核对后发生变化，请重新读回：' + targetPath);
      if (guarded && (existed ? 文件摘要(targetPath).sha256 : null) !== expectedSha256) throw conflict();
      let backupPath = null;
      if (existed) {
        backupPath = `${targetPath}.derive-bak-${stamp}-${idx}`;
        fs.renameSync(targetPath, backupPath);
      }
      const step = { targetPath, backupPath, existed, installed: false, guarded };
      backups.push(step);
      if (guarded) {
        // 再核对移出的原件。独占创建，避免覆盖刚出现的同名文件。
        if (backupPath && 文件摘要(backupPath).sha256 !== expectedSha256) throw conflict();
        step.written = 文件摘要(tmpPath).sha256;
        try { fs.linkSync(tmpPath, targetPath); }
        catch (e) { throw e.code === 'EEXIST' ? conflict() : e; }
        step.installed = true;
        fs.unlinkSync(tmpPath);
      } else {
        fs.renameSync(tmpPath, targetPath);
        step.installed = true;
      }
    }
  } catch (err) {
    for (let i = backups.length - 1; i >= 0; i--) {
      const b = backups[i];
      try {
        if (b.installed && fs.existsSync(b.targetPath)) {
          if (b.guarded && 文件摘要(b.targetPath).sha256 !== b.written) continue;
          fs.rmSync(b.targetPath, { force: true });
        }
      } catch {}
      if (b.existed && b.backupPath && fs.existsSync(b.backupPath)) {
        try {
          if (b.guarded) {
            fs.linkSync(b.backupPath, b.targetPath);
            fs.unlinkSync(b.backupPath);
          } else fs.renameSync(b.backupPath, b.targetPath);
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
 * 唯一 `< 20s` 双端平台分流裁决函数（消除 `<= 19s` 与 `< 20s` 的多处阈值裂缝，并拦截 >30s 或 <4s 非法时长静默落入 Toonflow）。
 */
export function routeVideoShotPlatform(arg = {}) {
  const opts = typeof arg === 'number' ? { duration: arg } : (arg || {});
  const {
    duration,
    targetChannel = null,
    allowShortInToonflow = false,
    enableOiioii = true,
    oiioiiPrimaryModel = '',
    oiioiiMaxDurationSec = 0,
    shortThresholdSec = SHORT_SHOT_THRESHOLD_SEC,
    minDurationSec = MIN_SHOT_DURATION_SEC,
    maxDurationSec = MAX_SHOT_DURATION_SEC,
  } = opts;
  const dur = Number(duration);
  const cleanChannel = targetChannel ? String(targetChannel).trim().toLowerCase() : '';
  const hasExplicitHwSignal = Boolean(String(oiioiiPrimaryModel || '').trim())
    || Number(oiioiiMaxDurationSec) > SHORT_SHOT_THRESHOLD_SEC
    || /happywan|\bwan\b|model[_-]?9[01]/i.test(cleanChannel);
  const happyWan = hasExplicitHwSignal && isHappyWanOiioiiPolicy({ oiioiiPrimaryModel, oiioiiMaxDurationSec }, cleanChannel);
  const effMin = happyWan ? Math.min(minDurationSec, HAPPYWAN_MIN_DURATION_SEC) : minDurationSec;
  const effMax = happyWan ? Math.max(maxDurationSec, Number(oiioiiMaxDurationSec) || HAPPYWAN_MAX_DURATION_SEC) : maxDurationSec;
  if (Number.isFinite(dur) && (dur < effMin || dur > effMax)) {
    return 'invalid_duration';
  }
  if (!enableOiioii) return 'toonflow';
  if (happyWan && (!cleanChannel || cleanChannel === 'oiioii' || cleanChannel === 'oiioii_happywan' || cleanChannel === 'happywan')) {
    return allowShortInToonflow ? 'toonflow' : 'oiioii';
  }
  if (cleanChannel && cleanChannel !== 'oiioii' && cleanChannel !== 'oiioii_magi2') return cleanChannel === 'toonflow_seedance25' ? 'toonflow' : cleanChannel;
  if (allowShortInToonflow) return 'toonflow';
  if (Number.isFinite(dur) && dur > 0 && dur < shortThresholdSec) return 'oiioii';
  return 'toonflow';
}

export function resolveEpisodeShotVideoRoute(shot, syncPolicy = {}) {
  if (String(shot.contentProfile ?? shot.拍摄重点 ?? '').trim() === '视频局改') {
    return {platform:'edit_pending',reason:inspectOiiModePlan(shot).errors.join('。'),model:null,resolution:shot.resolution};
  }
  const enableOiioii = syncPolicy.enableOiiOii !== false;
  const modelExplicit = shot.model && String(shot.model).trim().toLowerCase() !== 'auto' ? shot.model : null;
  const channel = String(shot.targetChannel || '').trim().toLowerCase();
  const fixedChannel = channel && channel !== 'auto' ? channel : '';
  const family = canonicalizeVideoModelFamily(modelExplicit);
  const happyWanModel = family === 'happywan' || family === 'happywanprime';
  const legacyMode = isLegacyMagi2OiioiiPolicy(syncPolicy, modelExplicit || fixedChannel);
  const useHappyWan = !legacyMode && (isHappyWanOiioiiPolicy(syncPolicy, fixedChannel) || happyWanModel);
  const duration = Number(shot.duration);
  if (!useHappyWan) {
    const platform = routeVideoShotPlatform({
      duration, targetChannel: fixedChannel, allowShortInToonflow: shot.allowShortInToonflow, enableOiioii,
    });
    const resolution = shot.resolution || (duration >= SHORT_SHOT_THRESHOLD_SEC ? '720p' : '1080p');
    const model = modelExplicit || (platform === 'oiioii' && resolution === '1080p' ? 'magi-2' : 'seedance2.5');
    return { platform, model, resolution, reason: '显式启用历史 Magi-2 / Seedance 2.5 双端分流规则' };
  }

  const minHappyWan = Math.max(HAPPYWAN_MIN_DURATION_SEC, Number(syncPolicy.oiioiiMinDurationSec) || HAPPYWAN_MIN_DURATION_SEC);
  const maxHappyWan = Math.min(HAPPYWAN_MAX_DURATION_SEC, Number(syncPolicy.oiioiiMaxDurationSec) || HAPPYWAN_MAX_DURATION_SEC);
  const happyWanFits = duration >= minHappyWan && duration <= maxHappyWan;
  const seedanceFits = duration >= MIN_SHOT_DURATION_SEC && duration <= MAX_SHOT_DURATION_SEC;
  const content = selectHappyWanContentRoute(shot);
  const legacyOiioii = fixedChannel === 'oiioii_magi2';
  let platform = content.platform;
  let reason = content.reason;
  if (!enableOiioii) {
    platform = 'toonflow';
    reason = '项目启用 Toonflow 单端模式';
  } else if (fixedChannel || shot.allowShortInToonflow || modelExplicit) {
    platform = fixedChannel
      ? (fixedChannel === 'toonflow' || fixedChannel === 'toonflow_seedance25' ? 'toonflow' : 'oiioii')
      : (shot.allowShortInToonflow || family === 'seedance25' ? 'toonflow' : 'oiioii');
    reason = '采用清单已指定通道或模型';
  } else if (platform === 'toonflow' && !seedanceFits && happyWanFits) {
    platform = 'oiioii';
    reason += '；该段时长超出 Seedance 2.5，转 HappyWan';
  } else if (platform === 'oiioii' && !happyWanFits && seedanceFits) {
    platform = 'toonflow';
    reason += '；该段时长超出项目的 HappyWan 配置，转 Seedance 2.5';
  }
  const model = modelExplicit || (platform === 'toonflow' ? 'seedance2.5'
    : (legacyOiioii ? 'magi-2' : (/prime/i.test(String(syncPolicy.oiioiiPrimaryModel || '')) ? 'happywan-prime' : 'happywan')));
  const modelFamily = canonicalizeVideoModelFamily(model);
  const modelId = platform === 'oiioii'
    ? (modelFamily === 'happywanprime' ? 91 : (modelFamily === 'happywan' ? 90 : null))
    : null;
  const durationFits = platform === 'toonflow'
    ? seedanceFits
    : (modelId ? happyWanFits : duration >= MIN_SHOT_DURATION_SEC && duration < SHORT_SHOT_THRESHOLD_SEC);
  const channelMatchesModel = (platform !== 'toonflow' || modelFamily === 'seedance25')
    && (!['oiioii_happywan', 'happywan'].includes(fixedChannel) || Boolean(modelId))
    && (!legacyOiioii || modelFamily === 'magi2')
    && (!fixedChannel || /^(?:toonflow(?:_seedance25)?|oiioii(?:_happywan|_magi2)?|happywan)$/u.test(fixedChannel));
  const defaultOiioiiRes = /^(?:720p|1080p)$/iu.test(String(syncPolicy.oiioiiResolution || '').trim())
    ? String(syncPolicy.oiioiiResolution).trim().toLowerCase()
    : '1080p';
  const resolution = shot.resolutionExplicit === false || !shot.resolution
    ? (platform === 'toonflow' ? '720p' : defaultOiioiiRes)
    : shot.resolution;
  return {
    platform: durationFits && channelMatchesModel ? platform : 'invalid_duration',
    model, modelId, resolution, reason, needsSplit: content.needsSplit,
  };
}

/**
 * 从项目 `配置/同步规则.json` 生成本集实际生效的双端路由与画幅说明（供盲审微封动态注入，防止网页助手死套横屏或旧引擎硬口径）。
 */
export function describeEffectiveEpisodeRouting(syncPolicy = {}) {
  const aspect = String(syncPolicy?.aspectRatio || '16:9').trim();
  const enableOiioii = syncPolicy?.enableOiiOii !== false;
  const shortThr = Number(syncPolicy?.shortShotThresholdSec) || SHORT_SHOT_THRESHOLD_SEC;
  if (!enableOiioii) {
    return `纯 Toonflow 单端模式（已显式配置 enableOiiOii=false）：全部 [${MIN_SHOT_DURATION_SEC}, ${MAX_SHOT_DURATION_SEC}]s 镜头统一走 Toonflow（画幅 ${aspect}，使用 {{ref k}} 槽位，勿改写为 OiiOii @图片/@音频）；禁用 480p 与 >${MAX_SHOT_DURATION_SEC}s 超长镜`;
  }
  if (!isLegacyMagi2OiioiiPolicy(syncPolicy)) {
    const hwMin = Number(syncPolicy?.oiioiiMinDurationSec) || HAPPYWAN_MIN_DURATION_SEC;
    const hwMax = Number(syncPolicy?.oiioiiMaxDurationSec) || HAPPYWAN_MAX_DURATION_SEC;
    const hwRes = /^(?:720p|1080p)$/iu.test(String(syncPolicy?.oiioiiResolution || '').trim())
      ? String(syncPolicy.oiioiiResolution).trim().toLowerCase()
      : '1080p';
    return `按内容分流（画幅 ${aspect}）：精确分镜、2D、特效和长段连戏默认走 OiiOii HappyWan（24fps，${hwRes}，${hwMin}–${hwMax}s）；以写实克制微表演或复杂站位为戏眼的适长段走 Toonflow Seedance 2.5（4–30s）。连续动作先保路径，刚体接触建议 3–5s，双锁须首尾实图。视频局改先走 OpenFilm，平台编辑单独核实；已指定通道或模型的镜头尊重采用清单；整场多镜勿加 no cuts.，禁用 480p。`;
  }
  return `【历史 legacy 模式】双端分流（本集画幅 ${aspect}）：显式指定历史 Magi-2（1080p，[${MIN_SHOT_DURATION_SEC}, ${shortThr})s）与 Toonflow Seedance 2.5（720p＋Topaz 超分，[${MIN_SHOT_DURATION_SEC}, ${MAX_SHOT_DURATION_SEC}]s），禁用 480p`;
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

  const toonflowPrompt = normPrompt
    .replace(/\{\{\s*ref\s+(\d+)\s*\}\}/gu, (_, n) => `{{ref ${Number(n)}}}`)
    .replace(/@(?:图片|音频|视频)\d+/gu, m => tagToSlot.get(m) ?? m);
  const oiioiiPrompt = toonflowPrompt.replace(/\{\{\s*ref\s+(\d+)\s*\}\}/gu, (full, n) => slotToTag.get(Number(n)) ?? full);

  return {
    toonflowPrompt,
    toonflowSha256: sha256Str(toonflowPrompt),
    oiioiiPrompt,
    oiioiiSha256: sha256Str(oiioiiPrompt),
  };
}

export function prepareEpisodeShotVideoTarget(shot, syncPolicy = {}) {
  const videoRoute = resolveEpisodeShotVideoRoute(shot, syncPolicy);
  const targetPrompt = isHappyWanOiioiiPolicy(syncPolicy, shot.targetChannel) || videoRoute.modelId
    ? shot.prompt.replace(/^(\s*\d+(?:\.\d+)?\s*(?:秒|s)\s*[,，]\s*(?:16:9|9:16)\s*[,，]\s*)(?:720p|1080p)(?=[\s。.,，]|$)/iu,
      (_, header) => `${header}${videoRoute.resolution}`)
    : shot.prompt;
  return {
    ...shot, ...compileDualPlatformPrompts(targetPrompt, shot.refs),
    resolution: videoRoute.resolution, videoRoute,
    allowShortInToonflow: shot.allowShortInToonflow
      || (videoRoute.platform === 'toonflow' && isHappyWanOiioiiPolicy(syncPolicy) && shot.duration < SHORT_SHOT_THRESHOLD_SEC),
  };
}

// 老稿中的单张首帧可仅作外观参考，不因其名称自动认定锁帧；显式声明 mode 的非法用法不可吞错。
function oiiFrameIntent(shot) {
  if (![90, 91].includes(shot.videoRoute.modelId)) return null;
  const plan = inspectOiiModePlan(shot);
  if (shot.mode != null && plan.errors.length > 0) return plan;
  return plan.required && (shot.mode != null || shot.refs?.[0]?.from || plan.required !== 'firstframe2Video') ? plan : null;
}

// 派生和同步只消费这一次归一化的类型。显式矛盾不能靠改扩展名或标签跳过图片检查。
export function referenceMediaType(raw, rel, seg) {
  const kind = /\.(?:wav|mp3|m4a|flac|ogg|aac|opus)$/iu.test(rel) ? 'audio'
    : /\.(?:mp4|mov|webm|mkv|m4v|avi)$/iu.test(rel) ? 'video'
      : /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|tiff?)$/iu.test(rel) ? 'image' : null;
  const declared = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (raw == null || raw === '') return kind || 'image';
  const type = /^(image|video|audio)(?:\/[a-z0-9.+-]+)?$/u.exec(declared)?.[1]
    || (declared === 'text' ? 'text' : null);
  if (!type || (kind && type !== kind)) throw Error('镜头 ' + seg + ' 参考媒体类型无效或与文件冲突：' + rel);
  return type;
}

// 相对路径优先，退到唯一同名或唯一文件。歧义时不猜，工作区的同名图片不能自证冻结版本。
export function frozenReferenceDigest(files,relative) {
  if(!relative) return null;
  const rel=normalizeSlash(relative);
  const entries=Object.entries(files||{}).filter(([file])=>file!=='asset.json');
  const exact=entries.filter(([file])=>normalizeSlash(file)===rel);
  const names=entries.filter(([file])=>path.posix.basename(normalizeSlash(file))===path.posix.basename(rel));
  const rows=exact.length ? exact : names.length ? names : entries;
  return rows.length===1 && /^[0-9a-f]{64}$/iu.test(rows[0][1]?.sha256) ? rows[0][1].sha256.toLowerCase() : null;
}

function frozenDigest(ctx,ref) {
  if(!ref.asset_id || !ref.version || !ctx?.db) return null;
  try { return frozenReferenceDigest(精确版本(ctx,ref.asset_id,ref.version).files,ref.rel); }
  catch { return null; }
}
function resolveFrozenDigests(ctx,shots,errors) {
  for(const shot of shots) for(const ref of shot.refs) {
    if(!ref.sha256 && ref.asset_id && ref.version) ref.sha256=frozenDigest(ctx,ref);
    if (errors && ref.asset_id && ref.mediaType!=='text' && !ref.from && (!ref.rel || !ref.sha256))
      errors.push(shot.seg+' 参考槽 '+ref.slot+' 无法唯一定位冻结附件 '+ref.asset_id);
  }
}

export function manifestReference(ref,idx=0,mode,seg='') {
  const rel = normalizeSlash(ref.rel ?? ref.file ?? ref.path ?? '').replace(/^(?:\.\/)+/u, '');
  const mediaType = referenceMediaType(ref.mediaType, rel, seg);
  const characterIds = refCharacterIds(ref);
  return {
    slot: idx + 1,
    mediaType,
    rel,
    sha256: ref.sha256 || null,
    asset_id: ref.asset_id || ref.assetId || null,
    version: ref.version || null,
    role: ref.role || null,
    ...(ref.stateIntent != null ? { stateIntent: ref.stateIntent } : {}),
    ...(ref.comparisonSha256 != null || ref.对照摘要 != null ? { comparisonSha256: ref.comparisonSha256 ?? ref.对照摘要 } : {}),
    ...(characterIds.length ? { characterIds } : {}),
    ...(ref.from != null ? { from: ref.from } : {}),
    ...(ref.sourceVideo != null ? { sourceVideo: ref.sourceVideo } : {}),
    ...(ref.sourceVideoSha256!=null?{sourceVideoSha256:ref.sourceVideoSha256}:{}),
    ...(ref.sourceFrame!=null?{sourceFrame:ref.sourceFrame}:{}),
    ...(typeof ref.hasCharacter === 'boolean' ? { hasCharacter: ref.hasCharacter } : {}),
    isKeyFrame: inferRefIsKeyFrame({
      role: ref.role, rel, mode, mediaType,
      isKeyFrame: ref.isKeyFrame || ref.is_key_frame,
    }),
  };
}

export function normalizeManifestShot(rawShot, fallbackEp = null, ownerTag = '', defaultRatio = '16:9') {
  if (!rawShot || typeof rawShot !== 'object') {
    throw Error(`采用镜头清单项须为对象 (${ownerTag})`);
  }
  const seg = shotSegment(rawShot);
  if (!seg) throw Error(`采用镜头清单项缺少 seg/镜号 (${ownerTag})`);
  const duration = Number(rawShot.duration ?? rawShot.时长 ?? rawShot.时长秒);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw Error(`采用镜头 ${seg} (${ownerTag}) 缺少合法正数时长 duration`);
  }
  const prompt = manifestPrompt(rawShot);
  if (!prompt.trim()) {
    throw Error(`采用镜头 ${seg} (${ownerTag}) 提示词正文不能为空`);
  }
  const refs = (Array.isArray(rawShot.refs) ? rawShot.refs : []).map((ref,i)=>manifestReference(ref,i,rawShot.mode,seg));
  const epNum = parseEpisodeNumber(seg) ?? parseEpisodeNumber(rawShot.ep ?? fallbackEp ?? '');
  const dual = compileDualPlatformPrompts(prompt, refs);
  const fallbackRatio = String(defaultRatio || '16:9').trim() || '16:9';
  return {
    seg,
    title: String(rawShot.title ?? rawShot.标题 ?? seg).trim(),
    ep: rawShot.ep || fallbackEp || (epNum !== null ? `EP${String(epNum).padStart(2, '0')}` : null),
    epNum,
    duration,
    ratio: productionAspect(String(rawShot.ratio ?? rawShot.aspect_ratio ?? rawShot.aspectRatio ?? rawShot.画幅 ?? fallbackRatio).trim() || fallbackRatio),
    resolution: String(rawShot.resolution ?? (duration >= SHORT_SHOT_THRESHOLD_SEC ? '720p' : '1080p')),
    resolutionExplicit: rawShot.resolution !== undefined && rawShot.resolution !== null,
    model: rawShot.model ?? null,
    targetChannel: rawShot.targetChannel ?? rawShot.channel ?? null,
    contentProfile: rawShot.contentProfile ?? rawShot.拍摄重点 ?? null,
    ...(rawShot.mode != null ? { mode: rawShot.mode } : {}),
    ...(Array.isArray(rawShot.onScreenCast) ? { onScreenCast: rawShot.onScreenCast } : {}),
    ...(rawShot.参考取舍 != null ? { 参考取舍: rawShot.参考取舍 } : {}),
    allowShortInToonflow: Boolean(rawShot.allowShortInToonflow || rawShot.allowShortSeedance),
    prompt,
    promptSha256: sha256Str(prompt),
    toonflowPrompt: dual.toonflowPrompt,
    toonflowSha256: dual.toonflowSha256,
    oiioiiPrompt: dual.oiioiiPrompt,
    oiioiiSha256: dual.oiioiiSha256,
    refs,
    ownerTag,
    ...(rawShot.repair !== undefined ? {repair:rawShot.repair} : {}),
    ...(rawShot.track !== undefined ? { track: rawShot.track } : {}),
    ...(rawShot.chapter !== undefined ? { chapter: rawShot.chapter } : {}),
    ...(rawShot.chRange !== undefined ? { chRange: rawShot.chRange } : {}),
    ...(rawShot.minCh !== undefined ? { minCh: rawShot.minCh } : {}),
    ...(rawShot.maxCh !== undefined ? { maxCh: rawShot.maxCh } : {}),
    ...(rawShot.flashback !== undefined ? { flashback: rawShot.flashback } : {}),
    ...(rawShot.isFlashback !== undefined ? { isFlashback: rawShot.isFlashback } : {}),
    ...(rawShot.adoptedVersion !== undefined ? { adoptedVersion: rawShot.adoptedVersion } : {}),
    ...(rawShot.adoptedAssets !== undefined ? { adoptedAssets: rawShot.adoptedAssets } : {}),
    ...(rawShot.audioPlan !== undefined ? { audioPlan: rawShot.audioPlan } : {}),
    ...(rawShot.postTtsReason !== undefined ? { postTtsReason: rawShot.postTtsReason } : {}),
  };
}

function compareSemverTriple(a, b) {
  const pa = String(a ?? '').split('.').map(Number);
  const pb = String(b ?? '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const da = Number.isFinite(pa[i]) ? pa[i] : 0;
    const db = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

function readEpisodeState(ctx, assetId, version, epNum, historical = false) {
  const snap = 精确版本(ctx, assetId, version);
  const data = snap.body?.data || {};
  let text = typeof data.content === 'string' ? data.content : '';
  if (!text) {
    const md = Object.keys(snap.files).find(k => /\.md$/iu.test(k));
    if (md) text = fs.readFileSync(本地路径(snap.dir, md), 'utf8');
  }
  if (!text && data.source_file) {
    // 历史版本不能拿今天同路径的文件冒充当时的上集末态。
    const bytes = fs.readFileSync(本地路径(ctx.dir, data.source_file));
    if ((historical && !data.sha256) || (data.sha256 && SHA(bytes) !== data.sha256)) {
      throw Error(`STATE 磁盘哈希与冻结快照不符或缺失 (${assetId}@${version})`);
    }
    text = bytes.toString('utf8');
  }
  if (!text.trim()) {
    const n = parseExplicitEpNum(data.epNum) ?? parseEpisodeNumber(data.episode ?? data.ep ?? '');
    return n === epNum ? data : null;
  }
  const parsed = parseStateLedger(text);
  if (!parsed.ok) throw Error(`STATE 台账校验未通过 (${assetId}@${version}): ${parsed.errors.join('；')}`);
  const row = parsed.rows.find(r => r.epNum === epNum && !r.isPreFilled);
  return row ? { header: parsed.headerCells, cells: row.cells } : null;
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
  pending = [],
}) {
  const errors = [];
  const allowParallel = data?.allow_parallel_episode===true || data?.allowParallelEpisode===true || 读取项目同步规则(ctx?.dir)?.allowParallelEpisodes===true;
  const stateRefs = (refs || []).filter(ref => /-STATE-\d+$/iu.test(String(ref?.asset_id || '')));
  if (!allowParallel && epNum !== null && epNum > 1 && stateRefs.length === 0) {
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
    if (!curState || compareSemverTriple(sRef.version, curState.版本号) > 0) {
      errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 版本 (${sRef.asset_id}@${sRef.version}) 未采用或高于当前采用 (${curState?.版本号 ?? '未采用'})`);
      continue;
    }
    checkedValidStateRef = true;
    if (epNum !== null && epNum > 1) {
      const expectedPrevEp = epNum - 1;
      try {
        const historical = sRef.version !== curState.版本号;
        const bound = readEpisodeState(ctx, sRef.asset_id, sRef.version, expectedPrevEp, historical);
        if (!bound) {
          if (historical && readEpisodeState(ctx,sRef.asset_id,curState.版本号,expectedPrevEp)) {
            errors.push(ownerTag+' 暂接已到期，现行 STATE 已有上集结余，请复核起幅、伤损和声音并换绑。');
          }
          continue;
        }
        hasPrevEpisodeStateCoverage = true;
        if (historical && !isDeepStrictEqual(bound, readEpisodeState(ctx, sRef.asset_id, curState.版本号, expectedPrevEp))) {
          errors.push(`已采用${ownerKind} ${ownerTag} 的上集（第${expectedPrevEp}集）末态已变更或失效（${sRef.asset_id}@${sRef.version} → ${curState.版本号}），请复核开场并重新绑定后采用`);
        }
      } catch (err) {
        errors.push(`已采用${ownerKind} ${ownerTag} 绑定的 STATE 快照读取失败 (${sRef.asset_id}@${sRef.version}): ${err.message}`);
      }
    }
  }
  if (allowParallel && epNum>1 && !hasPrevEpisodeStateCoverage) {
    pending.push(ownerTag+' 并行暂接未结清，只可备戏。正式交接须核前集末态、起幅伤损与声音并绑定有效 STATE');
  }
  if (!allowParallel && epNum !== null && epNum > 1 && checkedValidStateRef && !hasPrevEpisodeStateCoverage) {
    const prevLabel = `EP${String(epNum - 1).padStart(2, '0')}`;
    const boundDesc = stateRefs.map(r => `${r.asset_id}@${r.version}`).join(', ');
    errors.push(
      `已采用非首集${ownerKind} ${ownerTag}（${epLabel}）绑定的前集末态 STATE (${boundDesc}) 中缺少上一集 ${prevLabel}（第${epNum - 1}集）的有效集末状态记录`,
    );
  }
  return errors;
}

export function resolveShotAssetMediaRefs(ctx, sSnap, sData) {
  // 内嵌与顶层的显式媒体槽按同一规则处理。未能解释的媒体留在原位，不能让后面的图音前移。
  const rawRefs = Array.isArray(sData?.refs) ? sData.refs : Array.isArray(sSnap?.body?.refs) ? sSnap.body.refs : [];
  const out = [];
  for (const x of rawRefs) {
    if (!x || typeof x !== 'object') continue;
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

// 仅供导演对账。串行镜的图一还不存在，不能进入派生、送出或已核镜头。
export function readSerialTailShots(rows, shots, episode, owner, ratio) {
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw Error(owner + ' serialTailShots 必须是数组');
  const used = new Set(shots.map(s => s.seg.toUpperCase()));
  const parents = new Set();
  return rows.map(raw => {
    const shot = normalizeManifestShot(raw, episode, owner, ratio);
    const [first, ...rest] = shot.refs;
    const parent = shots.filter(s => s.seg === first?.from);
    const fail = msg => { throw Error('[串行实尾] ' + owner + ' ' + shot.seg + ' ' + msg); };
    if (used.has(shot.seg.toUpperCase()) || !isShotSegment(shot.seg)
      || shot.epNum !== parseEpisodeNumber(episode) || shot.ep !== episode) fail('镜号重复或集号不符');
    if (parent.length !== 1 || parents.has(first.from) || parent[0].epNum !== shot.epNum
      || parent[0].ratio !== shot.ratio || parent[0].resolution !== shot.resolution) fail('上游镜号或画幅无效');
    if (shot.mode !== 'omni2Video' || shot.targetChannel !== 'oiioii' || shot.model !== 'happywan'
      || !Number.isInteger(shot.duration) || shot.duration < 2 || shot.duration > 45
      || first.mediaType !== 'image' || first.rel || first.sha256 || first.sourceVideo || first.asset_id
      || raw.refs[0].uri || !first.role?.includes('实尾') || !/@图片1(?!\d)/u.test(shot.prompt)
      || inspectOiiModePlan(shot).errors.length) fail('须明确使用未取图的全能实尾参考');
    if (!rest.length || rest.some(r => r.from || !r.rel || !/^[a-f0-9]{64}$/u.test(r.sha256)
      || !shots.some(s => s.refs.some(a => a.rel === r.rel && a.sha256 === r.sha256 && a.mediaType === r.mediaType)))) {
      fail('其余图音须复用本批已核实物及摘要');
    }
    used.add(shot.seg.toUpperCase());
    parents.add(first.from);
    return shot;
  });
}

/** 从 SQLite 采用表与冻结快照读取分集（EP）与独立镜头（SHOT）清单。 */
export function shotAssetInput(ctx,snap,title) {
  const data=snap.body.data;
  return {...data,seg:shotSegment(data,title),title:data.title??title,
    prompt:manifestPrompt(data,true),refs:resolveShotAssetMediaRefs(ctx,snap,data)};
}

// 历史只追冻结关系，不能拿当前 SHOT 采用版替代旧容器里的版本。
function frozenEpisode(ctx,ep,version) {
  const {body}=精确版本(ctx,ep.assetId,version);
  if (body.type!=='EP'||body.asset_id!==ep.assetId||body.version!==version||
      body.project_id!==ctx.id||body.data.episode!==ep.episode) throw Error('历史分集身份不符 '+version);
  const owners=new Map();
  const shots=episodeShotRows(body.data,body.refs).map(({raw,ref})=>{
    if(!ref) return raw;
    const snap=精确版本(ctx,ref.asset_id,ref.version);
    const shot=snap.body,owner=shot.data?.episodeAssetId??shot.data?.episodeId??shot.data?.所属集;
    if(shot.type!=='SHOT'||shot.asset_id!==ref.asset_id||shot.project_id!==ctx.id||shot.version!==ref.version ||
        owner && (owner.assetId??owner.id??owner)!==ep.assetId) throw Error('历史镜头身份不符 '+ref.asset_id);
    const input=shotAssetInput(ctx,snap,ctx.db.prepare('SELECT 标题 FROM 资产 WHERE 编号=?').get(ref.asset_id)?.标题);
    owners.set(input.seg,ref);
    return input;
  });
  return {...body.data,shots,owners};
}

// 旧 EP 引用的独立镜可能仍在采用表。仅移出已登记、冻结清单完全相同且未换版的那一条。
// 这里只划分清单，留稿的回执、原件、节点仍须经 loadHeldDrafts 核对。
function heldReference(ctx,ep,item) {
  const [id,ver,...rest]=String(item.version).split('@');
  if (id!==ep.assetId || !ver || ver===ep.version || rest.length) return;
  const original=frozenEpisode(ctx,ep,ver);
  const hits=original.shots.filter(s=>s.seg===item.seg);
  if (hits.length===1 && isDeepStrictEqual(hits[0],item.shot)) return original.owners.get(item.seg);
}
export function manifestPrompt(data,linked=false) {
  return String(data.prompt ?? (linked ? [data.画面,data.声音].filter(Boolean).join('\n') || data.提示词 || '' : data.提示词??data.画面??'')).replace(/\r\n/g,'\n');
}

export function loadAdoptedEpisodeManifests(ctx, { episodeFilter = null } = {}) {
  const projectSyncPolicy = ctx?.dir ? 读取项目同步规则(ctx.dir) : {};
  const defaultRatio = String(projectSyncPolicy?.aspectRatio || '16:9').trim() || '16:9';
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
  const bindingErrors = [], pendingContinuity = [];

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

    // 校验绑定的定稿剧本哈希（支持 data.script.{path,sha256} 或扁平 data.script_file / script_sha256）
    const scriptSpec = data.script?.path
      ? { path: normalizeSlash(data.script.path), sha256: data.script.sha256 || null }
      : (data.script_file
        ? { path: normalizeSlash(data.script_file), sha256: data.script_sha256 || null }
        : null);
    if (scriptSpec?.path) {
      const scriptRel = scriptSpec.path;
      const scriptAbs = 本地路径(ctx.dir, scriptRel);
      if (!fs.existsSync(scriptAbs)) {
        epBindingErrors.push(`已采用分集 ${ownerTag} 绑定的定稿剧本缺失: ${scriptRel}`);
      } else if (scriptSpec.sha256) {
        const curSha = 文件摘要(scriptAbs).sha256;
        if (curSha !== scriptSpec.sha256) {
          epBindingErrors.push(`已采用分集 ${ownerTag} 绑定的剧本与磁盘发生漂移: ${scriptRel} (${curSha.slice(0, 12)} != ${String(scriptSpec.sha256).slice(0, 12)})`);
        }
      }
    }

    // 校验前集末态引用（非首集必须绑定已采用的 STATE 状态台账，且须包含对应上一集的有效集末状态）
    epBindingErrors.push(
      ...validatePrevEpisodeStateBinding({
        ctx, pending: pendingContinuity,
        ownerTag,
        ownerKind: '分集',
        epLabel,
        epNum,
        refs: snap.body?.refs || [],
        data,
        adoptedStates,
      }),
    );

    // 在父集号回填、同镜去重之前保留来源声明，供在线签发逐项核对。
    const declarations = [];
    const remember = (source, label) => {
      const numbers = [source.ep, source.episode, source.epNum].map(parseEpisodeNumber).filter(n => n !== null);
      if (numbers.length) declarations.push({ label, numbers });
    };
    remember(data, ownerTag);
    const shots = [];
    for (const {raw,ref} of episodeShotRows(data,snap.body.refs)) {
      if (!ref) {
        remember(raw, raw.seg);
        shots.push(normalizeManifestShot(raw, epLabel, ownerTag, defaultRatio));
        continue;
      }
      if (!shotSnapById.has(ref.asset_id)) {
        epBindingErrors.push(ownerTag+' 引用的镜头未采用 '+ref.asset_id);
        continue;
      }
      consumedShotIds.add(ref.asset_id);
      const { row: sr, snap: sSnap } = shotSnapById.get(ref.asset_id);
      if (sr.版本号 !== ref.version) {
        epBindingErrors.push(`已采用分集 ${ownerTag} 引用的镜头 ${ref.asset_id}@${ref.version} 与当前采用 ${sr.版本号} 不一致`);
        continue;
      }
      const sData = sSnap.body?.data || {};
      remember(sData, ref.asset_id);
      const owner=sData.episodeAssetId??sData.episodeId??sData.所属集;
      if (owner && (owner.assetId??owner.id??owner)!==er.资产编号) epBindingErrors.push(ref.asset_id+' 归属与本集不符');
      shots.push(normalizeManifestShot(shotAssetInput(ctx,sSnap,sr.标题),epLabel,sr.资产编号+'@'+sr.版本号,defaultRatio));
    }

    if (shots.length === 0) {
      epBindingErrors.push(`已采用分集 ${ownerTag} 未包含任何镜头清单（data.shots 为空且未引用已采用 SHOT 资产）`);
    }

    resolveFrozenDigests(ctx,shots,epBindingErrors);
    const serialTailShots = readSerialTailShots(data.serialTailShots, shots, epLabel, ownerTag, defaultRatio);
    const scope = episodeScope(data, shots, epLabel);
    if (scope.repair) scope.speech=readDialogueScope(ctx.dir,data,scope);
    if (new Set(shots.map(sh=>sh.seg)).size!==shots.length) epBindingErrors.push(ownerTag+' 内嵌镜与引用镜重号');
    epBindingErrors.push(...inspectRepairs(ctx, {...data,episode:epLabel,shots},scope));
    if (data.fullScript) {
      try { verifiedFile(ctx.dir, data.fullScript, ownerTag + ' 整集剧本'); }
      catch (e) { epBindingErrors.push(e.message); }
    }
    for (const row of data.serialTailShots || []) remember(row, row.seg);
    bindingErrors.push(...epBindingErrors);
    episodes.push({
      assetId: er.资产编号,
      version: er.版本号,
      ownerTag,
      episode: epLabel,
      epNum,
      declarations,
      canvasFile: data.canvas_file ? normalizeSlash(data.canvas_file) : null,
      oiioiiDir: data.oiioii_dir ? normalizeSlash(data.oiioii_dir) : null,
      prevState: data.prev_state || null,
      script: scriptSpec,
      fullScript: data.fullScript || scriptSpec,
      scope,
      priorTakes:data.priorTakes??[],
      priorWarnings:priorTakeWarnings(ctx,{assetId:er.资产编号,version:er.版本号,episode:epLabel,priorTakes:data.priorTakes}),
      attemptCosts: summarizeAttempts(data.priorTakes),
      serialTailShots,
      shots,
      bindingErrors: epBindingErrors,
    });
  }

  // 兼容未挂在 EP 下但已单独采用的 SHOT 资产（非首集独立镜头同样须绑定前集末态 STATE）
  for (const ep of episodes) for (const item of ep.scope.held) {
    try {
      const held=heldReference(ctx,ep,item);
      if (held && shotSnapById.get(held.asset_id)?.row.版本号===held.version) consumedShotIds.add(held.asset_id);
    } catch(error) { bindingErrors.push(item.seg+' 无法确认独立留稿归属 '+error.message); }
  }
  const standaloneShots = [];
  for (const [shotId, { row: sr, snap: sSnap }] of shotSnapById.entries()) {
    if (consumedShotIds.has(shotId)) continue;
    const sData = sSnap.body?.data || {};
    const segCandidate = shotSegment(sData,sr.标题 || shotId);
    const standaloneEpFallback = sData.episode ?? sData.ep ?? null;
    if (episodeFilter && !matchesEpisodeFilter(segCandidate, standaloneEpFallback || sr.标题, episodeFilter)) continue;
    const normalizedShot = normalizeManifestShot({
      ...shotAssetInput(ctx,sSnap,sr.标题),seg:segCandidate,duration:sData.duration??sData.时长??6,
    },standaloneEpFallback,sr.资产编号+'@'+sr.版本号,defaultRatio);
    bindingErrors.push(...inspectRepairs(ctx,{...sData,episode:normalizedShot.ep,shots:[normalizedShot]},
      {pending:[normalizedShot.seg]}));
    const standaloneEpNum = parseExplicitEpNum(sData.epNum) ?? normalizedShot.epNum;
    bindingErrors.push(
      ...validatePrevEpisodeStateBinding({
        ctx, pending: pendingContinuity,
        ownerTag: `${sr.资产编号}@${sr.版本号}`,
        ownerKind: '独立镜头',
        epLabel: normalizedShot.ep || segCandidate,
        epNum: standaloneEpNum,
        refs: sSnap.body?.refs || [],
        data: sData,
        adoptedStates,
      }),
    );
    resolveFrozenDigests(ctx,[normalizedShot],bindingErrors);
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
    bindingErrors,pendingContinuity,
  };
}

function loadOiioiiPromptsBySeg(toonsDir, oiioiiDir, historical=()=>false) {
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
      const compRatio = String(cNode?.generation_config?.ratio ?? '').trim();
      const entryRatio = String(m?.ratio ?? '').trim();
      const compRes = String(cNode?.generation_config?.resolution ?? '').trim();
      const entryRes = String(m?.resolution ?? '').trim();
      const compModelFam = resolveOiioiiConfigModelFamily(
        cNode?.generation_config?.mcp_method_name,
        cNode?.generation_config?.model_version,
      );
      const compModelLabel = compModelFam.startsWith('conflict:')
        ? compModelFam
        : String(cNode?.generation_config?.model_version || cNode?.generation_config?.mcp_method_name || '').trim();
      const entryModel = String(m?.model ?? '').trim();
      const rec = {
        _key: `${dirName}::${m.client_id || seg}`,
        workspace: dr.workspaceId, version: dr.derivedFrom, compositionVersion: comp?.derivedFrom, clientId: m.client_id,
        assetId: m.oiioiiAssetId, status: m.status, mode: m.mode, recordId: m.recordId,
        hashes: m.refSha256s, uris: m.refUris, downloadedSha256: m.downloadedSha256,
        seg,
        epNum,
        duration: Number(m.duration),
        ratio: compRatio || entryRatio || null,
        compRatio: compRatio || null,
        entryRatio: entryRatio || null,
        resolution: compRes || entryRes || null,
        compResolution: compRes || null,
        entryResolution: entryRes || null,
        model: compModelFam || entryModel || null,
        compModel: compModelLabel || null,
        compModelFam: compModelFam || null,
        entryModel: entryModel || null,
        prompt,
        promptSha256: sha256Str(prompt),
        refLocalPaths,
        pending: isOiioiiPendingEntry(m),
        retry: /^(failed|error)$/iu.test(String(m.status).trim()),
        hasGenerated: isOiioiiGeneratedEntry(m.status ? { status: m.status } : m),
        file: m.adoptedLocalFile || m.downloadedLocalFile || m.localPath,
        sourceDir: dirName,
      };
      if (historical(rec)) continue;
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

// 先按冻结模式定范围，再逐镜验全量草稿。禁止从失败列表倒推一个能通过的批次。
export function planOmniBatch(manifests, withFrames = false) {
  const ep = manifests.episodes[0];
  if (ep?.scope?.repair) throw Error('返修分集只按返修批核验，不可当作首批');
  if (!manifests.episodeFilter || manifests.episodes.length !== 1 || manifests.standaloneShots.length
    || (!withFrames && !ep?.serialTailShots?.length) || !ep.script?.sha256 || !ep.oiioiiDir) {
    throw Error('首批须绑定单集冻结剧本和 Oii 目录，全能首批另须有串行实尾');
  }
  const included = new Set(), locked = new Set();
  for (const shot of ep.shots) {
    const plan = inspectOiiModePlan(shot);
    if (shot.targetChannel !== 'oiioii' || shot.model !== 'happywan' || plan.errors.length
      || shot.refs.some(r => r.from || r.sourceVideo || !r.rel || !r.sha256)
      || included.has(shot.seg) || locked.has(shot.seg)) throw Error('全能首批镜头声明无效 ' + shot.seg);
    if (shot.mode === 'omni2Video' && !plan.required) included.add(shot.seg);
    else if (['firstframe2Video','frame2Video'].includes(shot.mode) && plan.required === shot.mode) locked.add(shot.seg);
    else throw Error('全能首批模式不明确 ' + shot.seg);
  }
  if (withFrames) for (const seg of locked) included.add(seg);
  if (!included.size || ep.serialTailShots.some(s => !included.has(s.refs[0].from))) {
    throw Error('串行实尾上游必须在首批内');
  }
  return { included, locked };
}

export function planRepairBatch(manifests, syncPolicy = {}) {
  const [ep] = manifests.episodes;
  if (!manifests.episodeFilter || manifests.episodes.length !== 1 || manifests.standaloneShots.length ||
      !ep?.scope?.repair || !ep.script?.sha256 || !ep.oiioiiDir || !ep.scope.pending.length) {
    throw Error('返修批须指定单集、执行稿、本批待拍镜及独立 Oii 目录');
  }
  const included = new Set(ep.scope.pending), locked = new Set();
  for (const shot of ep.shots) {
    if (!included.has(shot.seg)) continue;
    const plan = inspectOiiModePlan(shot);
    if (resolveEpisodeShotVideoRoute(shot, syncPolicy).platform !== 'oiioii' || plan.errors.length ||
        shot.refs.some(r => !r.rel || !r.sha256 || (r.from && (!r.sourceVideo ||
          !ep.scope.upstream.some(s => s.seg === r.from))))) throw Error('返修批模式、实尾上游或附件无效 ' + shot.seg);
    if (plan.required) locked.add(shot.seg);
  }
  return { included, locked };
}

export function loadHeldDrafts(ctx, manifests, toonsDir, syncPolicy, remoteHash) {
  return manifests.episodes.flatMap(ep => (ep.scope?.held || []).map(item => {
    const [id, ver, extra] = item.version.split('@');
    if (id !== ep.assetId || !ver || extra !== undefined) throw Error('独立留置来源分集不符 ' + item.seg);
    const original = frozenEpisode(ctx,ep,ver);
    const shot = prepareEpisodeShotVideoTarget(normalizeManifestShot(item.shot, ep.episode, item.version, syncPolicy.aspectRatio), syncPolicy);
    resolveFrozenDigests(ctx,[shot]);
    return bindHeldDraft({ ctx, ep, item, original, shot, toonsDir, remoteHash });
  }));
}

// 源版本只用于解释历史记录为什么能与本批同号共存。未验证的历史仍保留，不能拿它豁免重号。
function ownsPriorTake(ctx,ep,row) {
  if (!/^\d+\.\d+\.\d+$/u.test(row?.sourceVersion) || row.sourceVersion===ep.version) return false;
  try {
    const {shots}=frozenEpisode(ctx,ep,row.sourceVersion);
    return shots.filter(x=>x.seg===row.seg).length===1;
  } catch { return false; }
}
export function priorTakeWarnings(ctx,ep) {
  return (ep.priorTakes??[]).filter(r=>r.sourceVersion && !ownsPriorTake(ctx,ep,r))
    .map(r=>r.seg+' 历史来源 '+r.sourceVersion+' 未核到该镜。仅保留返修记录，不豁免同号节点。');
}

// 同一镜的旧条不能抢占新批镜号。只排除已核过身份和实物的历史成片，空稿、未知条次仍走反查。
export function registeredTake(ctx,toonsDir,ep,hit) {
  if (!hit.hasGenerated || hit.status!=='generated' || hit.pending || hit.retry || !hit.recordId || !hit.assetId ||
      !hit.file || !hit.version || hit.sourceDir===ep.oiioiiDir || hit.version===ep.ownerTag) return false;
  const rows=(ep.priorTakes||[]).filter(r=>r.seg===hit.seg && r.recordId===hit.recordId &&
    r.sourceAssetId===hit.assetId && r.source?.sha256===hit.downloadedSha256 &&
    ep.assetId+'@'+r.sourceVersion===hit.version);
  if (rows.length!==1 || !ownsPriorTake(ctx,ep,rows[0])) return false;
  try {
    return 本地路径(toonsDir,hit.file)===verifiedFile(ctx.dir,rows[0].source,hit.seg);
  } catch { return false; }
}

// 已回上游保留在原批。读取同一 EP 冻结版和原目录，不复制云端节点到新批。
export function readUpstreamBatch(ctx,toonsDir,ep,s,shot,policy) {
  const version=s.sourceVersion;
  if (!version || !/^\d+\.\d+\.\d+$/u.test(version) || version===ep.version) throw Error(s.seg+' 缺独立上游版本');
  const owner=ep.assetId+'@'+version;
  const data=frozenEpisode(ctx,ep,version);
  const old=data.shots?.filter(r=>r.seg===s.seg);
  const dir=s.sourceDir||data.oiioii_dir;
  if (old?.length!==1 || data.episode!==ep.episode || !dir || dir===ep.oiioiiDir) throw Error(s.seg+' 上游跨集、同批或镜号不唯一');
  const ref=prepareEpisodeShotVideoTarget(normalizeManifestShot(old[0],ep.episode,owner,policy.aspectRatio),policy);
  resolveFrozenDigests(ctx,[ref]);
  const index=loadOiioiiPromptsBySeg(null,本地路径(toonsDir,dir));
  const matching=index.allRecords.filter(r=>r.seg===s.seg);
  const hit=matching[0];
  checkUpstream(ctx,toonsDir,s,hit);
  const identity=r=>[r.oiioiiSha256,r.duration,r.mode,r.ratio,r.resolution,r.videoRoute.platform,
    r.videoRoute.model,r.refs.map(a=>[a.rel,a.sha256])];
  if (matching.length!==1 || hit.version!==owner || hit.compositionVersion!==owner || hit.pending || hit.retry || hit.status!=='generated' ||
      hit.promptSha256!==ref.oiioiiSha256 || hit.duration!==ref.duration || hit.mode!==ref.mode ||
      hit.ratio!==ref.ratio || hit.resolution!==ref.resolution ||
      !isDeepStrictEqual(hit.hashes,ref.refs.map(a=>a.sha256)) ||
      !isDeepStrictEqual(hit.refLocalPaths,ref.refs.map(a=>a.rel)) ||
      !isDeepStrictEqual(identity(ref),identity(shot))) throw Error(s.seg+' 已回上游清单或规格漂移');
  for (const a of ref.refs) verifiedFile(toonsDir,{path:a.rel,sha256:a.sha256},s.seg);
  return hit;
}

function checkUpstream(ctx, toonsDir, s, hit) {
  const file = verifiedFile(ctx.dir, s.file, s.seg + ' 已回上游');
  if (!hit?.hasGenerated || hit.assetId !== s.assetId || hit.recordId !== s.recordId ||
      hit.downloadedSha256 !== s.file.sha256 || !hit.file || 本地路径(toonsDir, hit.file) !== file)
    throw Error(s.seg + ' 已回上游记录、节点或原片不符，禁止重复生成');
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
  batch = null,
  webTicket = null,
  heldDrafts = [],
}) {
  const repair = batch === '返修批';
  const scope = repair ? planRepairBatch(manifests, syncPolicy) : batch ? planOmniBatch(manifests, batch === '画布首批') : null;
  const withFrames = batch === '画布首批' || (repair && scope.locked.size > 0 && syncReport?.模式 !== 'offline');
  if (batch != null && !repair && !withFrames && batch !== '全能首批') throw Error('未知同步批次 ' + batch);
  const errors = [...(manifests.bindingErrors || [])];
  if (syncReport?.模式!=='offline')errors.push(...(manifests.pendingContinuity||[]));
  if (manifests.episodes?.some(e => e.scope?.repair) && !repair) errors.push('返修分集须按单集返修批核对');
  if (repair && heldDrafts.length !== manifests.episodes[0].scope.held.length) errors.push('独立留稿证据不完整');
  let webFrames;
  if (withFrames) {
    try {
      webFrames = verifyWebFrames(webTicket, manifests.episodes[0], scope.locked, syncReport);
    } catch (err) {
      errors.push(err.message);
    }
  }
  const verifiedShots = [];

  if (manifests.adoptedEpCount === 0 && manifests.adoptedShotCount === 0) {
    errors.push(
      `主源缺少已采用的分集/镜头清单（当前采用资产 ${totalAdoptedCount} 条，EP=0、SHOT=0）：同步门禁必须从已采用版本的镜头清单起查，禁止在未冻结采用本集镜头清单时放行！`,
    );
    return { ok: false, errors, verifiedVersions: [], verifiedShots: [] };
  }

  if (manifests.allShots.length === 0) {
    errors.push('当前筛选范围内未命中任何已采用分集/镜头记录，无法确认本批技术范围。');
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
  const repairEp=repair?manifests.episodes[0]:null;
  const oiioiiIdx=loadOiioiiPromptsBySeg(toonsDir,oiioiiDir,hit=>repairEp && registeredTake(ctx,toonsDir,repairEp,hit));
  for (const prior of repairEp?.scope.upstream || []) {
    if (!prior.sourceVersion) continue;
    try {
      const item=repairEp.shots.find(sh=>sh.seg===prior.seg);
      const hit=readUpstreamBatch(ctx,toonsDir,repairEp,prior,prepareEpisodeShotVideoTarget(item,syncPolicy),syncPolicy);
      const key='ep'+item.epNum+'::'+prior.seg;
      const active=oiioiiIdx.byScoped.get(key);
      if (active && !isDeepStrictEqual(active,hit)) errors.push(prior.seg+' 已回上游与活跃目录冲突');
      if (!active) {oiioiiIdx.allRecords.push(hit);oiioiiIdx.byScoped.set(key,hit);}
    } catch(e) {errors.push(e.message);}
  }
  if (enableOiioii && oiioiiIdx.duplicateErrors.length > 0) {
    errors.push(...oiioiiIdx.duplicateErrors);
  }

  const matchedTfKeys = new Set();
  const matchedOiKeys = new Set();

  const findUniqueBySeg = (records, seg) => {
    const hits = records.filter(r => r.seg === seg);
    return hits.length === 1 ? hits[0] : null;
  };

  for (const sourceShot of manifests.allShots) {
    const shot = prepareEpisodeShotVideoTarget(sourceShot, { ...syncPolicy, enableOiiOii: enableOiioii });
    const { platform: expectedTarget, model: expectedModel } = shot.videoRoute;
    if (expectedTarget === 'edit_pending') {
      errors.push(shot.seg + ' ' + shot.videoRoute.reason);
      continue;
    }
    if (expectedTarget === 'invalid_duration') {
      errors.push(`采用镜头 ${shot.seg} (${shot.ownerTag}) 的时长 ${shot.duration}s 或指定通道不适用模型 ${expectedModel}`);
      continue;
    }
    const tfHit = shot.epNum !== null
      ? (tfByScoped.get(`ep${shot.epNum}::${shot.seg}`) ?? tfUnscopedBySeg.get(shot.seg) ?? null)
      : (tfUnscopedBySeg.get(shot.seg) ?? findUniqueBySeg(allTfRecords, shot.seg));
    const oiHit = shot.epNum !== null
      ? (oiioiiIdx.byScoped.get(`ep${shot.epNum}::${shot.seg}`) ?? oiioiiIdx.unscopedBySeg.get(shot.seg) ?? null)
      : (oiioiiIdx.unscopedBySeg.get(shot.seg) ?? findUniqueBySeg(oiioiiIdx.allRecords, shot.seg));
    if (tfHit) matchedTfKeys.add(tfHit._key);
    if (oiHit) matchedOiKeys.add(oiHit._key);
    if (repair) {
      const ep = manifests.episodes[0];
      const upstream = ep.scope.upstream.find(s => s.seg === shot.seg);
      if ((!upstream?.sourceVersion && (oiHit?.sourceDir !== ep.oiioiiDir || oiHit?.version !== ep.ownerTag ||
          oiHit?.compositionVersion !== ep.ownerTag)) ||
          (scope.included.has(shot.seg) && (oiHit?.status !== 'empty' || oiHit.recordId || oiHit.file)))
        errors.push('返修批目录、版本或待拍空稿状态不一致 ' + shot.seg);
      if (upstream) {
        try { checkUpstream(ctx, toonsDir, upstream, oiHit); } catch (err) { errors.push(err.message); }
      }
    }

    let tailEvidence;
    // 只查待生成目标。跨端同镜号按集定位，优先核已登记原片，空稿与在途不能拿旧图并发。
    if (expectedTarget === 'toonflow' ? tfHit && !tfHit.hasGenerated : oiHit?.pending || oiHit?.retry) {
      tailEvidence=inspectTailFrame(shot, { errors, resolve: name => 本地路径(toonsDir, name), upstream: matches => {
        const hits = [...oiioiiIdx.allRecords, ...allTfRecords].filter(row => matches(row.seg, row.epNum));
        return { blocked: hits.length !== 1 || !hits[0].hasGenerated, file: hits[0]?.file };
      } });
    }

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
      let tfDrifted = false;
      const expectedTfRatio = String(shot.ratio || syncPolicy.aspectRatio || '16:9').trim();
      if (!tfHit.ratio || tfHit.ratio !== expectedTfRatio) {
        errors.push(`已采用镜头画幅漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${expectedTfRatio} != Toonflow 画布 (${tfHit.canvas})=${tfHit.ratio || '缺失'}`);
        tfDrifted = true;
      }
      const expectedTfRes = String(shot.resolution || '720p').trim().toLowerCase();
      if (!tfHit.resolution || String(tfHit.resolution).trim().toLowerCase() !== expectedTfRes) {
        errors.push(`已采用镜头分辨率漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.resolution || '720p'} != Toonflow 画布 (${tfHit.canvas})=${tfHit.resolution || '缺失'}`);
        tfDrifted = true;
      }
      const expectedTfModel = canonicalizeVideoModelFamily(expectedModel);
      if (!tfHit.modelId || canonicalizeVideoModelFamily(tfHit.modelId) !== expectedTfModel) {
        errors.push(`已采用镜头模型漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.model || 'seedance2.5'} != Toonflow 画布 (${tfHit.canvas})=${tfHit.modelId || '缺失'}`);
        tfDrifted = true;
      }
      if (tfDrifted) continue;
      if (tfHit.promptHash !== shot.toonflowSha256 && (isHappyWanOiioiiPolicy(syncPolicy) || tfHit.promptHash !== shot.promptSha256)) {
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
        ...(tailEvidence?.sourceSha256?{实尾出处:tailEvidence}:{}),
        去向: 'toonflow',
        画布或目录: tfHit.canvas,
        时长秒: shot.duration,
        提示词SHA256: tfHit.promptHash,
      });
    } else if (expectedTarget === 'oiioii') {
      if (!oiHit) {
        const wrongHint = tfHit ? `（实际却滞留在 Toonflow 画布 ${tfHit.canvas}）` : '（OiiOii 清单中未找到该分段）';
        errors.push(`已采用镜头缺失去向阻断 [${shot.ownerTag} :: ${shot.seg}]：应路由至 OiiOii (${expectedModel} · ${shot.duration}s)${wrongHint}`);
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
      let oiDrifted = false;
      const frameIntent = oiHit.pending && oiiFrameIntent(shot);
      if (frameIntent) {
        const issues = [...frameIntent.errors];
        // 此入口只核画布，CLI 干跑回执不证明空稿的实际模式。
        const excluded = batch === '全能首批' && scope.locked.has(shot.seg);
        if (syncReport?.模式 !== 'offline' && frameIntent.required && !excluded
          && webFrames?.get(shot.seg)?.required !== frameIntent.required) {
          issues.push(`Oii 空草稿接口只返回参考列表，无法证明已锁定 ${frameIntent.required}，禁止据此手点`);
        }
        for (const issue of issues) errors.push(`[Oii 锁帧阻断] ${shot.seg} ${issue}`);
        if (issues.length) oiDrifted = true;
      }
      const expectedOiRatio = String(shot.ratio || syncPolicy.aspectRatio || '16:9').trim();
      if (!oiHit.compRatio || oiHit.compRatio !== expectedOiRatio || (oiHit.entryRatio && oiHit.entryRatio !== expectedOiRatio)) {
        const actualRatio = (!oiHit.compRatio || oiHit.compRatio !== expectedOiRatio) ? (oiHit.compRatio || '缺失') : oiHit.entryRatio;
        errors.push(`已采用镜头画幅漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${expectedOiRatio} != OiiOii 清单 (${oiHit.sourceDir})=${actualRatio}`);
        oiDrifted = true;
      }
      const expectedOiRes = String(shot.resolution || '1080p').trim().toLowerCase();
      const actualOiCompRes = oiHit.compResolution ? oiHit.compResolution.toLowerCase() : '';
      const actualOiEntryRes = oiHit.entryResolution ? oiHit.entryResolution.toLowerCase() : '';
      if (!actualOiCompRes || actualOiCompRes !== expectedOiRes || (actualOiEntryRes && actualOiEntryRes !== expectedOiRes)) {
        const actualRes = (!actualOiCompRes || actualOiCompRes !== expectedOiRes) ? (oiHit.compResolution || '缺失') : oiHit.entryResolution;
        errors.push(`已采用镜头分辨率漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.resolution || '1080p'} != OiiOii 清单 (${oiHit.sourceDir})=${actualRes}`);
        oiDrifted = true;
      }
      const expectedOiModel = canonicalizeVideoModelFamily(expectedModel);
      const actualOiCompModel = oiHit.compModelFam || canonicalizeVideoModelFamily(oiHit.compModel);
      const actualOiEntryModel = canonicalizeVideoModelFamily(oiHit.entryModel);
      if (!actualOiCompModel || actualOiCompModel !== expectedOiModel || (actualOiEntryModel && actualOiEntryModel !== expectedOiModel)) {
        const actualModel = (!actualOiCompModel || actualOiCompModel !== expectedOiModel) ? (oiHit.compModel || actualOiCompModel || '缺失') : oiHit.entryModel;
        errors.push(`已采用镜头模型漂移 [${shot.ownerTag} :: ${shot.seg}]：采用清单=${shot.model || expectedOiModel} != OiiOii 清单 (${oiHit.sourceDir})=${actualModel}`);
        oiDrifted = true;
      }
      if (oiDrifted) continue;
      if (oiHit.promptSha256 !== shot.oiioiiSha256 && (isHappyWanOiioiiPolicy(syncPolicy) || oiHit.promptSha256 !== shot.promptSha256)) {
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
      if (!scope || scope.included.has(shot.seg)) verifiedShots.push({
        seg: shot.seg,
        采用版本: shot.ownerTag,
        ...(tailEvidence?.sourceSha256?{实尾出处:tailEvidence}:{}),
        去向: 'oiioii',
        画布或目录: oiHit.sourceDir,
        ...(webFrames?.has(shot.seg) ? { 网页已核模式: webFrames.get(shot.seg).required }
          : frameIntent ? { 待核锁帧模式: frameIntent.required } : {}),
        时长秒: shot.duration,
        提示词SHA256: oiHit.promptSha256,
      });
    }

    // 校验本地参考素材磁盘字节完整性（强制要求路径位于工作区内，且绑定 sha256 或可验证的冻结素材版本）
    for (const ref of shot.refs) {
      if (!ref.rel || !toonsDir) continue;
      if (path.isAbsolute(ref.rel) || /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(ref.rel)) {
        errors.push(`已采用镜头参考素材路径越界阻断 [${shot.ownerTag} :: ${shot.seg}]：${ref.rel} 不得使用绝对路径或越出工作区目录`);
        continue;
      }
      let absRef;
      try {
        absRef = 本地路径(toonsDir, ref.rel);
      } catch {
        errors.push(`已采用镜头参考素材路径越界阻断 [${shot.ownerTag} :: ${shot.seg}]：${ref.rel} 非有效工作区内相对路径`);
        continue;
      }
      const expectedSha = ref.sha256 ? String(ref.sha256).trim().toLowerCase() : frozenDigest(ctx,ref);
      if (!fs.existsSync(absRef)) {
        errors.push(`已采用镜头素材缺失 [${shot.ownerTag} :: ${shot.seg}]：找不到 ${ref.rel}`);
      } else if (!expectedSha) {
        errors.push(
          `已采用镜头素材缺少内容哈希绑定 [${shot.ownerTag} :: ${shot.seg}]：${ref.rel} 未记录 sha256 且未绑定可验证冻结素材版本，请补录 sha256 或重新执行「接入 保存版本」+「质检 采用」锁定字节后再手点`,
        );
      } else if (文件摘要(absRef).sha256 !== expectedSha) {
        errors.push(`已采用镜头素材字节漂移 [${shot.ownerTag} :: ${shot.seg}]：${ref.rel} 磁盘哈希与采用快照不一致`);
      }
    }
  }

  if (scope) {
    const live = syncReport?.OiiOii明细 || [];
    const ep = manifests.episodes[0];
    for (const shot of ep.shots) {
      if (repair && !scope.included.has(shot.seg)) continue;
      const key = ep.oiioiiDir + '/' + shot.seg;
      const details = live.filter(row => row.seg === key || (row.seg === shot.seg && row.sourceDir === ep.oiioiiDir));
      if (details.length !== 1 || !details[0].matched || details[0].status !== 'empty'
        || (syncReport.模式 !== 'offline' && (!details[0].assetId || !details[0].remotePromptHash
          || details[0].remotePromptHash !== details[0].promptHash))) errors.push(batch + '缺空草稿核对记录 ' + key);
    }
    if (verifiedShots.length !== scope.included.size || verifiedShots.some(s =>
      s.去向 !== 'oiioii' || !scope.included.has(s.seg))) errors.push(batch + '实核镜头范围不一致');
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
      if (repair && heldDrafts.some(item => matchesHeldRecord(rec, item))) continue;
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
    ...(scope ? { excludedLocks: withFrames ? [] : [...scope.locked] } : {}),
    ...(webFrames ? { webFrames: [...webFrames.values()] } : {}),
  };
}

export function verifyCanvasSnapshot(diskPath, relative, expectedDiskSha256, snapshot, { allowName = false } = {}) {
  if (typeof snapshot === 'string' && snapshot) {
    assertIndependentSnapshot(diskPath, snapshot);
    snapshot = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
  }
  const memoryCanvas = Array.isArray(snapshot?.nodes) ? snapshot
    : snapshot?.[relative] ?? (allowName ? snapshot?.[path.posix.basename(relative)] : null);
  if (!memoryCanvas) throw Error('Toonflow 写前校验阻断：请通过 --内存画布 提供 ' + relative + ' 的独立读回快照');
  const guard = checkToonflowWriteGuard({ diskPath, memoryCanvas, expectedDiskSha256 });
  if (!guard.允许写入) throw Error('Toonflow 写前校验阻断 (' + relative + ')：' + guard.结论);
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
  const reqVer = r.版本 ?? r.版本号;
  const ver = reqVer ? String(reqVer).trim() : adoptedRow.版本号;
  if (ver !== adoptedRow.版本号) {
    throw Error(`只能从当前采用版本派生（${assetId} 当前采用 ${adoptedRow.版本号}，请求版本 ${ver}）`);
  }
  const snap = 精确版本(ctx, assetId, ver);
  for (const ref of snap.body?.refs || []) {
    const refCur = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(ref.asset_id);
    const isSharedProgressiveDoc = /-(?:STATE|WORLD|PLOT|CHAR|LOC|PROP)-\d+$/iu.test(String(ref.asset_id || ''));
    if (isSharedProgressiveDoc && refCur && compareSemverTriple(ref.version, refCur.版本号) <= 0) {
      精确版本(ctx, ref.asset_id, ref.version);
    } else {
      当前引用(ctx, ref.asset_id, ref.version);
    }
  }
  if (snap.body?.type !== 'EP') throw Error(`派生源须为 EP 类型资产，实际为 ${snap.body?.type}`);

  const manifests = loadAdoptedEpisodeManifests(ctx);
  const epManifest = manifests.episodes.find(e => e.assetId === assetId && e.version === ver);
  if (!epManifest) throw Error(`未能加载已采用分集清单：${assetId}@${ver}`);
  if (epManifest.bindingErrors?.length > 0) {
    throw Error(`采用分集绑定校验未通过：${epManifest.bindingErrors.join('；')}`);
  }

  const syncPolicy = 读取项目同步规则(ctx.dir, { strict: true });
  const toonsDir = r.工作区
    ? 安全输出路径(ctx.dir, r.工作区)
    : path.join(ctx.dir, '生产过程', '制作准备', 'Toonflow工作区');

  const enableOiioii = r.纯Toonflow
    ? false
    : (r.OiiOii目录 ? true : syncPolicy.enableOiiOii !== false);
  if (r.纯Toonflow && syncPolicy.enableOiiOii !== false) {
    const conflictSegs = epManifest.shots
      .filter(sh => resolveEpisodeShotVideoRoute(sh, syncPolicy).platform === 'oiioii')
      .map(sh => `${sh.seg}(${sh.duration}s)`);
    if (conflictSegs.length > 0) {
      throw Error(
        `--纯Toonflow 与项目配置/同步规则.json 冲突：当前项目未设置 "enableOiiOii": false，${conflictSegs.join('、')} 按双端规则应走 OiiOii，强行派生到 Toonflow 将导致 sync --check 失败。请先在 配置/同步规则.json 显式配置 "enableOiiOii": false，或为特例镜头声明 allowShortInToonflow: true。`,
      );
    }
  }
  const toonflowShots = [];
  const oiioiiShots = [];
  const routedShots = epManifest.shots.map(shot =>
    prepareEpisodeShotVideoTarget(shot, { ...syncPolicy, enableOiiOii: enableOiioii }));
  for (const sh of routedShots) {
    const { platform: dest, model } = sh.videoRoute;
    if (dest === 'edit_pending') throw Error(sh.seg + ' ' + sh.videoRoute.reason);
    if (dest === 'invalid_duration') {
      throw Error(`镜头 ${sh.seg} 的时长 ${sh.duration}s 或指定通道不适用模型 ${model}。请按入口规格调整时长或拍法。`);
    }
    const prior=epManifest.scope.upstream.find(s=>s.seg===sh.seg && s.sourceVersion);
    if (prior) {
      readUpstreamBatch(ctx,toonsDir,epManifest,prior,sh,syncPolicy);
      continue;
    }
    if (dest === 'oiioii') oiioiiShots.push(sh);
    else toonflowShots.push(sh);
  }

  const allowOverwriteGenerated = Boolean(r.允许改已出片 || r.允许覆盖已出片);

  // 0. 落盘前先完成全部输出路径合法性校验（防止中途路径非法留下半套产物）
  const epTag = epManifest.epNum !== null ? `第${epManifest.epNum}集` : epManifest.episode;
  const canvasRel = normalizeSlash(
    r.画布文件 || epManifest.canvasFile || `${String(10 + (epManifest.epNum || 1)).padStart(2, '0')} 制作｜正剧${epTag}.json`,
  );
  const canvasAbs = path.isAbsolute(canvasRel)
    ? 安全输出路径(ctx.dir, canvasRel)
    : 安全输出路径(ctx.dir, 本地路径(toonsDir, canvasRel));
  const oiRel = epManifest.oiioiiDir || `OiiOii_${epManifest.episode}`;
  const oiDir = r.OiiOii目录
    ? 安全输出路径(ctx.dir, r.OiiOii目录)
    : (path.isAbsolute(oiRel)
        ? 安全输出路径(ctx.dir, oiRel)
        : 安全输出路径(ctx.dir, 本地路径(toonsDir, oiRel)));
  const handoffRel = r.输出交接单 || handoffPath(epManifest);
  const handoffAbs = 安全输出路径(ctx.dir, handoffRel);
  const handoffDir = path.dirname(handoffAbs);

  // 1a. 预校验已存在 Toonflow 画布（在途节点拒绝破坏，已出片节点受保护，写盘前强制过写前哈希校验）
  const canvasExisted = (!epManifest.scope.repair || toonflowShots.length>0) && fs.existsSync(canvasAbs);
  let canvasSha = null;
  let existingCanvas = null;
  const existingGeneratedBySeg = new Map();
  const existingVgBySeg = new Map();
  if (canvasExisted) {
    const original = fs.readFileSync(canvasAbs);
    canvasSha = SHA(original);
    existingCanvas = JSON.parse(original.toString('utf8'));
    const inFlightNodes = (existingCanvas.nodes || []).filter(n => inspectToonflowNodeLifecycle(n).inFlight);
    if (inFlightNodes.length > 0) {
      throw Error(`目标画布 ${canvasRel} 存在 ${inFlightNodes.length} 个在途生成节点（${inFlightNodes.map(n => n.id).join(', ')}），拒绝覆盖！`);
    }
    if (!r.内存画布) {
      throw Error(`目标 Toonflow 画布 ${canvasRel} 已存在，覆盖写盘前必须通过 --内存画布 提供 MCP 读回快照完成写前哈希校验！`);
    }
    verifyCanvasSnapshot(canvasAbs, canvasRel, canvasSha,
      typeof r.内存画布 === 'string' ? 本地路径(ctx.dir, r.内存画布) : r.内存画布, { allowName: true });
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
      const tfRatioSame = !nextShot || !n.data?.ratio || String(n.data.ratio).trim() === String(nextShot.ratio || '16:9').trim();
      const tfResSame = !nextShot || !n.data?.resolution || String(n.data.resolution).trim().toLowerCase() === String(nextShot.resolution || '720p').trim().toLowerCase();
      const expectedNextTfFam = canonicalizeVideoModelFamily(nextShot?.videoRoute.model);
      const tfModelSame = !nextShot || !n.data?.model || canonicalizeVideoModelFamily(n.data.model) === expectedNextTfFam;
      if (
        !nextShot
        || String(n.data?.prompt || '') !== nextShot.toonflowPrompt
        || Number(n.data?.duration) !== Number(nextShot.duration)
        || !refsSame
        || !tfRatioSame
        || !tfResSame
        || !tfModelSame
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
  const oiCompExisted = fs.existsSync(oiCompPath);
  // 只有新目录或空目录能初始化。单边残留无法证明另一半属于谁，不能借本次派生补写。
  if (epManifest.scope.repair && fs.existsSync(oiDir) && fs.readdirSync(oiDir).length &&
      (!oiDrExisted || !oiCompExisted || !fs.lstatSync(oiDrPath).isFile() || !fs.lstatSync(oiCompPath).isFile())) {
    throw Error('返修批目录残缺，需要同版 oiioii_drafts_result.json 与 oiioii_composition.json，请先核对旧台账或使用独立空目录');
  }
  let existingOiDr = null;
  let existingOiComp = null;
  let drSha = null, compSha = null;
  const existingOiBySeg = new Map();
  const preservedHistoryEntries = [];
  if (oiDrExisted) {
    const drBytes = fs.readFileSync(oiDrPath);
    const compBytes = oiCompExisted ? fs.readFileSync(oiCompPath) : null;
    existingOiDr = JSON.parse(drBytes.toString('utf8'));
    existingOiComp = compBytes ? JSON.parse(compBytes.toString('utf8')) : null;
    if (epManifest.scope.repair) {
      drSha = SHA(drBytes);
      compSha = SHA(compBytes);
      if (existingOiDr?.derivedFrom !== epManifest.ownerTag || existingOiComp?.derivedFrom !== epManifest.ownerTag)
        throw Error('返修批目录已有其他版本或归属不明，请改用该批独立目录，保留旧台账');
      const { mapping } = existingOiDr, { nodes } = existingOiComp;
      const ids = rows => new Set(Array.isArray(rows) ? rows.map(row => row?.client_id) : []);
      const mapped = ids(mapping), composed = ids(nodes);
      if (!mapped.size || mapped.size !== mapping.length || composed.size !== nodes?.length ||
          !isDeepStrictEqual(mapped, composed) || mapping.some(row => !row?.client_id || !row.seg))
        throw Error('返修批目录残缺，映射与合成节点不能一一对应，请先核对旧台账');
    }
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
      const oldShas = Array.isArray(m.refSha256s) ? m.refSha256s : null;
      const nextShas = nextSh ? nextSh.refs.map(x => x.sha256 || null) : [];
      const refShasMatch = !oldShas
        || (oldShas.length === nextShas.length && oldShas.every((shVal, i) => !shVal || !nextShas[i] || shVal === nextShas[i]));
      const refsMatch = (hasOldRefList
        ? (oldRefs.length === nextRefs.length && oldRefs.every((rel, i) => rel === nextRefs[i]))
        : (!isOiGenerated || nextRefs.length === 0))
        && refShasMatch;
      const promptMatch = oldCompNode
        ? (String(oldCompNode.prompt || '') === nextSh?.oiioiiPrompt)
        : !isOiGenerated;
      const oldGenCfg = oldCompNode?.generation_config || {};
      const oldOiRatio = String(oldGenCfg.ratio || m.ratio || '').trim();
      const oiRatioMatch = !nextSh || !oldOiRatio || oldOiRatio === String(nextSh.ratio || '16:9').trim();
      const oldOiRes = String(oldGenCfg.resolution || m.resolution || '').trim().toLowerCase();
      const oiResMatch = !nextSh || !oldOiRes || oldOiRes === String(nextSh.resolution || '1080p').trim().toLowerCase();
      const oldOiModelFam = resolveOiioiiConfigModelFamily(oldGenCfg.mcp_method_name, oldGenCfg.model_version)
        || canonicalizeVideoModelFamily(m.model);
      const nextOiModelFam = canonicalizeVideoModelFamily(nextSh?.videoRoute.model);
      const oiModelMatch = !nextSh || !oldOiModelFam || oldOiModelFam === nextOiModelFam;
      const sameSpec = Boolean(nextSh)
        && Number(m.duration) === Number(nextSh.duration)
        && promptMatch
        && refsMatch
        && oiRatioMatch
        && oiResMatch
        && oiModelMatch;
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
      } else if (!nextSh && m.oiioiiAssetId && !isOiGenerated) {
        preservedHistoryEntries.push({
          mapping: { ...m, status: 'superseded_empty', routingRetired: true },
          compNode: oldCompNode ? structuredClone(oldCompNode) : null,
        });
      }
    }
  }

  for (const s of epManifest.scope.upstream) {
    if (s.sourceVersion) continue;
    const hit = existingOiBySeg.get(s.seg);
    checkUpstream(ctx, toonsDir, s, hit && { ...hit, hasGenerated: isOiioiiGeneratedEntry(hit),
      assetId: hit.oiioiiAssetId, file: hit.adoptedLocalFile || hit.downloadedLocalFile || hit.localPath });
  }
  if (epManifest.scope.held.some(s => existingOiDr?.mapping?.some(m => m.oiioiiAssetId === s.node.assetId)))
    throw Error('独立留稿须保留原目录，请给本批指定独立目录');
  // 2. 在内存中构建全部待写入产物，随后一次原子交付（失败自动回滚）
  const stagedWrites = [];

  // 2a. 构建 Toonflow 画布（原地保留已有非视频节点、自定义连线、节点 UUID/promptModel/mode，并清理已移除分段的孤立自动 ref-* 节点）
  let derivedCanvasRel = null;
  if (toonflowShots.length > 0 || canvasExisted) {
    const inferRefMimeType = (relUrl, handleId) => {
      const ext = path.posix.extname(String(relUrl || '')).toLowerCase();
      const map = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.m4a': 'audio/mp4',
        '.flac': 'audio/flac',
        '.ogg': 'audio/ogg',
        '.mp4': 'video/mp4',
        '.mov': 'video/quicktime',
        '.mkv': 'video/x-matroska',
        '.webm': 'video/webm',
      };
      return map[ext] || (handleId === 'audio' ? 'audio/wav' : (handleId === 'video' ? 'video/mp4' : 'image/png'));
    };
    const buildRefHandles = (handleId) => (
      handleId === 'image'
        ? [
            { id: 'in', type: 'target', dataType: 'IMAGE', label: '来源图片' },
            { id: 'image', type: 'source', dataType: 'IMAGE', label: '图片输出' },
          ]
        : [
            {
              id: handleId,
              type: 'source',
              dataType: handleId.toUpperCase(),
              label: handleId === 'audio' ? '音频输出' : '视频输出',
            },
          ]
    );
    const DEFAULT_VG_HANDLES = [
      {
        id: 'in',
        type: 'target',
        dataType: ['IMAGE', 'VIDEO', 'AUDIO', 'STRING'],
        label: '图片、视频、音频、文本输入',
      },
      {
        id: 'video',
        type: 'source',
        dataType: 'VIDEO',
        label: '视频输出',
      },
    ];

    const AUTO_REF_ID_RE = /^ref-\d+$/u;
    const AUTO_REF_NODE_TYPES = new Set(['remote-imageNode', 'remote-audioNode', 'remote-videoNode']);
    const preservedNonVgNodes = canvasExisted
      ? (existingCanvas?.nodes || [])
        .filter(n => n?.type !== 'remote-videoGenerationNode')
        .map((n) => {
          const cloned = structuredClone(n);
          if (AUTO_REF_ID_RE.test(String(cloned?.id || '')) && AUTO_REF_NODE_TYPES.has(cloned?.type)) {
            cloned.initialized ??= false;
            const outs = cloned?.data?.outputs;
            if (outs && typeof outs === 'object') {
              for (const [hid, outObj] of Object.entries(outs)) {
                if (outObj?.value && typeof outObj.value === 'object' && outObj.value.url && !outObj.value.mimeType) {
                  outObj.value.mimeType = inferRefMimeType(outObj.value.url, hid);
                }
                if (cloned.data && (!Array.isArray(cloned.data.handles) || cloned.data.handles.every(h => !h?.label))) {
                  cloned.data.handles = buildRefHandles(hid);
                }
              }
            }
          }
          return cloned;
        })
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
      return Number.isFinite(y) ? Math.max(maxY, y + 420) : maxY;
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
            initialized: false,
            position: { x: 0, y: refY },
            data: {
              label: path.posix.basename(ref.rel),
              handles: buildRefHandles(handleId),
              outputs: {
                [handleId]: {
                  dataType: handleId.toUpperCase(),
                  value: {
                    url: ref.rel,
                    mimeType: inferRefMimeType(ref.rel, handleId),
                  },
                },
              },
            },
          });
          refY += handleId === 'audio' ? 220 : 420;
          refNodeIdByRel.set(ref.rel, { id: nid, handleId });
        }
        const srcInfo = refNodeIdByRel.get(ref.rel);
        edges.push({
          id: allocEdgeId(`e-${srcInfo.id}-${vgId}-${ref.slot}`),
          type: 'simplebezier',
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
      delete oldData.videoMode;
      delete oldData.contentProfile;
      delete oldData.refRoles;
      delete oldData.refHasCharacters;
      delete oldData.refCharacterIds;
      const keepPrefixedLabel = Boolean(
        oldVg?.data?.label
        && /^[①②③④⑤⑥⑦⑧⑨⑩\d]/u.test(String(oldVg.data.label).trim())
        && extractVgSegToken(oldVg.data.label) === sh.seg
        && (!sh.title || String(oldVg.data.label).includes(sh.title)),
      );
      const customTfModels = 读取项目同步规则(ctx?.dir)?.defaultToonflowModels || {};
      const defaultTfModel = String(sh.ratio || '16:9').trim() === '16:9'
        ? (customTfModels.landscape || '["newApiVideo","seedance2.5-301010-face"]')
        : (sh.refs.length > 0
          ? (customTfModels.verticalWithRefs || '["newApiVideo","seedance2.5-301010-full"]')
          : (customTfModels.verticalNoRefs || '["newApiVideo","seedance2.5-720p-deal"]'));
      nodes.push({
        ...(oldVg ? structuredClone(oldVg) : {}),
        id: vgId,
        type: 'remote-videoGenerationNode',
        initialized: oldVg?.initialized ?? false,
        position: oldVg?.position ? structuredClone(oldVg.position) : { x: 680, y: sIdx * 620 },
        data: {
          ...oldData,
          label: keepPrefixedLabel ? oldVg.data.label : `${sh.seg}｜${sh.title}`,
          duration: sh.duration,
          ratio: sh.ratio,
          resolution: sh.resolution,
          generateAudio: oldData.generateAudio ?? false,
          model: sh.model && sh.model !== 'auto'
            ? sh.model
            : (isHappyWanOiioiiPolicy(syncPolicy) && canonicalizeVideoModelFamily(oldData.model) !== 'seedance25'
              ? defaultTfModel : oldData.model || defaultTfModel),
          prompt: sh.toonflowPrompt,
          handles: Array.isArray(oldData.handles) && oldData.handles.length > 0 ? oldData.handles : DEFAULT_VG_HANDLES,
          other: oldData.other && typeof oldData.other === 'object' ? oldData.other : { resumeTaskId: '' },
          referenceOrder: { in: refOrderIn },
          ...(sh.targetChannel ? { targetChannel: sh.targetChannel } : {}),
          ...(sh.mode != null ? { videoMode: sh.mode } : {}),
          ...(sh.contentProfile ? { contentProfile: sh.contentProfile } : {}),
          ...(sh.refs.some(r => r.role) ? { refRoles: sh.refs.map(r => r.role || null) } : {}),
          ...(sh.refs.some(r => r.characterIds) ? { refCharacterIds: sh.refs.map(r => r.characterIds || null) } : {}),
          ...(sh.refs.some(r => typeof r.hasCharacter === 'boolean')
            ? { refHasCharacters: sh.refs.map(r => (typeof r.hasCharacter === 'boolean' ? r.hasCharacter : null)) }
            : {}),
          ...(sh.allowShortInToonflow ? { allowShortSeedance: true } : {}),
          ...(sh.chapter !== undefined ? { chapter: sh.chapter } : {}),
          ...(sh.chRange !== undefined ? { chRange: sh.chRange } : {}),
          ...(sh.flashback !== undefined ? { flashback: sh.flashback } : {}),
          ...(sh.adoptedVersion !== undefined ? { adoptedVersion: sh.adoptedVersion } : {}),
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
    const {
      nodes: _oldCanvasNodes,
      edges: _oldCanvasEdges,
      viewport: oldViewport,
      name: _legacyTopName,
      ...preservedCanvasTop
    } = existingCanvas || {};
    const validViewport = (
      oldViewport
      && [oldViewport.x, oldViewport.y, oldViewport.zoom].every(Number.isFinite)
      && oldViewport.zoom > 0
    )
      ? oldViewport
      : { x: 0, y: 0, zoom: 0.75 };

    stagedWrites.push({
      targetPath: canvasAbs,
      expectedSha256: canvasSha,
      content: JSON.stringify({
        ...preservedCanvasTop,
        toonflowCanvas: true,
        nodes: finalNodes,
        edges,
        viewport: validViewport,
      }, null, 2) + '\n',
    });
    if (toonflowShots.length > 0) {
      derivedCanvasRel = path.relative(ctx.dir, canvasAbs).replace(/\\/g, '/');
    }
  }

  // 2b. 构建 OiiOii 本地双清单，保留历史已出片、跨集记录与远端工作区元信息
  let derivedOiioiiRel = null;
  if (oiioiiShots.length > 0 || oiDrExisted) {
    const cachePath = path.join(oiDir, 'oiioii_upload_cache.json');
    const cacheShaPath = path.join(oiDir, '.oiioii_upload_sha256.json');
    const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
    const cacheShaMap = fs.existsSync(cacheShaPath) ? JSON.parse(fs.readFileSync(cacheShaPath, 'utf8')) : {};
    // 若本地参考素材原地覆盖换图（SHA-256 已变化），自动作废旧 URI 缓存强制重传，并禁止从历史台账复活旧 URI；
    // 若该路径在上一轮已落盘为 pending 占位 URI 且已记录当前 SHA，同样禁止无 SHA 历史条目在二次派生时复活旧 URI。
    const invalidatedRels = new Set();
    for (const sh of oiioiiShots) {
      for (const ref of sh.refs) {
        if (!ref.rel || !ref.sha256) continue;
        const prevRecordedSha = cacheShaMap[ref.rel];
        if (prevRecordedSha && prevRecordedSha !== ref.sha256) {
          delete cache[ref.rel];
          invalidatedRels.add(ref.rel);
        } else if (cache[ref.rel] && isPlaceholderUri(cache[ref.rel]) && prevRecordedSha === ref.sha256) {
          invalidatedRels.add(ref.rel);
        }
        cacheShaMap[ref.rel] = ref.sha256;
      }
    }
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
      for (let idx = 0; idx < oldEntry.refLocalPaths.length; idx++) {
        const rel = normalizeSlash(oldEntry.refLocalPaths[idx]);
        const uri = oldEntry.refUris[idx];
        if (!rel || !uri) continue;
        const oldSha = Array.isArray(oldEntry.refSha256s) ? oldEntry.refSha256s[idx] : null;
        if (invalidatedRels.has(rel) && (!oldSha || oldSha !== cacheShaMap[rel])) continue;
        if (oldSha && cacheShaMap[rel] && oldSha !== cacheShaMap[rel]) continue;
        const expectedType = inferRelMediaType(rel);
        if (uriMatchesMediaType(uri, expectedType) && (!cache[rel] || isPlaceholderUri(cache[rel]))) {
          cache[rel] = uri;
          if (oldSha && !cacheShaMap[rel]) cacheShaMap[rel] = oldSha;
        }
      }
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
      ...(existingOiDr?.mapping || []).map(x => x?.client_id),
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
        const prevSha = Array.isArray(preservedOi?.refSha256s) ? preservedOi.refSha256s[rIdx] : null;
        const shaInvalid = (invalidatedRels.has(ref.rel) && (!prevSha || prevSha !== ref.sha256))
          || Boolean(prevSha && ref.sha256 && prevSha !== ref.sha256);
        if (!shaInvalid && prevRel === ref.rel && uriMatchesMediaType(prevUri, ref.mediaType) && (!cached || isPlaceholderUri(cached))) {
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
      const { model, modelId, reason } = sh.videoRoute;
      const resolvedOiFam = canonicalizeVideoModelFamily(model);
      const oiModelSpec = (() => {
        if (modelId) {
          return { mcpMethod: 'generate_video_wan', modelVersion: modelId === 91 ? '4.0-prime' : '4.0', modelName: model };
        }
        if (resolvedOiFam === 'magi2') {
          return { mcpMethod: 'generate_video_magi2', modelVersion: 'magi-2', modelName: sh.model || 'magi-2' };
        }
        if (resolvedOiFam === 'seedance25') {
          return { mcpMethod: 'generate_video_seedance25', modelVersion: 'seedance2.5', modelName: sh.model || 'seedance2.5' };
        }
        if (resolvedOiFam === 'veo3') {
          return { mcpMethod: 'generate_video_veo3', modelVersion: sh.model || 'veo-3', modelName: sh.model || 'veo-3' };
        }
        const safeSlug = String(resolvedOiFam || sh.model || 'seedance25').replace(/[^a-z0-9]+/giu, '_').replace(/^_+|_+$/gu, '').toLowerCase() || 'custom';
        return { mcpMethod: `generate_video_${safeSlug}`, modelVersion: sh.model || resolvedOiFam, modelName: sh.model || resolvedOiFam };
      })();
      newEpisodeCids.push(cid);
      compNodes.push({
        client_id: cid,
        type: 'video',
        title: `${sh.seg}｜${sh.title}`,
        prompt: sh.oiioiiPrompt,
        expected_model: oiModelSpec.modelName,
        generation_config: {
          mcp_method_name: oiModelSpec.mcpMethod,
          model_version: oiModelSpec.modelVersion,
          ratio: sh.ratio,
          duration: sh.duration,
          resolution: sh.resolution,
        },
        references,
      });
      const {
        mode: _oldOiMode,
        contentProfile: _oldOiContentProfile,
        model_id: _oldOiModelId,
        refRoles: _oldOiRefRoles,
        refHasCharacters: _oldOiRefHasCharacters,
        refCharacterIds: _oldOiRefCharacterIds,
        ...cleanPreservedOi
      } = preservedOi || {};
      mapping.push({
        ...cleanPreservedOi,
        seg: sh.seg,
        client_id: cid,
        ep: epManifest.episode,
        status: preservedOi?.status || 'empty',
        duration: sh.duration,
        ratio: sh.ratio,
        model: oiModelSpec.modelName,
        ...(modelId ? { model_id: modelId } : {}),
        ...(sh.mode != null ? { mode: sh.mode } : {}),
        ...(sh.contentProfile ? { contentProfile: sh.contentProfile } : {}),
        routeReason: reason,
        resolution: sh.resolution,
        refUris,
        refLocalPaths: sh.refs.map(ref => ref.rel),
        refSha256s: sh.refs.map(ref => ref.sha256 || null),
        refRoles: sh.refs.map(ref => ref.role || null),
        ...(sh.refs.some(r => r.characterIds) ? { refCharacterIds: sh.refs.map(r => r.characterIds || null) } : {}),
        refHasCharacters: sh.refs.map(ref => (typeof ref.hasCharacter === 'boolean' ? ref.hasCharacter : null)),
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
    if (Object.keys(cacheShaMap).length > 0) {
      stagedWrites.push({
        targetPath: cacheShaPath,
        content: JSON.stringify(cacheShaMap, null, 2) + '\n',
      });
    }
    const expectedPrimaryOiModel = isLegacyMagi2OiioiiPolicy(syncPolicy)
      ? 'magi-2'
      : (/prime/i.test(String(syncPolicy?.oiioiiPrimaryModel || '')) ? 'happywan-prime' : 'happywan');
    stagedWrites.push({
      targetPath: oiCompPath,
      expectedSha256: epManifest.scope.repair ? compSha : undefined,
      content: JSON.stringify({
        derivedFrom: epManifest.ownerTag,
        expectedModel: expectedPrimaryOiModel,
        nodes: compNodes,
        groups: nextGroups,
      }, null, 2) + '\n',
    });
    stagedWrites.push({
      targetPath: oiDrPath,
      expectedSha256: epManifest.scope.repair ? drSha : undefined,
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
    `- **采用版本**：\`${epManifest.ownerTag}\` ｜ ${epManifest.scope.repair ? "本批清单镜数（含已回上游）" : "总镜数"}：**${epManifest.shots.length}**（Toonflow **${toonflowShots.length}** / OiiOii **${oiioiiShots.length}**）`,
    ...(epManifest.script?.path ? [`- **绑定剧本**：\`${epManifest.script.path}\`（SHA256: \`${String(epManifest.script.sha256 || '').slice(0, 16)}\`）`] : []),
    '',
  ];
  const retiredDrafts = preservedHistoryEntries.filter(({ mapping }) => mapping.routingRetired && mapping.oiioiiAssetId);
  mdLines.splice(2, 0, '> 仅供过词。核验范围随采用版本变化，技术核对不含付费授权或实际提交。', '');
  const scope = epManifest.scope;
  if (scope.repair || scope.waiting.length) mdLines.push(
    ...(scope.speech ? ['- '+scope.speech.摘要] : []),
    '- 本批候选 ' + scope.pending.join('、'),
    '- 已回上游 ' + (scope.upstream.map(s => s.seg).join('、') || '无') + '　已回片 ' + (scope.completed.map(s => s.seg).join('、') || '无'),
    '- 待实尾 ' + (scope.waiting.map(s => s.seg + ' ← ' + s.refs[0].from).join('、') || '无'),
    '- 独立留置（本批禁送） ' + (scope.held.map(s => s.seg + ' @ ' + s.version).join('、') || '无'), '');
  if (retiredDrafts.length > 0) {
    mdLines.push('**手点前清空改派前的 OiiOii 空草稿**',
      ...retiredDrafts.map(({ mapping }) => `- \`${mapping.seg}\` · \`${mapping.oiioiiAssetId}\``), '');
  }
  routedShots.filter(sh => scope.pending.includes(sh.seg)).forEach((sh, idx) => {
    const { platform, model, modelId, reason, needsSplit } = sh.videoRoute;
    const dest = platform === 'oiioii' ? 'OiiOii' : 'Toonflow';
    const parsedRange = parseChapterSpecToRange(sh.chRange ?? sh.chapters ?? sh.chapter);
    const chTag = parsedRange
      ? (parsedRange[0] === parsedRange[1] ? ` [Ch${parsedRange[0]}]` : ` [Ch${parsedRange[0]}-Ch${parsedRange[1]}]`)
      : '';
    mdLines.push(`### ${idx + 1}. \`${sh.seg}\`${chTag}（${sh.duration}s · ${sh.resolution} · ${dest}）`,
      `- **选模** \`${model}\`${modelId ? `（${modelId}）` : ''} · ${reason}`);
    if (needsSplit) mdLines.push('- **送前复核** 核对本镜是否要求锁定接触终态。刚体接触建议 3–5s，双锁须首尾实图与两侧接点一致。');
    const frameIntent = oiiFrameIntent(sh);
    if (frameIntent) {
      const header = frameIntent.required
        ? `- **禁止凭空稿手点** 需核实 \`${frameIntent.required}\`。画布普通参考无法证明锁帧。`
        : '- **禁止凭空稿手点** 视频模式声明存在冲突，需先核实锁帧模式与参考槽。';
      mdLines.push(header, ...frameIntent.errors.map(issue => '  - ' + issue));
    }
    sh.refs.forEach((ref, rIdx) => {
      const absMedia = path.resolve(toonsDir, ref.rel);
      const relLink = path.relative(handoffDir, absMedia).replace(/\\/g, '/');
      const labelPrefix = ref.mediaType === 'audio' ? '@音频' : (ref.mediaType === 'video' ? '@视频' : '@图片');
      const perTypeNo = sh.refs.slice(0, rIdx + 1).filter(x => x.mediaType === ref.mediaType).length;
      mdLines.push(`  ${rIdx + 1}. \`${labelPrefix}${perTypeNo}\`：[${path.posix.basename(ref.rel)}](<${relLink}>)`);
    });
    mdLines.push('', '```text', platform === 'oiioii' ? sh.oiioiiPrompt : sh.toonflowPrompt, '```', '');
  });
  stagedWrites.push({
    targetPath: handoffAbs,
    content: mdLines.join('\n'),
  });
  const editorialDir = path.join(handoffDir, `${assetId}_剪辑交接.json`);
  const editorialHandoff = snap.body?.data?.editorialHandoff
    ? readAdoptedEditorialHandoff(ctx, assetId)
    : null;
  if (editorialHandoff) {
    if (editorialHandoff.errors.length) {
      throw Error(`采用版剪辑交接校验未通过：${editorialHandoff.errors.join('；')}`);
    }
    stagedWrites.push({
      targetPath: editorialDir,
      content: JSON.stringify({ editorialIdentity: editorialHandoff.adopted, requiredBeats: editorialHandoff.editorial.beats,
        ...editorialHandoff.draft }, null, 2) + '\n',
    });
  }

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
    模型分流: routedShots.map(sh => ({ 镜号: sh.seg, ...sh.videoRoute })),
    画布文件: derivedCanvasRel,
    OiiOii清单目录: derivedOiioiiRel,
    交接单文件: path.relative(ctx.dir, handoffAbs).replace(/\\/g, '/'),
    ...(editorialHandoff ? { 剪辑交接文件: path.relative(ctx.dir, editorialDir).replace(/\\/g, '/') } : {}),
  };
}

// === 模型家族归一化（统一真源） ===

export function canonicalizeVideoModelFamily(rawModel) {
  if (rawModel === null || rawModel === undefined) return '';
  let s = String(rawModel).trim();
  if (!s) return '';
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed) && parsed.length > 0) {
        s = String(parsed[parsed.length - 1] ?? '').trim();
      }
    } catch { /* keep raw string */ }
  }
  if (/magi[-_\s]?2(?:\.0)?(?:$|[^0-9.])/iu.test(s)) return 'magi2';
  if (/seedance[-_\s]?2\.?5(?:$|[^0-9.])|^generate_video_seedance$|即梦\s*2\.?5(?:$|[^0-9.])/iu.test(s)) return 'seedance25';
  if (/veo[-_\s]?3(?:\.1)?(?:$|[^0-9.])/iu.test(s)) return 'veo3';
  if (/^(?:happy[\s_-]*wan|wan)[\s_-]*prime$|^91$/iu.test(s)) return 'happywanprime';
  if (/^(?:happy[\s_-]*wan|wan|generate_video_(?:happywan|wan)|90)$/iu.test(s)) return 'happywan';
  return s.replace(/^generate_video_/iu, '').replace(/[^a-z0-9]+/giu, '').toLowerCase() || s.toLowerCase();
}

export function resolveOiioiiConfigModelFamily(mcpMethodName, modelVersion) {
  const mcpRaw = String(mcpMethodName ?? '').trim();
  const verRaw = String(modelVersion ?? '').trim();
  const mcpFam = canonicalizeVideoModelFamily(mcpRaw);
  const verFam = canonicalizeVideoModelFamily(verRaw);
  if (mcpFam === 'happywan') {
    if (/^4(?:\.0)?-prime$/iu.test(verRaw) || verFam === 'happywanprime') return 'happywanprime';
    if (/^4(?:\.0)?$/u.test(verRaw) || !verFam || verFam === 'happywan') return 'happywan';
    return `conflict:happywan!=${verFam}`;
  }
  const verIsBareNum = /^\d+(?:\.\d+)?$/u.test(verRaw);
  if (verIsBareNum) {
    const normNum = verRaw.replace(/\.0+$/u, '');
    if (/seedance/iu.test(mcpRaw)) {
      const target = verRaw === '2.5' ? 'seedance25' : `seedance${verRaw.replace(/\./gu, '')}`;
      if (/seedance[-_]?2\.?5|seedance25/iu.test(mcpRaw) && target !== 'seedance25') {
        return `conflict:seedance25!=${target}`;
      }
      return target;
    }
    if (/magi/iu.test(mcpRaw)) {
      const target = normNum === '2' ? 'magi2' : `magi${verRaw.replace(/\./gu, '')}`;
      if (/magi[-_]?2/iu.test(mcpRaw) && target !== 'magi2') {
        return `conflict:magi2!=${target}`;
      }
      return target;
    }
    if (/veo/iu.test(mcpRaw)) {
      const target = /^3(?:\.1)?$/u.test(verRaw) ? 'veo3' : `veo${verRaw.replace(/\./gu, '')}`;
      if (/veo[-_]?3/iu.test(mcpRaw) && target !== 'veo3') {
        return `conflict:veo3!=${target}`;
      }
      return target;
    }
    return mcpFam || verFam;
  }
  // 通用无版本后缀的 generate_video_seedance 搭配明确 seedance 版本（如 seedance2.0）属合法同一家族
  if (/^generate_video_seedance$/iu.test(mcpRaw) && /^seedance\d+/u.test(verFam)) {
    return verFam;
  }
  if (mcpFam && verFam && mcpFam !== verFam) {
    return `conflict:${mcpFam}!=${verFam}`;
  }
  if (verFam) return verFam;
  return mcpFam;
}

// === OiiOii 工作区构建与槽位连线工具（原 build_oiioii_workspace.mjs 合并） ===

const DEFAULT_CLI_JS = process.env.OIIOII_CLI_JS || String.raw`F:\oiioii-cli\npm\node_modules\@oiioii\cli\dist\cli.js`;
const BATCH_RUNNER_JS = fileURLToPath(new URL('./OiiOii并发调用.mjs', import.meta.url));
const DEFAULT_TARGET_WS_NAME = process.env.OIIOII_WORKSPACE_NAME || '';
const MAX_REFERENCES = 50;

// 兼容旧引用保留导出；具体剧目分集清单须通过 --episode / files 参数或项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 提供
export const DEFAULT_EPISODE_FILES = Object.freeze([]);

/** Walk up from `toonsDir` to load `配置/同步规则.json` -> `oiioiiDefaults` without hardcoding show metadata. */
export function loadProjectOiioiiDefaults(toonsDir) {
  if (!toonsDir) return {};
  let cur = path.resolve(toonsDir);
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(cur, '配置', '同步规则.json');
    if (fs.existsSync(candidate)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/u, ''));
      } catch (err) {
        throw new Error(`项目同步规则 JSON 解析失败 (${candidate}): ${err.message}`);
      }
      const defaults = parsed?.oiioiiDefaults;
      return defaults && typeof defaults === 'object' ? defaults : {};
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return {};
}

function deriveEpisodeTag(fileStr, idx) {
  const base = path.basename(fileStr, path.extname(fileStr));
  const mEp = base.match(/(?:^|[^A-Za-z0-9])(ep\d+)(?!\d)/iu);
  if (mEp) return mEp[1].toLowerCase();
  const mZh = base.match(/第\s*0*(\d+)\s*集/u);
  if (mZh) return `ep${Number(mZh[1])}`;
  const mNum = base.match(/^0*(\d{1,4})[\s_｜|-]/u);
  if (mNum) return `ep${Number(mNum[1])}`;
  return `ep${idx + 1}`;
}

export function resolveEpisodeFiles({ files, episode, defaults = {} } = {}) {
  const configured = Array.isArray(defaults?.episodeFiles) ? defaults.episodeFiles : [];

  const filterByToken = (pool, token) => {
    const norm = /^\d+$/u.test(token) ? `ep${Number(token)}` : token.toLowerCase();
    return pool.filter(item => {
      const epVal = String(item?.ep || '').toLowerCase();
      const fileVal = String(item?.file || '').toLowerCase();
      return epVal === norm || fileVal === token.toLowerCase() || path.basename(fileVal) === token.toLowerCase();
    });
  };

  if (files !== undefined && files !== null) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('缺少目标分集画布清单（files / --episode）：请至少提供 1 个分集画布，或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。');
    }
    if (!episode || (Array.isArray(episode) && episode.length === 0)) return files;
    const tokens = (Array.isArray(episode) ? episode : [episode])
      .flatMap(v => String(v || '').split(/[,，]/u))
      .map(s => s.trim())
      .filter(Boolean);
    const matched = tokens.flatMap(tk => filterByToken(files, tk));
    if (!matched.length) {
      throw new Error(`未在分集画布清单中匹配到 --episode "${tokens.join(',')}"。`);
    }
    return matched;
  }

  if (episode !== undefined && episode !== null && (!Array.isArray(episode) || episode.length > 0)) {
    const rawEntries = Array.isArray(episode) ? episode : [episode];
    const parsedList = [];
    for (const rawEntry of rawEntries) {
      const trimmed = String(rawEntry ?? '').trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        let jsonVal;
        try {
          jsonVal = JSON.parse(trimmed);
        } catch (err) {
          throw new Error(`--episode JSON 解析失败: ${err.message}`);
        }
        const arr = Array.isArray(jsonVal) ? jsonVal : [jsonVal];
        for (const item of arr) {
          if (!item?.file) throw new Error('--episode JSON 项缺少 file 字段。');
          parsedList.push({
            ep: String(item.ep || deriveEpisodeTag(item.file, parsedList.length)),
            title: String(item.title || item.ep || path.basename(item.file, '.json')),
            file: String(item.file),
          });
        }
        continue;
      }
      for (const token of trimmed.split(/[,，]/u).map(s => s.trim()).filter(Boolean)) {
        const kv = token.match(/^([A-Za-z0-9_-]+)\s*[:=]\s*(.+)$/u);
        if (kv && !(kv[1].length === 1 && /^[\\/]/.test(kv[2]))) {
          const ep = kv[1].trim();
          const file = kv[2].trim();
          parsedList.push({ ep, title: ep.toUpperCase(), file });
        } else if (/\.json$/iu.test(token)) {
          const ep = deriveEpisodeTag(token, parsedList.length);
          parsedList.push({ ep, title: path.basename(token, '.json'), file: token });
        } else {
          const hits = filterByToken(configured, token);
          if (!hits.length) {
            throw new Error(
              `未找到分集 "${token}" 的画布配置：请按 "--episode ep1:画布文件.json" 显式指定画布路径，或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。`,
            );
          }
          parsedList.push(...hits);
        }
      }
    }
    if (parsedList.length > 0) return parsedList;
  }

  if (configured.length > 0) return configured;

  throw new Error(
    '缺少目标分集画布清单（--episode / files）：请显式传入 --episode <ep:画布.json>（或 files 参数），或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。',
  );
}

const MEDIA_PREFIX = {
  image: 'hogi://image/',
  audio: 'hogi://audio/',
  video: 'hogi://video/',
};

const TAG_LABEL = {
  image: '@图片',
  audio: '@音频',
  video: '@视频',
};

/**
 * Extract canonical segment ID from multi-part labels (e.g. "② 再点出片｜EP5-FIGHT-24S｜..." -> "EP5-FIGHT-24S").
 */
export function extractSegFromLabel(label) {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const parts = raw.split(/[｜|]/u).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*$/iu.test(part)) {
      return part;
    }
  }
  for (const part of parts) {
    const m = part.match(/^((?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*)/iu);
    if (m) return m[1];
  }
  return parts[0] || raw;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Execute @oiioii/cli with retry on transient network, timeout, or log-lock errors. */
export function runOiioii(args, { cliJs = DEFAULT_CLI_JS, maxTries = 6, timeoutMs = 45000 } = {}) {
  args = assertDraftCommand(args);
  if (!cliJs || !fs.existsSync(cliJs)) {
    throw new Error(
      `未找到 OiiOii CLI 入口文件 (${cliJs || '未配置'})：请设置环境变量 OIIOII_CLI_JS 指向本机 @oiioii/cli/dist/cli.js 实际路径。`,
    );
  }
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      const stdout = execFileSync(process.execPath, [cliJs, ...args], {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true,
      });
      return JSON.parse(stdout);
    } catch (e) {
      const msg = [e?.stdout, e?.stderr, e?.message, e?.code].filter(Boolean).join('\n');
      if (attempt < maxTries && (
        /NETWORK_ERROR|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|HttpRequestTimeoutError|AbortError|timed?\s*out|EBUSY|EPERM|ELOCKED/iu.test(msg)
      )) {
        sleepMs(2500 * attempt);
        continue;
      }
      throw e;
    }
  }
  throw new Error('OiiOii CLI retry exhausted');
}

/** Execute multiple OiiOii draft commands with bounded concurrency while preserving sync callers and mock compatibility. */
export function runOiioiiBatch(argvList, {
  oiioii = runOiioii,
  cliJs = DEFAULT_CLI_JS,
  concurrency = 4,
  maxTries = 6,
  timeoutMs = 45000,
  allowPartial = false,
} = {}) {
  const list = Array.isArray(argvList) ? argvList : [];
  if (list.length === 0) return [];
  if (oiioii !== runOiioii || list.length === 1) {
    const invoke = oiioii === runOiioii
      ? (args => runOiioii(args, { cliJs, maxTries, timeoutMs }))
      : (args => oiioii(args));
    const out = [];
    for (const args of list) {
      if (!allowPartial) {
        out.push(invoke(args));
        continue;
      }
      try {
        out.push({ ok: true, value: invoke(args) });
      } catch (err) {
        out.push({ ok: false, error: err?.message || String(err) });
      }
    }
    return out;
  }
  const checkedCalls = list.map(args => assertDraftCommand(args));
  const waves = Math.ceil(checkedCalls.length / Math.max(1, Number(concurrency) || 4));
  const tries = Math.max(1, Number(maxTries) || 6);
  const perWaveCeilingMs = tries * Math.max(1000, Number(timeoutMs) || 45000) + (tries * (tries - 1) / 2) * 1500;
  const stdout = execFileSync(process.execPath, [BATCH_RUNNER_JS], {
    input: JSON.stringify({ calls: checkedCalls, cliJs, concurrency, maxTries, timeoutMs }),
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: Math.max(waves * perWaveCeilingMs + 30000, 180000),
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout);
  const results = Array.isArray(parsed?.results) ? parsed.results : [];
  if (results.length !== checkedCalls.length) {
    throw new Error(`OiiOii 并发调用返回数量异常：期望 ${checkedCalls.length}，实际 ${results.length}`);
  }
  if (allowPartial) return results;
  const failed = results.find(item => !item?.ok);
  if (failed) throw new Error(failed.error || 'OiiOii batch execution failed');
  return results.map(item => item.value);
}

function inferMediaTypeFromOutputsOrNode(sourceNode, edge) {
  const outputs = sourceNode?.data?.outputs || {};
  const handle = edge?.sourceHandle;
  const direct = handle && outputs[handle] ? outputs[handle] : null;
  const candidate = direct || outputs.audio || outputs.image || outputs.video || outputs.text || null;

  const dataType = String(candidate?.dataType || '').toUpperCase();
  if (dataType === 'IMAGE') return { mediaType: 'image', output: candidate };
  if (dataType === 'AUDIO') return { mediaType: 'audio', output: candidate };
  if (dataType === 'VIDEO') return { mediaType: 'video', output: candidate };
  if (dataType === 'STRING') return { mediaType: 'text', output: candidate };

  const mime = String(candidate?.value?.mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return { mediaType: 'image', output: candidate };
  if (mime.startsWith('audio/')) return { mediaType: 'audio', output: candidate };
  if (mime.startsWith('video/')) return { mediaType: 'video', output: candidate };

  if (handle === 'audio' || sourceNode?.type === 'remote-audioNode') return { mediaType: 'audio', output: candidate };
  if (handle === 'video' || sourceNode?.type === 'remote-videoNode' || sourceNode?.type === 'remote-videoGenerationNode') {
    return { mediaType: 'video', output: candidate };
  }
  if (handle === 'image' || sourceNode?.type === 'remote-imageNode' || sourceNode?.type === 'remote-imageGenerationNode') {
    return { mediaType: 'image', output: candidate };
  }
  if (handle === 'text' || sourceNode?.type === 'remote-textNode') return { mediaType: 'text', output: candidate };

  return { mediaType: null, output: candidate };
}

/** Resolve source media type and relative path/text for one edge targeting a video node. */
export function resolveSourceOutput(sourceNode, edge, targetLabel = '') {
  if (!sourceNode) {
    throw new Error(`Missing source node ${edge?.source} for target ${targetLabel || edge?.target}`);
  }
  const { mediaType, output } = inferMediaTypeFromOutputsOrNode(sourceNode, edge);
  if (!mediaType) {
    throw new Error(
      `Unsupported source node output type for ${sourceNode.id} (${sourceNode.type}) -> ${targetLabel || edge?.target}`,
    );
  }
  if (mediaType === 'text') {
    const text = typeof output?.value === 'string'
      ? output.value
      : String(sourceNode.data?.text ?? sourceNode.data?.content ?? '');
    return {
      mediaType: 'text',
      rel: null,
      text,
      sourceId: sourceNode.id,
      sourceHandle: edge?.sourceHandle ?? 'text',
      sourceType: sourceNode.type,
      sourceLabel: sourceNode.data?.label || sourceNode.id,
    };
  }
  const rel = output?.value?.url;
  if (typeof rel !== 'string' || !rel.trim()) {
    throw new Error(
      `Missing ${mediaType} output URL on source ${sourceNode.id} (${sourceNode.data?.label || sourceNode.type}) -> ${targetLabel || edge?.target}`,
    );
  }
  return {
    mediaType,
    rel: rel.trim(),
    text: null,
    sourceId: sourceNode.id,
    sourceHandle: edge?.sourceHandle ?? mediaType,
    sourceType: sourceNode.type,
    sourceLabel: sourceNode.data?.label || sourceNode.id,
  };
}

/** Assign independent 1-based `@图片i` / `@音频j` / `@视频k` tags per media type while keeping overall `{{ref k}}` slots. */
export function buildSlotMappings(resolvedSlots) {
  const counts = { image: 0, audio: 0, video: 0 };
  return resolvedSlots.map((slot, index) => {
    const slotNumber = index + 1;
    if (slot.mediaType === 'text') {
      return { ...slot, slotNumber, perTypeIndex: null, oiioiiTag: `参考 ${slotNumber}` };
    }
    const prefix = TAG_LABEL[slot.mediaType];
    if (!prefix) throw new Error(`Unsupported mediaType: ${slot.mediaType}`);
    counts[slot.mediaType] += 1;
    const perTypeIndex = counts[slot.mediaType];
    return {
      ...slot,
      slotNumber,
      perTypeIndex,
      oiioiiTag: `${prefix}${perTypeIndex}`,
    };
  });
}

/** Convert Toonflow `{{ref k}}` tags using per-media independent 1-based OiiOii tags. */
export function convertPromptTags(rawPrompt, slotMappings, nodeLabel = '') {
  return String(rawPrompt || '').replace(/\{\{\s*ref\s+(\d+)\s*\}\}/g, (_, numStr) => {
    const idx = Number(numStr);
    const slot = slotMappings[idx - 1];
    if (!slot) {
      throw new Error(
        `Prompt on node ${nodeLabel || '(unknown)'} references {{ref ${numStr}}}, but only ${slotMappings.length} incoming reference(s) exist`,
      );
    }
    return slot.oiioiiTag;
  });
}

export function isPlaceholderOiioiiUri(uri) {
  return typeof uri === 'string' && /^hogi:\/\/(?:image|audio|video)\/(?:pending_|dryrun_)/iu.test(uri.trim());
}

export function cacheHasValidUri(cache, rel, mediaType) {
  const prefix = MEDIA_PREFIX[mediaType];
  if (!prefix) return false;
  const value = cache?.[rel];
  return typeof value === 'string'
    && value.startsWith(prefix)
    && value.length > prefix.length
    && !isPlaceholderOiioiiUri(value);
}

function dryRunPlaceholderUri(rel, mediaType) {
  const slug = path.basename(rel).replace(/[^A-Za-z0-9._-]+/g, '_') || mediaType;
  return `${MEDIA_PREFIX[mediaType]}dryrun_${slug}`;
}

function referenceKey(ref) {
  if (ref?.kind === 'media') return `media:${ref.uri}`;
  if (ref?.kind === 'workspace_asset') return `asset:${ref.asset_type}:${ref.asset_id}`;
  return JSON.stringify(ref);
}

/** Merge references preserving existing order, or replacing in full when `replace=true`. */
export function mergeNodeReferences(existingRefs = [], desiredRefs = [], { replace = false } = {}) {
  const sourceList = replace ? (desiredRefs || []) : [...(existingRefs || []), ...(desiredRefs || [])];
  const merged = [];
  const seen = new Set();
  for (const ref of sourceList) {
    const key = referenceKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ref);
    }
  }
  if (merged.length > MAX_REFERENCES) {
    throw new Error(`Merged references count (${merged.length}) exceeds limit (${MAX_REFERENCES})`);
  }
  return merged;
}

/** Merge generation_config preserving existing non-empty settings unless `replace=true`. */
export function mergeGenerationConfig(existingConfig = {}, desiredConfig = {}, { replace = false } = {}) {
  const merged = replace ? {} : { ...(existingConfig || {}) };
  for (const [k, v] of Object.entries(desiredConfig || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (replace || merged[k] === undefined || merged[k] === null || merged[k] === '') {
      merged[k] = v;
    }
  }
  if (merged.model_version && !merged.mcp_method_name && desiredConfig?.mcp_method_name) {
    merged.mcp_method_name = desiredConfig.mcp_method_name;
  }
  return merged;
}

function resolvePromptAgainstMergedReferences(rawPrompt, slotMappings, mergedReferences, nodeLabel) {
  const perTypePosition = new Map();
  const counts = { image: 0, audio: 0, video: 0 };
  for (const ref of mergedReferences) {
    const type = ref.kind === 'workspace_asset' ? 'image' : ref.media_type;
    if (!TAG_LABEL[type]) continue;
    counts[type] += 1;
    perTypePosition.set(referenceKey(ref), `${TAG_LABEL[type]}${counts[type]}`);
  }
  const adjustedSlots = slotMappings.map(slot => {
    if (slot.mediaType === 'text' || !slot.uri) return slot;
    const mappedTag = perTypePosition.get(`media:${slot.uri}`);
    return mappedTag ? { ...slot, oiioiiTag: mappedTag } : slot;
  });
  return convertPromptTags(rawPrompt, adjustedSlots, nodeLabel);
}

function shallowEqualRefs(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => referenceKey(item) === referenceKey(b[idx]));
}

function shallowEqualConfig(a = {}, b = {}) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if ((a?.[k] ?? undefined) !== (b?.[k] ?? undefined)) return false;
  }
  return true;
}

function parseJsonArraySafe(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function canonicalizePromptForCompare(prompt, refs = []) {
  const imgs = [];
  const auds = [];
  const vids = [];
  for (const r of refs) {
    const uri = String(r?.uri || r || '');
    if (uri.startsWith('hogi://image/')) imgs.push(`[Image:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://audio/')) auds.push(`[Audio:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://video/')) vids.push(`[Video:${uri.slice('hogi://'.length)}]`);
  }
  return String(prompt ?? '')
    .replace(/@图片(\d+)/gu, (_, n) => imgs[Number(n) - 1] ?? `@图片${n}`)
    .replace(/@音频(\d+)/gu, (_, n) => auds[Number(n) - 1] ?? `@音频${n}`)
    .replace(/@视频(\d+)/gu, (_, n) => vids[Number(n) - 1] ?? `@视频${n}`);
}

function extractExistingNodeState(existingNode) {
  const md = existingNode?.metadata && typeof existingNode.metadata === 'object' ? existingNode.metadata : null;
  let existingRefs = Array.isArray(existingNode?.references) ? existingNode.references : null;
  if (!existingRefs && md) {
    const imgs = parseJsonArraySafe(md['agentGen.referenceImages']).map(uri => ({ kind: 'media', media_type: 'image', uri }));
    const auds = parseJsonArraySafe(md['agentGen.referenceAudios']).map(uri => ({ kind: 'media', media_type: 'audio', uri }));
    const vids = parseJsonArraySafe(md['agentGen.referenceVideos']).map(uri => ({ kind: 'media', media_type: 'video', uri }));
    existingRefs = [...imgs, ...auds, ...vids];
  }

  let existingConfig = existingNode?.generation_config && typeof existingNode.generation_config === 'object'
    ? existingNode.generation_config
    : null;
  if ((!existingConfig || Object.keys(existingConfig).length === 0) && md) {
    const cfg = {};
    if (md['agentGen.mcpMethodName']) cfg.mcp_method_name = String(md['agentGen.mcpMethodName']);
    const modelVersion = md['agentGen.modelVersion'] ?? md['agentGen.model'];
    const ratio = md['agentGen.aspectRatio'] ?? md['agentGen.ratio'];
    if (modelVersion) cfg.model_version = String(modelVersion);
    if (ratio) cfg.ratio = String(ratio);
    if (md['agentGen.resolution']) cfg.resolution = String(md['agentGen.resolution']);
    if (md['agentGen.duration'] !== undefined && md['agentGen.duration'] !== null && md['agentGen.duration'] !== '') {
      const d = Number(md['agentGen.duration']);
      cfg.duration = Number.isFinite(d) ? d : md['agentGen.duration'];
    }
    if (md['agentGen.quality']) cfg.quality = String(md['agentGen.quality']);
    existingConfig = cfg;
  }

  const existingPrompt = typeof existingNode?.prompt === 'string'
    ? existingNode.prompt
    : (typeof md?.['agentGen.prompt'] === 'string' ? md['agentGen.prompt'] : '');

  return {
    existingRefs: existingRefs || [],
    existingConfig: existingConfig || {},
    existingPrompt,
  };
}

/** Build a safe in-place node update payload that preserves existing media bindings, config, and prompt unless empty (or `replaceEmpty=true`). */
export function buildSafeNodeUpdate(existingNode, plannedNode, { syncPrompt = false, replaceEmpty = false } = {}) {
  const assetId = existingNode?.assetId || existingNode?.asset_id || existingNode?.id || plannedNode?.existingAssetId;
  if (!assetId) {
    return { action: 'skip_unmapped', reason: 'missing_existing_asset_id', client_id: plannedNode?.client_id };
  }
  const state = isNodeNonEmptyOrSubmitted(existingNode);
  if (state.nonEmpty) {
    return {
      action: 'skip_non_empty',
      assetId,
      client_id: plannedNode?.client_id,
      reason: state.reason,
    };
  }

  const { existingRefs, existingConfig, existingPrompt } = extractExistingNodeState(existingNode);

  const mergedReferences = mergeNodeReferences(existingRefs, plannedNode.references, { replace: replaceEmpty });
  const mergedConfig = mergeGenerationConfig(existingConfig, plannedNode.generation_config, { replace: replaceEmpty });

  const shouldSetPrompt = (!existingPrompt.trim() || syncPrompt || replaceEmpty) && typeof plannedNode.rawPrompt === 'string';
  const nextPrompt = shouldSetPrompt
    ? resolvePromptAgainstMergedReferences(plannedNode.rawPrompt, plannedNode.slotMappings, mergedReferences, plannedNode.title)
    : existingPrompt;

  const refsChanged = !shallowEqualRefs(existingRefs, mergedReferences);
  const configChanged = !shallowEqualConfig(existingConfig, mergedConfig);
  const promptChanged = shouldSetPrompt
    && canonicalizePromptForCompare(nextPrompt, mergedReferences) !== canonicalizePromptForCompare(existingPrompt, existingRefs);

  if (!refsChanged && !configChanged && !promptChanged) {
    return { action: 'noop', assetId, client_id: plannedNode.client_id, reason: 'already_up_to_date' };
  }

  const payload = {};
  if (promptChanged) payload.prompt = nextPrompt;
  if (configChanged) payload.generation_config = mergedConfig;
  if (refsChanged || promptChanged) payload.references = mergedReferences;

  const cliArgs = ['workspace', 'canvas', 'node', 'update', assetId];
  if (payload.prompt !== undefined) cliArgs.push('--prompt', payload.prompt);
  if (configChanged) {
    if ((replaceEmpty || !existingConfig.mcp_method_name) && mergedConfig.model_version) {
      if (plannedNode.modelId) cliArgs.push('--model-id', String(plannedNode.modelId));
      else cliArgs.push('--model', mergedConfig.model_version);
    }
    if ((replaceEmpty || !existingConfig.ratio) && mergedConfig.ratio) cliArgs.push('--ratio', String(mergedConfig.ratio));
    if ((replaceEmpty || !existingConfig.resolution) && mergedConfig.resolution) cliArgs.push('--resolution', String(mergedConfig.resolution));
    if ((replaceEmpty || existingConfig.duration === undefined || existingConfig.duration === null || existingConfig.duration === '')
      && mergedConfig.duration !== undefined) {
      cliArgs.push('--duration', String(mergedConfig.duration));
    }
    if ((replaceEmpty || !existingConfig.quality) && mergedConfig.quality) cliArgs.push('--quality', String(mergedConfig.quality));
  }
  if (payload.references) {
    if (payload.references.length > 0) {
      cliArgs.push('--reference', ...payload.references.map(r => (r.kind === 'media' ? r.uri : r.asset_id)));
    } else if (existingRefs.length > 0) {
      cliArgs.push('--clear-references');
    }
  }
  cliArgs.push('--json');

  return {
    action: 'update',
    assetId,
    client_id: plannedNode.client_id,
    payload,
    cliArgs,
    preservedExistingReferencesCount: existingRefs.length,
    totalMergedReferencesCount: mergedReferences.length,
  };
}

function loadCache(cachePath) {
  if (cachePath && fs.existsSync(cachePath)) {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }
  return {};
}

function loadDraftsResult(resultPath) {
  if (resultPath && fs.existsSync(resultPath)) {
    return JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  }
  return null;
}

function buildExistingAssetLookup(remoteAssets, existingResult) {
  const byAssetId = new Map();
  const byClientId = new Map();
  const byToonflowNodeId = new Map();
  const byTitle = new Map();

  const assetsList = Array.isArray(remoteAssets)
    ? remoteAssets
    : Array.isArray(remoteAssets?.assets)
      ? remoteAssets.assets
      : Array.isArray(remoteAssets?.data?.assets)
        ? remoteAssets.data.assets
        : [];

  for (const asset of assetsList) {
    const id = asset.assetId || asset.asset_id || asset.id;
    if (id) byAssetId.set(id, asset);
    const cid = asset.client_id || asset.metadata?.['openApi.compositionClientId'];
    if (cid) byClientId.set(cid, asset);
    const ttl = asset.title || asset.metadata?.title;
    if (ttl) byTitle.set(ttl, asset);
  }

  for (const entry of existingResult?.mapping || []) {
    if (!entry.oiioiiAssetId) continue;
    const matched = byAssetId.get(entry.oiioiiAssetId) || { assetId: entry.oiioiiAssetId, title: entry.title };
    if (entry.toonflowNodeId) byToonflowNodeId.set(entry.toonflowNodeId, matched);
    if (entry.client_id) byClientId.set(entry.client_id, matched);
  }

  return { byAssetId, byClientId, byToonflowNodeId, byTitle };
}

function matchExistingAsset(plannedNode, lookup) {
  if (plannedNode.toonflowNodeId && lookup.byToonflowNodeId.has(plannedNode.toonflowNodeId)) {
    return lookup.byToonflowNodeId.get(plannedNode.toonflowNodeId);
  }
  const byCid = lookup.byClientId.get(plannedNode.client_id);
  if (byCid && (!byCid.toonflowNodeId || !plannedNode.toonflowNodeId || byCid.toonflowNodeId === plannedNode.toonflowNodeId)) {
    return byCid;
  }
  const byTitle = lookup.byTitle.get(plannedNode.title);
  if (byTitle) {
    const titleCidPrefix = String(byTitle.client_id || byTitle.metadata?.['openApi.compositionClientId'] || '').split('_n')[0].toLowerCase();
    const plannedEpLower = String(plannedNode.ep || '').toLowerCase();
    const sameEpOrUnknown = !titleCidPrefix || !plannedEpLower || titleCidPrefix === plannedEpLower;
    if (sameEpOrUnknown && (!byTitle.toonflowNodeId || !plannedNode.toonflowNodeId || byTitle.toonflowNodeId === plannedNode.toonflowNodeId)) {
      return byTitle;
    }
  }
  return null;
}

function matchDerivedDraft(node, entry, remoteAssets, retiredIds) {
  const assetId = asset => asset.assetId || asset.asset_id || asset.id;
  const clientId = asset => asset.client_id || asset.metadata?.['openApi.compositionClientId'];
  const title = asset => asset.title || asset.metadata?.title;
  const candidates = remoteAssets.filter(asset => !retiredIds.has(assetId(asset)) && (
    entry.oiioiiAssetId ? assetId(asset) === entry.oiioiiAssetId
      : clientId(asset) === node.client_id || title(asset) === node.title
  ));
  if (candidates.length > 1 || (entry.oiioiiAssetId && candidates.length !== 1)) {
    throw Error(`${entry.seg} 的远端草稿与派生台账无法唯一匹配，请检查工作区和节点 ID。`);
  }
  const match = candidates[0] ?? null;
  // 派生标题首栏是完整镜号。保留中文后缀，避免把 S09尾 与原片 S09 互认。
  const remoteTitle = String(match && title(match) || '').trim();
  const firstField = remoteTitle.split(/[｜|]/u, 1)[0].trim();
  const matchedSeg = /^(?:EP\d+-)?S\d+[\p{L}\p{N}_-]*$/iu.test(firstField)
    ? firstField : extractSegFromLabel(remoteTitle);
  if (matchedSeg && matchedSeg !== entry.seg) {
    throw Error(`拒绝覆盖其他镜头的草稿：${entry.seg} 的客户端编号已被 ${matchedSeg} 使用。`);
  }
  return match;
}

function migrationTargets(plan, remote, priorEntries, retiredIds, required = false) {
  const claimed = new Set();
  return plan.mapping.map((entry, index) => {
    const byNode = priorEntries.filter(x => x.toonflowNodeId === entry.toonflowNodeId
      && (!x.toonflowCanvas || x.toonflowCanvas === entry.toonflowCanvas));
    if (byNode.length > 1) throw Error('迁移草稿的旧台账不能唯一匹配：' + entry.seg);
    const source = { ...entry, oiioiiAssetId: byNode[0]?.oiioiiAssetId ?? entry.oiioiiAssetId };
    const match = matchDerivedDraft(plan.nodes[index], source, remote, retiredIds);
    if (!match && !required) return null;
    const id = match?.assetId || match?.asset_id || match?.id;
    const cid = match?.client_id || match?.metadata?.['openApi.compositionClientId'];
    if (typeof id !== 'string' || !id.trim() || claimed.has(id) ||
        (cid && cid !== entry.client_id) || (match.toonflowNodeId && match.toonflowNodeId !== entry.toonflowNodeId)) {
      throw Error('迁移草稿缺少唯一匹配的远端资产编号：' + entry.seg);
    }
    claimed.add(id);
    return match;
  });
}

function recoverDerivedDraft(node, entry, asset) {
  const assetId = asset.assetId || asset.asset_id || asset.id;
  const clientId = asset.client_id || asset.metadata?.['openApi.compositionClientId'];
  const { existingRefs, existingConfig, existingPrompt } = extractExistingNodeState(asset);
  const refsMatch = ['image', 'audio', 'video'].every(type => shallowEqualRefs(
    existingRefs.filter(ref => ref.media_type === type),
    node.references.filter(ref => ref.media_type === type),
  ));
  const configMatches = Object.entries(node.generation_config).every(([key, value]) =>
    String(existingConfig[key]) === String(value));
  if (!assetId || clientId !== node.client_id || isNodeNonEmptyOrSubmitted(asset).nonEmpty
      || existingRefs.length !== node.references.length || !refsMatch || !configMatches
      || canonicalizePromptForCompare(existingPrompt, existingRefs) !== canonicalizePromptForCompare(node.prompt, node.references)) {
    throw Error(`${entry.seg} 找到未登记的 OiiOii 节点，但无法核实它与本次派生草稿一致，请核对远端节点后再同步。`);
  }
  return { ...entry, oiioiiAssetId: assetId, oiioiiAssetUri: `hogi://asset/${assetId}` };
}

/** Scan Toonflow canvases and collect ordered media slots, prompt mappings, and unique media files. */
export function collectCompositionPlan({
  toonsDir,
  files = undefined,
  episode = undefined,
  cache = {},
  dryRun = false,
  maxDurationSeconds = null,
  existingResult = null,
} = {}) {
  if (!toonsDir) throw new Error('collectCompositionPlan requires toonsDir');
  const oiioiiDefaults = loadProjectOiioiiDefaults(toonsDir);
  const resolvedFiles = resolveEpisodeFiles({ files, episode, defaults: oiioiiDefaults });
  const uniqueMedia = new Map();
  const episodes = [];

  const existingCidByNodeId = new Map();
  const existingCidByEpTitle = new Map();
  const maxExistingIdxByEp = new Map();
  for (const m of (existingResult?.mapping || [])) {
    if (m?.toonflowNodeId && m?.client_id) existingCidByNodeId.set(m.toonflowNodeId, m.client_id);
    const mEpKey = String(m?.ep || String(m?.client_id || '').split('_n')[0] || '').toLowerCase();
    if (m?.title && m?.client_id && mEpKey) existingCidByEpTitle.set(`${mEpKey}::${m.title}`, m.client_id);
    const cidMatch = String(m?.client_id || '').match(/^([a-z0-9]+)_n(\d+)$/iu);
    if (cidMatch) {
      const epKey = cidMatch[1].toLowerCase();
      const nIdx = Number(cidMatch[2]);
      if (nIdx > (maxExistingIdxByEp.get(epKey) || 0)) maxExistingIdxByEp.set(epKey, nIdx);
    }
  }

  let projectSyncRule = {};
  for (let cur = path.resolve(toonsDir), i = 0; i < 6; i++) {
    const ruleCandidate = path.join(cur, '配置', '同步规则.json');
    if (fs.existsSync(ruleCandidate)) {
      try { projectSyncRule = JSON.parse(fs.readFileSync(ruleCandidate, 'utf8').replace(/^\uFEFF/u, '')); } catch {}
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const projectLegacyMagi2 = isLegacyMagi2OiioiiPolicy(projectSyncRule);

  for (const epInfo of resolvedFiles) {
    const canvasPath = path.join(toonsDir, epInfo.file);
    if (!fs.existsSync(canvasPath)) continue;
    const canvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    const nodeById = new Map((canvas.nodes || []).map(n => [n.id, n]));
    const vgs = (canvas.nodes || []).filter(n => {
      if (n.type !== 'remote-videoGenerationNode') return false;
      const dur = Number(n.data?.duration);
      const targetChannel = n.data?.targetChannel;
      const allowShort = Boolean(n.data?.allowShortSeedance || n.data?.allowShortInToonflow);
      const life = inspectToonflowNodeLifecycle(n);
      if (life.inFlight || life.hasGenerated) return false;
      if (maxDurationSeconds !== null && maxDurationSeconds !== undefined) {
        if (targetChannel && targetChannel !== 'oiioii') return false;
        if (allowShort) return false;
        return dur > 0 && dur <= Number(maxDurationSeconds);
      }
      return routeVideoShotPlatform({
        duration: dur,
        targetChannel,
        allowShortInToonflow: allowShort,
        enableOiioii: true,
        shortThresholdSec: SHORT_SHOT_THRESHOLD_SEC,
      }) === 'oiioii';
    });
    const epNodes = [];
    const epLower = String(epInfo.ep || '').toLowerCase();
    let nextAllocIdx = (maxExistingIdxByEp.get(epLower) || 0);
    const usedCids = new Set();
    vgs.forEach((n, idx) => {
      const rawTitle = String(n.data?.label || '').slice(0, 95);
      let cid = existingCidByNodeId.get(n.id) || (rawTitle ? existingCidByEpTitle.get(`${epLower}::${rawTitle}`) : null) || null;
      if (!cid || usedCids.has(cid)) {
        if (maxExistingIdxByEp.has(epLower)) {
          nextAllocIdx += 1;
          cid = `${epInfo.ep}_n${nextAllocIdx}`;
        } else {
          cid = `${epInfo.ep}_n${idx + 1}`;
        }
      }
      usedCids.add(cid);
      const safeTitle = String(n.data?.label || cid).slice(0, 95);
      const orderedEdges = orderIncomingEdges(n, canvas.edges || []);
      const resolvedSlots = orderedEdges.map(edge => {
        const src = nodeById.get(edge.source);
        const slot = resolveSourceOutput(src, edge, safeTitle);
        if (slot.mediaType !== 'text') {
          const abs = path.resolve(toonsDir, slot.rel);
          const stat = fs.statSync(abs);
          if (!stat.isFile() || stat.size <= 0) {
            throw new Error(`Referenced ${slot.mediaType} file is missing or empty: ${abs}`);
          }
          if (!uniqueMedia.has(slot.rel)) {
            uniqueMedia.set(slot.rel, {
              rel: slot.rel,
              abs,
              mediaType: slot.mediaType,
              bytes: stat.size,
              mb: (stat.size / (1024 * 1024)).toFixed(2),
            });
          } else if (uniqueMedia.get(slot.rel).mediaType !== slot.mediaType) {
            throw new Error(`Conflicting mediaType for ${slot.rel}`);
          }
        }
        return slot;
      });
      const slotMappings = buildSlotMappings(resolvedSlots);
      const rawPrompt = String(n.data?.prompt || '');
      const oiioiiPrompt = convertPromptTags(rawPrompt, slotMappings, safeTitle);
      const defaultOiRes = /^(?:720p|1080p)$/iu.test(String(projectSyncRule?.oiioiiResolution || '').trim())
        ? String(projectSyncRule.oiioiiResolution).trim().toLowerCase()
        : '1080p';
      const rawResolution = String(n.data?.resolution || defaultOiRes).trim();
      if (/^480p$/i.test(rawResolution)) {
        throw new Error(`Forbidden 480p resolution on ${epInfo.file} node ${n.id} (${safeTitle}): 480p draft previews are banned.`);
      }
      const use1080Oiioii = /^1080p$/iu.test(rawResolution);
      const explicitNodeLegacy = isLegacyMagi2OiioiiPolicy(
        projectSyncRule,
        `${n.data?.model || ''} ${n.data?.modelVersion || ''} ${n.data?.mcpMethodName || ''} ${n.data?.targetChannel || ''}`,
      );
      const useLegacyMagi2 = projectLegacyMagi2 || explicitNodeLegacy;
      const useHappyWanChannel = !useLegacyMagi2 && isHappyWanOiioiiPolicy(projectSyncRule);
      const usePrime = useHappyWanChannel && /prime/iu.test(`${projectSyncRule?.oiioiiPrimaryModel || ''} ${n.data?.model || ''} ${n.data?.modelVersion || ''}`);
      const defaultOiMcp = useHappyWanChannel
        ? 'generate_video_wan'
        : (use1080Oiioii ? 'generate_video_magi2' : 'generate_video_seedance25');
      const defaultOiModelVer = useHappyWanChannel
        ? (usePrime ? '4.0-prime' : '4.0')
        : (use1080Oiioii ? 'magi-2' : 'seedance2.5');
      const defaultOiExpected = useHappyWanChannel
        ? (usePrime ? 'happywan-prime' : 'happywan')
        : (use1080Oiioii ? 'magi-2' : 'seedance2.5');
      epNodes.push({
        client_id: cid,
        ep: epInfo.ep.toUpperCase(),
        toonflowCanvas: epInfo.file,
        toonflowNodeId: n.id,
        title: safeTitle,
        duration: Number(n.data?.duration),
        ratio: String(n.data?.ratio || '16:9'),
        resolution: rawResolution,
        mcpMethodName: String(n.data?.mcpMethodName || defaultOiMcp),
        modelVersion: String(n.data?.modelVersion || defaultOiModelVer),
        expectedModel: String(n.data?.expectedModel || defaultOiExpected),
        rawPrompt,
        oiioiiPrompt,
        slotMappings,
      });
    });
    episodes.push({ ...epInfo, nodes: epNodes });
  }

  const mediaList = [...uniqueMedia.values()];
  const pendingUploads = mediaList.filter(item => !cacheHasValidUri(cache, item.rel, item.mediaType));

  const resolvedUris = new Map();
  for (const item of mediaList) {
    if (cacheHasValidUri(cache, item.rel, item.mediaType)) {
      resolvedUris.set(item.rel, { uri: cache[item.rel], cached: true });
    } else if (dryRun) {
      resolvedUris.set(item.rel, { uri: dryRunPlaceholderUri(item.rel, item.mediaType), cached: false });
    }
  }

  const nodes = [];
  const groups = [];
  const mapping = [];
  for (const ep of episodes) {
    const members = [];
    for (const node of ep.nodes) {
      const slotMappingsWithUri = node.slotMappings.map(slot => {
        if (slot.mediaType === 'text') return slot;
        const entry = resolvedUris.get(slot.rel);
        return {
          ...slot,
          uri: entry?.uri ?? null,
          cached: entry?.cached ?? false,
        };
      });
      const references = slotMappingsWithUri
        .filter(slot => slot.mediaType !== 'text')
        .map(slot => {
          if (!slot.uri) throw new Error(`Missing uploaded URI for ${slot.mediaType} ${slot.rel}`);
          return { kind: 'media', media_type: slot.mediaType, uri: slot.uri };
        });

      nodes.push({
        client_id: node.client_id,
        type: 'video',
        title: node.title,
        prompt: node.oiioiiPrompt,
        rawPrompt: node.rawPrompt,
        slotMappings: slotMappingsWithUri,
        toonflowNodeId: node.toonflowNodeId,
        expected_model: node.expectedModel || node.modelVersion || 'happywan',
        generation_config: {
          mcp_method_name: node.mcpMethodName || 'generate_video_wan',
          model_version: node.modelVersion || '4.0',
          ratio: node.ratio,
          duration: node.duration,
          resolution: node.resolution,
        },
        references,
      });
      members.push({ client_node_id: node.client_id });
      mapping.push({
        seg: extractSegFromLabel(node.title) || node.client_id,
        client_id: node.client_id,
        ep: node.ep,
        status: 'empty',
        toonflowCanvas: node.toonflowCanvas,
        toonflowNodeId: node.toonflowNodeId,
        title: node.title,
        duration: node.duration,
        resolution: node.resolution,
        model: node.modelVersion,
        refCount: references.length,
        imageRefCount: references.filter(r => r.media_type === 'image').length,
        audioRefCount: references.filter(r => r.media_type === 'audio').length,
        videoRefCount: references.filter(r => r.media_type === 'video').length,
        refUris: references.map(r => r.uri),
        refLocalPaths: slotMappingsWithUri.filter(s => s.mediaType !== 'text').map(s => s.rel),
        slotTags: slotMappingsWithUri.map(s => ({
          ref: `{{ref ${s.slotNumber}}}`,
          tag: s.oiioiiTag,
          mediaType: s.mediaType,
          rel: s.rel,
        })),
      });
    }
    if (members.length > 0) {
      groups.push({ client_id: `grp_${ep.ep}`, title: ep.title, members });
    }
  }

  return { mediaList, pendingUploads, nodes, groups, mapping };
}

/**
 * Remove OiiOii-routed `remote-videoGenerationNode` duplicates from Toonflow canvases ONLY when
 * explicit MCP `memoryCanvases` write-guard passes AND never touching in-flight (`running`/`queued`/`processing`/`pending`)
 * or already-generated nodes.
 */
export function stripMigratedVgNodes({ toonsDir, mapping = [], memoryCanvases = null, verifyOnly = false, baselines } = {}) {
  const byCanvas = new Map();
  for (const entry of mapping) {
    if (!entry?.toonflowCanvas) continue;
    if (!byCanvas.has(entry.toonflowCanvas)) byCanvas.set(entry.toonflowCanvas, []);
    byCanvas.get(entry.toonflowCanvas).push(entry);
  }
  let strippedCount = 0;
  let skippedInFlightCount = 0;
  const canvasesTouched = [];
  const writes = [];
  for (const [relCanvas, entries] of byCanvas) {
    const absCanvas = 本地路径(toonsDir, relCanvas);
    const bytes = fs.existsSync(absCanvas) ? fs.readFileSync(absCanvas) : null;
    const expectedSha256 = bytes ? SHA(bytes) : null;
    if (baselines) {
      if (verifyOnly) baselines.set(relCanvas, expectedSha256);
      else if (baselines.get(relCanvas) !== expectedSha256) throw Error('远端操作期间画布发生变化：' + relCanvas);
    }
    if (!bytes) continue;
    const cv = JSON.parse(bytes.toString('utf8'));
    const usedIds = new Set((cv.nodes || []).map(n => n.id));
    const removedIds = new Set();
    const nextNodes = [];
    const slotAdditions = [];
    const existingLabels = new Set((cv.nodes || []).map(n => String(n.data?.label || '')));

    for (const n of cv.nodes || []) {
      const seg = extractSegFromLabel(n.data?.label || '');
      const life = inspectToonflowNodeLifecycle(n);
      const matched = entries.find(e => e.toonflowNodeId ? e.toonflowNodeId === n.id
        : seg && extractSegFromLabel(e.seg || e.title || '') === seg);
      if (n.type === 'remote-videoGenerationNode' && matched) {
        if (life.inFlight) {
          skippedInFlightCount++;
          nextNodes.push(n);
          continue;
        }
        if (!life.hasGenerated) {
          removedIds.add(n.id);
          strippedCount++;
          if (!verifyOnly && (typeof matched.oiioiiAssetId !== 'string' || !matched.oiioiiAssetId.trim())) {
            throw Error('缺少已确认的草稿资产编号：' + n.id);
          }
          const slotPrefix = `回片槽位｜${seg}`;
          if (![...existingLabels].some(l => l === slotPrefix || l.startsWith(slotPrefix + '（'))) {
            const aidTag = matched?.oiioiiAssetId ? `（OiiOii ${matched.oiioiiAssetId.slice(0, 8)}）` : '';
            const slotLabel = `${slotPrefix}${slotPrefix.includes(aidTag) ? '' : aidTag}`;
            existingLabels.add(slotLabel);
            let slotId = 'slot-' + n.id;
            for (let suffix = 2; usedIds.has(slotId); suffix++) slotId = 'slot-' + n.id + '-' + suffix;
            usedIds.add(slotId);
            slotAdditions.push({
              id: slotId,
              type: 'remote-textNode',
              initialized: false,
              position: n.position || { x: 1120, y: 0 },
              data: {
                label: slotLabel,
                handles: [
                  { id: 'in', type: 'target', dataType: ['VIDEO', 'IMAGE', 'STRING', 'FILE'], label: '视频、图片、文本、文件输入' },
                  { id: 'text', type: 'source', dataType: 'STRING', label: '文本输出' },
                ],
                outputs: {},
                model: '["Toonflow","deepseek-v4.1-flash"]',
              },
            });
          }
          continue;
        }
      }
      nextNodes.push(n);
    }

    if (removedIds.size > 0) {
      verifyCanvasSnapshot(absCanvas, relCanvas, expectedSha256, memoryCanvases);
      if (!verifyOnly) {
        cv.nodes = [...nextNodes, ...slotAdditions];
        cv.edges = (cv.edges || []).filter(e => !removedIds.has(e.target) && !removedIds.has(e.source));
        writes.push({ targetPath: absCanvas, content: JSON.stringify(cv, null, 2) + '\n', expectedSha256 });
      }
      canvasesTouched.push(relCanvas);
    }
  }
  if (writes.length) commitFileBatchAtomically(writes);
  return { strippedCount, skippedInFlightCount, canvasesTouched };
}

/** Run the full dry-run, guarded create, or safe in-place update pipeline. */
export function runBuildPipeline({
  toonsDir,
  fromDerived = null,
  files = undefined,
  episode = undefined,
  cachePath,
  resultPath,
  compositionPath,
  existingAssetsFile = null,
  workspaceId: explicitWorkspaceId = null,
  targetWsName = undefined,
  search = undefined,
  idempotencyKey = undefined,
  maxDurationSeconds = null,
  stripToonflowVg = false,
  memoryCanvases = null,
  dryRun = false,
  updateExisting = false,
  syncPrompt = false,
  replaceEmpty = false,
  oiioii = runOiioii,
} = {}) {
  if (!toonsDir) throw new Error('runBuildPipeline requires toonsDir');
  const oiioiiDefaults = fromDerived ? {} : loadProjectOiioiiDefaults(toonsDir);
  const resolvedFiles = fromDerived ? [] : resolveEpisodeFiles({ files, episode, defaults: oiioiiDefaults });
  const resolvedTargetWsName = String(targetWsName ?? (fromDerived ? '' : DEFAULT_TARGET_WS_NAME || oiioiiDefaults.targetWsName || '')).trim();
  const resolvedSearch = String(search ?? (fromDerived ? '' : process.env.OIIOII_SEARCH || oiioiiDefaults.search || '')).trim();
  const resolvedIdempotencyKey = String(idempotencyKey ?? (fromDerived ? '' : process.env.OIIOII_IDEMPOTENCY_KEY || oiioiiDefaults.idempotencyKey || '')).trim();

  if (fromDerived && (stripToonflowVg || files || episode || maxDurationSeconds != null)) {
    throw Error('--from-derived 使用已派生的分流，不能同时指定旧 Toonflow 抽取参数。');
  }
  const resolvedEntryDir = fromDerived ? path.resolve(fromDerived) : path.join(toonsDir, 'OiiOii短段手点入口');
  const actualCachePath = cachePath || path.join(resolvedEntryDir, 'oiioii_upload_cache.json');
  const actualResultPath = resultPath || path.join(resolvedEntryDir, 'oiioii_drafts_result.json');
  const actualCompositionPath = compositionPath || path.join(resolvedEntryDir, 'oiioii_composition.json');

  const cache = loadCache(actualCachePath);
  const actualCacheShaPath = path.join(path.dirname(actualCachePath), '.oiioii_upload_sha256.json');
  const cacheShaMap = fs.existsSync(actualCacheShaPath)
    ? JSON.parse(fs.readFileSync(actualCacheShaPath, 'utf8'))
    : {};
  // 本地参考文件原地换图导致 SHA-256 变更时，自动淘汰旧缓存 URI，避免沿用旧图 URI 送模
  for (const relKey of Object.keys(cache)) {
    const prevSha = cacheShaMap[relKey];
    if (!prevSha) continue;
    const absCand = path.resolve(toonsDir, relKey);
    if (fs.existsSync(absCand) && fs.statSync(absCand).isFile()) {
      const curSha = createHash('sha256').update(fs.readFileSync(absCand)).digest('hex');
      if (curSha !== prevSha) {
        delete cache[relKey];
      }
    }
  }
  const existingResult = loadDraftsResult(actualResultPath);
  const sourceComposition = fromDerived && fs.existsSync(actualCompositionPath)
    ? JSON.parse(fs.readFileSync(actualCompositionPath, 'utf8')) : null;
  const collectPlan = (preview) => fromDerived
    ? collectDerivedOiioiiPlan({
      toonsDir, composition: sourceComposition, result: existingResult, cache, dryRun: preview,
      cacheHasValidUri, dryRunPlaceholderUri, buildSlotMappings, convertPromptTags, isOiioiiPendingEntry, isOiioiiGeneratedEntry,
    })
    : collectCompositionPlan({ toonsDir, files: resolvedFiles, cache, dryRun: preview, maxDurationSeconds, existingResult });
  const preScan = fromDerived ? collectPlan(true) : null;
  const retiredAssetIds = new Set((existingResult?.mapping || []).filter(entry => isOiioiiRetiredStatus(entry.status))
    .map(entry => entry.oiioiiAssetId).filter(Boolean));
  if (fromDerived && explicitWorkspaceId && existingResult?.workspaceId && explicitWorkspaceId !== existingResult.workspaceId) {
    throw Error('该集派生台账已绑定另一 OiiOii 工作区，请用台账中的工作区 ID。');
  }

  if (dryRun) {
    const plan = preScan || collectPlan(true);
    const existingAssets = existingAssetsFile
      ? JSON.parse(fs.readFileSync(existingAssetsFile, 'utf8'))
      : null;
    const assetLookup = buildExistingAssetLookup(existingAssets, existingResult);
    const previewAssets = existingAssets?.data?.assets || existingAssets?.assets || existingAssets;
    const updatePreview = updateExisting
      ? plan.nodes.map((node, index) => {
        const existing = fromDerived
          ? (Array.isArray(previewAssets) ? matchDerivedDraft(node, plan.mapping[index], previewAssets, retiredAssetIds) : null)
          : matchExistingAsset(node, assetLookup);
        return buildSafeNodeUpdate(existing, node, { syncPrompt, replaceEmpty });
      })
      : null;

    return {
      dryRun: true,
      mode: updateExisting ? 'update-existing' : 'create-check',
      pointsSpent: 0,
      existingWorkspaceId: explicitWorkspaceId || existingResult?.workspaceId || null,
      existingNodesRecorded: existingResult?.mapping?.length || 0,
      mediaSummary: {
        totalUnique: plan.mediaList.length,
        imagesTotal: plan.mediaList.filter(m => m.mediaType === 'image').length,
        imagesCached: plan.mediaList.filter(m => m.mediaType === 'image' && cacheHasValidUri(cache, m.rel, 'image')).length,
        audiosTotal: plan.mediaList.filter(m => m.mediaType === 'audio').length,
        audiosCached: plan.mediaList.filter(m => m.mediaType === 'audio' && cacheHasValidUri(cache, m.rel, 'audio')).length,
        videosTotal: plan.mediaList.filter(m => m.mediaType === 'video').length,
        pendingZeroCostUploads: plan.pendingUploads.map(m => ({ mediaType: m.mediaType, rel: m.rel, mb: m.mb })),
      },
      nodesCount: plan.nodes.length,
      groupsCount: plan.groups.length,
      mapping: plan.mapping,
      ...(updatePreview ? { updatePreview } : {}),
    };
  }

  if (fromDerived && preScan.nodes.length === 0) {
    return { dryRun: false, mode: 'no_drafts', workspaceId: existingResult?.workspaceId ?? null, pointsSpent: 0, nodesCreatedCount: 0 };
  }
  let workspaceId = explicitWorkspaceId || existingResult?.workspaceId || null;
  const shouldStripToonflowVg = Boolean(stripToonflowVg);
  const baselines = new Map();
  if (shouldStripToonflowVg) {
    if (explicitWorkspaceId && existingResult?.workspaceId && explicitWorkspaceId !== existingResult.workspaceId) {
      throw Error('迁移草稿与台账绑定的工作区不一致。');
    }
    // 前置写前哈希校验：若缺少内存画布或哈希不一致，在任何远端调用之前立即阻断，防止远端已建而本地未落账
    const earlyPlan = collectPlan(true);
    stripMigratedVgNodes({ toonsDir, mapping: earlyPlan.mapping, memoryCanvases, verifyOnly: true, baselines });
  }

  if (!workspaceId) {
    if (!resolvedSearch) {
      throw new Error(
        '缺少 OiiOii 工作区搜索关键词（--search）：请显式传入 --search <关键词>（或提供 --workspace-id），或在项目 配置/同步规则.json 的 oiioiiDefaults.search 中配置。',
      );
    }
    if (!resolvedTargetWsName) {
      throw new Error(
        '缺少目标 OiiOii 工作区名称（--target-ws-name）：请显式传入 --target-ws-name <名称>（或提供 --workspace-id），或在项目 配置/同步规则.json 的 oiioiiDefaults.targetWsName 中配置。',
      );
    }
  }
  if (!updateExisting && !resolvedIdempotencyKey) {
    throw new Error(
      '缺少幂等键（--idempotency-key）：创建 OiiOii 画布须显式传入 --idempotency-key <key>，或在项目 配置/同步规则.json 的 oiioiiDefaults.idempotencyKey 中配置。',
    );
  }

  let ptsBefore;
  let remoteAssets = [];
  if (workspaceId) {
    const [ptsRes, assetsRes] = runOiioiiBatch([
      ['points', 'balance', '--json'],
      ['workspace', 'assets', 'list', workspaceId, '--json'],
    ], { oiioii });
    ptsBefore = ptsRes;
    if ((fromDerived || shouldStripToonflowVg) && (assetsRes.ok !== true || !Array.isArray(assetsRes.data?.assets))) {
      throw Error('读取目标 OiiOii 工作区草稿失败，无法确认已有节点。');
    }
    remoteAssets = assetsRes.data?.assets || [];
  } else {
    ptsBefore = oiioii(['points', 'balance', '--json']);
    const wsList = oiioii(['workspaces', 'list', '--limit', '20', '--search', resolvedSearch, '--json']);
    const ws = (wsList.data?.workspaces || []).find(w => w.name === resolvedTargetWsName);
    if (ws) {
      workspaceId = ws.workspace_id;
      const assetsRes = oiioii(['workspace', 'assets', 'list', workspaceId, '--json']);
      if ((fromDerived || shouldStripToonflowVg) && (assetsRes.ok !== true || !Array.isArray(assetsRes.data?.assets))) {
        throw Error('读取目标 OiiOii 工作区草稿失败，无法确认已有节点。');
      }
      remoteAssets = assetsRes.data?.assets || [];
    }
  }

  const hasExistingWorkspace = Boolean(workspaceId) && (remoteAssets.length > 0 || (existingResult?.nodesCreatedCount || 0) > 0);
  if (!updateExisting && hasExistingWorkspace && (!fromDerived || existingResult.workspaceId !== workspaceId)) {
    throw new Error(
      `Overwrite guard: workspace ${workspaceId} already exists (${remoteAssets.length || existingResult?.nodesCreatedCount} asset(s)). `
      + 'Refusing to recreate or overwrite existing workspace. Use --dry-run to inspect or --update-existing to safely update empty nodes in place.',
    );
  }
  if (updateExisting && !workspaceId) {
    throw new Error('Cannot run --update-existing: no existing workspace ID found via --workspace-id, drafts result, or remote search.');
  }

  const pendingPlan = preScan || collectPlan(true);
  if (pendingPlan.nodes.length === 0 && hasExistingWorkspace) {
    const durDesc = maxDurationSeconds !== null && maxDurationSeconds !== undefined ? `<=${maxDurationSeconds}s` : `<${SHORT_SHOT_THRESHOLD_SEC}s`;
    throw new Error(
      `Deduplication lock: 0 local ${durDesc} VG nodes found while OiiOii workspace ${workspaceId} already exists. `
      + 'Refusing to rebuild or overwrite OiiOii drafts from empty Toonflow scan.',
    );
  }
  const writeDerivedResult = (plan, updates, meta = {}) => {
    const byClient = new Map(updates.map(entry => [entry.client_id, entry]));
    const nodeByClient = new Map(plan.nodes.filter(node => byClient.has(node.client_id)).map(node => [node.client_id, node]));
    commitFileBatchAtomically([
      {
        targetPath: actualCompositionPath,
        content: JSON.stringify({
          ...sourceComposition,
          nodes: sourceComposition.nodes.map(node => nodeByClient.has(node.client_id)
            ? { ...node, references: nodeByClient.get(node.client_id).references } : node),
        }, null, 2) + '\n',
      },
      {
        targetPath: actualResultPath,
        content: JSON.stringify({
          ...existingResult, ...meta,
          mapping: existingResult.mapping.map(entry => byClient.get(entry.client_id) || entry),
        }, null, 2) + '\n',
      },
    ]);
  };
  const derivedMatches = fromDerived
    ? new Map(pendingPlan.nodes.map((node, index) =>
      [node.client_id, matchDerivedDraft(node, pendingPlan.mapping[index], remoteAssets, retiredAssetIds)]))
    : null;
  const toCreate = fromDerived && !updateExisting
    ? new Set(pendingPlan.nodes.filter(node => !derivedMatches.get(node.client_id)).map(node => node.client_id))
    : null;
  const recoveredMapping = [];
  if (toCreate) {
    for (const [index, entry] of pendingPlan.mapping.entries()) {
      const asset = derivedMatches.get(entry.client_id);
      if (asset && !entry.oiioiiAssetId) {
        recoveredMapping.push(recoverDerivedDraft(pendingPlan.nodes[index], entry, asset));
      }
    }
  }
  if (toCreate?.size === 0) {
    if (recoveredMapping.length > 0) writeDerivedResult(pendingPlan, recoveredMapping, { workspaceId });
    return {
      dryRun: false, mode: 'no_new_drafts', workspaceId, pointsSpent: 0, nodesCreatedCount: 0,
      nodesRecoveredCount: recoveredMapping.length,
    };
  }

  if (pendingPlan.pendingUploads.length > 0) {
    const uploadResults = runOiioiiBatch(
      pendingPlan.pendingUploads.map(item => ['upload', 'resource', item.abs, '--json']),
      { oiioii, allowPartial: true },
    );
    let cacheDirty = false;
    let shaDirty = false;
    let firstUploadErr = null;
    for (let idx = 0; idx < pendingPlan.pendingUploads.length; idx++) {
      const item = pendingPlan.pendingUploads[idx];
      const expectedPrefix = MEDIA_PREFIX[item.mediaType];
      const entryRes = uploadResults[idx];
      const res = entryRes?.ok ? entryRes.value : null;
      if (!entryRes?.ok || !res?.ok || !res.data?.file_uri || !String(res.data.file_uri).startsWith(expectedPrefix)) {
        if (!firstUploadErr) {
          const detail = entryRes?.ok ? JSON.stringify(res) : (entryRes?.error || 'unknown upload error');
          firstUploadErr = new Error(`Upload failed or unexpected URI scheme for ${item.mediaType} ${item.rel}: ${detail}`);
        }
        continue;
      }
      cache[item.rel] = res.data.file_uri;
      cacheDirty = true;
      if (fs.existsSync(item.abs) && fs.statSync(item.abs).isFile()) {
        cacheShaMap[item.rel] = createHash('sha256').update(fs.readFileSync(item.abs)).digest('hex');
        shaDirty = true;
      }
    }
    if (shaDirty) {
      fs.mkdirSync(path.dirname(actualCacheShaPath), { recursive: true });
      fs.writeFileSync(actualCacheShaPath, JSON.stringify(cacheShaMap, null, 2) + '\n', 'utf8');
    }
    if (cacheDirty) {
      fs.mkdirSync(path.dirname(actualCachePath), { recursive: true });
      fs.writeFileSync(actualCachePath, JSON.stringify(cache, null, 2) + '\n', 'utf8');
    }
    if (firstUploadErr) throw firstUploadErr;
  }

  const plan = collectPlan(false);

  if (updateExisting) {
    const assetLookup = buildExistingAssetLookup(remoteAssets, existingResult);
    const verified = shouldStripToonflowVg
      ? migrationTargets(plan, remoteAssets, existingResult?.mapping || [], retiredAssetIds)
      : null;
    const updateResults = [];
    const safeStripMapping = [];
    const plannedUpdates = [];
    const pendingRemoteUpdates = [];
    for (let i = 0; i < plan.nodes.length; i++) {
      const node = plan.nodes[i];
      const existing = verified ? verified[i] : fromDerived ? derivedMatches.get(node.client_id) : matchExistingAsset(node, assetLookup);
      const decision = buildSafeNodeUpdate(existing, node, { syncPrompt, replaceEmpty });
      plannedUpdates.push({ i, node, existing, decision });
      if (decision.action === 'update') {
        pendingRemoteUpdates.push({ node, decision, argv: [...decision.cliArgs, '--workspace-id', workspaceId] });
      }
    }
    if (pendingRemoteUpdates.length > 0) {
      const batchRes = runOiioiiBatch(pendingRemoteUpdates.map(item => item.argv), { oiioii });
      for (let k = 0; k < pendingRemoteUpdates.length; k++) {
        const res = batchRes[k];
        if (res?.ok !== true) {
          const { node, decision } = pendingRemoteUpdates[k];
          throw new Error(`Node update failed for ${decision.assetId} (${node.client_id}): ${JSON.stringify(res)}`);
        }
      }
    }
    for (const { i, existing, decision } of plannedUpdates) {
      if (plan.mapping[i]) {
        plan.mapping[i].oiioiiAssetId = existing?.assetId || existing?.asset_id || existing?.id || decision.assetId || null;
        if (fromDerived && plan.mapping[i].oiioiiAssetId) {
          plan.mapping[i].oiioiiAssetUri = `hogi://asset/${plan.mapping[i].oiioiiAssetId}`;
        }
        if (['update','noop'].includes(decision.action) && plan.mapping[i].oiioiiAssetId) {
          safeStripMapping.push(plan.mapping[i]);
        }
      }
      updateResults.push(decision);
    }
    const stripReport = shouldStripToonflowVg
      ? stripMigratedVgNodes({ toonsDir, mapping: safeStripMapping, memoryCanvases, baselines })
      : { strippedCount: 0, skippedInFlightCount: 0, canvasesTouched: [] };
    const ptsAfter = oiioii(['points', 'balance', '--json']);

    if (fromDerived) {
      const verified = new Set(updateResults.filter(decision => ['update', 'noop'].includes(decision.action))
        .map(decision => decision.client_id));
      writeDerivedResult(plan, plan.mapping.filter(entry => verified.has(entry.client_id)), {
        workspaceId, pointsAfter: ptsAfter.data.points,
      });
      return { dryRun: false, mode: 'update-existing', workspaceId, pointsSpent: ptsBefore.data.points - ptsAfter.data.points, updateResults };
    }

    // Persist updated local composition & drafts_result manifests when nodes were updated in place
    const appliedDecisions = updateResults.filter(d => d.action === 'update');
    if (appliedDecisions.length > 0) {
      const decisionByClient = new Map(appliedDecisions.map(d => [d.client_id, d]));
      if (fs.existsSync(actualCompositionPath)) {
        const curComp = JSON.parse(fs.readFileSync(actualCompositionPath, 'utf8'));
        const compNodeByClient = new Map((curComp.nodes || []).map(n => [n.client_id, n]));
        for (const pNode of plan.nodes) {
          const dec = decisionByClient.get(pNode.client_id);
          if (!dec) continue;
          const existingCompNode = compNodeByClient.get(pNode.client_id);
          if (existingCompNode) {
            if (dec.payload?.prompt !== undefined) existingCompNode.prompt = dec.payload.prompt;
            if (dec.payload?.generation_config) existingCompNode.generation_config = dec.payload.generation_config;
            if (dec.payload?.references) existingCompNode.references = dec.payload.references;
          }
        }
        fs.writeFileSync(actualCompositionPath, JSON.stringify(curComp, null, 2) + '\n', 'utf8');
      }
      if (existingResult && fs.existsSync(actualResultPath)) {
        const uriToRel = new Map();
        for (const [relKey, uriVal] of Object.entries(cache || {})) {
          if (typeof uriVal === 'string' && uriVal) uriToRel.set(uriVal, relKey);
        }
        const draftByClient = new Map((existingResult.mapping || []).map(m => [m.client_id, m]));
        for (let i = 0; i < plan.nodes.length; i++) {
          const pNode = plan.nodes[i];
          const pMapping = plan.mapping[i];
          for (const sm of pNode.slotMappings || []) {
            if (sm?.uri && sm?.rel) uriToRel.set(sm.uri, sm.rel);
          }
          const dec = decisionByClient.get(pNode.client_id);
          const dEntry = draftByClient.get(pNode.client_id);
          if (!dec || !dEntry) continue;
          if (dec.payload?.generation_config?.duration !== undefined) {
            dEntry.duration = dec.payload.generation_config.duration;
          }
          if (dec.payload?.generation_config?.resolution !== undefined) {
            dEntry.resolution = dec.payload.generation_config.resolution;
          }
          if (dec.payload?.generation_config?.ratio !== undefined) {
            dEntry.ratio = dec.payload.generation_config.ratio;
          }
          if (dec.payload?.generation_config?.model_version || dec.payload?.generation_config?.mcp_method_name) {
            dEntry.model = dec.payload.generation_config.model_version || dec.payload.generation_config.mcp_method_name;
          }
          if (pMapping?.seg) dEntry.seg = pMapping.seg;
          if (pNode?.title) dEntry.title = pNode.title;
          if (dec.payload?.references) {
            const refs = dec.payload.references;
            dEntry.refUris = refs.map(r => r.uri);
            dEntry.refCount = dEntry.refUris.length;
            dEntry.imageRefCount = refs.filter(r => r.media_type === 'image' || String(r.uri || '').startsWith('hogi://image/')).length;
            dEntry.audioRefCount = refs.filter(r => r.media_type === 'audio' || String(r.uri || '').startsWith('hogi://audio/')).length;
            dEntry.videoRefCount = refs.filter(r => r.media_type === 'video' || String(r.uri || '').startsWith('hogi://video/')).length;
            if (Array.isArray(dEntry.refLocalPaths)) {
              const mappedRels = dEntry.refUris.map(u => uriToRel.get(u) || '').filter(Boolean);
              if (mappedRels.length === dEntry.refUris.length) dEntry.refLocalPaths = mappedRels;
            }
            if (pMapping?.slotTags) dEntry.slotTags = pMapping.slotTags;
          }
        }
        existingResult.pointsBefore = ptsBefore.data.points;
        existingResult.pointsAfter = ptsAfter.data.points;
        fs.writeFileSync(actualResultPath, JSON.stringify(existingResult, null, 2) + '\n', 'utf8');
      }
    }

    return {
      dryRun: false,
      mode: 'update-existing',
      workspaceId,
      pointsBefore: ptsBefore.data.points,
      pointsAfter: ptsAfter.data.points,
      pointsSpent: ptsBefore.data.points - ptsAfter.data.points,
      strippedFromToonflow: stripReport,
      updateResults,
    };
  }

  if (!workspaceId) {
    const created = oiioii(['workspace', 'create', '--name', resolvedTargetWsName, '--language', 'zh', '--json']);
    if (!created.ok) throw new Error(`Workspace create failed: ${JSON.stringify(created)}`);
    workspaceId = created.data.workspace_id;
  }
  if (fromDerived && existingResult.workspaceId !== workspaceId) {
    writeDerivedResult(plan, [], { workspaceId, workspaceName: resolvedTargetWsName });
  }

  const compositionNodes = plan.nodes.filter(node => !toCreate || toCreate.has(node.client_id))
    .map(({ rawPrompt, slotMappings, toonflowNodeId, modelId, expected_model, expectedModel, ...rest }) => rest);
  const createdClientIds = new Set(compositionNodes.map(node => node.client_id));
  const compositionGroups = (plan.groups || [])
    .map(group => ({
      ...group,
      members: (group.members || []).filter(member => createdClientIds.has(member.client_node_id)),
    }))
    .filter(group => group.members.length > 0);
  const compositionPayload = JSON.stringify({
    nodes: compositionNodes,
    groups: compositionGroups,
  }, null, 2) + '\n';
  const tempDir = fromDerived ? fs.mkdtempSync(path.join(os.tmpdir(), 'oiioii-draft-')) : null;
  const pushPath = tempDir ? path.join(tempDir, 'composition.json') : actualCompositionPath;
  let compRes;
  try {
    fs.mkdirSync(path.dirname(pushPath), { recursive: true });
    fs.writeFileSync(pushPath, compositionPayload, 'utf8');
    compRes = oiioii([
      'workspace', 'canvas', 'create', workspaceId,
      '--input', pushPath,
      '--idempotency-key', resolvedIdempotencyKey,
      '--json',
    ]);
  } finally {
    if (tempDir && fs.existsSync(pushPath)) fs.unlinkSync(pushPath);
    if (tempDir) fs.rmdirSync(tempDir);
  }
  if (!compRes.ok) throw new Error(`Canvas create failed: ${JSON.stringify(compRes)}`);

  const [openRes, assetsRes, ptsAfter] = runOiioiiBatch([
    ['workspace', 'open', workspaceId, '--no-browser', '--json'],
    ['workspace', 'assets', 'list', workspaceId, '--json'],
    ['points', 'balance', '--json'],
  ], { oiioii });

  const assetByClient = new Map();
  for (const n of (compRes.data?.nodes || [])) {
    if (shouldStripToonflowVg && assetByClient.has(n.client_id)) throw Error('远端草稿重复返回同一客户端编号。');
    assetByClient.set(n.client_id, n.asset_id);
  }
  const createdMapping = plan.mapping.filter(entry => !toCreate || toCreate.has(entry.client_id));
  if ((fromDerived || shouldStripToonflowVg) && createdMapping.some(entry => !assetByClient.get(entry.client_id))) {
    throw Error('OiiOii 未返回所有新草稿的资产编号，请用同一幂等键核对后重试。');
  }
  for (const m of createdMapping) {
    m.oiioiiAssetId = assetByClient.get(m.client_id) || null;
    m.oiioiiAssetUri = m.oiioiiAssetId ? `hogi://asset/${m.oiioiiAssetId}` : null;
  }

  if (shouldStripToonflowVg) {
    if (compRes.ok !== true || assetsRes.ok !== true || !Array.isArray(assetsRes.data?.assets)) {
      throw Error('远端草稿创建结果未核实，保留本地画布。');
    }
    migrationTargets(plan, assetsRes.data.assets, [], retiredAssetIds, true);
  }
  const stripReport = shouldStripToonflowVg
    ? stripMigratedVgNodes({ toonsDir, mapping: plan.mapping, memoryCanvases, baselines })
    : { strippedCount: 0, skippedInFlightCount: 0, canvasesTouched: [] };

  const finalResult = {
    workspaceId,
    workspaceName: resolvedTargetWsName || existingResult?.workspaceName || '',
    workspaceUrl: openRes.data?.url || `https://oiioii.ai/space/${workspaceId}`,
    pointsBefore: ptsBefore.data.points,
    pointsAfter: ptsAfter.data.points,
    pointsSpent: ptsBefore.data.points - ptsAfter.data.points,
    groupsCreated: compRes.data?.groups || [],
    nodesCreatedCount: compRes.data?.nodes?.length || 0,
    workspaceAssetsCount: assetsRes.data?.count || 0,
    strippedFromToonflow: stripReport,
    mapping: createdMapping,
  };
  if (fromDerived) {
    const { mapping, ...meta } = finalResult;
    writeDerivedResult(plan, [...recoveredMapping, ...mapping], meta);
    return { ...finalResult, nodesRecoveredCount: recoveredMapping.length };
  }
  fs.mkdirSync(path.dirname(actualResultPath), { recursive: true });
  fs.writeFileSync(actualResultPath, JSON.stringify(finalResult, null, 2) + '\n', 'utf8');
  return finalResult;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'dry-run': { type: 'boolean', default: false },
      'update-existing': { type: 'boolean', default: false },
      'sync-prompt': { type: 'boolean', default: false },
      'replace-empty': { type: 'boolean', default: false },
      'workspace-id': { type: 'string' },
      'target-ws-name': { type: 'string' },
      search: { type: 'string' },
      episode: { type: 'string', multiple: true },
      'idempotency-key': { type: 'string' },
      'max-duration': { type: 'string' },
      'strip-toonflow-vg': { type: 'boolean', default: false },
      'keep-toonflow-vg': { type: 'boolean', default: false },
      'memory-canvases': { type: 'string' },
      'toons-dir': { type: 'string' },
      'from-derived': { type: 'string' },
      cache: { type: 'string' },
      result: { type: 'string' },
      composition: { type: 'string' },
      'existing-assets-file': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values['toons-dir']) {
    if (!values.help && !values['toons-dir']) {
      console.error('缺少必需参数 --toons-dir <工作区目录>。');
    }
    console.log(
      'Usage: node 工作室/源码/分集派生与核验.mjs --toons-dir <dir> [--from-derived <OiiOii清单目录> | --episode <ep:file>] [--dry-run] [--workspace-id <id>] [--idempotency-key <key>] [--update-existing --sync-prompt --replace-empty]',
    );
    process.exit(values.help ? 0 : 1);
  }
  try {
    const out = runBuildPipeline({
      dryRun: values['dry-run'],
      updateExisting: values['update-existing'],
      syncPrompt: values['sync-prompt'],
      replaceEmpty: values['replace-empty'],
      stripToonflowVg: Boolean(values['strip-toonflow-vg']) && !values['keep-toonflow-vg'],
      memoryCanvases: values['memory-canvases'] ? path.resolve(values['memory-canvases']) : null,
      maxDurationSeconds: values['max-duration'] ? Number(values['max-duration']) : null,
      workspaceId: values['workspace-id'] || null,
      targetWsName: values['target-ws-name'],
      search: values.search,
      episode: values.episode,
      idempotencyKey: values['idempotency-key'],
      toonsDir: path.resolve(values['toons-dir']),
      fromDerived: values['from-derived'],
      cachePath: values.cache,
      resultPath: values.result,
      compositionPath: values.composition,
      existingAssetsFile: values['existing-assets-file'] || null,
    });
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}
