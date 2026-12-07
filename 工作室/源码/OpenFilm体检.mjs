import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 本地路径, 文件摘要 } from './存储.mjs';
import { wavDurationSeconds } from './verify_all_sync.mjs';
import { probeMedia, resolveMediaBinaries } from './后期/环境与锁.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const VOICE_SECTION_RE = /(?:vo|sys|danmaku|cosmic|crowd_lines)/i;
const BGM_AUDIO_RE = /(?:bgm|music|score)/i;
const MASTER_AMB_RE = /(?:^|\/|_)amb_[^/]*master/i;
const SILENT_EXEMPT_VIDEO_RE = /(?:black|end_card|title_card|slate)/i;
const SUBDIR_ASSET_RE = /(?:src|href)\s*=\s*["']([^"'#?]+(?:#[^"']*)?)["']/giu;
const PAGE_SUBREF_RE = /(?:src|href|url)\s*\(\s*["']?([^"')#?]+)["']?\s*\)|(?:src|href)\s*=\s*["']([^"'#?]+)["']/giu;

/** Parse HTML tag attributes including valueless boolean flags (e.g., `muted`). */
export function parseAttrs(raw) {
  const attrs = {};
  for (const m of String(raw || '').matchAll(/([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/gu)) {
    attrs[m[1].toLowerCase()] = m[2];
  }
  for (const m of String(raw || '').matchAll(/\b(muted|loop|controls)\b/giu)) {
    if (!(m[1].toLowerCase() in attrs)) attrs[m[1].toLowerCase()] = 'true';
  }
  return attrs;
}

/** Split `src#t=in,out` fragment into `{ rel, start, end }`. */
export function splitSrcFragment(rawSrc) {
  const idx = String(rawSrc || '').indexOf('#');
  if (idx === -1) return { rel: rawSrc, start: null, end: null };
  const rel = rawSrc.slice(0, idx);
  const frag = rawSrc.slice(idx + 1);
  const tm = frag.match(/t=([0-9.]+)(?:,([0-9.]+))?/u);
  return {
    rel,
    start: tm ? Number(tm[1]) : null,
    end: tm && tm[2] !== undefined ? Number(tm[2]) : null,
  };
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

function collectLocBadgeCues({ projDir, timeline, timelinePath, compiledPlan, videoById, referencedPages }) {
  const planFresh = Boolean(
    compiledPlan
    && Array.isArray(compiledPlan.locBadgeCues)
    && (!timeline || !compiledPlan.timelineSha256 || (fs.existsSync(timelinePath) && 文件摘要(timelinePath).sha256 === compiledPlan.timelineSha256)),
  );
  if (planFresh) return compiledPlan.locBadgeCues;

  if (timeline) {
    const cues = [];
    const resolveRawCue = (cue, fallbackShotId, overlayId, idx, fallbackUsesAnchor) => {
      const explicitAnchor = cue.anchorShotId ?? (fallbackUsesAnchor ? fallbackShotId : null);
      const startShotId = explicitAnchor ?? cue.startShot ?? cue.shotId ?? fallbackShotId;
      const endShotId = cue.endAnchorShotId ?? cue.endShot ?? explicitAnchor ?? cue.shotId ?? fallbackShotId;
      const startShot = startShotId ? videoById.get(startShotId) : null;
      const endShot = endShotId ? videoById.get(endShotId) : null;
      let start = toFiniteOpt(cue.start);
      if ((explicitAnchor || !Number.isFinite(start)) && startShot) {
        start = Math.max(0, startShot.start + Number(cue.offsetSec ?? cue.offsetStart ?? cue.offsetIn ?? 0));
      }
      let end = toFiniteOpt(cue.end);
      const rawStart = toFiniteOpt(cue.start);
      const rawEnd = end;
      const dur = toFiniteOpt(cue.duration ?? cue.durationSec);
      const hasOffEnd = cue.offsetEnd !== undefined || cue.offsetOut !== undefined;
      const clampToEnd = cue.clampToShotEnd === true
        || cue.followShotEnd === true
        || (Boolean(explicitAnchor || cue.endAnchorShotId) && cue.clampToShotEnd !== false);
      if (cue.endAnchorShotId || (!Number.isFinite(rawEnd) && (cue.endShot || hasOffEnd))) {
        if (endShot) end = Math.max(0, endShot.end + Number(cue.offsetEnd ?? cue.offsetOut ?? 0));
      } else if (explicitAnchor) {
        if (Number.isFinite(dur) && dur > 0 && Number.isFinite(start)) {
          end = start + dur;
          if (clampToEnd && endShot) end = Math.min(end, endShot.end);
        } else if (cue.endShot || hasOffEnd) {
          if (endShot) end = Math.max(0, endShot.end + Number(cue.offsetEnd ?? cue.offsetOut ?? 0));
        } else if (Number.isFinite(rawStart) && Number.isFinite(rawEnd) && rawEnd > rawStart && Number.isFinite(start)) {
          end = start + (rawEnd - rawStart);
          if (clampToEnd && endShot) end = Math.min(end, endShot.end);
        } else if (endShot) {
          end = endShot.end;
        }
      } else if (!Number.isFinite(rawEnd) && Number.isFinite(dur) && dur > 0 && Number.isFinite(start)) {
        end = start + dur;
        if (clampToEnd && endShot) end = Math.min(end, endShot.end);
      } else if (!Number.isFinite(rawEnd) && endShot) {
        end = endShot.end;
      }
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

function findPrimaryAudioTarget(projDir) {
  // Skip stale audio/video renders that predate the latest timeline.json or film.html edits
  let latestSpecMtimeMs = 0;
  for (const rel of ['film.html', 'timeline.json']) {
    const abs = path.join(projDir, rel);
    if (fs.existsSync(abs)) {
      const m = fs.statSync(abs).mtimeMs;
      if (m > latestSpecMtimeMs) latestSpecMtimeMs = m;
    }
  }
  const isFresh = (mtimeMs) => latestSpecMtimeMs === 0 || (mtimeMs + 50 >= latestSpecMtimeMs);

  const mixedAbs = path.join(projDir, '.pipeline-cache', 'mixed_master.wav');
  if (fs.existsSync(mixedAbs)) {
    const st = fs.statSync(mixedAbs);
    if (st.size > 4096 && isFresh(st.mtimeMs)) {
      return { abs: mixedAbs, rel: '.pipeline-cache/mixed_master.wav' };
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
  for (const m of String(stderr || '').matchAll(/RMS level dB:\s*([-\d.]+|-inf)/giu)) {
    vals.push(m[1] === '-inf' ? -120 : Number(m[1]));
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

  const tlMetaByKey = new Map();
  if (timeline) {
    for (const sh of timeline.shots || []) {
      const v = sh?.voice;
      if (!v?.src) continue;
      const meta = {
        origAbs: path.resolve(projDir, v.src),
        origIn: Math.max(0, Number(v.in ?? 0)),
        origOut: v.out !== undefined && v.out !== null ? Number(v.out) : null,
        trimOk: Boolean(v.trimOk),
      };
      if (v.id) tlMetaByKey.set(`id:${v.id}`, meta);
      tlMetaByKey.set(`id:vo_${sh.id}`, meta);
      tlMetaByKey.set(`src:assets/aud_${sh.id}_vo.wav`, meta);
    }
    for (const [bucket, items] of Object.entries(timeline.audioTracks || {})) {
      for (const it of items || []) {
        if (!it?.src) continue;
        const trk = it.track || bucket;
        if (!VOICE_SECTION_RE.test(trk)) continue;
        const safeId = (it.id || path.basename(it.src, path.extname(it.src))).replace(/[^a-zA-Z0-9_-]/g, '_');
        const meta = {
          origAbs: path.resolve(projDir, it.src),
          origIn: Math.max(0, Number(it.in ?? 0)),
          origOut: it.out !== undefined && it.out !== null ? Number(it.out) : null,
          trimOk: Boolean(it.trimOk),
        };
        tlMetaByKey.set(`id:${it.id || safeId}`, meta);
        tlMetaByKey.set(`src:assets/${bucket}_${safeId}.wav`, meta);
      }
    }
  }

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

    if (silences.length > 0 && silences[0][0] <= 0.03) {
      const leadSec = silences[0][1];
      if (leadSec < clipDur - 0.05 && leadSec >= leadSilenceThresholdSec) {
        warnings.push(
          `人声前导静音过长预警: ${item.section}/${item.id} 开头连续静音 ${leadSec.toFixed(3)}s ≥ ${leadSilenceThresholdSec}s（易致人物张嘴半天没声，建议收紧 in 裁点或校准 offsetSec）`,
        );
      }
    }

    const hasExplicitTailTrim = cutOut < srcDur - 0.04;
    if (hasExplicitTailTrim) {
      const m = measureExplicitCutTailRms(bins, targetAbs, cutIn, cutOut, srcDur);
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
      if (!hasTailSilence) {
        const overall = measureAudioRmsDb(bins, targetAbs, cutIn, cutOut);
        const last20 = measureAudioRmsDb(bins, targetAbs, Math.max(cutIn, cutOut - 0.02), cutOut);
        if (Number.isFinite(overall) && overall > -45 && Number.isFinite(last20) && last20 > -18 && last20 >= overall) {
          warnings.push(
            `人声尾字疑似硬截断预警: ${item.section}/${item.id} 末尾 20ms 仍保持高声压 (${last20.toFixed(1)}dB ≥ 整句均值 ${overall.toFixed(1)}dB)，疑似预裁切吞尾字，建议核听并留足 0.12–0.15s 护尾余量`,
          );
        }
      }
    }
  }
  return warnings;
}

function detectDigitalSilenceGaps(bins, targetAbs, { noiseDb, minSec, headExemptSec, tailExemptSec, mergedExempt }) {
  let totalDur = 0;
  try {
    const p = probeMedia(bins.ffprobe, targetAbs, bins.env);
    if (!p.hasAudio || !Number.isFinite(p.duration) || p.duration <= 0) return [];
    totalDur = p.duration;
  } catch {
    return [];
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
  if (res.error || res.status !== 0) return [];
  const rawSilences = parseSilenceWindowsFromStderr(res.stderr, totalDur);

  const hits = [];
  for (const [rs, re] of rawSilences) {
    const cs = Math.max(rs, winStart);
    const ce = Math.min(re, winEnd);
    if (ce - cs < minSec - 1e-6) continue;
    for (const [gs, ge] of findUncoveredGaps(cs, ce, mergedExempt, minSec)) {
      hits.push([gs, ge]);
    }
  }
  return hits;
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

  // Check orphan assets/ and pages/
  const diskAssets = listFilesRel(path.join(projDir, 'assets'), projDir);
  for (const rel of diskAssets) {
    if (!referencedAssets.has(rel)) {
      errors.push(`孤立未接入媒体: ${rel}`);
    }
  }
  const diskPages = listFilesRel(path.join(projDir, 'pages'), projDir).filter(p => p.endsWith('.html'));
  for (const rel of diskPages) {
    if (!referencedPages.has(rel)) {
      errors.push(`孤立未接入页面: ${rel}`);
    }
  }

  let cachedBins = null;
  const getBins = () => {
    if (!cachedBins) cachedBins = resolveMediaBinaries();
    return cachedBins;
  };
  const timelinePath = path.join(projDir, 'timeline.json');
  const timeline = readJsonSafe(timelinePath);
  if (timeline) {
    const unlicensedMusicDir = path.resolve(studioRoot, '素材库', '音乐');
    let realMusicDir = unlicensedMusicDir;
    try {
      if (fs.existsSync(unlicensedMusicDir)) realMusicDir = fs.realpathSync(unlicensedMusicDir);
    } catch {}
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
      let realResolved = resolved;
      try {
        if (fs.existsSync(resolved)) realResolved = fs.realpathSync(resolved);
      } catch {}
      if (isInsideDir(resolved, unlicensedMusicDir) || isInsideDir(realResolved, realMusicDir)) {
        errors.push(
          `timeline.json (${ref.jsonPath}) 引用了未核版权曲目库文件 "${ref.src}"（位于仓库 素材库/音乐/ 下，未核版权曲禁混入成片，请替换为已核授权或自制配乐）`,
        );
      }
    }
  }
  const compiledPlan = readJsonSafe(path.join(projDir, '.pipeline-cache', 'compiled_plan.json'));
  const shotMetaById = new Map();
  for (const sh of timeline?.shots || []) {
    if (!sh?.id) continue;
    shotMetaById.set(sh.id, {
      scene: sh.scene ?? sh.sceneId ?? sh.location ?? null,
      silentOk: Boolean(sh.silentOk),
    });
  }

  // Check video slowdowns (< 0.80), unmuted video audio streams, and muted shots needing sound coverage
  let videoCount = 0;
  const videoTimeline = [];
  const unmutedVideoItems = [];
  const unmutedNoAudioItems = [];
  const mutedVideoItems = [];
  const silentExemptIntervals = [];
  for (const m of html.matchAll(/<video\b([^>]*)>/giu)) {
    videoCount++;
    const attrs = parseAttrs(m[1]);
    const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
    if (Number.isFinite(speed) && speed < slowVideoThreshold) {
      warnings.push(`过度慢放视频 (${attrs.id || attrs.src || 'video'} speed=${speed} < ${slowVideoThreshold})`);
    }
    const { rel, start, end } = splitSrcFragment(attrs.src || '');
    const effSpd = Number.isFinite(speed) && speed > 0 ? speed : 1;
    const at = Number(attrs.at ?? 0);
    const vidId = attrs.id || path.basename(rel || 'video');
    const shotMeta = shotMetaById.get(vidId) || { scene: null, silentOk: false };
    const isSilentExempt = attrs['data-silent-ok'] === 'true' || shotMeta.silentOk || SILENT_EXEMPT_VIDEO_RE.test(`${vidId} ${rel}`);
    let resolvedDur = (start !== null && end !== null && end > start) ? (end - start) / effSpd : 0;
    let probed = null;
    if (rel && (attrs.muted !== 'true' || resolvedDur <= 0)) {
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
      videoTimeline.push({
        id: vidId,
        start: at,
        end: at + resolvedDur,
        dur: resolvedDur,
        scene: shotMeta.scene,
        silentExempt: isSilentExempt,
      });
      if (isSilentExempt) silentExemptIntervals.push([at, at + resolvedDur]);
    }

    if (attrs.muted !== 'true') {
      if (probed && probed.duration > 0) {
        if (probed.hasAudio) {
          unmutedVideoItems.push({
            id: vidId,
            start: at,
            end: at + resolvedDur,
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

  const voiceItems = [];
  const coverageAudioItems = [];
  const warnedSpeedIds = new Set();
  for (const sm of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/giu)) {
    const secAttrs = parseAttrs(sm[1]);
    const secId = secAttrs.id || '';
    const body = sm[2];
    const isVoiceSec = VOICE_SECTION_RE.test(secId);
    const sameTrackItems = [];
    for (const am of body.matchAll(/<audio\b([^>]*)>/giu)) {
      const attrs = parseAttrs(am[1]);
      const at = Number(attrs.at ?? 0);
      const speed = attrs.speed !== undefined ? Number(attrs.speed) : 1;
      const { rel, start, end } = splitSrcFragment(attrs.src || '');
      if (!rel || !/\.(wav|mp3|m4a|aac|flac)$/iu.test(rel)) continue;
      const abs = path.resolve(projDir, rel);
      if (!fs.existsSync(abs)) continue;
      let rawDur;
      if (rel.toLowerCase().endsWith('.wav')) {
        try {
          rawDur = wavDurationSeconds(abs);
        } catch {
          continue;
        }
      } else {
        try {
          const bins = getBins();
          rawDur = probeMedia(bins.ffprobe, abs, bins.env).duration;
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
        trimOk: attrs['data-trim-ok'] === 'true',
        start: at,
        end: at + effectiveDur,
      };
      if (isVoiceSec) {
        sameTrackItems.push(item);
        voiceItems.push(item);
        if (Number.isFinite(speed) && speed > maxDialogueSpeed) {
          warnedSpeedIds.add(item.id);
          warnings.push(`对白加速预警: ${secId}/${item.id} speed=${speed.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
        }
      }
      if (!BGM_AUDIO_RE.test(secId) && !BGM_AUDIO_RE.test(path.basename(rel)) && !MASTER_AMB_RE.test(rel) && !MASTER_AMB_RE.test(item.id)) {
        coverageAudioItems.push(item);
      }
    }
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
  const isDanmaku = item => /danmaku/i.test(item.section);
  for (let i = 0; i < voiceItems.length; i++) {
    const a = voiceItems[i];
    for (let j = i + 1; j < voiceItems.length; j++) {
      const b = voiceItems[j];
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
    for (const a of voiceItems) {
      if (!isSys(a) && !isCosmic(a) && !isDanmaku(a)) continue;
      const overlap = Math.min(v.end, a.end) - Math.max(v.start, a.start);
      if (overlap > voiceOverlapToleranceSec) {
        warnings.push(
          `未静音视频原声叠音预警: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 与 ${a.section}/${a.id} [${a.start.toFixed(3)}–${a.end.toFixed(3)}s] 重叠 ${overlap.toFixed(3)}s`,
        );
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
    for (const [bucket, items] of Object.entries(timeline.audioTracks || {})) {
      for (const it of items || []) {
        if (!it?.src) continue;
        const trk = it.track || bucket;
        if (!VOICE_SECTION_RE.test(trk)) continue;
        const itId = it.id || path.basename(it.src, path.extname(it.src));
        const spd = Number(it.speed ?? 1);
        if (!warnedSpeedIds.has(itId) && Number.isFinite(spd) && spd > maxDialogueSpeed) {
          warnedSpeedIds.add(itId);
          warnings.push(`对白加速预警: ${trk}/${itId} speed=${spd.toFixed(3)} > ${maxDialogueSpeed}（易导致语速失真与口型漂移）`);
        }
      }
    }
  }

  // Check loc_badge cues spilling past their bound shot / contiguous scene cut point
  if (videoTimeline.length > 0) {
    const locCues = collectLocBadgeCues({ projDir, timeline, timelinePath, compiledPlan, videoById, referencedPages });
    for (const cue of locCues) {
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
          `地点角标跨切点溢出预警 (loc_badge): "${cue.text || cue.id}" [${cue.start.toFixed(3)}–${cue.end.toFixed(3)}s] 越过所属镜头/场景 ${boundaryLabel} 切点 ${boundaryEnd.toFixed(3)}s，溢出 ${spill.toFixed(3)}s`,
        );
      }
    }
  }

  // Check muted video shots that lack any non-BGM local native/VO/SFX audio coverage or have internal silence gaps
  const mergedCoverage = mergeIntervals([
    ...coverageAudioItems.map(a => [a.start, a.end]),
    ...unmutedVideoItems.map(v => [v.start, v.end]),
  ]);
  for (const v of unmutedNoAudioItems) {
    const minOverlap = Math.min(0.25, v.dur * 0.25);
    const covered = coverageAudioItems.some(a => Math.min(v.end, a.end) - Math.max(v.start, a.start) >= minOverlap);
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
    const covered = coverageAudioItems.some(a => Math.min(v.end, a.end) - Math.max(v.start, a.start) >= minOverlap);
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

  // Check true digital dead-silence holes (<= -60dB, >= 0.45s, excluding head 0.5s / tail 1.5s) on rendered master / mixed stem
  if (checkDigitalSilence) {
    const audioTarget = findPrimaryAudioTarget(projDir);
    if (audioTarget) {
      const mergedExempt = mergeIntervals(silentExemptIntervals);
      const holes = detectDigitalSilenceGaps(getBins(), audioTarget.abs, {
        noiseDb: digitalSilenceNoiseDb,
        minSec: digitalSilenceMinSec,
        headExemptSec: digitalSilenceHeadExemptSec,
        tailExemptSec: digitalSilenceTailExemptSec,
        mergedExempt,
      });
      for (const [hs, he] of holes) {
        warnings.push(
          `数字死寂黑洞预警 (${audioTarget.rel}): [${hs.toFixed(3)}–${he.toFixed(3)}s] 持续 ${(he - hs).toFixed(3)}s（≤ ${digitalSilenceNoiseDb}dB，已排除首 ${digitalSilenceHeadExemptSec}s / 尾 ${digitalSilenceTailExemptSec}s）`,
        );
      }
    }
  }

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
    统计: {
      视频段数: videoCount,
      引用媒体数: referencedAssets.size,
      磁盘媒体数: diskAssets.length,
      引用页面数: referencedPages.size,
      磁盘页面数: diskPages.length,
      人声条目数: voiceItems.length,
    },
  };
}

const NON_ACTIVE_PROJECT_DIR_RE = /(?:模板|试剪|测试|备份|废弃|废稿|旧版|归档|\.bak$)/u;

/**
 * Studio CLI handler for `质检 OpenFilm工程`.
 * Audits either `--工程` or all active OpenFilm project directories under `交付/OpenFilm工程/`
 * (excluding template/scratch/backup/archived folders).
 */
export function 检查OpenFilm工程(ctx, r = {}) {
  const targets = [];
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
      if (fs.existsSync(path.join(abs, 'film.html'))) targets.push(abs);
    }
  }

  if (!targets.length) {
    return { 状态: 'blocked', 错误: ['未发现可体检的正式 OpenFilm 工程目录。'], 明细: [] };
  }

  const reports = targets.map(dir => {
    const res = auditOpenFilmProjectDir(dir);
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
    错误数: allErrors.length,
    警告数: allWarnings.length,
    错误: allErrors,
    警告: allWarnings,
    明细: reports.map(({ 工程, 状态, 错误, 警告, 统计 }) => ({ 工程, 状态, 错误数: 错误.length, 警告数: 警告.length, 统计 })),
  };
}
