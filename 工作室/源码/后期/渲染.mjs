import { deliveryList } from './交付清单.mjs';
import { MASTER_ENCODE_ARGS } from './交付编码.mjs';
import { auditCharacterDebuts } from '../人物首秀.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { 文件摘要, 读JSON, SHA, 本地路径, 读取项目同步规则 } from '../存储.mjs';
import {
  DEFAULT_OPENFILM_PKG_SPEC,
  OPENFILM_BOLD_FONT_REL,
  escapeFfmpegFilterPath,
  findStaticNotoBoldFont,
  getDefaultGpuLockPath,
  measureLoudnessAsync,
  probeMedia,
  resolveMediaBinaries,
  resolveTargetDir,
  runExec,
  withGpuSerialLock,
} from './环境与锁.mjs';
import { 标准化媒体 } from './标准化.mjs';
import { computeTimelineMediaDigest, 编译时间线 } from './编译与分流.mjs';
import { auditMasterDigitalSilence, auditOpenFilmProjectDir } from '../OpenFilm体检.mjs';
import { HUD_OPTICAL_TUNING, renderCharBadgePage } from './HUD模板.mjs';
import { compileOrbit, patchOrbitAudio } from './星轨人物.mjs';
import { LIGHT_VERSION, attachGlassLight, hasClearGlassMarker, sampleGlassWindow } from './清透采光.mjs';
import { WORKBENCH_HANDOFF_REL, workbenchCut, applyOpenFilmRuntimeEdits, withOpenFilmWriteLock, writeWorkbenchHandoff } from './原生工程.mjs';
export { WORKBENCH_HANDOFF_REL, writeWorkbenchHandoff };
import { auditOpenFilmHandoff, auditOpenFilmReleaseEvidence } from './剪辑交接.mjs';
import { reviewPackets } from './终审材料.mjs';
import { auditUsableBands } from './可用带.mjs';
import { checkMasterLoudness, collectOpenFilmQualityWindows, runOpenFilmLookGate } from './Look质检.mjs';
import { openOpenFilmStudio, runOpenfilmFilmCli } from './原生CLI.mjs';
import { findPreviousManagedRenderFiles, fingerprintRenderOutputs, publishRenderBatch, recoverRenderBatch } from './发布批次.mjs';
export { openOpenFilmStudio, runOpenfilmFilmCli } from './原生CLI.mjs';
import {
  buildMasterAudioFilterGraph,
  buildShotSegmentFilterPlan,
  buildSmoothNotchFilter,
  buildXfadeRunFilterGraph,
  isDuckTriggerEvent,
  resolveLutFilePath,
  snapshotRenderEffects, sourceEvidence,
} from './剪辑精修.mjs';

const HUD_DUAL_PASS_MARKER = '<!-- HUD_DUAL_PASS_V2 -->';
const OPTICAL_COMPOSITE_REV = 'optical_v6_2_sysbar_clean';
const FFMPEG_FILTER_FILE_FLAG_CACHE = new Map();

/**
 * 探测当前 FFmpeg 从文件加载长滤镜图的参数名（FFmpeg 7/8/9+ 为 `-/filter_complex`，旧版 <7 为 `-filter_complex_script`），
 * 彻底消除 30 集大决战百轨混音/多窗双通 HUD 超过 Windows CreateProcessW 32,767 字符硬限引发的 ENAMETOOLONG 崩溃。
 */
export function resolveFilterComplexFileFlag(ffmpegBin, env = process.env) {
  const key = String(ffmpegBin || 'ffmpeg');
  if (FFMPEG_FILTER_FILE_FLAG_CACHE.has(key)) return FFMPEG_FILTER_FILE_FLAG_CACHE.get(key);
  let flag = '-/filter_complex';
  try {
    const verOut = execFileSync(key, ['-version'], { encoding: 'utf8', env, timeout: 5000, windowsHide: true });
    const m = verOut.match(/ffmpeg version\s+(?:n)?(\d+)\./iu);
    if (m && Number(m[1]) < 7) {
      flag = '-filter_complex_script';
    }
  } catch {
    // 默认采用现代 FFmpeg 7+ 标准语法
  }
  FFMPEG_FILTER_FILE_FLAG_CACHE.set(key, flag);
  return flag;
}

function toProjRelSlash(projDir, targetAbs) {
  const rel = path.relative(projDir, targetAbs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return targetAbs;
  return rel.replace(/\\/g, '/');
}

function rmSafe(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch {
    // Best-effort cleanup on Windows when Chromium/FFmpeg releases handles asynchronously
  }
}

export function mergeOverlayWindows(specs, opts = 0.5) {
  const gapSec = typeof opts === 'number' ? opts : Number(opts?.gapSec ?? 0.5);
  const dualPassByPageId = typeof opts === 'object' && opts?.dualPassByPageId instanceof Map
    ? opts.dualPassByPageId
    : null;
  const fallbackDualPass = dualPassByPageId ? [...dualPassByPageId.values()].some(Boolean) : false;

  if (!specs.length) return [];
  const sorted = specs
    .map(w => {
      const pageIds = Array.isArray(w.pageIds)
        ? [...new Set(w.pageIds.filter(Boolean))]
        : (w.pageId ? [w.pageId] : []);
      const rawBlur = w.backdropBlurPx ?? w.tuning?.backdropBlurPx;
      const backdropBlurPx = rawBlur !== undefined && rawBlur !== null && Number.isFinite(Number(rawBlur))
        ? Number(rawBlur)
        : null;
      const dualPass = dualPassByPageId
        ? (pageIds.length > 0 ? pageIds.some(id => Boolean(dualPassByPageId.get(id))) : fallbackDualPass)
        : Boolean(w.dualPass);
      const windowHashes = {};
      if (w.windowHashes && typeof w.windowHashes === 'object') {
        for (const [pid, hashes] of Object.entries(w.windowHashes)) {
          windowHashes[pid] = Array.isArray(hashes) ? [...hashes] : [hashes];
        }
      } else if (w.pageId && w.windowHash) {
        windowHashes[w.pageId] = [w.windowHash];
      }
      return {
        start: Math.max(0, Number(w.start)),
        end: Number(w.end),
        pageIds,
        windowHashes,
        backdropBlurPx,
        dualPass,
      };
    })
    .filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
    .sort((a, b) => a.start - b.start);
  if (!sorted.length) return [];

  const defaultBlur = Number(HUD_OPTICAL_TUNING.backdropBlurPx || 0);
  const cloneWindowHashes = (wh) => Object.fromEntries(
    Object.entries(wh || {}).map(([k, arr]) => [k, [...arr]]),
  );
  const merged = [{ ...sorted[0], pageIds: [...sorted[0].pageIds], windowHashes: cloneWindowHashes(sorted[0].windowHashes) }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    const overlaps = cur.start <= prev.end;
    const adjacent = cur.start <= prev.end + gapSec;
    const samePass = prev.dualPass === cur.dualPass;
    const prevEffBlur = prev.backdropBlurPx ?? defaultBlur;
    const curEffBlur = cur.backdropBlurPx ?? defaultBlur;
    if (overlaps || (adjacent && samePass && prevEffBlur === curEffBlur)) {
      prev.end = Math.max(prev.end, cur.end);
      for (const pid of cur.pageIds) {
        if (!prev.pageIds.includes(pid)) prev.pageIds.push(pid);
      }
      for (const [pid, hashes] of Object.entries(cur.windowHashes || {})) {
        if (!prev.windowHashes[pid]) prev.windowHashes[pid] = [];
        for (const h of hashes) {
          if (!prev.windowHashes[pid].includes(h)) prev.windowHashes[pid].push(h);
        }
      }
      prev.dualPass = prev.dualPass || cur.dualPass;
      if (cur.backdropBlurPx !== null) {
        prev.backdropBlurPx = prev.backdropBlurPx === null
          ? cur.backdropBlurPx
          : Math.max(prev.backdropBlurPx, cur.backdropBlurPx);
      }
    } else {
      merged.push({ ...cur, pageIds: [...cur.pageIds], windowHashes: cloneWindowHashes(cur.windowHashes) });
    }
  }
  return merged;
}

export function buildOverlayCompositeFilterGraph({ ovInputMap, fps, baseInputLabel = '0:v', totalFrames = 0 }) {
  if (!Array.isArray(ovInputMap) || ovInputMap.length === 0) {
    return [`[${baseInputLabel}]format=yuv420p[vfinal]`];
  }
  const filters = [];
  const globalBlurPx = Number(HUD_OPTICAL_TUNING.backdropBlurPx || 0);
  const padCloneSec = (2 / Math.max(1, Number(fps) || 24)).toFixed(6);

  const emitDualPassWindowFilters = ({ bgWin, baseIdx, glowIdx, ov, idx, outLabel }) => {
    const rawBlurPx = ov.backdropBlurPx ?? ov.tuning?.backdropBlurPx ?? globalBlurPx;
    const blurSigma = Math.max(0, (Number.isFinite(Number(rawBlurPx)) ? Number(rawBlurPx) : globalBlurPx) * 0.85);
    const baseOv = `bov${idx}`;

    let plateTarget = bgWin;
    if (blurSigma > 0.2) {
      const baseMskSrc = `bms${idx}`;
      const blurMask = `bmk${idx}`;
      const bgClean = `bgc${idx}`;
      const bgBlurSrc = `bgbs${idx}`;
      const bgBlurred = `bgb${idx}`;
      const blurAlpha = `ba${idx}`;
      const frosted = `frst${idx}`;
      filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${padCloneSec},split[${baseOv}][${baseMskSrc}]`);
      filters.push(`[${baseMskSrc}]format=yuva420p,alphaextract,lut=y='clip((val-22)*2.8,0,255)',gblur=sigma=1.5[${blurMask}]`);
      filters.push(`[${bgWin}]split[${bgClean}][${bgBlurSrc}]`);
      filters.push(`[${bgBlurSrc}]gblur=sigma=${blurSigma.toFixed(2)}:steps=2[${bgBlurred}]`);
      filters.push(`[${bgBlurred}][${blurMask}]alphamerge=eof_action=endall[${blurAlpha}]`);
      filters.push(`[${bgClean}][${blurAlpha}]overlay=0:0:eof_action=pass:format=yuv420[${frosted}]`);
      plateTarget = frosted;
    } else {
      filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${padCloneSec}[${baseOv}]`);
    }

    const plated = `plt${idx}`;
    const pltClean = `pltc${idx}`;
    const pltRgbSrc = `pltrs${idx}`;
    const plRgb = `plrgb${idx}`;
    const glRgb = `glrgb${idx}`;
    const glMskSrc = `glms${idx}`;
    const glG = `glg${idx}`;
    const glB = `glb${idx}`;
    const glR = `glr${idx}`;
    const glGB = `glgb${idx}`;
    const glMask = `glm${idx}`;
    const scrRgb = `scrrgb${idx}`;
    const scrYuv = `scryuv${idx}`;
    const scrAlpha = `scra${idx}`;

    filters.push(`[${plateTarget}][${baseOv}]overlay=0:0:eof_action=pass[${plated}]`);
    filters.push(`[${plated}]split[${pltClean}][${pltRgbSrc}]`);
    filters.push(`[${pltRgbSrc}]scale=in_color_matrix=bt709:in_range=tv:out_range=full,format=gbrp[${plRgb}]`);
    filters.push(`[${glowIdx}:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${padCloneSec},scale=in_color_matrix=bt709:in_range=tv:out_range=full,format=gbrp,split[${glRgb}][${glMskSrc}]`);
    filters.push(`[${glMskSrc}]extractplanes=g+b+r[${glG}][${glB}][${glR}]`);
    filters.push(`[${glG}][${glB}]blend=all_mode=lighten[${glGB}]`);
    filters.push(`[${glGB}][${glR}]blend=all_mode=lighten,lut=y='clip((val-2)*12,0,255)'[${glMask}]`);
    filters.push(`[${plRgb}][${glRgb}]blend=all_mode=screen:eof_action=pass:shortest=0[${scrRgb}]`);
    filters.push(`[${scrRgb}]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[${scrYuv}]`);
    filters.push(`[${scrYuv}][${glMask}]alphamerge=eof_action=endall[${scrAlpha}]`);
    filters.push(`[${pltClean}][${scrAlpha}]overlay=0:0:eof_action=pass:format=yuv420,format=yuv420p[${outLabel}]`);
  };

  // Fast O(1)-RAM chronological segmented concat path for sorted non-overlapping windows:
  // eliminates cascading multi-GB split->overlay FIFO buffering across late windows.
  const frameWins = ovInputMap
    .map((item) => {
      const startFrame = Math.max(0, Math.round(item.ov.start * fps));
      const rawEndFrame = Math.max(startFrame, Math.round(item.ov.end * fps));
      const endFrame = (Number.isInteger(totalFrames) && totalFrames > 0)
        ? Math.min(totalFrames, rawEndFrame)
        : rawEndFrame;
      return { ...item, startFrame, endFrame };
    })
    .filter(w => !(Number.isInteger(totalFrames) && totalFrames > 0 && w.startFrame >= totalFrames) && w.endFrame > w.startFrame);
  const canUseChronologicalConcat = frameWins.length > 0
    && frameWins.every((w, i) => w.endFrame > w.startFrame && (i === 0 || w.startFrame >= frameWins[i - 1].endFrame));

  if (canUseChronologicalConcat) {
    const segments = [];
    let prevEndFrame = 0;
    frameWins.forEach((w, idx) => {
      if (w.startFrame > prevEndFrame) {
        segments.push({ kind: 'gap', idx, startFrame: prevEndFrame, endFrame: w.startFrame });
      }
      segments.push({ kind: 'win', idx, ...w });
      prevEndFrame = w.endFrame;
    });
    if (!(Number.isInteger(totalFrames) && totalFrames > 0 && prevEndFrame >= totalFrames)) {
      segments.push({ kind: 'tail', startFrame: prevEndFrame });
    }

    const segSources = segments.length === 1
      ? [baseInputLabel]
      : segments.map((_, k) => `sp${k}`);
    if (segments.length > 1) {
      filters.push(`[${baseInputLabel}]split=${segments.length}${segSources.map(s => `[${s}]`).join('')}`);
    }

    const concatInputs = [];
    segments.forEach((seg, k) => {
      const src = segSources[k];
      if (seg.kind === 'gap') {
        const lbl = `gap${seg.idx}`;
        filters.push(`[${src}]trim=start_frame=${seg.startFrame}:end_frame=${seg.endFrame},setpts=PTS-STARTPTS[${lbl}]`);
        concatInputs.push(`[${lbl}]`);
      } else if (seg.kind === 'tail') {
        filters.push(`[${src}]trim=start_frame=${seg.startFrame},setpts=PTS-STARTPTS[tail]`);
        concatInputs.push('[tail]');
      } else {
        const { ov, baseIdx, glowIdx, idx, startFrame, endFrame } = seg;
        const bgWin = `bgw${idx}`;
        const winOut = `wout${idx}`;
        filters.push(`[${src}]trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS[${bgWin}]`);
        if (ov.dualPass && glowIdx !== null) {
          emitDualPassWindowFilters({ bgWin, baseIdx, glowIdx, ov, idx, outLabel: winOut });
        } else {
          const prepLabel = `ovp${idx}`;
          filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${padCloneSec}[${prepLabel}]`);
          filters.push(`[${bgWin}][${prepLabel}]overlay=0:0:eof_action=pass,format=yuv420p[${winOut}]`);
        }
        concatInputs.push(`[${winOut}]`);
      }
    });

    if (concatInputs.length === 1) {
      filters.push(`${concatInputs[0]}format=yuv420p[vfinal]`);
    } else {
      filters.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0,format=yuv420p[vfinal]`);
    }
    return filters;
  }

  // Fallback for direct callers passing overlapping windows without mergeOverlayWindows
  let prevLabel = baseInputLabel;
  ovInputMap.forEach(({ ov, baseIdx, glowIdx }, idx) => {
    const startStr = ov.start.toFixed(3);
    const endStr = ov.end.toFixed(3);
    const winCond = `between(t,${startStr},${endStr})`;
    const outLabel = idx === ovInputMap.length - 1 ? 'vout' : `vx${idx}`;

    if (ov.dualPass && glowIdx !== null) {
      const startFrames = Math.max(0, Math.round(ov.start * fps));
      const alignedStart = (startFrames / fps).toFixed(6);
      const alignedEnd = ov.end.toFixed(6);
      const alignedCond = `between(t,${alignedStart},${alignedEnd})`;

      const bgMain = `bgm${idx}`;
      const bgWinSrc = `bgws${idx}`;
      const bgWin = `bgw${idx}`;
      const winOut = `wout${idx}`;
      const winShifted = `wsh${idx}`;
      filters.push(`[${prevLabel}]split[${bgMain}][${bgWinSrc}]`);
      filters.push(`[${bgWinSrc}]trim=start=${alignedStart}:end=${alignedEnd},setpts=PTS-STARTPTS[${bgWin}]`);
      emitDualPassWindowFilters({ bgWin, baseIdx, glowIdx, ov, idx, outLabel: winOut });
      filters.push(`[${winOut}]setpts=PTS-STARTPTS+${alignedStart}/TB[${winShifted}]`);
      filters.push(`[${bgMain}][${winShifted}]overlay=0:0:eof_action=pass:enable='${alignedCond}'[${outLabel}]`);
    } else {
      const prepLabel = `ovp${idx}`;
      filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS+${startStr}/TB[${prepLabel}]`);
      filters.push(
        `[${prevLabel}][${prepLabel}]overlay=0:0:eof_action=pass:enable='${winCond}'[${outLabel}]`
      );
    }
    prevLabel = outLabel;
  });

  filters.push('[vout]format=yuv420p[vfinal]');
  return filters;
}

async function renderOverlayAlphaWindows({ projDir, plan, bins, gpuLockPath, baseVideoMp4 }) {
  if (!(plan.overlayPages || []).length) {
    return { renderedMovs: [], cacheHits: 0, renderedCount: 0 };
  }

  const pageFlags = (plan.overlayPages || []).map(p => {
    if (p.clipTag === 'img') return { ...p, dualPass: false };
    const abs = path.join(projDir, p.src);
    const html = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    const clearGlass = plan.width === 1920 && plan.height === 1080 && hasClearGlassMarker(html);
    return { ...p, dualPass: html.includes(HUD_DUAL_PASS_MARKER), clearGlass };
  });
  const dualPassByPageId = new Map(pageFlags.map(p => [p.id, p.dualPass]));
  const maxWinEnd = Number.isFinite(plan.totalDuration) && plan.totalDuration > 0 ? plan.totalDuration : Infinity;
  const windows = mergeOverlayWindows(plan.overlayRenderSpecs || [], { gapSec: 0.5, dualPassByPageId })
    .map(w => ({ ...w, start: Math.max(0, w.start), end: Math.min(maxWinEnd, w.end) }))
    .filter(w => w.end > w.start);
  if (!windows.length) {
    return { renderedMovs: [], cacheHits: 0, renderedCount: 0 };
  }

  const cacheAlphaDir = path.join(projDir, '.pipeline-cache', 'alpha');
  const stageRootDir = path.join(projDir, '.pipeline-cache', 'ui-stage');
  fs.mkdirSync(cacheAlphaDir, { recursive: true });

  const fontAbs = path.join(projDir, OPENFILM_BOLD_FONT_REL);
  const fontSha = fs.existsSync(fontAbs) ? 文件摘要(fontAbs).sha256 : 'no-font';
  const headHtml = plan.nativeState?.headHtml || '';
  const headDependencies = plan.nativeState?.headDependencies || [];
  const headDependencyKey = headDependencies.map(rel => {
    const src = path.resolve(projDir, rel);
    return fs.existsSync(src) && fs.statSync(src).isFile() ? 文件摘要(src).sha256 : null;
  });
  const renderedMovs = [];
  // 只有清透版的反射随底片改变。即使叠层文案相同，换底片也要重新取光。
  const baseSha = pageFlags.some(p => p.clearGlass) ? 文件摘要(baseVideoMp4).sha256 : null;
  let cacheHits = 0;
  let renderedCount = 0;

  for (const w of windows) {
    const winPages = w.pageIds.length > 0
      ? pageFlags.filter(p => w.pageIds.includes(p.id))
      : pageFlags;
    if (!winPages.length) continue;

    const winDualPass = winPages.some(p => p.dualPass);
    const useLight = winPages.some(p => p.clearGlass);
    const winBlurPx = w.backdropBlurPx !== null && Number.isFinite(w.backdropBlurPx)
      ? w.backdropBlurPx
      : useLight ? 6.5 : Number(HUD_OPTICAL_TUNING.backdropBlurPx || 0);
    const winPagesKey = winPages.map(p => {
      const perWinHashes = w.windowHashes?.[p.id];
      const effHash = Array.isArray(perWinHashes) && perWinHashes.length > 0
        ? SHA(perWinHashes.join('+'))
        : p.pageHash;
      return `${p.id}:${effHash}:${p.dualPass ? 'dp' : 'sp'}:${p.stageHtml || ''}`;
    }).join('|');

    const winKey = SHA(JSON.stringify({
      rev: OPTICAL_COMPOSITE_REV,
      ...(useLight ? { baseSha, lightVersion: LIGHT_VERSION } : {}),
      pagesKey: winPagesKey,
      fontSha,
      start: w.start,
      end: w.end,
      fps: plan.fps,
      width: plan.width,
      height: plan.height,
      dualPass: winDualPass,
      headHtml,
      headDependencyKey,
    })).slice(0, 20);
    const outMov = path.join(cacheAlphaDir, `hud_${winKey}.mov`);
    const glowMov = winDualPass ? path.join(cacheAlphaDir, `hud_${winKey}_glow.mp4`) : null;
    const isCached = () => (
      fs.existsSync(outMov) && fs.statSync(outMov).size > 0
      && (!glowMov || (fs.existsSync(glowMov) && fs.statSync(glowMov).size > 0))
    );

    if (isCached()) {
      cacheHits++;
      renderedMovs.push({
        ...w,
        movPath: outMov,
        glowMovPath: glowMov,
        dualPass: winDualPass,
        backdropBlurPx: winBlurPx,
        cached: true,
      });
      continue;
    }

    await withGpuSerialLock(gpuLockPath, `openfilm_alpha:${winKey}`, async () => {
      if (isCached()) {
        cacheHits++;
        renderedMovs.push({
          ...w,
          movPath: outMov,
          glowMovPath: glowMov,
          dualPass: winDualPass,
          backdropBlurPx: winBlurPx,
          cached: true,
        });
        return;
      }

      let light;
      const prepareStageDir = (targetDir, passMode) => {
        rmSafe(targetDir);
        fs.mkdirSync(path.join(targetDir, 'pages'), { recursive: true });
        if (useLight && !light) {
          light = sampleGlassWindow({
            video: baseVideoMp4, dir: targetDir, fps: plan.fps, start: w.start, end: w.end, bins,
          });
        }
        fs.mkdirSync(path.join(targetDir, 'fonts'), { recursive: true });
        if (fs.existsSync(fontAbs)) {
          fs.copyFileSync(fontAbs, path.join(targetDir, OPENFILM_BOLD_FONT_REL));
        }
        const vendorSrcDir = path.join(projDir, 'pages', 'vendor');
        if (fs.existsSync(vendorSrcDir)) {
          const vendorDstDir = path.join(targetDir, 'pages', 'vendor');
          fs.mkdirSync(vendorDstDir, { recursive: true });
          for (const vf of fs.readdirSync(vendorSrcDir)) {
            if (/\.(?:m?js)$/iu.test(vf)) {
              fs.copyFileSync(path.join(vendorSrcDir, vf), path.join(vendorDstDir, vf));
            }
          }
        }
        for (const p of winPages) {
          const srcAbs = path.join(projDir, p.src);
          const dstAbs = path.join(targetDir, p.src);
          fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
          if (p.dualPass && passMode) {
            const rawHtml = fs.readFileSync(srcAbs, 'utf8');
            const stamped = rawHtml.replace(/<html\b([^>]*)>/iu, `<html$1 data-pass="${passMode}">`);
            const page = p.clearGlass ? attachGlassLight(stamped, light, passMode, p.at) : stamped;
            fs.writeFileSync(dstAbs, page, 'utf8');
          } else {
            fs.copyFileSync(srcAbs, dstAbs);
          }
        }
        const dependencies = new Set([...headDependencies, ...winPages.flatMap(page => page.dependencies || [])]);
        for (const dependency of dependencies) {
          if (typeof dependency !== 'string') continue;
          const rel = path.relative(projDir, path.resolve(projDir, dependency));
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
          const src = path.join(projDir, rel);
          const dest = path.join(targetDir, rel);
          if (!fs.existsSync(src) || fs.existsSync(dest) || !fs.statSync(src).isFile()) continue;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
        }
        const assetsSrc = path.join(projDir, 'assets');
        if (fs.existsSync(assetsSrc)) {
          const stageAssets = path.join(targetDir, 'assets');
          fs.mkdirSync(stageAssets, { recursive: true });
          for (const f of fs.readdirSync(assetsSrc)) {
            if (/\.(png|jpe?g|webp|svg)$/iu.test(f)) {
              fs.copyFileSync(path.join(assetsSrc, f), path.join(stageAssets, f));
            }
          }
        }
      };

      const safeFps = Math.max(1, Number(plan.fps) || 24);
      const rangeStartSec = Math.max(0, Math.round(w.start * safeFps)) / safeFps;
      const rangeEndSec = Math.max(rangeStartSec + 1 / safeFps, Math.round(w.end * safeFps) / safeFps);
      const rangeArg = `${rangeStartSec.toFixed(6)}-${rangeEndSec.toFixed(6)}`;
      const runTag = Date.now().toString(36);
      const stageBaseDir = path.join(stageRootDir, `${winKey}_${runTag}_base`);
      const stageGlowDir = path.join(stageRootDir, `${winKey}_${runTag}_glow`);
      const tmpOutMov = path.join(cacheAlphaDir, `hud_${winKey}.tmp.${process.pid}.mov`);
      const tmpGlowMov = glowMov ? path.join(cacheAlphaDir, `hud_${winKey}_glow.tmp.${process.pid}.mp4`) : null;
      const stageTracks = pages => pages.map((p, index) => {
        const clip = p.stageHtml || `<iframe id="${p.id}" src="${p.src}" at="0.000"></iframe>`;
        return `<section id="layer_stage_${index + 1}">\n${clip}\n</section>`;
      }).join('\n');

      try {
        // Pass 1: Alpha glass plate & crisp typography (dual-pass pages stamped with data-pass="base")
        prepareStageDir(stageBaseDir, 'base');
        const baseStageHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${plan.width}, height=${plan.height}">${headHtml}</head>
<body>
${stageTracks(winPages)}
</body></html>
`;
        fs.writeFileSync(path.join(stageBaseDir, 'film.html'), baseStageHtml, 'utf8');
        await runOpenfilmFilmCli(
          bins,
          [
            'render', rangeArg,
            '--alpha', '--fps', String(plan.fps), '--workers', '1',
            '--out', tmpOutMov,
          ],
          { cwd: stageBaseDir, markDirs: [projDir] },
        );

        // Pass 2: Pure #000000 black-bg additive double-layer optical bloom + deterministic particles
        if (glowMov && tmpGlowMov) {
          prepareStageDir(stageGlowDir, 'glow');
          const glowPages = winPages.filter(p => p.dualPass);
          const glowStageHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${plan.width}, height=${plan.height}">${headHtml}<style>html,body{margin:0;padding:0;background:#000000;overflow:hidden;}iframe{mix-blend-mode:screen;}</style></head>
<body>
${stageTracks(glowPages)}
</body></html>
`;
          fs.writeFileSync(path.join(stageGlowDir, 'film.html'), glowStageHtml, 'utf8');
          await runOpenfilmFilmCli(
            bins,
            [
              'render', rangeArg,
              '--fps', String(plan.fps), '--workers', '1',
              '--out', tmpGlowMov,
            ],
            { cwd: stageGlowDir, markDirs: [projDir] },
          );
          fs.renameSync(tmpGlowMov, glowMov);
        }
        fs.renameSync(tmpOutMov, outMov);
      } finally {
        rmSafe(stageBaseDir);
        rmSafe(stageGlowDir);
        rmSafe(tmpOutMov);
        if (tmpGlowMov) rmSafe(tmpGlowMov);
      }
      renderedCount++;
      renderedMovs.push({
        ...w,
        movPath: outMov,
        glowMovPath: glowMov,
        dualPass: winDualPass,
        backdropBlurPx: winBlurPx,
        cached: false,
      });
    });
  }

  rmSafe(stageRootDir);
  return { renderedMovs, cacheHits, renderedCount };
}

async function buildConcatVideoBase({ projDir, plan, bins }) {
  const segDir = path.join(projDir, '.pipeline-cache', 'concat_segs');
  fs.mkdirSync(segDir, { recursive: true });
  const concatLines = [];
  const usedSegNames = new Set();
  const shotOutputs = [];

  for (let i = 0; i < plan.solvedShots.length; i++) {
    const s = plan.solvedShots[i];
    const videoDisabled = Boolean(s.nativeHidden || s.videoDisabled);
    const durationFrames = Number.isInteger(s.durationFrames) && s.durationFrames > 0
      ? s.durationFrames
      : Math.max(1, Math.round(s.duration * plan.fps));
    let lutSha = null;
    if (s.grade?.lut && typeof s.grade.lut === 'string') {
      const lutAbs = resolveLutFilePath(s.grade.lut, projDir);
      if (lutAbs && fs.existsSync(lutAbs)) lutSha = 文件摘要(lutAbs).sha256;
    }
    const segKey = SHA(JSON.stringify({
      sha: 文件摘要(s.absVideoPath).sha256,
      clipIn: s.clipIn,
      clipOut: s.clipOut,
      duration: s.duration,
      durationFrames,
      speed: s.speed,
      fps: plan.fps,
      width: plan.width,
      height: plan.height,
      fitMode: s.fitMode || null,
      reframe: s.reframe || null,
      grade: s.grade || null,
      lutSha,
      transform: s.transform || null,
      impact: s.impact || null,
      impactFramePlan: s.impactFramePlan || null,
      impactFlash: s.impactFramePlan?.flashAssetRel ? 文件摘要(path.join(projDir, s.impactFramePlan.flashAssetRel)).sha256 : null,
      nativeFade: s.nativeFade ?? null,
      nativeReverse: s.nativeReverse ? 'trimmed' : false,
      videoDisabled,
      fadeIn: s.fadeIn ?? null,
      fadeOut: s.fadeOut ?? null,
      colorNorm: 'bt709_tv_v4_pro_edit',
    })).slice(0, 16);
    const stampedName = `seg_${segKey}.mp4`;
    const stampedPath = path.join(segDir, stampedName);
    usedSegNames.add(stampedName);

    if (!fs.existsSync(stampedPath) || fs.statSync(stampedPath).size === 0) {
      const tmpStampedPath = path.join(segDir, `seg_${segKey}.tmp.${process.pid}.mp4`);
      const filterPlan = videoDisabled ? { vf: 'setsar=1,format=yuv420p' } : buildShotSegmentFilterPlan({
        shot: s,
        fps: plan.fps,
        width: plan.width,
        height: plan.height,
        durationFrames,
        projDir,
      });
      const safeTo = Number((s.clipOut + (Math.max(1, Number(s.speed || 1)) / plan.fps)).toFixed(6));
      const ffArgs = videoDisabled
        ? ['-y', '-hide_banner', '-f', 'lavfi', '-i', `color=c=black:s=${plan.width}x${plan.height}:r=${plan.fps}`]
        : [
        '-y', '-hide_banner',
        '-ss', Number(s.clipIn || 0).toFixed(6),
        '-to', safeTo.toFixed(6),
        '-i', s.absVideoPath,
      ];
      if (!videoDisabled && s.impactFramePlan?.flashAssetRel) ffArgs.push('-i', path.join(projDir, s.impactFramePlan.flashAssetRel));
      if (filterPlan.useFilterComplex) {
        ffArgs.push('-filter_complex', filterPlan.filterComplex, '-map', filterPlan.outLabel);
      } else {
        ffArgs.push('-vf', filterPlan.vf);
      }
      ffArgs.push(
        '-frames:v', String(durationFrames),
        '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
        '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
        '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
        '-an',
        tmpStampedPath,
      );
      try {
        await runExec(bins.ffmpeg, ffArgs, { env: bins.env });
        fs.renameSync(tmpStampedPath, stampedPath);
      } finally {
        if (fs.existsSync(tmpStampedPath)) fs.rmSync(tmpStampedPath, { force: true });
      }
    }
    shotOutputs.push({ shot: s, segName: stampedName, segPath: stampedPath, durationFrames });
  }

  // Group consecutive shots linked by `transitionIn` into cached xfade runs; plain cuts remain zero-reencode concat
  let idx = 0;
  while (idx < shotOutputs.length) {
    let runEnd = idx;
    while (runEnd + 1 < shotOutputs.length && shotOutputs[runEnd + 1].shot.transitionIn) {
      runEnd++;
    }
    if (runEnd === idx) {
      const normSlash = shotOutputs[idx].segPath.replace(/\\/g, '/').replace(/'/g, "'\\''");
      concatLines.push(`file '${normSlash}'`);
    } else {
      const runItems = shotOutputs.slice(idx, runEnd + 1);
      const runShots = runItems.map(it => it.shot);
      const runStartFrame = runShots[0].startFrame;
      const runEndFrame = runShots[runShots.length - 1].endFrame;
      const runTotalFrames = Math.max(1, runEndFrame - runStartFrame);
      const runKey = SHA(JSON.stringify({
        fps: plan.fps,
        runTotalFrames,
        items: runItems.map(it => ({
          segName: it.segName,
          startFrame: it.shot.startFrame,
          endFrame: it.shot.endFrame,
          transitionIn: it.shot.transitionIn || null,
        })),
      })).slice(0, 16);
      const xfName = `xfade_${runKey}.mp4`;
      const xfPath = path.join(segDir, xfName);
      usedSegNames.add(xfName);

      if (!fs.existsSync(xfPath) || fs.statSync(xfPath).size === 0) {
        const tmpXfPath = path.join(segDir, `xfade_${runKey}.tmp.${process.pid}.mp4`);
        const xfGraph = buildXfadeRunFilterGraph(runShots, { fps: plan.fps });
        const xfArgs = ['-y', '-hide_banner'];
        for (const it of runItems) {
          xfArgs.push('-i', it.segPath);
        }
      if ( xfGraph.length > 6000 ) {
        const xfScriptPath = path.join(segDir, `xfade_${runKey}.tmp.${process.pid}.ffscript`);
        fs.writeFileSync(xfScriptPath, xfGraph, 'utf8');
        const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
        xfArgs.push(
          fcFlag, xfScriptPath,
          '-map', '[vfinal]',
          '-frames:v', String(runTotalFrames),
          '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
          '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
          '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
          '-an',
          tmpXfPath,
        );
        try {
          await runExec(bins.ffmpeg, xfArgs, { env: bins.env });
          fs.renameSync(tmpXfPath, xfPath);
        } finally {
          rmSafe(xfScriptPath);
          if (fs.existsSync(tmpXfPath)) fs.rmSync(tmpXfPath, { force: true });
        }
      } else {
        xfArgs.push(
          '-filter_complex', xfGraph,
          '-map', '[vfinal]',
          '-frames:v', String(runTotalFrames),
          '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
          '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
          '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
          '-an',
          tmpXfPath,
        );
        try {
          await runExec(bins.ffmpeg, xfArgs, { env: bins.env });
          fs.renameSync(tmpXfPath, xfPath);
        } finally {
          if (fs.existsSync(tmpXfPath)) fs.rmSync(tmpXfPath, { force: true });
        }
      }
      }
      const normSlash = xfPath.replace(/\\/g, '/').replace(/'/g, "'\\''");
      concatLines.push(`file '${normSlash}'`);
    }
    idx = runEnd + 1;
  }

  for (const f of fs.readdirSync(segDir)) {
    if ((f.startsWith('seg_') || f.startsWith('xfade_')) && f.endsWith('.mp4') && !usedSegNames.has(f)) {
      fs.rmSync(path.join(segDir, f), { force: true });
    }
  }

  const listPath = path.join(segDir, 'concat_list.txt');
  fs.writeFileSync(listPath, concatLines.join('\n') + '\n', 'utf8');
  const baseMp4 = path.join(projDir, '.pipeline-cache', 'base_video_only.mp4');
  await runExec(bins.ffmpeg, [
    '-y', '-hide_banner',
    '-f', 'concat', '-safe', '0',
    '-i', listPath,
    '-c', 'copy',
    baseMp4,
  ], { env: bins.env });

  // V2 Cutaway B-Roll / 反应镜覆叠（覆盖 V1 画面，保留 V1 主轨音频与对话完全不断）
  const cutaways = Array.isArray(plan.solvedCutaways) ? plan.solvedCutaways : [];
  if (cutaways.length > 0) {
    const renderedCuts = [];
    for (const cw of cutaways) {
      if (!cw.absVideoPath || !fs.existsSync(cw.absVideoPath)) continue;
      let cwLutSha = null;
      if (cw.grade?.lut) {
        const lutAbs = resolveLutFilePath(cw.grade.lut, projDir);
        if (lutAbs && fs.existsSync(lutAbs)) cwLutSha = 文件摘要(lutAbs).sha256;
      }
      const cwKey = SHA(JSON.stringify({
        sha: 文件摘要(cw.absVideoPath).sha256,
        clipIn: cw.clipIn,
        clipOut: cw.clipOut,
        durationFrames: cw.durationFrames,
        speed: cw.speed,
        fps: plan.fps,
        width: plan.width,
        height: plan.height,
        fitMode: cw.fitMode || null,
        reframe: cw.reframe || null,
        grade: cw.grade || null,
        cwLutSha,
        transform: cw.transform || null,
        nativeFade: cw.nativeFade ?? null,
        nativeReverse: cw.nativeReverse ? 'trimmed' : false,
        fadeIn: cw.fadeIn ?? null,
        fadeOut: cw.fadeOut ?? null,
      })).slice(0, 16);
      const cwName = `cut_${cwKey}.mp4`;
      const cwSegPath = path.join(segDir, cwName);
      usedSegNames.add(cwName);
      if (!fs.existsSync(cwSegPath) || fs.statSync(cwSegPath).size === 0) {
        const tmpCw = path.join(segDir, `cut_${cwKey}.tmp.${process.pid}.mp4`);
        const cwPlan = buildShotSegmentFilterPlan({
          shot: cw,
          fps: plan.fps,
          width: plan.width,
          height: plan.height,
          durationFrames: cw.durationFrames,
          projDir,
        });
        const safeTo = Number((cw.clipOut + (Math.max(1, Number(cw.speed || 1)) / plan.fps)).toFixed(6));
        const cwArgs = [
          '-y', '-hide_banner',
          '-ss', Number(cw.clipIn || 0).toFixed(6),
          '-to', safeTo.toFixed(6),
          '-i', cw.absVideoPath,
          ...(cwPlan.useFilterComplex ? ['-filter_complex', cwPlan.filterComplex, '-map', cwPlan.outLabel] : ['-vf', cwPlan.vf]),
          '-frames:v', String(cw.durationFrames),
          '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
          '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
          '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
          '-an',
          tmpCw,
        ];
        try {
          await runExec(bins.ffmpeg, cwArgs, { env: bins.env });
          fs.renameSync(tmpCw, cwSegPath);
        } finally {
          if (fs.existsSync(tmpCw)) fs.rmSync(tmpCw, { force: true });
        }
      }
      renderedCuts.push({ cw, segPath: cwSegPath });
    }
    for (const f of fs.readdirSync(segDir)) {
      if (f.startsWith('cut_') && f.endsWith('.mp4') && !usedSegNames.has(f)) {
        fs.rmSync(path.join(segDir, f), { force: true });
      }
    }
    if (renderedCuts.length > 0) {
      const baseWithCuts = path.join(projDir, '.pipeline-cache', 'base_video_v2cuts.mp4');
      const tmpCutsOut = path.join(projDir, '.pipeline-cache', `base_video_v2cuts.tmp.${process.pid}.mp4`);
      const v2Args = ['-y', '-hide_banner', '-i', baseMp4];
      const fg = [];
      let prevLbl = '0:v';
      renderedCuts.forEach(({ cw, segPath }, idx) => {
        const inpIdx = idx + 1;
        v2Args.push('-i', segPath);
        const startSec = Number(cw.at || 0).toFixed(6);
        const endSec = Number(cw.endAt || (cw.at + cw.duration)).toFixed(6);
        const prepLbl = `cutp${idx}`;
        const outLbl = idx === renderedCuts.length - 1 ? 'v2out' : `v2m${idx}`;
        fg.push(`[${inpIdx}:v]setpts=PTS-STARTPTS+${startSec}/TB[${prepLbl}]`);
        fg.push(`[${prevLbl}][${prepLbl}]overlay=0:0:eof_action=pass:enable='between(t,${startSec},${endSec})'[${outLbl}]`);
        prevLbl = outLbl;
      });
      v2Args.push(
        '-filter_complex', fg.join(';'),
        '-map', '[v2out]',
        '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
        '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
        '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
        '-an',
        tmpCutsOut,
      );
      try {
        await runExec(bins.ffmpeg, v2Args, { env: bins.env });
        fs.renameSync(tmpCutsOut, baseWithCuts);
      } finally {
        if (fs.existsSync(tmpCutsOut)) fs.rmSync(tmpCutsOut, { force: true });
      }
      return baseWithCuts;
    }
  } else {
    for (const f of fs.readdirSync(segDir)) {
      if (f.startsWith('cut_') && f.endsWith('.mp4')) {
        fs.rmSync(path.join(segDir, f), { force: true });
      }
    }
  }
  return baseMp4;
}

function collectActiveAudioEvents(plan, bins) {
  const events = [...(plan.audioEvents || [])];
  const projectedIds = new Set(events.map(event => event.id));
  events.push(...(plan.nativeAudioEvents || []).filter(event => !projectedIds.has(event.id)));

  // Include non-muted shot embedded audio (with optional J/L-Cut audioLeadSec / audioTailSec and dissolve audio crossfade)
  for (let si = 0; si < plan.solvedShots.length; si++) {
    const s = plan.solvedShots[si];
    if (!s.muted && !s.nativeHidden && !s.videoDisabled && !s.nativeAudioManaged && s.absVideoPath) {
      const p = probeMedia(bins.ffprobe, s.absVideoPath, bins.env);
      if (p.hasAudio) {
        const prevShot = si > 0 ? plan.solvedShots[si - 1] : null;
        const nextShot = si + 1 < plan.solvedShots.length ? plan.solvedShots[si + 1] : null;
        const inDissolveOverlap = (s.transitionIn && prevShot && !prevShot.muted) ? Number(s.transitionIn.durationSec || 0) : 0;
        const outDissolveOverlap = (nextShot?.transitionIn && !nextShot.muted) ? Number(nextShot.transitionIn.durationSec || 0) : 0;
        const spd = Number(s.speed ?? 1) || 1;
        const rawLead = Math.max(0, Number(s.audioLeadSec ?? 0));
        const rawTail = Math.max(0, Number(s.audioTailSec ?? 0));
        const maxLeadSrc = Number(s.clipIn || 0) / spd;
        const actualLead = Math.min(rawLead, Number(s.at || 0), maxLeadSrc);
        const maxTailSrc = Math.max(0, (Number(p.duration || 0) - Number(s.clipOut || 0)) / spd);
        const maxTailTl = Math.max(0, Number(plan.totalDuration || 0) - Number(s.endAt ?? (s.at + s.duration)));
        const actualTail = Math.min(rawTail, maxTailSrc, maxTailTl);
        const evAt = Math.max(0, Number((s.at - actualLead).toFixed(6)));
        const evIn = Math.max(0, Number((s.clipIn - actualLead * spd).toFixed(6)));
        const evOut = Number((s.clipOut + actualTail * spd).toFixed(6));
        const impactHoldExtraSec = (s.impact && Number(s.impact.holdTotal) > 1)
          ? Number(((Number(s.impact.holdTotal) - 1) / plan.fps).toFixed(6))
          : 0;
        const decodedAudioDur = Math.max(0.05, ((Math.min(Number(p.duration || evOut), evOut) - evIn) / spd) + impactHoldExtraSec);
        const evDur = Number(Math.min(s.duration + actualLead + actualTail, decodedAudioDur).toFixed(6));
        const defFadeIn = actualLead > 0
          ? Math.min(0.06, actualLead * 0.5)
          : (inDissolveOverlap > 0 ? inDissolveOverlap : undefined);
        const defFadeOut = actualTail > 0
          ? Math.min(0.08, actualTail * 0.5)
          : (outDissolveOverlap > 0 ? outDissolveOverlap : undefined);
        const replaceNotchFilters = [];
        if (Array.isArray(s.replaceWindows) && s.replaceWindows.length > 0) {
          for (const rw of s.replaceWindows) {
            const ws = Math.max(0, Number(rw.start || 0) + actualLead);
            const we = Math.max(ws, Number(rw.end || 0) + actualLead);
            const notch = buildSmoothNotchFilter({
              start: ws,
              end: we,
              fadeOutMs: s.replaceFadeMs ?? 40,
              fadeInMs: s.replaceFadeMs ?? 40,
              floorVolume: s.replaceFloorVolume ?? 0,
            });
            if (notch) replaceNotchFilters.push(notch);
          }
        }
        // 若该未静音镜头启用了 impact 顿帧定格 (holdTotal > 1)，同步在打击时刻插入等长微环境延展推迟后半段同期声，消除后半镜 150-250ms 音画错位
        let impactSyncAf = '';
        if (impactHoldExtraSec > 0.005) {
          const impSplitSec = Math.max(0.02, Number(((Number(s.impact.atFrame || 0) / plan.fps) + actualLead).toFixed(6)));
          const holdMs = Math.max(1, Math.round(impactHoldExtraSec * 1000));
          if (impSplitSec < evDur - impactHoldExtraSec - 0.02) {
            impactSyncAf = `asplit=2[imp_pre_${si}][imp_post_${si}];[imp_pre_${si}]atrim=0:${impSplitSec.toFixed(6)},asetpts=PTS-STARTPTS,apad=pad_dur=${impactHoldExtraSec.toFixed(6)}[imp_a_${si}];[imp_post_${si}]atrim=start=${impSplitSec.toFixed(6)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.015,adelay=${holdMs}|${holdMs}[imp_b_${si}];[imp_a_${si}][imp_b_${si}]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,atrim=0:${evDur.toFixed(6)},asetpts=PTS-STARTPTS`;
          }
        }
        const combinedVideoAf = [impactSyncAf, s.audioAf, ...replaceNotchFilters].filter(Boolean).join(',');
        events.push({
          id: `vid_${s.id}`,
          section: 'video_embedded',
          srcRel: s.assetRel,
          absPath: s.absVideoPath,
          at: evAt,
          in: evIn,
          out: evOut,
          duration: evDur,
          speed: spd,
          volume: s.volume,
          ...(s.nativeFade ? { nativeFade: s.nativeFade } : {}),
          ...(s.nativeVolume ? { nativeVolume: s.nativeVolume } : {}),
          ...(s.nativeReverse ? { nativeReverse: true } : {}),
          ...(s.audioFadeIn !== undefined ? { fadeIn: s.audioFadeIn } : (defFadeIn !== undefined ? { fadeIn: defFadeIn } : {})),
          ...(s.audioFadeOut !== undefined ? { fadeOut: s.audioFadeOut } : (defFadeOut !== undefined ? { fadeOut: defFadeOut } : {})),
          ...(s.audioPreset ? { preset: s.audioPreset } : {}),
          ...(s.audioReverb ? { reverb: s.audioReverb } : {}),
          ...(s.audioPan !== undefined ? { pan: s.audioPan } : {}),
          ...(combinedVideoAf ? { af: combinedVideoAf } : {}),
          ...(s.duckTrigger !== undefined ? { duckTrigger: s.duckTrigger } : {}),
          ...(s.antiClick !== undefined ? { antiClick: s.antiClick } : {}),
          ...(s.antiClickMs !== undefined ? { antiClickMs: s.antiClickMs } : {}),
        });
      }
    }
  }

  return events.filter(ev => {
    const dur = ev.duration !== undefined ? Number(ev.duration) : (Number(ev.out ?? 0) - Number(ev.in ?? 0));
    return Number.isFinite(dur) && dur > 1e-6;
  });
}

async function buildMixedAudioMaster({ projDir, plan, bins, activeEvents }) {
  const outAudioWav = path.join(projDir, '.pipeline-cache', 'mixed_master.wav');
  if (!activeEvents.length) {
    await runExec(bins.ffmpeg, [
      '-y', '-hide_banner',
      '-f', 'lavfi', '-i', `anullsrc=channel_layout=stereo:sample_rate=48000`,
      '-t', plan.totalDuration.toFixed(6),
      '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
      outAudioWav,
    ], { env: bins.env });
    return { outAudioWav, loudness: { integratedLufs: null, truePeakDb: null } };
  }

  const args = ['-y', '-hide_banner'];
  args.push('-f', 'lavfi', '-t', plan.totalDuration.toFixed(6), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');

  for (let i = 0; i < activeEvents.length; i++) {
    const ev = activeEvents[i];
    args.push('-ss', Number(ev.in || 0).toFixed(6));
    if (ev.out > ev.in) args.push('-to', Number(ev.out).toFixed(6));
    args.push('-i', toProjRelSlash(projDir, ev.absPath));
  }

  const masterGraph = buildMasterAudioFilterGraph(activeEvents, {
    totalDuration: plan.totalDuration,
    audioMix: plan.audioMix || null,
    projDir,
  });
  const tmpAudioWav = `${outAudioWav}.tmp.${process.pid}.wav`;
  const leveledWav = `${outAudioWav}.lufs.${process.pid}.wav`;
  const audioGraphScript = path.join(projDir, '.pipeline-cache', `audio_mix.${process.pid}.ffscript`);
  fs.mkdirSync(path.dirname(audioGraphScript), { recursive: true });
  fs.writeFileSync(audioGraphScript, masterGraph + '\n', 'utf8');
  const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
  args.push(fcFlag, toProjRelSlash(projDir, audioGraphScript), '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', toProjRelSlash(projDir, tmpAudioWav));
  let loudness = null;
  let appliedMasterGainDb = 0;
  try {
    await runExec(bins.ffmpeg, args, { cwd: projDir, env: bins.env });
    loudness = await measureLoudnessAsync(bins.ffmpeg, tmpAudioWav, bins.env);
    const targetLufs = Number(plan.loudnessTargetLufs ?? -14);
    // Only apply whole-program -14 LUFS normalization when primary audio (VO/BGM/ambience/video) exists;
    // prevents sparse UI-SFX-only clips from getting slammed +18dB into the limiter.
    const hasPrimaryAudio = activeEvents.some(e => e.section !== 'track_sfx_ui');
    if (
      hasPrimaryAudio
      && loudness.integratedLufs !== null
      && Number.isFinite(loudness.integratedLufs)
      && loudness.integratedLufs > -50
    ) {
      const delta = targetLufs - loudness.integratedLufs;
      const peakHot = loudness.truePeakDb !== null && Number.isFinite(loudness.truePeakDb) && loudness.truePeakDb > -1.5;
      if (Math.abs(delta) > 0.3 || peakHot) {
        const clampedGain = Math.abs(delta) > 0.3 ? Math.max(-18, Math.min(18, delta)) : 0;
        appliedMasterGainDb = Number(clampedGain.toFixed(2));
        const gainPrefix = Math.abs(clampedGain) > 0.01 ? `volume=${clampedGain.toFixed(2)}dB,` : '';
        // 限幅阈值压至 0.75 (-2.5 dBTP) + 5ms attack，即使原片含高瞬态正增益也能稳守成片 AAC 192k 真峰 <= -1.0 dBTP
        await runExec(bins.ffmpeg, [
          '-y', '-hide_banner',
          '-i', tmpAudioWav,
          '-af', `${gainPrefix}aresample=192000,alimiter=limit=0.75:attack=5:release=50:level=disabled,aresample=48000`,
          '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
          leveledWav,
        ], { env: bins.env });
        fs.renameSync(leveledWav, tmpAudioWav);
        loudness = await measureLoudnessAsync(bins.ffmpeg, tmpAudioWav, bins.env);
      }
    }
    fs.renameSync(tmpAudioWav, outAudioWav);
  } finally {
    rmSafe(audioGraphScript);
    rmSafe(tmpAudioWav);
    rmSafe(leveledWav);
  }

  return { outAudioWav, loudness, appliedMasterGainDb };
}

function probeBinaryVersionLine(bin, args = ['-version'], env = process.env) {
  if (!bin) return null;
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', env, timeout: 4000, windowsHide: true });
    return (String(out || '').split(/\r?\n/u)[0] || '').trim() || null;
  } catch {
    return null;
  }
}

const AUDIO_STEM_SECTIONS = {
  dialogue: ['track_vo_main', 'track_vo_system', 'track_vo_cosmic', 'track_vo_danmaku', 'video_embedded'],
  sfx_amb: ['track_sfx', 'track_sfx_ui', 'track_ambience'],
  bgm: ['track_bgm'],
};

function audioStemPath(candidateDir, episodeId, role) {
  return path.join(candidateDir, 'stems', `${episodeId}_stem_${role}.wav`);
}

function collectAudioStemEvents(activeEvents) {
  return Object.fromEntries(Object.entries(AUDIO_STEM_SECTIONS)
    .map(([role, sections]) => [role, activeEvents.filter(ev => sections.includes(ev.section))]));
}

function expectedStemRoles(stemEvents) {
  return ['full_mix', ...Object.keys(stemEvents).filter(role => stemEvents[role].length)];
}

export function requiredAudioStemRoles(plan, bins) {
  return expectedStemRoles(collectAudioStemEvents(collectActiveAudioEvents(plan, bins)));
}

async function exportDeliverableAudioStems({ projDir, candidateDir, plan, activeEvents, stemEvents, outAudioWav, appliedMasterGainDb = 0, bins }) {
  const stemsDir = path.join(candidateDir, 'stems');
  fs.mkdirSync(stemsDir, { recursive: true });
  const exported = {};
  const fullMixStem = audioStemPath(candidateDir, plan.episodeId, 'full_mix');
  if (fs.existsSync(outAudioWav)) {
    fs.copyFileSync(outAudioWav, fullMixStem);
    exported.full_mix = toProjRelSlash(projDir, fullMixStem);
  }
  const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
  for (const [stemName, subset] of Object.entries(stemEvents)) {
    const stemWav = audioStemPath(candidateDir, plan.episodeId, stemName);
    if (!subset.length) {
      rmSafe(stemWav);
      continue;
    }
    const useDuckedBgmGraph = stemName === 'bgm'
      && Boolean(plan.audioMix?.duckBgm)
      && (activeEvents || []).length > subset.length
      && (activeEvents || []).some(isDuckTriggerEvent);
    const feedEvents = useDuckedBgmGraph ? (activeEvents || []) : subset;
    const stemScript = path.join(projDir, '.pipeline-cache', `stem_${stemName}.${process.pid}.ffscript`);
    const stemArgs = [
      '-y', '-hide_banner',
      '-f', 'lavfi', '-t', plan.totalDuration.toFixed(6), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    ];
    for (const ev of feedEvents) {
      stemArgs.push('-ss', Number(ev.in || 0).toFixed(6));
      if (ev.out > ev.in) stemArgs.push('-to', Number(ev.out).toFixed(6));
      stemArgs.push('-i', toProjRelSlash(projDir, ev.absPath));
    }
    const graph = buildMasterAudioFilterGraph(feedEvents, {
      totalDuration: plan.totalDuration,
      audioMix: plan.audioMix || null,
      projDir,
      outputTarget: useDuckedBgmGraph ? 'bgm_only' : 'master',
      postGainDb: appliedMasterGainDb,
    });
    fs.writeFileSync(stemScript, graph + '\n', 'utf8');
    stemArgs.push(fcFlag, toProjRelSlash(projDir, stemScript), '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', toProjRelSlash(projDir, stemWav));
    try {
      await runExec(bins.ffmpeg, stemArgs, { cwd: projDir, env: bins.env });
      exported[stemName] = toProjRelSlash(projDir, stemWav);
    } finally {
      rmSafe(stemScript);
    }
  }
  return exported;
}

function fingerprintArtifact(projDir, rel) {
  return { file: rel, sha256: 文件摘要(path.join(projDir, rel)).sha256 };
}

function artifactsMatch(projDir, artifacts) {
  return artifacts.every(({ file, sha256 }) => {
    try { return fingerprintArtifact(projDir, file).sha256 === sha256; }
    catch { return false; }
  });
}

function readReusableCandidate({ projDir, candidateDir, episodeId, stemEvents, receiptPath, batchKey, filmSha256, outputs, subtitles }) {
  let receipt;
  try { receipt = 读JSON(receiptPath); }
  catch { return null; }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const previousArgs = receipt.qualityGates?.masterEncodeArgs;
  if (previousArgs !== undefined && !isDeepStrictEqual(previousArgs, MASTER_ENCODE_ARGS)) return null;
  const look = receipt.qualityGates?.openfilmLook;
  if (receipt.batchKey !== batchKey || receipt.filmSha256 !== filmSha256 || receipt.status !== 'passed'
      || look?.status !== 'passed' || !receipt.stems?.full_mix) return null;
  for (const [role, file] of Object.entries(outputs)) {
    const artifact = receipt.outputs?.[role];
    if (artifact?.file !== toProjRelSlash(projDir, file) || look.outputs?.[role]?.status !== 'passed'
        || look.outputs[role].sha256 !== artifact.sha256) return null;
  }
  if (!isDeepStrictEqual(receipt.subtitles, subtitles)) return null;
  const expectedRoles = expectedStemRoles(stemEvents);
  if (Object.keys(receipt.stems).length !== expectedRoles.length || expectedRoles.some(role =>
    receipt.stems[role]?.file !== toProjRelSlash(projDir, audioStemPath(candidateDir, episodeId, role))
  )) return null;
  if (!artifactsMatch(projDir, [
    ...Object.keys(outputs).map(role => receipt.outputs[role]), ...Object.values(subtitles), ...Object.values(receipt.stems),
  ])) return null;
  return receipt;
}

function writeRenderProvenanceManifest({
  projDir,timeline,
  batchKey,
  tier,
  plan,
  curTimelineSha,
  curMediaDigest,
  bins,
  loudness,
  cleanMasterPath,
  subReleasePath,
  outputs,
  stemFiles,
  attachments,
  renderEffects,
  approval, policySha256,
  provenanceDir,
  qualityGates,
  editorialHandoff,
  finalReview,
}) {
  const provenance = {
    schemaVersion: 3,
    batchKey,
    renderedAt: new Date().toISOString(),
    episodeId: plan.episodeId,
    tier,
    ...(qualityGates ? { qualityGates } : {}),
    ...(editorialHandoff ? { editorialHandoff } : {}),
    ...(finalReview ? { finalReview } : {}),
    ...(approval ? { approvedCut: approval.cut, approvedAt: approval.handoff.approvedAt } : {}),
    policySha256,
    tools: {
      openfilmPkgSpec: bins.openfilmPkgSpec || DEFAULT_OPENFILM_PKG_SPEC,
      ffmpegPath: bins.ffmpeg,
      ffmpegVersion: probeBinaryVersionLine(bins.ffmpeg, ['-version'], bins.env),
      ffprobePath: bins.ffprobe,
      topazConfigured: Boolean(bins.topazFfmpeg),
      topazVersion: bins.topazFfmpeg ? probeBinaryVersionLine(bins.topazFfmpeg, ['-version'], bins.env) : null,
    },
    timeline: {
      timelineSha256: curTimelineSha,
      mediaDigest: curMediaDigest,
      filmSha256: plan.nativeState?.filmSha256 ?? null,
      dependencyHash: plan.nativeState?.dependencySha256 ?? null,
      width: plan.width,
      height: plan.height,
      fps: plan.fps,
      totalFrames: plan.totalFrames,
      totalDurationSec: Number(Number(plan.totalDuration || 0).toFixed(3)),
      colorSpace: 'bt709',
    },
    fingerprints: {
      ...renderEffects,
      ...sourceEvidence(plan,timeline,editorialHandoff),
    },
    outputs: {
      cleanMaster: outputs?.cleanMaster ?? {
        file: toProjRelSlash(projDir, cleanMasterPath),
        sha256: fs.existsSync(cleanMasterPath) ? 文件摘要(cleanMasterPath).sha256 : null,
      },
      subMaster: outputs?.subMaster ?? {
        file: toProjRelSlash(projDir, subReleasePath),
        sha256: fs.existsSync(subReleasePath) ? 文件摘要(subReleasePath).sha256 : null,
      },
      stems: stemFiles || {},
      ...attachments,
      loudness,
    },
  };
  if (tier === 'master' && qualityGates) provenance.delivery = deliveryList(provenance.outputs);
  const provPath = path.join(provenanceDir, 'render_provenance.json');
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2) + '\n', 'utf8');
  return provPath;
}

// 首次明确确认才登记实际剪辑。预检查不落笔，升档后复核，候选晋级仍须逐项验终审。
export function verifyWorkbenchApproval(projDir, {
  timelineSha256, confirmed = false, hasFinalReview = false, checkOnly = false, mediaDigest, reviewedCut,
} = {}) {
  const handoffPath = path.join(projDir, WORKBENCH_HANDOFF_REL);
  let handoff = null;
  try { handoff = 读JSON(handoffPath); } catch { /* 未送审或损坏 */ }
  const reject = (error, changes = []) => ({ ok: false, handoff, error, changes });
  if (!handoff?.submittedCut || !timelineSha256 || handoff.timelineSha256 !== timelineSha256) {
    return reject(handoff
      ? 'timeline.json 在上次送审台后发生变更或缺少有效剪辑凭据，请重跑「后期 送审台」。'
      : '尚未将本工程提交至 OpenFilm 工作台，请先运行「后期 送审台」，预览满意再加 --工作台已确认。');
  }
  let cut;
  try { cut = workbenchCut(projDir, { mediaDigest }); }
  catch (e) { return reject('无法核实工作台有效剪辑，请重新送审台。' + e.message); }
  const changed = base => Object.keys(cut).filter(k => base?.[k] !== cut[k]);
  if (!cut.素材 || cut.素材 !== handoff.submittedCut.素材) {
    return reject('输入素材或声画配置变化，请重新送审台。', ['素材']);
  }
  if (reviewedCut && changed(reviewedCut).length) {
    const changes = changed(reviewedCut);
    return reject('升档期间有效剪辑发生变化，请先复看 ' + changes.join('、') + ' 再确认。', changes);
  }
  const changes = changed(handoff.approvedCut ?? handoff.submittedCut);
  const same = handoff.approvedTimelineSha256 === timelineSha256 && handoff.approvedCut && !changes.length;
  if (hasFinalReview && same) return { ok: true, handoff, cut, promoted: true };
  if (confirmed !== true) {
    return reject((changes.length ? '工作台变动 ' + changes.join('、') + '。' : '') +
      '当前剪辑尚未获主创确认满意，复看后显式加 --工作台已确认。', changes);
  }
  if (!checkOnly && !same) {
    handoff = { ...handoff, approvedTimelineSha256: timelineSha256, approvedCut: cut, approvedAt: new Date().toISOString() };
    fs.writeFileSync(handoffPath, JSON.stringify(handoff, null, 2) + '\n', 'utf8');
  }
  return { ok: true, handoff, cut, changes, promoted: false };
}

/**
 * Render final 1080p clean master & mobile hard-subbed release from compiled `timeline.json`.
 */
export async function 渲染时间线(ctx, req = {}) {
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  return withOpenFilmWriteLock(projDir, 'render', async () => {
    recoverProjectBatches(projDir);
    return renderUnderLock(ctx, projDir, req);
  });
}

function recoverProjectBatches(projDir) {
  recoverRenderBatch(path.join(projDir, 'exports'));
  recoverRenderBatch(path.join(projDir, 'exports', 'preview'));
}

async function renderUnderLock(ctx, projDir, req) {
  const bins = resolveMediaBinaries(req._bins);
  const timelinePath = path.join(projDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);

  const tier = req.档位 === 'master' && !req.跳过验收 && !req.跳过体检 ? 'master' : 'preview';
  const mediaTier = req.档位 === 'master' ? 'master' : 'preview';
  const downgradedReasons = req.档位 === 'master' && tier !== 'master'
    ? [req.跳过验收 ? '--跳过验收' : null, req.跳过体检 ? '--跳过体检' : null].filter(Boolean)
    : [];
  const tierDowngradeNotice = downgradedReasons.length > 0
    ? `已因 ${downgradedReasons.join(' / ')} 将出片档位由 master 降级为 preview（仅导出至 exports/preview/，不替代正式母版；素材标准化仍按 master 执行）。`
    : null;
  if (tierDowngradeNotice) console.warn(`[OpenFilm 渲染] ${tierDowngradeNotice}`);
  const compiledPlanPath = path.join(projDir, '.pipeline-cache', 'compiled_plan.json');
  const manifestPath = path.join(projDir, '.pipeline-cache', 'manifest.json');
  const curTimelineSha = 文件摘要(timelinePath).sha256;
  const curTimelineObj = 读JSON(timelinePath);
  let reviewedCut = req._reviewedCut;
  if (tier === 'master' && !reviewedCut) {
    const hasFinalReview = fs.existsSync(path.join(projDir, 'final_review.json'));
    const wbGate = verifyWorkbenchApproval(projDir, {
      timelineSha256: curTimelineSha,
      confirmed: Boolean(req.工作台已确认),
      hasFinalReview, checkOnly: true,
    });
    reviewedCut = wbGate.cut;
    if (!wbGate.ok) {
      return {
        状态: 'blocked',
        项目编号: ctx.id,
        工程目录: projDir,
        档位: tier,
        工作台门禁: 'awaiting_workbench_approval',
        错误: [wbGate.error],
      };
    }
  }
  const preCompiled = req._preCompiled && req._preCompiled._timelineSha256 === curTimelineSha ? req._preCompiled : null;
  const curMediaDigest = preCompiled?._mediaDigest ?? computeTimelineMediaDigest(projDir, curTimelineObj, ctx?.dir);

  // Auto-run standardize & compile if timeline or referenced media files changed, or tier upgraded to master
  let autoCompRes = null;
  if (!preCompiled || (tier === 'master' && preCompiled._tier !== 'master')) {
    const existingPlan = fs.existsSync(compiledPlanPath) ? 读JSON(compiledPlanPath) : null;
    const existingManifest = fs.existsSync(manifestPath) ? 读JSON(manifestPath) : null;
    const knownMediaDigest = existingPlan?.mediaDigest ?? existingManifest?.lastMediaDigest ?? null;
    const mediaChanged = knownMediaDigest === null || knownMediaDigest !== curMediaDigest;
    const needStandardize = !req._preStandardized && (
      !existingManifest
      || existingManifest.lastTimelineSha256 !== curTimelineSha
      || mediaChanged
      || (Object.hasOwn(existingManifest, 'lastMediaDigest') && existingManifest.lastMediaDigest !== curMediaDigest)
      || (mediaTier === 'master' && existingManifest.lastTier !== 'master')
      || Boolean(req.强制超分 || req.强制超分镜头)
    );
    if (needStandardize) {
      await 标准化媒体(ctx, { ...req, 工程: projDir, 档位: mediaTier });
    }
    if (needStandardize || !existingPlan?.nativeClipBaseline || existingPlan.timelineSha256 !== curTimelineSha || mediaChanged
      || (tier === 'master' && (existingPlan.schemaVersion === '1.0' || existingPlan.compileTier !== 'master'))) {
      autoCompRes = await 编译时间线(ctx, { ...req, 工程: projDir, 档位: tier });
    }
  }
  const freshComp = autoCompRes ?? preCompiled;
  const cachedPlan = 读JSON(compiledPlanPath);
  const plan = applyOpenFilmRuntimeEdits({ projDir, plan: cachedPlan, bins, tier });
  const gpuLockPath = getDefaultGpuLockPath();
  const formal = tier === 'master';
  const windows = collectOpenFilmQualityWindows(plan, curTimelineObj, projDir);
  const renderEffects = snapshotRenderEffects(projDir, plan);
  const exportsDir = path.join(projDir, 'exports');
  const outputDir = formal ? exportsDir : path.join(exportsDir, 'preview');
  const sourceSubtitles = Object.fromEntries(Object.entries({ ass: plan.assRel, vtt: plan.vttRel })
    .filter(([key, rel]) => formal || key === 'ass' || (rel && fs.existsSync(path.join(projDir, rel))))
    .map(([key, rel]) => [key, fingerprintArtifact(projDir, rel)]));
  let approval;
  if (formal) {
    approval = verifyWorkbenchApproval(projDir, { timelineSha256: curTimelineSha, mediaDigest: curMediaDigest,
      confirmed: req.工作台已确认 === true, hasFinalReview: fs.existsSync(path.join(projDir, 'final_review.json')), reviewedCut });
    if (!approval.ok) return { 状态: 'blocked', 项目编号: ctx.id, 工程目录: projDir, 档位: tier,
      工作台门禁: 'awaiting_workbench_approval', 变动: approval.changes, 错误: [approval.error] };
  }
  const batchKey = SHA(JSON.stringify({
    rev: 5, tier, timeline: curTimelineSha, source: curMediaDigest, native: plan.nativeState.hash,
    subtitles: Object.values(sourceSubtitles).map(subtitle => subtitle.sha256), windows, renderEffects,
  })).slice(0, 24);
  const reviewDir = path.join(projDir, 'render_reviews', batchKey);
  const candidateDir = path.join(reviewDir, 'candidate');
  const qualityGates = formal ? { openfilmLook: { windows, outputs: {} } } : null;
  let editorialHandoff;
  let silenceExemptions;
  let finalReview;
  let technicalReceipt;
  if (formal) {
    const canReuseCompileQc = Boolean(
      freshComp?._qcReport?.状态 === 'passed'
      && freshComp._tier === 'master'
      && freshComp._timelineSha256 === curTimelineSha
      && freshComp._filmSha256
      && plan.nativeState?.filmSha256 === freshComp._filmSha256,
    );
    const masterQc = canReuseCompileQc
      ? freshComp._qcReport
      : auditOpenFilmProjectDir(projDir, { tier, ctx, bins, effectivePlan: plan });
    if (masterQc.状态 !== 'passed') {
      throw new Error('母版交付合规体检未通过：' + masterQc.错误.join('；'));
    }
    editorialHandoff = masterQc.剪辑交接;
    silenceExemptions = masterQc.静音豁免区间;
    const preflight = await runOpenFilmLookGate({
      projDir, bins, fps: plan.fps, windows, evidenceDir: path.join(reviewDir, 'preflight'), gpuLockPath,
      nativeStateSha256: plan.nativeState.hash,
    });
    qualityGates.openfilmLook.preflight = preflight;
    if (preflight.status !== 'passed') {
      return { 状态: 'blocked', 项目编号: ctx.id, 档位: tier, 证据目录: reviewDir, 错误: preflight.errors };
    }
  }

  fs.mkdirSync(candidateDir, { recursive: true });
  const isVerticalOut = Number(plan.height) > Number(plan.width);
  const aspectTag = isVerticalOut ? '9x16竖屏_1080p' : '1080p';
  const cleanMasterPath = path.join(candidateDir, `${plan.episodeId}_${aspectTag}_纯净母版.mp4`);
  const subReleasePath = path.join(candidateDir, `${plan.episodeId}_${aspectTag}_手机大字字幕版.mp4`);
  const receiptPath = path.join(reviewDir, 'technical.json');
  const candidateSubtitles = Object.fromEntries(Object.entries(sourceSubtitles).map(([key, subtitle]) => {
    const staged = path.join(candidateDir, path.basename(subtitle.file));
    return [key, { ...subtitle, file: toProjRelSlash(projDir, staged) }];
  }));
  const activeEvents = collectActiveAudioEvents(plan, bins);
  const exportStems = formal || curTimelineObj?.exportStems === true;
  const stemEvents = exportStems ? collectAudioStemEvents(activeEvents) : null;
  const reusable = formal ? readReusableCandidate({
    projDir, candidateDir, episodeId: plan.episodeId, stemEvents, receiptPath, batchKey, filmSha256: plan.nativeState.filmSha256,
    outputs: { cleanMaster: cleanMasterPath, subMaster: subReleasePath }, subtitles: candidateSubtitles,
  }) : null;
  if (formal && (!reusable || reusable.qualityGates.masterEncodeArgs !== undefined)) {
    qualityGates.masterEncodeArgs = reusable?.qualityGates.masterEncodeArgs ?? MASTER_ENCODE_ARGS;
  }
  const overlayStats = { 窗口数: 0, 命中缓存: 0, 本次渲染: 0 };
  let loudness = reusable?.qualityGates.openfilmLook.outputs.cleanMaster.measured;
  let candidateStems = reusable?.stems;
  if (!reusable) {
    const baseVideoMp4 = await buildConcatVideoBase({ projDir, plan, bins });
    const overlayRes = await renderOverlayAlphaWindows({ projDir, plan, bins, gpuLockPath, baseVideoMp4 });
    overlayStats.窗口数 = overlayRes.renderedMovs.length;
    overlayStats.命中缓存 = overlayRes.cacheHits;
    overlayStats.本次渲染 = overlayRes.renderedCount;
    const audio = await buildMixedAudioMaster({ projDir, plan, bins, activeEvents });
    const { outAudioWav, appliedMasterGainDb } = audio;
    loudness = audio.loudness;
    const tmpCleanMasterPath = cleanMasterPath + '.' + process.pid + '.tmp.mp4';
    const tmpSubReleasePath = subReleasePath + '.' + process.pid + '.tmp.mp4';
    const overlayGraphScript = path.join(projDir, '.pipeline-cache', `overlay_comp.${process.pid}.ffscript`);

    // 3. Composite overlays (real frosted-glass blur + alpha plate + RGB screen glow) + audio into CRF 15 clean master
    const compArgs = ['-y', '-hide_banner', '-i', toProjRelSlash(projDir, baseVideoMp4)];
    const ovInputMap = [];
    let nextInputIdx = 1;
    for (const ov of overlayRes.renderedMovs) {
      const baseIdx = nextInputIdx++;
      compArgs.push('-i', toProjRelSlash(projDir, ov.movPath));
      let glowIdx = null;
      if (ov.glowMovPath && fs.existsSync(ov.glowMovPath)) {
        glowIdx = nextInputIdx++;
        compArgs.push('-i', toProjRelSlash(projDir, ov.glowMovPath));
      }
      ovInputMap.push({ ov, baseIdx, glowIdx });
    }
    compArgs.push('-i', toProjRelSlash(projDir, outAudioWav));

    // 3. Single-pass dual-output composite: simultaneously encode CRF 15 clean master & hard-subbed mobile release
    // from uncompressed frames (eliminates 2nd-generation H.264 re-encoding loss & speeds up export).
    const audioInputIdx = nextInputIdx;
    const hasFont = fs.existsSync(path.join(projDir, OPENFILM_BOLD_FONT_REL));
    const escapedAssRel = escapeFfmpegFilterPath(plan.assRel);
    const subAssFilter = hasFont ? `ass=filename=${escapedAssRel}:fontsdir=fonts` : `ass=filename=${escapedAssRel}`;
    let dualFilters;
    if (ovInputMap.length === 0) {
      dualFilters = [
        '[0:v]format=yuv420p,split=2[vclean][vsub_in]',
        `[vsub_in]${subAssFilter},format=yuv420p[vsub]`,
      ];
    } else {
      const filters = buildOverlayCompositeFilterGraph({ ovInputMap, fps: plan.fps, totalFrames: plan.totalFrames });
      filters.push('[vfinal]split=2[vclean][vsub_in]');
      filters.push(`[vsub_in]${subAssFilter},format=yuv420p[vsub]`);
      dualFilters = filters;
    }

    fs.writeFileSync(overlayGraphScript, dualFilters.join(';\n') + '\n', 'utf8');
    const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
    compArgs.push(
      fcFlag, toProjRelSlash(projDir, overlayGraphScript),
      '-map', '[vclean]', '-map', `${audioInputIdx}:a:0`,
      ...MASTER_ENCODE_ARGS,
      toProjRelSlash(projDir, tmpCleanMasterPath),
      '-map', '[vsub]', '-map', `${audioInputIdx}:a:0`,
      ...MASTER_ENCODE_ARGS,
      toProjRelSlash(projDir, tmpSubReleasePath),
    );
    try {
      await runExec(bins.ffmpeg, compArgs, { cwd: projDir, env: bins.env });
      fs.renameSync(tmpCleanMasterPath, cleanMasterPath);
      fs.renameSync(tmpSubReleasePath, subReleasePath);
    } finally {
      rmSafe(overlayGraphScript);
      rmSafe(tmpCleanMasterPath);
      rmSafe(tmpSubReleasePath);
    }

    for (const [key, subtitle] of Object.entries(sourceSubtitles)) {
      fs.copyFileSync(path.join(projDir, subtitle.file), path.join(projDir, candidateSubtitles[key].file));
    }
    const stems = exportStems
      ? await exportDeliverableAudioStems({ projDir, candidateDir, plan, activeEvents, stemEvents, outAudioWav, appliedMasterGainDb, bins })
      : {};
    candidateStems = Object.fromEntries(Object.entries(stems).map(([key, rel]) => [key, fingerprintArtifact(projDir, rel)]));
  }

  const masterProbe = probeMedia(bins.ffprobe, cleanMasterPath, bins.env);
  const subProbe = probeMedia(bins.ffprobe, subReleasePath, bins.env);

  if (
    masterProbe.videoStartTime > 0.5
    || (plan.totalDuration > 2 && masterProbe.videoDuration > 0 && masterProbe.videoDuration < plan.totalDuration - 1.5)
  ) {
    throw new Error(
      `纯净母版视频流时间轴异常（疑为中段色彩/参数跳变触发 FFmpeg 滤镜重配丢帧）：videoStartTime=${masterProbe.videoStartTime.toFixed(3)}s, videoDuration=${masterProbe.videoDuration.toFixed(3)}s, 预期总长=${plan.totalDuration.toFixed(3)}s`
    );
  }
  if (
    subProbe.videoStartTime > 0.5
    || (plan.totalDuration > 2 && subProbe.videoDuration > 0 && subProbe.videoDuration < plan.totalDuration - 1.5)
  ) {
    throw new Error(
      `手机大字字幕版视频流时间轴异常（疑为 ASS 字幕滤镜烧录断流）：videoStartTime=${subProbe.videoStartTime.toFixed(3)}s, videoDuration=${subProbe.videoDuration.toFixed(3)}s, 预期总长=${plan.totalDuration.toFixed(3)}s`
    );
  }

  const candidateOutputs = fingerprintRenderOutputs(projDir, cleanMasterPath, subReleasePath);
  const stagedStems = Object.fromEntries(Object.entries(candidateStems).map(([key, artifact]) => [key, artifact.file]));
  if (reusable && !isDeepStrictEqual(candidateOutputs, reusable.outputs)) {
    return { 状态: 'blocked', 项目编号: ctx.id, 档位: tier, 证据目录: reviewDir, 错误: ['复用期间候选母版发生变更，请重新验收。'] };
  }
  let mp4Loudness = loudness;
  if (formal) {
    const qualityErrors = [];
    for (const [role, file, probe] of [
      ['cleanMaster', cleanMasterPath, masterProbe],
      ['subMaster', subReleasePath, subProbe],
    ]) {
      const look = await runOpenFilmLookGate({
        projDir, bins, fps: plan.fps, windows, media: file, evidenceDir: path.join(reviewDir, role),
        totalFrames: probe.videoFrames,
        version: qualityGates.openfilmLook.preflight.version, gpuLockPath, nativeStateSha256: plan.nativeState.hash,
      });
      let measured;
      let meterError;
      try {
        measured = await measureLoudnessAsync(bins.ffmpeg, file, bins.env);
      } catch (error) {
        meterError = error.message;
      }
      const silence = auditMasterDigitalSilence(bins, file, silenceExemptions, probe);
      const errors = [...look.errors, ...silence.errors, meterError ?? checkMasterLoudness(measured)].filter(Boolean);
      if (probe.videoFrames !== plan.totalFrames || probe.fps !== plan.fps
          || probe.width !== plan.width || probe.height !== plan.height || !probe.hasAudio
          || Math.abs(probe.videoStartTime) > 0.5 / plan.fps) {
        errors.push('母版帧数、帧率、尺寸、音轨或画面起点与编译计划不符。');
      }
      const result = { ...look, status: errors.length ? 'blocked' : 'passed', errors, measured, sha256: candidateOutputs[role].sha256 };
      result.digitalSilence = silence.status;
      if (silence.warnings.length) result.warnings = [...(look.warnings ?? []), ...silence.warnings];
      if (role === 'cleanMaster') mp4Loudness = measured;
      qualityGates.openfilmLook.outputs[role] = result;
      qualityErrors.push(...errors.map(message => role + '：' + message));
    }
    qualityGates.openfilmLook.status = qualityErrors.length ? 'blocked' : 'passed';
    technicalReceipt = {
      batchKey, status: qualityGates.openfilmLook.status, outputs: candidateOutputs, qualityGates, editorialHandoff,
      filmSha256: plan.nativeState.filmSha256, subtitles: candidateSubtitles, stems: candidateStems,
    };
    fs.writeFileSync(receiptPath, JSON.stringify(technicalReceipt, null, 2) + '\n', 'utf8');
    if (qualityErrors.length) {
      return { 状态: 'blocked', 项目编号: ctx.id, 工程目录: projDir, 档位: tier, 证据目录: reviewDir, 错误: qualityErrors, 待审母版: candidateOutputs };
    }
    const reviewInput = {batchKey,totalFrames:plan.totalFrames,stems:candidateStems,handoff:editorialHandoff,outputs:candidateOutputs};
    const packets=reviewPackets(reviewInput);
    for (const [key,body] of Object.entries(packets)) {
      fs.writeFileSync(path.join(reviewDir,'review_'+key+'.json'),JSON.stringify(body,null,2)+'\n','utf8');
    }
    const evidence = auditOpenFilmReleaseEvidence({ projDir, ...reviewInput });
    if (evidence.errors.length) {
      return {
        状态: evidence.status === 'pending' ? 'pending_review' : 'blocked', 项目编号: ctx.id, 工程目录: projDir,
        档位: tier, 证据目录: reviewDir, 期望终审回执路径: path.join(projDir, 'final_review.json'),
        首看材料:path.join(reviewDir,'review_first.json'), 对稿底单:path.join(reviewDir,'review_compare.json'),
        待审母版: candidateOutputs, 待审分轨: stagedStems, 错误: evidence.errors,
      };
    }
    finalReview = evidence.review;
    const reviewBytes = fs.readFileSync(path.join(projDir, 'final_review.json'));
    const rootSha256 = SHA(reviewBytes);
    if (rootSha256 !== finalReview.receiptSha256) throw new Error('签发期间终审回执有变动，请重新验收。');
    const parsedRootReview = JSON.parse(reviewBytes.toString('utf8').replace(/^\uFEFF/u, ''));
    const archivedReviewBytes = Buffer.from(JSON.stringify({ ...parsedRootReview, rootSha256 }, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(candidateDir, 'final_review.json'), archivedReviewBytes);
    finalReview = { ...finalReview, rootSha256, receiptSha256: SHA(archivedReviewBytes) };
  } else if (masterProbe.hasAudio) {
    try {
      const measuredMp4 = await measureLoudnessAsync(bins.ffmpeg, cleanMasterPath, bins.env);
      if (measuredMp4?.integratedLufs !== null) mp4Loudness = measuredMp4;
    } catch { /* fallback to wav loudness */ }
  }

  const stemRelPaths = Object.fromEntries(Object.entries(stagedStems).map(([id, rel]) => [
    id, path.relative(candidateDir, path.join(projDir, rel)),
  ]));
  const stemFiles = Object.fromEntries(Object.entries(stemRelPaths).map(([id, rel]) => [id, toProjRelSlash(projDir, path.join(outputDir, rel))]));
  const publishedClean = path.join(outputDir, path.basename(cleanMasterPath));
  const publishedSub = path.join(outputDir, path.basename(subReleasePath));
  const releasedArtifact = artifact => ({ ...artifact, file: toProjRelSlash(projDir,
    path.join(outputDir, path.relative(candidateDir, path.join(projDir, artifact.file)))) });
  const releasedArtifacts = artifacts => Object.fromEntries(Object.entries(artifacts)
    .map(([key, artifact]) => [key, releasedArtifact(artifact)]));
  const publishedOutputs = releasedArtifacts(candidateOutputs);
  const attachments = {
    subtitles: releasedArtifacts(candidateSubtitles), stemFingerprints: releasedArtifacts(candidateStems),
  };
  const technicalPath = path.join(candidateDir, 'technical.json');
  const delivery = formal ? deliveryList({ ...publishedOutputs, ...attachments }) : null;
  let candidateTechnical;
  if (formal) {
    const publishedReceipt = { ...technicalReceipt, delivery, outputs: publishedOutputs, subtitles: attachments.subtitles, stems: attachments.stemFingerprints };
    const technicalBytes = JSON.stringify(publishedReceipt, null, 2) + '\n';
    fs.writeFileSync(technicalPath, technicalBytes, 'utf8');
    candidateTechnical = { file: toProjRelSlash(projDir, technicalPath), sha256: SHA(technicalBytes) };
    attachments.technicalReceipt = releasedArtifact(candidateTechnical);
  }
  const provenancePath = path.join(outputDir, 'render_provenance.json');
  writeRenderProvenanceManifest({
    projDir,timeline:curTimelineObj,
    batchKey,
    tier,
    plan,
    curTimelineSha,
    curMediaDigest,
    bins,
    loudness: mp4Loudness,
    cleanMasterPath,
    subReleasePath,
    outputs: publishedOutputs,
    stemFiles,
    attachments,
    renderEffects,
    approval, policySha256: SHA(JSON.stringify(读取项目同步规则(ctx?.dir) ?? {})),
    provenanceDir: candidateDir,
    qualityGates,
    editorialHandoff,
    finalReview,
  });
  if (formal && (!isDeepStrictEqual(workbenchCut(projDir), approval.cut)
    || 文件摘要(timelinePath).sha256 !== curTimelineSha
    || computeTimelineMediaDigest(projDir, curTimelineObj, ctx?.dir) !== curMediaDigest
    || applyOpenFilmRuntimeEdits({ projDir, plan: cachedPlan, bins, tier }).nativeState.hash !== plan.nativeState.hash
    || !isDeepStrictEqual(snapshotRenderEffects(projDir, plan), renderEffects)
    || !isDeepStrictEqual(collectOpenFilmQualityWindows(plan, curTimelineObj, projDir), windows)
    || !artifactsMatch(projDir, Object.values(sourceSubtitles)))) {
    return { 状态: 'blocked', 项目编号: ctx.id, 档位: tier, 证据目录: reviewDir, 错误: ['验收中工程或源片发生变更，请复编后重新验收。'] };
  }
  if (formal) {
    const bandAudit = auditUsableBands({ projDir, timeline: curTimelineObj, plan, formal: true });
    const latestHandoff = auditOpenFilmHandoff({
      ctx, projDir, timeline: curTimelineObj, plan, formal: true,
      html: fs.readFileSync(path.join(projDir, 'film.html'), 'utf8'),
    });
    const errors = [...bandAudit.errors, ...latestHandoff.errors];
    if (latestHandoff.digest !== editorialHandoff.digest) errors.push('验收中采用版或逐节拍兑现依据发生变更，请重新验收。');
    if (errors.length) return { 状态: 'blocked', 项目编号: ctx.id, 档位: tier, 证据目录: reviewDir, 错误: errors };
  }
  if (formal && !artifactsMatch(projDir, [
    ...Object.values(candidateOutputs), ...Object.values(candidateSubtitles), ...Object.values(candidateStems), candidateTechnical,
    { file: toProjRelSlash(projDir, path.join(candidateDir, 'final_review.json')), sha256: finalReview.receiptSha256 },
  ])) {
    return { 状态: 'blocked', 项目编号: ctx.id, 档位: tier, 证据目录: reviewDir, 错误: ['验收中候选母版、字幕、声音分轨或回执发生变更，请重新验收。'] };
  }
  const files = [path.basename(cleanMasterPath), path.basename(subReleasePath), ...Object.values(candidateSubtitles).map(subtitle => path.basename(subtitle.file)),
    ...Object.values(stemRelPaths), ...(formal ? ['technical.json', 'final_review.json'] : []), 'render_provenance.json'];
  const previousOutputs = fs.existsSync(provenancePath) ? 读JSON(provenancePath).outputs : null;
  const previousManaged = previousOutputs ? findPreviousManagedRenderFiles({ projDir, outputDir, outputs: previousOutputs, files }) : [];
  publishRenderBatch({
    outputDir, stagedDir: candidateDir, rollbackDir: path.join(reviewDir, 'rollback'), files, previousManaged,
  });

  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: projDir,
    档位: tier,
    ...(tierDowngradeNotice ? { 档位降级提示: tierDowngradeNotice } : {}),
    复现凭证: provenancePath,
    交付分轨: stemFiles,
    OpenFilm透明叠层窗口: overlayStats,
    ...(formal ? { 交付清单: delivery, 复用候选母版: Boolean(reusable) } : {}),
    响度验收: loudness,
    LookFull验收: formal,
    纯净母版: {
      路径: publishedClean,
      分辨率: `${masterProbe.width}x${masterProbe.height}`,
      帧率: masterProbe.fps,
      时长秒: Number(masterProbe.duration.toFixed(3)),
      码率kbps: Math.round(masterProbe.bitRate / 1000),
    },
    手机大字字幕版: {
      路径: publishedSub,
      分辨率: `${subProbe.width}x${subProbe.height}`,
      帧率: subProbe.fps,
      时长秒: Number(subProbe.duration.toFixed(3)),
      码率kbps: Math.round(subProbe.bitRate / 1000),
    },
  };
}

/**
 * Submit an edited timeline to OpenFilm Studio workbench (standardize -> compile -> QC -> `openfilm open`) without rendering MP4 masters.
 * Defaults to `preview` tier so 1080p clips reuse `passthrough_norm` cache with zero upscaling, while any 720p clips defer Topaz upscaling until final master render.
 */
export async function 送审工作台(ctx, req = {}) {
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  return withOpenFilmWriteLock(projDir, 'workbench-handoff', async () => {
    const bins = resolveMediaBinaries(req._bins);
    const tier = req.档位 === 'master' ? 'master' : 'preview';
    const stdRes = await 标准化媒体(ctx, { ...req, 工程: projDir, 档位: tier });
    const compRes = await 编译时间线(ctx, { ...req, 工程: projDir, 档位: tier, 打开工作台: false });
    const studioOpen = await openOpenFilmStudio(bins, projDir);
    const timelineSha256 = compRes._timelineSha256 || 文件摘要(path.join(projDir, 'timeline.json')).sha256;
    const { handoffPath } = writeWorkbenchHandoff(projDir, {
      timelineSha256,
      filmSha256: compRes._filmSha256,
      compileTier: tier,
      studioOpened: studioOpen.opened,
    });
    const lowResClips = Array.isArray(stdRes.统计?.低分720p片段) ? stdRes.统计.低分720p片段 : [];
    const upscaleHint = lowResClips.length
      ? `本集含 ${lowResClips.length} 段 720p 及以下片段（${lowResClips.join('、')}），待主创满意进入 master 渲染时仅对这些低分片段定向超分，其余 1080p 零超分。`
      : '本集全为原生 1080p 及以上底片，终渲染全程无需超分（0 次 Topaz 调用）。';
    return {
      状态: 'ready_for_workbench_review',
      项目编号: ctx.id,
      工程目录: projDir,
      档位: tier,
      总时长秒: compRes.总时长秒,
      总帧数: compRes.总帧数,
      标准化: stdRes.统计,
      待超分720p片段: lowResClips,
      超分策略说明: upscaleHint,
      分流统计: compRes.分流统计,
      交接包目录: compRes.交接包目录,
      ...(studioOpen.studioUrl ? { 工作台地址: studioOpen.studioUrl } : {}),
      工作台推送: studioOpen,
      送审凭据: handoffPath,
      体检警告: compRes.体检警告,
      下一步: `请在 OpenFilm Studio 预览或微调；主创确认满意后，运行：node 工作室/入口/工作室.mjs 后期 渲染 --项目 ${ctx.id} --工程 "${toProjRelSlash(ctx.dir, projDir)}" --档位 master --工作台已确认`,
    };
  });
}

/**
 * End-to-end single-command pipeline: standardize -> compile -> render.
 */
export async function 一键出片(ctx, req = {}) {
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  return withOpenFilmWriteLock(projDir, 'one-click', async () => {
    recoverProjectBatches(projDir);
    let reviewedCut;
    const tier = req.档位 === 'master' && !req.跳过验收 && !req.跳过体检 ? 'master' : 'preview';
    if (tier === 'master') {
      const timelinePath = path.join(projDir, 'timeline.json');
      if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);
      const wbGate = verifyWorkbenchApproval(projDir, {
        timelineSha256: 文件摘要(timelinePath).sha256,
        confirmed: Boolean(req.工作台已确认),
        hasFinalReview: fs.existsSync(path.join(projDir, 'final_review.json')), checkOnly: true,
      });
      reviewedCut = wbGate.cut;
      if (!wbGate.ok) {
        return {
          状态: 'blocked',
          项目编号: ctx.id,
          工程目录: projDir,
          档位: tier,
          工作台门禁: 'awaiting_workbench_approval',
          错误: [wbGate.error],
        };
      }
    }
    const request = { ...req, 工程: projDir, 档位: tier };
    const stdRes = await 标准化媒体(ctx, { ...request, 档位: req.档位 });
    const compRes = await 编译时间线(ctx, request);
    const renderRes = await renderUnderLock(ctx, projDir, {
      ...req,
      工程: projDir,
      强制超分: false,
      强制超分镜头: '',
      _reviewedCut: reviewedCut,
      _preStandardized: stdRes,
      _preCompiled: compRes,
    });
    return { ...renderRes, 标准化: stdRes.统计, 分流统计: compRes.分流统计, 交接包目录: compRes.交接包目录 };
  });
}

/**
 * 基于既有 `1080p_纯净母版.mp4` (+ 可选 `.ass`) 的局部无损补贴人物介绍标签（`char_badge`）能力：
 * 清透牌或静音补挂直拷原音轨；星轨有声版混入首秀音效。
 */
export async function 补齐母版人物标签(ctx, req = {}) {
  const resolveProjPath = (raw, label) => {
    const s = String(raw || '').trim();
    if (!s) throw new Error(`缺少必填参数：${label}`);
    return path.isAbsolute(s) ? path.resolve(s) : 本地路径(ctx.dir, s);
  };
  const masterIn = resolveProjPath(req.纯净母版, '--纯净母版');
  if (!fs.existsSync(masterIn)) throw new Error(`找不到待补标纯净母版：${masterIn}`);
  const masterOut = resolveProjPath(req.输出母版, '--输出母版');
  const assIn = req.字幕 ? resolveProjPath(req.字幕, '--字幕') : null;
  if (assIn && !fs.existsSync(assIn)) throw new Error(`找不到字幕文件：${assIn}`);
  const subOut = req.输出成片 ? resolveProjPath(req.输出成片, '--输出成片') : null;
  if (subOut && !assIn) throw new Error('指定 --输出成片 时须同时提供 --字幕 <.ass>');

  const sameCanon = (a, b) => a && b && (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (sameCanon(masterIn, masterOut)) throw new Error('输出母版禁止与输入纯净母版同路径，防止直接覆写归档母版');
  if (subOut && (sameCanon(masterIn, subOut) || sameCanon(masterOut, subOut))) {
    throw new Error('输出成片路径禁止与输入纯净母版或输出母版重合');
  }
  if (!req.允许覆盖) {
    if (fs.existsSync(masterOut)) throw new Error(`输出母版已存在（保护归档文件不覆盖，如需覆盖请显式传 --允许覆盖）：${masterOut}`);
    if (subOut && fs.existsSync(subOut)) throw new Error(`输出成片已存在（如需覆盖请显式传 --允许覆盖）：${subOut}`);
  }

  let rawCues = req.标签;
  if (typeof rawCues === 'string') {
    const trimmed = rawCues.trim();
    rawCues = trimmed.startsWith('[') ? JSON.parse(trimmed) : 读JSON(resolveProjPath(trimmed, '--标签'));
  }
  if (!Array.isArray(rawCues) || rawCues.length === 0) {
    throw new Error('--标签 须为非空人物标签数组 [{ start, end?, duration?, name, role, side? }]');
  }
  const policy = 读取项目同步规则(ctx?.dir, { strict: true });
  const conflicts = auditCharacterDebuts(policy, { overlays: [{ type: 'char_badge', cues: rawCues }] }, masterIn);
  if (conflicts.length) throw Error(conflicts.join('；'));

  const bins = req._bins || resolveMediaBinaries();
  const probe = probeMedia(bins.ffprobe, masterIn, bins.env);
  const fps = Math.round(probe.fps || 24) || 24;
  const width = probe.width || 1920;
  const height = probe.height || 1080;
  const totalDuration = Number(probe.duration || probe.videoDuration || 0);
  const totalFrames = Number.isInteger(probe.videoFrames) && probe.videoFrames > 0
    ? probe.videoFrames
    : Math.max(1, Math.round(totalDuration * fps));

  const hudDefaults = policy.hudDefaults || {};
  const hudStyle = req.样式 || hudDefaults.charBadgeStyle || hudDefaults.hudStyle || 'ip004-clear';
  const cues = rawCues.map((c, idx) => {
    const start = Number(c.start);
    const dur = Number.isFinite(Number(c.duration)) && Number(c.duration) > 0 ? Number(c.duration) : 2.5;
    const end = Number.isFinite(Number(c.end)) ? Number(c.end) : Number((start + dur).toFixed(3));
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start || end > totalDuration + 0.1) {
      throw new Error(`第 ${idx + 1} 条人物标签时窗 [${c.start}, ${end}] 超出母版时长 ${totalDuration.toFixed(3)}s`);
    }
    const name = String(c.name || c.text || '').trim();
    if (!name) throw new Error(`第 ${idx + 1} 条人物标签缺少 name`);
    return {
      ...c,
      id: c.id || `char_patch_${idx + 1}`,
      name,
      role: String(c.role ?? c.title ?? '').trim(),
      side: String(c.side || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left',
      start,
      end: Math.min(totalDuration, end),
    };
  });

  const stageProj = fs.mkdtempSync(path.join(os.tmpdir(), 'of-char-patch-'));
  try {
    fs.mkdirSync(path.join(stageProj, 'pages'), { recursive: true });
    fs.mkdirSync(path.join(stageProj, 'fonts'), { recursive: true });
    const boldFont = findStaticNotoBoldFont(null, ctx?.dir, stageProj);
    if (boldFont && fs.existsSync(boldFont)) {
      fs.copyFileSync(boldFont, path.join(stageProj, OPENFILM_BOLD_FONT_REL));
    }
    const fontDependencies = [];
    const orbit = hudStyle === 'orbit-v4' ? compileOrbit(ctx.dir, { cues }, {
      duration: totalDuration, fps, width, height,
    }, (src, name) => {
      fs.copyFileSync(src, path.join(stageProj, 'fonts', name));
      fontDependencies.push('fonts/' + name);
      return '../fonts/' + name;
    }) : null;
    const pageHtml = orbit?.html ?? renderCharBadgePage({
      ...hudDefaults,
      hudStyle,
      duration: totalDuration,
      fps,
      width,
      height,
      cues,
    });
    const pageRel = 'pages/ov_char_patch.html';
    fs.writeFileSync(path.join(stageProj, pageRel), pageHtml, 'utf8');
    if (assIn) fs.copyFileSync(assIn, path.join(stageProj, 'patch_subs.ass'));

    const plan = {
      fps,
      width,
      height,
      totalFrames,
      totalDuration,
      overlayPages: [{ id: 'ov_char_patch', src: pageRel, at: 0, pageHash: SHA(pageHtml), dependencies: fontDependencies }],
      overlayRenderSpecs: (orbit?.cues ?? cues).map(c => ({
        pageId: 'ov_char_patch',
        start: c.start,
        end: c.end,
        backdropBlurPx: orbit ? 0 : 6.5,
        windowHash: SHA(JSON.stringify(c)),
      })),
    };
    const gpuLockPath = req._gpuLockPath || getDefaultGpuLockPath();
    const overlayRes = await renderOverlayAlphaWindows({
      projDir: stageProj,
      plan,
      bins,
      gpuLockPath,
      baseVideoMp4: masterIn,
    });

    const compArgs = ['-y', '-hide_banner', '-i', masterIn];
    const ovInputMap = [];
    let nextInputIdx = 1;
    for (const ov of overlayRes.renderedMovs) {
      const baseIdx = nextInputIdx++;
      compArgs.push('-i', ov.movPath);
      let glowIdx = null;
      if (ov.glowMovPath && fs.existsSync(ov.glowMovPath)) {
        glowIdx = nextInputIdx++;
        compArgs.push('-i', ov.glowMovPath);
      }
      ovInputMap.push({ ov, baseIdx, glowIdx });
    }

    const filters = buildOverlayCompositeFilterGraph({ ovInputMap, fps, totalFrames });
    fs.mkdirSync(path.dirname(masterOut), { recursive: true });
    if (subOut) fs.mkdirSync(path.dirname(subOut), { recursive: true });
    const tmpMasterOut = `${masterOut}.${process.pid}.tmp.mp4`;
    const tmpSubOut = subOut ? `${subOut}.${process.pid}.tmp.mp4` : null;
    const graphScript = path.join(stageProj, 'patch_comp.ffscript');
    const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
    const hasFont = fs.existsSync(path.join(stageProj, OPENFILM_BOLD_FONT_REL));
    const videoOnlyEncodeArgs = MASTER_ENCODE_ARGS.slice(0, MASTER_ENCODE_ARGS.indexOf('-c:a'));
    const patchAudio = patchOrbitAudio(orbit?.sounds, { compArgs, filters, stageProj, nextInputIdx,
      totalDuration, hasAudio: probe.hasAudio, split: Boolean(subOut) });

    if (subOut && tmpSubOut) {
      const subAssFilter = hasFont ? 'ass=filename=patch_subs.ass:fontsdir=fonts' : 'ass=filename=patch_subs.ass';
      filters.push('[vfinal]split=2[vclean][vsub_in]');
      filters.push(`[vsub_in]${subAssFilter},format=yuv420p[vsub]`);
      fs.writeFileSync(graphScript, filters.join(';\n') + '\n', 'utf8');
      compArgs.push(
        fcFlag, graphScript,
        '-map', '[vclean]', ...videoOnlyEncodeArgs, ...patchAudio(0),
        tmpMasterOut,
        '-map', '[vsub]', ...videoOnlyEncodeArgs, ...patchAudio(1),
        tmpSubOut,
      );
    } else {
      fs.writeFileSync(graphScript, filters.join(';\n') + '\n', 'utf8');
      compArgs.push(
        fcFlag, graphScript,
        '-map', '[vfinal]', ...videoOnlyEncodeArgs, ...patchAudio(0),
        tmpMasterOut,
      );
    }

    try {
      await runExec(bins.ffmpeg, compArgs, { cwd: stageProj, env: bins.env });
      fs.renameSync(tmpMasterOut, masterOut);
      if (subOut && tmpSubOut) fs.renameSync(tmpSubOut, subOut);
    } finally {
      rmSafe(tmpMasterOut);
      if (tmpSubOut) rmSafe(tmpSubOut);
    }

    return {
      状态: 'patched',
      项目编号: ctx?.id || null,
      补贴标签数: cues.length,
      音轨模式: orbit?.sounds.length ? 'orbit_sfx_mix' : probe.hasAudio ? 'copy_lossless' : 'no_audio',
      输出母版: masterOut,
      ...(subOut ? { 输出成片: subOut } : {}),
      标签明细: cues.map(c => ({ id: c.id, name: c.name, role: c.role, side: c.side, start: c.start, end: c.end })),
    };
  } finally {
    rmSafe(stageProj);
  }
}
