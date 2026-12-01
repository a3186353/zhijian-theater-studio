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

function mergeOverlayWindows(specs, gapSec = 0.5) {
  if (!specs.length) return [];
  const sorted = specs
    .map(w => ({ start: Math.max(0, Number(w.start)), end: Number(w.end) }))
    .filter(w => w.end > w.start)
    .sort((a, b) => a.start - b.start);
  if (!sorted.length) return [];

  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur.start <= prev.end + gapSec) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

async function renderOverlayAlphaWindows({ projDir, plan, bins, gpuLockPath }) {
  const windows = mergeOverlayWindows(plan.overlayRenderSpecs || []);
  if (!windows.length || !(plan.overlayPages || []).length) {
    return { renderedMovs: [], cacheHits: 0, renderedCount: 0 };
  }

  const cacheAlphaDir = path.join(projDir, '.pipeline-cache', 'alpha');
  const stageDir = path.join(projDir, '.pipeline-cache', 'ui-stage');
  fs.mkdirSync(cacheAlphaDir, { recursive: true });

  const fontAbs = path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf');
  const fontSha = fs.existsSync(fontAbs) ? 文件摘要(fontAbs).sha256 : 'no-font';
  const pagesKey = (plan.overlayPages || []).map(p => `${p.id}:${p.pageHash}`).join('|');
  const renderedMovs = [];
  let cacheHits = 0;
  let renderedCount = 0;

  for (const w of windows) {
    const winKey = SHA(JSON.stringify({ pagesKey, fontSha, start: w.start, end: w.end, fps: plan.fps })).slice(0, 20);
    const outMov = path.join(cacheAlphaDir, `hud_${winKey}.mov`);

    if (fs.existsSync(outMov) && fs.statSync(outMov).size > 0) {
      cacheHits++;
      renderedMovs.push({ ...w, movPath: outMov, cached: true });
      continue;
    }

    await withGpuSerialLock(gpuLockPath, `openfilm_alpha:${winKey}`, async () => {
      if (fs.existsSync(outMov) && fs.statSync(outMov).size > 0) {
        cacheHits++;
        renderedMovs.push({ ...w, movPath: outMov, cached: true });
        return;
      }

      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(stageDir, 'pages'), { recursive: true });
      fs.mkdirSync(path.join(stageDir, 'fonts'), { recursive: true });
      if (fs.existsSync(fontAbs)) {
        fs.copyFileSync(fontAbs, path.join(stageDir, 'fonts', 'NotoSansSC-Bold.ttf'));
      }
      for (const p of plan.overlayPages) {
        fs.copyFileSync(path.join(projDir, p.src), path.join(stageDir, p.src));
      }
      // Copy static image/assets referenced by parallax pages if present
      const assetsSrc = path.join(projDir, 'assets');
      if (fs.existsSync(assetsSrc)) {
        const stageAssets = path.join(stageDir, 'assets');
        fs.mkdirSync(stageAssets, { recursive: true });
        for (const f of fs.readdirSync(assetsSrc)) {
          if (/\.(png|jpe?g|webp|svg)$/iu.test(f)) {
            fs.copyFileSync(path.join(assetsSrc, f), path.join(stageAssets, f));
          }
        }
      }

      const stageHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=${plan.width}, height=${plan.height}"></head>
<body>
<section id="layer_overlays">
${plan.overlayPages.map(p => `  <iframe id="${p.id}" src="${p.src}" at="0.000"></iframe>`).join('\n')}
</section>
</body></html>
`;
      fs.writeFileSync(path.join(stageDir, 'film.html'), stageHtml, 'utf8');

      const rangeArg = `${w.start.toFixed(3)}-${w.end.toFixed(3)}`;
      await runExec(
        bins.openfilmCmd,
        [
          ...bins.openfilmArgsPrefix,
          'render', rangeArg,
          '--alpha', '--fps', String(plan.fps), '--workers', '1',
          '--out', outMov,
        ],
        { cwd: stageDir, env: bins.env },
      );

      fs.rmSync(path.join(stageDir, '.openfilm'), { recursive: true, force: true });
      renderedCount++;
      renderedMovs.push({ ...w, movPath: outMov, cached: false });
    });
  }

  return { renderedMovs, cacheHits, renderedCount };
}

async function buildConcatVideoBase({ projDir, plan, bins }) {
  const segDir = path.join(projDir, '.pipeline-cache', 'concat_segs');
  fs.mkdirSync(segDir, { recursive: true });
  const concatLines = [];

  for (let i = 0; i < plan.solvedShots.length; i++) {
    const s = plan.solvedShots[i];
    const segPrefix = `seg_${String(i).padStart(3, '0')}_`;
    const segKey = SHA(JSON.stringify({
      sha: 文件摘要(s.absVideoPath).sha256,
      clipIn: s.clipIn,
      clipOut: s.clipOut,
      duration: s.duration,
      speed: s.speed,
      fps: plan.fps,
    })).slice(0, 16);
    const stampedName = `${segPrefix}${segKey}.mp4`;
    const stampedPath = path.join(segDir, stampedName);

    if (!fs.existsSync(stampedPath) || fs.statSync(stampedPath).size === 0) {
      const ptsSpeed = Math.abs(s.speed - 1) > 0.001 ? `setpts=PTS/${s.speed},` : '';
      const vf = `${ptsSpeed}fps=${plan.fps},scale=${plan.width}:${plan.height}:flags=lanczos,setsar=1,format=yuv420p`;
      await runExec(bins.ffmpeg, [
        '-y', '-hide_banner',
        '-ss', s.clipIn.toFixed(3),
        '-to', s.clipOut.toFixed(3),
        '-i', s.absVideoPath,
        '-t', s.duration.toFixed(3),
        '-vf', vf,
        '-c:v', 'libx264', '-profile:v', 'high', '-crf', '13', '-preset', 'fast',
        '-g', String(plan.fps), '-pix_fmt', 'yuv420p',
        '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
        '-an',
        stampedPath,
      ], { env: bins.env });
    }
    for (const f of fs.readdirSync(segDir)) {
      if (f.startsWith(segPrefix) && f !== stampedName) {
        fs.rmSync(path.join(segDir, f), { force: true });
      }
    }
    const normSlash = stampedPath.replace(/\\/g, '/').replace(/'/g, "'\\''");
    concatLines.push(`file '${normSlash}'`);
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

  if (!events.length) {
    await runExec(bins.ffmpeg, [
      '-y', '-hide_banner',
      '-f', 'lavfi', '-i', `anullsrc=channel_layout=stereo:sample_rate=48000`,
      '-t', plan.totalDuration.toFixed(3),
      '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
      outAudioWav,
    ], { env: bins.env });
    return { outAudioWav, loudness: { integratedLufs: null, truePeakDb: null } };
  }

  const args = ['-y', '-hide_banner'];
  args.push('-f', 'lavfi', '-t', plan.totalDuration.toFixed(3), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');

  const filterParts = [];
  const mixLabels = ['[0:a]'];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const idx = i + 1;
    args.push('-ss', Number(ev.in || 0).toFixed(3));
    if (ev.out > ev.in) args.push('-to', Number(ev.out).toFixed(3));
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
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,atrim=0:${plan.totalDuration.toFixed(3)},alimiter=limit=0.891:level=disabled[aout]`
  );
  args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', outAudioWav);
  await runExec(bins.ffmpeg, args, { env: bins.env });

  let loudness = await measureLoudnessAsync(bins.ffmpeg, outAudioWav, bins.env);
  const targetLufs = Number(plan.loudnessTargetLufs ?? -14);
  if (loudness.integratedLufs !== null && Number.isFinite(loudness.integratedLufs) && loudness.integratedLufs > -50) {
    const delta = targetLufs - loudness.integratedLufs;
    if (Math.abs(delta) > 0.3) {
      const leveledWav = outAudioWav + '.lufs.wav';
      const clampedGain = Math.max(-18, Math.min(18, delta));
      await runExec(bins.ffmpeg, [
        '-y', '-hide_banner',
        '-i', outAudioWav,
        '-af', `volume=${clampedGain.toFixed(2)}dB,alimiter=limit=0.891:level=disabled`,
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
  if (
    !existingManifest
    || existingManifest.lastTimelineSha256 !== curTimelineSha
    || (tier === 'master' && existingManifest.lastTier !== 'master')
  ) {
    await 标准化媒体(ctx, { ...req, 工程: projDir, 档位: tier });
  }
  if (!existingPlan || existingPlan.timelineSha256 !== curTimelineSha) {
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

  // 3. Composite alpha overlays + audio into CRF 15 clean master
  const compArgs = ['-y', '-hide_banner', '-i', baseVideoMp4];
  for (const ov of overlayRes.renderedMovs) {
    compArgs.push('-i', ov.movPath);
  }
  compArgs.push('-i', outAudioWav);

  const audioInputIdx = overlayRes.renderedMovs.length + 1;
  if (overlayRes.renderedMovs.length === 0) {
    compArgs.push(
      '-map', '0:v:0', '-map', `${audioInputIdx}:a:0`,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k',
      cleanMasterPath,
    );
  } else {
    const filters = [];
    let prevLabel = '0:v';
    overlayRes.renderedMovs.forEach((ov, idx) => {
      const inIdx = idx + 1;
      const prepLabel = `ovp${idx}`;
      const outLabel = idx === overlayRes.renderedMovs.length - 1 ? 'vout' : `vx${idx}`;
      filters.push(`[${inIdx}:v]setpts=PTS-STARTPTS+${ov.start.toFixed(3)}/TB[${prepLabel}]`);
      filters.push(
        `[${prevLabel}][${prepLabel}]overlay=0:0:eof_action=pass:enable='between(t,${ov.start.toFixed(3)},${ov.end.toFixed(3)})'[${outLabel}]`
      );
      prevLabel = outLabel;
    });
    filters.push('[vout]format=yuv420p[vfinal]');
    compArgs.push(
      '-filter_complex', filters.join(';'),
      '-map', '[vfinal]', '-map', `${audioInputIdx}:a:0`,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '15', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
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
    '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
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
        [...bins.openfilmArgsPrefix, 'look', '--full', cleanMasterPath],
        { cwd: projDir, env: bins.env },
      );
      lookChecked = true;
    });
  }

  // Clean .openfilm cache residue
  fs.rmSync(path.join(projDir, '.openfilm', 'cache'), { recursive: true, force: true });

  const masterProbe = probeMedia(bins.ffprobe, cleanMasterPath, bins.env);
  const subProbe = probeMedia(bins.ffprobe, subReleasePath, bins.env);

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
  const renderRes = await 渲染时间线(ctx, req);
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
