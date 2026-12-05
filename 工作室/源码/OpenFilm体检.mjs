import fs from 'node:fs';
import path from 'node:path';
import { 本地路径 } from './存储.mjs';
import { wavDurationSeconds } from './verify_all_sync.mjs';
import { probeMedia, resolveMediaBinaries } from './后期/环境与锁.mjs';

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

/**
 * Audit a single OpenFilm project directory (`film.html`, `assets/`, `pages/`, `fonts/`).
 * Detects missing references, orphan unlinked assets/pages, voice overlaps, slowdowns, and cache residue.
 */
export function auditOpenFilmProjectDir(projDir, { slowVideoThreshold = 0.80, voiceOverlapToleranceSec = 0.08 } = {}) {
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

  // Check video slowdowns (< 0.80), unmuted video audio streams, and muted shots needing sound coverage
  let videoCount = 0;
  const unmutedVideoItems = [];
  const mutedVideoItems = [];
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
    if (attrs.muted !== 'true') {
      if (rel) {
        const abs = path.resolve(projDir, rel);
        if (fs.existsSync(abs) && fs.statSync(abs).size > 4096) {
          try {
            const bins = resolveMediaBinaries();
            const p = probeMedia(bins.ffprobe, abs, bins.env);
            if (p.hasAudio && p.duration > 0) {
              const clipStart = start ?? 0;
              const clipEnd = end ?? p.duration;
              const effectiveDur = Math.max(0, (clipEnd - clipStart) / effSpd);
              unmutedVideoItems.push({
                id: attrs.id || path.basename(rel),
                start: at,
                end: at + effectiveDur,
              });
            }
          } catch {
            // ignore probe error on invalid video stub
          }
        }
      }
    } else if (attrs['data-silent-ok'] !== 'true' && rel) {
      const vidId = attrs.id || path.basename(rel);
      if (!SILENT_EXEMPT_VIDEO_RE.test(`${vidId} ${rel}`)) {
        let effectiveDur = 0;
        if (start !== null && end !== null && end > start) {
          effectiveDur = (end - start) / effSpd;
        } else {
          const abs = path.resolve(projDir, rel);
          if (fs.existsSync(abs) && fs.statSync(abs).size > 4096) {
            try {
              const bins = resolveMediaBinaries();
              const p = probeMedia(bins.ffprobe, abs, bins.env);
              if (p.duration > 0) {
                effectiveDur = Math.max(0, ((end ?? p.duration) - (start ?? 0)) / effSpd);
              }
            } catch {
              // ignore probe error on invalid video stub
            }
          }
        }
        if (effectiveDur >= 0.8) {
          mutedVideoItems.push({ id: vidId, start: at, end: at + effectiveDur, dur: effectiveDur });
        }
      }
    }
  }

  const voiceItems = [];
  const coverageAudioItems = [];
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
          const bins = resolveMediaBinaries();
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
        start: at,
        end: at + effectiveDur,
      };
      if (isVoiceSec) {
        sameTrackItems.push(item);
        voiceItems.push(item);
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

  // Check muted video shots that lack any non-BGM local native/VO/SFX audio coverage
  for (const v of mutedVideoItems) {
    const minOverlap = Math.min(0.25, v.dur * 0.25);
    const covered = coverageAudioItems.some(a => Math.min(v.end, a.end) - Math.max(v.start, a.start) >= minOverlap);
    if (!covered) {
      warnings.push(
        `静音镜头缺失原声覆盖预警: video/${v.id} [${v.start.toFixed(3)}–${v.end.toFixed(3)}s] 无局部原声/配音/音效覆盖（若有意留白请加 data-silent-ok="true"）`,
      );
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
