import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { 安全输出路径, 本地路径 } from '../存储.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Resolve a target directory from a project-relative path or an absolute path.
 */
export function resolveTargetDir(ctx, rawPath, fallbackRel, { writable = false } = {}) {
  const cleaned = String(rawPath ?? '').trim();
  const target = !cleaned ? 本地路径(ctx.dir, fallbackRel)
    : writable ? 安全输出路径(ctx?.dir, cleaned)
    : path.isAbsolute(cleaned) ? path.resolve(cleaned) : 本地路径(ctx.dir, cleaned);
  if (writable) assertOpenFilmWritable(target);
  return target;
}

export function assertOpenFilmWritable(projDir) {
  const target = path.resolve(projDir);
  if (target.split(/[\\/]/u).some(part => /定稿|正式|冻结快照/u.test(part))) {
    throw new Error(`OpenFilm 归档工程只读，请使用工作副本：${projDir}`);
  }
  for (let dir = target; ; dir = path.dirname(dir)) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`OpenFilm 工程路径经过链接：${dir}`);
    if (dir === path.dirname(dir)) break;
  }
  return target;
}

/**
 * Return the canonical workspace-wide GPU serial lock file path.
 */
export function getDefaultGpuLockPath() {
  return path.join(REPO_ROOT, '工作室', '缓存', '临时文件', '.gpu-render.lock');
}

export const DEFAULT_OPENFILM_PKG_SPEC = 'openfilm@0.5.5';
const DEFAULT_RUNTIME_FFMPEG_DIR = process.env.OPENFILM_FFMPEG_DIR || 'D:\\openfilm\\resources\\runtime\\ffmpeg';
const DEFAULT_TOPAZ_FFMPEG = process.env.TOPAZ_FFMPEG || 'C:\\Program Files\\Topaz Labs LLC\\Topaz Video AI BETA\\ffmpeg.exe';
const DEFAULT_TOPAZ_MODELS_DIR = process.env.TOPAZ_MODELS_DIR || 'C:\\ProgramData\\Topaz Labs LLC\\Topaz Video AI BETA\\models';

/**
 * Resolve local media binaries (`ffmpeg`, `ffprobe`, `topazFfmpeg`, `openfilm`) and runtime PATH.
 * @param {object} [overrides]
 */
export function resolveMediaBinaries(overrides = {}) {
  const runtimeDir = overrides.runtimeDir ?? (process.env.OPENFILM_FFMPEG_DIR || DEFAULT_RUNTIME_FFMPEG_DIR);
  const envFfmpeg = process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH) ? process.env.FFMPEG_PATH : null;
  const envFfprobe = process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH) ? process.env.FFPROBE_PATH : null;
  const runtimeFfmpeg = path.join(runtimeDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const runtimeFfprobe = path.join(runtimeDir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const ffmpeg = overrides.ffmpeg ?? envFfmpeg ?? (fs.existsSync(runtimeFfmpeg) ? runtimeFfmpeg : 'ffmpeg');
  const ffprobe = overrides.ffprobe ?? envFfprobe ?? (fs.existsSync(runtimeFfprobe) ? runtimeFfprobe : 'ffprobe');
  const topazFfmpeg = overrides.topazFfmpeg ?? (fs.existsSync(DEFAULT_TOPAZ_FFMPEG) ? DEFAULT_TOPAZ_FFMPEG : null);
  const topazModelsDir = overrides.topazModelsDir ?? DEFAULT_TOPAZ_MODELS_DIR;
  const pathSep = process.platform === 'win32' ? ';' : ':';
  const envPath = fs.existsSync(runtimeDir)
    ? `${runtimeDir}${pathSep}${process.env.PATH || ''}`
    : (process.env.PATH || '');

  const openfilmPkgSpec = overrides.openfilmPkgSpec || process.env.OPENFILM_PKG_SPEC || DEFAULT_OPENFILM_PKG_SPEC;
  const nodeDir = path.dirname(process.execPath);
  const npxCliJs = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  const hasDirectNpxCli = process.platform === 'win32' && fs.existsSync(npxCliJs);
  return {
    runtimeDir,
    ffmpeg,
    ffprobe,
    topazFfmpeg,
    topazModelsDir,
    openfilmPkgSpec,
    openfilmCmd: overrides.openfilmCmd ?? (hasDirectNpxCli ? process.execPath : (process.platform === 'win32' ? 'cmd' : 'npx')),
    openfilmArgsPrefix: overrides.openfilmArgsPrefix ?? (
      hasDirectNpxCli
        ? [npxCliJs, '-y', openfilmPkgSpec]
        : (process.platform === 'win32' ? ['/d', '/s', '/c', 'npx', '-y', openfilmPkgSpec] : ['-y', openfilmPkgSpec])
    ),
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
      let activeDaemonHolder = null;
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
          if (!pidAlive) {
            stale = true;
          } else if (raw?.daemon === true || raw?.holder === 'breeze-tts-2') {
            activeDaemonHolder = raw;
          } else if (ageMs > staleMs) {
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
      if (activeDaemonHolder) {
        throw new Error(
          `GPU 串行锁正由常驻服务 ${activeDaemonHolder.taskName || activeDaemonHolder.holder || 'BreezeBlue'} (PID=${activeDaemonHolder.pid}) 持有，请先停服释放显存后再运行 ${taskName}`,
        );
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
    videoBitRate: v ? Number(v.bit_rate) || 0 : 0,
    hasVideo: Boolean(v),
    width: v ? Number(v.width) || 0 : 0,
    height: v ? Number(v.height) || 0 : 0,
    fps: fpsInfo.value,
    fpsRaw: v?.r_frame_rate || '',
    fpsNum: fpsInfo.num,
    fpsDen: fpsInfo.den,
    videoCodec: v?.codec_name || '',
    videoProfile: v?.profile || '',
    pixFmt: v?.pix_fmt || '',
    colorRange: v?.color_range || 'unknown',
    colorSpace: v?.color_space || 'unknown',
    colorPrimaries: v?.color_primaries || 'unknown',
    colorTransfer: v?.color_transfer || 'unknown',
    videoStartTime: v && Number.isFinite(Number(v.start_time)) ? Number(v.start_time) : 0,
    videoDuration: v && Number.isFinite(Number(v.duration)) ? Number(v.duration) : 0,
    videoFrames: v && Number.isFinite(Number(v.nb_frames)) ? Number(v.nb_frames) : 0,
    hasAudio: Boolean(a),
    audioStartTime: a && Number.isFinite(Number(a.start_time)) ? Number(a.start_time) : 0,
    audioDuration: a && Number.isFinite(Number(a.duration)) ? Number(a.duration) : 0,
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

function parseEbur128Token(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === '-inf') return -Infinity;
  if (s === 'inf' || s === '+inf') return Infinity;
  if (s === 'nan') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseEbur128Output(text) {
  const summaryIdx = text.lastIndexOf('Summary:');
  const target = summaryIdx >= 0 ? text.slice(summaryIdx) : text;
  const iMatch = target.match(/I:\s+(-?\d+(?:\.\d+)?|[+-]?inf|nan)\s+LUFS/i);
  const tpMatch = target.match(/Peak:\s+(-?\d+(?:\.\d+)?|[+-]?inf|nan)\s+dBFS/i);
  return {
    integratedLufs: iMatch ? parseEbur128Token(iMatch[1]) : null,
    truePeakDb: tpMatch ? parseEbur128Token(tpMatch[1]) : null,
  };
}

/**
 * Run an external binary asynchronously with detailed error diagnostics.
 */
export async function runExec(bin, args, { cwd, env, timeout } = {}) {
  try {
    return await execFileAsync(bin, args, {
      cwd,
      env,
      timeout,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const detail = [err.message, err.stderr, err.stdout].filter(Boolean).join('\n');
    const wrapped = new Error(`命令执行失败 (${path.basename(bin)}): ${detail.slice(0, 1200)}`, { cause: err });
    for (const key of ['code', 'signal', 'killed', 'stdout', 'stderr']) wrapped[key] = err[key];
    throw wrapped;
  }
}

/**
 * Snap seconds onto an exact integer frame grid to prevent floating-point drift.
 */
export function snapToFrame(sec, fps = 24) {
  const frames = Math.max(0, Math.round(Number(sec || 0) * fps));
  return Number((frames / fps).toFixed(6));
}

export function escapeFfmpegFilterPath(p) {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\\\:')
    .replace(/'/g, "\\\\\\'")
    .replace(/([,;\[\]=])/g, '\\$1');
}

export const OPENFILM_BOLD_FONT_REL = 'fonts/NotoSansSC-Bold.ttf';

/**
 * Locate the current OpenFilm project's font, then a workspace or system fallback.
 */
export function findStaticNotoBoldFont(studioRoot, projectDir, openFilmDir) {
  const roots = [studioRoot, REPO_ROOT].filter(Boolean);
  const winFontsDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const projectOpenFilmFonts = [];
  if (projectDir) {
    const ofBase = path.join(projectDir, '交付', 'OpenFilm工程');
    if (fs.existsSync(ofBase)) {
      for (const ent of fs.readdirSync(ofBase, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (ent.isDirectory()) {
          projectOpenFilmFonts.push(path.join(ofBase, ent.name, OPENFILM_BOLD_FONT_REL));
        }
      }
    }
  }
  const candidates = [
    openFilmDir && path.join(openFilmDir, OPENFILM_BOLD_FONT_REL),
    ...projectOpenFilmFonts,
    projectDir && path.join(projectDir, '素材', '字体', 'NotoSansSC-Bold.ttf'),
    ...roots.map(r => path.join(r, '素材库', '字体', 'NotoSansSC-Bold.ttf')),
    // Clean-clone fallback: static CJK .ttf fonts installed on host OS (never include Ext-B-only simsunb or Latin-only arialbd/DejaVu)
    path.join(winFontsDir, 'NotoSansSC-Bold.ttf'),
    path.join(winFontsDir, 'msyhbd.ttf'),
    path.join(winFontsDir, 'simhei.ttf'),
    '/usr/share/fonts/truetype/noto/NotoSansSC-Bold.ttf',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttf',
  ].filter(Boolean);

  for (const p of candidates) {
    const stat = fs.statSync(p, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size > 0) return p;
  }
  return null;
}

export function readAssFontFamily(fontPath) {
  // The synced filename is shared by Noto and OS fallbacks. Use the font's
  // internal English family when available, even after the file is copied.
  try {
    const font = fs.readFileSync(fontPath);
    const tableCount = Math.min(font.readUInt16BE(4), Math.floor((font.length - 12) / 16));
    for (let i = 0; i < tableCount; i++) {
      const record = 12 + i * 16;
      if (font.toString('ascii', record, record + 4) !== 'name') continue;
      const names = font.readUInt32BE(record + 8);
      const count = font.readUInt16BE(names + 2);
      const strings = names + font.readUInt16BE(names + 4);
      let familyFallback;
      for (let j = 0; j < count; j++) {
        const name = names + 6 + j * 12;
        const platform = font.readUInt16BE(name);
        if ((platform !== 0 && platform !== 3) || font.readUInt16BE(name + 6) !== 1) continue;
        const start = strings + font.readUInt16BE(name + 10);
        const length = font.readUInt16BE(name + 8);
        if (length % 2 || start + length > font.length) continue;
        const family = Buffer.from(font.subarray(start, start + length)).swap16().toString('utf16le').trim();
        if (!family || /[,\r\n\x00]/u.test(family)) continue;
        if (platform === 3 && font.readUInt16BE(name + 4) === 0x0409) return family;
        familyFallback ??= family;
      }
      if (familyFallback) return familyFallback;
    }
  } catch { /* Leave libass its default family when the font metadata cannot be read. */ }
  return 'Noto Sans SC';
}
