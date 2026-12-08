import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { 文件摘要, 读JSON, SHA } from '../存储.mjs';
import {
  getDefaultGpuLockPath,
  measureLoudnessAsync,
  probeMedia,
  resolveMediaBinaries,
  resolveTargetDir,
  runExec,
  withGpuSerialLock,
} from './环境与锁.mjs';
import { 标准化媒体 } from './标准化.mjs';
import { computeTimelineMediaDigest, escapeFfmpegFilterPath, 编译时间线 } from './编译与分流.mjs';
import { auditOpenFilmProjectDir } from '../OpenFilm体检.mjs';
import { HUD_OPTICAL_TUNING } from './HUD模板.mjs';
import {
  buildMasterAudioFilterGraph,
  buildShotSegmentFilterPlan,
  buildXfadeRunFilterGraph,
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

async function renderOverlayAlphaWindows({ projDir, plan, bins, gpuLockPath }) {
  if (!(plan.overlayPages || []).length) {
    return { renderedMovs: [], cacheHits: 0, renderedCount: 0 };
  }

  const pageFlags = (plan.overlayPages || []).map(p => {
    const abs = path.join(projDir, p.src);
    const html = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    return { ...p, dualPass: html.includes(HUD_DUAL_PASS_MARKER) };
  });
  const dualPassByPageId = new Map(pageFlags.map(p => [p.id, p.dualPass]));
  const windows = mergeOverlayWindows(plan.overlayRenderSpecs || [], { gapSec: 0.5, dualPassByPageId });
  if (!windows.length) {
    return { renderedMovs: [], cacheHits: 0, renderedCount: 0 };
  }

  const cacheAlphaDir = path.join(projDir, '.pipeline-cache', 'alpha');
  const stageRootDir = path.join(projDir, '.pipeline-cache', 'ui-stage');
  fs.mkdirSync(cacheAlphaDir, { recursive: true });

  const fontAbs = path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf');
  const fontSha = fs.existsSync(fontAbs) ? 文件摘要(fontAbs).sha256 : 'no-font';
  const renderedMovs = [];
  let cacheHits = 0;
  let renderedCount = 0;

  for (const w of windows) {
    const winPages = w.pageIds.length > 0
      ? pageFlags.filter(p => w.pageIds.includes(p.id))
      : pageFlags;
    if (!winPages.length) continue;

    const winDualPass = winPages.some(p => p.dualPass);
    const winBlurPx = w.backdropBlurPx !== null && Number.isFinite(w.backdropBlurPx)
      ? w.backdropBlurPx
      : Number(HUD_OPTICAL_TUNING.backdropBlurPx || 0);
    const winPagesKey = winPages.map(p => {
      const perWinHashes = w.windowHashes?.[p.id];
      const effHash = Array.isArray(perWinHashes) && perWinHashes.length > 0
        ? SHA(perWinHashes.join('+'))
        : p.pageHash;
      return `${p.id}:${effHash}:${p.dualPass ? 'dp' : 'sp'}`;
    }).join('|');

    const winKey = SHA(JSON.stringify({
      rev: OPTICAL_COMPOSITE_REV,
      pagesKey: winPagesKey,
      fontSha,
      start: w.start,
      end: w.end,
      fps: plan.fps,
      width: plan.width,
      height: plan.height,
      dualPass: winDualPass,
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

      const prepareStageDir = (targetDir, passMode) => {
        rmSafe(targetDir);
        fs.mkdirSync(path.join(targetDir, 'pages'), { recursive: true });
        fs.mkdirSync(path.join(targetDir, 'fonts'), { recursive: true });
        if (fs.existsSync(fontAbs)) {
          fs.copyFileSync(fontAbs, path.join(targetDir, 'fonts', 'NotoSansSC-Bold.ttf'));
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
          if (p.dualPass && passMode) {
            const rawHtml = fs.readFileSync(srcAbs, 'utf8');
            const stamped = rawHtml.replace(/<html\b([^>]*)>/iu, `<html$1 data-pass="${passMode}">`);
            fs.writeFileSync(dstAbs, stamped, 'utf8');
          } else {
            fs.copyFileSync(srcAbs, dstAbs);
          }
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

      try {
        // Pass 1: Alpha glass plate & crisp typography (dual-pass pages stamped with data-pass="base")
        prepareStageDir(stageBaseDir, 'base');
        const baseStageHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${plan.width}, height=${plan.height}"></head>
<body>
<section id="layer_overlays">
${winPages.map(p => `  <iframe id="${p.id}" src="${p.src}" at="0.000"></iframe>`).join('\n')}
</section>
</body></html>
`;
        fs.writeFileSync(path.join(stageBaseDir, 'film.html'), baseStageHtml, 'utf8');
        await runExec(
          bins.openfilmCmd,
          [
            ...bins.openfilmArgsPrefix,
            'render', rangeArg,
            '--alpha', '--fps', String(plan.fps), '--workers', '1',
            '--out', tmpOutMov,
          ],
          { cwd: stageBaseDir, env: bins.env },
        );

        // Pass 2: Pure #000000 black-bg additive double-layer optical bloom + deterministic particles
        if (glowMov && tmpGlowMov) {
          prepareStageDir(stageGlowDir, 'glow');
          const glowPages = winPages.filter(p => p.dualPass);
          const glowStageHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${plan.width}, height=${plan.height}"><style>html,body{margin:0;padding:0;background:#000000;overflow:hidden;}iframe{mix-blend-mode:screen;}</style></head>
<body>
<section id="layer_overlays">
${glowPages.map(p => `  <iframe id="${p.id}_glow" src="${p.src}" at="0.000"></iframe>`).join('\n')}
</section>
</body></html>
`;
          fs.writeFileSync(path.join(stageGlowDir, 'film.html'), glowStageHtml, 'utf8');
          await runExec(
            bins.openfilmCmd,
            [
              ...bins.openfilmArgsPrefix,
              'render', rangeArg,
              '--fps', String(plan.fps), '--workers', '1',
              '--out', tmpGlowMov,
            ],
            { cwd: stageGlowDir, env: bins.env },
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
    const durationFrames = Number.isInteger(s.durationFrames) && s.durationFrames > 0
      ? s.durationFrames
      : Math.max(1, Math.round(s.duration * plan.fps));
    let lutSha = null;
    if (s.grade?.lut && typeof s.grade.lut === 'string') {
      const lutAbs = path.resolve(projDir, s.grade.lut);
      if (fs.existsSync(lutAbs)) lutSha = 文件摘要(lutAbs).sha256;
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
      grade: s.grade || null,
      lutSha,
      transform: s.transform || null,
      impact: s.impact || null,
      fadeIn: s.fadeIn ?? null,
      fadeOut: s.fadeOut ?? null,
      colorNorm: 'bt709_tv_v3_pro_edit',
    })).slice(0, 16);
    const stampedName = `seg_${segKey}.mp4`;
    const stampedPath = path.join(segDir, stampedName);
    usedSegNames.add(stampedName);

    if (!fs.existsSync(stampedPath) || fs.statSync(stampedPath).size === 0) {
      const tmpStampedPath = path.join(segDir, `seg_${segKey}.tmp.${process.pid}.mp4`);
      const filterPlan = buildShotSegmentFilterPlan({
        shot: s,
        fps: plan.fps,
        width: plan.width,
        height: plan.height,
        durationFrames,
        projDir,
      });
      const safeTo = Number((s.clipOut + (Math.max(1, Number(s.speed || 1)) / plan.fps)).toFixed(6));
      const ffArgs = [
        '-y', '-hide_banner',
        '-ss', Number(s.clipIn || 0).toFixed(6),
        '-to', safeTo.toFixed(6),
        '-i', s.absVideoPath,
      ];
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
  return baseMp4;
}

async function buildMixedAudioMaster({ projDir, plan, bins }) {
  const outAudioWav = path.join(projDir, '.pipeline-cache', 'mixed_master.wav');
  const events = [...(plan.audioEvents || [])];

  // Include non-muted shot embedded audio (with optional J/L-Cut audioLeadSec / audioTailSec and dissolve audio crossfade)
  for (let si = 0; si < plan.solvedShots.length; si++) {
    const s = plan.solvedShots[si];
    if (!s.muted && s.absVideoPath) {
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
        const evDur = Number((s.duration + actualLead + actualTail).toFixed(6));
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
            if (we > ws + 1e-4) {
              replaceNotchFilters.push(`volume=enable='between(t,${ws.toFixed(4)},${we.toFixed(4)})':volume=0`);
            }
          }
        }
        const combinedVideoAf = [s.audioAf, ...replaceNotchFilters].filter(Boolean).join(',');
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
          ...(s.audioFadeIn !== undefined ? { fadeIn: s.audioFadeIn } : (defFadeIn !== undefined ? { fadeIn: defFadeIn } : {})),
          ...(s.audioFadeOut !== undefined ? { fadeOut: s.audioFadeOut } : (defFadeOut !== undefined ? { fadeOut: defFadeOut } : {})),
          ...(s.audioPreset ? { preset: s.audioPreset } : {}),
          ...(s.audioPan !== undefined ? { pan: s.audioPan } : {}),
          ...(combinedVideoAf ? { af: combinedVideoAf } : {}),
          ...(s.duckTrigger !== undefined ? { duckTrigger: s.duckTrigger } : {}),
          ...(s.antiClick !== undefined ? { antiClick: s.antiClick } : {}),
          ...(s.antiClickMs !== undefined ? { antiClickMs: s.antiClickMs } : {}),
        });
      }
    }
  }

  const activeEvents = events.filter(ev => {
    const dur = ev.duration !== undefined ? Number(ev.duration) : (Number(ev.out ?? 0) - Number(ev.in ?? 0));
    return Number.isFinite(dur) && dur > 1e-6;
  });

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
  });
  const tmpAudioWav = `${outAudioWav}.tmp.${process.pid}.wav`;
  const leveledWav = `${outAudioWav}.lufs.${process.pid}.wav`;
  const audioGraphScript = path.join(projDir, '.pipeline-cache', `audio_mix.${process.pid}.ffscript`);
  fs.mkdirSync(path.dirname(audioGraphScript), { recursive: true });
  fs.writeFileSync(audioGraphScript, masterGraph + '\n', 'utf8');
  const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
  args.push(fcFlag, toProjRelSlash(projDir, audioGraphScript), '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', toProjRelSlash(projDir, tmpAudioWav));
  let loudness = null;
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
      if (Math.abs(delta) > 0.3) {
        const clampedGain = Math.max(-18, Math.min(18, delta));
        await runExec(bins.ffmpeg, [
          '-y', '-hide_banner',
          '-i', tmpAudioWav,
          '-af', `volume=${clampedGain.toFixed(2)}dB,aresample=192000,alimiter=limit=0.841:attack=3:release=40:level=disabled,aresample=48000`,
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

  return { outAudioWav, loudness };
}

/**
 * Render final 1080p clean master & mobile hard-subbed release from compiled `timeline.json`.
 */
export async function 渲染时间线(ctx, req = {}) {
  const bins = resolveMediaBinaries(req._bins);
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'));
  const timelinePath = path.join(projDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);

  const tier = req.档位 === 'master' ? 'master' : 'preview';
  const compiledPlanPath = path.join(projDir, '.pipeline-cache', 'compiled_plan.json');
  const manifestPath = path.join(projDir, '.pipeline-cache', 'manifest.json');
  const curTimelineSha = 文件摘要(timelinePath).sha256;
  const curTimelineObj = 读JSON(timelinePath);
  const curMediaDigest = computeTimelineMediaDigest(projDir, curTimelineObj, ctx?.dir);

  // Auto-run standardize & compile if timeline or referenced media files changed, or tier upgraded to master
  const existingPlan = fs.existsSync(compiledPlanPath) ? 读JSON(compiledPlanPath) : null;
  const existingManifest = fs.existsSync(manifestPath) ? 读JSON(manifestPath) : null;
  const knownMediaDigest = existingPlan?.mediaDigest ?? existingManifest?.lastMediaDigest ?? null;
  const mediaChanged = knownMediaDigest === null || knownMediaDigest !== curMediaDigest;
  const needStandardize = !existingManifest
    || existingManifest.lastTimelineSha256 !== curTimelineSha
    || mediaChanged
    || (tier === 'master' && existingManifest.lastTier !== 'master')
    || Boolean(req.强制超分 || req.强制超分镜头);
  if (needStandardize) {
    await 标准化媒体(ctx, { ...req, 工程: projDir, 档位: tier });
  }
  if (needStandardize || !existingPlan || existingPlan.timelineSha256 !== curTimelineSha || mediaChanged) {
    await 编译时间线(ctx, { ...req, 工程: projDir, 档位: tier });
  } else if (tier === 'master' && !req.跳过体检) {
    const masterQc = auditOpenFilmProjectDir(projDir, { tier: 'master' });
    if (masterQc.状态 !== 'passed') {
      throw new Error(`母版交付合规体检未通过: ${masterQc.错误.join('; ')}`);
    }
  }

  const plan = 读JSON(compiledPlanPath);
  const gpuLockPath = getDefaultGpuLockPath();

  // 1. OpenFilm alpha overlay windows (serialized under GPU lock, cached by content hash)
  const overlayRes = await renderOverlayAlphaWindows({ projDir, plan, bins, gpuLockPath });

  // 2. FFmpeg concat base video + mixed master audio
  const baseVideoMp4 = await buildConcatVideoBase({ projDir, plan, bins });
  const { outAudioWav, loudness } = await buildMixedAudioMaster({ projDir, plan, bins });

  const exportsDir = path.join(projDir, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const isVerticalOut = Number(plan.height) > Number(plan.width);
  const aspectTag = isVerticalOut ? '9x16竖屏_1080p' : '1080p';
  const cleanMasterPath = path.join(exportsDir, `${plan.episodeId}_${aspectTag}_纯净母版.mp4`);
  const subReleasePath = path.join(exportsDir, `${plan.episodeId}_${aspectTag}_手机大字字幕版.mp4`);
  const tmpCleanMasterPath = path.join(exportsDir, `${plan.episodeId}_${aspectTag}_纯净母版.tmp.${process.pid}.mp4`);
  const tmpSubReleasePath = path.join(exportsDir, `${plan.episodeId}_${aspectTag}_手机大字字幕版.tmp.${process.pid}.mp4`);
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

  const hasFontForCompliance = fs.existsSync(path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf'));
  const complianceAssExists = Boolean(plan.complianceAssRel && fs.existsSync(path.join(projDir, plan.complianceAssRel)));
  const complianceAssFilter = complianceAssExists
    ? (hasFontForCompliance
        ? `ass=${escapeFfmpegFilterPath(plan.complianceAssRel)}:fontsdir=fonts`
        : `ass=${escapeFfmpegFilterPath(plan.complianceAssRel)}`)
    : '';

  const audioInputIdx = nextInputIdx;
  if (ovInputMap.length === 0) {
    compArgs.push(
      '-map', '0:v:0', '-map', `${audioInputIdx}:a:0`,
      ...(complianceAssFilter ? ['-vf', complianceAssFilter] : []),
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k',
      toProjRelSlash(projDir, tmpCleanMasterPath),
    );
  } else {
    const filters = buildOverlayCompositeFilterGraph({ ovInputMap, fps: plan.fps, totalFrames: plan.totalFrames });
    if (complianceAssFilter && filters.length > 0) {
      const lastIdx = filters.length - 1;
      filters[lastIdx] = filters[lastIdx].replace(/\[vfinal\]$/u, `,${complianceAssFilter}[vfinal]`);
    }
    fs.writeFileSync(overlayGraphScript, filters.join(';\n') + '\n', 'utf8');
    const fcFlag = resolveFilterComplexFileFlag(bins.ffmpeg, bins.env);
    compArgs.push(
      fcFlag, toProjRelSlash(projDir, overlayGraphScript),
      '-map', '[vfinal]', '-map', `${audioInputIdx}:a:0`,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k',
      toProjRelSlash(projDir, tmpCleanMasterPath),
    );
  }
  try {
    await runExec(bins.ffmpeg, compArgs, { cwd: projDir, env: bins.env });
    fs.renameSync(tmpCleanMasterPath, cleanMasterPath);

    // 4. Burn static NotoSansSC-Bold ASS subtitles into release version (cwd=projDir avoids Windows drive colon issues)
    const hasFont = fs.existsSync(path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf'));
    const escapedAssRel = escapeFfmpegFilterPath(plan.assRel);
    const assFilter = hasFont ? `ass=${escapedAssRel}:fontsdir=fonts` : `ass=${escapedAssRel}`;
    await runExec(bins.ffmpeg, [
      '-y', '-hide_banner',
      '-i', path.relative(projDir, cleanMasterPath).replace(/\\/g, '/'),
      '-vf', assFilter,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'copy',
      path.relative(projDir, tmpSubReleasePath).replace(/\\/g, '/'),
    ], { cwd: projDir, env: bins.env });
    fs.renameSync(tmpSubReleasePath, subReleasePath);
  } finally {
    rmSafe(overlayGraphScript);
    rmSafe(tmpCleanMasterPath);
    rmSafe(tmpSubReleasePath);
  }

  // 5. Optional OpenFilm full look check for master deliveries
  let lookChecked = false;
  if (tier === 'master' && !req.跳过验收) {
    await withGpuSerialLock(gpuLockPath, 'openfilm_look_full', async () => {
      await runExec(
        bins.openfilmCmd,
        [...bins.openfilmArgsPrefix, 'look', cleanMasterPath, '--full'],
        { cwd: projDir, env: bins.env },
      );
      lookChecked = true;
    });
  }

  // Clean .openfilm cache/logs/chat residue
  for (const sub of ['cache', 'logs', 'chat']) {
    fs.rmSync(path.join(projDir, '.openfilm', sub), { recursive: true, force: true });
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

  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: projDir,
    档位: tier,
    OpenFilm透明叠层窗口: {
      窗口数: overlayRes.renderedMovs.length,
      命中缓存: overlayRes.cacheHits,
      本次渲染: overlayRes.renderedCount,
    },
    响度验收: loudness,
    LookFull验收: lookChecked,
    纯净母版: {
      路径: cleanMasterPath,
      分辨率: `${masterProbe.width}x${masterProbe.height}`,
      帧率: masterProbe.fps,
      时长秒: Number(masterProbe.duration.toFixed(3)),
      码率kbps: Math.round(masterProbe.bitRate / 1000),
    },
    手机大字字幕版: {
      路径: subReleasePath,
      分辨率: `${subProbe.width}x${subProbe.height}`,
      帧率: subProbe.fps,
      时长秒: Number(subProbe.duration.toFixed(3)),
      码率kbps: Math.round(subProbe.bitRate / 1000),
    },
  };
}

/**
 * End-to-end single-command pipeline: standardize -> compile -> render.
 */
export async function 一键出片(ctx, req = {}) {
  const stdRes = await 标准化媒体(ctx, req);
  const compRes = await 编译时间线(ctx, req);
  const renderRes = await 渲染时间线(ctx, { ...req, 强制超分: false, 强制超分镜头: '' });
  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: renderRes.工程目录,
    档位: renderRes.档位,
    标准化: stdRes.统计,
    分流统计: compRes.分流统计,
    交接包目录: compRes.交接包目录,
    纯净母版: renderRes.纯净母版,
    手机大字字幕版: renderRes.手机大字字幕版,
    响度验收: renderRes.响度验收,
  };
}
