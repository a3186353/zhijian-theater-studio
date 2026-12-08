import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { 本地路径 } from '../存储.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Resolve a target directory from a project-relative path or an absolute path.
 */
export function resolveTargetDir(ctx, rawPath, fallbackRel) {
  if (!rawPath) return 本地路径(ctx.dir, fallbackRel);
  return path.isAbsolute(rawPath) ? path.resolve(rawPath) : 本地路径(ctx.dir, rawPath);
}

/**
 * Return the canonical workspace-wide GPU serial lock file path.
 */
export function getDefaultGpuLockPath() {
  return path.join(REPO_ROOT, '工作室', '缓存', '.gpu-render.lock');
}

const DEFAULT_RUNTIME_FFMPEG_DIR = process.env.OPENFILM_FFMPEG_DIR || 'D:\\openfilm\\resources\\runtime\\ffmpeg';
const DEFAULT_TOPAZ_FFMPEG = process.env.TOPAZ_FFMPEG || 'C:\\Program Files\\Topaz Labs LLC\\Topaz Video AI BETA\\ffmpeg.exe';
const DEFAULT_TOPAZ_MODELS_DIR = process.env.TOPAZ_MODELS_DIR || 'C:\\ProgramData\\Topaz Labs LLC\\Topaz Video AI BETA\\models';

/**
 * Resolve local media binaries (`ffmpeg`, `ffprobe`, `topazFfmpeg`, `openfilm`) and runtime PATH.
 * @param {object} [overrides]
 */
export function resolveMediaBinaries(overrides = {}) {
  const runtimeDir = overrides.runtimeDir ?? DEFAULT_RUNTIME_FFMPEG_DIR;
  const runtimeFfmpeg = path.join(runtimeDir, 'ffmpeg.exe');
  const runtimeFfprobe = path.join(runtimeDir, 'ffprobe.exe');
  const ffmpeg = overrides.ffmpeg ?? (fs.existsSync(runtimeFfmpeg) ? runtimeFfmpeg : 'ffmpeg');
  const ffprobe = overrides.ffprobe ?? (fs.existsSync(runtimeFfprobe) ? runtimeFfprobe : 'ffprobe');
  const topazFfmpeg = overrides.topazFfmpeg ?? (fs.existsSync(DEFAULT_TOPAZ_FFMPEG) ? DEFAULT_TOPAZ_FFMPEG : null);
  const topazModelsDir = overrides.topazModelsDir ?? DEFAULT_TOPAZ_MODELS_DIR;
  const pathSep = process.platform === 'win32' ? ';' : ':';
  const envPath = fs.existsSync(runtimeDir)
    ? `${runtimeDir}${pathSep}${process.env.PATH || ''}`
    : (process.env.PATH || '');

  return {
    runtimeDir,
    ffmpeg,
    ffprobe,
    topazFfmpeg,
    topazModelsDir,
    openfilmCmd: overrides.openfilmCmd ?? (process.platform === 'win32' ? 'cmd' : 'npx'),
    openfilmArgsPrefix: overrides.openfilmArgsPrefix ?? (process.platform === 'win32' ? ['/c', 'npx', '-y', 'openfilm@latest'] : ['-y', 'openfilm@latest']),
    env: {
      ...process.env,
      PATH: envPath,
      TVAI_MODEL_DIR: topazModelsDir,
      TVAI_MODEL_DATA_DIR: topazModelsDir,
    },
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Acquire an inter-process GPU serial lock file (atomic write + hardlink/wx) so Topaz upscaling and OpenFilm WebGL never contend for VRAM.
 */
export async function withGpuSerialLock(
  lockFilePath,
  taskName,
  asyncFn,
  { pollMs = 200, timeoutMs = 1800000, staleMs = 1800000 } = {},
) {
  fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const lockToken = crypto.randomUUID();
  let acquired = false;

  while (!acquired) {
    const tmpPath = `${lockFilePath}.${process.pid}.${lockToken}.tmp`;
    const payload = JSON.stringify({
      pid: process.pid,
      token: lockToken,
      taskName,
      startedAt: new Date().toISOString(),
    });
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      try {
        fs.linkSync(tmpPath, lockFilePath);
      } catch (linkErr) {
        if (linkErr?.code === 'EXDEV' || linkErr?.code === 'ENOTSUP' || linkErr?.code === 'ENOSYS') {
          const fd = fs.openSync(lockFilePath, 'wx');
          try {
            fs.writeFileSync(fd, payload, 'utf8');
          } finally {
            fs.closeSync(fd);
          }
        } else {
          throw linkErr;
        }
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      let observedText = null;
      try {
        observedText = fs.readFileSync(lockFilePath, 'utf8');
        const trimmed = observedText.trim();
        if (trimmed) {
          const raw = JSON.parse(trimmed);
          const pidAlive = isProcessAlive(Number(raw?.pid));
          const startedAtMs = raw?.startedAt ? Date.parse(raw.startedAt) : NaN;
          const ageMs = Number.isFinite(startedAtMs)
            ? (Date.now() - startedAtMs)
            : (Date.now() - fs.statSync(lockFilePath).mtimeMs);
          if (!pidAlive || ageMs > staleMs) {
            stale = true;
          }
        } else {
          // Empty lock file: treat as writer-in-progress unless its file mtime already exceeded staleMs
          const st = fs.statSync(lockFilePath);
          if (Date.now() - st.mtimeMs > staleMs) {
            stale = true;
          }
        }
      } catch (readErr) {
        if (readErr?.code === 'ENOENT') {
          continue;
        }
        // Parse failure or transient read error: treat as writer-in-progress unless file age exceeded staleMs
        try {
          const st = fs.statSync(lockFilePath);
          if (Date.now() - st.mtimeMs > staleMs) {
            stale = true;
          }
        } catch (statErr) {
          if (statErr?.code === 'ENOENT') continue;
        }
      }
      if (stale) {
        let stillSame = true;
        if (observedText !== null) {
          try {
            stillSame = fs.readFileSync(lockFilePath, 'utf8') === observedText;
          } catch (cmpErr) {
            if (cmpErr?.code === 'ENOENT') stillSame = false;
          }
        }
        if (stillSame) {
          try {
            fs.rmSync(lockFilePath, { force: true });
          } catch (rmErr) {
            if (rmErr?.code !== 'ENOENT' && rmErr?.code !== 'EPERM' && rmErr?.code !== 'EBUSY') {
              throw rmErr;
            }
          }
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待 GPU 串行锁超时 (${timeoutMs}ms): ${lockFilePath}`);
      }
      await new Promise(resolve => setTimeout(resolve, pollMs));
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  try {
    return await asyncFn();
  } finally {
    try {
      const current = JSON.parse(fs.readFileSync(lockFilePath, 'utf8'));
      if (current?.token === lockToken) {
        fs.rmSync(lockFilePath, { force: true });
      }
    } catch {
      // Missing, unreadable, or being rewritten by another owner: never delete blindly
    }
  }
}

function parseRational(raw) {
  if (!raw || raw === '0/0') return { num: 0, den: 1, value: 0 };
  const parts = String(raw).split('/');
  const num = Number(parts[0]);
  const den = parts.length > 1 ? Number(parts[1]) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return { num: 0, den: 1, value: 0 };
  return { num, den, value: num / den };
}

/**
 * Probe video/audio stream metadata with ffprobe.
 */
export function probeMedia(ffprobeBin, filePath, env = process.env) {
  const stdout = execFileSync(ffprobeBin, [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ], { encoding: 'utf8', env, timeout: 15000, windowsHide: true });

  const info = JSON.parse(stdout || '{}');
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const v = streams.find(s => s.codec_type === 'video') || null;
  const a = streams.find(s => s.codec_type === 'audio') || null;
  const fpsInfo = parseRational(v?.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v?.r_frame_rate);
  const formatDur = Number(info.format?.duration);
  const streamDur = Number(v?.duration ?? a?.duration);
  const duration = Number.isFinite(formatDur) && formatDur > 0
    ? formatDur
    : (Number.isFinite(streamDur) ? streamDur : 0);

  return {
    duration,
    bitRate: Number(info.format?.bit_rate) || 0,
    hasVideo: Boolean(v),
    width: v ? Number(v.width) || 0 : 0,
    height: v ? Number(v.height) || 0 : 0,
    fps: fpsInfo.value,
    fpsRaw: v?.r_frame_rate || '',
    fpsNum: fpsInfo.num,
    fpsDen: fpsInfo.den,
    pixFmt: v?.pix_fmt || '',
    colorRange: v?.color_range || 'unknown',
    colorSpace: v?.color_space || 'unknown',
    colorPrimaries: v?.color_primaries || 'unknown',
    colorTransfer: v?.color_transfer || 'unknown',
    videoStartTime: v && Number.isFinite(Number(v.start_time)) ? Number(v.start_time) : 0,
    videoDuration: v && Number.isFinite(Number(v.duration)) ? Number(v.duration) : 0,
    videoFrames: v && Number.isFinite(Number(v.nb_frames)) ? Number(v.nb_frames) : 0,
    hasAudio: Boolean(a),
    audioCodec: a?.codec_name || '',
    sampleRate: a ? Number(a.sample_rate) || 0 : 0,
    channels: a ? Number(a.channels) || 0 : 0,
  };
}

/**
 * Async version of `ebur128` measurement (captures stderr cleanly without throwing).
 */
export async function measureLoudnessAsync(ffmpegBin, filePath, env = process.env) {
  const { stdout, stderr } = await execFileAsync(ffmpegBin, [
    '-hide_banner',
    '-i', filePath,
    '-af', 'ebur128=peak=true',
    '-f', 'null', '-',
  ], { encoding: 'utf8', env, maxBuffer: 8 * 1024 * 1024 });
  return parseEbur128Output(`${stdout || ''}\n${stderr || ''}`);
}

function parseEbur128Output(text) {
  const summaryIdx = text.lastIndexOf('Summary:');
  const target = summaryIdx >= 0 ? text.slice(summaryIdx) : text;
  const iMatch = target.match(/I:\s+([-\d.]+)\s+LUFS/);
  const tpMatch = target.match(/Peak:\s+([-\d.]+)\s+dBFS/);
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    truePeakDb: tpMatch ? Number(tpMatch[1]) : null,
  };
}

/**
 * Run an external binary asynchronously with detailed error diagnostics.
 */
export async function runExec(bin, args, { cwd, env } = {}) {
  try {
    return await execFileAsync(bin, args, {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const detail = [err.message, err.stderr, err.stdout].filter(Boolean).join('\n');
    throw new Error(`命令执行失败 (${path.basename(bin)}): ${detail.slice(0, 1200)}`);
  }
}

/**
 * Snap seconds onto an exact integer frame grid to prevent floating-point drift.
 */
export function snapToFrame(sec, fps = 24) {
  const frames = Math.max(0, Math.round(Number(sec || 0) * fps));
  return Number((frames / fps).toFixed(6));
}

/**
 * Locate static `NotoSansSC-Bold.ttf` in workspace/project folders, with local static `.ttf` system fallbacks for clean git clones.
 */
export function findStaticNotoBoldFont(studioRoot, projectDir) {
  const roots = [studioRoot, REPO_ROOT].filter(Boolean);
  const winFontsDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const projectOpenFilmFonts = [];
  if (projectDir) {
    const ofBase = path.join(projectDir, '交付', 'OpenFilm工程');
    if (fs.existsSync(ofBase)) {
      for (const ent of fs.readdirSync(ofBase, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (ent.isDirectory()) {
          projectOpenFilmFonts.push(path.join(ofBase, ent.name, 'fonts', 'NotoSansSC-Bold.ttf'));
        }
      }
    }
  }
  const candidates = [
    ...projectOpenFilmFonts,
    projectDir && path.join(projectDir, '素材', '字体', 'NotoSansSC-Bold.ttf'),
    ...roots.map(r => path.join(r, '素材库', '字体', 'NotoSansSC-Bold.ttf')),
    // Clean-clone fallback: static .ttf fonts installed on host OS (avoid variable fonts & .ttc)
    path.join(winFontsDir, 'NotoSansSC-Bold.ttf'),
    path.join(winFontsDir, 'msyhbd.ttf'),
    path.join(winFontsDir, 'simhei.ttf'),
    path.join(winFontsDir, 'simsunb.ttf'),
    path.join(winFontsDir, 'arialbd.ttf'),
    '/usr/share/fonts/truetype/noto/NotoSansSC-Bold.ttf',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).size > 0) return p;
  }
  return null;
}
