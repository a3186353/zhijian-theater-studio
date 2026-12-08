import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { 文件摘要, 读JSON, SHA, 读取项目同步规则 } from '../存储.mjs';

const THREE_VENDOR_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'vendor');
import { findStaticNotoBoldFont, probeMedia, resolveMediaBinaries, resolveTargetDir, runExec, snapToFrame } from './环境与锁.mjs';
import {
  deriveHudUiSfx,
  ensureDefaultUiSfxWav,
  renderAiNoticePage,
  renderCreditsSlotPage,
  renderLiveHudPage,
  renderLocBadgePage,
  renderParallax25dPage,
  renderSysBarPage,
} from './HUD模板.mjs';
import {
  buildComplianceAssContent,
  collectMandatoryChineseSubtitleCues,
  formatAssTime,
  loadProjectCreditsDefaults,
  normalizeSubtitleMatchText,
  resolveComplianceConfig,
  subtitleMatchesMandatoryCue,
} from './合规固化2026.mjs';
import { auditOpenFilmProjectDir } from '../OpenFilm体检.mjs';
import {
  mergeShotGrade,
  normalizeImpactSpec,
  normalizeTransitionSpec,
  sanitizeSubtitlesForProHygiene,
} from './剪辑精修.mjs';

function resolveVoiceSection(trackName) {
  const t = String(trackName || '').toLowerCase();
  if (t.includes('system')) return 'track_vo_system';
  if (t.includes('cosmic')) return 'track_vo_cosmic';
  if (t.includes('danmaku')) return 'track_vo_danmaku';
  if (t.includes('bgm')) return 'track_bgm';
  if (t.includes('ambience')) return 'track_ambience';
  if (t.includes('sfx_ui')) return 'track_sfx_ui';
  if (t.includes('sfx')) return 'track_sfx';
  return 'track_vo_main';
}

function copyIfChanged(srcAbs, dstAbs) {
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
  if (fs.existsSync(dstAbs) && 文件摘要(srcAbs).sha256 === 文件摘要(dstAbs).sha256) return;
  fs.copyFileSync(srcAbs, dstAbs);
}

function cleanUnusedFiles(dir, keepRelSet, rootDir) {
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      cleanUnusedFiles(abs, keepRelSet, rootDir);
      if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
    } else {
      const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
      if (!keepRelSet.has(rel)) fs.rmSync(abs, { force: true });
    }
  }
}

function formatVttTime(sec) {
  const totalMs = Math.max(0, Math.round(Number(sec || 0) * 1000));
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function formatSmpte(sec, fps) {
  const totalFrames = Math.max(0, Math.round(Number(sec || 0) * fps));
  const f = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
}

export function escapeFfmpegFilterPath(p) {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\\\:')
    .replace(/'/g, "\\\\\\'")
    .replace(/([,;\[\]])/g, '\\$1');
}

export function computeTimelineMediaDigest(projDir, timeline, ctxDir = null) {
  const refs = [];
  const pushRef = (src, baseDir = projDir) => {
    if (!src || typeof src !== 'string') return;
    const clean = src.split('#')[0].split('?')[0].trim();
    if (!clean || /^(?:https?:|data:)/iu.test(clean)) return;
    const abs = path.resolve(baseDir, clean);
    try {
      const st = fs.statSync(abs);
      refs.push(`${clean}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      refs.push(`${clean}:missing`);
    }
  };
  pushRef(timeline?.postGrade?.lut);
  for (const sh of timeline?.shots || []) {
    pushRef(sh?.video?.src);
    pushRef(sh?.voice?.src);
    pushRef(sh?.parallax?.bgSrc);
    pushRef(sh?.parallax?.fgSrc);
    pushRef(sh?.grade?.lut);
  }
  for (const items of Object.values(timeline?.audioTracks || {})) {
    for (const it of items || []) pushRef(it?.src);
  }
  for (const ov of timeline?.overlays || []) {
    pushRef(ov?.sourcePage);
    if (ov?.type === 'legacy_reference' && typeof ov?.sourcePage === 'string') {
      const srcPageAbs = path.resolve(projDir, ov.sourcePage.split('#')[0].split('?')[0].trim());
      if (fs.existsSync(srcPageAbs) && fs.statSync(srcPageAbs).isFile()) {
        try {
          const pageHtml = fs.readFileSync(srcPageAbs, 'utf8');
          const subRefRe = /(?:src|href|url)\s*\(\s*["']?([^"')#?]+)["']?\s*\)|(?:src|href)\s*=\s*["']([^"'#?]+)["']/giu;
          for (const rm of pageHtml.matchAll(subRefRe)) {
            const rawRef = (rm[1] ?? rm[2] ?? '').split('#')[0].split('?')[0].trim();
            if (!rawRef || /^(?:https?:|data:|javascript:|mailto:|#)/i.test(rawRef)) continue;
            pushRef(rawRef, path.dirname(srcPageAbs));
          }
        } catch {}
      }
    }
    pushRef(ov?.openSfx);
    pushRef(ov?.dingSfx);
    pushRef(ov?.sfx);
    for (const w of ov?.windows || []) {
      pushRef(w?.openSfx);
      for (const c of w?.comments || []) pushRef(c?.dingSfx);
    }
    for (const c of ov?.cues || []) {
      pushRef(c?.src);
      pushRef(c?.sfx);
      pushRef(c?.bgSrc);
      pushRef(c?.fgSrc);
    }
  }
  for (const helperRel of ['./HUD模板.mjs', './合规固化2026.mjs']) {
    const helperAbs = fileURLToPath(new URL(helperRel, import.meta.url));
    if (fs.existsSync(helperAbs)) {
      pushRef(path.basename(helperAbs), path.dirname(helperAbs));
    }
  }
  const fontsDir = path.join(projDir, 'fonts');
  if (fs.existsSync(fontsDir)) {
    for (const ent of fs.readdirSync(fontsDir, { withFileTypes: true })) {
      if (ent.isFile() && /\.(?:ttf|otf|ttc|woff2?)$/iu.test(ent.name)) {
        pushRef(`fonts/${ent.name}`, projDir);
      }
    }
  }
  const autoUiSfxNames = ['sfx_hud_open.wav', 'sfx_data_chime_48k.wav', 'sfx_sys_chime.wav', 'sfx_sys_warn.wav', 'sfx_danmaku_ding.wav'];
  for (const sfxName of autoUiSfxNames) {
    if (fs.existsSync(path.join(projDir, 'raw', sfxName))) pushRef(`raw/${sfxName}`, projDir);
  }
  if (ctxDir) {
    const syncRuleAbs = path.join(ctxDir, '配置', '同步规则.json');
    if (fs.existsSync(syncRuleAbs)) pushRef('配置/同步规则.json', ctxDir);
    for (const sfxName of autoUiSfxNames) {
      if (fs.existsSync(path.join(ctxDir, '素材', '音效', sfxName))) {
        pushRef(`素材/音效/${sfxName}`, ctxDir);
      }
    }
  }
  return SHA(refs.sort().join('|'));
}

export function buildAssContent(title, subs, styleCfg = {}, { width = 1920, height = 1080 } = {}) {
  const playW = Number.isFinite(Number(width)) && Number(width) > 0 ? Math.round(Number(width)) : 1920;
  const playH = Number.isFinite(Number(height)) && Number(height) > 0 ? Math.round(Number(height)) : 1080;
  const isVertical = playH > playW;
  const defMainSize = isVertical ? Math.round(playW * 0.054) : 72;
  const defInnerSize = isVertical ? Math.round(playW * 0.051) : 69;
  const defMarginL = isVertical ? Math.round(playW * 0.065) : 72;
  const defMarginR = isVertical ? Math.round(playW * 0.13) : 72;
  const defMarginV = isVertical ? Math.round(playH * 0.14) : 54;
  const mainSize = Number(styleCfg.mainFontSize ?? defMainSize);
  const innerSize = Number(styleCfg.innerFontSize ?? defInnerSize);
  const spacing = Number(styleCfg.spacing ?? 3);
  const mainOutline = Number(styleCfg.mainOutline ?? 5.7);
  const innerOutline = Number(styleCfg.innerOutline ?? 5.4);
  const mainShadow = Number(styleCfg.mainShadow ?? 2.7);
  const innerShadow = Number(styleCfg.innerShadow ?? 2.4);
  const marginL = Number(styleCfg.marginL ?? defMarginL);
  const marginR = Number(styleCfg.marginR ?? defMarginR);
  const marginV = Number(styleCfg.marginV ?? defMarginV);
  const header = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    `PlayResX: ${playW}`,
    `PlayResY: ${playH}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: MobileMain,Noto Sans SC,${mainSize},&H00FFFFFF,&H000000FF,&H00140B07,&H80000000,-1,0,0,0,100,100,${spacing},0,1,${mainOutline},${mainShadow},2,${marginL},${marginR},${marginV},1`,
    `Style: MobileInner,Noto Sans SC,${innerSize},&H00FFE6B8,&H000000FF,&H00140B07,&H80000000,-1,0,0,0,100,100,${spacing},0,1,${innerOutline},${innerShadow},2,${marginL},${marginR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const lines = subs.map(s => {
    const style = s.style === 'inner' ? 'MobileInner' : 'MobileMain';
    const cueActor = String(s.cueId ?? s.forId ?? s.eventId ?? '').replace(/[,\r\n]/gu, '').trim();
    let text = String(s.text || '').replace(/\r?\n/g, '\\N');
    if (s.rawAss !== true) {
      text = text.replace(/\{/g, '｛').replace(/\}/g, '｝');
    }
    return `Dialogue: 0,${formatAssTime(s.start)},${formatAssTime(s.end)},${style},${cueActor},0,0,0,,${text}`;
  });
  return [...header, ...lines].join('\n') + '\n';
}

function buildVttContent(subs) {
  const blocks = subs.map((s, idx) => `${idx + 1}\n${formatVttTime(s.start)} --> ${formatVttTime(s.end)}\n${s.text}`);
  return 'WEBVTT\n\n' + blocks.join('\n\n') + '\n';
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildFcp7Xml({ title, fps, width, height, totalFrames, solvedShots, audioClips, defects }) {
  const rateBlock = `<rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>`;
  const vNodes = [];
  solvedShots.forEach((s, idx) => {
    const rawStartF = Math.round(s.at * fps);
    const rawEndF = Math.round((s.at + s.duration) * fps);
    const nextShot = solvedShots[idx + 1];
    const inOverlapF = s.transitionIn?.overlapFrames || 0;
    const outOverlapF = nextShot?.transitionIn?.overlapFrames || 0;
    const inCutF = inOverlapF > 0 ? Math.floor(inOverlapF / 2) : 0;
    const outCutF = outOverlapF > 0 ? Math.ceil(outOverlapF / 2) : 0;
    const recStartF = rawStartF + inCutF;
    const recEndF = Math.max(recStartF + 1, rawEndF - outCutF);
    const inF = Math.round(s.clipIn * fps) + inCutF;
    const outF = Math.max(inF + 1, Math.round(s.clipOut * fps) - outCutF);
    const fileUrl = pathToFileURL(s.absVideoPath).href;
    const marker = s.mode === 'defect'
      ? `<marker><comment>${escapeXml(`[DEFECT] ${s.defectReason}`)}</comment><name>${escapeXml(s.id)}</name><in>${recStartF}</in><out>${recEndF}</out></marker>`
      : '';
    if (inOverlapF > 0) {
      const trStartF = rawStartF;
      const trEndF = rawStartF + inOverlapF;
      vNodes.push([
        `          <transitionitem>`,
        `            ${rateBlock}`,
        `            <start>${trStartF}</start>`,
        `            <end>${trEndF}</end>`,
        `            <alignment>center</alignment>`,
        `            <effect><name>Cross Dissolve</name><effectid>Cross Dissolve</effectid><effecttype>transition</effecttype><mediatype>video</mediatype></effect>`,
        `          </transitionitem>`,
      ].join('\n'));
    }
    vNodes.push([
      `          <clipitem id="vclip-${idx + 1}">`,
      `            <name>${escapeXml(s.id)}</name>`,
      `            <duration>${Math.max(1, recEndF - recStartF)}</duration>`,
      `            ${rateBlock}`,
      `            <start>${recStartF}</start>`,
      `            <end>${recEndF}</end>`,
      `            <in>${inF}</in>`,
      `            <out>${outF}</out>`,
      `            <file id="vfile-${idx + 1}">`,
      `              <name>${escapeXml(path.basename(s.absVideoPath))}</name>`,
      `              <pathurl>${escapeXml(fileUrl)}</pathurl>`,
      `              ${rateBlock}`,
      `              <media><video><samplecharacteristics><width>${width}</width><height>${height}</height></samplecharacteristics></video></media>`,
      `            </file>`,
      marker ? `            ${marker}` : '',
      `          </clipitem>`,
    ].filter(Boolean).join('\n'));
  });
  const vItems = vNodes.join('\n');

  const trackGroups = [
    { name: 'A1_MainVoice', filter: c => c.section === 'track_vo_main' },
    { name: 'A2_System_Danmaku', filter: c => c.section === 'track_vo_system' || c.section === 'track_vo_cosmic' || c.section === 'track_vo_danmaku' },
    { name: 'A3_SFX_UI', filter: c => c.section === 'track_sfx_ui' || c.section === 'track_sfx' },
    { name: 'A4_BGM_Ambience', filter: c => c.section === 'track_bgm' || c.section === 'track_ambience' },
  ];

  const aTracks = trackGroups.map((grp, gIdx) => {
    const items = audioClips.filter(grp.filter).map((c, cIdx) => {
      const startF = Math.round(c.at * fps);
      const durF = Math.max(1, Math.round(c.duration * fps));
      const inF = Math.round((c.in || 0) * fps);
      const outF = inF + durF;
      const fileUrl = pathToFileURL(c.absPath).href;
      return [
        `          <clipitem id="aclip-${gIdx + 1}-${cIdx + 1}">`,
        `            <name>${escapeXml(c.id)}</name>`,
        `            <duration>${durF}</duration>`,
        `            ${rateBlock}`,
        `            <start>${startF}</start>`,
        `            <end>${startF + durF}</end>`,
        `            <in>${inF}</in>`,
        `            <out>${outF}</out>`,
        `            <file id="afile-${gIdx + 1}-${cIdx + 1}">`,
        `              <name>${escapeXml(path.basename(c.absPath))}</name>`,
        `              <pathurl>${escapeXml(fileUrl)}</pathurl>`,
        `              <media><audio><samplecharacteristics><depth>24</depth><samplerate>48000</samplerate></samplecharacteristics></audio></media>`,
        `            </file>`,
        `          </clipitem>`,
      ].join('\n');
    }).join('\n');
    return `        <track>\n${items}\n        </track>`;
  }).join('\n');

  const seqMarkers = defects.map(d => {
    const f = Math.round(d.at * fps);
    return `      <marker><comment>${escapeXml(d.defectReason)}</comment><name>${escapeXml(`DEFECT: ${d.id}`)}</name><in>${f}</in><out>${f + Math.round(d.duration * fps)}</out></marker>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="seq-main">
    <name>${escapeXml(title)}</name>
    <duration>${totalFrames}</duration>
    ${rateBlock}
    <timecode>${rateBlock}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
    <media>
      <video>
        <format><samplecharacteristics>${rateBlock}<width>${width}</width><height>${height}</height><pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>
        <track>
${vItems}
        </track>
      </video>
      <audio>
${aTracks}
      </audio>
    </media>
${seqMarkers}
  </sequence>
</xmeml>
`;
}

function buildEdlContent(title, fps, solvedShots) {
  const lines = [`TITLE: ${title}`, 'FCM: NON-DROP FRAME', ''];
  solvedShots.forEach((s, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    const reel = s.mode === 'defect' ? 'DEFECT  ' : 'AX      ';
    const nextShot = solvedShots[idx + 1];
    const inOvF = s.transitionIn?.overlapFrames || 0;
    const outOvF = nextShot?.transitionIn?.overlapFrames || 0;
    const inCutSec = inOvF > 0 ? Math.floor(inOvF / 2) / fps : 0;
    const outCutSec = outOvF > 0 ? Math.ceil(outOvF / 2) / fps : 0;
    const effSrcIn = s.clipIn + inCutSec;
    const effSrcOut = Math.max(effSrcIn + 1 / fps, s.clipOut - outCutSec);
    const effRecIn = s.at + inCutSec;
    const effRecOut = Math.max(effRecIn + 1 / fps, s.at + s.duration - outCutSec);
    const srcIn = formatSmpte(effSrcIn, fps);
    const srcOut = formatSmpte(effSrcOut, fps);
    const recIn = formatSmpte(effRecIn, fps);
    const recOut = formatSmpte(effRecOut, fps);
    const transCol = inOvF > 0 ? `D    ${String(inOvF).padStart(3, '0')}` : 'C        ';
    lines.push(`${num}  ${reel} V     ${transCol} ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${s.id}${s.mode === 'defect' ? ` [DEFECT: ${s.defectReason}]` : ''}`);
  });
  return lines.join('\n') + '\n';
}

async function generateDefectPlaceholder({ projDir, shot, fps, width, height, bins, hasFont }) {
  const outRel = `assets/defect_${shot.id}.mp4`;
  const outAbs = path.join(projDir, outRel);
  const txtAbs = path.join(projDir, '.pipeline-cache', `defect_label_${shot.id}.txt`);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.mkdirSync(path.dirname(txtAbs), { recursive: true });

  const label = [
    `[DEFECT PLACEHOLDER] ${shot.id}`,
    `Timeline: ${shot.at.toFixed(2)}s - ${(shot.at + shot.duration).toFixed(2)}s (${shot.duration.toFixed(2)}s)`,
    `Reason: ${shot.defectReason || 'Manual fix / redraw needed'}`,
  ].join('\n');
  fs.writeFileSync(txtAbs, label, 'utf8');

  const txtRel = escapeFfmpegFilterPath(path.relative(projDir, txtAbs));
  const fontOpt = hasFont ? 'fontfile=fonts/NotoSansSC-Bold.ttf:' : '';
  const vf = `drawtext=${fontOpt}textfile=${txtRel}:fontcolor=white:fontsize=38:line_spacing=16:x=(w-text_w)/2:y=(h-text_h)/2:box=1:boxcolor=0x000000AA:boxborderw=24`;

  const durationFrames = Number.isInteger(shot.durationFrames) && shot.durationFrames > 0
    ? shot.durationFrames
    : Math.max(1, Math.round(shot.duration * fps));
  await runExec(bins.ffmpeg, [
    '-y', '-hide_banner',
    '-f', 'lavfi', '-i', `color=c=#141a26:s=${width}x${height}:r=${fps}:d=${shot.duration.toFixed(6)}`,
    '-frames:v', String(durationFrames),
    '-vf', vf,
    '-c:v', 'libx264', '-profile:v', 'high', '-crf', '18', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-an',
    outAbs,
  ], { cwd: projDir, env: bins.env });

  return { outRel, outAbs };
}

async function generateBlackCanvasBase({ projDir, shot, fps, width, height, bins }) {
  const outRel = `assets/parallax_base_${shot.id}.mp4`;
  const outAbs = path.join(projDir, outRel);
  const durationFrames = Number.isInteger(shot.durationFrames) && shot.durationFrames > 0
    ? shot.durationFrames
    : Math.max(1, Math.round(shot.duration * fps));
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  await runExec(bins.ffmpeg, [
    '-y', '-hide_banner',
    '-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}:d=${shot.duration.toFixed(6)}`,
    '-frames:v', String(durationFrames),
    '-c:v', 'libx264', '-profile:v', 'high', '-crf', '20', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-an',
    outAbs,
  ], { cwd: projDir, env: bins.env });
  return { outRel, outAbs };
}

/**
 * Compile `timeline.json` into `film.html`, parameterized HUD pages, `.ass`/`.vtt` subtitles, and defect handoff pack.
 */
export async function 编译时间线(ctx, req = {}) {
  const bins = resolveMediaBinaries(req._bins);
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'));
  const timelinePath = path.join(projDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);

  const timeline = 读JSON(timelinePath);
  const fps = Number(timeline.fps || 24);
  const width = Number(timeline.width || 1920);
  const height = Number(timeline.height || 1080);
  const manifestPath = path.join(projDir, '.pipeline-cache', 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? 读JSON(manifestPath) : { resolvedRefs: { videos: {}, audios: {} } };
  const resolvedVideos = manifest.resolvedRefs?.videos || {};
  const resolvedAudios = manifest.resolvedRefs?.audios || {};

  // Ensure static bold font is synced into project fonts/
  const fontSrc = findStaticNotoBoldFont(null, ctx.dir);
  const fontDst = path.join(projDir, 'fonts', 'NotoSansSC-Bold.ttf');
  let hasFont = fs.existsSync(fontDst) && fs.statSync(fontDst).size > 0;
  if (fontSrc) {
    copyIfChanged(fontSrc, fontDst);
    hasFont = true;
  }

  const keepAssetRels = new Set();
  const keepPageRels = new Set();
  const solvedShots = [];
  const audioEvents = [];
  const autoSubs = [];
  const parallaxCues = [];

  let cursorFrame = 0;
  let unshiftedCursorFrame = 0;
  let totalTransitionOverlapFrames = 0;
  let firstTransitionUnshiftedAt = Infinity;
  const compileWarnings = [];

  for (const shot of timeline.shots || []) {
    const vRef = resolvedVideos[shot.id];
    const vEntryAbs = vRef?.outputRel ? path.join(projDir, vRef.outputRel) : null;
    const rawVideoAbs = shot.video?.src ? path.resolve(projDir, shot.video.src) : null;
    const useVideoAbs = (vEntryAbs && fs.existsSync(vEntryAbs)) ? vEntryAbs : rawVideoAbs;
    const usedNormVideo = Boolean(vEntryAbs && useVideoAbs === vEntryAbs);

    const aKey = shot.voice?.id || `${shot.id}_voice`;
    const aRef = resolvedAudios[aKey];
    const aEntryAbs = aRef?.outputRel ? path.join(projDir, aRef.outputRel) : null;
    const rawAudioAbs = shot.voice?.src ? path.resolve(projDir, shot.voice.src) : null;
    const useAudioAbs = (aEntryAbs && fs.existsSync(aEntryAbs)) ? aEntryAbs : rawAudioAbs;
    const audioExists = Boolean(useAudioAbs && fs.existsSync(useAudioAbs));
    const usedNormAudio = Boolean(aEntryAbs && useAudioAbs === aEntryAbs);

    let voiceDur = 0;
    let voiceIn = 0;
    let voiceOut = 0;
    let voiceSpeed = 1;
    const voiceSourceSpeed = Number(shot.voice?.speed ?? 1) || 1;
    if (audioExists) {
      if (usedNormAudio) {
        voiceDur = aRef?.duration ?? probeMedia(bins.ffprobe, useAudioAbs, bins.env).duration;
        voiceIn = 0;
        voiceOut = voiceDur;
      } else {
        const rawProbeDur = probeMedia(bins.ffprobe, useAudioAbs, bins.env).duration;
        voiceIn = Math.max(0, Number(shot.voice?.in ?? 0));
        voiceOut = shot.voice?.out !== undefined
          ? Math.min(rawProbeDur, Number(shot.voice.out))
          : rawProbeDur;
        voiceSpeed = voiceSourceSpeed;
        voiceDur = Math.max(0, (voiceOut - voiceIn) / voiceSpeed);
      }
    }

    const padPre = Number(shot.padPre || 0);
    const padPost = Number(shot.padPost || 0);
    const rawIn = Number(shot.video?.in ?? 0);
    const sourceOffset = usedNormVideo ? Number(vRef?.sourceOffset || 0) : 0;
    const timeScale = usedNormVideo ? Number(vRef?.timeScale || 1) : 1;

    let vProbeDur = 0;
    let videoAvailDur = 0;
    let videoExists = Boolean(useVideoAbs && fs.existsSync(useVideoAbs));
    if (videoExists) {
      vProbeDur = (usedNormVideo ? vRef?.duration : null) ?? probeMedia(bins.ffprobe, useVideoAbs, bins.env).duration;
      const adjIn = Math.max(0, (rawIn - sourceOffset) * timeScale);
      const rawOut = shot.video?.out !== undefined
        ? Math.min(vProbeDur, (Number(shot.video.out) - sourceOffset) * timeScale)
        : vProbeDur;
      videoAvailDur = Math.max(0, rawOut - adjIn);
    }

    const hasExplicitDur = Number(shot.duration || 0) > 0;
    let rawTargetDur = Number(shot.duration || 0);
    if (!hasExplicitDur) {
      rawTargetDur = audioExists ? (voiceDur + padPre + padPost) : (videoAvailDur / (Number(shot.video?.speed || 1) || 1));
    }
    const roundedFrames = Math.max(1, Math.round(rawTargetDur * fps));
    const durationFrames = (
      !hasExplicitDur
      && !audioExists
      && videoExists
      && shot.video?.speed === undefined
      && (roundedFrames / fps) > videoAvailDur + 1e-4
    )
      ? Math.max(1, Math.floor(rawTargetDur * fps + 1e-6))
      : roundedFrames;
    const prevSolved = solvedShots.length > 0 ? solvedShots[solvedShots.length - 1] : null;
    const rawTransition = prevSolved ? normalizeTransitionSpec(shot.transitionIn) : null;
    let transitionIn = null;
    let overlapFrames = 0;
    if (rawTransition && prevSolved) {
      const wantOverlap = Math.round(rawTransition.durationSec * fps);
      const maxOverlap = Math.min(Math.floor(prevSolved.durationFrames / 2), Math.floor(durationFrames / 2));
      overlapFrames = Math.min(wantOverlap, maxOverlap);
      if (overlapFrames >= 1) {
        transitionIn = {
          rawType: rawTransition.rawType,
          xfadeType: rawTransition.xfadeType,
          durationSec: Number((overlapFrames / fps).toFixed(6)),
          overlapFrames,
        };
      }
    }
    const startFrame = Math.max(0, cursorFrame - overlapFrames);
    const endFrame = startFrame + durationFrames;
    const unshiftedStartFrame = unshiftedCursorFrame;
    const unshiftedEndFrame = unshiftedStartFrame + durationFrames;
    const cumShiftFrames = Math.max(0, unshiftedStartFrame - startFrame);
    if (overlapFrames > 0) {
      totalTransitionOverlapFrames += overlapFrames;
      firstTransitionUnshiftedAt = Math.min(firstTransitionUnshiftedAt, Number((unshiftedStartFrame / fps).toFixed(6)));
    }
    const at = Number((startFrame / fps).toFixed(6));
    const duration = Number((durationFrames / fps).toFixed(6));
    const endAt = Number((endFrame / fps).toFixed(6));

    let mode = shot.mode || 'direct';
    let defectReason = shot.defectReason || '';
    const manualDefect = mode === 'defect' || ['defect', 'redraw', 'manual_fix'].includes(shot.status);

    let speed = Number(shot.video?.speed ?? 1) || 1;
    if (manualDefect) {
      mode = 'defect';
      defectReason = defectReason || `人工标记状态 (${shot.status || 'defect'})`;
    } else if (mode === 'parallax') {
      if (!shot.parallax?.bgSrc) {
        mode = 'defect';
        defectReason = '2.5D 补救模式缺少 parallax.bgSrc 静态底图';
      }
    } else if (!videoExists || videoAvailDur <= 0) {
      mode = 'defect';
      defectReason = defectReason || `缺失有效底片 (${shot.video?.src || '未指定'})`;
    } else {
      const neededSpeed = videoAvailDur / duration;
      if (shot.video?.speed === undefined && neededSpeed < 1.0) {
        speed = Number(neededSpeed.toFixed(4));
      }
      if (speed < 0.80) {
        mode = 'defect';
        defectReason = defectReason || `底片(${videoAvailDur.toFixed(2)}s)过短，需慢放 speed=${speed.toFixed(3)} < 0.80`;
      }
    }

    let assetRel = '';
    let absVideoPath = '';
    let clipIn = 0;
    let clipOut = duration;

    if (mode === 'defect') {
      const placeholder = await generateDefectPlaceholder({
        projDir,
        shot: { id: shot.id, at, duration, durationFrames, defectReason },
        fps,
        width,
        height,
        bins,
        hasFont,
      });
      assetRel = placeholder.outRel;
      absVideoPath = placeholder.outAbs;
      keepAssetRels.add(assetRel);
    } else if (mode === 'parallax') {
      const baseVid = await generateBlackCanvasBase({
        projDir,
        shot: { id: shot.id, duration, durationFrames },
        fps,
        width,
        height,
        bins,
      });
      assetRel = baseVid.outRel;
      absVideoPath = baseVid.outAbs;
      keepAssetRels.add(assetRel);

      const bgAbs = path.resolve(projDir, shot.parallax.bgSrc);
      if (!fs.existsSync(bgAbs)) throw new Error(`找不到 parallax 底图: ${bgAbs}`);
      const bgRel = `assets/px_${shot.id}_bg${path.extname(bgAbs)}`;
      copyIfChanged(bgAbs, path.join(projDir, bgRel));
      keepAssetRels.add(bgRel);

      let fgRel = null;
      if (shot.parallax.fgSrc) {
        const fgAbs = path.resolve(projDir, shot.parallax.fgSrc);
        if (fs.existsSync(fgAbs)) {
          fgRel = `assets/px_${shot.id}_fg${path.extname(fgAbs)}`;
          copyIfChanged(fgAbs, path.join(projDir, fgRel));
          keepAssetRels.add(fgRel);
        }
      }
      parallaxCues.push({
        start: at,
        end: endAt,
        bgSrc: `../${bgRel}`,
        fgSrc: fgRel ? `../${fgRel}` : null,
        scaleFrom: shot.parallax.scaleFrom ?? 1.0,
        scaleTo: shot.parallax.scaleTo ?? 1.08,
        panX: shot.parallax.panX ?? 0,
        panY: shot.parallax.panY ?? 0,
        particles: shot.parallax.particles !== false,
      });
    } else {
      assetRel = `assets/clip_${shot.id}.mp4`;
      absVideoPath = path.join(projDir, assetRel);
      copyIfChanged(useVideoAbs, absVideoPath);
      keepAssetRels.add(assetRel);
      const rawClipIn = Math.max(0, (rawIn - sourceOffset) * timeScale);
      clipIn = snapToFrame(rawClipIn, fps);
      if (Math.abs(speed - 1) <= 0.001) {
        clipOut = snapToFrame(clipIn + duration, fps);
        if (vProbeDur > 0 && clipOut > vProbeDur + 1e-4) {
          clipIn = Math.max(0, Number((Math.floor(rawClipIn * fps + 1e-6) / fps).toFixed(6)));
          clipOut = Math.min(Number(vProbeDur.toFixed(6)), snapToFrame(clipIn + duration, fps));
        }
      } else {
        clipOut = Number((clipIn + duration * speed).toFixed(6));
        if (vProbeDur > 0 && clipOut > vProbeDur + 1e-4) {
          clipIn = Math.max(0, Number((Math.floor(rawClipIn * fps + 1e-6) / fps).toFixed(6)));
          clipOut = Math.min(Number(vProbeDur.toFixed(6)), Number((clipIn + duration * speed).toFixed(6)));
        }
      }
    }

    const normalizeRelWin = (rw) => {
      if (!rw) return null;
      const ws = Array.isArray(rw) ? Number(rw[0]) : Number(rw.start);
      const we = Array.isArray(rw) ? Number(rw[1]) : Number(rw.end);
      if (!Number.isFinite(ws) || !Number.isFinite(we) || we <= ws) return null;
      const cs = Math.max(0, Number(ws.toFixed(6)));
      const ce = Math.min(duration, Number(we.toFixed(6)));
      return ce > cs ? { start: cs, end: ce } : null;
    };
    const shotReplaceWindows = [];
    for (const rw of (Array.isArray(shot.video?.replaceWindows) ? shot.video.replaceWindows : [])) {
      const nw = normalizeRelWin(rw);
      if (nw) shotReplaceWindows.push(nw);
    }
    if (shot.voice?.replaceWindow) {
      const nw = normalizeRelWin(shot.voice.replaceWindow);
      if (nw) shotReplaceWindows.push(nw);
    }

    const mergedGrade = mode === 'direct' ? mergeShotGrade(timeline.postGrade, shot.grade) : null;
    const normImpact = mode === 'direct' ? normalizeImpactSpec(shot.impact, { fps, durationFrames }) : null;
    solvedShots.push({
      id: shot.id,
      mode,
      status: mode === 'defect' ? 'defect' : 'ok',
      defectReason,
      scene: shot.scene ?? shot.sceneId ?? shot.location ?? null,
      silentOk: Boolean(shot.silentOk),
      shortOk: Boolean(shot.shortOk),
      longHoldOk: Boolean(shot.longHoldOk),
      colorJumpOk: Boolean(shot.colorJumpOk),
      transitionOk: Boolean(shot.transitionOk),
      startFrame,
      endFrame,
      durationFrames,
      at,
      duration,
      endAt,
      assetRel,
      absVideoPath,
      rawVideoAbs,
      clipIn,
      clipOut,
      speed: mode === 'defect' || mode === 'parallax' ? 1 : speed,
      muted: mode === 'defect' || mode === 'parallax' ? true : Boolean(shot.video?.muted ?? true),
      ambientOnly: Boolean(shot.video?.ambientOnly || shot.danmakuOverlapOk),
      replaceWindows: shotReplaceWindows,
      volume: Number(shot.video?.volume ?? 1),
      unshiftedAt: Number((unshiftedStartFrame / fps).toFixed(6)),
      unshiftedEndAt: Number((unshiftedEndFrame / fps).toFixed(6)),
      cumShiftSec: Number((cumShiftFrames / fps).toFixed(6)),
      ...(shot.video?.audioLeadSec !== undefined ? { audioLeadSec: Number(shot.video.audioLeadSec) } : {}),
      ...(shot.video?.audioTailSec !== undefined ? { audioTailSec: Number(shot.video.audioTailSec) } : {}),
      ...(shot.video?.audioFadeIn !== undefined ? { audioFadeIn: Number(shot.video.audioFadeIn) } : {}),
      ...(shot.video?.audioFadeOut !== undefined ? { audioFadeOut: Number(shot.video.audioFadeOut) } : {}),
      ...(shot.video?.audioPreset ? { audioPreset: String(shot.video.audioPreset) } : {}),
      ...(shot.video?.audioPan !== undefined ? { audioPan: Number(shot.video.audioPan) } : {}),
      ...(shot.video?.audioAf ? { audioAf: String(shot.video.audioAf) } : {}),
      ...(shot.video?.duckTrigger !== undefined ? { duckTrigger: Boolean(shot.video.duckTrigger) } : {}),
      ...(shot.video?.antiClick !== undefined ? { antiClick: Boolean(shot.video.antiClick) } : {}),
      ...(shot.video?.antiClickMs !== undefined ? { antiClickMs: Number(shot.video.antiClickMs) } : {}),
      ...(mergedGrade ? { grade: mergedGrade } : {}),
      ...(mode === 'direct' && shot.transform ? { transform: shot.transform } : {}),
      ...(normImpact ? { impact: normImpact } : {}),
      ...(shot.fadeIn !== undefined ? { fadeIn: Number(shot.fadeIn) } : {}),
      ...(shot.fadeOut !== undefined ? { fadeOut: Number(shot.fadeOut) } : {}),
      ...(transitionIn ? { transitionIn } : {}),
      voiceRel: null,
      voiceAbs: null,
    });

    if (audioExists) {
      const voiceExt = (!usedNormAudio && useAudioAbs) ? (path.extname(useAudioAbs).toLowerCase() || '.wav') : '.wav';
      const voiceRel = `assets/aud_${shot.id}_vo${voiceExt}`;
      const voiceDst = path.join(projDir, voiceRel);
      copyIfChanged(useAudioAbs, voiceDst);
      keepAssetRels.add(voiceRel);
      solvedShots[solvedShots.length - 1].voiceRel = voiceRel;
      solvedShots[solvedShots.length - 1].voiceAbs = voiceDst;

      const offsetSec = Number(shot.voice?.offsetSec ?? padPre);
      const voiceAt = Math.max(0, Number((at + offsetSec).toFixed(6)));
      const secName = resolveVoiceSection(shot.voice?.track);
      audioEvents.push({
        id: shot.voice?.id || `vo_${shot.id}`,
        section: secName,
        srcRel: voiceRel,
        absPath: voiceDst,
        at: voiceAt,
        in: Number(voiceIn.toFixed(6)),
        out: Number(voiceOut.toFixed(6)),
        duration: voiceDur,
        speed: voiceSpeed,
        sourceSpeed: voiceSourceSpeed,
        volume: Number(shot.voice?.volume ?? 1),
        ...(shot.voice?.fadeIn !== undefined ? { fadeIn: Number(shot.voice.fadeIn) } : {}),
        ...(shot.voice?.fadeOut !== undefined ? { fadeOut: Number(shot.voice.fadeOut) } : {}),
        ...(shot.voice?.preset ? { preset: String(shot.voice.preset) } : {}),
        ...(shot.voice?.pan !== undefined ? { pan: Number(shot.voice.pan) } : {}),
        ...(shot.voice?.af ? { af: String(shot.voice.af) } : {}),
        ...(shot.voice?.duckTrigger !== undefined ? { duckTrigger: Boolean(shot.voice.duckTrigger) } : {}),
        ...(shot.voice?.antiClick !== undefined ? { antiClick: Boolean(shot.voice.antiClick) } : {}),
        ...(shot.voice?.antiClickMs !== undefined ? { antiClickMs: Number(shot.voice.antiClickMs) } : {}),
      });

      if (shot.voice?.text || shot.voice?.zhText || shot.voice?.zhSubtitle) {
        autoSubs.push({
          start: voiceAt,
          end: Number((voiceAt + voiceDur).toFixed(6)),
          text: String(shot.voice.zhText ?? shot.voice.zhSubtitle ?? shot.voice.text),
          style: /内心|OS/i.test(shot.voice.style || '') ? 'inner' : 'main',
        });
      }
    }

    cursorFrame = endFrame;
    unshiftedCursorFrame = unshiftedEndFrame;
  }

  const totalFrames = Math.max(1, cursorFrame);
  const totalDuration = Number((cursorFrame / fps).toFixed(6));
  const compensateAbsForTr = Boolean(timeline.compensateAbsoluteAtForTransitions);
  let unanchoredPostTransitionCount = 0;
  const shiftAbsoluteTimestamp = (rawSec, itemOptIn = false) => {
    if (!Number.isFinite(rawSec) || totalTransitionOverlapFrames <= 0) return rawSec;
    if (!compensateAbsForTr && !itemOptIn) {
      if (rawSec >= firstTransitionUnshiftedAt - 1e-4) unanchoredPostTransitionCount++;
      return rawSec;
    }
    let matchedShift = 0;
    for (const s of solvedShots) {
      if (rawSec >= (s.unshiftedAt ?? s.at) - 1e-6) {
        matchedShift = Number(s.cumShiftSec || 0);
      } else {
        break;
      }
    }
    return Math.max(0, Number((rawSec - matchedShift).toFixed(6)));
  };

  const shotById = new Map(solvedShots.map(s => [s.id, s]));
  const toFiniteOpt = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
  const lookupAnchorShot = (id, label) => {
    const found = shotById.get(id);
    if (!found) throw new Error(`${label} 引用了不存在的锚点镜头: ${id}`);
    return found;
  };

  // Extra audio tracks (danmakuVoices, sfx, ambience, bgm, vo_extra) with optional anchorShotId + offsetSec
  const bucketToSection = {
    vo_extra: 'track_vo_main',
    voice: 'track_vo_main',
    track_vo_main: 'track_vo_main',
    vo_cosmic: 'track_vo_cosmic',
    track_vo_cosmic: 'track_vo_cosmic',
    danmakuVoices: 'track_vo_danmaku',
    track_vo_danmaku: 'track_vo_danmaku',
    track_vo_dm: 'track_vo_danmaku',
    sfx: 'track_sfx',
    track_sfx: 'track_sfx',
    ambience: 'track_ambience',
    track_amb: 'track_ambience',
    track_ambience: 'track_ambience',
    bgm: 'track_bgm',
    track_bgm: 'track_bgm',
  };
  for (const [bucket, items] of Object.entries(timeline.audioTracks || {})) {
    for (const item of items || []) {
      if (!item?.src) continue;
      const aRef = resolvedAudios[item.id || `${bucket}_${item.src}`];
      const aEntryAbs = aRef?.outputRel ? path.join(projDir, aRef.outputRel) : null;
      const rawAbs = path.resolve(projDir, item.src);
      const useAbs = (aEntryAbs && fs.existsSync(aEntryAbs)) ? aEntryAbs : rawAbs;
      if (!fs.existsSync(useAbs)) continue;

      const usedNorm = Boolean(aEntryAbs && useAbs === aEntryAbs);
      const sourceSpeed = Number(item.speed ?? 1) || 1;
      let aIn = 0;
      let aOut = 0;
      let effDur = 0;
      let aSpeed = 1;
      if (usedNorm) {
        effDur = aRef?.duration ?? probeMedia(bins.ffprobe, useAbs, bins.env).duration;
        aOut = effDur;
      } else {
        const rawDur = probeMedia(bins.ffprobe, useAbs, bins.env).duration;
        aIn = Math.max(0, Number(item.in ?? 0));
        aOut = item.out !== undefined ? Math.min(rawDur, Number(item.out)) : rawDur;
        aSpeed = sourceSpeed;
        effDur = Math.max(0, (aOut - aIn) / aSpeed);
      }
      const safeId = (item.id || path.basename(item.src, path.extname(item.src))).replace(/[^a-zA-Z0-9_-]/g, '_');
      const itemLabel = `外挂音频 ${item.id || safeId}`;
      const explicitAnchor = item.anchorShotId ?? null;
      const rawAbsAt = toFiniteOpt(item.at ?? item.startSec ?? item.start);
      const anchorId = explicitAnchor || (!Number.isFinite(rawAbsAt) ? (item.shotId ?? null) : null);
      const absAt = !anchorId && Number.isFinite(rawAbsAt)
        ? shiftAbsoluteTimestamp(rawAbsAt, Boolean(item.compensateTransitionShift))
        : rawAbsAt;
      let resolvedAt = Number.isFinite(absAt) ? absAt : 0;
      if (anchorId) {
        const anchorShot = lookupAnchorShot(anchorId, itemLabel);
        const offsetSec = Number(item.offsetSec ?? item.offsetAt ?? 0);
        resolvedAt = Math.max(0, Number((anchorShot.at + offsetSec).toFixed(6)));
      }
      const clampFlag = Boolean(item.clampToShotEnd || item.clipToShotEnd || item.followShotEnd);
      const endAnchorId = item.endAnchorShotId ?? item.endShot ?? (clampFlag ? anchorId : null);
      if (endAnchorId) {
        const endShot = lookupAnchorShot(endAnchorId, `${itemLabel} (endAnchor)`);
        const cutAt = endShot.endAt + Number(item.offsetEnd ?? item.offsetOut ?? 0);
        const maxDur = Math.max(0, cutAt - resolvedAt);
        if (effDur > maxDur) {
          effDur = Number(maxDur.toFixed(6));
          aOut = Number((aIn + effDur * aSpeed).toFixed(6));
        }
      }
      if (effDur <= 1e-6) continue;

      const itemExt = (!usedNorm && useAbs) ? (path.extname(useAbs).toLowerCase() || '.wav') : '.wav';
      const rel = `assets/${bucket}_${safeId}${itemExt}`;
      const dst = path.join(projDir, rel);
      copyIfChanged(useAbs, dst);
      keepAssetRels.add(rel);

      const section = item.track ? resolveVoiceSection(item.track) : (bucketToSection[bucket] || 'track_sfx');
      if (item.replaceWindow && anchorId && shotById.has(anchorId)) {
        const targetShot = shotById.get(anchorId);
        const rw = item.replaceWindow;
        const ws = Array.isArray(rw) ? Number(rw[0]) : Number(rw.start ?? (resolvedAt - targetShot.at));
        const we = Array.isArray(rw) ? Number(rw[1]) : Number(rw.end ?? (ws + effDur));
        if (Number.isFinite(ws) && Number.isFinite(we) && we > ws) {
          const cs = Math.max(0, Number(ws.toFixed(6)));
          const ce = Math.min(targetShot.duration, Number(we.toFixed(6)));
          if (ce > cs) {
            targetShot.replaceWindows = targetShot.replaceWindows || [];
            targetShot.replaceWindows.push({ start: cs, end: ce });
          }
        }
      }
      audioEvents.push({
        id: item.id || safeId,
        section,
        srcRel: rel,
        absPath: dst,
        at: resolvedAt,
        in: Number(aIn.toFixed(6)),
        out: Number(aOut.toFixed(6)),
        duration: effDur,
        speed: aSpeed,
        sourceSpeed,
        ...(anchorId ? { anchorShotId: anchorId } : {}),
        volume: Number(item.volume ?? 1),
        ...(item.fadeIn !== undefined ? { fadeIn: Number(item.fadeIn) } : {}),
        ...(item.fadeOut !== undefined ? { fadeOut: Number(item.fadeOut) } : {}),
        ...(item.preset ? { preset: String(item.preset) } : {}),
        ...(item.pan !== undefined ? { pan: Number(item.pan) } : {}),
        ...(item.af ? { af: String(item.af) } : {}),
        ...(item.duckTrigger !== undefined ? { duckTrigger: Boolean(item.duckTrigger) } : {}),
        ...(item.antiClick !== undefined ? { antiClick: Boolean(item.antiClick) } : {}),
        ...(item.antiClickMs !== undefined ? { antiClickMs: Number(item.antiClickMs) } : {}),
      });
    }
  }

  // Resolve shot-relative HUD bindings (`shot.hud` + `anchorShotId`/`offsetSec` + legacy `shotId`/`offsetAt`)
  const resolveCueWindow = (cue, fallbackShotId, overlayType = '', fallbackUsesAnchor = false, ovLabel = 'overlay') => {
    const explicitAnchorStart = cue.anchorShotId ?? (fallbackUsesAnchor ? fallbackShotId : null);
    const explicitAnchorEnd = cue.endAnchorShotId ?? null;
    const startShotId = explicitAnchorStart ?? cue.startShot ?? cue.shotId ?? fallbackShotId;
    const endShotId = explicitAnchorEnd ?? cue.endShot ?? explicitAnchorStart ?? cue.shotId ?? fallbackShotId;
    const startShot = explicitAnchorStart
      ? lookupAnchorShot(explicitAnchorStart, `${ovLabel}`)
      : (startShotId ? shotById.get(startShotId) : null);
    const endShot = explicitAnchorEnd
      ? lookupAnchorShot(explicitAnchorEnd, `${ovLabel} (endAnchor)`)
      : (endShotId ? shotById.get(endShotId) : null);

    const rawStartUnshifted = toFiniteOpt(cue.start);
    const rawStart = (!explicitAnchorStart && Number.isFinite(rawStartUnshifted))
      ? shiftAbsoluteTimestamp(rawStartUnshifted, Boolean(cue.compensateTransitionShift))
      : rawStartUnshifted;
    let start = rawStart;
    if ((explicitAnchorStart || !Number.isFinite(rawStart)) && startShot) {
      const startOff = Number(cue.offsetSec ?? cue.offsetStart ?? cue.offsetIn ?? 0);
      start = Math.max(0, Number((startShot.at + startOff).toFixed(6)));
    }

    const rawEndUnshifted = toFiniteOpt(cue.end);
    const rawEnd = (!explicitAnchorStart && !explicitAnchorEnd && Number.isFinite(rawEndUnshifted))
      ? shiftAbsoluteTimestamp(rawEndUnshifted, Boolean(cue.compensateTransitionShift))
      : rawEndUnshifted;
    const cueDur = toFiniteOpt(cue.duration ?? cue.durationSec);
    const hasOffsetEnd = cue.offsetEnd !== undefined || cue.offsetOut !== undefined;
    const clampToEnd = cue.clampToShotEnd === true
      || cue.followShotEnd === true
      || (overlayType === 'loc_badge' && Boolean(explicitAnchorStart || explicitAnchorEnd) && cue.clampToShotEnd !== false);

    let end = rawEnd;
    if (explicitAnchorEnd || (!Number.isFinite(rawEnd) && (cue.endShot || hasOffsetEnd))) {
      if (endShot) {
        end = Math.max(0, Number((endShot.endAt + Number(cue.offsetEnd ?? cue.offsetOut ?? 0)).toFixed(6)));
      }
    } else if (explicitAnchorStart) {
      // Explicit anchorShotId without endAnchorShotId: ignore stale absolute `end`
      if (Number.isFinite(cueDur) && cueDur > 0 && Number.isFinite(start)) {
        const durEnd = Number((start + cueDur).toFixed(6));
        end = clampToEnd && endShot ? Math.min(durEnd, endShot.endAt) : durEnd;
      } else if (cue.endShot || hasOffsetEnd) {
        if (endShot) {
          end = Math.max(0, Number((endShot.endAt + Number(cue.offsetEnd ?? cue.offsetOut ?? 0)).toFixed(6)));
        }
      } else if (Number.isFinite(rawStart) && Number.isFinite(rawEnd) && rawEnd > rawStart && Number.isFinite(start)) {
        const inheritedEnd = Number((start + (rawEnd - rawStart)).toFixed(6));
        end = clampToEnd && endShot ? Math.min(inheritedEnd, endShot.endAt) : inheritedEnd;
      } else if (endShot) {
        end = endShot.endAt;
      }
    } else if (!Number.isFinite(rawEnd) && Number.isFinite(cueDur) && cueDur > 0 && Number.isFinite(start)) {
      const durEnd = Number((start + cueDur).toFixed(6));
      end = clampToEnd && endShot ? Math.min(durEnd, endShot.endAt) : durEnd;
    } else if (!Number.isFinite(rawEnd) && endShot) {
      end = Math.max(0, Number((endShot.endAt + Number(cue.offsetEnd ?? cue.offsetOut ?? 0)).toFixed(6)));
    } else if (Number.isFinite(rawEnd) && clampToEnd && endShot) {
      end = Math.min(rawEnd, endShot.endAt);
    }

    const resolved = { ...cue };
    if (Number.isFinite(start)) resolved.start = start;
    if (Number.isFinite(end)) resolved.end = end;
    return resolved;
  };

  const inlineOverlays = [];
  for (const shot of timeline.shots || []) {
    if (!shot.hud) continue;
    const hudSpecs = Array.isArray(shot.hud) ? shot.hud : [shot.hud];
    for (let hIdx = 0; hIdx < hudSpecs.length; hIdx++) {
      const h = hudSpecs[hIdx];
      if (!h?.type) continue;
      if (h.type === 'live_hud') {
        const wins = Array.isArray(h.windows) ? h.windows : [{ ...h }];
        inlineOverlays.push({
          ...h,
          id: h.id || `ov_inline_${shot.id}_${hIdx + 1}`,
          _boundShotId: shot.id,
          windows: wins.map(w => ({ ...w, shotId: w.shotId || shot.id })),
        });
      } else {
        const cues = Array.isArray(h.cues) ? h.cues : [{ ...h }];
        inlineOverlays.push({
          ...h,
          id: h.id || `ov_inline_${shot.id}_${hIdx + 1}`,
          _boundShotId: shot.id,
          cues: cues.map(c => ({ ...c, shotId: c.shotId || shot.id })),
        });
      }
    }
  }

  const rawOverlays = [...(timeline.overlays || []), ...inlineOverlays];
  const overlaysInput = rawOverlays.map(ov => {
    const ovFallbackId = ov.anchorShotId ?? ov._boundShotId ?? null;
    const ovUsesAnchor = Boolean(ov.anchorShotId);
    const ovLabel = `overlay ${ov.id || ov.type || 'unknown'}`;
    if (ov.type === 'live_hud') {
      return {
        ...ov,
        windows: (ov.windows || []).map(w => {
          const rw = resolveCueWindow(w, ovFallbackId, 'live_hud', ovUsesAnchor, ovLabel);
          const wShotId = w.anchorShotId || w.shotId || ovFallbackId;
          const wShot = wShotId ? shotById.get(wShotId) : null;
          const comments = (w.comments || []).map(c => {
            if (c.anchorShotId) {
              const cShot = lookupAnchorShot(c.anchorShotId, `${ovLabel} comment`);
              const relAt = Number(c.offsetSec ?? c.offsetAt ?? 0);
              return { ...c, at: Math.max(0, Number((cShot.at + relAt).toFixed(6))) };
            }
            const rawCommentAt = toFiniteOpt(c.at);
            if (Number.isFinite(rawCommentAt)) {
              return { ...c, at: shiftAbsoluteTimestamp(rawCommentAt, Boolean(c.compensateTransitionShift)) };
            }
            const cShot = c.shotId ? shotById.get(c.shotId) : wShot;
            const anchor = Number.isFinite(rw.start) ? rw.start : (cShot?.at ?? 0);
            const relAt = Number(c.offsetSec ?? c.offsetAt ?? 0);
            return { ...c, at: Math.max(0, Number((anchor + relAt).toFixed(6))) };
          });
          return { ...rw, comments };
        }),
      };
    }
    if (ov.type === 'sys_bar' || ov.type === 'loc_badge') {
      return {
        ...ov,
        cues: (ov.cues || []).map(c => resolveCueWindow(c, ovFallbackId, ov.type, ovUsesAnchor, ovLabel)),
      };
    }
    if (ov.type === 'legacy_reference' && ov.anchorShotId) {
      const rw = resolveCueWindow(ov, ov.anchorShotId, 'legacy_reference', true, ovLabel);
      return { ...rw, at: Number.isFinite(rw.start) ? rw.start : Number(ov.at || 0) };
    }
    return ov;
  });

  const locBadgeCues = [];
  for (const ov of overlaysInput) {
    if (ov.type !== 'loc_badge') continue;
    for (let cIdx = 0; cIdx < (ov.cues || []).length; cIdx++) {
      const c = ov.cues[cIdx];
      const sVal = toFiniteOpt(c.start);
      const eVal = toFiniteOpt(c.end);
      if (!Number.isFinite(sVal) || !Number.isFinite(eVal)) continue;
      locBadgeCues.push({
        overlayId: ov.id || 'loc_badge',
        id: c.id || `${ov.id || 'loc'}_${cIdx + 1}`,
        text: String(c.text || ''),
        start: sVal,
        end: eVal,
        anchorShotId: c.anchorShotId ?? c.startShot ?? c.shotId ?? ov.anchorShotId ?? ov._boundShotId ?? null,
        endAnchorShotId: c.endAnchorShotId ?? c.endShot ?? null,
        allowCrossShot: Boolean(c.allowCrossShot),
      });
    }
  }

  if (parallaxCues.length > 0) {
    overlaysInput.push({ id: 'ov_parallax_25d', type: 'parallax_25d', cues: parallaxCues });
  }

  const overlayPages = [];
  const complianceFilmPages = [];
  const overlayRenderSpecs = [];
  const hudDefaults = 读取项目同步规则(ctx?.dir)?.hudDefaults || {};
  const syncRuleCredits = loadProjectCreditsDefaults(ctx?.dir);
  const complianceResolved = resolveComplianceConfig(timeline, {
    projDir,
    syncRuleCredits,
    totalDuration,
  });
  for (let i = 0; i < overlaysInput.length; i++) {
    const ov = overlaysInput[i];
    if (ov.type === 'ai_notice' || ov.type === 'credits_slot') {
      const isAi = ov.type === 'ai_notice';
      const pageId = ov.id || (isAi ? 'ov_ai_notice' : 'ov_credits_slot');
      const pageRel = `pages/${pageId}.html`;
      const htmlStr = isAi
        ? renderAiNoticePage({
            ...ov,
            text: complianceResolved.aiNoticeText,
            cues: [complianceResolved.aiNoticeWindow],
            duration: totalDuration,
            fps,
            width,
            height,
          })
        : renderCreditsSlotPage({
            ...ov,
            slot: complianceResolved.creditsSlot,
            items: complianceResolved.creditItems,
            cues: [complianceResolved.creditsWindow],
            duration: totalDuration,
            fps,
            width,
            height,
          });
      const pageAbs = path.join(projDir, pageRel);
      fs.mkdirSync(path.dirname(pageAbs), { recursive: true });
      fs.writeFileSync(pageAbs, htmlStr, 'utf8');
      keepPageRels.add(pageRel);
      complianceFilmPages.push({ id: pageId, src: pageRel, at: 0, complianceType: ov.type, pageHash: SHA(htmlStr) });
      continue;
    }
    if (ov.type === 'legacy_reference' && ov.sourcePage) {
      const srcPageAbs = path.resolve(projDir, ov.sourcePage);
      if (fs.existsSync(srcPageAbs)) {
        const pageId = ov.id || path.basename(srcPageAbs, '.html');
        const pageRel = `pages/${pageId}.html`;
        const dstPageAbs = path.join(projDir, pageRel);
        const pageHtml = fs.readFileSync(srcPageAbs, 'utf8');
        copyIfChanged(srcPageAbs, dstPageAbs);
        keepPageRels.add(pageRel);

        const srcProjDir = path.dirname(path.dirname(srcPageAbs));
        const subRefRe = /(?:src|href|url)\s*\(\s*["']?([^"')#?]+)["']?\s*\)|(?:src|href)\s*=\s*["']([^"'#?]+)["']/giu;
        for (const rm of pageHtml.matchAll(subRefRe)) {
          const rawRef = (rm[1] ?? rm[2] ?? '').split('#')[0].split('?')[0].trim();
          if (!rawRef || /^(?:https?:|data:|javascript:|mailto:|#)/i.test(rawRef)) continue;
          const refAbs = path.resolve(path.dirname(srcPageAbs), rawRef);
          const relFromSrcProj = path.relative(srcProjDir, refAbs).replace(/\\/g, '/');
          if (fs.existsSync(refAbs) && fs.statSync(refAbs).isFile() && relFromSrcProj.startsWith('assets/')) {
            copyIfChanged(refAbs, path.join(projDir, relFromSrcProj));
            keepAssetRels.add(relFromSrcProj);
          }
        }

        overlayPages.push({
          id: pageId,
          src: pageRel,
          at: Number(ov.at || 0),
          pageHash: SHA(pageHtml),
        });
        const winStart = Number(ov.start ?? ov.at ?? 0);
        const winEnd = Number(ov.end ?? totalDuration);
        if (Number.isFinite(winStart) && Number.isFinite(winEnd) && winEnd > winStart) {
          const spec = { start: winStart, end: winEnd, pageId };
          if (Number.isFinite(Number(ov.tuning?.backdropBlurPx))) {
            spec.backdropBlurPx = Number(ov.tuning.backdropBlurPx);
          }
          overlayRenderSpecs.push(spec);
        }
      }
      continue;
    }

    let htmlStr = null;
    let windows = [];
    if (ov.type === 'live_hud') {
      htmlStr = renderLiveHudPage({ ...hudDefaults, ...ov, duration: totalDuration, fps, width, height });
      windows = (ov.windows || []).map(w => ({
        start: Number(w.start),
        end: Number(w.end),
        backdropBlurPx: w.tuning?.backdropBlurPx ?? ov.tuning?.backdropBlurPx,
      }));
    } else if (ov.type === 'sys_bar') {
      htmlStr = renderSysBarPage({ ...hudDefaults, ...ov, duration: totalDuration, fps, width, height });
      windows = (ov.cues || []).map(c => ({
        start: Number(c.start),
        end: Number(c.end),
        backdropBlurPx: c.tuning?.backdropBlurPx ?? ov.tuning?.backdropBlurPx,
      }));
    } else if (ov.type === 'loc_badge') {
      htmlStr = renderLocBadgePage({ ...ov, duration: totalDuration, fps, width, height });
      windows = (ov.cues || []).map(c => ({
        start: Number(c.start),
        end: Number(c.end),
        backdropBlurPx: c.tuning?.backdropBlurPx ?? ov.tuning?.backdropBlurPx,
      }));
    } else if (ov.type === 'parallax_25d') {
      htmlStr = renderParallax25dPage({ ...ov, duration: totalDuration, fps, width, height });
      windows = (ov.cues || []).map(c => ({
        start: Number(c.start),
        end: Number(c.end),
        backdropBlurPx: c.tuning?.backdropBlurPx ?? ov.tuning?.backdropBlurPx,
      }));
    }
    if (!htmlStr) continue;

    const pageId = ov.id || `ov_${ov.type}_${i + 1}`;
    const pageRel = `pages/${pageId}.html`;
    const pageAbs = path.join(projDir, pageRel);
    fs.mkdirSync(path.dirname(pageAbs), { recursive: true });
    fs.writeFileSync(pageAbs, htmlStr, 'utf8');
    keepPageRels.add(pageRel);
    if (htmlStr.includes('vendor/three.module.js') && fs.existsSync(THREE_VENDOR_DIR)) {
      for (const vf of ['three.module.js', 'three.core.js']) {
        const srcV = path.join(THREE_VENDOR_DIR, vf);
        if (fs.existsSync(srcV)) {
          const relV = `pages/vendor/${vf}`;
          copyIfChanged(srcV, path.join(projDir, relV));
          keepPageRels.add(relV);
        }
      }
    }
    overlayPages.push({ id: pageId, src: pageRel, at: 0, pageHash: SHA(htmlStr) });
    // Compute per-window content hash (template skeleton + overlay settings + only cues overlapping that window, excluding totalDuration)
    const templateSkeleton = htmlStr.replace(/const TIMELINE_CFG = [\s\S]*?;\s*\nconst T =/u, 'const TIMELINE_CFG = __CFG__;\nconst T =');
    const templateHash = SHA(templateSkeleton);
    const {
      cues: _dropCues,
      windows: _dropWins,
      duration: _dropDur,
      soloDimWindows: ovDimWins,
      ...ovBaseCfg
    } = ov;
    const allList = ov.type === 'live_hud' ? (ov.windows || []) : (ov.cues || []);
    const winIntervalsOverlap = (aStart, aEnd, bStart, bEnd) => (
      Number.isFinite(aStart) && Number.isFinite(aEnd) && aEnd > bStart - 1e-4 && aStart < bEnd + 1e-4
    );
    for (const w of windows) {
      if (Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start) {
        const overlappingItems = allList.filter(item => winIntervalsOverlap(Number(item.start), Number(item.end), w.start, w.end));
        const extraLiveState = ov.type === 'live_hud'
          ? {
              priorActiveSec: Number(allList
                .filter(item => Number.isFinite(Number(item.start)) && Number.isFinite(Number(item.end)) && Number(item.end) <= w.start + 1e-4)
                .reduce((acc, item) => acc + Math.max(0, Number(item.end) - Number(item.start)), 0)
                .toFixed(6)),
              soloDimWindows: (ovDimWins || []).filter(d => winIntervalsOverlap(Number(d.start), Number(d.end), w.start, w.end)),
            }
          : null;
        const windowHash = SHA(JSON.stringify({
          templateHash,
          fps,
          ovBaseCfg,
          items: overlappingItems,
          ...(extraLiveState ? { extraLiveState } : {}),
        }));
        const spec = { start: w.start, end: w.end, pageId, windowHash };
        if (Number.isFinite(Number(w.backdropBlurPx))) {
          spec.backdropBlurPx = Number(w.backdropBlurPx);
        }
        overlayRenderSpecs.push(spec);
      }
    }
  }

  // Derive UI SFX synchronized to HUD trigger frames (prefer curated studio WAVs > v2 crystalline synth)
  const STUDIO_UI_SFX_NAMES = {
    hud_open: ['sfx_hud_open.wav'],
    sys_chime: ['sfx_data_chime_48k.wav', 'sfx_sys_chime.wav'],
    sys_warn: ['sfx_sys_warn.wav'],
    danmaku_ding: ['sfx_danmaku_ding.wav'],
  };
  const studioSfxSearchDirs = [path.join(projDir, 'raw')];
  if (ctx?.dir && fs.existsSync(ctx.dir)) {
    const sharedSfxDir = path.join(ctx.dir, '素材', '音效');
    if (fs.existsSync(sharedSfxDir)) studioSfxSearchDirs.push(sharedSfxDir);
    const openfilmRoot = path.join(ctx.dir, '交付', 'OpenFilm工程');
    if (fs.existsSync(openfilmRoot)) {
      const skipSfxProjectRe = /(?:试剪|废弃|备份|模板)/u;
      const subDirs = fs.readdirSync(openfilmRoot, { withFileTypes: true })
        .filter(d => d.isDirectory() && !skipSfxProjectRe.test(d.name))
        .map(d => path.join(openfilmRoot, d.name, 'assets'))
        .filter(d => fs.existsSync(d))
        .sort()
        .reverse();
      studioSfxSearchDirs.push(...subDirs);
    }
  }
  const findStudioUiSfx = (kind) => {
    const names = STUDIO_UI_SFX_NAMES[kind] || [];
    for (const dir of studioSfxSearchDirs) {
      for (const name of names) {
        const cand = path.join(dir, name);
        if (fs.existsSync(cand) && fs.statSync(cand).size > 44) return cand;
      }
    }
    return null;
  };

  const { cues: uiSfxCues, warnings: uiWarnings } = deriveHudUiSfx(overlaysInput);
  for (const cue of uiSfxCues) {
    let sfxSrc = cue.src ? path.resolve(projDir, cue.src) : null;
    if (!sfxSrc || !fs.existsSync(sfxSrc)) {
      sfxSrc = findStudioUiSfx(cue.kind);
    }
    if (!sfxSrc || !fs.existsSync(sfxSrc)) {
      sfxSrc = ensureDefaultUiSfxWav(path.join(projDir, '.pipeline-cache', `default_${cue.kind}_v2.wav`), cue.kind);
    }
    const rel = `assets/${cue.id}.wav`;
    const dst = path.join(projDir, rel);
    copyIfChanged(sfxSrc, dst);
    keepAssetRels.add(rel);
    const dur = probeMedia(bins.ffprobe, dst, bins.env).duration;
    audioEvents.push({
      id: cue.id,
      section: 'track_sfx_ui',
      srcRel: rel,
      absPath: dst,
      at: cue.at,
      in: 0,
      out: Number(dur.toFixed(3)),
      duration: dur,
      speed: 1,
      volume: cue.volume,
      antiClick: false,
    });
  }

  // Auto-mount 2026 mandatory compliance overlays (AI generation notice every episode + main-creator credits slot on Ep1/Finale)
  if (complianceResolved.aiNoticeEnabled && !complianceFilmPages.some(p => p.complianceType === 'ai_notice')) {
    const pageId = 'ov_ai_notice';
    const pageRel = `pages/${pageId}.html`;
    const htmlStr = renderAiNoticePage({
      text: complianceResolved.aiNoticeText,
      cues: [complianceResolved.aiNoticeWindow],
      duration: totalDuration,
      fps,
      width,
      height,
    });
    const pageAbs = path.join(projDir, pageRel);
    fs.mkdirSync(path.dirname(pageAbs), { recursive: true });
    fs.writeFileSync(pageAbs, htmlStr, 'utf8');
    keepPageRels.add(pageRel);
    complianceFilmPages.push({ id: pageId, src: pageRel, at: 0, complianceType: 'ai_notice', pageHash: SHA(htmlStr) });
  }
  if (complianceResolved.creditsEnabled && !complianceFilmPages.some(p => p.complianceType === 'credits_slot')) {
    const pageId = 'ov_credits_slot';
    const pageRel = `pages/${pageId}.html`;
    const htmlStr = renderCreditsSlotPage({
      slot: complianceResolved.creditsSlot,
      items: complianceResolved.creditItems,
      cues: [complianceResolved.creditsWindow],
      duration: totalDuration,
      fps,
      width,
      height,
    });
    const pageAbs = path.join(projDir, pageRel);
    fs.mkdirSync(path.dirname(pageAbs), { recursive: true });
    fs.writeFileSync(pageAbs, htmlStr, 'utf8');
    keepPageRels.add(pageRel);
    complianceFilmPages.push({ id: pageId, src: pageRel, at: 0, complianceType: 'credits_slot', pageHash: SHA(htmlStr) });
  }

  // Cleanup orphan assets/pages from earlier builds
  cleanUnusedFiles(path.join(projDir, 'assets'), keepAssetRels, projDir);
  cleanUnusedFiles(path.join(projDir, 'pages'), keepPageRels, projDir);

  // Assemble film.html
  const sectionOrder = [
    'track_vo_main',
    'track_vo_system',
    'track_vo_cosmic',
    'track_vo_danmaku',
    'track_sfx_ui',
    'track_sfx',
    'track_ambience',
    'track_bgm',
  ];
  const allFilmOverlayIframes = [...overlayPages, ...complianceFilmPages];
  const overlaySectionHtml = allFilmOverlayIframes.length
    ? `<section id="layer_overlays">\n${allFilmOverlayIframes.map(p => {
        const compAttr = p.complianceType ? ` data-compliance="${p.complianceType}"` : '';
        return `  <iframe id="${p.id}" src="${p.src}" at="${Number(p.at ?? 0).toFixed(3)}"${compAttr}></iframe>`;
      }).join('\n')}\n</section>\n`
    : '';
  const mainVideoHtml = [
    '<section id="track_main_picture">',
    ...solvedShots.map(s => {
      const spdAttr = Math.abs(s.speed - 1) > 0.001 ? ` speed="${s.speed}"` : '';
      const audAttr = s.muted ? ' muted' : ` volume="${s.volume}"`;
      const silentAttr = s.silentOk ? ' data-silent-ok="true"' : '';
      const ambientAttr = s.ambientOnly ? ' data-ambient-only="true"' : '';
      const trAttr = s.transitionIn ? ` data-transition-in="${s.transitionIn.rawType}:${s.transitionIn.durationSec}"` : '';
      const rwAttr = Array.isArray(s.replaceWindows) && s.replaceWindows.length > 0
        ? ` data-replace-windows="${s.replaceWindows.map(w => `${Number(w.start).toFixed(3)}-${Number(w.end).toFixed(3)}`).join(',')}"`
        : '';
      return `  <video id="${s.id}" src="${s.assetRel}#t=${s.clipIn.toFixed(3)},${s.clipOut.toFixed(3)}" at="${s.at.toFixed(3)}"${spdAttr}${audAttr}${silentAttr}${ambientAttr}${trAttr}${rwAttr}></video>`;
    }),
    '</section>',
  ].join('\n');

  const audioSectionsHtml = sectionOrder.map(sec => {
    const items = audioEvents.filter(a => a.section === sec);
    if (!items.length) return '';
    return `<section id="${sec}">\n${items.map(a => {
      const spdAttr = Math.abs((a.speed ?? 1) - 1) > 0.001 ? ` speed="${a.speed}"` : '';
      return `  <audio id="${a.id}" src="${a.srcRel}#t=${a.in.toFixed(3)},${a.out.toFixed(3)}" at="${a.at.toFixed(3)}"${spdAttr} volume="${a.volume.toFixed(2)}"></audio>`;
    }).join('\n')}\n</section>`;
  }).filter(Boolean).join('\n');

  const filmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${width}, height=${height}">
<title>${timeline.title || timeline.episodeId || 'OpenFilm工程'}</title>
</head>
<body>
${overlaySectionHtml}${mainVideoHtml}
${audioSectionsHtml}
</body>
</html>
`;
  fs.writeFileSync(path.join(projDir, 'film.html'), filmHtml, 'utf8');

  // Subtitles (.ass + .vtt) — support both absolute start/end and shot-relative anchorShotId + offsetSec
  const resolvedManualSubs = (timeline.subtitles || [])
    .map((sub, idx) => resolveCueWindow(sub, null, 'subtitle', false, `字幕 #${idx + 1}`))
    .filter(sub => Number.isFinite(sub.start) && Number.isFinite(sub.end) && sub.end > sub.start);
  const baseSubs = (resolvedManualSubs.length ? resolvedManualSubs : autoSubs).slice();
  // Auto-fill standard Chinese subtitles when foreignSigns / lyricCues / dialect voice provide zhText
  const shotWinById = new Map(solvedShots.map(s => [s.id, { start: s.at, end: s.endAt }]));
  const mandatoryCues = collectMandatoryChineseSubtitleCues(timeline, shotWinById, {
    resolvedAudioEvents: audioEvents,
    shiftAbsoluteTimestamp,
  });
  for (const reqCue of mandatoryCues) {
    if (!reqCue.zhText) continue;
    const cueSpan = Math.max(0.05, reqCue.end - reqCue.start);
    const effectiveReqSpan = Math.max(0.1, cueSpan - Math.min(0.30, cueSpan * 0.22));
    const computeMatchedCover = () => {
      const ovs = [];
      for (const s of baseSubs) {
        if (!subtitleMatchesMandatoryCue(s, reqCue)) continue;
        const os = Math.max(reqCue.start, s.start);
        const oe = Math.min(reqCue.end, s.end);
        if (oe > os) ovs.push([os, oe]);
      }
      ovs.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [s, e] of ovs) {
        const last = merged[merged.length - 1];
        if (last && s <= last[1] + 0.16) last[1] = Math.max(last[1], e);
        else merged.push([s, e]);
      }
      return merged.reduce((acc, [s, e]) => acc + (e - s), 0);
    };
    if (computeMatchedCover() + 1e-4 >= effectiveReqSpan) continue;

    const overlappingHost = baseSubs.find(
      s => Math.min(reqCue.end, s.end) - Math.max(reqCue.start, s.start) >= cueSpan * 0.65,
    );
    const bindId = reqCue.eventId || reqCue.sourceId;
    if (overlappingHost && normalizeSubtitleMatchText(overlappingHost.text)) {
      const hostOv = Math.min(reqCue.end, overlappingHost.end) - Math.max(reqCue.start, overlappingHost.start);
      const nextStart = Math.min(overlappingHost.start, reqCue.start);
      const nextEnd = Math.max(overlappingHost.end, reqCue.end);
      const collidesNeighbor = baseSubs.some(
        other => other !== overlappingHost && Math.min(nextEnd, other.end) - Math.max(nextStart, other.start) > 0.02,
      );
      overlappingHost.text = `${overlappingHost.text}\\N${reqCue.zhText}`;
      if (!overlappingHost.cueId) overlappingHost.cueId = bindId;
      if (hostOv + 1e-4 < effectiveReqSpan) {
        if (!collidesNeighbor) {
          overlappingHost.start = nextStart;
          overlappingHost.end = nextEnd;
        } else {
          if (overlappingHost.start - reqCue.start > 0.18) {
            baseSubs.push({
              start: reqCue.start,
              end: overlappingHost.start - 0.04,
              text: reqCue.zhText,
              cueId: bindId,
              style: 'main',
            });
          }
          if (reqCue.end - overlappingHost.end > 0.18) {
            baseSubs.push({
              start: overlappingHost.end + 0.04,
              end: reqCue.end,
              text: reqCue.zhText,
              cueId: bindId,
              style: 'main',
            });
          }
        }
      }
    } else {
      baseSubs.push({
        start: reqCue.start,
        end: reqCue.end,
        text: reqCue.zhText,
        cueId: bindId,
        style: 'main',
      });
    }
  }
  const rawFinalSubs = baseSubs.sort((a, b) => a.start - b.start);
  const shotCutPoints = solvedShots.slice(1).filter(s => !s.transitionIn).map(s => s.at);
  const finalSubs = sanitizeSubtitlesForProHygiene(rawFinalSubs, {
    cutPoints: shotCutPoints,
    fps,
    options: timeline.subtitleOptions || null,
  });
  const exportsDir = path.join(projDir, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const epBase = timeline.episodeId || path.basename(projDir);
  const assRel = `exports/${epBase}_1080p_手机字幕.ass`;
  const vttRel = `exports/${epBase}_1080p_手机字幕.vtt`;
  fs.writeFileSync(path.join(projDir, assRel), buildAssContent(timeline.title || epBase, finalSubs, timeline.subtitleStyle || {}, { width, height }), 'utf8');
  fs.writeFileSync(path.join(projDir, vttRel), buildVttContent(finalSubs), 'utf8');

  // Defect handoff pack (Markdown + CSV + JSON + clips + FCP7 XML + EDL)
  const defects = solvedShots.filter(s => s.mode === 'defect');
  const defectDir = path.join(exportsDir, 'defect_pack');
  const clipsDir = path.join(defectDir, 'clips');
  fs.mkdirSync(clipsDir, { recursive: true });

  for (const d of defects) {
    if (d.voiceAbs && fs.existsSync(d.voiceAbs)) {
      const vExt = path.extname(d.voiceAbs) || '.wav';
      copyIfChanged(d.voiceAbs, path.join(clipsDir, `${d.id}_voice${vExt}`));
    }
    if (d.rawVideoAbs && fs.existsSync(d.rawVideoAbs)) {
      copyIfChanged(d.rawVideoAbs, path.join(clipsDir, `${d.id}_raw${path.extname(d.rawVideoAbs)}`));
    }
  }

  const defectManifest = defects.map(d => ({
    shotId: d.id,
    atSec: d.at,
    endSec: d.endAt,
    durationSec: d.duration,
    smpteIn: formatSmpte(d.at, fps),
    smpteOut: formatSmpte(d.endAt, fps),
    reason: d.defectReason,
    voiceClip: d.voiceAbs ? `clips/${d.id}_voice${path.extname(d.voiceAbs) || '.wav'}` : '',
    rawVideoClip: d.rawVideoAbs && fs.existsSync(d.rawVideoAbs) ? `clips/${d.id}_raw${path.extname(d.rawVideoAbs)}` : '',
  }));
  fs.writeFileSync(path.join(defectDir, 'defect_manifest.json'), JSON.stringify(defectManifest, null, 2) + '\n', 'utf8');
  const csvRows = ['shotId,atSec,endSec,durationSec,smpteIn,smpteOut,reason,voiceClip,rawVideoClip'];
  for (const d of defectManifest) {
    csvRows.push([d.shotId, d.atSec, d.endSec, d.durationSec, d.smpteIn, d.smpteOut, `"${d.reason.replace(/"/g, '""')}"`, d.voiceClip, d.rawVideoClip].join(','));
  }
  fs.writeFileSync(path.join(defectDir, 'defect_manifest.csv'), '\uFEFF' + csvRows.join('\n') + '\n', 'utf8');

  for (const s of solvedShots) {
    if (s.mode === 'direct') {
      const hasOverlay = overlayRenderSpecs.some(w => Math.min(s.endAt, w.end) - Math.max(s.at, w.start) > 0.02);
      if (hasOverlay) s.hasOverlay = true;
    }
  }
  const hudOr25dCount = solvedShots.filter(s => s.mode === 'hud' || s.mode === 'parallax' || s.hasOverlay).length;
  const directCount = solvedShots.filter(s => s.mode === 'direct' && !s.hasOverlay).length;

  const mdLines = [
    `# ${epBase} 人工兜底与缺陷镜头清单`,
    '',
    `- **成片规格**：\`${width}×${height} @ ${fps}fps\` · **总长**：\`${totalDuration.toFixed(3)}s\`（\`${totalFrames}\` 帧）`,
    `- **直出镜**：\`${directCount}\` · **HUD/2.5D**：\`${hudOr25dCount}\` · **待兜底缺陷镜**：\`${defects.length}\``,
    '',
    '| 镜号 | 时间轴区间 | 所需时长 | SMPTE 时码 | 缺陷原因 | 附带切片 |',
    '|---|---|---:|---|---|---|',
    ...(defectManifest.length
      ? defectManifest.map(d => `| \`${d.shotId}\` | \`${d.atSec.toFixed(2)}s–${d.endSec.toFixed(2)}s\` | \`${d.durationSec.toFixed(2)}s\` | \`${d.smpteIn}–${d.smpteOut}\` | ${d.reason} | ${d.voiceClip || '无'} |`)
      : ['| *(无缺陷镜)* | — | — | — | 全部镜头通过直出/HUD 校验 | — |']),
    '',
    '## 剪映 / 达芬奇导入指引',
    '1. 达芬奇：`File -> Import -> Timeline...` 选择 `timeline_fcp7.xml`（或 `timeline.edl`），V1 轨已含全集时间线及缺陷 Marker 位置。',
    '2. 剪映专业版：拖入母版视频至主轨后，按上表 SMPTE 时码或 `clips/` 切片在对应秒点直接贴片覆盖占位黑卡即可。',
  ];
  fs.writeFileSync(path.join(defectDir, '人工兜底清单.md'), mdLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(
    path.join(defectDir, 'timeline_fcp7.xml'),
    buildFcp7Xml({ title: timeline.title || epBase, fps, width, height, totalFrames, solvedShots, audioClips: audioEvents, defects }),
    'utf8',
  );
  fs.writeFileSync(path.join(defectDir, 'timeline.edl'), buildEdlContent(timeline.title || epBase, fps, solvedShots), 'utf8');

  let complianceAssRel = null;
  const complianceAssText = buildComplianceAssContent({
    title: timeline.title || epBase,
    width,
    height,
    complianceResolved,
  });
  if (complianceAssText) {
    complianceAssRel = '.pipeline-cache/compliance_overlays.ass';
    const complianceAssAbs = path.join(projDir, complianceAssRel);
    fs.mkdirSync(path.dirname(complianceAssAbs), { recursive: true });
    fs.writeFileSync(complianceAssAbs, complianceAssText, 'utf8');
  }

  // Persist compiled_plan.json for renderer
  const compiledPlan = {
    schemaVersion: '1.0',
    timelineSha256: 文件摘要(timelinePath).sha256,
    mediaDigest: computeTimelineMediaDigest(projDir, timeline, ctx?.dir),
    episodeId: epBase,
    title: timeline.title || epBase,
    fps,
    width,
    height,
    totalDuration,
    totalFrames,
    loudnessTargetLufs: Number(timeline.loudnessTargetLufs ?? -14),
    audioMix: timeline.audioMix || null,
    postGrade: timeline.postGrade || null,
    assRel,
    vttRel,
    complianceAssRel,
    compliance2026: complianceResolved,
    solvedShots,
    audioEvents,
    overlayPages,
    complianceFilmPages,
    overlayRenderSpecs,
    locBadgeCues,
    subtitleCount: finalSubs.length,
  };
  const compiledPlanPath = path.join(projDir, '.pipeline-cache', 'compiled_plan.json');
  fs.mkdirSync(path.dirname(compiledPlanPath), { recursive: true });
  fs.writeFileSync(compiledPlanPath, JSON.stringify(compiledPlan, null, 2) + '\n', 'utf8');

  if (totalTransitionOverlapFrames > 0 && unanchoredPostTransitionCount > 0 && !compensateAbsForTr) {
    const cumSec = (totalTransitionOverlapFrames / fps).toFixed(3);
    compileWarnings.push(
      `叠化转场绝对时码偏移提示: 本集 transitionIn 累计重叠缩短时间轴 ${cumSec}s，发现 ${unanchoredPostTransitionCount} 处转场后事件使用未绑 anchorShotId 的绝对秒数（若按未叠化粗剪秒数填写，请改绑 anchorShotId + offsetSec 或在 timeline.json 顶层开启 compensateAbsoluteAtForTransitions: true）`,
    );
  }

  let qcWarnings = [];
  if (!req.跳过体检) {
    const qcReport = auditOpenFilmProjectDir(projDir, { tier: req.档位 });
    if (qcReport.状态 !== 'passed') {
      throw new Error(`编译后 OpenFilm 体检未通过: ${qcReport.错误.join('; ')}`);
    }
    qcWarnings = qcReport.警告;
  }

  return {
    状态: 'passed',
    项目编号: ctx.id,
    工程目录: projDir,
    总时长秒: totalDuration,
    总帧数: totalFrames,
    分流统计: {
      常规直出: directCount,
      HUD或25D: hudOr25dCount,
      缺陷占位: defects.length,
    },
    自动UI音效数: uiSfxCues.length,
    字幕条数: finalSubs.length,
    交接包目录: defectDir,
    体检警告: [...compileWarnings, ...uiWarnings, ...qcWarnings],
  };
}
