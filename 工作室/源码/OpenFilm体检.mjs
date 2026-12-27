import { materialSources } from './后期/素材来源.mjs';
import { releaseEpisode,verifyDelivery,signedFilesOf,wrongProject } from './后期/交付清单.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SHA, 写入派生文稿, 安全输出路径, 本地路径, 读JSON, 文件摘要, 读取项目同步规则, 解析项目输入路径 } from './存储.mjs';
import { wavDurationSeconds } from './同步检查.mjs';
import { loadAdoptedEpisodeManifests } from './分集派生与核验.mjs';
import { parseEpisodeNumber, episodeTiming } from './连戏与批处理门禁.mjs';
import { characterDebutIndex, debutEpisode, isDebutDeclaration } from './人物首秀.mjs';
import { auditReleaseEncoding, classifyReleaseMaster, MASTER_ENCODE_ARGS, MASTER_CRF, NORMALIZED_CLIP_CRF } from './后期/交付编码.mjs';
import { auditAudioReviewWindows } from './后期/声画动态.mjs';
import { measureLoudnessAsync, probeMedia, resolveMediaBinaries } from './后期/环境与锁.mjs';
import { auditChineseSubtitleAlignment, iterTimelineAudioTracks, probeFrameSignalStats, resolveSilenceDropTargetSections, SILENCE_DROP_TRACK_ALIASES, sourceEvidence, snapshotRenderEffects } from './后期/剪辑精修.mjs';
import { auditOpenFilmHandoff, auditOpenFilmReleaseEvidence } from './后期/剪辑交接.mjs';
import { auditUsableBands } from './后期/可用带.mjs';
import { computeTimelineMediaDigest,legacyTimelineMediaDigest } from './后期/编译与分流.mjs';
import { applyOpenFilmRuntimeEdits, workbenchCut, parseOpenFilmDocument, splitOpenFilmSrc } from './后期/原生工程.mjs';
import { OPENFILM_LOOK_VERSION } from './后期/原生CLI.mjs';
import { hasPendingPublish } from './后期/发布批次.mjs';
import { collectOpenFilmInlineOverlays, resolveOpenFilmCueWindow } from './后期/字幕与叠层时窗.mjs';
import { collectOpenFilmQualityWindows } from './后期/Look质检.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const VOICE_SECTION_RE = /(?:vo|sys|danmaku|cosmic|crowd_lines)/i;
// 只对可识别的弹幕人声轨执行零重叠，混音总线和提示音轨不凭名字片段判为人声。
const DANMAKU_VOICE_RE = /^(?:track_)?(?:vo_dm|vo_danmaku|danmaku(?:voices)?)(?:_[lr])?(?:_auto)?$/iu;
const BGM_AUDIO_RE = /(?:bgm|music|score)/i;
const MASTER_AMB_RE = /(?:^|\/|_)amb_[^/]*master/i;
const SILENT_EXEMPT_VIDEO_RE = /^(?:black(?:_card)?|end_card|title_card|slate)(?:[_-]?\d+)?$/iu;
const SUBDIR_ASSET_RE = /(?:src|href)\s*=\s*["']([^"'#?]+(?:#[^"']*)?)["']/giu;
const PAGE_SUBREF_RE = /(?:src|href|url)\s*\(\s*["']?([^"')#?]+)["']?\s*\)|(?:src|href)\s*=\s*["']([^"'#?]+)["']/giu;

/** Split `src#t=in,out` fragment into `{ rel, start, end }`. */
export function splitSrcFragment(rawSrc) {
  const { rel, start, end } = splitOpenFilmSrc(rawSrc);
  return { rel, start, end };
}

function listFilesRel(dir, rootDir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFilesRel(abs, rootDir));
    else out.push(path.relative(rootDir, abs).replace(/\\/g, '/'));
  }
  return out;
}

function stripHtmlComments(html) {
  return String(html || '').replace(/<!--[\s\S]*?-->/gu, '');
}

function toFiniteOpt(v) {
  return (v === undefined || v === null || v === '') ? NaN : Number(v);
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isInsideDir(targetPath, baseDir) {
  const norm = p => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(baseDir), norm(targetPath));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function collectTimelineSrcRefs(node, jsonPath = '$', out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => collectTimelineSrcRefs(item, `${jsonPath}[${idx}]`, out));
    return out;
  }
  if (typeof node.src === 'string' && node.src.trim()) {
    out.push({ jsonPath: `${jsonPath}.src`, src: node.src.trim() });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k !== 'src' && v && typeof v === 'object') {
      collectTimelineSrcRefs(v, `${jsonPath}.${k}`, out);
    }
  }
  return out;
}

function mergeIntervals(intervals) {
  const valid = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  if (!valid.length) return [];
  const merged = [[valid[0][0], valid[0][1]]];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const [s, e] = valid[i];
    if (s <= prev[1] + 1e-6) prev[1] = Math.max(prev[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

function findUncoveredGaps(winStart, winEnd, mergedCovered, minGapSec) {
  if (!(winEnd > winStart)) return [];
  const gaps = [];
  let cur = winStart;
  for (const [cs, ce] of mergedCovered) {
    if (ce <= cur) continue;
    if (cs >= winEnd) break;
    if (cs - cur >= minGapSec - 1e-6) gaps.push([cur, cs]);
    cur = Math.max(cur, ce);
  }
  if (winEnd - cur >= minGapSec - 1e-6) gaps.push([cur, winEnd]);
  return gaps;
}

function extractLocBadgeCuesFromPage(pageHtml, pageRel) {
  if (!pageHtml || !pageHtml.includes('id="locBadge"')) return [];
  const m = pageHtml.match(/const\s+TIMELINE_CFG\s*=\s*(\{[\s\S]*?\});\s*\r?\n\s*const\s+T\s*=/u);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[1]);
    return (parsed.cues || [])
      .map((c, idx) => ({
        overlayId: path.basename(pageRel, '.html'),
        id: c.id || `${path.basename(pageRel, '.html')}_${idx + 1}`,
        text: String(c.text || ''),
        start: toFiniteOpt(c.start),
        end: toFiniteOpt(c.end),
        anchorShotId: c.anchorShotId ?? c.startShot ?? c.shotId ?? null,
        endAnchorShotId: c.endAnchorShotId ?? c.endShot ?? null,
        allowCrossShot: Boolean(c.allowCrossShot),
      }))
      .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start);
  } catch {
    return [];
  }
}

function filmShotLookup(videoById) {
  return id => {
    const shot = videoById.get(id);
    return shot ? { at: shot.start, endAt: shot.end } : null;
  };
}

function extractCharBadgeCuesFromPage(pageHtml, pageRel) {
  if (!pageHtml || !pageHtml.includes('id="charBadge"')) return [];
  const m = pageHtml.match(/const\s+TIMELINE_CFG\s*=\s*(\{[\s\S]*?\});\s*\r?\n\s*const\s+T\s*=/u);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[1]);
    return (parsed.cues || [])
      .map((c, idx) => {
        const name = String(c.name || c.text || '').trim();
        const role = String(c.role || c.title || c.subLabel || '').trim();
        return {
          overlayId: path.basename(pageRel, '.html'),
          id: c.id || `${path.basename(pageRel, '.html')}_${idx + 1}`,
          name,
          role,
          text: role ? `${name} · ${role}` : name,
          side: String(c.side || parsed.defaultSide || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left',
          y: Number.isFinite(Number(c.y ?? parsed.defaultY)) ? Number(c.y ?? parsed.defaultY) : 684,
          start: toFiniteOpt(c.start),
          end: toFiniteOpt(c.end),
          anchorShotId: c.anchorShotId ?? c.startShot ?? c.shotId ?? null,
          endAnchorShotId: c.endAnchorShotId ?? c.endShot ?? null,
          allowCrossShot: Boolean(c.allowCrossShot),
        };
      })
      .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start);
  } catch {
    return [];
  }
}

function collectCharBadgeCues({ projDir, timeline, compiledPlan, videoById, referencedPages }) {
  if (Array.isArray(compiledPlan?.charBadgeCues)) return compiledPlan.charBadgeCues;

  if (timeline) {
    const cues = [];
    const lookupShot = filmShotLookup(videoById);
    const resolveRawCue = (cue, fallbackShotId, overlayId, idx, fallbackUsesAnchor, defSide = 'left', defY = 684) => {
      const { start, end } = resolveOpenFilmCueWindow(cue, {
        fallbackShotId, overlayType: 'char_badge', fallbackUsesAnchor, lookupShot,
      });
      const startShotId = cue.anchorShotId ?? (fallbackUsesAnchor ? fallbackShotId : null)
        ?? cue.startShot ?? cue.shotId ?? fallbackShotId;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
      const name = String(cue.name || cue.text || '').trim();
      const role = String(cue.role ?? cue.title ?? cue.subLabel ?? '').trim();
      cues.push({
        overlayId,
        id: cue.id || `${overlayId}_${idx + 1}`,
        name,
        role,
        text: role ? `${name} · ${role}` : name,
        side: String(cue.side || defSide).trim().toLowerCase() === 'right' ? 'right' : 'left',
        y: Number.isFinite(Number(cue.y ?? defY)) ? Number(cue.y ?? defY) : 684,
        start,
        end,
        anchorShotId: startShotId || null,
        endAnchorShotId: cue.endAnchorShotId ?? cue.endShot ?? null,
        allowCrossShot: Boolean(cue.allowCrossShot),
      });
    };

    for (const ov of timeline.overlays || []) {
      if (ov?.type !== 'char_badge') continue;
      const ovId = ov.id || 'char_badge';
      const defSide = String(ov.side || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left';
      const defY = Number.isFinite(Number(ov.y)) ? Number(ov.y) : 684;
      (ov.cues || []).forEach((c, idx) => resolveRawCue(c, ov.anchorShotId ?? null, ovId, idx, Boolean(ov.anchorShotId), defSide, defY));
    }
    for (const shot of timeline.shots || []) {
      if (!shot?.hud) continue;
      const specs = Array.isArray(shot.hud) ? shot.hud : [shot.hud];
      specs.forEach((h, hIdx) => {
        if (h?.type !== 'char_badge') return;
        const ovId = h.id || `ov_inline_${shot.id}_${hIdx + 1}`;
        const defSide = String(h.side || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left';
        const defY = Number.isFinite(Number(h.y)) ? Number(h.y) : 684;
        const list = Array.isArray(h.cues) ? h.cues : [h];
        list.forEach((c, cIdx) => resolveRawCue(c, shot.id, ovId, cIdx, false, defSide, defY));
      });
    }
    return cues;
  }

  const pageCues = [];
  for (const pageRel of referencedPages) {
    const pageAbs = path.resolve(projDir, pageRel);
    if (!fs.existsSync(pageAbs)) continue;
    pageCues.push(...extractCharBadgeCuesFromPage(fs.readFileSync(pageAbs, 'utf8'), pageRel));
  }
  return pageCues;
}

function collectLocBadgeCues({ projDir, timeline, compiledPlan, videoById, referencedPages }) {
  if (Array.isArray(compiledPlan?.locBadgeCues)) return compiledPlan.locBadgeCues;

  if (timeline) {
    const cues = [];
    const lookupShot = filmShotLookup(videoById);
    const resolveRawCue = (cue, fallbackShotId, overlayId, idx, fallbackUsesAnchor) => {
      const { start, end } = resolveOpenFilmCueWindow(cue, {
        fallbackShotId, overlayType: 'loc_badge', fallbackUsesAnchor, lookupShot,
      });
      const startShotId = cue.anchorShotId ?? (fallbackUsesAnchor ? fallbackShotId : null)
        ?? cue.startShot ?? cue.shotId ?? fallbackShotId;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
      cues.push({
        overlayId,
        id: cue.id || `${overlayId}_${idx + 1}`,
        text: String(cue.text || ''),
        start,
        end,
        anchorShotId: startShotId || null,
        endAnchorShotId: cue.endAnchorShotId ?? cue.endShot ?? null,
        allowCrossShot: Boolean(cue.allowCrossShot),
      });
    };

    for (const ov of timeline.overlays || []) {
      if (ov?.type !== 'loc_badge') continue;
      const ovId = ov.id || 'loc_badge';
      (ov.cues || []).forEach((c, idx) => resolveRawCue(c, ov.anchorShotId ?? null, ovId, idx, Boolean(ov.anchorShotId)));
    }
    for (const shot of timeline.shots || []) {
      if (!shot?.hud) continue;
      const specs = Array.isArray(shot.hud) ? shot.hud : [shot.hud];
      specs.forEach((h, hIdx) => {
        if (h?.type !== 'loc_badge') return;
        const ovId = h.id || `ov_inline_${shot.id}_${hIdx + 1}`;
        const list = Array.isArray(h.cues) ? h.cues : [h];
        list.forEach((c, cIdx) => resolveRawCue(c, shot.id, ovId, cIdx, false));
      });
    }
    return cues;
  }

  const pageCues = [];
  for (const pageRel of referencedPages) {
    const pageAbs = path.resolve(projDir, pageRel);
    if (!fs.existsSync(pageAbs)) continue;
    pageCues.push(...extractLocBadgeCuesFromPage(fs.readFileSync(pageAbs, 'utf8'), pageRel));
  }
  return pageCues;
}

function latestOpenFilmSpecMtime(projDir) {
  let latestSpecMtimeMs = 0;
  for (const rel of ['film.html', 'timeline.json']) {
    const abs = path.join(projDir, rel);
    if (fs.existsSync(abs)) latestSpecMtimeMs = Math.max(latestSpecMtimeMs, fs.statSync(abs).mtimeMs);
  }
  return latestSpecMtimeMs;
}

function findPrimaryMediaTarget(projDir, preferredRel) {
  const latestSpecMtimeMs = latestOpenFilmSpecMtime(projDir);
  const isFresh = (mtimeMs) => latestSpecMtimeMs === 0 || (mtimeMs + 50 >= latestSpecMtimeMs);
  const baseAbs = path.join(projDir, preferredRel);
  if (fs.existsSync(baseAbs)) {
    const st = fs.statSync(baseAbs);
    if (st.size > 4096 && isFresh(st.mtimeMs)) {
      return { abs: baseAbs, rel: preferredRel };
    }
  }
  const exportsDir = path.join(projDir, 'exports');
  if (!fs.existsSync(exportsDir)) return null;
  const mp4s = fs.readdirSync(exportsDir, { withFileTypes: true })
    .filter(d => d.isFile() && /\.mp4$/iu.test(d.name))
    .map(d => {
      const abs = path.join(exportsDir, d.name);
      const st = fs.statSync(abs);
      return { name: d.name, abs, size: st.size, mtimeMs: st.mtimeMs, isClean: /纯净母版/u.test(d.name) };
    })
    .filter(f => f.size > 4096 && isFresh(f.mtimeMs))
    .sort((a, b) => (Number(b.isClean) - Number(a.isClean)) || (b.mtimeMs - a.mtimeMs));
  if (!mp4s.length) return null;
  return { abs: mp4s[0].abs, rel: `exports/${mp4s[0].name}` };
}

function parseAssTimeToSec(raw) {
  const m = String(raw || '').trim().match(/^(\d+):(\d{1,2}):(\d{1,2})\.(\d{1,2})$/u);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100;
}

function collectProjectSubtitles({ projDir, timeline, compiledPlan, hasCachedPlan, videoById }) {
  // FFmpeg uses the ASS selected by the matching timeline plan, even after native HTML edits.
  const assCandidates = [];
  const compiledAss = compiledPlan?.assRel ? path.join(projDir, compiledPlan.assRel) : null;
  if (compiledAss) assCandidates.push(compiledAss);
  const exportsDir = path.join(projDir, 'exports');
  if (!hasCachedPlan && fs.existsSync(exportsDir)) {
    for (const ent of fs.readdirSync(exportsDir, { withFileTypes: true })) {
      if (ent.isFile() && /\.ass$/iu.test(ent.name)) {
        const abs = path.join(exportsDir, ent.name);
        if (!assCandidates.includes(abs)) assCandidates.push(abs);
      }
    }
  }
  const latestSpecMtimeMs = latestOpenFilmSpecMtime(projDir);
  for (const assAbs of assCandidates) {
    if (!fs.existsSync(assAbs)) continue;
    const st = fs.statSync(assAbs);
    if (assAbs !== compiledAss && st.mtimeMs + 50 < latestSpecMtimeMs) continue;
    const lines = fs.readFileSync(assAbs, 'utf8').split(/\r?\n/u);
    const items = [];
    for (const line of lines) {
      if (!line.startsWith('Dialogue:')) continue;
      const body = line.slice('Dialogue:'.length);
      const parts = body.split(',');
      if (parts.length < 10) continue;
      const start = parseAssTimeToSec(parts[1]);
      const end = parseAssTimeToSec(parts[2]);
      const cueId = String(parts[4] || '').trim() || null;
      const text = parts.slice(9).join(',').trim();
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) {
        items.push({ start, end, text, ...(cueId ? { cueId } : {}) });
      }
    }
    if (items.length || assAbs === compiledAss) return items.sort((a, b) => a.start - b.start);
  }
  if (Array.isArray(timeline?.subtitles) && timeline.subtitles.length) {
    const lookupShot = filmShotLookup(videoById);
    return timeline.subtitles
      .map(s => {
        const { start, end } = resolveOpenFilmCueWindow(s, { lookupShot });
        const cueId = String(s.cueId ?? s.forId ?? s.eventId ?? s.sourceId ?? '').trim() || null;
        return { start, end, text: String(s.text || '').trim(), ...(cueId ? { cueId } : {}) };
      })
      .filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.text)
      .sort((a, b) => a.start - b.start);
  }
  return [];
}

const SUBTITLE_PUNCT_RE = /[\s，。！？、；：“”‘’（）()《》【】—…·,.!?;:'"\-]/gu;

// 音量关键帧是源秒，淡入淡出是成片秒。渐变仍需核同步，只有恒定正增益段用于判定重复。
function nativeGainWindows(audio, speed, attrs, from, to) {
  const settings = attrs.overrides ? JSON.parse(attrs.overrides).find(entry => entry.at === undefined) : null;
  const gain = settings?.volume ?? [];
  const [fadeIn, fadeOut] = settings?.fade ?? [0, 0];
  const steadyIn = audio.clipStart + fadeIn * speed;
  const steadyOut = audio.clipEnd - fadeOut * speed;
  const points = [[-Infinity, gain[0]?.[1] ?? 1], ...gain, [Infinity, gain.at(-1)?.[1] ?? 1]];
  const audible = [];
  const steady = [];
  for (let i = 1; i < points.length; i++) {
    const [left, before] = points[i - 1];
    const [right, after] = points[i];
    const start = Math.max(left, from);
    const end = Math.min(right, to);
    if (end <= start || !(before > 0 || after > 0)) continue;
    audible.push([start, end]);
    if (before === after) steady.push([Math.max(start, steadyIn), Math.min(end, steadyOut)]);
  }
  return { audible, steady: mergeIntervals(steady) };
}

function checkNativeSync(items, videoById, projDir, fps, toleranceSec) {
  const errors = [];
  const copies = new Map();
  for (const { audio, attrs, speed, probe } of items) {
    const video = videoById.get(audio.jlSource);
    if (!video?.rel || video.segmented || path.resolve(projDir, video.rel) !== audio.absPath) continue;
    const streamStart = Math.max(0, probe.audioStartTime);
    const streamEnd = probe.audioDuration > 0 ? streamStart + probe.audioDuration : probe.duration;
    const from = Math.max(video.sourceIn, audio.clipStart, streamStart);
    const to = Math.min(video.sourceIn + video.dur * video.speed, audio.clipEnd, streamEnd);
    let windows;
    try {
      windows = nativeGainWindows(audio, speed, attrs, from, to);
    } catch { continue; } // 无效 overrides 由原生工程校验
    if (!windows.audible.length) continue;
    const label = `${audio.section}/${audio.id}`;
    const key = JSON.stringify([audio.jlSource, audio.absPath, speed]);
    const peers = copies.get(key) ?? [];
    const offset = audio.start - audio.clipStart / speed;
    for (const other of peers) {
      if (Math.abs(offset - other.offset) > 1e-6) continue;
      let overlap = 0;
      for (const [a, b] of windows.steady) {
        for (const [c, d] of other.steady) overlap += Math.max(0, Math.min(b, d) - Math.max(a, c));
      }
      if (overlap > 1e-6) {
        errors.push(`原生同期声重复混入阻断: ${other.label} 与 ${label} 同时混入 video/${video.id} 的同一段原声，恒定增益重叠 ${(overlap / speed).toFixed(3)}s`);
        break;
      }
    }
    peers.push({ label, offset, steady: windows.steady });
    copies.set(key, peers);
    // J/L 允许跨切点。仅对共享的源片段比较时间映射，两端可覆盖匀速变速造成的累积偏差。
    const driftAt = source => Math.abs(
      (audio.start + (source - audio.clipStart) / speed) - (video.start + (source - video.sourceIn) / video.speed),
    );
    const drift = Math.max(driftAt(windows.audible[0][0]), driftAt(windows.audible.at(-1)[1]));
    if (drift > toleranceSec) {
      errors.push(`原生同期声主体漂移阻断: ${label} 与 video/${video.id} 最大偏离 ${drift.toFixed(3)}s（超过 ${fps}fps 1 帧容差，请核对同源裁点、落点和速度）`);
    }
  }
  return errors;
}

export function collectSubtitleWarnings(subs, {
  videoTimeline,
  transitionShotIds,
  shotMetaById = null,
  voiceItems = [],
  fps,
  maxLineChars = 16,
  maxCps = 9.5,
  minDurSec = 0.50,
  comfortStats,
}) {
  // 统计 [上一句结束, 下一句开始) 内实际落入的输出帧，消除帧边界上的浮点误差。
  const frameAtOrAfter = time => Math.ceil(time * fps - 1e-7);
  const gapFrames = (prev, next) => frameAtOrAfter(next.start) - frameAtOrAfter(prev.end);
  const warnings = [];
  if (!subs.length) return warnings;
  const hardCuts = [];
  for (let vi = 1; vi < videoTimeline.length; vi++) {
    const curV = videoTimeline[vi];
    if (transitionShotIds.has(curV.id)) continue;
    const prevV = videoTimeline[vi - 1];
    const cut = curV.start;
    const prevMeta = shotMetaById?.get(prevV.sourceShotId || prevV.id) || shotMetaById?.get(prevV.id) || {};
    const curMeta = shotMetaById?.get(curV.sourceShotId || curV.id) || shotMetaById?.get(curV.id) || {};
    const hasJCutLead = Number(curMeta.audioLeadSec || 0) >= 0.05
      || voiceItems.some(it => it.start < cut - 0.03 && it.end > cut + 0.15);
    const hasLCutTail = (!prevMeta.videoMuted && Number(prevMeta.audioTailSec || 0) >= 0.05)
      || voiceItems.some(it => it.start < cut - 0.15 && it.end > cut + 0.03);
    hardCuts.push({ time: cut, hasJCutLead, hasLCutTail });
  }

  for (let i = 0; i < subs.length; i++) {
    const cur = subs[i];
    const next = i + 1 < subs.length ? subs[i + 1] : null;
    const dur = cur.end - cur.start;
    const stripped = cur.text.replace(/\{[^}]*\}/gu, '');
    const visualLines = stripped.split(/\\N|\r?\n/u).map(l => l.trim()).filter(Boolean);
    const maxLen = visualLines.reduce((m, l) => Math.max(m, [...l].length), 0);
    const spokenChars = [...stripped.replace(/\\N/gu, '').replace(SUBTITLE_PUNCT_RE, '')].length;
    const preview = visualLines.join(' ').slice(0, 16);

    if (visualLines.length > 2) {
      warnings.push('字幕行数超限预警: #' + (i + 1) + ' "' + preview + '" 共 ' + visualLines.length + ' 行，手机大字最多 2 行');
    }
    // 舒适区只进工程统计，不改变闪现或阅读过快的告警阈值。
    if (comfortStats && dur > 0) {
      const cps = spokenChars / dur;
      if (dur < 0.6 - 1e-9 || dur > 7 + 1e-9) comfortStats.停留超出范围.push(i + 1);
      if (spokenChars && (cps < 4 - 1e-9 || cps > 7 + 1e-9)) comfortStats.读速超出范围.push(i + 1);
    }
    if (maxLen > maxLineChars) {
      warnings.push(
        `字幕单行超长预警: #${i + 1} "${preview}" [${cur.start.toFixed(2)}–${cur.end.toFixed(2)}s] 单行 ${maxLen} 字 > ${maxLineChars} 字（手机大字易折成 3 行，建议按语义分行）`,
      );
    }
    const orphanPunctLine = visualLines.slice(1).find(l => /^[，。！？、；：”’》）】…—,.!?;:)\]}]/u.test(l));
    if (orphanPunctLine) {
      warnings.push(
        `字幕行首孤立标点预警: #${i + 1} "${preview}" 折行后次行以标点「${[...orphanPunctLine][0]}」开头，有损成片排版美感`,
      );
    }
    if (dur < minDurSec) {
      warnings.push(
        `字幕阅读过快/闪现预警: #${i + 1} "${preview}" 持续仅 ${dur.toFixed(2)}s < ${minDurSec.toFixed(2)}s（一闪而过难读清）`,
      );
    } else if (spokenChars >= 4 && (spokenChars / dur) > maxCps) {
      warnings.push(
        `字幕阅读过快/闪现预警: #${i + 1} "${preview}" 语速 ${(spokenChars / dur).toFixed(1)} 字/秒 > ${maxCps} 字/秒（共 ${spokenChars} 字 / ${dur.toFixed(2)}s）`,
      );
    }
    if (i > 0) {
      const prev = subs[i - 1];
      const gap = cur.start - prev.end;
      if (gap < -0.005) {
        warnings.push(
          `字幕重叠预警: #${i} [结束 ${prev.end.toFixed(3)}s] 与 #${i + 1} [开始 ${cur.start.toFixed(3)}s] 重叠 ${Math.abs(gap).toFixed(3)}s`,
        );
      } else if (gapFrames(prev, cur) < 2) {
        warnings.push(
          `字幕刷新间隔过短预警: #${i} 与 #${i + 1} 仅间隔 ${(gap * 1000).toFixed(0)}ms（${fps}fps 下不足 2 帧视觉刷新间隙，可用 subtitleOptions.minGapFrames 自动留缝）`,
        );
      }
    }
    for (const { time: cut, hasJCutLead, hasLCutTail } of hardCuts) {
      const dStart = Math.abs(cur.start - cut);
      if (dStart > 0.04 && dStart <= 0.18) {
        // Netflix TTSG：J-Cut 声音提前先入时字幕随声起，豁免画面后切导致的入点闪烁误报
        if (!(hasJCutLead && cur.start < cut)) {
          warnings.push(
            `字幕切点闪烁带预警: #${i + 1} "${preview}" 入点 ${cur.start.toFixed(2)}s 距镜头切点 ${cut.toFixed(2)}s 仅差 ${(dStart * 1000).toFixed(0)}ms（易产生切点闪跳，建议贴齐切点或拉开关隙）`,
          );
          break;
        }
      }
      const dEnd = Math.abs(cur.end - cut);
      if (dEnd > 0.04 && dEnd <= 0.18) {
        // Netflix TTSG：下一句贴齐切点提前 2 帧避让，或 L-Cut 拖尾余音跨过切点自然收口均属合法声画错位
        const nextSnappedToCut = Boolean(
          next
          && cur.end < cut
          && Math.abs(next.start - cut) <= 0.04
          && gapFrames(cur, next) >= 2
          && (next.start - cur.end) <= 0.15,
        );
        const lCutTrailingClose = Boolean(hasLCutTail && cur.end > cut);
        if (!nextSnappedToCut && !lCutTrailingClose) {
          warnings.push(
            `字幕切点闪烁带预警: #${i + 1} "${preview}" 出点 ${cur.end.toFixed(2)}s 距镜头切点 ${cut.toFixed(2)}s 仅差 ${(dEnd * 1000).toFixed(0)}ms（易产生切点闪跳，建议贴齐切点或拉开关隙）`,
          );
          break;
        }
      }
    }
  }
  return warnings;
}

export function collectFakeMontageWarnings({ videoTimeline = [], shotMetaById = null, projectSubs = [], voiceItems = [] }) {
  const warnings = [];
  if (!shotMetaById || videoTimeline.length < 2) return warnings;
  for (let vi = 1; vi < videoTimeline.length; vi++) {
    const v = videoTimeline[vi];
    const dur = Number.isFinite(v.dur) ? v.dur : (Number.isFinite(v.end) && Number.isFinite(v.start) ? v.end - v.start : 0);
    const meta = shotMetaById.get(v.sourceShotId || v.id) || shotMetaById.get(v.id) || {};
    const effTrIn = meta.transitionIn || v.htmlTransitionIn || null;
    if (effTrIn || meta.silentOk || meta.montageSplitOk || !meta.ambientOnly || dur <= 0.5 || dur > 6.5) continue;
    const prevV = videoTimeline[vi - 1];
    const prevMeta = shotMetaById.get(prevV.sourceShotId || prevV.id) || shotMetaById.get(prevV.id) || {};
    const isLiveInsert = meta.pictureDomain === 'live' || meta.pictureDomain === 'private';
    const hasNativeTailBridge = !prevMeta.videoMuted && Number(prevMeta.audioTailSec || 0) >= 0.25;
    if (prevMeta.pictureDomain === 'studio' && isLiveInsert && !hasNativeTailBridge) {
      const pad = Math.min(0.12, dur * 0.15);
      const winStart = v.start + pad;
      const winEnd = (Number.isFinite(v.end) ? v.end : v.start + dur) - pad;
      const hasSub = projectSubs.some(s => Number(s.end) > winStart && Number(s.start) < winEnd);
      const hasOverlayVoice = voiceItems.some(
        it => it.jlSource !== v.id && it.jlSource !== v.sourceShotId && it.end > winStart && it.start < winEnd,
      );
      if (!hasSub && !hasOverlayVoice) {
        warnings.push(
          `音画分家假蒙太奇提醒: video/${prevV.id} → video/${v.id} 演播室解说播完后硬接 ${dur.toFixed(2)}s 纯无声动作插镜，建议裁短坐席画面拉 audioTailSec 声桥或用 cutaways 把动作叠进解说后半段`,
        );
      }
    }
  }
  return warnings;
}

function isVoiceSection(name) {
  if (/danmaku|(?:^|_)vo_dm(?:_|$)/iu.test(name)
    && /(?:^|_)(?:sfx|ding|ambience|bgm|music|mix|master)(?:_|$)/iu.test(name)) return false;
  return VOICE_SECTION_RE.test(name);
}

function isVoiceMetadata(track) {
  const name = String(track ?? '').trim();
  if (/system|cosmic/iu.test(name)) return true;
  if (/bgm|ambience|sfx/iu.test(name)) return false;
  return isVoiceSection(name) || /^(?:dialog(?:ue)?|speech|人声|对白)$/iu.test(name);
}

function hasVoiceReplacementWindow(win, track = null) {
  if (!win || typeof win !== 'object') return false;
  // 分轨编译只对有镜头锚点的对象窗补默认起止时间，数组和镜内 voice 需给全两个端点。
  const absolute = track && toFiniteOpt(track.at ?? track.startSec ?? track.start);
  if (track && !track.anchorShotId && (!track.shotId || Number.isFinite(absolute))) return false;
  const start = Number(Array.isArray(win) ? win[0] : win.start ?? (track ? track.offsetSec ?? track.offsetAt ?? 0 : NaN));
  if (!Number.isFinite(start)) return false;
  if (track && !Array.isArray(win) && win.end == null) return true;
  const end = Number(Array.isArray(win) ? win[1] : win.end);
  return Number.isFinite(end) && end > Math.max(0, start);
}

function buildTimelineAudioMetaMap(projDir, timeline) {
  const map = new Map();
  if (!timeline) return map;
  for (const sh of timeline.shots || []) {
    const v = sh?.voice;
    if (!v?.src) continue;
    const meta = {
      origAbs: path.resolve(projDir, v.src),
      origSrc: String(v.src),
      origIn: Math.max(0, Number(v.in ?? 0)),
      origOut: v.out !== undefined && v.out !== null ? Number(v.out) : null,
      trimOk: Boolean(v.trimOk),
      replacing: hasVoiceReplacementWindow(v.replaceWindow),
      loudnessOk: Boolean(v.loudnessOk),
      preset: String(v.preset || ''),
    };
    const fallback = `id:vo_${sh.id}`;
    if (v.id) map.set(`id:${v.id}`, meta);
    if (!v.id || !map.has(fallback)) map.set(fallback, meta);
    const vExt = path.extname(String(v.src)).toLowerCase() || '.wav';
    map.set(`src:assets/aud_${sh.id}_vo.wav`, meta);
    map.set(`src:assets/aud_${sh.id}_vo${vExt}`, meta);
  }
  for (const [bucket, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const it of items || []) {
      if (!it?.src) continue;
      const trk = it.track || it.section || it.kind || it.role || bucket;
      if (!isVoiceMetadata(trk)) continue;
      const safeId = (it.id || path.basename(it.src, path.extname(it.src))).replace(/[^a-zA-Z0-9_-]/g, '_');
      const meta = {
        origAbs: path.resolve(projDir, it.src),
        origSrc: String(it.src),
        origIn: Math.max(0, Number(it.in ?? 0)),
        origOut: it.out !== undefined && it.out !== null ? Number(it.out) : null,
        trimOk: Boolean(it.trimOk),
        replacing: hasVoiceReplacementWindow(it.replaceWindow, it),
        loudnessOk: Boolean(it.loudnessOk),
        preset: String(it.preset || ''),
      };
      const itExt = path.extname(String(it.src)).toLowerCase() || '.wav';
      map.set(`id:${it.id || safeId}`, meta);
      map.set(`src:assets/${bucket}_${safeId}.wav`, meta);
      map.set(`src:assets/${bucket}_${safeId}${itExt}`, meta);
    }
  }
  return map;
}

function silenceDropSpan(drop) {
  const start = Number(drop?.at ?? drop?.start);
  const length = Number(drop?.duration ?? drop?.durationSec);
  const duration = Number.isFinite(length) && length > 0 ? length : Number(drop?.end) - start;
  return { start, duration };
}

// 仅抽背景音不能豁免同窗仍在播的人声。多条抽静可分别覆盖不同的人声轨。
function silenceDropExemptions(drops, voiceWindows) {
  const windows = [];
  for (const d of drops) {
    const { start, duration } = silenceDropSpan(d);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) continue;
    const span = [Math.max(0, start - 0.08), start + duration + 0.08];
    windows.push({ span, sections: resolveSilenceDropTargetSections(d.tracks) });
  }
  if (!windows.length) return [];
  const protectedVoice = [];
  for (const [section, spans] of voiceWindows) {
    const selected = mergeIntervals(windows.filter(w => w.sections.has('*') || w.sections.has(section)).map(w => w.span));
    for (const [start, end] of spans) protectedVoice.push(...findUncoveredGaps(start, end, selected, 1e-5));
  }
  const audible = mergeIntervals(protectedVoice);
  return mergeIntervals(windows.map(w => w.span)).flatMap(([start, end]) => findUncoveredGaps(start, end, audible, 1e-5));
}

const standardDropSections = new Set(['*', ...Object.values(SILENCE_DROP_TRACK_ALIASES)]);

function auditCueAnchors(timeline, videoById, silenceDrops, warnings) {
  const array = value => Array.isArray(value) ? value : [];
  const shots = array(timeline.shots);
  const ids = new Set(shots.map(s => s?.id).filter(Boolean));
  const anchorTime = (id, label, end = false) => {
    if (ids.size && !ids.has(id)) {
      warnings.push(label + ' 找不到锚点镜头 ' + id);
      return undefined;
    }
    const shot = videoById?.get(id);
    // 未编译时，不能拿各镜素材长度相加猜测转场后的切点。
    return end ? shot?.end : shot?.start ?? (id === shots[0]?.id ? 0 : undefined);
  };
  const checkStart = (cue, label) => {
    const base = anchorTime(cue.anchorShotId, label);
    const offset = Number(cue.offsetSec ?? cue.offsetAt ?? 0);
    if (!Number.isFinite(offset)) warnings.push(label + ' 锚点偏移不是有效秒数');
    if (!Number.isFinite(base) || !Number.isFinite(offset)) return undefined;
    const start = Number((base + offset).toFixed(6));
    if (start < 0) warnings.push(label + ' 偏移后早于片头，编译会截到 0s');
    return Math.max(0, start);
  };

  for (const [bucket, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const item of items) {
      if (!item?.src) continue;
      const label = '外挂音频 ' + (item.id || bucket);
      const absolute = toFiniteOpt(item.at ?? item.startSec ?? item.start);
      const anchorShotId = item.anchorShotId || (!Number.isFinite(absolute) && item.shotId);
      if (anchorShotId) checkStart({ ...item, anchorShotId }, label);
      const endId = item.endAnchorShotId ?? item.endShot;
      if (endId) anchorTime(endId, label, true);
    }
  }
  if (silenceDrops != null && !Array.isArray(silenceDrops)) {
    warnings.push('抽静 silenceDrops 需要数组，当前配置不会参与混音');
  }
  for (const [i, drop] of array(silenceDrops).entries()) {
    const label = '抽静 silenceDrops #' + (i + 1);
    if (!drop || typeof drop !== 'object') {
      warnings.push(label + ' 无效，混音器将忽略');
      continue;
    }
    const sections = resolveSilenceDropTargetSections(drop.tracks);
    if (drop.target != null || (drop.tracks != null && !Array.isArray(drop.tracks) && typeof drop.tracks !== 'string')) {
      warnings.push(label + ' 不读取 target，按 tracks（轨名或数组）选轨，当前解析为 ' + [...sections].join('、'));
    }
    for (const name of sections) {
      if (!standardDropSections.has(name)) warnings.push(label + ' 非标准轨名 ' + String(name) + '，请核对实际混音轨');
    }
    let at = drop.at ?? drop.start;
    if (drop.anchorShotId) {
      at = checkStart(drop, label);
      // 未知的锚点时刻仍能核对独立声明的时长，不能推算绝对 end 对应时长。
      if (at == null && drop.end != null && !(Number(drop.duration ?? drop.durationSec) > 0)) continue;
    } else if (drop.offsetSec != null || drop.offsetAt != null) {
      warnings.push(label + ' 偏移量缺少 anchorShotId，实际只读取 at 或 start');
    }
    const { start, duration } = silenceDropSpan({ ...drop, at });
    if ((!drop.anchorShotId && !Number.isFinite(start)) || !Number.isFinite(duration) || duration <= 0) {
      warnings.push(label + ' 时间窗无效，请核对起点和 duration、durationSec 或 end');
    } else if (duration < 0.2 - 1e-6 || duration > 0.4 + 1e-6) {
      warnings.push('抽静时长提醒: ' + label + ' 持续 ' + duration.toFixed(3) + 's，超出建议的 0.2–0.4s');
    }
  }

  for (const ov of [...array(timeline.overlays), ...collectOpenFilmInlineOverlays(timeline)]) {
    if (ov?.type !== 'live_hud') continue;
    for (const win of array(ov.windows)) {
      for (const cue of array(win?.comments)) {
        const label = '弹幕 ' + (cue?.commentId || ov.id || 'live_hud');
        if (cue?.anchorShotId) checkStart(cue, label);
        if (cue?.endAnchorShotId) anchorTime(cue.endAnchorShotId, label, true);
      }
    }
  }
  // 交接单登记的是左闭右开帧窗。时间重叠不代表位置相交，不能据此判定遮挡。
  const fps = Number(timeline.fps);
  if (!Number.isFinite(fps) || fps <= 0) return;
  const frame = sec => Math.ceil(sec * fps - 1e-7);
  for (const comment of array(timeline.comments)) {
    const frames = comment?.textFrames;
    if (!comment?.text || !Array.isArray(frames) || frames.length !== 2 || !frames.every(Number.isInteger)
      || frames[0] < 0 || frames[1] <= frames[0]) continue;
    for (const sub of array(timeline.subtitles)) {
      if (!sub?.text || !Number.isFinite(sub.start) || !Number.isFinite(sub.end)) continue;
      const first = Math.max(frames[0], frame(sub.start));
      if (first < Math.min(frames[1], frame(sub.end))) {
        warnings.push('弹幕 ' + (comment.commentId || '(未编号)') + ' 登记帧窗与字幕从第 ' + first + ' 帧重合，请核对文字位置');
        break;
      }
    }
  }
}

export function auditTimelineFilterAndSpeedHazards(timeline, { videoById, cueById = videoById, silenceDrops = timeline?.audioMix?.silenceDrops, tier = timeline?.tier } = {}) {
  const warnings = [];
  if (!timeline || typeof timeline !== 'object') return warnings;
  auditCueAnchors(timeline, cueById, silenceDrops, warnings);
  const crfVal = Number(timeline?.render?.crf ?? timeline?.encode?.crf ?? timeline?.crf);
  const stage = String(tier ?? '').trim().toLowerCase();
  const intermediate = stage === 'preview' || stage === 'intermediate';
  const limit = intermediate ? NORMALIZED_CLIP_CRF : MASTER_CRF;
  if (Number.isFinite(crfVal) && crfVal > limit && stage !== 'draft') {
    warnings.push(`[画质压缩风险C3] ${intermediate ? '中间片' : '正式交付'} CRF=${crfVal} > ${limit}，复杂场景易出现压缩色块`);
  }
  for (const sh of timeline.shots || []) {
    const v = sh?.video || {};
    const sid = sh?.id || path.basename(String(v.src || 'shot'));
    const ignored = ['in', 'out'].filter(k => Object.hasOwn(v, k + '_sec') && v[k] !== v[k + '_sec']);
    const fragment = /#t=(?:npt:)?\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?)?$/iu.test(String(v.src || ''));
    if (ignored.length || fragment) {
      const fields = ignored.map(k => k + '_sec');
      if (fragment) fields.push('src 里的 #t=');
      warnings.push(`[裁点字段] ${sid} 的 ${fields.join('、')} 不会被编译器用作裁点，请核对素材路径和 video.in、video.out`);
    }
    const rawFilters = [v.vf, v.extraVf, v.filter, ...(Array.isArray(v.filters) ? v.filters : [])]
      .filter(Boolean).map(String).join(',');
    if (/scale=[^,;]*eval=frame/iu.test(rawFilters)) {
      warnings.push(`[像素抖动风险C2] ${sid}: 滤镜含 scale=...eval=frame，yuv420p 偶像素步进必致 2px 画面抽搐，请改原幅直出或浮点平移`);
    }
    const active = videoById?.get(sid);
    const morphRisk = v.morphHazard === true && (!videoById || (active && !active.segmented));
    const speed = Number(videoById ? active?.speed : v.speed);
    if (morphRisk && Number.isFinite(speed) && speed > 0 && Math.abs(speed - 1) > 0.001) {
      warnings.push(`突变段变速提醒: ${sid} speed=${speed}，请核对标记的突变区间是否已恢复 1.0× 原帧`);
    }
    const retime = String(v.retime || timeline.retime || '').toLowerCase();
    if (!v.allowOpticalFlow && (/minterpolate/iu.test(rawFilters) || (retime === 'optical_flow' && morphRisk))) {
      warnings.push(`[光流融脸风险C2] ${sid}: 含高危 minterpolate/optical_flow 光流插帧，跨变脸或姿态突变必致融脸与断手鬼影，请改纯原帧慢放并保持突变尾段 1.0x 原帧`);
    }
    const brightMatch = rawFilters.match(/eq=[^,;]*brightness=\s*(-?\d+(?:\.\d+)?)/iu);
    const brightVal = brightMatch ? Number(brightMatch[1]) : Number(v.color?.brightness ?? v.grade?.brightness);
    if (Number.isFinite(brightVal) && brightVal <= -0.10 && !/curves=/iu.test(rawFilters)) {
      warnings.push(`[暗部压死风险C3] ${sid}: 大幅负亮度压黑 (brightness=${brightVal}) 易致暗部结块发糊，建议改用锁定黑点的 curves 曲线调色`);
    }
    const shotVol = Number(v.volume ?? sh?.volume ?? 1);
    if (!v.muted && !v.gainOk && !sh?.gainOk && Number.isFinite(shotVol) && shotVol > 1.15) {
      warnings.push(`[高增益削波风险提醒] ${sid}: 原片同期声 volume=${shotVol} > 1.15，高瞬态火光/撞击易削波或踩穿 -1.0 dBTP，请先实测峰值再设增益（确需高增益可标 gainOk: true）`);
    }
  }
  for (const [trackName, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const it of items || []) {
      const vol = Number(it?.volume ?? 1);
      if (!it?.gainOk && Number.isFinite(vol) && vol > 1.15) {
        const aid = it?.id || path.basename(String(it?.src || 'audio'));
        warnings.push(`[高增益削波风险提醒] ${trackName}/${aid}: 音频 volume=${vol} > 1.15，高瞬态易削波，请核对峰值（确需高增益可标 gainOk: true）`);
      }
    }
  }
  return warnings;
}

export function collectVoiceBgmSnrWarnings({ projDir, timeline, voiceItems, bgmItems = [], getBins, minSnrDb = 6.0 }) {
  const warnings = [];
  if (!voiceItems?.length) return warnings;
  const tlMetaByKey = buildTimelineAudioMetaMap(projDir, timeline);
  const readEffDb = (item, extraGainDb = 0) => {
    if (item.audible?.length === 0) return NaN;
    const vol = Number(item.volume ?? 1);
    if (!Number.isFinite(vol) || vol <= 0.001) return NaN;
    const dur = item.clipEnd - item.clipStart;
    if (!(dur >= 0.35 && dur <= 120.0)) return NaN;
    if (!item.absPath || !fs.existsSync(item.absPath) || isAllZeroPcmWav(item.absPath)) return NaN;
    try {
      const rms = measureAudioRmsDb(getBins(), item.absPath, item.clipStart, item.clipEnd);
      return Number.isFinite(rms) && rms > -55 && rms < 0 ? rms + 20 * Math.log10(vol) + extraGainDb : NaN;
    } catch { return NaN; }
  };
  const isLead = item => /(?:vo_main|vo_system|vo_cosmic|voice)/iu.test(item.section);
  const isDm = item => DANMAKU_VOICE_RE.test(item.section);
  // sidechaincompress 的实际衰减取决于输入电平，不能从开关推定已降 8dB。
  const duckEnabled = Boolean(timeline?.audioMix?.duckBgm);

  const leadMeasured = [];
  const dmMeasured = [];
  for (const item of voiceItems) {
    const tlMeta = tlMetaByKey.get(`id:${item.id}`) || tlMetaByKey.get(`src:${item.src}`) || null;
    if (tlMeta?.loudnessOk || tlMeta?.snrOk) continue;
    const origSrc = `${item.src} ${item.id} ${tlMeta?.origSrc || ''}`;
    if (/(?:_native|(?:^|[\s/\\])aud_seg\d+|(?:^|[\s/\\])crowd_|_crowd)/iu.test(origSrc)) continue;
    const presetGain = String(tlMeta?.preset || '').trim().toLowerCase() === 'inner_os' ? 3.7 : 0;
    const effDb = readEffDb(item, presetGain);
    if (!Number.isFinite(effDb)) continue;
    if (isDm(item)) dmMeasured.push({ item, effDb });
    else if (isLead(item)) leadMeasured.push({ item, effDb });
  }

  if (leadMeasured.length >= 2 && dmMeasured.length > 0) {
    const sorted = leadMeasured.map(x => x.effDb).sort((a, b) => a - b);
    const medianLead = sorted[Math.floor(sorted.length / 2)];
    for (const dm of dmMeasured) {
      if (dm.effDb > medianLead + 1.0) {
        warnings.push(`[弹幕压过主角人声C4] ${dm.item.id} (${dm.effDb.toFixed(1)}dB) 高于主对白中位 (${medianLead.toFixed(1)}dB)，规范要求弹幕压在主角干声下方 -2.5~-4.5 dB`);
        break;
      }
    }
  }

  if (bgmItems.length > 0 && leadMeasured.length > 0) {
    const bgmCache = new Map();
    for (const lead of leadMeasured) {
      for (const bgm of bgmItems) {
        let ov = 0;
        let ovStart = 0;
        for (const [vs, ve] of lead.item.audible ?? [[lead.item.start, lead.item.end]]) {
          for (const [bs, be] of bgm.audible ?? [[bgm.start, bgm.end]]) {
            const start = Math.max(vs, bs);
            const span = Math.min(ve, be) - start;
            if (span > ov) { ov = span; ovStart = start; }
          }
        }
        if (ov < 0.5) continue;
        const speed = bgm.speed > 0 ? bgm.speed : 1;
        const ovStartInBgm = bgm.clipStart + (ovStart - bgm.start) * speed;
        const ovEndInBgm = Math.min(bgm.clipEnd, ovStartInBgm + ov * speed);
        if (ovEndInBgm - ovStartInBgm < 0.4) continue;
        const cKey = JSON.stringify([bgm.absPath, bgm.volume, ovStartInBgm, ovEndInBgm]);
        let bgmEff = bgmCache.get(cKey);
        if (bgmEff === undefined) {
          bgmEff = readEffDb({ ...bgm, clipStart: ovStartInBgm, clipEnd: ovEndInBgm });
          bgmCache.set(cKey, bgmEff);
        }
        if (Number.isFinite(bgmEff) && bgmEff > -45 && (lead.effDb - bgmEff) < minSnrDb) {
          warnings.push(`[人声配乐信噪比偏低C4] ${lead.item.id} (${lead.effDb.toFixed(1)}dB) 相对 ${bgm.id} (${bgmEff.toFixed(1)}dB) 混音前余量 ${(lead.effDb - bgmEff).toFixed(1)}dB < ${minSnrDb}dB，${duckEnabled ? '请核听侧链处理后的成片' : '未开启侧链，请核听人声与配乐'}`);
          break;
        }
      }
    }
  }
  return warnings;
}

function collectVoiceLoudnessWarnings({ projDir, timeline, voiceItems, getBins, maxAdjacentJumpDb = 8.0 }) {
  const warnings = [];
  const measured = [];
  const tlMetaByKey = buildTimelineAudioMetaMap(projDir, timeline);
  for (const item of voiceItems) {
    if (!/(?:vo_main|vo_system|vo_cosmic|voice)/iu.test(item.section)) continue;
    const tlMeta = tlMetaByKey.get(`id:${item.id}`) || tlMetaByKey.get(`src:${item.src}`) || null;
    if (tlMeta?.loudnessOk) continue;
    const origBase = tlMeta?.origAbs ? path.basename(tlMeta.origAbs) : '';
    const origSrc = tlMeta?.origSrc || '';
    if (/(?:_native|(?:^|[\s/\\])aud_seg\d+|(?:^|[\s/\\])crowd_|_crowd)/iu.test(`${item.src} ${item.id} ${origBase} ${origSrc}`)) continue;
    const vol = Number(item.volume ?? 1);
    if (!Number.isFinite(vol) || vol <= 0.001) continue;
    const dur = item.clipEnd - item.clipStart;
    if (!(dur >= 0.35 && dur <= 10.0)) continue;
    if (!fs.existsSync(item.absPath) || isAllZeroPcmWav(item.absPath)) continue;
    let rms = NaN;
    try {
      rms = measureAudioRmsDb(getBins(), item.absPath, item.clipStart, item.clipEnd);
    } catch {
      continue;
    }
    if (Number.isFinite(rms) && rms > -45 && rms < 0) {
      const presetGainDb = String(tlMeta?.preset || '').trim().toLowerCase() === 'inner_os' ? 3.7 : 0;
      const effectiveDb = rms + 20 * Math.log10(vol) + presetGainDb;
      if (Number.isFinite(effectiveDb) && effectiveDb > -50) {
        measured.push({ id: item.id, section: item.section, start: item.start, rms: effectiveDb });
      }
    }
  }
  if (measured.length < 2) return warnings;
  measured.sort((a, b) => a.start - b.start);
  // 仅对同轨紧邻对白超过 8dB 的剧烈突变报警（允许跨场耳语到怒吼的正常戏剧音量起伏）
  for (let i = 1; i < measured.length; i++) {
    const prev = measured[i - 1];
    const cur = measured[i];
    if (prev.section !== cur.section || cur.start - prev.start > 8.0) continue;
    const delta = Math.abs(cur.rms - prev.rms);
    if (delta > maxAdjacentJumpDb) {
      warnings.push(
        `相邻对白响度剧变预警: ${prev.id} (${prev.rms.toFixed(1)}dB) → ${cur.id} (${cur.rms.toFixed(1)}dB) 相差 ${delta.toFixed(1)}dB > ${maxAdjacentJumpDb}dB（若非耳语转怒吼，建议微调 volume）`,
      );
      break;
    }
  }
  return warnings;
}

function collectSameSceneColorWarnings({ projDir, videoTimeline, shotMetaById, transitionShotIds, fps, getBins }) {
  const warnings = [];
  if (videoTimeline.length < 2) return warnings;
  const pairs = [];
  for (let i = 1; i < videoTimeline.length; i++) {
    const prev = videoTimeline[i - 1];
    const cur = videoTimeline[i];
    if (!prev.scene || !cur.scene || prev.scene !== cur.scene) continue;
    if (transitionShotIds.has(cur.id)) continue;
    const prevMeta = shotMetaById.get(prev.id);
    const curMeta = shotMetaById.get(cur.id);
    // 仅由当前镜的 colorJumpOk 豁免其入点跳色，避免误豁免下游接点；首尾淡入淡出切点跳过
    if (curMeta?.colorJumpOk) continue;
    if (Number(prevMeta?.fadeOut || 0) > 0.01 || Number(curMeta?.fadeIn || 0) > 0.01) continue;
    if (prev.dur < 0.25 || cur.dur < 0.25) continue;
    pairs.push({ prev, cur, cutAt: cur.start });
  }
  if (!pairs.length) return warnings;
  const target = findPrimaryMediaTarget(projDir, '.pipeline-cache/base_video_only.mp4');
  if (!target) return warnings;
  const bins = getBins();
  const offset = Math.max(0.06, 2 / (fps || 24));
  for (const { prev, cur, cutAt } of pairs) {
    const before = probeFrameSignalStats(bins, target.abs, Math.max(0, cutAt - offset));
    const after = probeFrameSignalStats(bins, target.abs, cutAt + offset);
    if (!before || !after) continue;
    const dY = after.y - before.y;
    const dU = after.u - before.u;
    const dV = after.v - before.v;
    if (Math.abs(dY) > 32 || Math.abs(dU) > 14 || Math.abs(dV) > 14) {
      const hintParts = [];
      if (Math.abs(dY) > 32) {
        const brightSuggest = Number((-dY / 450).toFixed(2));
        hintParts.push(`brightness≈${brightSuggest > 0 ? '+' : ''}${brightSuggest}`);
      }
      if (Math.abs(dU) > 14 || Math.abs(dV) > 14) {
        const tempSuggest = Number((((before.v - after.v) - (before.u - after.u)) / 180).toFixed(2));
        hintParts.push(`temp≈${tempSuggest > 0 ? '+' : ''}${tempSuggest}`);
      }
      warnings.push(
        `同场景跨镜光色跳变预警 (${prev.scene}): ${prev.id} → ${cur.id} 切点 ${cutAt.toFixed(2)}s 处 ΔY=${dY > 0 ? '+' : ''}${dY.toFixed(1)}, ΔU=${dU > 0 ? '+' : ''}${dU.toFixed(1)}, ΔV=${dV > 0 ? '+' : ''}${dV.toFixed(1)}（建议在 ${cur.id}.grade 微调 ${hintParts.join(' / ')}，若有意光变请标 colorJumpOk: true）`,
      );
    }
  }
  return warnings;
}

function parseSilenceWindowsFromStderr(stderr, totalDur) {
  const rawSilences = [];
  let curStart = null;
  for (const line of String(stderr || '').split(/\r?\n/u)) {
    const sm = line.match(/silence_start:\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/iu);
    if (sm) {
      curStart = Math.max(0, Number(sm[1]));
      continue;
    }
    const em = line.match(/silence_end:\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/iu);
    if (em && curStart !== null) {
      const endVal = Number(em[1]);
      if (Number.isFinite(endVal) && endVal > curStart) rawSilences.push([curStart, endVal]);
      curStart = null;
    }
  }
  if (curStart !== null && totalDur > curStart) {
    rawSilences.push([curStart, totalDur]);
  }
  return rawSilences;
}

function isAllZeroPcmWav(filePath) {
  if (!String(filePath || '').toLowerCase().endsWith('.wav')) return false;
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return false;
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const size = buf.readUInt32LE(offset + 4);
      if (id === 'data') {
        const start = offset + 8;
        const end = Math.min(buf.length, start + size);
        for (let i = start; i < end; i++) {
          if (buf[i] !== 0) return false;
        }
        return true;
      }
      offset += 8 + size + (size % 2);
    }
    return false;
  } catch {
    return false;
  }
}

function parseAllRmsDbValues(stderr) {
  const vals = [];
  for (const m of String(stderr || '').matchAll(/RMS level dB:\s*(-inf|-?\d+(?:\.\d+)?)/giu)) {
    vals.push(m[1].toLowerCase() === '-inf' ? -120 : Number(m[1]));
  }
  return vals;
}

function measureAudioRmsDb(bins, targetAbs, startSec, endSec) {
  if (!(endSec > startSec + 0.005)) return NaN;
  const res = spawnSync(
    bins.ffmpeg,
    [
      '-hide_banner', '-nostats',
      '-ss', String(startSec),
      '-to', String(endSec),
      '-i', targetAbs,
      '-af', 'astats=metadata=0:reset=0',
      '-f', 'null', '-',
    ],
    { encoding: 'utf8', env: bins.env, maxBuffer: 4 * 1024 * 1024, timeout: 15000, windowsHide: true },
  );
  if (res.error || res.status !== 0) return NaN;
  const vals = parseAllRmsDbValues(res.stderr);
  return vals.length ? vals[vals.length - 1] : NaN;
}

function measureExplicitCutTailRms(bins, targetAbs, cutIn, cutOut, srcDur) {
  const preStart = Math.max(cutIn, cutOut - 0.08);
  const postEnd = Math.min(srcDur, cutOut + 0.10);
  if (!(postEnd > cutOut + 0.01)) return null;
  const overall = measureAudioRmsDb(bins, targetAbs, cutIn, cutOut);
  const preCut = measureAudioRmsDb(bins, targetAbs, preStart, cutOut);
  const postCut = measureAudioRmsDb(bins, targetAbs, cutOut, postEnd);
  return { overall, preCut, postCut };
}

function collectVoiceTrimWarnings({ projDir, timeline, voiceItems, getBins, leadSilenceThresholdSec, silenceNoiseDb }) {
  const warnings = [];
  if (!voiceItems.length) return warnings;

  const tlMetaByKey = buildTimelineAudioMetaMap(projDir, timeline);

  for (const item of voiceItems) {
    const tlMeta = tlMetaByKey.get(`id:${item.id}`) || tlMetaByKey.get(`src:${item.src}`) || null;
    if (item.trimOk || tlMeta?.trimOk) continue;
    const origBase = tlMeta?.origAbs ? path.basename(tlMeta.origAbs) : '';
    if (/(?:_native|^aud_seg\d+|^crowd_|_crowd)/iu.test(`${item.src} ${item.id} ${origBase}`)) continue;

    const itemDur = item.clipEnd - item.clipStart;
    if (!(itemDur >= 0.35)) continue;

    const useOrigFromTimeline = Boolean(
      tlMeta?.origAbs
      && fs.existsSync(tlMeta.origAbs)
      && item.clipStart <= 0.001
      && item.clipEnd >= item.rawDur - 0.015,
    );
    const targetAbs = useOrigFromTimeline ? tlMeta.origAbs : item.absPath;
    if (!fs.existsSync(targetAbs) || isAllZeroPcmWav(targetAbs)) continue;

    let bins;
    let targetProbe;
    try {
      bins = getBins();
      targetProbe = probeMedia(bins.ffprobe, targetAbs, bins.env);
    } catch {
      continue;
    }
    if (!targetProbe.hasAudio || !(targetProbe.duration >= 0.35)) continue;

    const srcDur = targetProbe.duration;
    const cutIn = useOrigFromTimeline ? Math.min(srcDur, tlMeta.origIn) : Math.min(srcDur, item.clipStart);
    const cutOut = useOrigFromTimeline
      ? (tlMeta.origOut !== null ? Math.min(srcDur, tlMeta.origOut) : srcDur)
      : Math.min(srcDur, item.clipEnd);
    const clipDur = cutOut - cutIn;
    if (!(clipDur >= 0.35)) continue;

    const silRes = spawnSync(
      bins.ffmpeg,
      [
        '-hide_banner', '-nostats',
        '-ss', String(cutIn),
        '-to', String(cutOut),
        '-i', targetAbs,
        '-af', `silencedetect=n=${silenceNoiseDb}dB:d=0.03`,
        '-f', 'null', '-',
      ],
      { encoding: 'utf8', env: bins.env, maxBuffer: 4 * 1024 * 1024, timeout: 15000, windowsHide: true },
    );
    if (silRes.error || silRes.status !== 0) continue;
    const silences = parseSilenceWindowsFromStderr(silRes.stderr, clipDur);
    const tail = silences.at(-1);
    const reachesEnd = tail && tail[1] >= clipDur - 0.001;
    if (tlMeta?.replacing && reachesEnd && tail[0] > 0) {
      // 原声可能已做 atempo，按实际播放时长折算末尾静音，不从文件总长推断说话结束点。
      const guardSec = (clipDur - tail[0]) * (item.end - item.start) / clipDur;
      if (guardSec > 0 && guardSec < 0.12 - 1e-4) {
        warnings.push(`替音护尾不足提醒: ${item.section}/${item.id} 实播尾静音约 ${guardSec.toFixed(3)}s，核听末字并检查 0.12–0.15s 余量`);
      }
    }

    if (silences.length > 0 && silences[0][0] <= 0.03) {
      const leadSec = silences[0][1];
      if (leadSec < clipDur - 0.05 && leadSec >= leadSilenceThresholdSec) {
        warnings.push(
          `人声前导静音过长预警: ${item.section}/${item.id} 开头连续静音 ${leadSec.toFixed(3)}s ≥ ${leadSilenceThresholdSec}s（易致人物张嘴半天没声，建议收紧 in 裁点或校准 offsetSec）`,
        );
      }
    }

    const warnUnmeasuredTail = (overall, last20) => {
      if (!tlMeta?.replacing || reachesEnd || !(overall > -55)) return;
      const note = last20 === -120 ? '（末 20ms 为数字静音）' : '';
      warnings.push(`替音护尾待核: ${item.section}/${item.id} 未测得连续 30ms 尾静音${note}，请核听末字`);
    };
    const hasExplicitTailTrim = cutOut < srcDur - 0.04;
    if (hasExplicitTailTrim) {
      const m = measureExplicitCutTailRms(bins, targetAbs, cutIn, cutOut, srcDur);
      warnUnmeasuredTail(m?.overall);
      if (
        m
        && Number.isFinite(m.overall) && m.overall > -45
        && Number.isFinite(m.preCut) && m.preCut > -34 && m.preCut >= m.overall - 10
        && Number.isFinite(m.postCut) && m.postCut > -35
      ) {
        warnings.push(
          `人声切吞尾字预警: ${item.section}/${item.id} 裁切尾点 out=${cutOut.toFixed(3)}s（源长 ${srcDur.toFixed(3)}s）切在有声字尾上（切前80ms=${m.preCut.toFixed(1)}dB / 切后100ms=${m.postCut.toFixed(1)}dB，建议放宽 out 留 0.12–0.15s 护尾）`,
        );
      }
    } else {
      // Pre-trimmed file: check hard truncation even when the clip has no internal pause at all
      const hasTailSilence = silences.length > 0 && silences[silences.length - 1][1] >= clipDur - 0.015;
      if (!hasTailSilence || (tlMeta?.replacing && !reachesEnd)) {
        const overall = measureAudioRmsDb(bins, targetAbs, cutIn, cutOut);
        const last20 = measureAudioRmsDb(bins, targetAbs, Math.max(cutIn, cutOut - 0.02), cutOut);
        warnUnmeasuredTail(overall, last20);
        if (!hasTailSilence && Number.isFinite(overall) && overall > -45 && Number.isFinite(last20) && last20 > -18 && last20 >= overall) {
          warnings.push(
            `人声尾字疑似硬截断预警: ${item.section}/${item.id} 末尾 20ms 仍保持高声压 (${last20.toFixed(1)}dB ≥ 整句均值 ${overall.toFixed(1)}dB)，疑似预裁切吞尾字，建议核听并留足 0.12–0.15s 护尾余量`,
          );
        }
      }
    }
  }
  return warnings;
}

function detectDigitalSilenceGaps(bins, targetAbs, { noiseDb, minSec, headExemptSec, tailExemptSec, mergedExempt, probe, audioSpan }) {
  let totalDur = 0;
  try {
    const p = probe ?? probeMedia(bins.ffprobe, targetAbs, bins.env);
    if (!p.hasAudio || !Number.isFinite(p.duration) || p.duration <= 0) return null;
    totalDur = audioSpan ? p.videoDuration : p.duration;
  } catch {
    return null;
  }
  const winStart = Math.max(0, headExemptSec);
  const winEnd = totalDur - Math.max(0, tailExemptSec);
  if (winEnd - winStart < minSec) return [];

  const res = spawnSync(
    bins.ffmpeg,
    [
      '-hide_banner', '-nostats',
      '-i', targetAbs,
      '-vn',
      '-af', `silencedetect=n=${noiseDb}dB:d=${minSec}`,
      '-f', 'null', '-',
    ],
    { encoding: 'utf8', env: bins.env, maxBuffer: 8 * 1024 * 1024, timeout: 60000, windowsHide: true },
  );
  if (res.error || res.status !== 0) return null;
  const rawSilences = parseSilenceWindowsFromStderr(res.stderr, totalDur);
  // silencedetect 只能看到已编码的采样，未被音轨覆盖的画面首尾另计。
  if (audioSpan) rawSilences.push([0, audioSpan[0]], [audioSpan[1], totalDur]);

  const hits = [];
  for (const [rs, re] of mergeIntervals(rawSilences)) {
    const cs = Math.max(rs, winStart);
    const ce = Math.min(re, winEnd);
    if (ce - cs < minSec - 1e-6) continue;
    for (const [gs, ge] of findUncoveredGaps(cs, ce, mergedExempt, minSec)) {
      hits.push([gs, ge]);
    }
  }
  return hits;
}

// 只验正式交付的实际编码成品。阈值低于 24 位 PCM 的最小非零幅度，保留低电平环境音。
export function auditMasterDigitalSilence(bins, file, mergedExempt = [], probe = null) {
  const incomplete = { status: 'incomplete', errors: [], warnings: ['母版静音检测未完成，需人工核听'] };
  try { probe ??= probeMedia(bins.ffprobe, file, bins.env); }
  catch { return incomplete; }
  const offset = probe.audioStartTime - probe.videoStartTime;
  if (!Number.isFinite(offset) || ![probe.audioDuration, probe.videoDuration].every(s => Number.isFinite(s) && s > 0)) {
    return incomplete;
  }
  const holes = detectDigitalSilenceGaps(bins, file, {
    noiseDb: -150, minSec: 0.45, headExemptSec: 0.5, tailExemptSec: 1.5, mergedExempt, probe,
    audioSpan: [offset, offset + probe.audioDuration],
  });
  if (!holes) return incomplete;
  return {
    status: holes.length ? 'blocked' : 'passed',
    errors: holes.map(([a,b]) => `母版未豁免数字死寂 [${a.toFixed(3)}–${b.toFixed(3)}s]`),
    warnings: [],
  };
}

/**
 * Audit a single OpenFilm project directory (`film.html`, `assets/`, `pages/`, `fonts/`).
 * Detects missing references, orphan unlinked assets/pages, voice overlaps, slowdowns,
 * loc_badge scene-cut spill, dialogue speed > 1.05, silence gaps, digital dead-silence holes, and cache residue.
 */
export function auditOpenFilmProjectDir(
  projDir,
  {
    slowVideoThreshold = 0.80,
    voiceOverlapToleranceSec = 0.08,
    maxDialogueSpeed = 1.05,
    locBadgeSpillToleranceSec = 0.05,
    silenceGapThresholdSec = 1.2,
    checkVoiceTrim = true,
    voiceLeadSilenceThresholdSec = 0.45,
    voiceSilenceNoiseDb = -38,
    checkDigitalSilence = true,
    digitalSilenceNoiseDb = -60,
    digitalSilenceMinSec = 0.45,
    digitalSilenceHeadExemptSec = 0.5,
    digitalSilenceTailExemptSec = 1.5,
    checkSubtitles = true,
    checkPacingAndStyle = true,
    checkVoiceLoudness = true,
    maxDialogueLoudnessJumpDb = 8.0,
    maxDialogueLoudnessRangeDb = null,
    checkColorContinuity = true,
    checkForeignSubtitles = 'auto',
    tier = 'preview',
    ctx = null,
    bins = null,
    effectivePlan = null,
    studioRoot = REPO_ROOT,
  } = {},
) {
  const errors = [];
  const warnings = [];
  const filmPath = path.join(projDir, 'film.html');
  if (!fs.existsSync(filmPath)) {
    errors.push(`找不到 film.html: ${projDir}`);
    return { 工程目录: projDir, 状态: 'blocked', 错误: errors, 警告: warnings, 统计: {} };
  }

  const rawHtml = fs.readFileSync(filmPath, 'utf8');
  const html = stripHtmlComments(rawHtml);

  const referencedAssets = new Set();
  const referencedPages = new Set();
  const referencedFonts = new Set();

  // Collect references from film.html
  for (const m of html.matchAll(SUBDIR_ASSET_RE)) {
    const rawTarget = (m[1] || '').split('#')[0].split('?')[0].trim();
    if (!rawTarget || /^(?:https?:|data:|javascript:|mailto:)/i.test(rawTarget)) continue;
    const norm = rawTarget.replace(/\\/g, '/');
    const abs = path.resolve(projDir, norm);
    if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
      errors.push(`缺失或空引用: ${norm}`);
      continue;
    }
    if (norm.startsWith('assets/')) referencedAssets.add(norm);
    else if (norm.startsWith('pages/')) referencedPages.add(norm);
    else if (norm.startsWith('fonts/')) referencedFonts.add(norm);
  }

  // Collect secondary references inside referenced pages/*.html
  for (const pageRel of referencedPages) {
    const pageAbs = path.resolve(projDir, pageRel);
    const pageText = stripHtmlComments(fs.readFileSync(pageAbs, 'utf8'));
    for (const m of pageText.matchAll(PAGE_SUBREF_RE)) {
      const rawTarget = (m[1] ?? m[2] ?? '').split('#')[0].split('?')[0].trim();
      if (!rawTarget || /^(?:https?:|data:|javascript:|mailto:|#)/i.test(rawTarget)) continue;
      const abs = path.resolve(path.dirname(pageAbs), rawTarget);
      const relFromProj = path.relative(projDir, abs).replace(/\\/g, '/');
      if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
        errors.push(`页面 ${pageRel} 引用缺失或为空: ${rawTarget}`);
        continue;
      }
      if (relFromProj.startsWith('assets/')) referencedAssets.add(relFromProj);
      else if (relFromProj.startsWith('pages/')) referencedPages.add(relFromProj);
      else if (relFromProj.startsWith('fonts/')) referencedFonts.add(relFromProj);
    }
  }

  // Check orphan assets/ and pages/（试剪期暂存备选切片给温和提醒，不再 P0 阻断）
  const diskAssets = listFilesRel(path.join(projDir, 'assets'), projDir);
  for (const rel of diskAssets) {
    if (!referencedAssets.has(rel)) {
      warnings.push(`未引用备用媒体提醒: ${rel}`);
    }
  }
  const diskPages = listFilesRel(path.join(projDir, 'pages'), projDir).filter(p => p.endsWith('.html'));
  for (const rel of diskPages) {
    if (!referencedPages.has(rel)) {
      warnings.push(`未引用备用页面提醒: ${rel}`);
    }
  }

  let cachedBins = bins;
  const getBins = () => {
    if (!cachedBins) cachedBins = resolveMediaBinaries();
    return cachedBins;
  };
  const timelinePath = path.join(projDir, 'timeline.json');
  let timeline = null;
  let timelineSha256 = null;
  if (fs.existsSync(timelinePath)) {
    try {
      const bytes = fs.readFileSync(timelinePath);
      timeline = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
      timelineSha256 = SHA(bytes);
    } catch (err) {
      errors.push(`timeline.json JSON 语法损坏: ${err?.message || String(err)}`);
    }
  }
  // 版权测试曲隔离阻断：仅拦截显式归类在 素材库/音乐/未核版权测试/ 目录或文件名标明 未核版权/未授权测试 的测试曲，不误伤用户自存商用 BGM
  const unlicensedMusicDir = path.resolve(studioRoot, '素材库', '音乐', '未核版权测试');
  const UNLICENSED_TEST_NAME_RE = /(?:未核版权|未授权|测试曲|unlicensed[_\-\s]?test)/iu;
  let realMusicDir = unlicensedMusicDir;
  const unlicensedAudioShaMap = new Map();
  try {
    if (fs.existsSync(unlicensedMusicDir)) {
      realMusicDir = fs.realpathSync(unlicensedMusicDir);
      const walkMusic = dir => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) walkMusic(full);
          else if (ent.isFile() && /\.(?:mp3|wav|m4a|aac|flac|ogg)$/iu.test(ent.name)) {
            unlicensedAudioShaMap.set(文件摘要(full).sha256, ent.name);
          }
        }
      };
      walkMusic(realMusicDir);
    }
  } catch {}

  const checkedUnlicensedAbs = new Set();
  const verifyAudioNotUnlicensed = (resolved, label, rawSrc) => {
    if (!resolved || checkedUnlicensedAbs.has(resolved)) return;
    checkedUnlicensedAbs.add(resolved);
    let realResolved = resolved;
    try {
      if (fs.existsSync(resolved)) realResolved = fs.realpathSync(resolved);
    } catch {}
    if (
      isInsideDir(resolved, unlicensedMusicDir)
      || isInsideDir(realResolved, realMusicDir)
      || UNLICENSED_TEST_NAME_RE.test(path.basename(rawSrc || ''))
    ) {
      errors.push(
        `${label} 引用了未核版权测试曲 "${rawSrc}"（请替换为已核授权或自制配乐）`,
      );
      return;
    }
    if (unlicensedAudioShaMap.size > 0 && fs.existsSync(realResolved) && /\.(?:mp3|wav|m4a|aac|flac|ogg)$/iu.test(realResolved)) {
      try {
        const hitName = unlicensedAudioShaMap.get(文件摘要(realResolved).sha256);
        if (hitName) {
          errors.push(
            `${label} 引用的音频 "${rawSrc}" 内容哈希与未核版权测试曲 ${hitName} 一致（请替换为商用授权配乐）`,
          );
        }
      } catch {}
    }
  };

  if (timeline) {
    for (const ref of collectTimelineSrcRefs(timeline)) {
      const cleanRel = splitSrcFragment(ref.src).rel.split('?')[0].trim();
      if (!cleanRel || /^(?:https?:|data:|javascript:|mailto:)/i.test(cleanRel)) continue;
      let resolved;
      if (cleanRel.startsWith('file://')) {
        try {
          resolved = fileURLToPath(cleanRel);
        } catch {
          continue;
        }
      } else {
        resolved = path.resolve(projDir, cleanRel);
      }
      verifyAudioNotUnlicensed(resolved, `timeline.json (${ref.jsonPath})`, ref.src);
    }
  }
  for (const relAsset of referencedAssets) {
    if (/\.(?:mp3|wav|m4a|aac|flac|ogg)$/iu.test(relAsset)) {
      verifyAudioNotUnlicensed(path.resolve(projDir, relAsset), 'film.html', relAsset);
    }
  }
  const cachedPlan = readJsonSafe(path.join(projDir, '.pipeline-cache', 'compiled_plan.json'));
  const isFormalHandoff = tier === 'master' && Boolean(ctx || timeline?.editorialIdentity);
  const isFreshPlan = Boolean(timeline && cachedPlan?.timelineSha256 === timelineSha256);
  const compiledPlan = isFreshPlan ? cachedPlan : null;
  const filmSha256 = SHA(rawHtml);
  // Studio may change track switches or move clips without rewriting timeline.json.
  const timePlan = compiledPlan?.nativeCompile?.filmSha256 === filmSha256 ? compiledPlan : null;
  let handoffPlan = compiledPlan;
  if (isFormalHandoff && !compiledPlan) errors.push('剪辑交接缺少最新编译计划，须重新编译后核对最终帧窗');
  if (isFormalHandoff && compiledPlan) {
    try {
      handoffPlan = effectivePlan ?? applyOpenFilmRuntimeEdits({ projDir, plan: compiledPlan, bins: getBins(), tier });
      if (handoffPlan.timelineSha256 !== timelineSha256 || handoffPlan.nativeState?.filmSha256 !== filmSha256) {
        throw new Error('体检期间工作副本发生变更，请保存后重试');
      }
    } catch (error) {
      handoffPlan = null;
      errors.push(`OpenFilm 生效剪辑无法复验：${error.message}`);
    }
  }
  const handoff = auditOpenFilmHandoff({
    ctx, projDir, timeline, plan: handoffPlan, html: rawHtml, formal: isFormalHandoff,
  });
  errors.push(...handoff.errors);
  warnings.push(...handoff.warnings);
  const usable = auditUsableBands({ projDir, timeline, plan: handoffPlan, formal: isFormalHandoff });
  errors.push(...usable.errors);
  warnings.push(...usable.warnings);
  const shotMetaById = new Map();
  const transitionShotIds = new Set();
  const targetWidth = Number(timeline?.width);
  const targetHeight = Number(timeline?.height);
  const isPortrait = targetWidth > 0 && targetHeight > targetWidth;
  for (const sh of timeline?.shots || []) {
    if (!sh?.id) continue;
    if (sh.transitionIn && Number(sh.transitionIn.duration ?? sh.transitionIn.durationSec ?? 0) > 0) {
      transitionShotIds.add(sh.id);
    }
    const tlReplaceWins = [];
    for (const rw of (Array.isArray(sh.video?.replaceWindows) ? sh.video.replaceWindows : [])) {
      const ws = Array.isArray(rw) ? Number(rw[0]) : Number(rw?.start);
      const we = Array.isArray(rw) ? Number(rw[1]) : Number(rw?.end);
      if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) tlReplaceWins.push([ws, we]);
    }
    if (sh.voice?.replaceWindow) {
      const rw = sh.voice.replaceWindow;
      const ws = Array.isArray(rw) ? Number(rw[0]) : Number(rw?.start);
      const we = Array.isArray(rw) ? Number(rw[1]) : Number(rw?.end);
      if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) tlReplaceWins.push([ws, we]);
    }
    shotMetaById.set(sh.id, {
      checkPortraitFit: isPortrait && !sh.reframe && String(sh.fitMode ?? timeline.fitMode ?? 'contain').toLowerCase() !== 'cover',
      scene: sh.scene ?? sh.sceneId ?? sh.location ?? null,
      pictureDomain: String(sh.pictureDomain || '').trim().toLowerCase(),
      montageSplitOk: Boolean(sh.montageSplitOk),
      videoMuted: Boolean(sh.video?.muted),
      silentOk: sh.silentOk === true || sh.silentOk === 1 || sh.silentOk === 'true',
      ambientOnly: Boolean(sh.video?.ambientOnly || sh.danmakuOverlapOk),
      shortOk: Boolean(sh.shortOk),
      longHoldOk: Boolean(sh.longHoldOk),
      colorJumpOk: Boolean(sh.colorJumpOk),
      transitionOk: Boolean(sh.transitionOk),
      transitionIn: sh.transitionIn || null,
      impact: sh.impact || null,
      fadeIn: Number(sh.fadeIn || 0),
      fadeOut: Number(sh.fadeOut || 0),
      audioLeadSec: Math.max(0, Number(sh.video?.audioLeadSec || 0)),
      audioTailSec: Math.max(0, Number(sh.video?.audioTailSec || 0)),
      replaceWindows: tlReplaceWins,
    });
  }

  // Check video slowdowns (< 0.80), unmuted video audio streams, and muted shots needing sound coverage
  let videoCount = 0;
  const videoTimeline = [];
  const unmutedVideoItems = [];
  const unmutedNoAudioItems = [];
  const mutedVideoItems = [];
  const silentExemptIntervals = [];
  const tracks = parseOpenFilmDocument(html).tracks;
  const declaredVideoIds = new Set(tracks.flatMap(track => track.clips
    .filter(clip => clip.tag === 'video' || clip.tag === 'img')
    .flatMap(({ attrs }) => [attrs.id, attrs['data-impact-group']])));
  const activeTracks = tracks.filter(track => !Object.hasOwn(track.attrs, 'hidden'));
  const activeVideos = activeTracks.flatMap(track => track.clips.filter(clip => clip.tag === 'video' && !Object.hasOwn(clip.attrs, 'disabled'))
    .map(clip => ({ attrs: clip.attrs, trackId: track.id, trackMuted: Object.hasOwn(track.attrs, 'muted') })));
  const isMuted = attrs => Object.hasOwn(attrs, 'muted') || Number(attrs.volume ?? 1) <= 0;
  for (const { attrs, trackId, trackMuted } of activeVideos) {
    if (attrs['data-cutaway'] === 'true' || trackId === 'track_v2_cutaways') continue;
    videoCount++;
    const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
    if (Number.isFinite(speed) && speed < slowVideoThreshold) {
      warnings.push(`过度慢放视频 (${attrs.id || attrs.src || 'video'} speed=${speed} < ${slowVideoThreshold})`);
    }
    const { rel, start, end } = splitSrcFragment(attrs.src || '');
    const effSpd = Number.isFinite(speed) && speed > 0 ? speed : 1;
    const at = Number(attrs.at ?? 0);
    const vidId = attrs.id || path.basename(rel || 'video');
    let htmlTransitionIn = null;
    if (attrs['data-transition-in']) {
      transitionShotIds.add(vidId);
      const [trType, trDurStr] = String(attrs['data-transition-in']).split(':');
      const trDur = Number(trDurStr);
      if (Number.isFinite(trDur) && trDur > 0) {
        htmlTransitionIn = { type: trType || 'dissolve', duration: trDur };
      }
    }
    const sourceShotId = attrs['data-impact-group'] || vidId;
    const shotMeta = shotMetaById.get(sourceShotId) || { scene: null, silentOk: false, ambientOnly: false };
    const isSilentExempt = attrs['data-silent-ok'] === 'true' || shotMeta.silentOk
      || SILENT_EXEMPT_VIDEO_RE.test(vidId) || SILENT_EXEMPT_VIDEO_RE.test(path.win32.parse(rel || '').name);
    const isAmbientOnly = attrs['data-ambient-only'] === 'true' || Boolean(shotMeta.ambientOnly);
    let resolvedDur = (start !== null && end !== null && end > start) ? (end - start) / effSpd : 0;
    let probed = null;
    const muted = trackMuted || isMuted(attrs);
    if (rel && (!muted || resolvedDur <= 0 || shotMeta.checkPortraitFit)) {
      const abs = path.resolve(projDir, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).size > 4096) {
        try {
          const bins = getBins();
          probed = probeMedia(bins.ffprobe, abs, bins.env);
          if (resolvedDur <= 0 && probed.duration > 0) {
            resolvedDur = Math.max(0, ((end ?? probed.duration) - (start ?? 0)) / effSpd);
          }
        } catch {
          // ignore probe error on invalid video stub
        }
      }
    }
    if (resolvedDur > 0) {
      if (shotMeta.checkPortraitFit && probed?.width > 0 && probed.height > 0
        && Math.abs(probed.width / probed.height * targetHeight - targetWidth) > 1) {
        warnings.push(`竖屏补黑边风险: ${vidId} 的 ${probed.width}x${probed.height} 画源与 ${targetWidth}x${targetHeight} 画幅不匹配，核对 reframe 或 fitMode=cover`);
      }
      videoTimeline.push({
        id: vidId,
        sourceShotId,
        sourceIn: start ?? 0,
        speed: effSpd,
        segmented: Boolean(attrs['data-impact-group']) || Object.hasOwn(attrs, 'reverse'),
        rel: rel || null,
        start: at,
        end: at + resolvedDur,
        dur: resolvedDur,
        fps: probed?.fps && Number.isFinite(probed.fps) && probed.fps > 0 ? probed.fps : null,
        scene: shotMeta.scene,
        silentExempt: isSilentExempt,
        htmlTransitionIn,
      });
      if (isSilentExempt) silentExemptIntervals.push([at, at + resolvedDur]);
    }

    if (!muted) {
      if (probed && probed.duration > 0) {
        if (probed.hasAudio) {
          const leadSec = Math.max(0, Number(shotMeta.audioLeadSec || 0));
          const tailSec = Math.max(0, Number(shotMeta.audioTailSec || 0));
          const absReplaceWins = [];
          for (const [rws, rwe] of (shotMeta.replaceWindows || [])) {
            absReplaceWins.push([at + rws, at + rwe]);
          }
          if (attrs['data-replace-windows']) {
            for (const tok of String(attrs['data-replace-windows']).split(',')) {
              const parts = tok.trim().split('-').map(Number);
              if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > parts[0]) {
                absReplaceWins.push([at + parts[0], at + parts[1]]);
              }
            }
          }
          unmutedVideoItems.push({
            id: vidId,
            shotAt: at,
            shotEnd: at + resolvedDur,
            start: Math.max(0, at - leadSec),
            end: at + resolvedDur + tailSec,
            ambientOnly: isAmbientOnly,
            replaceWindows: mergeIntervals(absReplaceWins),
          });
          if (Number.isFinite(speed) && speed > maxDialogueSpeed) {
            warnings.push(`对白加速预警: video/${vidId} speed=${speed.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
          }
        } else if (!isSilentExempt && resolvedDur >= 0.8) {
          unmutedNoAudioItems.push({ id: vidId, start: at, end: at + resolvedDur, dur: resolvedDur });
        }
      }
    } else if (!isSilentExempt && rel && resolvedDur >= 0.8) {
      mutedVideoItems.push({ id: vidId, start: at, end: at + resolvedDur, dur: resolvedDur });
    }
  }
  videoTimeline.sort((a, b) => a.start - b.start);
  const videoById = new Map(videoTimeline.map(v => [v.id, v]));
  for (const item of videoTimeline) {
    if (item.sourceShotId === item.id) continue;
    const group = videoById.get(item.sourceShotId);
    if (group) {
      group.start = Math.min(group.start, item.start);
      group.end = Math.max(group.end, item.end);
      group.dur = group.end - group.start;
    } else {
      videoById.set(item.sourceShotId, { ...item, id: item.sourceShotId });
    }
  }

  const voiceItems = [];
  const reviewItems = [];
  const silenceDrops = effectivePlan?.audioMix?.silenceDrops ?? timePlan?.audioMix?.silenceDrops ?? timeline?.audioMix?.silenceDrops;
  const voiceWindows = checkDigitalSilence && Array.isArray(silenceDrops) && silenceDrops.length ? new Map() : null;
  const bgmItems = [];
  const coverageAudioItems = [];
  const nativeAudioItems = [];
  const warnedSpeedIds = new Set();
  for (const track of activeTracks) {
    if (Object.hasOwn(track.attrs, 'muted')) continue;
    const secId = track.id || '';
    const isVoiceSec = isVoiceSection(secId);
    const sameTrackItems = [];
    for (const { tag, attrs } of track.clips) {
      if (tag !== 'audio' || Object.hasOwn(attrs, 'disabled') || isMuted(attrs)) continue;
      const at = Number(attrs.at ?? 0);
      const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
      const { rel, start, end, stream } = splitOpenFilmSrc(attrs.src);
      const nativeId = attrs['data-jl-source'];
      if (nativeId && !videoById.has(nativeId) && !declaredVideoIds.has(nativeId)) {
        errors.push(`原生同期声孤立引用阻断: ${secId}/${attrs.id || rel} 的 data-jl-source 指向不存在的镜头 ${nativeId}`);
      }
      if (!rel || !/\.(wav|mp3|m4a|aac|flac|mp4|mov|webm|mkv)$/iu.test(rel)) continue;
      const abs = path.resolve(projDir, rel);
      if (!fs.existsSync(abs)) continue;
      let probe = null;
      let rawDur = NaN;
      if (rel.toLowerCase().endsWith('.wav')) {
        try {
          rawDur = wavDurationSeconds(abs);
        } catch {
          rawDur = NaN;
        }
      }
      if (!Number.isFinite(rawDur) || rawDur <= 0) {
        try {
          const bins = getBins();
          probe = probeMedia(bins.ffprobe, abs, bins.env);
          rawDur = probe.duration;
          if (!Number.isFinite(rawDur) || rawDur <= 0) continue;
        } catch {
          continue;
        }
      }
      const clipStart = start ?? 0;
      const clipEnd = end ?? rawDur;
      const effectiveDur = Math.max(0, (clipEnd - clipStart) / (Number.isFinite(speed) && speed > 0 ? speed : 1));
      const item = {
        section: secId,
        id: attrs.id || path.basename(rel),
        src: rel,
        absPath: abs,
        rawDur,
        clipStart,
        clipEnd,
        volume: attrs.volume !== undefined ? Number(attrs.volume) : 1,
        trimOk: attrs['data-trim-ok'] === 'true',
        syncShotId: attrs['data-sync-shot'] || null,
        anchorShotId: attrs['data-anchor-shot'] || null,
        anchorOffset: attrs['data-anchor-offset'] !== undefined && Number.isFinite(Number(attrs['data-anchor-offset']))
          ? Number(attrs['data-anchor-offset'])
          : null,
        jlSource: nativeId || null,
        bridgeOk: attrs['data-bridge-ok'] === 'true' || attrs['data-jl-bridge'] === 'true' || Boolean(nativeId),
        start: at,
        end: at + effectiveDur,
        speed,
        audible: [],
      };
      if (speed > 0 && item.volume > 0 && probe?.hasAudio !== false) {
        const streamStart = Math.max(0, probe?.audioStartTime ?? 0);
        const streamEnd = probe?.audioDuration > 0 ? streamStart + probe.audioDuration : rawDur;
        try {
          const { audible } = nativeGainWindows(item, speed, attrs, Math.max(streamStart, clipStart), Math.min(clipEnd, streamEnd));
          item.audible = mergeIntervals(audible.map(([a,b]) => [at + (a - clipStart) / speed, at + (b - clipStart) / speed]));
        } catch { item.audible = [[item.start, item.end]]; } // 非法 overrides 由原生工程校验
      }
      if (checkVoiceLoudness && timeline?.audioReview && !nativeId && attrs.id) {
        reviewItems.push({ ...item, attrs, stream });
      }
      if (nativeId && effectiveDur > 0) {
        if (probe?.hasAudio && stream === 1 && speed > 0 && item.volume > 0) {
          nativeAudioItems.push({ audio: item, attrs, speed, probe });
        }
        const shotMeta = shotMetaById.get(nativeId);
        const nativeShot = videoById.get(nativeId);
        const shotAt = nativeShot?.start ?? at;
        const authored = activeVideos.find(video => video.attrs.id === nativeId || video.attrs['data-impact-group'] === nativeId)?.attrs;
        const markerWins = String(authored?.['data-replace-windows'] ?? '').split(',').map(window => window.split('-').map(Number));
        const relativeWins = [...(shotMeta?.replaceWindows ?? []), ...markerWins.filter(([a, b]) => Number.isFinite(a + b) && b > a)];
        unmutedVideoItems.push({
          id: item.id, shotAt, shotEnd: nativeShot?.end ?? item.end, start: at, end: item.end, audible: item.audible,
          ambientOnly: Boolean(shotMeta?.ambientOnly), replaceWindows: mergeIntervals(relativeWins.map(([a, b]) => [shotAt + a, shotAt + b])),
        });
      }
      if (isVoiceSec) {
        sameTrackItems.push(item);
        if (!nativeId) voiceItems.push(item);
        if (!nativeId && voiceWindows) {
          if (!voiceWindows.has(secId)) voiceWindows.set(secId, []);
          voiceWindows.get(secId).push(...item.audible);
        }
        if (!nativeId && Number.isFinite(speed) && speed > maxDialogueSpeed) {
          warnedSpeedIds.add(item.id);
          warnings.push(`对白加速预警: ${secId}/${item.id} speed=${speed.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
        }
      }
      if (
        Number(item.volume ?? 1) > 0.001
        && (BGM_AUDIO_RE.test(secId) || BGM_AUDIO_RE.test(path.basename(rel)))
      ) {
        bgmItems.push(item);
      }
      if (
        Number(item.volume ?? 1) > 0.001
        && !BGM_AUDIO_RE.test(secId)
        && !BGM_AUDIO_RE.test(path.basename(rel))
        && !MASTER_AMB_RE.test(rel)
        && !MASTER_AMB_RE.test(item.id)
      ) {
        coverageAudioItems.push(item);
      }
    }
    // 弹幕按可听窗逐对核对，避免普通对白容差漏掉短重叠和嵌套片段。
    if (DANMAKU_VOICE_RE.test(secId)) continue;
    sameTrackItems.sort((a, b) => a.start - b.start);
    for (let i = 1; i < sameTrackItems.length; i++) {
      const prev = sameTrackItems[i - 1];
      const cur = sameTrackItems[i];
      const overlap = prev.end - cur.start;
      if (overlap > voiceOverlapToleranceSec) {
        errors.push(
          `同轨人声重叠 (${secId}): ${prev.id} [${prev.start.toFixed(3)}–${prev.end.toFixed(3)}s] 与 ${cur.id} [${cur.start.toFixed(3)}–${cur.end.toFixed(3)}s] 重叠 ${overlap.toFixed(3)}s`,
        );
      }
    }
  }

  // Check unexpected collisions between pure speech tracks (skip full-clip *_native* ambient/foley video stems)
  const isNativeStem = item => /(?:_native|^aud_seg\d+)/i.test(item.src) || /(?:_native)/i.test(item.id);
  const isPureSpeechVo = item => /vo_main|vo_tts|vo_jcut/i.test(item.section) && !isNativeStem(item);
  const isSys = item => /vo_system/i.test(item.section);
  const isCosmic = item => /vo_cosmic/i.test(item.section);
  const isDanmaku = item => DANMAKU_VOICE_RE.test(item.section);
  for (let i = 0; i < voiceItems.length; i++) {
    const a = voiceItems[i];
    for (let j = i + 1; j < voiceItems.length; j++) {
      const b = voiceItems[j];
      if (isDanmaku(a) && isDanmaku(b)) {
        let overlap = 0;
        for (const [as, ae] of a.audible) {
          for (const [bs, be] of b.audible) overlap += Math.max(0, Math.min(ae, be) - Math.max(as, bs));
        }
        if (overlap > 1e-9) {
          const same = a.section === b.section;
          (same ? errors : warnings).push((same ? '同轨人声重叠' : '跨轨弹幕语音重叠') + ' ' +
            a.section + '/' + a.id + ' 与 ' + b.section + '/' + b.id + ' 弹幕重叠 ' + (overlap * 1000).toFixed(3) + 'ms');
        }
        continue;
      }
      if (a.section === b.section) continue; // same-track already checked above
      const cosmicPair = isCosmic(a) && isCosmic(b);
      const voVsSysCosmic = (isPureSpeechVo(a) && (isSys(b) || isCosmic(b))) || (isPureSpeechVo(b) && (isSys(a) || isCosmic(a)));
      const sysVsDanmaku = (isSys(a) && isDanmaku(b)) || (isSys(b) && isDanmaku(a));
      const voVsDanmaku = (isPureSpeechVo(a) && isDanmaku(b)) || (isPureSpeechVo(b) && isDanmaku(a));
      const crossShotDm = (isDanmaku(a) && isNativeStem(b) && a.start < b.start && a.end > b.start + voiceOverlapToleranceSec)
        || (isDanmaku(b) && isNativeStem(a) && b.start < a.start && b.end > a.start + voiceOverlapToleranceSec);
      if (!cosmicPair && !voVsSysCosmic && !sysVsDanmaku && !voVsDanmaku && !crossShotDm) continue;
      const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      if (overlap > voiceOverlapToleranceSec) {
        const label = crossShotDm ? '跨镜弹幕溢音预警' : '跨轨语音叠音';
        warnings.push(
          `${label}: ${a.section}/${a.id} [${a.start.toFixed(3)}–${a.end.toFixed(3)}s] 与 ${b.section}/${b.id} [${b.start.toFixed(3)}–${b.end.toFixed(3)}s] 重叠 ${overlap.toFixed(3)}s`,
        );
      }
    }
  }

  for (const v of unmutedVideoItems) {
    const native = v.audible ?? [[v.start, v.end]];
    const activeNativeWindows = v.replaceWindows?.length
      ? native.flatMap(([start, end]) => findUncoveredGaps(start, end, v.replaceWindows, 0.005))
      : native;
    for (const a of voiceItems) {
      const checkMainSpeech = isPureSpeechVo(a) && !v.ambientOnly;
      const checkAuxVoice = isSys(a) || isCosmic(a) || (isDanmaku(a) && !v.ambientOnly);
      if (!checkMainSpeech && !checkAuxVoice) continue;
      let overlap = 0;
      for (const [ns, ne] of activeNativeWindows) {
        for (const [start, end] of a.audible) {
          overlap += Math.max(0, Math.min(ne, end) - Math.max(ns, start));
        }
      }
      if (overlap > voiceOverlapToleranceSec) {
        if (checkMainSpeech) {
          errors.push(
            `重复对白叠音阻断: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 未静音同期声与外置对白 ${a.section}/${a.id} [${a.start.toFixed(3)}–${a.end.toFixed(3)}s] 重叠 ${overlap.toFixed(3)}s（外置补音须标明 replaceWindow 替换窗口以保留窗外系统音/声场并消除叠字）`,
          );
        } else {
          warnings.push(
            `未静音视频原声叠音预警: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 与 ${a.section}/${a.id} [${a.start.toFixed(3)}–${a.end.toFixed(3)}s] 重叠 ${overlap.toFixed(3)}s`,
          );
        }
      }
    }
  }

  // Check timeline.json voice speeds (catches atempo baked into normalized .wav where film.html omits speed)
  if (timeline) {
    for (const sh of timeline.shots || []) {
      const vo = sh?.voice;
      if (!vo?.src) continue;
      const voId = vo.id || `vo_${sh.id}`;
      const spd = Number(vo.speed ?? 1);
      if (!warnedSpeedIds.has(voId) && Number.isFinite(spd) && spd > maxDialogueSpeed) {
        warnedSpeedIds.add(voId);
        const trk = vo.track || 'vo_main';
        warnings.push(`对白加速预警: ${trk}/${voId} speed=${spd.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
      }
    }
    for (const [bucket, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
      for (const it of items || []) {
        if (!it?.src) continue;
        const trk = it.track || it.section || it.kind || it.role || bucket;
        if (!isVoiceSection(trk)) continue;
        const itId = it.id || path.basename(it.src, path.extname(it.src));
        const spd = Number(it.speed ?? 1);
        if (!warnedSpeedIds.has(itId) && Number.isFinite(spd) && spd > maxDialogueSpeed) {
          warnedSpeedIds.add(itId);
          warnings.push(`对白加速预警: ${trk}/${itId} speed=${spd.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
        }
      }
    }
  }

  const declaredFps = [handoffPlan?.fps, compiledPlan?.fps, timeline?.fps].map(Number).find(fps => Number.isFinite(fps) && fps > 0);
  let effectiveFps = declaredFps ?? 24;
  // Check loc_badge cues spilling past their bound shot / contiguous scene cut point
  if (videoTimeline.length > 0) {
    const pageAt = new Map((compiledPlan?.overlayPages || []).map(page => [page.id, page.at]));
    const activePageAt = new Map(activeTracks.flatMap(track => track.clips)
      .filter(clip => clip.tag === 'iframe' && !Object.hasOwn(clip.attrs, 'disabled'))
      .map(clip => [clip.id, Number(clip.attrs.at ?? 0)]));
    const placeCompiledWindow = (window, pageId) => {
      if (!pageAt.has(pageId)) return [window];
      if (!activePageAt.has(pageId)) return [];
      const shift = activePageAt.get(pageId) - pageAt.get(pageId);
      return [{ ...window, start: Number(window.start) + shift, end: Number(window.end) + shift }];
    };
    const locCues = collectLocBadgeCues({ projDir, timeline, compiledPlan, videoById, referencedPages })
      .flatMap(cue => placeCompiledWindow(cue, cue.overlayId));
    const charCues = collectCharBadgeCues({ projDir, timeline, compiledPlan, videoById, referencedPages })
      .flatMap(cue => placeCompiledWindow(cue, cue.overlayId));
    const checkBadgeCutSpill = (cuesList, tagLabel, typeCode) => {
      for (const cue of cuesList) {
        if (cue.allowCrossShot) continue;
        let boundaryEnd = null;
        let boundaryLabel = '';
        if (cue.endAnchorShotId && videoById.has(cue.endAnchorShotId)) {
          const endV = videoById.get(cue.endAnchorShotId);
          boundaryEnd = endV.end;
          boundaryLabel = endV.id;
        } else {
          let startIdx = cue.anchorShotId ? videoTimeline.findIndex(v => v.id === cue.anchorShotId) : -1;
          if (startIdx === -1) {
            startIdx = videoTimeline.findIndex(v => cue.start >= v.start - 0.05 && cue.start < v.end - 0.02);
          }
          if (startIdx >= 0) {
            const startV = videoTimeline[startIdx];
            let endIdx = startIdx;
            if (startV.scene) {
              while (endIdx + 1 < videoTimeline.length && videoTimeline[endIdx + 1].scene === startV.scene) {
                endIdx++;
              }
            }
            const endV = videoTimeline[endIdx];
            boundaryEnd = endV.end;
            boundaryLabel = startV.scene ? `${startV.scene}(${endV.id})` : endV.id;
          }
        }
        if (boundaryEnd !== null && cue.end > boundaryEnd + locBadgeSpillToleranceSec) {
          const spill = cue.end - boundaryEnd;
          warnings.push(
            `${tagLabel}跨切点溢出预警 (${typeCode}): "${cue.text || cue.name || cue.id}" [${cue.start.toFixed(3)}–${cue.end.toFixed(3)}s] 越过所属镜头/场景 ${boundaryLabel} 切点 ${boundaryEnd.toFixed(3)}s，溢出 ${spill.toFixed(3)}s`,
          );
        }
      }
    };
    checkBadgeCutSpill(locCues, '地点角标', 'loc_badge');
    checkBadgeCutSpill(charCues, '人物介绍标签', 'char_badge');

    // Check top-left corner UI collision (loc_badge vs live_hud) and bottom-left collision (char_badge side=left vs live_hud danmaku)
    if (timeline && (locCues.length > 0 || charCues.length > 0)) {
      const compiledOverlays = compiledPlan?.editorialOverlays;
      const overlays = compiledOverlays ?? [...(timeline.overlays || []), ...collectOpenFilmInlineOverlays(timeline)];
      const lookupShot = filmShotLookup(videoById);
      const liveWins = [];
      const danmakuWins = [];
      for (const ov of overlays) {
        if (ov?.type !== 'live_hud') continue;
        const corner = String(ov.corner || ov.position || 'top-left').toLowerCase();
        for (const w of ov.windows || []) {
          const window = compiledOverlays ? w : resolveOpenFilmCueWindow(w, {
            fallbackShotId: ov.anchorShotId ?? ov._boundShotId ?? null,
            fallbackUsesAnchor: Boolean(ov.anchorShotId), overlayType: 'live_hud', lookupShot,
          });
          const ws = toFiniteOpt(window.start);
          const we = toFiniteOpt(window.end);
          if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) {
            if (corner === 'top-left') {
              liveWins.push(...placeCompiledWindow({ id: w.id || ov.id || 'live_hud', start: ws, end: we }, ov.id));
            }
            if (Array.isArray(w.comments) && w.comments.length > 0) {
              danmakuWins.push(...placeCompiledWindow({ id: w.id || ov.id || 'live_hud_dm', start: ws, end: we }, ov.id));
            }
          }
        }
      }
      for (const cue of locCues) {
        for (const w of liveWins) {
          const ovSec = Math.min(cue.end, w.end) - Math.max(cue.start, w.start);
          if (ovSec > 0.15) {
            errors.push(
              `左上角公播UI叠字阻断: loc_badge("${cue.text || cue.id}" ${cue.start.toFixed(3)}–${cue.end.toFixed(3)}s) 与 live_hud(${w.id} ${w.start.toFixed(3)}–${w.end.toFixed(3)}s) 重叠 ${ovSec.toFixed(3)}s（须错峰或移位避免叠字）`,
            );
          }
        }
      }
      for (const cue of charCues) {
        const cueX = Number(cue.x);
        const cueBottom = Number.isFinite(Number(cue.y)) && Number.isFinite(Number(cue.h))
          ? Number(cue.y) + Number(cue.h)
          : Number(cue.y);
        if (cue.side === 'right' || (Number.isFinite(cueX) && cueX >= 1040) || (Number.isFinite(cueBottom) && cueBottom < 520)) continue;
        for (const w of danmakuWins) {
          const ovSec = Math.min(cue.end, w.end) - Math.max(cue.start, w.start);
          if (ovSec > 0.15) {
            errors.push(
              `左下角公播UI叠字阻断: char_badge("${cue.text || cue.name || cue.id}" side=left ${cue.start.toFixed(3)}–${cue.end.toFixed(3)}s) 与左下公播弹幕窗 live_hud(${w.id} ${w.start.toFixed(3)}–${w.end.toFixed(3)}s) 重叠 ${ovSec.toFixed(3)}s（须将该条 char_badge 设为 side:"right"、调整坐标避让或错峰避让弹幕）`,
            );
          }
        }
      }
    }

    if (timeline && Array.isArray(timeline.debutCharacters) && timeline.debutCharacters.length > 0) {
      const badgedNames = new Set(charCues.flatMap(c => [c.name, c.text]).filter(Boolean));
      const debutLookup = characterDebutIndex(读取项目同步规则(ctx?.dir), debutEpisode(timeline, projDir, handoffPlan));
      const missingDebuts = timeline.debutCharacters
        .filter(cue => isDebutDeclaration(cue) && !debutLookup?.(cue)?.reason)
        .map(x => typeof x === 'string' ? x.trim() : String(x?.name || x?.text || '').trim())
        .filter(n => n && ![...badgedNames].some(bn => bn.includes(n) || n.includes(bn)));
      if (missingDebuts.length > 0) {
        warnings.push(
          `[疑似漏挂人物介绍标签] 本集声明的新登场角色（${missingDebuts.join('、')}）尚未配置对应的 char_badge 人物介绍标签`,
        );
      }
    }

    // Check native/foley/sync split-track audio drift vs actual compiled video shot cut (> 1 frame at effective timeline fps)
    const htmlFpsMatch = html.match(/<(?:film|html)\b[^>]*\b(?:data-)?fps\s*=\s*["']?(\d+(?:\.\d+)?)["']?/iu);
    const htmlDeclaredFps = htmlFpsMatch && Number.isFinite(Number(htmlFpsMatch[1])) && Number(htmlFpsMatch[1]) > 0
      ? Number(htmlFpsMatch[1])
      : null;
    let probedVideoFps = videoTimeline.find(v => Number.isFinite(v.fps) && v.fps > 0)?.fps ?? null;
    const planOrDocFps = declaredFps ?? htmlDeclaredFps;
    if (planOrDocFps === null && probedVideoFps === null) {
      // 独立 film.html（无 timeline.json 且视频轨标 muted 带 #t 裁点时），补探首条实体视频源以取得真实帧率
      for (const v of videoTimeline) {
        if (!v.rel) continue;
        const abs = path.resolve(projDir, v.rel);
        if (!fs.existsSync(abs) || fs.statSync(abs).size <= 4096) continue;
        try {
          const bins = getBins();
          const p = probeMedia(bins.ffprobe, abs, bins.env);
          if (Number.isFinite(p?.fps) && p.fps > 0) {
            probedVideoFps = p.fps;
            break;
          }
        } catch { /* ignore unreadable stub */ }
      }
    }
    effectiveFps = planOrDocFps ?? probedVideoFps ?? 24;
    const oneFrameSec = 1 / effectiveFps;
    const driftToleranceSec = oneFrameSec + 0.0005;
    errors.push(...checkNativeSync(nativeAudioItems, videoById, projDir, effectiveFps, driftToleranceSec));

    const tlAudioMetaById = new Map();
    if (timeline?.audioTracks) {
      for (const [, trkItems] of iterTimelineAudioTracks(timeline.audioTracks)) {
        for (const ev of trkItems || []) {
          if (!ev?.id) continue;
          tlAudioMetaById.set(String(ev.id), {
            syncShotId: ev.syncShotId || null,
            anchorShotId: ev.anchorShotId || null,
            offsetSec: ev.offsetSec !== undefined && Number.isFinite(Number(ev.offsetSec)) ? Number(ev.offsetSec) : null,
            bridgeOk: Boolean(ev.bridgeOk || ev.jlBridge || ev.allowDrift),
          });
        }
      }
    }

    for (const a of coverageAudioItems) {
      const tlMeta = tlAudioMetaById.get(String(a.id || ''));
      if (a.bridgeOk || tlMeta?.bridgeOk) continue;
      const nameMatch = String(a.id || '').match(/^(?:nat|foley)_(.+)$/u);
      const isSyncNamed = Boolean(nameMatch);
      const shotId = a.syncShotId
        || tlMeta?.syncShotId
        || (isSyncNamed ? (a.anchorShotId || tlMeta?.anchorShotId || nameMatch[1]) : null);
      if (!shotId) continue;
      const v = videoById.get(shotId);
      if (!v) continue;
      const expectedOffset = a.anchorOffset ?? tlMeta?.offsetSec ?? 0;
      const expectedStart = v.start + expectedOffset;
      const drift = Math.abs(a.start - expectedStart);
      if (drift > driftToleranceSec) {
        errors.push(
          `同期声与画面切点漂移阻断: ${a.section}/${a.id} at=${a.start.toFixed(3)}s 与 video/${shotId} 期望起拍 ${expectedStart.toFixed(3)}s 偏离 ${drift.toFixed(3)}s（超过 ${effectiveFps}fps 1 帧容差 ${(oneFrameSec * 1000).toFixed(1)}ms，请按视频真实帧长重锚时间线；刻意 J/L-Cut 声桥请标 bridgeOk/data-bridge-ok="true"）`,
        );
      }
    }
  }

  // 以实际入轨的首个可听时刻对画面触发帧，纯字和听觉触发不套用先画后弹。
  if (Array.isArray(timeline?.comments)) {
    const voices = new Map(voiceItems.filter(a => isDanmaku(a) && a.audible.length)
      .map(a => [a.id, a.audible[0][0]]));
    for (const comment of timeline.comments) {
      const { voice, trigger } = comment ?? {};
      if (voice?.disposition !== 'voiced' || trigger?.audience !== 'visible'
        || !Number.isInteger(trigger.frame) || trigger.frame < 0 || !voices.has(voice.eventId)) continue;
      const delay = voices.get(voice.eventId) - trigger.frame / effectiveFps;
      if (delay < 0.25 - 1e-9 || delay > 0.5 + 1e-9) {
        warnings.push('弹幕入场延迟提醒: ' + comment.commentId + '/' + voice.eventId + ' 相对画面触发帧 ' +
          trigger.frame + ' 延迟 ' + delay.toFixed(3) + 's，建议 0.25–0.50s');
      }
    }
  }

  // Check muted video shots that lack any non-BGM local native/VO/SFX audio coverage or have internal silence gaps
  const mergedCoverage = mergeIntervals([
    ...coverageAudioItems.flatMap(a => a.audible),
    ...unmutedVideoItems.flatMap(v => v.audible ?? [[v.start, v.end]]),
  ]);
  for (const v of unmutedNoAudioItems) {
    const minOverlap = Math.min(0.25, v.dur * 0.25);
    const covered = mergedCoverage.some(([s, e]) => Math.min(v.end, e) - Math.max(v.start, s) >= minOverlap);
    if (!covered) {
      warnings.push(
        `非计划静音断层预警: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 未设 muted 但源视频无音轨流（疑似超分或转码丢失原声，若有意留白请加 data-silent-ok="true"）`,
      );
    } else if (silenceGapThresholdSec > 0) {
      for (const [gs, ge] of findUncoveredGaps(v.start, v.end, mergedCoverage, silenceGapThresholdSec)) {
        warnings.push(
          `非计划静音断层预警: video/${v.id} [${gs.toFixed(3)}–${ge.toFixed(3)}s] 未设 muted 但源视频无音轨流，且存在 ${(ge - gs).toFixed(3)}s 连续无局部声音覆盖（若有意留白请加 data-silent-ok="true" 或 shot.silentOk=true）`,
        );
      }
    }
  }
  for (const v of mutedVideoItems) {
    const minOverlap = Math.min(0.25, v.dur * 0.25);
    const covered = mergedCoverage.some(([s, e]) => Math.min(v.end, e) - Math.max(v.start, s) >= minOverlap);
    if (!covered) {
      warnings.push(
        `静音镜头缺失原声覆盖预警: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 无局部原声/配音/音效覆盖（若有意留白请加 data-silent-ok="true"）`,
      );
    } else if (silenceGapThresholdSec > 0) {
      for (const [gs, ge] of findUncoveredGaps(v.start, v.end, mergedCoverage, silenceGapThresholdSec)) {
        warnings.push(
          `非计划静音断层预警: video/${v.id} [${gs.toFixed(3)}–${ge.toFixed(3)}s] 存在 ${(ge - gs).toFixed(3)}s 连续无局部声音覆盖（若有意留白请加 data-silent-ok="true" 或 shot.silentOk=true）`,
        );
      }
    }
  }

  // Check single-line voice head lead-silence (>=0.45s) & tail-cut clipping
  if (checkVoiceTrim && voiceItems.length > 0) {
    warnings.push(
      ...collectVoiceTrimWarnings({
        projDir,
        timeline,
        voiceItems,
        getBins,
        leadSilenceThresholdSec: voiceLeadSilenceThresholdSec,
        silenceNoiseDb: voiceSilenceNoiseDb,
      }),
    );
  }

  // Check true digital dead-silence holes (自动豁免 timeline.audioMix.silenceDrops 重击前真空抽静区间)
  const dropExempts = voiceWindows ? silenceDropExemptions(silenceDrops, voiceWindows) : [];
  const mergedExempt = mergeIntervals([...silentExemptIntervals, ...dropExempts]);
  if (checkDigitalSilence) {
    const audioTarget = findPrimaryMediaTarget(projDir, '.pipeline-cache/mixed_master.wav');
    if (audioTarget) {
      const holes = detectDigitalSilenceGaps(getBins(), audioTarget.abs, {
        noiseDb: digitalSilenceNoiseDb,
        minSec: digitalSilenceMinSec,
        headExemptSec: digitalSilenceHeadExemptSec,
        tailExemptSec: digitalSilenceTailExemptSec,
        mergedExempt,
      });
      for (const [hs, he] of holes ?? []) {
        warnings.push(
          `数字死寂黑洞预警 (${audioTarget.rel}): [${hs.toFixed(3)}–${he.toFixed(3)}s] 持续 ${(he - hs).toFixed(3)}s（≤ ${digitalSilenceNoiseDb}dB，已排除首 ${digitalSilenceHeadExemptSec}s / 尾 ${digitalSilenceTailExemptSec}s 与 silenceDrops）`,
        );
      }
    }
  }

  // Pro Editing QC 1: Subtitles (overlap, <2f gap, >16 chars/line, >9.5 CPS / <0.5s blink, shot-cut flicker band)
  const projectSubs = (checkSubtitles || checkForeignSubtitles !== false)
    ? collectProjectSubtitles({ projDir, timeline, compiledPlan, hasCachedPlan: Boolean(cachedPlan), videoById })
    : [];
  const comfortStats = { 停留超出范围: [], 读速超出范围: [] };
  if (checkSubtitles && projectSubs.length) {
    warnings.push(
      ...collectSubtitleWarnings(projectSubs, {
        videoTimeline,
        transitionShotIds,
        shotMetaById,
        voiceItems,
        fps: effectiveFps,
        comfortStats,
      }),
    );
  }

  // 显式外语/方言字幕对齐提醒（不阻断编译/渲染）
  if (checkForeignSubtitles !== false) {
    const resolvedEventsForSubAudit = Array.isArray(timePlan?.audioEvents) && timePlan.audioEvents.length
      ? timePlan.audioEvents
      : coverageAudioItems.map(a => ({ id: a.id, at: a.start, duration: a.end - a.start }));
    const subAlignWarnings = auditChineseSubtitleAlignment({
      timeline,
      subtitles: projectSubs,
      shotWindowById: videoById,
      resolvedAudioEvents: resolvedEventsForSubAudit,
    });
    warnings.push(...subAlignWarnings);
  }

  // Pro Editing QC 2: 仅拦截极端异常转场时长参数 ＋ 演播室聊完硬接无声哑巴插镜（音画分家假蒙太奇）提醒
  if (checkPacingAndStyle && videoTimeline.length > 0) {
    for (let vi = 0; vi < videoTimeline.length; vi++) {
      const v = videoTimeline[vi];
      const meta = shotMetaById.get(v.sourceShotId || v.id) || shotMetaById.get(v.id) || {};
      const effTrIn = meta.transitionIn || v.htmlTransitionIn || null;
      if (effTrIn && !meta.transitionOk) {
        const td = Number(effTrIn.duration ?? effTrIn.durationSec ?? 0);
        if (td > 0 && (td < 0.1 || td > 5.0)) {
          warnings.push(
            `转场时长异常提醒: video/${v.id} transitionIn 时长 ${td.toFixed(2)}s 越出常规 0.1–5.0s 区间`,
          );
        }
      }
    }
    warnings.push(...collectFakeMontageWarnings({ videoTimeline, shotMetaById, projectSubs, voiceItems }));
  }

  // Pro Editing QC 3: Adjacent-line dialogue loudness jump (> 8.0 dB within 8s on same track, factoring in <audio volume> & inner_os preset)
  if (checkVoiceLoudness && voiceItems.length >= 2) {
    const effectiveMaxJumpDb = Number.isFinite(Number(maxDialogueLoudnessRangeDb)) && maxDialogueLoudnessRangeDb !== null
      ? Number(maxDialogueLoudnessRangeDb)
      : maxDialogueLoudnessJumpDb;
    warnings.push(
      ...collectVoiceLoudnessWarnings({
        projDir,
        timeline,
        voiceItems,
        getBins,
        maxAdjacentJumpDb: effectiveMaxJumpDb,
      }),
    );
  }

  const dynamics = checkVoiceLoudness && timeline?.audioReview != null
    ? auditAudioReviewWindows({ timeline, items: reviewItems, getBins })
    : null;
  if (dynamics) warnings.push(...dynamics.warnings);

  // Pro Editing QC 5 (C2/C3/C4): 光流融脸/像素抖动/低码压黑与人声配乐信噪比门禁
  if (timeline) {
    warnings.push(...auditTimelineFilterAndSpeedHazards(timeline, { videoById, silenceDrops, tier: tier === 'master' ? tier : timeline.tier ?? tier }));
  }
  if (checkVoiceLoudness && voiceItems.length > 0) {
    warnings.push(
      ...collectVoiceBgmSnrWarnings({ projDir, timeline, voiceItems, bgmItems, getBins }),
    );
  }

  // Pro Editing QC 4: Same-scene adjacent shot color/luminance jump via FFmpeg signalstats
  if (checkColorContinuity && videoTimeline.length >= 2) {
    const fps = Number(timeline?.fps || compiledPlan?.fps || 24);
    warnings.push(
      ...collectSameSceneColorWarnings({
        projDir,
        videoTimeline,
        shotMetaById,
        transitionShotIds,
        fps,
        getBins,
      }),
    );
  }

  let sourceReport;
  try {
    sourceReport = materialSources({ ctx, projDir, html: rawHtml, plan: effectivePlan ?? compiledPlan });
    warnings.push(...sourceReport.errors);
    if (tier==='master' && sourceReport.pending.length) warnings.push('签发前需核外来素材来源 ' + sourceReport.pending.length + ' 份，见素材来源.pending。');
  } catch (e) { warnings.push('待核素材来源 ' + e.message); }

  // Check cache residue
  for (const cacheRel of ['.openfilm/cache', '.openfilm/logs', '.openfilm/chat', '.film/cache', 'pages/.openfilm/cache', 'pages/.film/cache']) {
    const abs = path.join(projDir, cacheRel);
    if (fs.existsSync(abs)) {
      warnings.push(`缓存目录未清理: ${cacheRel}`);
    }
  }

  return {
    工程目录: projDir,
    状态: errors.length ? 'blocked' : 'passed',
    错误: errors,
    警告: warnings,
    剪辑交接: handoff,
    素材来源: sourceReport,
    ...(dynamics ? { 声画动态: dynamics.measurements } : {}),
    ...(tier === 'master' ? { 静音豁免区间: mergedExempt } : {}),
    统计: {
      视频段数: videoCount,
      引用媒体数: referencedAssets.size,
      磁盘媒体数: diskAssets.length,
      引用页面数: referencedPages.size,
      磁盘页面数: diskPages.length,
      人声条目数: voiceItems.length,
      ...(checkSubtitles && projectSubs.length ? { 字幕舒适区: comfortStats } : {}),
    },
  };
}

const NON_ACTIVE_PROJECT_DIR_RE = /(?:模板|样片|试剪|测试|备份|废弃|废稿|旧版|归档|\.bak$)/u;

function isArchivedOpenFilmProjectDir(dirAbs) {
  if (fs.existsSync(path.join(dirAbs, '.archived'))) return true;
  const tlPath = path.join(dirAbs, 'timeline.json');
  if (!fs.existsSync(tlPath)) return false;
  try {
    const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8').replace(/^\uFEFF/u, ''));
    return tl?.archived === true || String(tl?.status || '').toLowerCase() === 'archived';
  } catch {
    return false;
  }
}

/**
 * Studio CLI handler for `质检 OpenFilm工程`.
 * Audits either `--工程` or all active OpenFilm project directories under `交付/OpenFilm工程/`
 * (excluding template/scratch/backup/archived folders and `.archived` / `archived:true` warehouses).
 */
export function 检查OpenFilm工程(ctx, r = {}) {
  const targets = [];
  const skippedArchived = [];
  if (r.工程) {
    targets.push(本地路径(ctx.dir, r.工程));
  } else {
    const baseDir = path.join(ctx.dir, '交付', 'OpenFilm工程');
    if (!fs.existsSync(baseDir)) {
      return { 状态: 'blocked', 错误: [`找不到 OpenFilm工程 目录: ${baseDir}`], 明细: [] };
    }
    for (const ent of fs.readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory()) continue;
      if (NON_ACTIVE_PROJECT_DIR_RE.test(ent.name)) continue;
      const abs = path.join(baseDir, ent.name);
      if (isArchivedOpenFilmProjectDir(abs)) {
        skippedArchived.push(path.relative(ctx.dir, abs).replace(/\\/g, '/'));
        continue;
      }
      if (fs.existsSync(path.join(abs, 'film.html'))) targets.push(abs);
    }
  }

  if (!targets.length) {
    return { 状态: 'blocked', 错误: ['未发现可体检的正式 OpenFilm 工程目录。'], 明细: [] };
  }

  const reports = targets.map(dir => {
    const res = auditOpenFilmProjectDir(dir, {
      tier: r.档位 === 'master' ? 'master' : 'preview',
      ctx,
    });
    return {
      工程: path.relative(ctx.dir, dir).replace(/\\/g, '/'),
      ...res,
    };
  });

  const allErrors = reports.flatMap(rep => rep.错误.map(e => `${rep.工程}: ${e}`));
  const allWarnings = reports.flatMap(rep => rep.警告.map(w => `${rep.工程}: ${w}`));
  return {
    项目编号: ctx.id,
    状态: allErrors.length ? 'blocked' : 'passed',
    体检工程数: reports.length,
    ...(skippedArchived.length ? { 已跳过归档工程: skippedArchived } : {}),
    错误数: allErrors.length,
    警告数: allWarnings.length,
    错误: allErrors,
    警告: allWarnings,
    明细: reports.map(({ 工程, 状态, 错误, 警告, 统计, 剪辑交接 }) => ({ 工程, 状态, 错误数: 错误.length, 警告数: 警告.length, 统计, 剪辑交接 })),
  };
}

const RELEASE_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);
const RELEASE_ARCHIVE_DIR_RE = /归档|历史|备份|淘汰|废弃|(?:^|[\s._-])(?:bak|backup|old|archive)(?:$|[\s._-])/iu;
const MASTER_ROLES = ['cleanMaster', 'subMaster'];

function readReleaseJsonSnapshot(file) {
  try {
    const bytes = fs.readFileSync(file);
    return { sha256: SHA(bytes), value: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')) };
  } catch { return null; }
}

function releaseFileStamp(file) {
  try {
    const statKey = () => {
      const { dev, ino, size, mtimeNs, ctimeNs } = fs.lstatSync(file, { bigint: true });
      return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    };
    const identity = statKey();
    const { sha256 } = 文件摘要(file);
    return statKey() === identity ? { sha256, identity } : null;
  } catch { return null; }
}

function releaseBundles(candidateDirs) {
  return [...candidateDirs].flatMap(projDir => {
    const exportsDir = path.join(projDir, 'exports');
    const provenanceFile = path.join(exportsDir, 'render_provenance.json');
    const pending = hasPendingPublish(exportsDir);
    const snapshot = readReleaseJsonSnapshot(provenanceFile);
    return snapshot?.value?.tier !== 'master' ? [] : [{
      projDir, exportsDir, provenanceFile, pending, provenance: snapshot.value, provenanceSha256: snapshot.sha256,
    }];
  });
}

function auditPublishedAttachments(pack, unit, checkedFiles) {
  const { projDir, provenance } = pack;
  const { outputs } = provenance;
  const errors = [];
  const readArtifact = (artifact, allowedPath) => {
    try {
      if (!allowedPath.test(artifact?.file) || !/^[a-f0-9]{64}$/u.test(artifact?.sha256)) throw new Error();
      const file = 本地路径(projDir, artifact.file);
      if (checkedFiles.has(file)) throw new Error();
      checkedFiles.set(file, artifact.sha256);
      return file;
    } catch {
      errors.push(`${unit} 发布批次缺少有效的输出路径和 SHA-256`);
      return null;
    }
  };
  if (![2,3].includes(provenance.schemaVersion) || !/^[a-f0-9]{24}$/u.test(provenance.batchKey)) {
    return [`${unit} 缺少新版发布批次凭证，请按正式出片流程重新验收`];
  }
  for (const role of MASTER_ROLES) readArtifact(outputs[role], /^exports\/[^/\\]+\.mp4$/u);
  readArtifact(outputs.subtitles?.ass, /^exports\/[^/\\]+\.ass$/u);
  readArtifact(outputs.subtitles?.vtt, /^exports\/[^/\\]+\.vtt$/u);
  const stems = outputs.stemFingerprints ?? {};
  if (!stems.full_mix || !isDeepStrictEqual(Object.fromEntries(Object.entries(stems).map(([role, media]) => [role, media?.file])), outputs.stems)) {
    errors.push(`${unit} 声音分轨清单与当前批次不一致`);
  }
  for (const media of Object.values(stems)) readArtifact(media, /^exports\/stems\/[^/\\]+\.wav$/u);
  const technicalFile = readArtifact(outputs.technicalReceipt, /^exports\/technical\.json$/u);
  const technical = technicalFile ? readReleaseJsonSnapshot(technicalFile) : null;
  const sameArtifact = (candidate, published) => Boolean(candidate?.sha256 && candidate.sha256 === published?.sha256
    && typeof candidate.file === 'string' && typeof published.file === 'string'
    && (candidate.file === published.file || (published.file.startsWith('exports/')
      && candidate.file === `render_reviews/${provenance.batchKey}/candidate/${published.file.slice('exports/'.length)}`)));
  const sameArtifacts = (candidate, published) => Boolean(candidate && published
    && Object.keys(candidate).length === Object.keys(published).length
    && Object.entries(published).every(([role, media]) => sameArtifact(candidate[role], media)));
  const receipt = technical?.value;
  try {
    verifyDelivery(outputs, ...(provenance.schemaVersion >= 3 ? [provenance.delivery, receipt?.delivery] : []));
  } catch (e) { errors.push(unit + ' ' + e.message); }
  if (!receipt || technical.sha256 !== outputs.technicalReceipt?.sha256 || receipt.batchKey !== provenance.batchKey
    || receipt.status !== 'passed' || receipt.filmSha256 !== provenance.timeline?.filmSha256
    || !isDeepStrictEqual(receipt.qualityGates, provenance.qualityGates)
    || receipt.editorialHandoff?.digest !== provenance.editorialHandoff?.digest
    || MASTER_ROLES.some(role => !sameArtifact(receipt.outputs?.[role], outputs[role]))
    || !sameArtifacts(receipt.subtitles, outputs.subtitles) || !sameArtifacts(receipt.stems, stems)) {
    errors.push(`${unit} 技术回执与母版、字幕或声音分轨的发布批次不符`);
  }
  return errors;
}

async function verifyReleaseEditorialEvidence(ctx, fileReports, bundles, signDoc, bins, measuredFiles, deliveries) {
  const { delivery:signDelivery, sourceCredits }=signDoc;
  const signedBy=signDoc.signedBy.trim();
  const { requiredAudioStemRoles } = await import('./后期/渲染.mjs');
  const checked = new Set();
  const checkedFiles = new Map();
  const errors = [];
  for (const report of fileReports) {
    const pack = bundles.find(bundle => MASTER_ROLES.some(role => bundle.provenance.outputs?.[role]?.sha256 === report.fullSha256));
    if (!pack) {
      errors.push(`${report.file} 缺少与实际成片 SHA-256 相符的母版技术及终审回执`);
      continue;
    }
    if (checked.has(pack.projDir)) continue;
    checked.add(pack.projDir);
    const { projDir, provenance } = pack;
    if (pack.pending || hasPendingPublish(pack.exportsDir)) {
      errors.push(`${report.unit} 发布批次正在切换或待恢复，请在交付目录稳定后重试`);
      continue;
    }
    checkedFiles.set(pack.provenanceFile, pack.provenanceSha256);
    const attachmentErrors = auditPublishedAttachments(pack, report.unit, checkedFiles);
    errors.push(...attachmentErrors);
    if (!attachmentErrors.length) {
      try {
        const scope = verifyDelivery(provenance.outputs, ...(signDelivery === undefined ? [] : [signDelivery]));
        deliveries.push({ 工程: path.relative(ctx.dir, projDir).split(path.sep).join('/'), 批次: provenance.batchKey,
          终审摘要:provenance.finalReview?.receiptSha256, 渲染凭证摘要:pack.provenanceSha256, ...scope });
      } catch (e) { errors.push(report.unit + ' ' + e.message); }
    }
    const outputs = provenance.outputs;
    const twoMasters = MASTER_ROLES.map(role => {
      const target = fileReports.find(file => file.fullSha256 === outputs?.[role]?.sha256);
      const look = provenance.qualityGates?.openfilmLook?.outputs?.[role];
      if (!target || look?.status !== 'passed' || look?.version !== OPENFILM_LOOK_VERSION || look?.sha256 !== target.fullSha256) {
        errors.push(`${report.unit} ${role} 缺少同次双母版实测或已通过的 OpenFilm look 结果`);
      }
      if (target && (!Number.isFinite(target.integratedLufs) || target.integratedLufs < -15.5 || target.integratedLufs > -12.5
        || !Number.isFinite(target.truePeakDb) || target.truePeakDb > -1)) {
        errors.push(`${target.file} 编码成品响度或真峰超过签发范围`);
      }
      return target;
    });
    if (twoMasters.every(Boolean) && (twoMasters[0].unit !== twoMasters[1].unit || twoMasters[0].aspectKey !== twoMasters[1].aspectKey)) {
      errors.push(`${report.unit} 的纯净母版和字幕版集号或画幅失配`);
    }
    const timelinePath = path.join(projDir, 'timeline.json');
    const filmPath = path.join(projDir, 'film.html');
    const planPath = path.join(projDir, '.pipeline-cache', 'compiled_plan.json');
    const timelineSnapshot = readReleaseJsonSnapshot(timelinePath);
    const planSnapshot = readReleaseJsonSnapshot(planPath);
    const timeline = timelineSnapshot?.value;
    const plan = planSnapshot?.value;
    if (!timeline || !plan || !fs.existsSync(filmPath) || !provenance.timeline?.filmSha256
      || 文件摘要(filmPath).sha256 !== provenance.timeline.filmSha256
      || timelineSnapshot.sha256 !== provenance.timeline.timelineSha256
      || plan.timelineSha256 !== provenance.timeline.timelineSha256) {
      errors.push(`${report.unit} 成片对应的时间线或 film.html 已变化，须重新核对封版`);
      continue;
    }
    let effectivePlan;
    try {
      effectivePlan = applyOpenFilmRuntimeEdits({ projDir, plan, bins, tier: 'master' });
    } catch (error) {
      errors.push(`${report.unit} 有效工程无法复验：${error.message}`);
      continue;
    }
    if (provenance.schemaVersion >= 3) {
      try {
        const episode=provenance.editorialHandoff?.adopted?.episode ?? timeline.editorialIdentity?.episode ??
          parseEpisodeNumber(timeline.episodeNumber ?? timeline.episodeId);
        if (episode && (releaseEpisode(signDoc.episode)!==releaseEpisode(episode) || !signDoc.version?.trim?.() ||
            !(signDoc.durationSec>0 && Number.isFinite(signDoc.durationSec)) ||
            twoMasters.some(m=>!m || Math.abs(m.durationSec-signDoc.durationSec)>1/effectivePlan.fps+0.001))) {
          errors.push(report.unit + ' 正剧签发单缺集号、成片版本或时长与本轮双片不符');
        }
        if (signDoc.reviewSha256!==undefined && ![provenance.finalReview?.receiptSha256,provenance.finalReview?.rootSha256].includes(signDoc.reviewSha256)) {
          errors.push(report.unit + ' 签发单上的终审摘要与同批实物不符');
        }
        const scope = workbenchCut(projDir, { plan });
        if (!isDeepStrictEqual(scope, provenance.approvedCut) || !Number.isFinite(Date.parse(provenance.approvedAt))) {
          errors.push(report.unit + ' 主创确认的有效剪辑与当前声画、叠层或字幕不符');
        }
        const ledger = materialSources({ ctx, projDir, html: fs.readFileSync(filmPath, 'utf8'), plan: effectivePlan,
          credits: sourceCredits, checkedFiles });
        errors.push(...ledger.errors);
        for (const x of ledger.pending) errors.push(report.unit + ' 签发待核 ' + x.kind + ' ' + x.file + ' ' + x.sha256);
      } catch (e) { errors.push(report.unit + ' 工作台或来源核验异常 ' + e.message); }
    }
    if (!provenance.timeline.dependencyHash || effectivePlan.nativeState.dependencySha256 !== provenance.timeline.dependencyHash) {
      errors.push(`${report.unit} 有效工程的素材或页面依赖已变化，须重新核对封版`);
      continue;
    }
    try {
      for (const role of requiredAudioStemRoles(effectivePlan, bins)) {
        if (!outputs.stemFingerprints?.[role]) errors.push(`${report.unit} 缺少工程实际使用的声音分轨 ${role}`);
      }
    } catch {
      errors.push(`${report.unit} 无法复核工程实际使用的声音分轨`);
    }
    const bands = auditUsableBands({ projDir, timeline, plan: effectivePlan, formal: true });
    errors.push(...bands.errors.map(error => `${report.unit} ${error}`));
    const mediaDigest=provenance.schemaVersion===2?legacyTimelineMediaDigest:computeTimelineMediaDigest;
    if (!provenance.timeline.mediaDigest || mediaDigest(projDir, timeline, ctx.dir) !== provenance.timeline.mediaDigest) {
      errors.push(`${report.unit} 时间线输入摘要与发布批次不符，须重新核对封版`);
    }
    const { luts, irs } = snapshotRenderEffects(projDir, effectivePlan);
    if (!isDeepStrictEqual(luts, provenance.fingerprints?.luts) || !isDeepStrictEqual(irs, provenance.fingerprints?.irs)) {
      errors.push(`${report.unit} 渲染调色或混响依赖与发布批次不符`);
    }
    const windows = collectOpenFilmQualityWindows(effectivePlan, timeline, projDir);
    if (!isDeepStrictEqual(windows, provenance.qualityGates?.openfilmLook?.windows)) {
      errors.push(`${report.unit} OpenFilm Look 豁免窗口或证据已变化`);
    }
    checkedFiles.set(filmPath, provenance.timeline.filmSha256);
    checkedFiles.set(timelinePath, timelineSnapshot.sha256);
    checkedFiles.set(planPath, planSnapshot.sha256);
    const handoff = auditOpenFilmHandoff({ ctx, projDir, timeline, plan: effectivePlan, html: fs.readFileSync(filmPath, 'utf8'), formal: true });
    errors.push(...handoff.errors);
    if(provenance.schemaVersion>=3) {
      const {sourceShots,sourceUse}=sourceEvidence(effectivePlan,timeline,handoff);
      if(!isDeepStrictEqual(sourceShots,provenance.fingerprints?.sourceShots) ||
         !isDeepStrictEqual(sourceUse,provenance.fingerprints?.sourceUse)) {
        errors.push(report.unit+' 实际取段、来源或声画使用帧数与本批不符');
      }
    }
    if (handoff.digest !== provenance.editorialHandoff?.digest) errors.push(`${report.unit} 逐节拍兑现回执与当前工程不符`);
    const review = auditOpenFilmReleaseEvidence({ projDir, handoff, outputs, signedBy, receiptFile: 'exports/final_review.json',
      archive:provenance,batchKey:provenance.batchKey,totalFrames:effectivePlan.totalFrames,stems:outputs.stemFingerprints });
    errors.push(...review.errors.map(error => `${report.unit} ${error}`));
    if (!review.review?.receiptSha256 || review.review.receiptSha256 !== provenance.finalReview?.receiptSha256) {
      errors.push(`${report.unit} 独立终审回执与母版发布凭证不符`);
    } else if (provenance.finalReview?.rootSha256 && review.review.rootSha256 !== provenance.finalReview.rootSha256) {
      errors.push(`${report.unit} 归档终审回执的 rootSha256 与工程根签发真源凭证不符`);
    } else {
      checkedFiles.set(path.join(pack.exportsDir, 'final_review.json'), review.review.receiptSha256);
    }
  }
  for (const [file, stamp] of measuredFiles) {
    const expected = checkedFiles.get(file);
    const current = releaseFileStamp(file);
    if (!isDeepStrictEqual(stamp, current) || (expected && expected !== current?.sha256)) {
      errors.push(`${path.basename(file)} 在发布核验期间发生变更或与发布批次不符`);
    }
    checkedFiles.delete(file);
  }
  for (const [file, expected] of checkedFiles) {
    if (releaseFileStamp(file)?.sha256 !== expected) errors.push(`${path.basename(file)} 在发布核验期间发生变更或与发布批次不符`);
  }
  for (const pack of bundles) {
    if (checked.has(pack.projDir) && hasPendingPublish(pack.exportsDir)) {
      errors.push(`${path.basename(pack.projDir)} 的发布批次在核验期间开始切换，请重试`);
    }
  }
  return errors;
}

function walkReleaseFiles(dir, maxDepth = 5, { skipArchiveDirs = false } = {}) {
  if (maxDepth < 0 || !fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (skipArchiveDirs && RELEASE_ARCHIVE_DIR_RE.test(ent.name)) continue;
      out.push(...walkReleaseFiles(abs, maxDepth - 1, { skipArchiveDirs }));
    } else if (ent.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

function shotMatchesEpisodeStrict(seg, epTag, epFilter) {
  if (!epFilter) return true;
  const targetEp = parseEpisodeNumber(epFilter);
  if (targetEp === null) return false;
  const segEp = parseEpisodeNumber(seg);
  if (segEp !== null) return segEp === targetEp;
  const fieldEp = parseEpisodeNumber(epTag);
  return fieldEp !== null && fieldEp === targetEp;
}

export const REVIEW_PROXY = Object.freeze({ shortSide: 720, maxBytesExclusive: 100_000_000 });

export function checkReviewProxyFile(file, masters) {
  if (!fs.existsSync(file)) throw Error('找不到指定的审片代理');
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.size <= 0n) throw Error('审片代理须为非空普通文件');
  if (stat.size >= BigInt(REVIEW_PROXY.maxBytesExclusive)) throw Error('审片代理须严格小于100MB');
  for (const master of masters) {
    const other = fs.statSync(master, { bigint: true });
    if (stat.dev === other.dev && stat.ino === other.ino) throw Error('审片代理须独立于成片');
  }
  return Number(stat.size);
}

function measureReviewProxy(ctx, file, bins, masters) {
  const bytes = checkReviewProxyFile(file, masters);
  const stamp = releaseFileStamp(file);
  const p = probeMedia(bins.ffprobe, file, bins.env);
  if (!stamp || !isDeepStrictEqual(stamp, releaseFileStamp(file))) throw Error('探测期间审片代理发生变更');
  if (!p.hasVideo || Math.min(p.width,p.height) !== REVIEW_PROXY.shortSide) throw Error('审片代理须为720p，实测 ' + p.width + 'x' + p.height);
  if (!p.hasAudio) throw Error('审片代理缺失音轨');
  if (!(p.videoDuration > 0)) throw Error('未能核实代理的画面时长');
  return { file: path.relative(ctx.dir, file).replace(/\\/g, '/'), bytes, sha256: stamp.sha256,
    width: p.width, height: p.height, videoDuration: p.videoDuration, audioDuration: p.audioDuration,
    audioOffset: p.audioStartTime - p.videoStartTime };
}

function inferReleaseUnitTag(nameOrPath) {
  const raw = String(nameOrPath || '');
  const base = path.basename(raw);
  if (/预告/u.test(base)) return 'TRAILER';
  const epNum = parseEpisodeNumber(base);
  if (epNum !== null) return `EP${String(epNum).padStart(2, '0')}`;
  const parentName = path.basename(path.dirname(raw));
  if (parentName && parentName !== '.' && parentName !== path.sep) {
    if (/预告/u.test(parentName)) return 'TRAILER';
    const parentEp = parseEpisodeNumber(parentName);
    if (parentEp !== null) return `EP${String(parentEp).padStart(2, '0')}`;
  }
  return 'UNSCOPED';
}

function parseAssStyleMargins(assPath) {
  if (!assPath || !fs.existsSync(assPath)) return null;
  const text = fs.readFileSync(assPath, 'utf8');
  let styleColMap = null;
  let eventColMap = null;
  let playResX = null;
  let playResY = null;
  let section = '';
  const stylesByName = new Map();
  const usedDialogueStyles = new Set();
  const unsafePosHits = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (/^\[.+\]$/u.test(line)) { section = line.toLowerCase(); continue; }
    const rxM = line.match(/^PlayResX:\s*(\d+)/iu);
    if (rxM) { playResX = Number(rxM[1]); continue; }
    const ryM = line.match(/^PlayResY:\s*(\d+)/iu);
    if (ryM) { playResY = Number(ryM[1]); continue; }
    if (/^Format:/iu.test(line)) {
      const cols = line.replace(/^Format:\s*/iu, '').split(',').map(s => s.trim().toLowerCase());
      if (section.includes('styles') || cols.includes('marginv')) {
        if (cols.includes('name') && cols.includes('marginv') && !cols.includes('text')) {
          styleColMap = { name: cols.indexOf('name'), alignment: cols.indexOf('alignment'), marginL: cols.indexOf('marginl'), marginR: cols.indexOf('marginr'), marginV: cols.indexOf('marginv') };
        } else if (cols.includes('text')) {
          eventColMap = { style: cols.indexOf('style'), text: cols.indexOf('text') };
        }
      }
      continue;
    }
    if (/^Style:/iu.test(line)) {
      const parts = line.replace(/^Style:\s*/iu, '').split(',').map(s => s.trim());
      const idxN = styleColMap && styleColMap.name >= 0 ? styleColMap.name : 0;
      const idxA = styleColMap ? styleColMap.alignment : 18;
      const idxL = styleColMap && styleColMap.marginL >= 0 ? styleColMap.marginL : 19;
      const idxR = styleColMap && styleColMap.marginR >= 0 ? styleColMap.marginR : 20;
      const idxV = styleColMap && styleColMap.marginV >= 0 ? styleColMap.marginV : 21;
      if (parts.length > Math.max(idxN, idxL, idxR, idxV)) {
        const name = parts[idxN];
        stylesByName.set(name.toLowerCase(), {
          name,
          alignment: idxA >= 0 && parts.length > idxA ? (Number(parts[idxA]) || 2) : 2,
          marginL: Number(parts[idxL]) || 0,
          marginR: Number(parts[idxR]) || 0,
          marginV: Number(parts[idxV]) || 0,
        });
      }
      continue;
    }
    if (/^Dialogue:/iu.test(line)) {
      const rest = line.replace(/^Dialogue:\s*/iu, '');
      const textIdx = eventColMap && eventColMap.text >= 0 ? eventColMap.text : 9;
      const styleIdx = eventColMap && eventColMap.style >= 0 ? eventColMap.style : 3;
      const parts = rest.split(',');
      if (parts.length > styleIdx) {
        const stName = parts[styleIdx].trim();
        if (stName) usedDialogueStyles.add(stName.toLowerCase());
      }
      if (parts.length > textIdx) {
        const dlgText = parts.slice(textIdx).join(',');
        const posM = dlgText.match(/\\pos\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/iu);
        if (posM && playResY && playResX) {
          const px = Number(posM[1]);
          const py = Number(posM[2]);
          const isVert = playResY > playResX;
          if (isVert && (py > playResY - Math.round(260 * (playResY / 1920)) || px > playResX - Math.round(140 * (playResX / 1080)))) {
            unsafePosHits.push(`(${Math.round(px)},${Math.round(py)})`);
          } else if (!isVert && py > playResY - Math.round(54 * (playResY / 1080))) {
            unsafePosHits.push(`(${Math.round(px)},${Math.round(py)})`);
          }
        }
      }
    }
  }

  const bottomCandidates = [];
  if (usedDialogueStyles.size > 0) {
    for (const stKey of usedDialogueStyles) {
      const st = stylesByName.get(stKey);
      if (st && st.alignment < 7 && !/^signnote$/iu.test(st.name)) bottomCandidates.push(st);
    }
  }
  if (bottomCandidates.length === 0) {
    for (const pref of ['mobilemain', 'default', 'main']) {
      if (stylesByName.has(pref)) bottomCandidates.push(stylesByName.get(pref));
    }
  }
  if (bottomCandidates.length === 0) return null;
  return {
    playResX,
    playResY,
    marginL: Math.min(...bottomCandidates.map(s => s.marginL)),
    marginR: Math.min(...bottomCandidates.map(s => s.marginR)),
    marginV: Math.min(...bottomCandidates.map(s => s.marginV)),
    unsafePosHits,
  };
}

/**
 * `质检 发布核验`：
 * 按目标画幅、双母版（纯净+字幕）、`-14.0 LUFS ± 1.5 LU`、`True Peak <= -1.0 dBTP`、
 * 核验 `bt709`、ASS 安全区、SQLite 采用溯源及候选发布批次回执。
 */
export async function 核验平台发布包(ctx, r = {}) {
  if (r.正式母版 !== undefined && typeof r.正式母版 !== 'boolean') throw Error('正式母版须为布尔值');
  const deliveries = [];
  const formal = Boolean(r.签发单) || r.正式母版 === true;
  const encodingErrors = [];
  const bins = resolveMediaBinaries(r._bins);
  const syncPolicy = 读取项目同步规则(ctx.dir);
  const epFilter = r.集 ? String(r.集).trim() : null;
  const targetVideos = [];
  let isSingleExplicitVideo = false;
  const explicitProjDir = r.工程 ? 解析项目输入路径(ctx.dir, r.工程, '请通过 --工程 指定 OpenFilm 工程目录。') : null;
  if (explicitProjDir && !fs.existsSync(explicitProjDir)) throw new Error(`找不到 OpenFilm 工程目录: ${explicitProjDir}`);

  const defMasterDir = path.join(ctx.dir, '交付', '定稿成片');
  const openFilmRoot = path.join(ctx.dir, '交付', 'OpenFilm工程');

  if (r.视频) {
    const vAbs = 解析项目输入路径(ctx.dir, r.视频, '请通过 --视频 指定待核验成片路径。');
    if (!fs.existsSync(vAbs)) throw new Error(`找不到待核验视频路径: ${vAbs}`);
    if (fs.statSync(vAbs).isDirectory()) {
      targetVideos.push(...walkReleaseFiles(vAbs, 3).filter(f => RELEASE_VIDEO_EXTS.has(path.extname(f).toLowerCase())));
    } else {
      isSingleExplicitVideo = true;
      targetVideos.push(vAbs);
    }
  } else if (explicitProjDir) {
    const expDir = path.join(explicitProjDir, 'exports');
    if (fs.existsSync(expDir)) {
      targetVideos.push(...fs.readdirSync(expDir).filter(f => RELEASE_VIDEO_EXTS.has(path.extname(f).toLowerCase())).map(f => path.join(expDir, f)));
    }
    if (!targetVideos.length && fs.existsSync(defMasterDir)) {
      const tlPath = path.join(explicitProjDir, 'timeline.json');
      const tlObj = fs.existsSync(tlPath) ? 读JSON(tlPath) : null;
      const projUnit = inferReleaseUnitTag(tlObj?.episodeId || (tlObj?.episodeNumber ? `EP${tlObj.episodeNumber}` : '') || path.basename(explicitProjDir));
      if (projUnit !== 'UNSCOPED') {
        targetVideos.push(...walkReleaseFiles(defMasterDir, 3).filter(f => RELEASE_VIDEO_EXTS.has(path.extname(f).toLowerCase()) && inferReleaseUnitTag(f) === projUnit));
      }
    }
  } else if (fs.existsSync(defMasterDir)) {
    targetVideos.push(...walkReleaseFiles(defMasterDir, 3).filter(f => RELEASE_VIDEO_EXTS.has(path.extname(f).toLowerCase())));
  }

  const filteredVideos = epFilter
    ? targetVideos.filter(vf => shotMatchesEpisodeStrict(path.basename(vf), inferReleaseUnitTag(vf), epFilter))
    : targetVideos;

  if (!filteredVideos.length) {
    throw new Error('未找到待核验的成片视频，请确认 交付/定稿成片/ 已有归档母版，或通过 --视频 / --工程 指定路径。');
  }

  const projectByUnit = new Map();
  const candidateDirs = new Set();
  if (explicitProjDir) {
    candidateDirs.add(explicitProjDir);
    const tlPath = path.join(explicitProjDir, 'timeline.json');
    const tlObj = fs.existsSync(tlPath) ? 读JSON(tlPath) : null;
    const unit = inferReleaseUnitTag(tlObj?.episodeId || (tlObj?.episodeNumber ? `EP${tlObj.episodeNumber}` : '') || path.basename(explicitProjDir));
    projectByUnit.set(unit, explicitProjDir);
  }
  if (fs.existsSync(openFilmRoot)) {
    for (const ent of fs.readdirSync(openFilmRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory()) continue;
      if (NON_ACTIVE_PROJECT_DIR_RE.test(ent.name)) continue;
      const pDir = path.join(openFilmRoot, ent.name);
      if (isArchivedOpenFilmProjectDir(pDir)) continue;
      const tlPath = path.join(pDir, 'timeline.json');
      if (!fs.existsSync(tlPath)) continue;
      candidateDirs.add(pDir);
      let tlUnitHint = '';
      try {
        const tlObj = 读JSON(tlPath);
        tlUnitHint = tlObj?.episodeId || (tlObj?.episodeNumber ? `EP${tlObj.episodeNumber}` : '');
      } catch { /* fallback */ }
      const unit = inferReleaseUnitTag(tlUnitHint || ent.name);
      if (!projectByUnit.has(unit)) projectByUnit.set(unit, pDir);
    }
  }

  const explicitVideoDirSubs = r.视频
    ? (() => {
        const vAbs = 解析项目输入路径(ctx.dir, r.视频, '');
        return fs.existsSync(vAbs) && fs.statSync(vAbs).isDirectory()
          ? walkReleaseFiles(vAbs, 3).filter(f => /\.(?:ass|vtt)$/iu.test(f))
          : [];
      })()
    : [];
  const linkedExportSubFiles = [];
  for (const pDir of new Set([explicitProjDir, ...projectByUnit.values()].filter(Boolean))) {
    const pExp = path.join(pDir, 'exports');
    if (fs.existsSync(pExp)) linkedExportSubFiles.push(...walkReleaseFiles(pExp, 2).filter(f => /\.(?:ass|vtt)$/iu.test(f)));
  }
  const allSubFiles = [...new Set([
    ...explicitVideoDirSubs,
    ...(fs.existsSync(defMasterDir) ? walkReleaseFiles(defMasterDir, 3).filter(f => /\.(?:ass|vtt)$/iu.test(f)) : []),
    ...linkedExportSubFiles,
  ])];

  const errors = [];
  const warnings = [];
  const pendingChecks = [];
  const fileReports = [];
  const unitBuckets = new Map();
  const proxyFile = r.审片代理 === undefined ? null : 解析项目输入路径(ctx.dir, r.审片代理, '审片代理路径不能为空');
  const videos = [...new Set(filteredVideos)].filter(f => isSingleExplicitVideo || !proxyFile || path.relative(proxyFile, f) !== '').sort();
  let proxy = null;
  if (proxyFile) {
    try {
      if (!videos.length) throw Error('审片代理不能代替待发布成片');
      proxy = measureReviewProxy(ctx, proxyFile, bins, videos);
      pendingChecks.push('[审片代理] 全片实看仍须人工确认，文件核验不证明观看。');
    } catch (error) {
      errors.push('[审片代理P0] ' + error.message);
    }
  }
  const bundles = r.签发单 ? releaseBundles(candidateDirs) : [];
  const measuredFiles = new Map(formal ? videos.map(file => [file, releaseFileStamp(file)]) : []);

  for (const vf of videos) {
    let probe;
    let loud;
    const measured = measuredFiles.get(vf);
    if (formal && !measured) {
      errors.push(`[签发单核验未通过P0] ${path.basename(vf)} 未能读取稳定的成片文件`);
      continue;
    }
    try {
      probe = probeMedia(bins.ffprobe, vf, bins.env);
      loud = probe.hasAudio ? await measureLoudnessAsync(bins.ffmpeg, vf, bins.env) : { integratedLufs: null, truePeakDb: null };
    } catch (error) {
      if (!measured || isDeepStrictEqual(measured, releaseFileStamp(vf))) throw error;
      errors.push(`[签发单核验未通过P0] ${path.basename(vf)} 在成片探测期间发生变更`);
      continue;
    }
    const ratio = probe.height > 0 ? probe.width / probe.height : 0;
    const aspectKey = Math.abs(ratio - 16 / 9) < 0.05 ? '16:9' : (Math.abs(ratio - 9 / 16) < 0.05 ? '9:16' : 'other');
    const aspectLabel = aspectKey === '16:9' ? '16:9横屏' : (aspectKey === '9:16' ? '9:16竖屏' : `${probe.width}x${probe.height}`);
    const rel = path.relative(ctx.dir, vf).replace(/\\/g, '/');
    if (aspectKey === '9:16' && Math.abs(probe.width - probe.height * 9 / 16) > 1) {
      warnings.push(`[竖屏画幅偏差] ${rel}: ${probe.width}x${probe.height} 仅近似 9:16，核对成片画幅和平台裁切`);
    }
    const unit = inferReleaseUnitTag(vf);
    if (proxy) {
      const unitTag = inferReleaseUnitTag(proxyFile);
      if (unitTag !== 'UNSCOPED' && unit !== 'UNSCOPED' && unitTag !== unit) errors.push('[审片代理P0] 代理集号与 ' + rel + ' 不一致');
      if (Math.abs(proxy.width / proxy.height - ratio) > 0.01) errors.push('[审片代理P0] 代理画幅与 ' + rel + ' 不一致');
      if (!(probe.videoDuration > 0) || Math.abs(proxy.videoDuration - probe.videoDuration) > 0.1 + 1e-6) {
        errors.push('[审片代理P0] 未核实完整画面时长或与 ' + rel + ' 相差超过 0.1 秒');
      }
      if (proxy.audioDuration > 0 && probe.audioDuration > 0 && Math.abs(proxy.audioDuration - probe.audioDuration) > 0.1 + 1e-6) {
        errors.push('[审片代理P0] 音轨时长与 ' + rel + ' 相差超过 0.1 秒');
      }
      if (!(proxy.audioDuration > 0 && probe.audioDuration > 0)) pendingChecks.push('[审片代理] 音轨时长待核 ' + rel);
      if (Math.abs(proxy.audioOffset - (probe.audioStartTime - probe.videoStartTime)) > 0.1 + 1e-6) {
        errors.push('[审片代理P0] 音画相对起点与 ' + rel + ' 相差超过 0.1 秒');
      }
    }
    const stem = path.basename(vf, path.extname(vf));
    const { isCleanMaster, isSubMaster } = classifyReleaseMaster(stem);

    if (!probe.hasVideo || probe.width < 720 || probe.height < 720) {
      errors.push(`[分辨率不达标P0] ${rel}: ${probe.width}x${probe.height} 低于上线交付底线`);
    } else if (String(syncPolicy.deliveryResolution || '1080p').toLowerCase() === '1080p' && Math.min(probe.width, probe.height) < 1080) {
      warnings.push(`[低于1080p目标分辨率] ${rel}: ${probe.width}x${probe.height} 低于项目目标交付分辨率 1080p`);
    }
    if (probe.colorSpace === 'unknown') {
      if (!isSingleExplicitVideo) pendingChecks.push(`[色彩标记待核] ${rel}: 容器未写入显式 bt709 color_space 元数据，需确认压制参数含 -colorspace bt709`);
    } else if (probe.colorSpace !== 'bt709') {
      warnings.push(`[色彩空间偏离bt709] ${rel}: color_space=${probe.colorSpace}（规范要求统一 bt709）`);
    }
    if (!probe.hasAudio) {
      errors.push(`[缺失音轨P0] ${rel}: 成片不含有效音频流`);
    } else if (loud.integratedLufs === null || !Number.isFinite(loud.integratedLufs) || loud.integratedLufs <= -50 || loud.truePeakDb === null || !Number.isFinite(loud.truePeakDb)) {
      errors.push(`[静音或无效音轨P0] ${rel}: 音轨响度无效或近乎全静音（LUFS=${loud.integratedLufs ?? '-inf'}），严禁带静音哑巴音轨签发`);
    } else {
      if (loud.integratedLufs < -15.5 || loud.integratedLufs > -12.5) warnings.push(`[响度偏离-14LUFS] ${rel}: 实测 ${loud.integratedLufs.toFixed(1)} LUFS（规范要求 -14.0 ± 1.5 LUFS）`);
      if (loud.truePeakDb > -1.0) errors.push(`[真峰值超限P0] ${rel}: 实测 True Peak ${loud.truePeakDb.toFixed(1)} dBTP > -1.0 dBTP`);
    }

    const digest = measured ?? 文件摘要(vf);
    let encoding;
    if (formal) {
      const check = auditReleaseEncoding({file:vf, probe, formal});
      const pack = bundles.find(b => MASTER_ROLES.some(k=>b.provenance.outputs?.[k]?.sha256 === digest.sha256));
      const args = pack?.provenance.qualityGates?.masterEncodeArgs;
      if (args !== undefined && !isDeepStrictEqual(args, MASTER_ENCODE_ARGS)) check.errors.push('同批母版编码参数与交付要求不符');
      if (args === undefined) pendingChecks.push(...check.warnings.map(reason=>'[母版编码] '+rel+' '+reason));
      if (!isDeepStrictEqual(measured, releaseFileStamp(vf))) check.errors.push('成片在编码核验期间发生变更');
      encodingErrors.push(...check.errors.map(reason=>'[母版编码P0] '+rel+' '+reason));
      encoding = { codec:probe.videoCodec, profile:probe.videoProfile, pixelFormat:probe.pixFmt,
        faststart:check.metrics.faststart, crfRecord:args === undefined ? 'unverified' : 'pending' };
    }
    const rep = {
      ...(encoding ? {encoding} : {}),
      unit, file: rel, aspectKey, aspect: aspectLabel, isCleanMaster, isSubMaster,
      resolution: `${probe.width}x${probe.height}`, fps: Number((probe.fps || 0).toFixed(2)),
      durationSec: Number(probe.duration.toFixed(2)), colorSpace: probe.colorSpace,
      integratedLufs: loud.integratedLufs, truePeakDb: loud.truePeakDb,
      sha256: digest.sha256.slice(0, 16), fullSha256: digest.sha256,
    };
    const evidence=bundles.find(b=>MASTER_ROLES.some(role=>b.provenance.outputs?.[role]?.sha256===rep.fullSha256));
    const episode=evidence?.provenance.editorialHandoff?.adopted?.episode;
    const durationGate=!episode && unit==='TRAILER'?null:episodeTiming(syncPolicy,episode??unit);
    if (episode && unit!=='UNSCOPED' && parseEpisodeNumber(unit)!==parseEpisodeNumber(episode))
      errors.push('[成片集号不符] '+rel+' 与本轮采用版集号不同');
    const pictureSec=probe.videoDuration>0?probe.videoDuration:probe.duration;
    if ((episode || unit!=='UNSCOPED') && durationGate?.minSec && pictureSec+0.0005<durationGate.minSec) {
      errors.push('[成片时长不足P0] '+rel+' 实测画面 '+pictureSec+'s 低于底线 '+durationGate.minSec+'s');
    }
    if (durationGate?.preferredMax && pictureSec>durationGate.preferredMax+0.0005)
      warnings.push('[集长取舍] '+rel+' 超出建议区间 '+durationGate.preferredMax+'s，核自然切点，拆集须主创拍板');
    if (durationGate?.maxSec && rep.durationSec > durationGate.maxSec) {
      errors.push(
        `[成片时长超限P0] ${rel}: 实测时长 ${rep.durationSec}s 超出上限 ${durationGate.maxSec}s（项目 approvedMaxDurationSec=${durationGate.baseMax}s；确需豁免请在 同步规则.json 的 durationWaivers 登记）`,
      );
    }
    fileReports.push(rep);
    if (!unitBuckets.has(unit)) unitBuckets.set(unit, []);
    unitBuckets.get(unit).push(rep);
  }

  const requestedAspect = String(r.画幅 || '').trim();
  const wantsDualAspect = /^(?:双画幅|dual|both|16:9\+9:16)$/iu.test(requestedAspect);
  const adoptedCounts = ctx.db
    ? Object.fromEntries(ctx.db.prepare('SELECT a.类型 AS type, COUNT(*) AS cnt FROM 采用 c JOIN 资产 a ON a.编号 = c.资产编号 GROUP BY a.类型').all().map(row => [row.type, Number(row.cnt)]))
    : {};
  const totalAdoptedSsot = Object.values(adoptedCounts).reduce((s, n) => s + n, 0);
  const adoptedEpManifests = ctx.db ? loadAdoptedEpisodeManifests(ctx, { episodeFilter: epFilter }) : { episodes: [] };

  const observedAspects = new Set(fileReports.map(f => f.aspectKey));
  if (wantsDualAspect) {
    if (!observedAspects.has('16:9') || !observedAspects.has('9:16')) errors.push(`[双画幅缺失P0] 请求核验双画幅，当前仅检出 ${[...observedAspects].join('/') || '无'}`);
  } else if (requestedAspect === '9:16' && !observedAspects.has('9:16')) {
    errors.push('[目标画幅缺失P0] 请求核验 9:16 竖屏母版，当前仅检出横屏文件');
  } else if (requestedAspect === '16:9' && !observedAspects.has('16:9')) {
    errors.push('[目标画幅缺失P0] 请求核验 16:9 横屏母版，当前仅检出竖屏文件');
  }

  const unitProvenance = [];
  if (!isSingleExplicitVideo) {
    if (totalAdoptedSsot === 0) warnings.push('[SSOT台账提醒] 项目数据库.sqlite 尚未登记已采用资产记录（不影响技术容器核验）');
    const defaultProjectAspect = syncPolicy.aspectRatio === '9:16' ? '9:16' : (syncPolicy.aspectRatio === '16:9' ? '16:9' : '');
    if (!requestedAspect && defaultProjectAspect && !observedAspects.has(defaultProjectAspect)) {
      warnings.push(`[目标画幅不一致提醒] 项目默认画幅=${defaultProjectAspect}，当前检出画幅=${[...observedAspects].join('/') || '无'}`);
    }

    for (const [unit, reps] of unitBuckets.entries()) {
      if (unit !== 'TRAILER') {
        const byAspect = new Map();
        for (const x of reps) {
          if (!byAspect.has(x.aspectKey)) byAspect.set(x.aspectKey, []);
          byAspect.get(x.aspectKey).push(x);
        }
        if (wantsDualAspect && (!byAspect.has('16:9') || !byAspect.has('9:16'))) {
          errors.push(`[逐集双画幅缺失P0] 发布单元 ${unit} 在双画幅模式下仅检出 ${[...byAspect.keys()].join('/') || '无'}`);
        }
        const requiredAspects = wantsDualAspect ? ['16:9', '9:16'] : (requestedAspect === '16:9' || requestedAspect === '9:16' ? [requestedAspect] : [...byAspect.keys()]);
        for (const asp of requiredAspects) {
          const aspReps = byAspect.get(asp) || [];
          if (aspReps.length === 0) {
            if (!wantsDualAspect && (requestedAspect === '16:9' || requestedAspect === '9:16')) errors.push(`[逐集目标画幅缺失P0] 发布单元 ${unit} 缺少请求的 ${asp} 成片`);
            continue;
          }
          const cleanRep = aspReps.find(x => x.isCleanMaster);
          const subRep = aspReps.find(x => x.isSubMaster);
          if (!cleanRep || !subRep) {
            warnings.push(`[双母版未齐套] ${unit} (${asp}): 纯净母版=${cleanRep ? '有' : '缺'}、硬字幕发布版=${subRep ? '有' : '缺'}`);
          } else if (Math.abs(cleanRep.durationSec - subRep.durationSec) > 0.15) {
            errors.push(`[双母版时长失配P0] ${unit} (${asp}): 纯净母版 (${cleanRep.durationSec}s) 与硬字幕版 (${subRep.durationSec}s) 时长差超过 0.15s`);
          }
        }
      }

      const unitSubs = [...new Map(allSubFiles.filter(sf => inferReleaseUnitTag(sf) === unit).map(sf => [path.basename(sf).toLowerCase(), sf])).values()];
      const assFiles = unitSubs.filter(sf => /\.ass$/iu.test(sf));
      if (assFiles.length > 0) {
        const hasVertVideo = reps.some(x => x.aspectKey === '9:16');
        const hasLandVideo = reps.some(x => x.aspectKey === '16:9');
        for (const assFile of assFiles) {
          const margins = parseAssStyleMargins(assFile);
          if (!margins) continue;
          if (margins.unsafePosHits?.length) warnings.push(`[字幕硬坐标越界预警] ${unit} (${path.basename(assFile)}): 检出 \\pos 硬坐标侵入危险区 ${margins.unsafePosHits.slice(0, 3).join('、')}`);
          const assIsVert = (margins.playResX && margins.playResY) ? margins.playResY > margins.playResX : (/9x16|9_16|竖屏/iu.test(path.basename(assFile)) || (hasVertVideo && !hasLandVideo));
          if (assIsVert) {
            if (requestedAspect === '16:9' && !hasVertVideo) continue;
            const minVertR = Math.round(140 * (margins.playResX > 0 ? margins.playResX / 1080 : 1));
            const minVertV = Math.round(260 * (margins.playResY > 0 ? margins.playResY / 1920 : 1));
            if (margins.marginV < minVertV || margins.marginR < minVertR) warnings.push(`[竖屏字幕安全区风险] ${unit} (${path.basename(assFile)}): MarginV=${margins.marginV}, MarginR=${margins.marginR} 低于 9:16 安全底线`);
          } else {
            if (requestedAspect === '9:16' && !hasLandVideo && assFiles.length > 1) continue;
            const minLandV = Math.round(54 * (margins.playResY > 0 ? margins.playResY / 1080 : 1));
            if (margins.marginV < minLandV) warnings.push(`[横屏字幕底距偏小] ${unit} (${path.basename(assFile)}): MarginV=${margins.marginV} < ${minLandV}`);
          }
        }
      }

      const linkedProj = projectByUnit.get(unit) || explicitProjDir || null;
      const tlPath = linkedProj ? path.join(linkedProj, 'timeline.json') : null;
      const matchedAdoptedEp = adoptedEpManifests.episodes.find(ep => shotMatchesEpisodeStrict(ep.episode || ep.ownerTag, unit, unit));
      if (tlPath && fs.existsSync(tlPath)) {
        const tl = 读JSON(tlPath);
        const shotWindowById = new Map();
        let curCursorSec = 0;
        (tl.shots || []).forEach((sh, idx) => {
          const explicitDur = Number(sh?.duration);
          const clipDur = Math.max(0, Number(sh?.video?.out ?? 0) - Number(sh?.video?.in ?? 0));
          const dur = (Number.isFinite(explicitDur) && explicitDur > 0) ? explicitDur : (clipDur > 0 ? clipDur : 2.0);
          shotWindowById.set(sh?.id || `shot_${idx + 1}`, { start: curCursorSec, end: curCursorSec + dur });
          curCursorSec += dur;
        });
        const subAlignWarnings = auditChineseSubtitleAlignment({ timeline: tl, subtitles: Array.isArray(tl.subtitles) ? tl.subtitles : [], shotWindowById });
        if (Array.isArray(subAlignWarnings) && subAlignWarnings.length > 0) {
          warnings.push(`[外语/方言中文字幕提醒] ${unit}: 检出 ${subAlignWarnings.length} 处标注需对照中文的片段覆盖不足（${subAlignWarnings[0]}）`);
        }
        unitProvenance.push({
          unit,
          timeline: path.relative(ctx.dir, tlPath).replace(/\\/g, '/'),
          totalShots: (tl.shots || []).length,
          adoptedEpAsset: matchedAdoptedEp ? `${matchedAdoptedEp.assetId}@${matchedAdoptedEp.version}` : null,
          adoptedEpAiShots: matchedAdoptedEp ? matchedAdoptedEp.shots.length : null,
          ssotAdoptedTotal: totalAdoptedSsot,
        });
      }
    }
  }

  if (proxy && proxy.sha256 !== releaseFileStamp(proxyFile)?.sha256) errors.push('[审片代理P0] 核验期间文件发生变更');
  let signoffReceipt = null;
  if (r.签发单) {
    const signAbs = 解析项目输入路径(ctx.dir, r.签发单, '请通过 --签发单 指定发布签发回执 JSON 路径。');
    if (!fs.existsSync(signAbs)) {
      errors.push(`[签发单缺失P0] 找不到指定的发布签发单文件: ${r.签发单}`);
    } else {
      const signSnapshot = readReleaseJsonSnapshot(signAbs);
      const signDoc = signSnapshot?.value;
      const signErrors = [];
      if (wrongProject(signDoc,ctx.id)) signErrors.push('签发单项目与当前项目不一致');
      const signedFiles = signedFilesOf(signDoc?.files);
      const signedByMap = new Map(signedFiles.map(x=>[x.file,x.sha256]));
      if (signedFiles.length !== fileReports.length || signedByMap.size !== fileReports.length) {
        signErrors.push('签发单 files 应与本次实测成片一一对应，禁止夹带未核文件或重复条目');
      }
      for (const rep of fileReports) {
        const expectedHash = signedByMap.get(rep.file);
        if (!expectedHash) signErrors.push(`成片 "${rep.file}" 未在签发单 files 清单中登记 SHA-256`);
        else if (expectedHash !== rep.fullSha256.toLowerCase()) signErrors.push(`成片 "${rep.file}" 重新导出后哈希已变化（签发单=${expectedHash.slice(0, 16)} != 当前实测=${rep.fullSha256.slice(0, 16)}），须重新核对封版`);
      }
      if (typeof signDoc?.signedBy !== 'string' || !signDoc.signedBy.trim()) signErrors.push('签发单缺少封版确认人 signedBy');
      if (!Number.isFinite(Date.parse(signDoc?.signedAt))) signErrors.push('签发单缺少有效的封版时间 signedAt');
      if (!signErrors.length && !errors.length) {
        signErrors.push(...await verifyReleaseEditorialEvidence(ctx, fileReports, bundles, signDoc, bins, measuredFiles, deliveries));
        if (releaseFileStamp(signAbs)?.sha256 !== signSnapshot.sha256) signErrors.push('发布签发单在核验期间发生变更');
      }
      if (signErrors.length > 0) {
        for (const se of signErrors) errors.push(`[签发单核验未通过P0] ${se}`);
      } else if (!errors.length && !encodingErrors.length) {
        for (const report of fileReports) if (report.encoding.crfRecord === 'pending') report.encoding.crfRecord = 'batch_crf_' + MASTER_CRF;
        const approvals = Array.isArray(signDoc?.platformApprovals) ? signDoc.platformApprovals : [];
        signoffReceipt = {
          signedBy: String(signDoc.signedBy).trim(),
          signedAt: String(signDoc.signedAt || new Date().toISOString()).trim(),
          platforms: approvals.filter(a => a?.platform).map(a => a.programNumber ? `${a.platform}:${a.programNumber}` : String(a.platform)),
          verifiedFileCount: fileReports.length,
          release: { status:'signed_for_release', signoff:path.relative(ctx.dir,signAbs).replaceAll('\\','/'),
            signoffSha256:signSnapshot.sha256, episode:signDoc.episode, version:signDoc.version, durationSec:signDoc.durationSec,
            files:signedFiles, batches:deliveries },
        };
      }
    }
  }

  errors.push(...encodingErrors);
  const titleText = String(r.标题 || '').trim();
  const provenance = (unitProvenance.length > 0 || totalAdoptedSsot > 0)
    ? { ssotAdoptedAssets: totalAdoptedSsot, ssotByType: adoptedCounts, linkedTimelines: unitProvenance, verifiedByMetadataOnly: true }
    : null;
  const status = errors.length ? 'blocked' : (signoffReceipt ? 'signed_for_release' : 'passed');

  const lines = [
    `# ${ctx.id} 多平台成片发布核验单`,
    '',
    `- **核验时间**：${new Date().toISOString()}`,
    `- **核验结论**：\`${status}\`（阻断项 ${errors.length}｜警告项 ${warnings.length}｜待核项 ${pendingChecks.length}）`,
    ...(titleText ? [`- **拟发布标题**：${titleText}`] : []),
    `- **SSOT 主库已采用资产数**：\`${totalAdoptedSsot}\`（关联 OpenFilm 工程 \`${unitProvenance.length}\` 个）`,
    '',
    '## 一、交付成片硬指标实测',
    '',
    ...(proxy ? ['审片代理 ' + proxy.file + '　' + proxy.width + 'x' + proxy.height + '　' + proxy.bytes + ' B　SHA-256 ' + proxy.sha256, ''] : []),
    '| 单元 | 成片文件 | 画幅 | 分辨率/帧率 | 时长 | 色彩 | 响度 / 真峰 | SHA前16 |',
    '| :--- | :--- | :--- | :--- | ---: | :--- | :--- | :--- |',
    ...fileReports.map(f => `| \`${f.unit}\` | \`${f.file}\` | ${f.aspect} | ${f.resolution}@${f.fps}fps | ${f.durationSec}s | ${f.colorSpace} | ${f.integratedLufs !== null ? f.integratedLufs.toFixed(1) : '-'} LUFS / ${f.truePeakDb !== null ? f.truePeakDb.toFixed(1) : '-'} dBTP | \`${f.sha256}\` |`),
    '',
    ...(signoffReceipt && !errors.length ? deliveries.flatMap(d => [
      '内部留存（禁止外发） ' + d.internalOnly[0].file,
      '对外交付范围（仍需发布授权） ' + d.external.map(x => x.file).join('、'), '',
    ]) : []),
    '## 二、阻断项（P0）',
    '',
    ...(errors.length ? errors.map(e => `- ❌ ${e}`) : ['- 无阻断项。']),
    '',
    '## 三、人工目检参考项（可选核对）',
    '',
    ...(pendingChecks.length ? pendingChecks.map(p => `- 🔍 ${p}`) : ['- 无待核项。']),
    '',
    '## 四、优化建议与提醒',
    '',
    ...(warnings.length ? warnings.map(w => `- ⚠ ${w}`) : ['- 无预警。']),
    '',
  ];
  let outRel = null;
  if (r.输出) {
    const outAbs = 安全输出路径(ctx.dir, r.输出);
    const inputs = [...targetVideos, proxyFile, ...allSubFiles,
      ...[...candidateDirs].map(d => path.join(d, 'timeline.json')),
      ...(r.签发单 ? [解析项目输入路径(ctx.dir, r.签发单)] : [])];
    const dest = fs.existsSync(outAbs) ? fs.lstatSync(outAbs, { bigint: true }) : null;
    if (inputs.some(input => input && path.relative(outAbs, input) === '') ||
        (dest && (!dest.isFile() || dest.nlink > 1n || /\.(?:ass|vtt|json)$/iu.test(outAbs) ||
          RELEASE_VIDEO_EXTS.has(path.extname(outAbs).toLowerCase())))) {
      throw Error('发布核验输出禁止覆盖输入文件或链接文件');
    }
    写入派生文稿(outAbs, lines.join('\n'));
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    状态: status,
    项目编号: ctx.id,
    核验视频数: fileReports.length,
    阻断数: errors.length,
    警告数: warnings.length,
    待核数: pendingChecks.length,
    错误: errors,
    警告: warnings,
    待核项: pendingChecks,
    溯源信息: provenance,
    授权发布: false,
    ...(signoffReceipt && !errors.length ? { 签发回执: signoffReceipt, 交付批次: deliveries } : {}),
    成片明细: fileReports,
    ...(proxy ? { 审片代理: proxy } : {}),
    输出文件: outRel,
  };
}
