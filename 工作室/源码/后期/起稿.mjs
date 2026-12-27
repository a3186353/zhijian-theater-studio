import {productionAspect,deliverySizes} from '../画幅.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SHA, 安全输出路径, 读JSON, 读取项目同步规则 } from '../存储.mjs';
import { extractCanonicalShotKey, naturalCompare } from '../连戏与批处理门禁.mjs';
import { normalizeTransitionSpec } from './剪辑精修.mjs';
import { findStaticNotoBoldFont, probeMedia, resolveMediaBinaries, resolveTargetDir, snapToFrame } from './环境与锁.mjs';
import { auditOpenFilmHandoff, sameEditorialIdentity } from './剪辑交接.mjs';
import { readAdoptedEditorialHandoff } from './采用版剪辑交接.mjs';
import { assembleFrameCuts } from './按帧取段.mjs';
import { openFilmClipSpan, openFilmLocalRef, parseOpenFilmDocument, withOpenFilmWriteLock } from './原生工程.mjs';
import { applyVerifiedUsableBands } from './可用带.mjs';
import { syncOpenFilmProjectSkill } from './工程技能.mjs';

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

function readGeneratedFade(attrs) {
  if (!attrs['data-generated-fade'] || attrs['data-pipeline-overrides'] === 'explicit') return null;
  try {
    const fade = JSON.parse(attrs['data-generated-fade']);
    if (Array.isArray(fade) && fade.length === 2 && fade.every(value => Number.isFinite(value) && value >= 0)
        && isDeepStrictEqual(JSON.parse(attrs.overrides), [{ fade }])) return fade;
  } catch {
    return null;
  }
  return null;
}

export function decompileFromFilmHtml(sourceFilmPath, outProjDir, bins, explicitFps = null) {
  const sourceProjDir = path.dirname(sourceFilmPath);
  if (path.resolve(sourceProjDir) === path.resolve(outProjDir) && /定稿|正式/.test(sourceProjDir)) {
    throw new Error(`禁止直接回写已定稿工程目录：${sourceProjDir}，请指定新工程输出目录。`);
  }

  const rawHtml = fs.readFileSync(sourceFilmPath, 'utf8');
  const doc = parseOpenFilmDocument(rawHtml);
  const titleNode = doc.nodes.find(node => node.tag === 'title');
  const title = titleNode ? rawHtml.slice(titleNode.startEnd, titleNode.innerEnd) : '';
  const viewport = doc.nodes.find(node => node.tag === 'meta' && node.attrs.name === 'viewport')?.attrs.content ?? '';
  const vpW = Number(viewport.match(/width\s*=\s*(\d+)/iu)?.[1]) || 1920;
  const vpH = Number(viewport.match(/height\s*=\s*(\d+)/iu)?.[1]) || 1080;
  const isTrailer = /预告|trailer/iu.test(title || sourceProjDir);
  const fps = explicitFps || (isTrailer ? 30 : 24);

  const videoNodes = [];
  const cutawayNodes = [];
  const audioEvents = [];
  const overlayNodes = [];
  const importWarnings = [];
  const has = (node, key) => Object.hasOwn(node.attrs, key);
  const fromSource = ref => {
    const local = openFilmLocalRef(ref);
    const decoded = local ? path.resolve(sourceProjDir, local) : null;
    if (decoded && fs.existsSync(decoded)) return decoded;
    const oldRef = openFilmLocalRef(ref, { decode: false });
    const literal = oldRef ? path.resolve(sourceProjDir, oldRef) : null;
    return literal && fs.existsSync(literal) ? literal : decoded;
  };
  const relativeToOut = abs => path.relative(outProjDir, abs).replace(/\\/g, '/');

  for (const track of doc.tracks) {
    if (has(track, 'hidden')) continue;
    const secId = track.id ?? '';
    const trackMuted = has(track, 'muted');
    const clips = track.clips.filter(clip => !has(clip, 'disabled'));

    for (const clip of clips.filter(clip => clip.tag === 'video')) {
      const { attrs } = clip;
      const { src: rel } = openFilmClipSpan(clip);
      const absMedia = fromSource(rel);
      const exists = Boolean(absMedia && fs.existsSync(absMedia));
      const probe = exists ? probeMedia(bins.ffprobe, absMedia, bins.env) : null;
      const span = openFilmClipSpan(clip, probe?.duration ?? 0);
      const { in: inSec, out: outSec, speed, at, duration } = span;
      const dur = Math.max(0, duration);
      const isCutaway = attrs['data-cutaway'] === 'true' || secId === 'track_v2_cutaways';
      if (span.reverse || span.stream !== 1 || has(clip, 'data-impact-group')) {
        importWarnings.push(`${clip.id ?? rel} 含需手工复核的原生倒放、音轨或动作分段`);
      }
      let transitionIn = null;
      if (attrs['data-transition-in']) {
        const rawTr = String(attrs['data-transition-in']).trim();
        if (rawTr.startsWith('{')) {
          try {
            const parsedTr = JSON.parse(rawTr);
            if (parsedTr?.type && Number(parsedTr?.duration) > 0) {
              transitionIn = { type: String(parsedTr.type).trim(), duration: Number(parsedTr.duration) };
            }
          } catch {}
        } else {
          const [trType, trDurRaw] = rawTr.split(':');
          const trDur = Number(trDurRaw);
          if (trType && Number.isFinite(trDur) && trDur > 0) {
            transitionIn = { type: trType.trim(), duration: trDur };
          }
        }
      }
      const replaceWindows = [];
      if (attrs['data-replace-windows']) {
        const rawRw = String(attrs['data-replace-windows']).trim();
        if (rawRw.startsWith('[')) {
          try {
            const parsedRw = JSON.parse(rawRw);
            for (const item of Array.isArray(parsedRw) ? parsedRw : []) {
              const ws = Number(item?.start);
              const we = Number(item?.end);
              if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) {
                replaceWindows.push({ start: ws, end: we });
              }
            }
          } catch {}
        } else {
          for (const pair of rawRw.split(',')) {
            const [wsRaw, weRaw] = pair.split('-');
            const ws = Number(wsRaw);
            const we = Number(weRaw);
            if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) {
              replaceWindows.push({ start: ws, end: we });
            }
          }
        }
      }

      const rec = {
        id: attrs.id || `${isCutaway ? 'cut' : 'shot'}_${(isCutaway ? cutawayNodes : videoNodes).length + 1}`,
        at,
        duration: snapToFrame(dur, fps),
        endAt: at + dur,
        srcRelFromOut: absMedia ? relativeToOut(absMedia) : rel,
        in: inSec,
        out: outSec,
        speed,
        muted: trackMuted || span.muted,
        volume: trackMuted ? 0 : span.volume,
        silentOk: attrs['data-silent-ok'] === 'true',
        ambientOnly: attrs['data-ambient-only'] === 'true',
        transitionIn,
        replaceWindows,
        exists,
        attrs,
      };
      if (isCutaway) cutawayNodes.push(rec);
      else videoNodes.push(rec);
    }

    for (const clip of clips.filter(clip => clip.tag === 'audio')) {
      const rawSpan = openFilmClipSpan(clip);
      if (trackMuted || rawSpan.muted) continue;
      const absMedia = fromSource(rawSpan.src);
      const exists = Boolean(absMedia && fs.existsSync(absMedia));
      const probe = exists && !Number.isFinite(rawSpan.out) ? probeMedia(bins.ffprobe, absMedia, bins.env) : null;
      const span = openFilmClipSpan(clip, probe?.duration ?? 0);
      const generatedFade = readGeneratedFade(clip.attrs);
      if (span.reverse || span.stream !== 1 || (clip.attrs.overrides && !generatedFade)) {
        importWarnings.push(`${clip.id ?? span.src} 含需手工复核的原生倒放、音轨或曲线`);
      }
      audioEvents.push({
        id: clip.id || `aud_${audioEvents.length + 1}`,
        track: mapAudioTrackName(secId),
        standalone: has(clip, 'data-jl-source'),
        at: span.at,
        duration: snapToFrame(Math.max(0, span.duration), fps),
        src: absMedia ? relativeToOut(absMedia) : rawSpan.src,
        in: span.in,
        out: span.out,
        speed: span.speed,
        volume: span.volume,
        ...(generatedFade ? { overrides: [{ fade: generatedFade }] } : {}),
        exists,
      });
    }

    for (const clip of clips.filter(clip => clip.tag === 'img')) {
      importWarnings.push(`${clip.id ?? clip.attrs.src} 是需手工恢复的原生图层`);
    }
    for (const clip of clips.filter(clip => clip.tag === 'iframe')) {
      const { attrs } = clip;
      if (
        !attrs.src
        || /black_tail/i.test(attrs.src)
      ) continue;
      const sourcePage = fromSource(attrs.src);
      if (!sourcePage || !fs.existsSync(sourcePage)) {
        importWarnings.push(`${clip.id ?? attrs.src} 的原生叠层页面缺失或无法导入`);
        continue;
      }
      const span = openFilmClipSpan(clip);
      if (attrs.overrides || attrs.style || attrs.class || doc.styles.length
          || /[?#]/u.test(attrs.src) || span.reverse || span.speed !== 1) {
        importWarnings.push(`${clip.id ?? attrs.src} 的原生叠层样式、曲线或 URL 参数需手工复核`);
      }
      overlayNodes.push({
        id: attrs.id || `ov_${overlayNodes.length + 1}`,
        sourcePage: relativeToOut(sourcePage),
        at: span.at,
      });
    }
  }

  videoNodes.sort((a, b) => a.at - b.at);
  const overlaps = videoNodes.map((v, index) => {
    const prev = videoNodes[index - 1];
    const offset = (prev?.endAt ?? 0) - v.at;
    const duration = v.transitionIn?.duration ?? 0;
    const normalized = normalizeTransitionSpec(v.transitionIn);
    const halfShotFrames = prev ? Math.floor(Math.round(Math.min(prev.duration, v.duration) * fps) / 2) : 0;
    const rebuilt = normalized ? Math.min(Math.round(normalized.durationSec * fps), halfShotFrames) / fps : 0;
    const tolerance = 0.001 + 1e-6;
    const matches = rebuilt > 0 && offset > 0
      && Math.abs(offset - duration) <= tolerance && Math.abs(rebuilt - duration) <= tolerance;
    if (!matches && (Math.abs(offset) > tolerance || (prev && duration > 0))) {
      importWarnings.push(`${v.id} 前存在主画面空窗或重叠，需核对重排后锚点`);
    }
    return matches ? duration : 0;
  });
  for (const [index, v] of videoNodes.entries()) {
    if (!v.attrs.overrides) continue;
    const fade = readGeneratedFade(v.attrs);
    const expected = [overlaps[index], overlaps[index + 1] ?? 0];
    if (!fade?.some(Boolean) || fade.some((value, side) => value > 0 && Math.abs(value - expected[side]) > 1e-6)) {
      importWarnings.push(`${v.id} 含需手工复核的原生曲线`);
    }
  }
  for (const v of cutawayNodes) {
    if (v.attrs.overrides) importWarnings.push(`${v.id} 含需手工复核的原生曲线`);
  }
  const usedAudioIds = new Set();
  const shots = videoNodes.map((v, idx) => {
    const primaryVo = audioEvents.find(a =>
      !usedAudioIds.has(a.id)
      && !a.standalone
      && (a.track === 'vo_main' || a.track === 'vo_system')
      && a.at >= v.at - 0.35
      && a.at < v.endAt - 0.1
    );
    if (primaryVo) usedAudioIds.add(primaryVo.id);

    const isDefect = !v.exists;
    return {
      id: v.id,
      index: idx + 1,
      mode: isDefect ? 'defect' : 'direct',
      status: isDefect ? 'defect' : 'ok',
      defectReason: !v.exists ? `缺失源视频: ${v.srcRelFromOut}` : '',
      duration: v.duration,
      padPre: 0,
      padPost: 0,
      ...(v.silentOk ? { silentOk: true } : {}),
      ...(v.transitionIn ? { transitionIn: v.transitionIn } : {}),
      video: {
        src: v.srcRelFromOut,
        in: v.in,
        out: v.out,
        speed: v.speed,
        muted: v.muted,
        volume: v.volume,
        ...(v.ambientOnly ? { ambientOnly: true } : {}),
        ...(v.replaceWindows?.length ? { replaceWindows: v.replaceWindows } : {}),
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
        ...(primaryVo.overrides ? { overrides: primaryVo.overrides } : {}),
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
      ...(a.overrides ? { overrides: a.overrides } : {}),
      autoLevel: false,
    });
  }

  return {
    schemaVersion: '1.0',
    sourceMode: 'decompiled_film_html',
    sourceFilm: sourceFilmPath,
    sourceViewport: viewport,
    ...(importWarnings.length ? { importWarnings } : {}),
    episodeId: path.basename(outProjDir),
    title: title || path.basename(outProjDir),
    fps,
    width: vpW,
    height: vpH,
    loudnessTargetLufs: -14,
    shots,
    ...(cutawayNodes.length > 0 ? {
      cutaways: cutawayNodes.map(c => ({
        id: c.id,
        src: c.srcRelFromOut,
        at: c.at,
        in: c.in,
        out: c.out,
        duration: c.duration,
        speed: c.speed,
        muted: c.muted,
        volume: c.volume,
      })),
    } : {}),
    overlays: overlayNodes.map(o => ({
      id: o.id,
      type: 'legacy_reference',
      sourcePage: o.sourcePage,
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
  if (!raw) return { hasManifest: false, byKey, exactSet, raw: null };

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
  return { hasManifest: true, byKey, exactSet, raw };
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
    adoptedInfo,
  } = {},
) {
  const audioFilesRaw = listFilesSorted(audioDir, AUDIO_EXTS);
  const videoFilesRaw = listFilesSorted(videoDir, VIDEO_EXTS);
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
      speed = Number(Math.max(0.25, neededSpeed).toFixed(4));
    }

    const baseName = path.basename(af, path.extname(af));
    const track = /sys|系统/i.test(baseName) ? 'vo_system' : 'vo_main';
    const voiceDur = Number(aProbe.duration.toFixed(3));
    const replaceWin = hasUsableNativeAudio
      ? { start: padPre, end: Number((padPre + voiceDur).toFixed(3)) }
      : null;

    const scMatch = String(key || '').match(/(?:^|[-_])(SC0*\d+[A-Za-z]?)(?:$|[-_])/iu);
    shots.push({
      id: `S${String(i + 1).padStart(2, '0')}_${key}`,
      adoptedShotId: key,
      index: i + 1,
      ...(scMatch ? { scene: scMatch[1].toUpperCase() } : {}),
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
    const scMatch = String(key || '').match(/(?:^|[-_])(SC0*\d+[A-Za-z]?)(?:$|[-_])/iu);
    shots.push({
      id: `S${String(shots.length + 1).padStart(2, '0')}_${key}`,
      adoptedShotId: key,
      index: shots.length + 1,
      ...(scMatch ? { scene: scMatch[1].toUpperCase() } : {}),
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
  const boundClipIds = new Set(
    Array.isArray(adoptedInfo?.raw?.beatBindings)
      ? adoptedInfo.raw.beatBindings.map(b => String(b?.clipId || '').trim()).filter(Boolean)
      : [],
  );
  shots.sort((a, b) => naturalCompare(a.id.replace(/^S\d+_/u, ''), b.id.replace(/^S\d+_/u, '')));
  shots.forEach((sh, idx) => {
    const keyPart = sh.id.replace(/^S\d+_/u, '');
    sh.index = idx + 1;
    sh.id = boundClipIds.has(keyPart) ? keyPart : `S${String(idx + 1).padStart(2, '0')}_${keyPart}`;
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
  const outProjDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  const outJsonPath = req.输出 ? 安全输出路径(ctx.dir, req.输出) : path.join(outProjDir, 'timeline.json');
  resolveTargetDir(ctx, outJsonPath, '', { writable: true });
  return withOpenFilmWriteLock(outProjDir, '起稿', () => writeScaffold(ctx, req, outProjDir, outJsonPath));
}

function writeScaffold(ctx, req, outProjDir, outJsonPath) {
  const bins = resolveMediaBinaries(req._bins);
  const syncRule = ctx?.dir ? 读取项目同步规则(ctx.dir) : {};
  const explicitFps = req.帧率 ? Number(req.帧率) : null;
  const syncFps = Number(syncRule?.fps);
  const fps = explicitFps ?? ([24, 25, 30].includes(syncFps) ? syncFps : 24);
  if (![24, 25, 30].includes(fps)) throw new Error(`不支持的帧率: ${fps}（请使用 24、25 或 30）`);
  const rawAspectReq = String(req.画幅 || req.比例 || '').trim();
  const effectiveAspect = productionAspect(rawAspectReq || syncRule?.aspectRatio || '16:9');
  const defaultDims=deliverySizes[effectiveAspect];

  let timeline;
  let adoptedInfo;
  let sourceTimeline;
  const sourceProj = req.来源工程 ? resolveTargetDir(ctx, req.来源工程, '') : null;
  const sourceFilm = req.来源HTML
    ? resolveTargetDir(ctx, req.来源HTML, '')
    : (sourceProj ? path.join(sourceProj, 'film.html') : null);

  if (sourceFilm) {
    if (!fs.existsSync(sourceFilm)) throw new Error(`找不到来源 film.html: ${sourceFilm}`);
    const sourceJson = path.join(path.dirname(sourceFilm), 'timeline.json');
    sourceTimeline = fs.existsSync(sourceJson) ? 读JSON(sourceJson) : null;
    adoptedInfo = loadAdoptedClipsSpec({ rawSpec: req.采用清单, outProjDir, ctxDir: ctx.dir });
    if (adoptedInfo.raw?.frameCuts) throw Error('按帧清单已给出取段次序，不能同时从来源工程或 HTML 反解');
    timeline = decompileFromFilmHtml(sourceFilm, outProjDir, bins, explicitFps);
    if (rawAspectReq) Object.assign(timeline,defaultDims);
    else if (syncRule?.aspectRatio && timeline.width*defaultDims.height!==timeline.height*defaultDims.width)
      throw Error('导入画幅与项目不符。核对裁切后用 --画幅 显式指定，避免换画幅变形');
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
    adoptedInfo = loadAdoptedClipsSpec({ rawSpec: req.采用清单, outProjDir, videoDir, audioDir, ctxDir: ctx.dir });
    if (!adoptedInfo.raw && req.分集资产) {
      const truth = readAdoptedEditorialHandoff(ctx, req.分集资产);
      if (truth.draft?.frameCuts) adoptedInfo.raw = { editorialIdentity:truth.adopted, ...truth.draft, requiredBeats:truth.editorial?.beats };
    }
    if (adoptedInfo.raw?.frameCuts) {
      const id=req.分集资产 ?? adoptedInfo.raw.editorialIdentity?.episodeAssetId;
      if (!id) throw Error('按帧清单须指定 --分集资产 或使用「后期 取段」的采用凭证');
      if (req.档位==='master' && !adoptedInfo.raw.editorialIdentity) throw Error('正式起稿须保留「后期 取段」的 editorialIdentity 剪辑凭证');
      const truth=readAdoptedEditorialHandoff(ctx,id);
      adoptedInfo.raw={...adoptedInfo.raw,editorialIdentity:adoptedInfo.raw.editorialIdentity??truth.adopted,requiredBeats:truth.editorial?.beats??[]};
    }
    if (adoptedInfo.raw?.frameCuts && req.静音底片) throw Error('按帧取段请在取段单中逐段指定 sound，禁止批量抹声');
    timeline = adoptedInfo.raw?.frameCuts ?
      assembleFrameCuts({ctx,outProjDir,spec:adoptedInfo.raw,fps,bins,...defaultDims}) :
      scaffoldFromMediaDirs(outProjDir, audioDir, videoDir, fps, bins, {
      ...defaultDims,
      preserveNativeAudio: req.静音底片 ? false : (req.保留原声 !== undefined ? Boolean(req.保留原声) : true),
      adoptedInfo,
    });
  }

  timeline.projectId = ctx.id;
  const formal = req.档位 === 'master';
  const supplied = adoptedInfo.raw;
  const declaredIdentity = supplied?.editorialIdentity ?? sourceTimeline?.editorialIdentity;
  const assetId = req.分集资产 ?? declaredIdentity?.episodeAssetId;
  if (formal || assetId) {
    const resolved = readAdoptedEditorialHandoff(ctx, assetId, declaredIdentity?.episode ?? (assetId ? null : timeline.episodeId));
    const errors = [...resolved.errors];
    if (formal && !assetId) errors.push('正式起稿须指定 --分集资产 或提供采用版剪辑凭证');
    if (declaredIdentity && !sameEditorialIdentity(declaredIdentity, resolved.adopted)) errors.push('来源工程或采用清单的剪辑凭证与当前采用版不一致');
    if (supplied && !supplied.editorialIdentity) errors.push('采用清单缺少 editorialIdentity 剪辑凭证');
    if (formal && errors.length) throw new Error(`正式起稿阻断：${errors.join('；')}`);
    const validIdentity = errors.length ? declaredIdentity : resolved.adopted;
    if (validIdentity) {
      timeline.editorialIdentity = validIdentity;
      timeline.episodeNumber = validIdentity.episode;
      timeline.episodeId = `EP${String(validIdentity.episode).padStart(2, '0')}`;
    }
  }
  if (supplied?.frameCuts && supplied.beatBindings?.length) {
    // 补录字幕等例外，不能覆盖按实取源片匹配的画声落点。
    for (const b of supplied.beatBindings) {
      if (!timeline.beatBindings.some(x=>x.beatId===b.beatId && x.clipId===b.clipId && x.channel===b.channel)) timeline.beatBindings.push(b);
    }
  } else if (!supplied?.frameCuts && (supplied?.beatBindings ?? sourceTimeline?.beatBindings)) {
    timeline.beatBindings = supplied?.beatBindings ?? sourceTimeline.beatBindings;
  }
  if (supplied?.comments ?? sourceTimeline?.comments) timeline.comments = supplied?.comments ?? sourceTimeline.comments;
  const autoShotIds = new Set(sourceFilm || supplied?.frameCuts ? [] : timeline.shots.filter(shot => shot.video && !shot.voice).map(shot => shot.id));
  const usableBands = applyVerifiedUsableBands({ projDir: outProjDir, timeline, autoShotIds });
  const handoff = auditOpenFilmHandoff({ ctx, projDir: outProjDir, timeline, formal });
  if (handoff.errors.length) throw new Error(`正式起稿阻断：${handoff.errors.join('；')}`);
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
  fs.writeFileSync(outJsonPath, JSON.stringify(timeline, null, 2) + '\n', 'utf8');
  const skill = syncOpenFilmProjectSkill(outProjDir);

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
    ...(timeline.importWarnings?.length ? { 导入待复核: timeline.importWarnings } : {}),
    剪辑交接: handoff,
    可用带: usableBands,
    工程技能: skill,
    静态粗体字体已就绪: Boolean(fontSrc),
    sha256: SHA(fs.readFileSync(outJsonPath)),
  };
}
