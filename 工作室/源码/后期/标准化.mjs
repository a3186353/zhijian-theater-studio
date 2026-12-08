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
import { buildAtempoChain } from './剪辑精修.mjs';
import { computeTimelineMediaDigest } from './编译与分流.mjs';

function loadManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return { schemaVersion: '1.0', entries: {} };
  try {
    return 读JSON(manifestPath);
  } catch {
    return { schemaVersion: '1.0', entries: {} };
  }
}

function saveManifest(manifestPath, manifest) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

function hasUsableCache(projDir, entry) {
  if (!entry?.outputRel || !entry?.outputSha256) return false;
  const abs = path.join(projDir, entry.outputRel);
  if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) return false;
  return 文件摘要(abs).sha256 === entry.outputSha256;
}

function buildVideoScaleFilter({ width, height, targetFps, srcFps, muted, retime, preTrim = null, srcTailPadSec = 0 }) {
  const filters = [];
  if (preTrim) {
    filters.push(`trim=start=${preTrim.start}:end=${preTrim.end}`, 'setpts=PTS-STARTPTS');
  }
  if (srcTailPadSec > 0) {
    filters.push(`tpad=stop_mode=clone:stop_duration=${srcTailPadSec.toFixed(6)}`);
  }
  if (muted && retime === 'smooth' && srcFps > 0 && Math.abs(srcFps - targetFps) > 0.05) {
    const ratio = (srcFps / targetFps).toFixed(6);
    filters.push(`setpts=PTS*${ratio}`);
  }
  filters.push(`fps=${targetFps}`);
  filters.push(`scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv`);
  filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`);
  filters.push('setsar=1');
  filters.push('format=yuv420p');
  filters.push('setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709');
  return filters.join(',');
}

const VIDEO_CACHE_KIND = 'video_v4_topaz_keep_audio_bt709_tv';

function findReusableUpscaledCache({
  projDir,
  manifest,
  srcSha256,
  trimStart,
  trimEnd,
  targetW,
  targetH,
  targetFps,
  muted,
  retime,
  expectedTimeScale = 1,
  allowMutedDiff = false,
}) {
  const normRetime = retime || 'preserve_sync';
  const candidates = [];
  for (const entry of Object.values(manifest.entries || {})) {
    if (
      entry?.kind === 'video'
      && entry.cacheKind === VIDEO_CACHE_KIND
      && entry.upscaledBy === 'topaz-prob4'
      && entry.srcSha256 === srcSha256
      && Number.isFinite(entry.trimStart)
      && Number.isFinite(entry.trimEnd)
      && entry.trimStart <= trimStart + 1e-4
      && entry.trimEnd >= trimEnd - 1e-4
      && entry.width === targetW
      && entry.height === targetH
      && entry.targetFps === targetFps
      && (entry.retime || 'preserve_sync') === normRetime
      && Math.abs(Number(entry.timeScale ?? 1) - expectedTimeScale) < 1e-4
      && (allowMutedDiff || Boolean(entry.muted) === Boolean(muted))
      && hasUsableCache(projDir, entry)
    ) {
      const sameMuted = Boolean(entry.muted) === Boolean(muted);
      const exactTrim = Math.abs(entry.trimStart - trimStart) < 1e-4 && Math.abs(entry.trimEnd - trimEnd) < 1e-4;
      const span = entry.trimEnd - entry.trimStart;
      candidates.push({ entry, sameMuted, exactTrim, span });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => (
    Number(b.sameMuted) - Number(a.sameMuted)
    || Number(b.exactTrim) - Number(a.exactTrim)
    || a.span - b.span
  ));
  return candidates[0].entry;
}

async function normalizeSingleVideo({
  projDir,
  cacheDir,
  manifest,
  shot,
  timeline,
  tier,
  forceUpscaleFlag = false,
  forceAll = false,
  forceShotIds = new Set(),
  bins,
  execFn = runExec,
  gpuLockPath,
}) {
  const v = shot.video;
  if (!v?.src) return { skipped: false, processed: false, missing: true };
  const srcAbs = path.resolve(projDir, v.src);
  if (!fs.existsSync(srcAbs) || fs.statSync(srcAbs).size === 0) {
    return { skipped: false, processed: false, missing: true, srcAbs };
  }

  const srcMeta = 文件摘要(srcAbs);
  const probe = probeMedia(bins.ffprobe, srcAbs, bins.env);
  if (!probe.hasVideo || probe.duration <= 0) {
    return { skipped: false, processed: false, missing: true, srcAbs, invalidReason: '无有效视频流' };
  }

  const targetW = Number(timeline.width || 1920);
  const targetH = Number(timeline.height || 1080);
  const targetFps = Number(timeline.fps || 24);
  const spdForTrim = Math.max(1, Number(v.speed ?? 1) || 1);
  const audioLead = !v.muted ? Math.max(0, Number(v.audioLeadSec ?? 0)) * spdForTrim : 0;
  const audioTail = !v.muted ? Math.max(0, Number(v.audioTailSec ?? 0)) * spdForTrim : 0;
  const rawVIn = Number(v.in ?? 0);
  if (v.out !== undefined && Number(v.out) <= rawVIn) {
    throw new Error(`镜头 ${shot.id} 视频裁切范围非法: out(${v.out}) <= in(${rawVIn})`);
  }
  const inSec = Math.max(0, rawVIn - audioLead);
  const outSec = Math.min(probe.duration, Number(v.out ?? probe.duration) + audioTail);
  const needWindowTrim = probe.duration - (outSec - inSec) > 4.0 && outSec > inSec;
  const trimStart = needWindowTrim
    ? Math.max(0, Number((Math.floor(Math.max(0, inSec - 0.5) * targetFps) / targetFps).toFixed(6)))
    : 0;
  const trimEnd = needWindowTrim
    ? Math.min(probe.duration, Number((Math.ceil(Math.min(probe.duration, outSec + 0.5) * targetFps) / targetFps).toFixed(6)))
    : probe.duration;
  const isLowRes = probe.width < targetW || probe.height < targetH;
  const isNativeTrue1080p = /(?:^|[\\/._-])(?:magi[-_]?2?|veo[-_]?3?)(?:[\\/._-]|$)|magi(?![cgn])|veo/iu.test(String(v.src || ''));
  const shouldForceUpscale = !isLowRes && tier === 'master' && (
    v.forceUpscale === true
    || forceShotIds.has(shot.id)
    || (forceAll && !isNativeTrue1080p)
    || (forceUpscaleFlag && !isNativeTrue1080p && probe.bitRate > 0 && probe.bitRate < 4_500_000)
  );
  const isSmoothRetime = Boolean(v.muted) && v.retime === 'smooth' && probe.fps > 0 && Math.abs(probe.fps - targetFps) > 0.05;
  const timeScale = isSmoothRetime ? Number((probe.fps / targetFps).toFixed(6)) : 1;
  let reusableTopazMutedDiff = null;
  if (tier === 'master') {
    const reused = findReusableUpscaledCache({
      projDir,
      manifest,
      srcSha256: srcMeta.sha256,
      trimStart,
      trimEnd,
      targetW,
      targetH,
      targetFps,
      muted: Boolean(v.muted),
      retime: v.retime || 'preserve_sync',
      expectedTimeScale: timeScale,
      allowMutedDiff: true,
    });
    if (reused) {
      if (Boolean(reused.muted) === Boolean(v.muted)) {
        return { skipped: true, processed: false, didTopaz: false, cacheKey: reused.cacheKey, entry: reused };
      }
      reusableTopazMutedDiff = reused;
    }
  }
  // 720p 的 keyPayload 不掺入 forceUpscale（保护已超分缓存）
  const effectiveTier = isLowRes
    ? tier
    : ((shouldForceUpscale || reusableTopazMutedDiff) ? 'master_force_upscale' : 'passthrough_norm');

  const keyPayload = {
    kind: VIDEO_CACHE_KIND,
    srcSha256: srcMeta.sha256,
    trimStart,
    trimEnd,
    trimMode: needWindowTrim ? 'filter_exact' : 'full',
    targetW,
    targetH,
    targetFps,
    muted: Boolean(v.muted),
    retime: v.retime || 'preserve_sync',
    tier: effectiveTier,
  };
  const cacheKey = SHA(JSON.stringify(keyPayload)).slice(0, 24);
  const existing = manifest.entries[cacheKey];
  if (hasUsableCache(projDir, existing)) {
    return { skipped: true, processed: false, didTopaz: false, cacheKey, entry: existing };
  }

  const outRel = `.pipeline-cache/media/v_${cacheKey}.mp4`;
  const outAbs = path.join(projDir, outRel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  // Reuse existing Topaz video stream via lossless -c:v copy when only `muted` changed (0 Topaz GPU runs)
  if (reusableTopazMutedDiff) {
    const reusedAbs = path.join(projDir, reusableTopazMutedDiff.outputRel);
    const keepAudio = !v.muted && probe.hasAudio;
    const remuxTmpAbs = path.join(
      projDir,
      '.pipeline-cache',
      'media',
      `.tmp_remux_${process.pid}_${Date.now()}_${cacheKey}.mp4`,
    );
    const remuxArgs = ['-y', '-hide_banner', '-i', reusedAbs];
    if (!keepAudio) {
      remuxArgs.push('-map', '0:v:0', '-c:v', 'copy', '-an', remuxTmpAbs);
    } else {
      const reusedStart = Number(reusableTopazMutedDiff.sourceOffset ?? reusableTopazMutedDiff.trimStart ?? 0);
      const reusedDur = Number(reusableTopazMutedDiff.duration || 0);
      const rawTrimEnd = Number(reusableTopazMutedDiff.trimEnd);
      const trimCap = (Number.isFinite(rawTrimEnd) && rawTrimEnd > reusedStart)
        ? Math.min(probe.duration, rawTrimEnd)
        : probe.duration;
      const endSec = reusedDur > 0 ? Math.min(trimCap, reusedStart + reusedDur) : trimCap;
      const afParts = [
        `atrim=start=${reusedStart.toFixed(6)}:end=${Math.max(reusedStart + 0.001, endSec).toFixed(6)}`,
        'asetpts=PTS-STARTPTS',
      ];
      if (reusedDur > 0) {
        afParts.push('apad=pad_dur=0.50', `atrim=0:${reusedDur.toFixed(6)}`);
      }
      remuxArgs.push(
        '-i', srcAbs,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy',
        '-af', afParts.join(','),
        '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k',
        remuxTmpAbs,
      );
    }
    try {
      await execFn(bins.ffmpeg, remuxArgs, { env: bins.env });
      fs.renameSync(remuxTmpAbs, outAbs);
    } finally {
      fs.rmSync(remuxTmpAbs, { force: true });
    }
    const outProbe = probeMedia(bins.ffprobe, outAbs, bins.env);
    const outSha = 文件摘要(outAbs).sha256;
    const entry = {
      kind: 'video',
      cacheKind: VIDEO_CACHE_KIND,
      shotId: shot.id,
      cacheKey,
      srcSha256: srcMeta.sha256,
      trimStart: reusableTopazMutedDiff.trimStart,
      trimEnd: reusableTopazMutedDiff.trimEnd,
      targetFps,
      muted: Boolean(v.muted),
      hasAudio: Boolean(outProbe.hasAudio),
      retime: v.retime || 'preserve_sync',
      outputRel: outRel,
      outputSha256: outSha,
      sourceOffset: reusableTopazMutedDiff.sourceOffset ?? reusableTopazMutedDiff.trimStart ?? 0,
      timeScale: reusableTopazMutedDiff.timeScale ?? timeScale,
      duration: outProbe.duration,
      width: outProbe.width,
      height: outProbe.height,
      fps: outProbe.fps,
      tier: effectiveTier,
      upscaledBy: 'topaz-prob4',
      upscaledFrom: reusableTopazMutedDiff.upscaledFrom ?? null,
    };
    manifest.entries[cacheKey] = entry;
    return { skipped: false, processed: true, didTopaz: false, cacheKey, entry };
  }

  let sourceForNorm = srcAbs;
  let tempUpscaledMov = null;
  const tmpOutAbs = path.join(path.dirname(outAbs), `.tmp_${process.pid}_${path.basename(outAbs)}`);
  let trimAppliedBeforeTopaz = false;
  let topazDroppedTailSec = 0;
  let topazAudioTrim = null;
  let topazExpectedDurSec = 0;
  let movProbeDuration = 0;

  try {
    if ((isLowRes || shouldForceUpscale) && tier === 'master') {
      if (!bins.topazFfmpeg || !fs.existsSync(bins.topazFfmpeg)) {
        throw new Error(`--档位 master 需要本机 Topaz Video AI ffmpeg.exe，但未找到: ${bins.topazFfmpeg || 'null'}`);
      }
      tempUpscaledMov = path.join(cacheDir, `tmp_tvai_${cacheKey}.mov`);
      const startFrame = needWindowTrim && probe.fps > 0 ? Math.round(trimStart * probe.fps) : 0;
      const endFrame = needWindowTrim && probe.fps > 0 ? Math.round(trimEnd * probe.fps) : 0;
      const expectedSrcFrames = needWindowTrim && probe.fps > 0
        ? Math.max(0, endFrame - startFrame)
        : (probe.videoFrames || 0);
      if (needWindowTrim) {
        topazAudioTrim = probe.fps > 0
          ? {
              start: Number((startFrame / probe.fps).toFixed(6)),
              end: Number((endFrame / probe.fps).toFixed(6)),
            }
          : { start: trimStart, end: trimEnd };
        topazExpectedDurSec = Math.max(0, Number((topazAudioTrim.end - topazAudioTrim.start).toFixed(6)));
      } else {
        topazExpectedDurSec = expectedSrcFrames > 0 && probe.fps > 0
          ? Number((expectedSrcFrames / probe.fps).toFixed(6))
          : probe.duration;
      }
      await withGpuSerialLock(gpuLockPath, `topaz:${shot.id}`, async () => {
        const topazPreTrim = needWindowTrim
          ? (probe.fps > 0
            ? `trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,`
            : `trim=start=${trimStart}:end=${trimEnd},setpts=PTS-STARTPTS,`)
          : '';
        // 假 1080p 进 tvai_up=scale=2 前必须先做等比 2/3 还原，防止直接扩成 4K 爆显存
        const preRestoreScale = !isLowRes && shouldForceUpscale
          ? 'scale=trunc(iw/3)*2:trunc(ih/3)*2:flags=area,'
          : '';
        trimAppliedBeforeTopaz = needWindowTrim;
        const topazArgs = [
          '-y', '-hide_banner',
          '-i', srcAbs,
          '-vf', `${topazPreTrim}${preRestoreScale}tvai_up=model=prob-4:scale=2:device=0:vram=0.9:download=0:estimate=0,scale=${targetW}:${targetH}:flags=lanczos`,
          '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le',
          '-an',
          tempUpscaledMov,
        ];
        await execFn(bins.topazFfmpeg, topazArgs, { env: bins.env });
      });
      const movProbe = probeMedia(bins.ffprobe, tempUpscaledMov, bins.env);
      movProbeDuration = movProbe.duration || 0;
      if (expectedSrcFrames > 0 && movProbe.videoFrames > 0) {
        const diffFrames = expectedSrcFrames - movProbe.videoFrames;
        if (diffFrames >= 1 && diffFrames <= 2) {
          topazDroppedTailSec = diffFrames / (probe.fps || targetFps);
        }
      }
      sourceForNorm = tempUpscaledMov;
    }

    const keepAudio = !v.muted && probe.hasAudio;
    const muxSourceAudio = Boolean(tempUpscaledMov && keepAudio);
    const ffArgs = ['-y', '-hide_banner', '-i', sourceForNorm];
    if (muxSourceAudio) {
      ffArgs.push('-i', srcAbs);
    }
    const applyFilterTrim = needWindowTrim && !trimAppliedBeforeTopaz;

    const vf = buildVideoScaleFilter({
      width: targetW,
      height: targetH,
      targetFps,
      srcFps: probe.fps,
      muted: Boolean(v.muted),
      retime: v.retime || 'preserve_sync',
      preTrim: applyFilterTrim ? { start: trimStart, end: trimEnd } : null,
      srcTailPadSec: topazDroppedTailSec,
    });
    if (muxSourceAudio) {
      ffArgs.push('-map', '0:v:0', '-map', '1:a:0');
    }
    ffArgs.push(
      '-vf', vf,
      '-c:v', 'libx264', '-profile:v', 'high', '-crf', '14', '-preset', 'fast',
      '-g', String(targetFps), '-keyint_min', String(targetFps),
      '-pix_fmt', 'yuv420p',
      '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    );

    if (!keepAudio) {
      ffArgs.push('-an');
    } else {
      const afParts = [];
      if (muxSourceAudio) {
        if (topazAudioTrim) {
          afParts.push(`atrim=start=${topazAudioTrim.start}:end=${topazAudioTrim.end}`, 'asetpts=PTS-STARTPTS');
        } else {
          afParts.push('asetpts=PTS-STARTPTS');
        }
        if (topazDroppedTailSec > 0) {
          const targetAudioDur = topazExpectedDurSec > 0
            ? topazExpectedDurSec
            : Number((movProbeDuration + topazDroppedTailSec).toFixed(6));
          afParts.push(`apad=pad_dur=${topazDroppedTailSec.toFixed(6)}`);
          if (targetAudioDur > 0) {
            afParts.push(`atrim=0:${targetAudioDur.toFixed(6)}`);
          }
        }
      } else if (applyFilterTrim) {
        afParts.push(`atrim=start=${trimStart}:end=${trimEnd}`, 'asetpts=PTS-STARTPTS');
      }
      if (afParts.length) {
        ffArgs.push('-af', afParts.join(','));
      }
      ffArgs.push('-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k');
    }
    ffArgs.push(tmpOutAbs);

    await execFn(bins.ffmpeg, ffArgs, { env: bins.env });
    fs.renameSync(tmpOutAbs, outAbs);
  } finally {
    if (fs.existsSync(tmpOutAbs)) {
      fs.rmSync(tmpOutAbs, { force: true });
    }
    if (tempUpscaledMov && fs.existsSync(tempUpscaledMov)) {
      fs.rmSync(tempUpscaledMov, { force: true });
    }
  }

  const outProbe = probeMedia(bins.ffprobe, outAbs, bins.env);
  const outSha = 文件摘要(outAbs).sha256;
  const usedTopaz = Boolean(tempUpscaledMov);
  const entry = {
    kind: 'video',
    cacheKind: VIDEO_CACHE_KIND,
    shotId: shot.id,
    cacheKey,
    srcSha256: srcMeta.sha256,
    trimStart,
    trimEnd,
    targetFps,
    muted: Boolean(v.muted),
    hasAudio: Boolean(outProbe.hasAudio),
    retime: v.retime || 'preserve_sync',
    outputRel: outRel,
    outputSha256: outSha,
    sourceOffset: topazAudioTrim ? topazAudioTrim.start : trimStart,
    timeScale,
    duration: outProbe.duration,
    width: outProbe.width,
    height: outProbe.height,
    fps: outProbe.fps,
    tier: effectiveTier,
    ...(usedTopaz ? { upscaledBy: 'topaz-prob4' } : {}),
    upscaledFrom: usedTopaz ? `${probe.width}x${probe.height}${shouldForceUpscale ? '(soft->2/3)' : ''}` : null,
  };
  manifest.entries[cacheKey] = entry;
  return { skipped: false, processed: true, didTopaz: usedTopaz, cacheKey, entry };
}

async function normalizeSingleAudio({ projDir, manifest, item, role, bins }) {
  if (!item?.src) return { skipped: false, processed: false, missing: true };
  const srcAbs = path.resolve(projDir, item.src);
  if (!fs.existsSync(srcAbs) || fs.statSync(srcAbs).size === 0) {
    return { skipped: false, processed: false, missing: true, srcAbs };
  }

  const srcMeta = 文件摘要(srcAbs);
  const probe = probeMedia(bins.ffprobe, srcAbs, bins.env);
  if (!probe.hasAudio || probe.duration <= 0) {
    return { skipped: false, processed: false, missing: true, srcAbs };
  }

  const inSec = Math.max(0, Number(item.in ?? 0));
  if (item.out !== undefined && Number(item.out) <= inSec) {
    throw new Error(`音频 ${item.id || item.src} 裁切范围非法: out(${item.out}) <= in(${inSec})`);
  }
  const outSec = Math.min(probe.duration, Number(item.out ?? probe.duration));
  const speed = Number(item.speed ?? 1) || 1;
  const autoLevel = Boolean(item.autoLevel);

  const keyPayload = {
    kind: 'audio_v1',
    srcSha256: srcMeta.sha256,
    inSec,
    outSec,
    speed,
    autoLevel,
    role,
  };
  const cacheKey = SHA(JSON.stringify(keyPayload)).slice(0, 24);
  const existing = manifest.entries[cacheKey];
  if (hasUsableCache(projDir, existing)) {
    return { skipped: true, processed: false, cacheKey, entry: existing };
  }

  const outRel = `.pipeline-cache/media/a_${cacheKey}.wav`;
  const outAbs = path.join(projDir, outRel);
  const tmpOutAbs = `${outAbs}.tmp.${process.pid}.wav`;
  const tmpLeveled = `${outAbs}.lvl.${process.pid}.wav`;
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  const afParts = [];
  if (Math.abs(speed - 1) > 0.001) {
    afParts.push(...buildAtempoChain(speed));
  }

  const rawArgs = [
    '-y', '-hide_banner',
    '-ss', String(inSec),
    ...(outSec > inSec ? ['-to', String(outSec)] : []),
    '-i', srcAbs,
    ...(afParts.length ? ['-af', afParts.join(',')] : []),
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
    tmpOutAbs,
  ];
  let loud = null;
  try {
    await runExec(bins.ffmpeg, rawArgs, { env: bins.env });
    loud = await measureLoudnessAsync(bins.ffmpeg, tmpOutAbs, bins.env);
    if (autoLevel && loud.integratedLufs !== null && Number.isFinite(loud.integratedLufs) && loud.integratedLufs > -50) {
      const gainDb = Math.max(-18, Math.min(18, -16.0 - loud.integratedLufs));
      if (Math.abs(gainDb) > 0.4) {
        await runExec(bins.ffmpeg, [
          '-y', '-hide_banner',
          '-i', tmpOutAbs,
          '-af', `volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.891:level=disabled`,
          '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
          tmpLeveled,
        ], { env: bins.env });
        fs.renameSync(tmpLeveled, tmpOutAbs);
        loud = await measureLoudnessAsync(bins.ffmpeg, tmpOutAbs, bins.env);
      }
    }
    fs.renameSync(tmpOutAbs, outAbs);
  } finally {
    if (fs.existsSync(tmpOutAbs)) fs.rmSync(tmpOutAbs, { force: true });
    if (fs.existsSync(tmpLeveled)) fs.rmSync(tmpLeveled, { force: true });
  }

  const outProbe = probeMedia(bins.ffprobe, outAbs, bins.env);
  const outSha = 文件摘要(outAbs).sha256;
  const entry = {
    kind: 'audio',
    id: item.id || path.basename(item.src),
    role,
    cacheKey,
    outputRel: outRel,
    outputSha256: outSha,
    duration: outProbe.duration,
    sampleRate: outProbe.sampleRate,
    channels: outProbe.channels,
    integratedLufs: loud.integratedLufs,
    truePeakDb: loud.truePeakDb,
  };
  manifest.entries[cacheKey] = entry;
  return { skipped: false, processed: true, cacheKey, entry };
}

/**
 * Normalize all video and audio assets referenced by `timeline.json` with SHA-256 skip cache and serial GPU lock.
 */
export async function 标准化媒体(ctx, req = {}) {
  const bins = resolveMediaBinaries(req._bins);
  const execFn = req._runExec || runExec;
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'));
  const timelinePath = path.join(projDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);

  const tier = req.档位 === 'master' ? 'master' : 'preview';
  const rawForceShots = String(req.强制超分镜头 ?? '').trim();
  const forceAll = rawForceShots.toLowerCase() === 'all';
  const forceShotIds = new Set(
    rawForceShots && !forceAll
      ? rawForceShots.split(/[,，\s]+/u).map(s => s.trim()).filter(Boolean)
      : [],
  );
  const forceUpscaleFlag = Boolean(req.强制超分) && !rawForceShots;
  const timeline = 读JSON(timelinePath);
  const cacheDir = path.join(projDir, '.pipeline-cache');
  const manifestPath = path.join(cacheDir, 'manifest.json');
  const manifest = loadManifest(manifestPath);
  const gpuLockPath = getDefaultGpuLockPath();

  const stats = {
    视频处理数: 0,
    视频跳过数: 0,
    音频处理数: 0,
    音频跳过数: 0,
    缺失文件数: 0,
    超分片段数: 0,
  };
  const resolvedRefs = { videos: {}, audios: {} };

  for (const shot of timeline.shots || []) {
    if (shot.mode !== 'defect' && shot.status !== 'defect' && shot.video?.src) {
      const res = await normalizeSingleVideo({
        projDir,
        cacheDir,
        manifest,
        shot,
        timeline,
        tier,
        forceUpscaleFlag,
        forceAll,
        forceShotIds,
        bins,
        execFn,
        gpuLockPath,
      });
      if (res.missing) stats.缺失文件数++;
      else {
        if (res.skipped) stats.视频跳过数++;
        if (res.processed) {
          stats.视频处理数++;
          if (res.didTopaz) stats.超分片段数++;
        }
        resolvedRefs.videos[shot.id] = res.entry;
      }
    }

    if (shot.voice?.src) {
      const res = await normalizeSingleAudio({
        projDir, manifest, item: shot.voice, role: shot.voice.track || 'vo_main', bins,
      });
      if (res.missing) stats.缺失文件数++;
      else {
        if (res.skipped) stats.音频跳过数++;
        if (res.processed) stats.音频处理数++;
        resolvedRefs.audios[shot.voice.id || `${shot.id}_voice`] = res.entry;
      }
    }
  }

  for (const [bucket, items] of Object.entries(timeline.audioTracks || {})) {
    for (const item of items || []) {
      if (!item?.src) continue;
      const res = await normalizeSingleAudio({
        projDir, manifest, item, role: item.track || bucket, bins,
      });
      if (res.missing) stats.缺失文件数++;
      else {
        if (res.skipped) stats.音频跳过数++;
        if (res.processed) stats.音频处理数++;
        resolvedRefs.audios[item.id || `${bucket}_${item.src}`] = res.entry;
      }
    }
  }

  manifest.lastTier = tier;
  manifest.lastTimelineSha256 = 文件摘要(timelinePath).sha256;
  manifest.lastMediaDigest = computeTimelineMediaDigest(projDir, timeline, ctx?.dir);
  manifest.resolvedRefs = resolvedRefs;
  saveManifest(manifestPath, manifest);

  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: projDir,
    档位: tier,
    统计: stats,
    缓存清单: manifestPath,
  };
}
