import fs from 'node:fs';
import path from 'node:path';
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
import { 编译时间线 } from './编译与分流.mjs';
import { HUD_OPTICAL_TUNING } from './HUD模板.mjs';

const HUD_DUAL_PASS_MARKER = '<!-- HUD_DUAL_PASS_V2 -->';
const OPTICAL_COMPOSITE_REV = 'optical_v6_2_sysbar_clean';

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
  const filters = [];
  const globalBlurPx = Number(HUD_OPTICAL_TUNING.backdropBlurPx || 0);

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
      filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS,split[${baseOv}][${baseMskSrc}]`);
      filters.push(`[${baseMskSrc}]format=yuva420p,alphaextract,lut=y='clip((val-22)*2.8,0,255)',gblur=sigma=1.5[${blurMask}]`);
      filters.push(`[${bgWin}]split[${bgClean}][${bgBlurSrc}]`);
      filters.push(`[${bgBlurSrc}]gblur=sigma=${blurSigma.toFixed(2)}:steps=2[${bgBlurred}]`);
      filters.push(`[${bgBlurred}][${blurMask}]alphamerge=eof_action=endall[${blurAlpha}]`);
      filters.push(`[${bgClean}][${blurAlpha}]overlay=0:0:eof_action=pass:format=yuv420[${frosted}]`);
      plateTarget = frosted;
    } else {
      filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS[${baseOv}]`);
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
    filters.push(`[${glowIdx}:v]setpts=PTS-STARTPTS,scale=in_color_matrix=bt709:in_range=tv:out_range=full,format=gbrp,split[${glRgb}][${glMskSrc}]`);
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
  const frameWins = ovInputMap.map((item) => {
    const startFrame = Math.max(0, Math.round(item.ov.start * fps));
    const endFrame = Math.max(startFrame, Math.round(item.ov.end * fps));
    return { ...item, startFrame, endFrame };
  });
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
          filters.push(`[${baseIdx}:v]setpts=PTS-STARTPTS[${prepLabel}]`);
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

  const rmSafe = (target) => {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch {
      // Best-effort cleanup on Windows when Chromium releases handles asynchronously
    }
  };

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

      const rangeArg = `${w.start.toFixed(3)}-${w.end.toFixed(3)}`;
      const runTag = Date.now().toString(36);
      const stageBaseDir = path.join(stageRootDir, `${winKey}_${runTag}_base`);
      const stageGlowDir = path.join(stageRootDir, `${winKey}_${runTag}_glow`);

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
          '--out', outMov,
        ],
        { cwd: stageBaseDir, env: bins.env },
      );
      rmSafe(stageBaseDir);

      // Pass 2: Pure #000000 black-bg additive double-layer optical bloom + deterministic particles
      if (glowMov) {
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
            '--out', glowMov,
          ],
          { cwd: stageGlowDir, env: bins.env },
        );
        rmSafe(stageGlowDir);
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

  for (let i = 0; i < plan.solvedShots.length; i++) {
    const s = plan.solvedShots[i];
    const durationFrames = Number.isInteger(s.durationFrames) && s.durationFrames > 0
      ? s.durationFrames
      : Math.max(1, Math.round(s.duration * plan.fps));
    const segKey = SHA(JSON.stringify({
      sha: 文件摘要(s.absVideoPath).sha256,
      clipIn: s.clipIn,
      clipOut: s.clipOut,
      duration: s.duration,
      durationFrames,
      speed: s.speed,
      fps: plan.fps,
      colorNorm: 'bt709_tv_v2_frame_exact',
    })).slice(0, 16);
    const stampedName = `seg_${segKey}.mp4`;
    const stampedPath = path.join(segDir, stampedName);
    usedSegNames.add(stampedName);

    if (!fs.existsSync(stampedPath) || fs.statSync(stampedPath).size === 0) {
      const ptsSpeed = Math.abs(s.speed - 1) > 0.001 ? `setpts=PTS/${s.speed},` : '';
      const vf = `${ptsSpeed}fps=${plan.fps},scale=${plan.width}:${plan.height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,setsar=1,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`;
      const safeTo = Number((s.clipOut + (Math.max(1, Number(s.speed || 1)) / plan.fps)).toFixed(6));
      await runExec(bins.ffmpeg, [
        '-y', '-hide_banner',
        '-ss', Number(s.clipIn || 0).toFixed(6),
        '-to', safeTo.toFixed(6),
        '-i', s.absVideoPath,
        '-frames:v', String(durationFrames),
        '-vf', vf,
        '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
        '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
        '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
        '-an',
        stampedPath,
      ], { env: bins.env });
    }
    const normSlash = stampedPath.replace(/\\/g, '/').replace(/'/g, "'\\''");
    concatLines.push(`file '${normSlash}'`);
  }
  for (const f of fs.readdirSync(segDir)) {
    if (f.startsWith('seg_') && f.endsWith('.mp4') && !usedSegNames.has(f)) {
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

  // Include non-muted shot embedded audio if any
  for (const s of plan.solvedShots) {
    if (!s.muted && s.absVideoPath) {
      const p = probeMedia(bins.ffprobe, s.absVideoPath, bins.env);
      if (p.hasAudio) {
        events.push({
          id: `vid_${s.id}`,
          srcRel: s.assetRel,
          absPath: s.absVideoPath,
          at: s.at,
          in: s.clipIn,
          out: s.clipOut,
          duration: s.duration,
          speed: s.speed,
          volume: s.volume,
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

  const filterParts = [];
  const mixLabels = ['[0:a]'];
  for (let i = 0; i < activeEvents.length; i++) {
    const ev = activeEvents[i];
    const idx = i + 1;
    args.push('-ss', Number(ev.in || 0).toFixed(6));
    if (ev.out > ev.in) args.push('-to', Number(ev.out).toFixed(6));
    args.push('-i', ev.absPath);

    const delayMs = Math.max(0, Math.round(Number(ev.at || 0) * 1000));
    const vol = Number(ev.volume ?? 1).toFixed(3);
    const evSpeed = Number(ev.speed ?? 1) || 1;
    const atempoStep = Math.abs(evSpeed - 1) > 0.001
      ? `atempo=${Math.max(0.5, Math.min(2.0, evSpeed)).toFixed(4)},`
      : '';
    filterParts.push(
      `[${idx}:a]${atempoStep}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol},adelay=${delayMs}|${delayMs}[a${idx}]`
    );
    mixLabels.push(`[a${idx}]`);
  }

  filterParts.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,atrim=0:${plan.totalDuration.toFixed(6)},aresample=192000,alimiter=limit=0.841:attack=3:release=40:level=disabled,aresample=48000[aout]`
  );
  args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', outAudioWav);
  await runExec(bins.ffmpeg, args, { env: bins.env });

  let loudness = await measureLoudnessAsync(bins.ffmpeg, outAudioWav, bins.env);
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
      const leveledWav = outAudioWav + '.lufs.wav';
      const clampedGain = Math.max(-18, Math.min(18, delta));
      await runExec(bins.ffmpeg, [
        '-y', '-hide_banner',
        '-i', outAudioWav,
        '-af', `volume=${clampedGain.toFixed(2)}dB,aresample=192000,alimiter=limit=0.841:attack=3:release=40:level=disabled,aresample=48000`,
        '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
        leveledWav,
      ], { env: bins.env });
      fs.renameSync(leveledWav, outAudioWav);
      loudness = await measureLoudnessAsync(bins.ffmpeg, outAudioWav, bins.env);
    }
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

  // Auto-run standardize & compile if timeline changed or tier upgraded to master
  const existingPlan = fs.existsSync(compiledPlanPath) ? 读JSON(compiledPlanPath) : null;
  const existingManifest = fs.existsSync(manifestPath) ? 读JSON(manifestPath) : null;
  const needStandardize = !existingManifest
    || existingManifest.lastTimelineSha256 !== curTimelineSha
    || (tier === 'master' && existingManifest.lastTier !== 'master')
    || Boolean(req.强制超分 || req.强制超分镜头);
  if (needStandardize) {
    await 标准化媒体(ctx, { ...req, 工程: projDir, 档位: tier });
  }
  if (needStandardize || !existingPlan || existingPlan.timelineSha256 !== curTimelineSha) {
    await 编译时间线(ctx, { ...req, 工程: projDir });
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
  const cleanMasterPath = path.join(exportsDir, `${plan.episodeId}_1080p_纯净母版.mp4`);
  const subReleasePath = path.join(exportsDir, `${plan.episodeId}_1080p_手机大字字幕版.mp4`);

  // 3. Composite overlays (real frosted-glass blur + alpha plate + RGB screen glow) + audio into CRF 15 clean master
  const compArgs = ['-y', '-hide_banner', '-i', baseVideoMp4];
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
  compArgs.push('-i', outAudioWav);

  const audioInputIdx = nextInputIdx;
  if (ovInputMap.length === 0) {
    compArgs.push(
      '-map', '0:v:0', '-map', `${audioInputIdx}:a:0`,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k',
      cleanMasterPath,
    );
  } else {
    const filters = buildOverlayCompositeFilterGraph({ ovInputMap, fps: plan.fps, totalFrames: plan.totalFrames });
    compArgs.push(
      '-filter_complex', filters.join(';'),
      '-map', '[vfinal]', '-map', `${audioInputIdx}:a:0`,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k',
      cleanMasterPath,
    );
  }
  await runExec(bins.ffmpeg, compArgs, { env: bins.env });

  // 4. Burn static NotoSansSC-Bold ASS subtitles into release version (cwd=projDir avoids Windows drive colon issues)
  const hasFont = fs.existsSync(path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf'));
  const assFilter = hasFont ? `ass=${plan.assRel}:fontsdir=fonts` : `ass=${plan.assRel}`;
  await runExec(bins.ffmpeg, [
    '-y', '-hide_banner',
    '-i', path.relative(projDir, cleanMasterPath).replace(/\\/g, '/'),
    '-vf', assFilter,
    '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
    '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-movflags', '+faststart',
    '-c:a', 'copy',
    path.relative(projDir, subReleasePath).replace(/\\/g, '/'),
  ], { cwd: projDir, env: bins.env });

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
