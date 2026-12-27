import fs from 'node:fs';
import path from 'node:path';
import { 文件摘要, SHA } from '../存储.mjs';
import { getDefaultGpuLockPath, probeMedia, resolveMediaBinaries, resolveTargetDir, withGpuSerialLock } from './环境与锁.mjs';
import { requireOpenFilmLookVersion, runOpenfilmFilmCli } from './原生CLI.mjs';
import { timelineCutaway } from './剪辑精修.mjs';

const LEDGER_REL = '.pipeline-cache/usable_bands.json';
const SHEETS_REL = '.pipeline-cache/usable_sheets';
const TOLERANCE = 0.001;

export function ledgerAt(projDir) {
  const filename = path.join(projDir, LEDGER_REL);
  if (!fs.existsSync(filename)) return { schemaVersion: '1.0', clips: {} };
  const ledger = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (ledger?.schemaVersion !== '1.0' || !ledger.clips || Array.isArray(ledger.clips) || typeof ledger.clips !== 'object') {
    throw new Error('usable_bands.json 的结构或版本无效。');
  }
  // 仅以批量确认时列明的实物摘要复用全长判断，新增片、例外和已退回条目不得搭车。
  const batch=ledger.fullLength;
  if (batch && typeof batch.verifiedBy==='string' && batch.verifiedBy.trim() && Number.isFinite(Date.parse(batch.verifiedAt))
      && Array.isArray(batch.sources)) {
    const approved=new Set(batch.sources.filter(k=>/^[a-f0-9]{64}$/u.test(k)));
    for (const row of Object.values(ledger.clips)) {
      if (!wholeCandidate(row) || !approved.has(row.srcSha256)) continue;
      Object.assign(row,{status:'verified',verifiedAt:batch.verifiedAt,verifiedBy:batch.verifiedBy,
        safeIn:0,safeOut:row.durationSec});
    }
  }
  return ledger;
}

function wholeCandidate(row) {
  return row?.status==='pending' && row.safeIn==null && row.safeOut==null && row.durationSec>0 && row.fps>0 &&
    !row.headDefectNote && !row.tailDefectNote && !row.excludedSec?.length;
}

function srcKey(projDir, src) {
  return path.relative(projDir, path.resolve(projDir, src)).split(path.sep).join('/');
}

function videoShots(timeline) {
  const cutaways = (timeline?.cutaways ?? []).map((shot, index) => ({ ...shot, ...timelineCutaway(shot, index) }));
  return [...(timeline?.shots ?? []), ...cutaways].filter(shot => typeof shot.video?.src === 'string' && shot.video.src.trim()
    && shot.mode !== 'defect' && shot.mode !== 'parallax');
}

function verified(band, sha256) {
  return band?.status === 'verified' && band.srcSha256 === sha256
    && typeof band.verifiedBy === 'string' && Boolean(band.verifiedBy.trim())
    && typeof band.verifiedAt === 'string' && Number.isFinite(Date.parse(band.verifiedAt))
    && [band.safeIn, band.safeOut, band.durationSec, band.fps].every(Number.isFinite) && band.fps > 0
    && band.safeIn >= 0 && band.safeOut > band.safeIn
    && band.safeOut <= band.durationSec + TOLERANCE
    && (band.excludedSec === undefined || (Array.isArray(band.excludedSec) && band.excludedSec.every(win =>
      Array.isArray(win) && win.length === 2 && win.every(Number.isFinite)
      && win[0] >= 0 && win[1] > win[0] && win[1] <= band.durationSec + TOLERANCE)));
}

const hitsBad = (band,start,end) => band.excludedSec?.some(([a,b]) => start < b-TOLERANCE && end > a+TOLERANCE);

function protectedWindows(timeline, shot) {
  return [
    ...(shot.video.protectedWindows || []),
    ...(shot.video.protectedPictureWindows || []),
    ...(shot.video.muted === false && !shot.filmId ? shot.video.protectedAudioWindows || [] : []),
    ...(timeline.beatBindings || []).filter(binding => binding.clipId === shot.id).map(binding => binding.sourceWindowSec),
  ].filter(win => Array.isArray(win) && win.length === 2 && win.every(Number.isFinite));
}

const contains = (start, end, [a, b], extra = 0) => start <= a + TOLERANCE && end + TOLERANCE >= b + extra;

export function applyVerifiedUsableBands({ projDir, timeline, autoShotIds = new Set() }) {
  const ledger = ledgerAt(projDir);
  const applied = [];
  const pending = [];
  for (const shot of videoShots(timeline)) {
    const video = shot.video;
    if (!autoShotIds.has(shot.id) && (video.in != null || video.out != null)) continue;
    const key = srcKey(projDir, video.src);
    const band = Object.hasOwn(ledger.clips, key) ? ledger.clips[key] : null;
    const absolute = path.resolve(projDir, key);
    if (!band || !fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue;
    const sha256 = 文件摘要(absolute).sha256;
    if (!verified(band, sha256)) {
      pending.push({ shotId: shot.id, reason: '源哈希或确认凭证失效' });
      continue;
    }
    const shotDuration = Number(shot.duration);
    const speed = Number(video.speed ?? 1);
    const start = Math.ceil((band.safeIn - 1e-7) * band.fps) / band.fps;
    let end = start + shotDuration * speed;
    let autoTrimmedDuration = null;
    if (autoShotIds.has(shot.id) && speed === 1 && end > band.safeOut + TOLERANCE) {
      const usableDur = Math.floor((band.safeOut - start + 1e-7) * band.fps) / band.fps;
      if (usableDur >= 0.5) {
        autoTrimmedDuration = Number(usableDur.toFixed(6));
        end = start + autoTrimmedDuration;
      }
    }
    if (!(speed >= 1) || !(end <= band.safeOut + TOLERANCE) || hitsBad(band,start,end) ||
        protectedWindows(timeline, shot).some(win => !contains(start, end, win, video.muted === false && !shot.filmId ? 0.12 : 0))) {
      pending.push({ shotId: shot.id, reason: '可用带、镜长或同期声护尾冲突，保留原裁点' });
      continue;
    }
    video.in = Number(start.toFixed(6));
    video.out = Number(end.toFixed(6));
    if (autoTrimmedDuration !== null) shot.duration = autoTrimmedDuration;
    applied.push(shot.id);
  }
  return { applied, pending };
}

export function auditUsableBands({ projDir, timeline, plan, formal = false }) {
  const errors = [];
  const warnings = [];
  const issues = formal ? errors : warnings;
  let ledger;
  try {
    ledger = ledgerAt(projDir);
  } catch (error) {
    return { errors: formal ? [error.message] : [], warnings: formal ? [] : [error.message] };
  }
  if (!formal && !Object.keys(ledger.clips).length) return { errors, warnings };
  const solved = new Map([...(plan?.solvedShots ?? []), ...(plan?.solvedCutaways ?? [])].map(shot => [shot.id, shot]));
  const hashes = new Map();
  for (const shot of videoShots(timeline)) {
    const video = shot.video;
    const key = srcKey(projDir, video.src);
    if (!hashes.has(key)) {
      const absolute = path.resolve(projDir, key);
      const sha256 = fs.existsSync(absolute) && fs.statSync(absolute).isFile() ? 文件摘要(absolute).sha256 : null;
      hashes.set(key, sha256);
    }
    const sha256 = hashes.get(key);
    const band = Object.hasOwn(ledger.clips, key) ? ledger.clips[key] : null;
    if (!sha256 || !verified(band, sha256)) {
      issues.push('可用带待核（' + shot.id + '）' + key + ' 缺有效确认或源片已变更。');
      continue;
    }
    const filmId = shot.filmId ?? shot.id;
    const active = solved.get(filmId);
    const baselineSrc = plan?.nativeClipBaseline?.[filmId]?.attrs.src?.split('#')[0];
    if (baselineSrc && active?.assetRel && baselineSrc !== active.assetRel) {
      issues.push(`可用带片源已换（${shot.id}），请更新时间线片源并重新确认裁点。`);
      continue;
    }
    const timeScale = active?.timeScale ?? active?.sourceTimeScale ?? 1;
    const offset = active?.sourceOffset ?? 0;
    const start = Number.isFinite(active?.clipIn) ? active.clipIn / timeScale + offset : Number(video.in ?? 0);
    const inferredEnd = start + Number(shot.duration) * Number(video.speed ?? 1);
    const end = Number.isFinite(active?.clipOut) ? active.clipOut / timeScale + offset
      : Number(video.out ?? (Number.isFinite(inferredEnd) ? inferredEnd : band.durationSec));
    if (![start, end].every(Number.isFinite) || start < 0 || end <= start || end > band.durationSec + TOLERANCE) {
      issues.push('可用带越过源片可解码区（' + shot.id + '）' + start + '–' + end + 's。');
      continue;
    }
    const override = video.usableBandOverride ?? shot.usableBandOverride;
    if (hitsBad(band,start,end)) issues.push(shot.id + ' 实取画面碰到已标记的中段坏帧，请绕剪或换条');
    const approved = override?.srcSha256 === sha256 && typeof override.approvedBy === 'string' && override.approvedBy.trim()
      && typeof override.reason === 'string' && override.reason.trim();
    if (!contains(band.safeIn, band.safeOut, [start, end]) && !approved) {
      issues.push('裁点进入废帧带（' + shot.id + '）' + start + '–' + end + 's，需带批准人、理由和源哈希的回执。');
    }
    if (protectedWindows(timeline, shot).some(win => !contains(start, end, win))) {
      issues.push('裁点跨过必保窗口（' + shot.id + '）。');
    }
  }
  return { errors, warnings };
}

export async function 排查可用带(ctx, request = {}) {
  // Dynamic import keeps the ledger/read-only audit independent from the compiler's write lock.
  const { withOpenFilmWriteLock } = await import('./原生工程.mjs');
  const projDir = resolveTargetDir(ctx, request.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  return withOpenFilmWriteLock(projDir, 'usable-bands', async () => {
    const timeline = JSON.parse(fs.readFileSync(path.join(projDir, 'timeline.json'), 'utf8'));
    const bins = resolveMediaBinaries(request._bins);
    const head = Number(request.首窗 ?? 0.8);
    const tail = Number(request.尾窗 ?? 0.8);
    if (![head, tail].every(value => Number.isFinite(value) && value >= 0.001)) throw new Error('首窗和尾窗至少为 0.001 秒。');
    const version = await requireOpenFilmLookVersion(bins, projDir);
    const ledger = ledgerAt(projDir);
    const audit = [];
    const outputDir = path.join(projDir, SHEETS_REL);
    fs.mkdirSync(outputDir, { recursive: true });
    const { clips } = ledger;
    const ledgerPath = path.join(projDir, LEDGER_REL);
    const sources = new Set(videoShots(timeline).map(shot => srcKey(projDir, shot.video.src)));
    for (const src of sources) {
      const absolute = path.resolve(projDir, src);
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
        audit.push({ src, status: 'missing' });
        continue;
      }
      const sha256 = 文件摘要(absolute).sha256;
      const prior = Object.hasOwn(clips, src) ? clips[src] : null;
      const identity = SHA(JSON.stringify([sha256, head, tail, version, 3]));
      const sheetRel = SHEETS_REL + '/' + identity + '.png';
      const sheetPath = path.join(projDir, sheetRel);
      if (request.仅待排 && verified(prior, sha256) && prior.sheetKey === identity && fs.existsSync(sheetPath)) continue;
      const probe = probeMedia(bins.ffprobe, absolute, bins.env);
      const dur = probe.videoDuration || probe.duration;
      if (!probe.hasVideo || dur < 0.001 || !Number.isFinite(probe.fps) || probe.fps <= 0) {
        audit.push({ src, status: 'invalid_media' });
        continue;
      }
      if (!fs.existsSync(sheetPath)) {
        const scratch = fs.mkdtempSync(path.join(outputDir, '.sample-'));
        const mediaPath = path.join(scratch, 'source' + path.extname(absolute));
        try {
          fs.copyFileSync(absolute, mediaPath);
          const ranges = dur > head + tail
            ? ['0-' + head.toFixed(3), (dur - tail).toFixed(3) + '-' + dur.toFixed(3)]
            : ['0-' + dur.toFixed(3)];
          const { stdout } = await withGpuSerialLock(getDefaultGpuLockPath(), 'openfilm_usable_bands',
            () => runOpenfilmFilmCli(bins, ['look', mediaPath, ...ranges, '--count=3'], { cwd: scratch, timeout: 180_000 }));
          const reported = stdout.split(/\r?\n/u).map(line => line.match(/^→\s+(.+\.png)$/iu)?.[1]).find(Boolean);
          const sheet = reported ? path.resolve(scratch, reported) : null;
          const nativeCache = path.join(projDir, '.openfilm', 'cache', 'look') + path.sep;
          const normCmp = p => (process.platform === 'win32' ? p.toLowerCase() : p);
          const inScratch = sheet && normCmp(sheet).startsWith(normCmp(scratch + path.sep));
          const inNativeCache = sheet && normCmp(sheet).startsWith(normCmp(nativeCache));
          if (!sheet || !fs.existsSync(sheet) || !(inScratch || inNativeCache)) {
            throw new Error('OpenFilm 未返回有效的首尾接触表。');
          }
          fs.copyFileSync(sheet, sheetPath);
          if (inNativeCache) {
            try { fs.rmSync(sheet, { force: true }); } catch {}
          }
        } finally {
          await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
        }
      }
      const original = prior?.srcSha256===sha256 ? prior : {};
      Object.defineProperty(clips, src, { enumerable: true, configurable: true, writable: true, value: {
        ...original, srcSha256: sha256, durationSec: dur, fps: probe.fps,
        safeIn: original.safeIn ?? null, safeOut: original.safeOut ?? null,
        headDefectNote: original.headDefectNote ?? '', tailDefectNote: original.tailDefectNote ?? '',
        sheetRel, sheetKey: identity, lookVersion: version, status: original.status ?? 'pending',
      } });
      audit.push({ src, status: clips[src].status, sheet: sheetPath });
    }
    const fullLength=[...new Set([...sources].map(src=>clips[src]).filter(wholeCandidate).map(r=>r.srcSha256))];
    // 每次排雷只预列尚未核过的条目。绝不把过去的签名扩展给新来源。
    ledger.fullLength={sources:fullLength,verifiedBy:null,verifiedAt:null};
    const staged = ledgerPath + '.tmp.' + process.pid;
    try {
      fs.writeFileSync(staged, JSON.stringify({ ...ledger, updatedAt: new Date().toISOString() }, null, 2) + '\n');
      fs.renameSync(staged, ledgerPath);
    } finally {
      fs.rmSync(staged, { force: true });
    }
    return { 状态: audit.some(({ status }) => ['missing', 'invalid_media'].includes(status)) ? 'blocked' : 'passed', 工程: projDir, 账本: ledgerPath, 明细: audit };
  });
}
