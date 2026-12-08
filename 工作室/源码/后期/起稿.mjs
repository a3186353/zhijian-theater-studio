import fs from 'node:fs';
import path from 'node:path';
import { SHA } from '../存储.mjs';
import { parseAttrs, splitSrcFragment } from '../OpenFilm体检.mjs';
import { extractCanonicalShotKey, naturalCompare } from '../连戏与批处理门禁.mjs';
import { findStaticNotoBoldFont, probeMedia, resolveMediaBinaries, resolveTargetDir, snapToFrame } from './环境与锁.mjs';
import {
  DEFAULT_AI_NOTICE_TEXT,
  detectEpisodeCreditRole,
  loadProjectCreditsDefaults,
  normalizeCreditItems,
} from './合规固化2026.mjs';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac']);

function extractShotKey(filename) {
  return extractCanonicalShotKey(filename);
}

function listFilesSorted(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isFile() && exts.has(path.extname(d.name).toLowerCase()))
    .map(d => path.join(dir, d.name))
    .sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));
}

function mapAudioTrackName(sectionId) {
  const id = String(sectionId || '').toLowerCase();
  if (id.includes('system')) return 'vo_system';
  if (id.includes('cosmic')) return 'vo_cosmic';
  if (id.includes('danmaku')) return 'danmakuVoices';
  if (id.includes('ambience')) return 'ambience';
  if (id.includes('bgm')) return 'bgm';
  if (id.includes('sfx')) return 'sfx';
  return 'vo_main';
}

function decompileFromFilmHtml(sourceFilmPath, outProjDir, bins, explicitFps = null) {
  const sourceProjDir = path.dirname(sourceFilmPath);
  if (path.resolve(sourceProjDir) === path.resolve(outProjDir) && /定稿|正式/.test(sourceProjDir)) {
    throw new Error(`禁止直接回写已定稿工程目录：${sourceProjDir}，请指定新工程输出目录。`);
  }

  const rawHtml = fs.readFileSync(sourceFilmPath, 'utf8');
  const html = rawHtml.replace(/<!--[\s\S]*?-->/gu, '');
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/iu);
  const vpMatch = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/iu);
  const vpW = Number(vpMatch?.[1]?.match(/width\s*=\s*(\d+)/iu)?.[1]) || 1920;
  const vpH = Number(vpMatch?.[1]?.match(/height\s*=\s*(\d+)/iu)?.[1]) || 1080;
  const isTrailer = /预告|trailer/i.test(titleMatch?.[1] || sourceProjDir);
  const fps = explicitFps || (isTrailer ? 30 : 24);

  const videoNodes = [];
  const audioEvents = [];
  const overlayNodes = [];

  for (const sm of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/giu)) {
    const secAttrs = parseAttrs(sm[1]);
    const secId = secAttrs.id || '';
    const body = sm[2];

    for (const vm of body.matchAll(/<video\b([^>]*)>/giu)) {
      const attrs = parseAttrs(vm[1]);
      const { rel, start, end } = splitSrcFragment(attrs.src || '');
      const absMedia = path.resolve(sourceProjDir, rel);
      const exists = fs.existsSync(absMedia);
      const probe = exists ? probeMedia(bins.ffprobe, absMedia, bins.env) : null;
      const inSec = start ?? 0;
      const outSec = end ?? (probe?.duration || 0);
      const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
      const dur = outSec > inSec ? (outSec - inSec) / (speed > 0 ? speed : 1) : 0;
      const at = Number(attrs.at ?? 0);

      videoNodes.push({
        id: attrs.id || `shot_${videoNodes.length + 1}`,
        at,
        duration: snapToFrame(dur, fps),
        endAt: at + dur,
        srcAbs: absMedia,
        srcRelFromOut: path.relative(outProjDir, absMedia).replace(/\\/g, '/'),
        in: inSec,
        out: outSec,
        speed,
        muted: attrs.muted === 'true',
        volume: attrs.volume !== undefined ? Number(attrs.volume) : 1,
        exists,
        probe,
      });
    }

    for (const am of body.matchAll(/<audio\b([^>]*)>/giu)) {
      const attrs = parseAttrs(am[1]);
      const { rel, start, end } = splitSrcFragment(attrs.src || '');
      const absMedia = path.resolve(sourceProjDir, rel);
      const exists = fs.existsSync(absMedia);
      const probe = exists ? probeMedia(bins.ffprobe, absMedia, bins.env) : null;
      const inSec = start ?? 0;
      const outSec = end ?? (probe?.duration || 0);
      const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
      const dur = outSec > inSec ? (outSec - inSec) / (speed > 0 ? speed : 1) : 0;
      audioEvents.push({
        id: attrs.id || `aud_${audioEvents.length + 1}`,
        track: mapAudioTrackName(secId),
        at: Number(attrs.at ?? 0),
        duration: snapToFrame(dur, fps),
        src: path.relative(outProjDir, absMedia).replace(/\\/g, '/'),
        in: inSec,
        out: outSec,
        speed,
        volume: attrs.volume !== undefined ? Number(attrs.volume) : 1,
        exists,
      });
    }

    for (const im of body.matchAll(/<iframe\b([^>]*)>/giu)) {
      const attrs = parseAttrs(im[1]);
      if (
        !attrs.src
        || /black_tail/i.test(attrs.src)
        || attrs['data-compliance']
        || /(?:^|\/)ov_(?:ai_notice|credits_slot)\.html(?:[#?]|$)/i.test(attrs.src)
      ) continue;
      overlayNodes.push({
        id: attrs.id || `ov_${overlayNodes.length + 1}`,
        src: attrs.src,
        at: Number(attrs.at ?? 0),
        section: secId,
      });
    }
  }

  videoNodes.sort((a, b) => a.at - b.at);
  const usedAudioIds = new Set();
  const shots = videoNodes.map((v, idx) => {
    const primaryVo = audioEvents.find(a =>
      !usedAudioIds.has(a.id)
      && (a.track === 'vo_main' || a.track === 'vo_system')
      && a.at >= v.at - 0.35
      && a.at < v.endAt - 0.1
    );
    if (primaryVo) usedAudioIds.add(primaryVo.id);

    const isSlowDefect = v.speed > 0 && v.speed < 0.8;
    const isDefect = !v.exists || isSlowDefect;
    return {
      id: v.id,
      index: idx + 1,
      mode: isDefect ? 'defect' : 'direct',
      status: isDefect ? 'defect' : 'ok',
      defectReason: !v.exists
        ? `缺失源视频: ${v.srcRelFromOut}`
        : (isSlowDefect ? `过度慢放 speed=${v.speed} < 0.80` : ''),
      duration: v.duration,
      padPre: 0,
      padPost: 0,
      video: {
        src: v.srcRelFromOut,
        in: v.in,
        out: v.out,
        speed: v.speed,
        muted: v.muted,
        volume: v.volume,
        retime: 'preserve_sync',
      },
      voice: primaryVo ? {
        id: primaryVo.id,
        src: primaryVo.src,
        in: primaryVo.in,
        out: primaryVo.out,
        track: primaryVo.track,
        offsetSec: Number((primaryVo.at - v.at).toFixed(3)),
        speed: primaryVo.speed,
        volume: primaryVo.volume,
        autoLevel: false,
        text: '',
      } : null,
    };
  });

  const audioTracks = { vo_extra: [], danmakuVoices: [], sfx: [], ambience: [], bgm: [] };
  for (const a of audioEvents) {
    if (usedAudioIds.has(a.id)) continue;
    const targetBucket = (a.track === 'vo_main' || a.track === 'vo_system' || a.track === 'vo_cosmic')
      ? 'vo_extra'
      : (audioTracks[a.track] ? a.track : 'sfx');
    audioTracks[targetBucket].push({
      id: a.id,
      track: a.track,
      src: a.src,
      at: a.at,
      in: a.in,
      out: a.out,
      speed: a.speed,
      volume: a.volume,
      autoLevel: false,
    });
  }

  return {
    schemaVersion: '1.0',
    sourceMode: 'decompiled_film_html',
    sourceFilm: sourceFilmPath,
    sourceViewport: vpMatch?.[1] || '',
    episodeId: path.basename(outProjDir),
    title: titleMatch?.[1] || path.basename(outProjDir),
    fps,
    width: vpW,
    height: vpH,
    loudnessTargetLufs: -14,
    shots,
    overlays: overlayNodes.map(o => ({
      id: o.id,
      type: 'legacy_reference',
      sourcePage: path.relative(outProjDir, path.resolve(sourceProjDir, o.src)).replace(/\\/g, '/'),
      at: o.at,
      note: '反编译参考叠层，按需替换为 live_hud / sys_bar / loc_badge / parallax_25d',
    })),
    audioTracks,
    subtitles: [],
  };
}

function loadAdoptedClipsSpec({ rawSpec = null, outProjDir = null, videoDir = null, audioDir = null, ctxDir = null } = {}) {
  let raw = rawSpec;
  if (typeof raw === 'string' && raw.trim()) {
    const abs = path.isAbsolute(raw) ? raw : path.resolve(ctxDir || outProjDir || process.cwd(), raw);
    if (!fs.existsSync(abs)) throw new Error(`找不到采用清单文件: ${abs}`);
    raw = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/u, ''));
  }
  if (!raw) {
    for (const dir of [outProjDir, videoDir, audioDir].filter(Boolean)) {
      for (const name of ['采用清单.json', 'adopted_clips.json']) {
        const cand = path.join(dir, name);
        if (fs.existsSync(cand)) {
          raw = JSON.parse(fs.readFileSync(cand, 'utf8').replace(/^\uFEFF/u, ''));
          break;
        }
      }
      if (raw) break;
    }
  }
  const byKey = new Map();
  const exactSet = new Set();
  if (!raw) return { hasManifest: false, byKey, exactSet };

  const addFileChoice = (shotKeyHint, fileRef) => {
    const cleanRef = String(fileRef ?? '').trim();
    if (!cleanRef) return;
    const base = path.basename(cleanRef);
    exactSet.add(base.toLowerCase());
    const normKey = shotKeyHint ? extractShotKey(shotKeyHint) : extractShotKey(base);
    if (normKey) byKey.set(normKey, base.toLowerCase());
  };

  const isAdoptedEntryAllowed = (obj) => {
    const rawSt = String(obj?.status ?? '').trim().toLowerCase();
    if (!rawSt) return true;
    return rawSt === 'adopted' || rawSt === 'generated_adopted' || obj?.采用 === true;
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') addFileChoice(null, item);
      else if (item && typeof item === 'object') {
        if (!isAdoptedEntryAllowed(item)) continue;
        addFileChoice(item.key || item.seg || item.shotKey || null, item.adoptedLocalFile || item.downloadedLocalFile || item.file || item.video || item.audio || item.src || '');
      }
    }
  } else if (typeof raw === 'object') {
    const consumeSpecNode = (node) => {
      if (!node) return;
      if (Array.isArray(node)) {
        for (const item of node) {
          if (typeof item === 'string') addFileChoice(null, item);
          else if (item && typeof item === 'object') {
            if (!isAdoptedEntryAllowed(item)) continue;
            addFileChoice(item.key || item.seg || item.shotKey || null, item.adoptedLocalFile || item.downloadedLocalFile || item.file || item.video || item.audio || item.src || '');
          }
        }
      } else if (typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
          if (typeof v === 'string') addFileChoice(k, v);
          else if (v && typeof v === 'object') {
            if (!isAdoptedEntryAllowed(v)) continue;
            addFileChoice(k, v.adoptedLocalFile || v.downloadedLocalFile || v.video || v.file || v.src || '');
            if (v.audio) addFileChoice(k, v.audio);
          }
        }
      }
    };
    const subKeys = ['adopted', '采用', 'clips', 'mapping', 'adoptedVideos', 'adoptedAudio', 'adoptedAudios', 'adoptedClips', 'videos', 'audios', 'shots'];
    const hitSub = subKeys.filter(k => Object.hasOwn(raw, k));
    if (hitSub.length > 0) {
      for (const k of hitSub) consumeSpecNode(raw[k]);
    } else {
      consumeSpecNode(raw);
    }
  }
  return { hasManifest: true, byKey, exactSet };
}

function selectUniqueAdoptedMediaByKey(files, adoptedInfo, mediaLabel = '回片') {
  const grouped = new Map();
  for (const f of files) {
    const k = extractShotKey(f);
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k).push(f);
  }
  const selected = new Map();
  for (const [key, candidates] of grouped.entries()) {
    if (candidates.length === 1) {
      selected.set(key, candidates[0]);
      continue;
    }
    const targetLower = adoptedInfo?.byKey?.get(key) || null;
    const matched = candidates.filter(f => {
      const bLower = path.basename(f).toLowerCase();
      if (targetLower && bLower === targetLower) return true;
      if (adoptedInfo?.exactSet?.has(bLower)) return true;
      return false;
    });
    if (matched.length !== 1) {
      const names = candidates.map(c => path.basename(c)).join('、');
      throw new Error(
        `起稿阻断：镜头 ${key} 存在多个候选${mediaLabel}（${names}）且未在采用清单中定版唯一文件，严禁盲选旧版或把候选版本追加到时间线`,
      );
    }
    selected.set(key, matched[0]);
  }
  return selected;
}

function scaffoldFromMediaDirs(
  outProjDir,
  audioDir,
  videoDir,
  fps,
  bins,
  {
    width = 1920,
    height = 1080,
    preserveNativeAudio = true,
    adoptedClips = null,
    ctxDir = null,
  } = {},
) {
  const audioFilesRaw = listFilesSorted(audioDir, AUDIO_EXTS);
  const videoFilesRaw = listFilesSorted(videoDir, VIDEO_EXTS);
  const adoptedInfo = loadAdoptedClipsSpec({
    rawSpec: adoptedClips,
    outProjDir,
    videoDir,
    audioDir,
    ctxDir,
  });
  const audioByKey = selectUniqueAdoptedMediaByKey(audioFilesRaw, adoptedInfo, '音频');
  const videoByKey = selectUniqueAdoptedMediaByKey(videoFilesRaw, adoptedInfo, '视频回片');

  const shots = [];
  const usedShotKeys = new Set();
  const orderedAudioEntries = [...audioByKey.entries()];

  for (let i = 0; i < orderedAudioEntries.length; i++) {
    const [key, af] = orderedAudioEntries[i];
    const vf = videoByKey.get(key) || null;
    usedShotKeys.add(key);

    const aProbe = probeMedia(bins.ffprobe, af, bins.env);
    const vProbe = vf ? probeMedia(bins.ffprobe, vf, bins.env) : null;
    const padPre = 0.08;
    const padPost = 0.16;
    const minTargetDur = snapToFrame(Math.max(0.5, aProbe.duration + padPre + padPost), fps);
    const hasUsableNativeAudio = Boolean(preserveNativeAudio && vProbe?.hasAudio);
    // 默认保留已验收同期声与窗口外系统音/声场/护尾：若底片长于单句补音且保原声，保留完整底片时长而仅在补音窗口内局部替换
    const targetDur = (hasUsableNativeAudio && vProbe && vProbe.duration > minTargetDur)
      ? snapToFrame(vProbe.duration, fps)
      : minTargetDur;

    let mode = 'direct';
    let status = 'ok';
    let defectReason = '';
    let speed = 1;
    let clipOut = targetDur;

    if (!vf || !vProbe || !vProbe.hasVideo || vProbe.duration <= 0) {
      mode = 'defect';
      status = 'defect';
      defectReason = vf ? '视频底片解码无效或无视频流' : `缺失匹配底片 (key=${key})`;
    } else if (vProbe.duration < minTargetDur) {
      const neededSpeed = vProbe.duration / minTargetDur;
      clipOut = vProbe.duration;
      if (neededSpeed < 0.80) {
        mode = 'defect';
        status = 'defect';
        defectReason = `底片(${vProbe.duration.toFixed(2)}s)短于干声所需(${minTargetDur.toFixed(2)}s)，需慢放 speed=${neededSpeed.toFixed(3)} < 0.80`;
      } else {
        speed = Number(neededSpeed.toFixed(4));
      }
    }

    const baseName = path.basename(af, path.extname(af));
    const track = /sys|系统/i.test(baseName) ? 'vo_system' : 'vo_main';
    const voiceDur = Number(aProbe.duration.toFixed(3));
    const replaceWin = hasUsableNativeAudio
      ? { start: padPre, end: Number((padPre + voiceDur).toFixed(3)) }
      : null;

    shots.push({
      id: `S${String(i + 1).padStart(2, '0')}_${key}`,
      index: i + 1,
      mode,
      status,
      defectReason,
      duration: targetDur,
      padPre,
      padPost,
      video: vf ? {
        src: path.relative(outProjDir, vf).replace(/\\/g, '/'),
        in: 0,
        out: Number(clipOut.toFixed(3)),
        speed,
        muted: hasUsableNativeAudio ? false : true,
        ...(replaceWin ? { replaceWindows: [replaceWin] } : {}),
        retime: 'preserve_sync',
      } : null,
      voice: {
        id: `vo_${i + 1}`,
        src: path.relative(outProjDir, af).replace(/\\/g, '/'),
        in: 0,
        out: voiceDur,
        track,
        offsetSec: padPre,
        ...(replaceWin ? { replaceWindow: replaceWin } : {}),
        speed: 1,
        volume: 1,
        autoLevel: true,
        text: '',
      },
    });
  }

  for (const [key, vf] of videoByKey.entries()) {
    if (usedShotKeys.has(key)) continue;
    const vProbe = probeMedia(bins.ffprobe, vf, bins.env);
    const dur = snapToFrame(Math.max(0.5, vProbe.duration || 2.0), fps);
    shots.push({
      id: `S${String(shots.length + 1).padStart(2, '0')}_${key}`,
      index: shots.length + 1,
      mode: vProbe.hasVideo ? 'direct' : 'defect',
      status: vProbe.hasVideo ? 'ok' : 'defect',
      defectReason: vProbe.hasVideo ? '' : '视频底片无效',
      duration: dur,
      padPre: 0,
      padPost: 0,
      video: {
        src: path.relative(outProjDir, vf).replace(/\\/g, '/'),
        in: 0,
        out: Number(dur.toFixed(3)),
        speed: 1,
        muted: preserveNativeAudio ? !vProbe.hasAudio : true,
        retime: 'preserve_sync',
      },
      voice: null,
    });
  }

  // 按自然段号重排混搭（部分镜有补音、部分镜纯直出同期声时保持 S01 -> S02 -> S03 剧本顺序）
  shots.sort((a, b) => naturalCompare(a.id.replace(/^S\d+_/u, ''), b.id.replace(/^S\d+_/u, '')));
  shots.forEach((sh, idx) => {
    const keyPart = sh.id.replace(/^S\d+_/u, '');
    sh.index = idx + 1;
    sh.id = `S${String(idx + 1).padStart(2, '0')}_${keyPart}`;
  });

  return {
    schemaVersion: '1.0',
    sourceMode: 'media_scan',
    episodeId: path.basename(outProjDir),
    title: path.basename(outProjDir),
    fps,
    width,
    height,
    loudnessTargetLufs: -14,
    shots,
    overlays: [],
    audioTracks: { vo_extra: [], danmakuVoices: [], sfx: [], ambience: [], bgm: [] },
    subtitles: [],
  };
}

/**
 * Scaffold `timeline.json` either by scanning audio-first directories or read-only decompiling an existing `film.html`.
 */
export function 起稿时间线(ctx, req = {}) {
  const bins = resolveMediaBinaries(req._bins);
  const outProjDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'));
  fs.mkdirSync(outProjDir, { recursive: true });

  const explicitFps = req.帧率 ? Number(req.帧率) : null;
  const fps = explicitFps ?? 24;
  if (![24, 25, 30].includes(fps)) throw new Error(`不支持的帧率: ${fps}（请使用 24 或 30）`);
  const isVerticalReq = String(req.画幅 || req.比例 || '').trim() === '9:16';
  const defaultDims = isVerticalReq ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };

  let timeline;
  const sourceProj = req.来源工程 ? resolveTargetDir(ctx, req.来源工程, '') : null;
  const sourceFilm = req.来源HTML
    ? resolveTargetDir(ctx, req.来源HTML, '')
    : (sourceProj ? path.join(sourceProj, 'film.html') : null);

  if (sourceFilm) {
    if (!fs.existsSync(sourceFilm)) throw new Error(`找不到来源 film.html: ${sourceFilm}`);
    timeline = decompileFromFilmHtml(sourceFilm, outProjDir, bins, explicitFps);
    if (isVerticalReq) {
      timeline.width = 1080;
      timeline.height = 1920;
    }
  } else {
    const resolveMediaSubdir = (rawOpt, defaultSub) => {
      if (!rawOpt) return path.join(outProjDir, defaultSub);
      const fromCtx = resolveTargetDir(ctx, rawOpt, '');
      if (fs.existsSync(fromCtx)) return fromCtx;
      if (!path.isAbsolute(String(rawOpt))) {
        const fromProj = path.resolve(outProjDir, String(rawOpt));
        if (fs.existsSync(fromProj)) return fromProj;
      }
      return fromCtx;
    };
    const audioDir = resolveMediaSubdir(req.音频目录, 'raw_audio');
    const videoDir = resolveMediaSubdir(req.底片目录, 'raw_video');
    timeline = scaffoldFromMediaDirs(outProjDir, audioDir, videoDir, fps, bins, {
      ...defaultDims,
      preserveNativeAudio: req.静音底片 ? false : (req.保留原声 !== undefined ? Boolean(req.保留原声) : true),
      adoptedClips: req.采用清单 ?? null,
      ctxDir: ctx?.dir ?? null,
    });
  }

  timeline.projectId = ctx.id;
  const syncCredits = loadProjectCreditsDefaults(ctx?.dir);
  const creditRole = detectEpisodeCreditRole(timeline, outProjDir);
  timeline.compliance = {
    enabled: true,
    aiNotice: true,
    aiNoticeText: DEFAULT_AI_NOTICE_TEXT,
    ...(creditRole.requiredCreditsSlot ? {
      creditsSlot: creditRole.requiredCreditsSlot,
      credits: normalizeCreditItems(null, syncCredits).items,
    } : {}),
    ...(timeline.compliance || {}),
  };
  const outJsonPath = req.输出
    ? resolveTargetDir(ctx, req.输出, '')
    : path.join(outProjDir, 'timeline.json');
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
  fs.writeFileSync(outJsonPath, JSON.stringify(timeline, null, 2) + '\n', 'utf8');

  const fontSrc = findStaticNotoBoldFont(null, ctx.dir);
  const defectCount = timeline.shots.filter(s => s.mode === 'defect' || s.status === 'defect').length;

  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: outProjDir,
    时间线文件: outJsonPath,
    模式: timeline.sourceMode,
    基准: `${timeline.width}x${timeline.height} @ ${timeline.fps}fps`,
    镜头总数: timeline.shots.length,
    缺陷待兜底数: defectCount,
    静态粗体字体已就绪: Boolean(fontSrc),
    sha256: SHA(fs.readFileSync(outJsonPath)),
  };
}
