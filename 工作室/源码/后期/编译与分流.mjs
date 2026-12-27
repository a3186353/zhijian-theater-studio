import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { 文件摘要, 读JSON, SHA, 读取项目同步规则 } from '../存储.mjs';
import { buildHudVoices } from './弹幕声纹.mjs';
import { isClearGlassStyle } from './清透采光.mjs';
import { usesOrbit, orbitFiles, orbitRoot, addOrbitDebuts, compileOrbit } from './星轨人物.mjs';

const THREE_VENDOR_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'vendor');
import { OPENFILM_BOLD_FONT_REL, escapeFfmpegFilterPath, findStaticNotoBoldFont, probeMedia, readAssFontFamily, resolveMediaBinaries, resolveTargetDir, runExec, snapToFrame } from './环境与锁.mjs';
import {
  deriveHudUiSfx,
  ensureDefaultUiSfxWav,
  renderCharBadgePage,
  renderLiveHudPage,
  renderLocBadgePage,
  renderParallax25dPage,
  renderSysBarPage,
} from './HUD模板.mjs';
import { auditOpenFilmProjectDir } from '../OpenFilm体检.mjs';
import { collectOpenFilmInlineOverlays, resolveOpenFilmCueWindow } from './字幕与叠层时窗.mjs';
import { auditOpenFilmHandoff } from './剪辑交接.mjs';
import { openOpenFilmStudio } from './原生CLI.mjs';
import { syncOpenFilmProjectSkill } from './工程技能.mjs';
import { buildNativeShotTracks } from './原生剪辑计划.mjs';
import {
  applyDeclaredOpenFilmOverrides, beginOpenFilmCompile, cleanUnusedOpenFilmFiles, collectOpenFilmDependencies, escapeFilmAttr,
  mergeOpenFilmDocument, nativeClipBaseline, openFilmClipSpan, openFilmDependencyHash, withOpenFilmWriteLock, writeWorkbenchHandoff,
} from './原生工程.mjs';
import {
  collectMandatoryChineseSubtitleCues,
  formatAssTime,
  iterTimelineAudioTracks,
  mergeShotGrade,
  normalizeImpactSpec,
  normalizeSubtitleMatchText,
  normalizeTransitionSpec,
  sanitizeSubtitlesForProHygiene,
  subtitleMatchesMandatoryCue,
  timelineCutaway,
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

export { escapeFfmpegFilterPath } from './环境与锁.mjs';

function effectiveSubtitleStyleOf(timeline, rules) {
  const defaults = rules?.subtitleStyleDefaults;
  return Number(timeline.height || 1080) <= Number(timeline.width || 1920) && defaults && typeof defaults === 'object'
    ? { ...defaults, ...(timeline.subtitleStyle || {}) }
    : (timeline.subtitleStyle || {});
}

// v2 仅用于复核既有归档。生产编译一律按字节和生效配置取摘要。
export function legacyTimelineMediaDigest(projDir,timeline,ctxDir) {
  return timelineMediaDigest(projDir,timeline,ctxDir,null,true);
}
export function computeTimelineMediaDigest(projDir, timeline, ctxDir = null, projectRefs = null) {
  return timelineMediaDigest(projDir,timeline,ctxDir,projectRefs,false);
}
function timelineMediaDigest(projDir,timeline,ctxDir,projectRefs,legacy) {
  const refs = [];
  const fingerprints = new Map();
  const pushRef = (src, baseDir = projDir) => {
    if (!src || typeof src !== 'string') return;
    const clean = src.split('#')[0].split('?')[0].trim();
    if (!clean || /^(?:https?:|data:)/iu.test(clean)) return;
    const abs = path.resolve(baseDir, clean);
    const relative = path.relative(projDir, abs).replaceAll('\\', '/');
    if (/^(?:assets|pages)\//u.test(relative)) projectRefs?.add(relative);
    try {
      if (legacy) {
        const st=fs.statSync(abs);
        refs.push(clean+':'+st.size+':'+Math.trunc(st.mtimeMs));
        return;
      }
      if (!fingerprints.has(abs)) fingerprints.set(abs, 文件摘要(abs).sha256);
      refs.push(clean + ':' + fingerprints.get(abs));
    } catch {
      refs.push(`${clean}:missing`);
    }
  };
  pushRef(timeline?.postGrade?.lut);
  for (const sh of timeline?.shots || []) {
    pushRef(sh?.video?.src);
    pushRef(sh?.voice?.src);
    pushRef(sh?.voice?.reverb?.ir);
    pushRef(sh?.video?.audioReverb?.ir ?? sh?.video?.reverb?.ir);
    pushRef(sh?.parallax?.bgSrc);
    pushRef(sh?.parallax?.fgSrc);
    pushRef(sh?.grade?.lut);
  }
  for (const cw of timeline?.cutaways || []) {
    pushRef(cw?.video?.src ?? cw?.src);
    pushRef(cw?.grade?.lut);
  }
  for (const [, items] of iterTimelineAudioTracks(timeline?.audioTracks)) {
    for (const it of items || []) {
      pushRef(it?.src);
      pushRef(it?.reverb?.ir);
    }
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
  const helpers = ['./HUD模板.mjs', './剪辑精修.mjs'];
  const rules = 读取项目同步规则(ctxDir);
  const defaults = rules?.hudDefaults;
  const allHud = addOrbitDebuts([...(timeline?.overlays || []), ...collectOpenFilmInlineOverlays(timeline)], timeline, defaults);
  if (!legacy && allHud.length) refs.push('hudDefaults:' + JSON.stringify(defaults ?? {}));
  if (!legacy) refs.push('subtitleStyle:' + JSON.stringify(effectiveSubtitleStyleOf(timeline, rules)));
  if (ctxDir && allHud.some(o => usesOrbit(o, defaults))) {
    helpers.push('./星轨人物.mjs');
    for (const item of orbitFiles) pushRef(item, orbitRoot(ctxDir));
  }
  if (allHud.some(o => !usesOrbit(o, defaults) &&
    (o?.type === 'live_hud' || o?.type === 'loc_badge' || o?.type === 'char_badge') && isClearGlassStyle(o.hudStyle ?? defaults?.hudStyle))) {
    helpers.push('./弹幕声纹.mjs', './清透采光.mjs');
    for (const file of fs.readdirSync(new URL('./清透公播/', import.meta.url)).sort()) {
      if (/\.(?:m?js|css|glsl)$/iu.test(file)) helpers.push('./清透公播/' + file);
    }
  }
  for (const helperRel of helpers) {
    const helperAbs = fileURLToPath(new URL(helperRel, import.meta.url));
    if (fs.existsSync(helperAbs)) {
      pushRef(path.basename(helperAbs), path.dirname(helperAbs));
    }
  }
  const fontsDir = path.join(projDir, 'fonts');
  const effectiveBoldFont = findStaticNotoBoldFont(null, ctxDir, projDir);
  if (effectiveBoldFont) refs.push(`${OPENFILM_BOLD_FONT_REL}:${文件摘要(effectiveBoldFont).sha256}`);
  if (fs.existsSync(fontsDir)) {
    for (const ent of fs.readdirSync(fontsDir, { withFileTypes: true })) {
      const relative = `fonts/${ent.name}`;
      if (relative !== OPENFILM_BOLD_FONT_REL && ent.isFile() && /\.(?:ttf|otf|ttc|woff2?)$/iu.test(ent.name)) {
        pushRef(relative, projDir);
      }
    }
  }
  const autoUiSfxNames = ['sfx_hud_open.wav', 'sfx_data_chime_48k.wav', 'sfx_sys_chime.wav', 'sfx_sys_warn.wav', 'sfx_danmaku_ding.wav'];
  for (const sfxName of autoUiSfxNames) {
    if (fs.existsSync(path.join(projDir, 'raw', sfxName))) pushRef(`raw/${sfxName}`, projDir);
  }
  if (ctxDir) {
    if (legacy && fs.existsSync(path.join(ctxDir,'配置','同步规则.json'))) pushRef('配置/同步规则.json',ctxDir);
    for (const sfxName of autoUiSfxNames) {
      if (fs.existsSync(path.join(ctxDir, '素材', '音效', sfxName))) {
        pushRef(`素材/音效/${sfxName}`, ctxDir);
      }
    }
  }
  return SHA(refs.sort().join('|'));
}

const CJK_NO_LINE_START_RE = /^[，。！？、；：”’》）】…—,.!?;:)\]}]/u;
const CJK_NO_LINE_END_RE = /[“‘《（【(\[{]$/u;
const NATURAL_BREAK_CHAR_RE = /[，、；：。！？,.!?;:\s　]/u;
const CLOSE_BRACKET_RE = /[”’》）】」』]/u;
const OPEN_BRACKET_RE = /[“‘《（【「『]/u;
const ATTACH_RIGHT_CHAR_RE = /^[去拿冲把被让给向往从在对跟和与为连比按用凭趁朝这那每各本该小大老新很太真最更不没别也都就才还再又正刚要想能会可敢第两几半全整一二三四五六七八九十]$/u;
const ATTACH_LEFT_CHAR_RE = /^[市省县区镇村国城里中上下前后内外边旁间处们的地得了着过吗呢吧啊呀哇嘛哦哈属级倍分秒年月日天克斤米度个只条根块口声次遍回趟场顿]$/u;
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9._%+-]$/u;
const ZH_WORD_SEGMENTER = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
  ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
  : null;

export function wrapAssSubtitleText(rawText, maxCharsPerLine = 16) {
  const cap = Math.max(8, Math.floor(maxCharsPerLine));
  const segments = String(rawText || '').split('\\N');
  const wrapped = [];
  for (const seg of segments) {
    const trimmed = seg.trim();
    const chars = [...trimmed];
    if (chars.length <= cap) {
      if (chars.length) wrapped.push(chars.join(''));
      continue;
    }
    const wordBounds = new Set([0, chars.length]);
    if (ZH_WORD_SEGMENTER) {
      let charPos = 0;
      for (const part of ZH_WORD_SEGMENTER.segment(trimmed)) {
        charPos += [...part.segment].length;
        wordBounds.add(charPos);
      }
    }
    // 优先级：自然标点 > 引号/括号边界 > 中文分词边界（避免拆断「京市」「家属」「拿石头」等词组）> 句中平衡点，严守中文避头尾禁则
    const mid = Math.floor(chars.length / 2);
    let bestIdx = -1;
    let bestScore = Infinity;
    const rawMinBreak = Math.max(2, chars.length - cap);
    const rawMaxBreak = Math.min(cap, chars.length - 2);
    const minBreak = rawMinBreak <= rawMaxBreak ? rawMinBreak : Math.max(2, mid - 4);
    const maxBreak = rawMinBreak <= rawMaxBreak ? rawMaxBreak : Math.min(chars.length - 2, mid + 4);
    for (let k = minBreak; k <= maxBreak; k++) {
      if (CJK_NO_LINE_START_RE.test(chars[k]) || CJK_NO_LINE_END_RE.test(chars[k - 1])) continue;
      let score = Math.abs(k - mid);
      if (NATURAL_BREAK_CHAR_RE.test(chars[k - 1])) score -= 100;
      else if (CLOSE_BRACKET_RE.test(chars[k - 1])) score -= 40;
      else if (OPEN_BRACKET_RE.test(chars[k])) score -= 30;
      if (ZH_WORD_SEGMENTER) {
        if (wordBounds.has(k)) score -= 12;
        else score += 18;
      }
      if (ASCII_WORD_CHAR_RE.test(chars[k - 1]) && ASCII_WORD_CHAR_RE.test(chars[k])) score += 25;
      if (wordBounds.has(k - 1) && wordBounds.has(k) && ATTACH_RIGHT_CHAR_RE.test(chars[k - 1])) score += 8;
      if (wordBounds.has(k) && wordBounds.has(k + 1) && ATTACH_LEFT_CHAR_RE.test(chars[k])) score += 10;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = k;
      }
    }
    if (bestIdx < 0) {
      bestIdx = Math.min(cap, Math.max(2, mid));
      while (bestIdx < chars.length - 1 && CJK_NO_LINE_START_RE.test(chars[bestIdx])) bestIdx++;
      while (bestIdx > 2 && CJK_NO_LINE_END_RE.test(chars[bestIdx - 1])) bestIdx--;
    }
    const line1 = chars.slice(0, bestIdx).join('').trim();
    const line2 = chars.slice(bestIdx).join('').trim();
    if (line1) wrapped.push(line1);
    if (line2) wrapped.push(line2);
  }
  return wrapped.join('\\N');
}

export function buildAssContent(title, subs, styleCfg = {}, { width = 1920, height = 1080, fontFamily = 'Noto Sans SC' } = {}) {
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
  const systemSize = Number(styleCfg.systemFontSize ?? innerSize);
  const spacing = Number(styleCfg.spacing ?? 3);
  const mainOutline = Number(styleCfg.mainOutline ?? 5.7);
  const innerOutline = Number(styleCfg.innerOutline ?? 5.4);
  const systemOutline = Number(styleCfg.systemOutline ?? innerOutline);
  const mainShadow = Number(styleCfg.mainShadow ?? 2.7);
  const innerShadow = Number(styleCfg.innerShadow ?? 2.4);
  const systemShadow = Number(styleCfg.systemShadow ?? innerShadow);
  const innerColor = String(styleCfg.innerColor || '&H00B8E6FF').trim() || '&H00B8E6FF';
  const systemColor = String(styleCfg.systemColor || '&H00FFEC88').trim() || '&H00FFEC88';
  const marginL = Number(styleCfg.marginL ?? defMarginL);
  const marginR = Number(styleCfg.marginR ?? defMarginR);
  const marginV = Number(styleCfg.marginV ?? defMarginV);
  const noteSize = isVertical ? 34 : 36;
  const noteMarginV = isVertical ? 250 : 96;
  const effFont = String(styleCfg.fontFamily || fontFamily || 'Noto Sans SC').trim() || 'Noto Sans SC';
  const safeNetPx = Math.max(320, playW - marginL - marginR);
  const maxCharsPerLine = Math.min(isVertical ? 14 : 16, Math.max(10, Math.floor(safeNetPx / Math.max(24, mainSize + spacing))));
  const header = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    `PlayResX: ${playW}`,
    `PlayResY: ${playH}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: MobileMain,${effFont},${mainSize},&H00FFFFFF,&H000000FF,&H00140B07,&H80000000,-1,0,0,0,100,100,${spacing},0,1,${mainOutline},${mainShadow},2,${marginL},${marginR},${marginV},1`,
    `Style: MobileInner,${effFont},${innerSize},${innerColor},&H000000FF,&H00140B07,&H80000000,-1,0,0,0,100,100,${spacing},0,1,${innerOutline},${innerShadow},2,${marginL},${marginR},${marginV},1`,
    `Style: MobileSystem,${effFont},${systemSize},${systemColor},&H000000FF,&H001E1106,&H80000000,-1,0,0,0,100,100,${spacing},0,1,${systemOutline},${systemShadow},2,${marginL},${marginR},${marginV},1`,
    `Style: SignNote,${effFont},${noteSize},&H00E8F8FF,&H000000FF,&H00140B07,&H70000000,-1,0,0,0,100,100,2,0,1,3.2,1.5,8,${marginL},${marginR},${noteMarginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const lines = subs.map(s => {
    const styleKey = String(s.style || 'main').trim().toLowerCase();
    const style = styleKey === 'sign_note'
      ? 'SignNote'
      : ((styleKey === 'system' || styleKey === 'sys')
        ? 'MobileSystem'
        : (styleKey === 'inner' ? 'MobileInner' : 'MobileMain'));
    const cueActor = String(s.cueId ?? s.forId ?? s.eventId ?? '').replace(/[,\r\n]/gu, '').trim();
    const lineMarginL = (s.marginL !== undefined && s.marginL !== null && Number.isFinite(Number(s.marginL)))
      ? Math.max(0, Math.round(Number(s.marginL)))
      : 0;
    const lineMarginR = (s.marginR !== undefined && s.marginR !== null && Number.isFinite(Number(s.marginR)))
      ? Math.max(0, Math.round(Number(s.marginR)))
      : 0;
    const lineMarginV = (s.marginV !== undefined && s.marginV !== null && Number.isFinite(Number(s.marginV)))
      ? Math.max(0, Math.round(Number(s.marginV)))
      : 0;
    let text = String(s.text || '').replace(/\r?\n/g, '\\N');
    if (s.rawAss !== true) {
      text = text.replace(/\{/g, '｛').replace(/\}/g, '｝');
      if (style !== 'SignNote' && styleCfg.autoWrap !== false) {
        text = wrapAssSubtitleText(text, maxCharsPerLine);
      }
      if (s.fontSize !== undefined && s.fontSize !== null && Number.isFinite(Number(s.fontSize)) && Number(s.fontSize) > 0) {
        text = `{\\fs${Math.round(Number(s.fontSize))}}${text}`;
      }
    }
    return `Dialogue: 0,${formatAssTime(s.start)},${formatAssTime(s.end)},${style},${cueActor},${lineMarginL},${lineMarginR},${lineMarginV},,${text}`;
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

async function generateDefectPlaceholder({ projDir, shot, fps, width, height, hasFont, fontRenderRel, tx, writeFFmpegAsset }) {
  const txtAbs = tx.working(`work/defect_label_${shot.id}.txt`);

  const label = [
    `[DEFECT PLACEHOLDER] ${shot.id}`,
    `Timeline: ${shot.at.toFixed(2)}s - ${(shot.at + shot.duration).toFixed(2)}s (${shot.duration.toFixed(2)}s)`,
    `Reason: ${shot.defectReason || 'Manual fix / redraw needed'}`,
  ].join('\n');
  fs.writeFileSync(txtAbs, label, 'utf8');

  const txtRel = escapeFfmpegFilterPath(path.relative(projDir, txtAbs));
  const fontOpt = hasFont ? `fontfile=${escapeFfmpegFilterPath(fontRenderRel)}:` : '';
  const vf = `drawtext=${fontOpt}textfile=${txtRel}:fontcolor=white:fontsize=38:line_spacing=16:x=(w-text_w)/2:y=(h-text_h)/2:box=1:boxcolor=0x000000AA:boxborderw=24`;

  const durationFrames = Number.isInteger(shot.durationFrames) && shot.durationFrames > 0
    ? shot.durationFrames
    : Math.max(1, Math.round(shot.duration * fps));
  const outRel = await writeFFmpegAsset(`assets/defect_${shot.id}.mp4`, [
    '-y', '-hide_banner',
    '-f', 'lavfi', '-i', `color=c=#141a26:s=${width}x${height}:r=${fps}:d=${shot.duration.toFixed(6)}`,
    '-frames:v', String(durationFrames),
    '-vf', vf,
    '-c:v', 'libx264', '-profile:v', 'high', '-crf', '18', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-an',
  ]);

  return { outRel, outAbs: path.join(projDir, outRel) };
}

async function generateBlackCanvasBase({ projDir, shot, fps, width, height, writeFFmpegAsset }) {
  const durationFrames = Number.isInteger(shot.durationFrames) && shot.durationFrames > 0
    ? shot.durationFrames
    : Math.max(1, Math.round(shot.duration * fps));
  const outRel = await writeFFmpegAsset(`assets/parallax_base_${shot.id}.mp4`, [
    '-y', '-hide_banner',
    '-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}:d=${shot.duration.toFixed(6)}`,
    '-frames:v', String(durationFrames),
    '-c:v', 'libx264', '-profile:v', 'high', '-crf', '20', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-an',
  ]);
  return { outRel, outAbs: path.join(projDir, outRel) };
}

/**
 * Compile `timeline.json` into `film.html`, parameterized HUD pages, `.ass`/`.vtt` subtitles, and defect handoff pack.
 */
export async function 编译时间线(ctx, req = {}) {
  const projDir = resolveTargetDir(ctx, req.工程, path.join('交付', 'OpenFilm工程', '新建后期工程'), { writable: true });
  const timelinePath = path.join(projDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) throw new Error(`找不到 timeline.json: ${timelinePath}`);
  return withOpenFilmWriteLock(projDir, '编译', async () => {
    const tx = beginOpenFilmCompile(projDir, timelinePath);
    try { return await compileProject(ctx, req, projDir, timelinePath, tx); }
    finally { tx.finish(); }
  });
}

async function compileProject(ctx, req, projDir, timelinePath, tx) {
  const bins = resolveMediaBinaries(req._bins);
  const timeline = 读JSON(timelinePath);
  const formal = req.档位 === 'master';
  const handoffPrecheck = auditOpenFilmHandoff({ ctx, projDir, timeline, formal });
  if (handoffPrecheck.errors.length) throw new Error(handoffPrecheck.errors.join('；'));
  const writeFFmpegAsset = async (rel, args) => {
    const out = tx.working('work/' + rel);
    await runExec(bins.ffmpeg, typeof args === 'function' ? args(out) : [...args, out], { cwd: projDir, env: bins.env });
    return tx.copy(out, rel);
  };
  const hashStagedFile = rel => {
    const abs = tx.find(rel);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? 文件摘要(abs).sha256 : null;
  };
  const fps = Number(timeline.fps || 24);
  const width = Number(timeline.width || 1920);
  const height = Number(timeline.height || 1080);
  const manifestPath = path.join(projDir, '.pipeline-cache', 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? 读JSON(manifestPath) : {};
  const mediaDigest = computeTimelineMediaDigest(projDir, timeline, ctx?.dir);
  const staleManifest = (manifest.lastTimelineSha256 && manifest.lastTimelineSha256 !== tx.timelineHash)
    || (manifest.lastMediaDigest && manifest.lastMediaDigest !== mediaDigest);
  if (formal && staleManifest) throw new Error('时间线或原片已变化，请先重新标准化再编译母版。');
  const resolvedRefs = staleManifest ? {} : manifest.resolvedRefs ?? {};
  const resolvedVideos = resolvedRefs.videos ?? {};
  const resolvedAudios = resolvedRefs.audios ?? {};
  const checkedNormPaths = new Map();
  function normalizedPath(ref) {
    if (!ref?.outputRel) return null;
    const absolute = path.join(projDir, ref.outputRel);
    if (!fs.existsSync(absolute)) return null;
    if (ref.outputSha256) {
      if (!checkedNormPaths.has(absolute)) checkedNormPaths.set(absolute, 文件摘要(absolute).sha256);
      if (checkedNormPaths.get(absolute) !== ref.outputSha256) {
        if (formal) throw new Error(`标准化产物 ${ref.outputRel} 内容已变更，请先重新标准化。`);
        return null;
      }
    }
    return absolute;
  }

  // Ensure static bold font is synced into project fonts/
  const fontSrc = findStaticNotoBoldFont(null, ctx.dir, projDir);
  const fontRel = fontSrc ? tx.copy(fontSrc, OPENFILM_BOLD_FONT_REL) : OPENFILM_BOLD_FONT_REL;
  const fontPath = tx.find(fontRel);
  const hasFont = fs.existsSync(fontPath) && fs.statSync(fontPath).size > 0;
  const fontRenderRel = path.relative(projDir, fontPath).replaceAll('\\', '/');

  const keepAssetRels = new Set();
  const keepPageRels = new Set();
  const declaredOverrides = new Map();
  const registerOverrides = (id, overrides) => {
    if (overrides !== undefined) declaredOverrides.set(id, overrides);
  };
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
    const vEntryAbs = normalizedPath(vRef);
    const rawVideoAbs = shot.video?.src ? path.resolve(projDir, shot.video.src) : null;
    const useVideoAbs = vEntryAbs ?? rawVideoAbs;
    const usedNormVideo = Boolean(vEntryAbs && useVideoAbs === vEntryAbs);

    const aKey = shot.voice?.id || `${shot.id}_voice`;
    const aRef = resolvedAudios[aKey];
    const aEntryAbs = normalizedPath(aRef);
    const rawAudioAbs = shot.voice?.src ? path.resolve(projDir, shot.voice.src) : null;
    const useAudioAbs = aEntryAbs ?? rawAudioAbs;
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
    let adjIn = 0;
    let videoAvailDur = 0;
    let videoExists = Boolean(useVideoAbs && fs.existsSync(useVideoAbs));
    if (videoExists) {
      vProbeDur = (usedNormVideo ? vRef?.duration : null) ?? probeMedia(bins.ffprobe, useVideoAbs, bins.env).duration;
      adjIn = Math.max(0, (rawIn - sourceOffset) * timeScale);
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
    // 兼容 3 位小数写法的帧边界取整误差（±0.5ms 单端 / ±1.0ms 双端）：若底层媒体真实够长且仅差 <= 1.1ms，保持目标整帧数不丢 1 帧
    const snapNearFrameBoundary = (
      shot.video?.out !== undefined
      && Math.abs((roundedFrames / fps) - rawTargetDur) <= 0.0011
      && (adjIn + roundedFrames / fps) <= vProbeDur + 0.0011
    );
    const durationFrames = (
      !hasExplicitDur
      && !audioExists
      && videoExists
      && shot.video?.speed === undefined
      && !snapNearFrameBoundary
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
      if (shot.video?.speed === undefined && neededSpeed < 1.0 && Math.abs(neededSpeed - 1.0) > 0.001) {
        speed = Number(neededSpeed.toFixed(4));
      }
      if (speed < 0.80 && (shot.video?.retime || timeline.retime) !== 'optical_flow') {
        compileWarnings.push(`慢镜提示 (${shot.id}): speed=${speed.toFixed(3)} < 0.80，已保留原片，建议原帧步进或重拍（retime: "optical_flow" 仅限历史 25→24fps 非突变段）`);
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
        hasFont,
        fontRenderRel,
        tx,
        writeFFmpegAsset,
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
        writeFFmpegAsset,
      });
      assetRel = baseVid.outRel;
      absVideoPath = baseVid.outAbs;
      keepAssetRels.add(assetRel);

      const bgAbs = path.resolve(projDir, shot.parallax.bgSrc);
      if (!fs.existsSync(bgAbs)) throw new Error(`找不到 parallax 底图: ${bgAbs}`);
      const bgRel = tx.copy(bgAbs, `assets/px_${shot.id}_bg${path.extname(bgAbs)}`);
      keepAssetRels.add(bgRel);

      let fgRel = null;
      if (shot.parallax.fgSrc) {
        const fgAbs = path.resolve(projDir, shot.parallax.fgSrc);
        if (fs.existsSync(fgAbs)) {
          fgRel = tx.copy(fgAbs, `assets/px_${shot.id}_fg${path.extname(fgAbs)}`);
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
      assetRel = tx.copy(useVideoAbs, `assets/clip_${shot.id}.mp4`);
      absVideoPath = path.join(projDir, assetRel);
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
    const rawReplaceWindows = [];
    for (const rw of (Array.isArray(shot.video?.replaceWindows) ? shot.video.replaceWindows : [])) {
      const nw = normalizeRelWin(rw);
      if (nw) rawReplaceWindows.push(nw);
    }
    if (shot.voice?.replaceWindow) {
      const nw = normalizeRelWin(shot.voice.replaceWindow);
      if (nw) rawReplaceWindows.push(nw);
    }
    rawReplaceWindows.sort((a, b) => a.start - b.start || a.end - b.end);
    const shotReplaceWindows = [];
    for (const rw of rawReplaceWindows) {
      const last = shotReplaceWindows.at(-1);
      if (last && rw.start <= last.end + 1e-4) {
        last.end = Math.max(last.end, rw.end);
      } else {
        shotReplaceWindows.push({ ...rw });
      }
    }

    const mergedGrade = mode === 'direct' ? mergeShotGrade(timeline.postGrade, shot.grade) : null;
    const normImpact = mode === 'direct' ? normalizeImpactSpec(shot.impact, { fps, durationFrames }) : null;
    registerOverrides(shot.id, shot.video?.overrides);
    const protectedWindows = (channel, explicit) => {
      const approved = (timeline.beatBindings ?? []).filter(binding => binding.clipId === shot.id && binding.channel === channel)
        .map(binding => binding.sourceWindowSec);
      const mapped = [...(Array.isArray(explicit) ? explicit : []), ...approved]
        .map(win => Array.isArray(win) ? win : [win?.start, win?.end])
        .filter(([a, b]) => Number.isFinite(a + b) && b > a)
        .map(win => win.map(sec => (sec - sourceOffset) * timeScale));
      return [...new Map(mapped.map(win => [win.join(','), win])).values()];
    };
    const protectedAudioWindows = protectedWindows('sound', shot.video?.protectedAudioWindows);
    const protectedPictureWindows = protectedWindows('picture', shot.video?.protectedPictureWindows);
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
      sourceDurationSec: vProbeDur > 0 ? vProbeDur : undefined,
      sourceVideoPath: mode === 'direct' ? useVideoAbs : tx.find(assetRel),
      sourceOffset,
      timeScale,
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
      ...(shot.video?.audioLeadFrames !== undefined ? { audioLeadFrames: Number(shot.video.audioLeadFrames) } : {}),
      ...(shot.video?.audioTailFrames !== undefined ? { audioTailFrames: Number(shot.video.audioTailFrames) } : {}),
      ...(protectedAudioWindows.length ? { protectedAudioWindows } : {}),
      ...(protectedPictureWindows.length ? { protectedPictureWindows } : {}),
      ...(shot.video?.audioFadeIn !== undefined ? { audioFadeIn: Number(shot.video.audioFadeIn) } : {}),
      ...(shot.video?.audioFadeOut !== undefined ? { audioFadeOut: Number(shot.video.audioFadeOut) } : {}),
      ...(shot.video?.audioPreset ? { audioPreset: String(shot.video.audioPreset) } : {}),
      ...(shot.video?.audioPan !== undefined ? { audioPan: Number(shot.video.audioPan) } : {}),
      ...(shot.video?.audioAf ? { audioAf: String(shot.video.audioAf) } : {}),
      ...(shot.video?.audioReverb ?? shot.video?.reverb ? { audioReverb: shot.video.audioReverb ?? shot.video.reverb } : {}),
      ...(shot.video?.replaceFadeMs !== undefined ? { replaceFadeMs: Number(shot.video.replaceFadeMs) } : {}),
      ...(shot.video?.replaceFloorVolume !== undefined ? { replaceFloorVolume: Number(shot.video.replaceFloorVolume) } : {}),
      ...(shot.video?.duckTrigger !== undefined ? { duckTrigger: Boolean(shot.video.duckTrigger) } : {}),
      ...(shot.video?.antiClick !== undefined ? { antiClick: Boolean(shot.video.antiClick) } : {}),
      ...(shot.video?.antiClickMs !== undefined ? { antiClickMs: Number(shot.video.antiClickMs) } : {}),
      ...(mergedGrade ? { grade: mergedGrade } : {}),
      ...(shot.fitMode ?? timeline.fitMode ? { fitMode: String(shot.fitMode ?? timeline.fitMode) } : {}),
      ...(mode === 'direct' && shot.reframe ? { reframe: shot.reframe } : {}),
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
      const voiceRel = tx.copy(useAudioAbs, `assets/aud_${shot.id}_vo${voiceExt}`);
      const voiceDst = path.join(projDir, voiceRel);
      keepAssetRels.add(voiceRel);
      solvedShots[solvedShots.length - 1].voiceRel = voiceRel;
      solvedShots[solvedShots.length - 1].voiceAbs = voiceDst;

      const offsetSec = Number(shot.voice?.offsetSec ?? padPre);
      const voiceAt = Math.max(0, Number((at + offsetSec).toFixed(6)));
      const secName = resolveVoiceSection(shot.voice?.track);
      registerOverrides(shot.voice?.id || `vo_${shot.id}`, shot.voice?.overrides);
      audioEvents.push({
        id: shot.voice?.id || `vo_${shot.id}`,
        section: secName,
        srcRel: voiceRel,
        absPath: voiceDst,
        rawAudioAbs,
        sourceOffset: usedNormAudio ? Number(shot.voice?.in ?? 0) : 0,
        timeScale: usedNormAudio ? 1 / voiceSourceSpeed : 1,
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
        ...(shot.voice?.reverb ? { reverb: shot.voice.reverb } : {}),
        ...(shot.voice?.pan !== undefined ? { pan: Number(shot.voice.pan) } : {}),
        ...(shot.voice?.af ? { af: String(shot.voice.af) } : {}),
        ...(shot.voice?.duckTrigger !== undefined ? { duckTrigger: Boolean(shot.voice.duckTrigger) } : {}),
        ...(shot.voice?.antiClick !== undefined ? { antiClick: Boolean(shot.voice.antiClick) } : {}),
        ...(shot.voice?.antiClickMs !== undefined ? { antiClickMs: Number(shot.voice.antiClickMs) } : {}),
      });

      if (shot.voice?.text || shot.voice?.zhText || shot.voice?.zhSubtitle) {
        const autoSubStyle = /系统|system|宇宙|cosmic/iu.test(String(shot.voice.style || shot.voice.track || ''))
          ? 'system'
          : (/内心|OS/i.test(shot.voice.style || '') ? 'inner' : 'main');
        autoSubs.push({
          start: voiceAt,
          end: Number((voiceAt + voiceDur).toFixed(6)),
          text: String(shot.voice.zhText ?? shot.voice.zhSubtitle ?? shot.voice.text),
          style: autoSubStyle,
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
  // 预构造连续严格单调分段线性时码映射锚点：消除跨转场切点时阶跃跳变造成 end < start 字幕蒸发或前后句乱序重叠
  const transitionPiecewiseKnots = (() => {
    if (totalTransitionOverlapFrames <= 0 || solvedShots.length < 2) return null;
    const knots = [[0, 0]];
    for (let i = 1; i < solvedShots.length; i++) {
      const prev = solvedShots[i - 1];
      const cur = solvedShots[i];
      const ov = Number(cur.transitionIn?.durationSec || 0);
      if (!(ov > 1e-5)) continue;
      const uCut = Number(cur.unshiftedAt ?? cur.at);
      const prevShift = Number(prev.cumShiftSec || 0);
      const curShift = Number(cur.cumShiftSec || 0);
      const halfSpan = Math.min(ov, (prev.duration || ov) * 0.48, (cur.duration || ov) * 0.48);
      const uPre = Math.max(knots.at(-1)[0] + 1e-5, uCut - halfSpan);
      const uPost = Math.max(uPre + 1e-5, uCut + halfSpan);
      const yPre = Math.max(knots.at(-1)[1], uPre - prevShift);
      const yPost = Math.max(yPre + 1e-5, uPost - curShift);
      knots.push([uPre, yPre], [uPost, yPost]);
    }
    const lastShot = solvedShots.at(-1);
    const uEnd = Number(lastShot?.unshiftedEndAt ?? totalDuration) + 3600;
    const lastShift = Number(lastShot?.cumShiftSec || 0);
    knots.push([Math.max(knots.at(-1)[0] + 1, uEnd), Math.max(knots.at(-1)[1] + 0.5, uEnd - lastShift)]);
    return knots;
  })();

  const shiftAbsoluteTimestamp = (rawSec, itemOptIn = false) => {
    if (!Number.isFinite(rawSec) || totalTransitionOverlapFrames <= 0) return rawSec;
    if (!compensateAbsForTr && !itemOptIn) {
      if (rawSec >= firstTransitionUnshiftedAt - 1e-4) unanchoredPostTransitionCount++;
      return rawSec;
    }
    if (!transitionPiecewiseKnots || rawSec <= 0) return Math.max(0, rawSec);
    for (let k = 1; k < transitionPiecewiseKnots.length; k++) {
      const [x0, y0] = transitionPiecewiseKnots[k - 1];
      const [x1, y1] = transitionPiecewiseKnots[k];
      if (rawSec <= x1 || k === transitionPiecewiseKnots.length - 1) {
        const t = x1 > x0 ? (rawSec - x0) / (x1 - x0) : 0;
        return Math.max(0, Number((y0 + t * (y1 - y0)).toFixed(6)));
      }
    }
    return Math.max(0, rawSec);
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
    vo_main: 'track_vo_main',
    voice: 'track_vo_main',
    track_vo_main: 'track_vo_main',
    vo_system: 'track_vo_system',
    track_vo_system: 'track_vo_system',
    vo_cosmic: 'track_vo_cosmic',
    track_vo_cosmic: 'track_vo_cosmic',
    danmakuVoices: 'track_vo_danmaku',
    danmakuvoices: 'track_vo_danmaku',
    vo_danmaku: 'track_vo_danmaku',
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
  const usedTrackAssetRels = new Set();
  const danmakuVoices = [];
  for (const [bucket, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (let itemIdx = 0; itemIdx < (items || []).length; itemIdx++) {
      const item = items[itemIdx];
      if (!item?.src) continue;
      const aRef = resolvedAudios[item.id || `${bucket}_${itemIdx}_${item.src}`]
        || resolvedAudios[item.id || `${bucket}_${item.src}`];
      const aEntryAbs = normalizedPath(aRef);
      const rawAbs = path.resolve(projDir, item.src);
      const useAbs = aEntryAbs ?? rawAbs;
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
      const baseAssetKey = item.id ? `${bucket}_${safeId}` : `${bucket}_${itemIdx}_${safeId}`;
      let rel = `assets/${baseAssetKey}${itemExt}`;
      let dupSeq = 2;
      while (usedTrackAssetRels.has(rel)) {
        rel = `assets/${baseAssetKey}_${dupSeq++}${itemExt}`;
      }
      usedTrackAssetRels.add(rel);
      rel = tx.copy(useAbs, rel);
      const dst = path.join(projDir, rel);
      keepAssetRels.add(rel);

      const inferredBucketSection = (() => {
        for (const cand of [bucket, item.section, item.kind, item.role]) {
          const key = String(cand || '').trim();
          if (!key) continue;
          if (bucketToSection[key]) return bucketToSection[key];
          if (bucketToSection[key.toLowerCase()]) return bucketToSection[key.toLowerCase()];
        }
        const hint = `${item.section || ''} ${item.kind || ''} ${item.role || ''} ${item.id || ''}`.toLowerCase();
        if (/danmaku|vo_dm|弹幕/u.test(hint)) return 'track_vo_danmaku';
        if (/vo_cosmic|cosmic/u.test(hint)) return 'track_vo_cosmic';
        if (/vo_sys|system_vo|系统音/u.test(hint)) return 'track_vo_system';
        if (/bgm|music|配乐/u.test(hint)) return 'track_bgm';
        if (/amb|环境/u.test(hint)) return 'track_ambience';
        if (/(?:^|[\s._-])(?:vo(?:_[a-z0-9]+)?|voice|dialog|speech)|人声|对白/u.test(hint)) return 'track_vo_main';
        return 'track_sfx';
      })();
      const section = item.track ? resolveVoiceSection(item.track) : inferredBucketSection;
      if (section === 'track_vo_danmaku') {
        danmakuVoices.push({
          id: item.id || safeId, commentId: item.commentId, speaker: item.speaker,
          absPath: useAbs, at: resolvedAt, in: aIn, out: aOut, speed: aSpeed, volume: Number(item.volume ?? 1),
        });
      }
      registerOverrides(item.id || safeId, item.overrides);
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
        rawAudioAbs: rawAbs,
        sourceOffset: usedNorm ? Number(item.in ?? 0) : 0,
        timeScale: usedNorm ? 1 / sourceSpeed : 1,
        at: resolvedAt,
        in: Number(aIn.toFixed(6)),
        out: Number(aOut.toFixed(6)),
        duration: effDur,
        speed: aSpeed,
        sourceSpeed,
        ...(anchorId ? { anchorShotId: anchorId } : {}),
        ...(item.syncShotId ? { syncShotId: String(item.syncShotId).trim() } : {}),
        ...(item.offsetSec !== undefined ? { offsetSec: Number(item.offsetSec) } : {}),
        ...((item.bridgeOk || item.jlBridge || item.allowDrift) ? { bridgeOk: true } : {}),
        volume: Number(item.volume ?? 1),
        ...(item.fadeIn !== undefined ? { fadeIn: Number(item.fadeIn) } : {}),
        ...(item.fadeOut !== undefined ? { fadeOut: Number(item.fadeOut) } : {}),
        ...(item.preset ? { preset: String(item.preset) } : {}),
        ...(item.reverb ? { reverb: item.reverb } : {}),
        ...(item.pan !== undefined ? { pan: Number(item.pan) } : {}),
        ...(item.af ? { af: String(item.af) } : {}),
        ...((item.duckTrigger ?? item.duck) !== undefined ? { duckTrigger: Boolean(item.duckTrigger ?? item.duck) } : {}),
        ...(item.antiClick !== undefined ? { antiClick: Boolean(item.antiClick) } : {}),
        ...(item.antiClickMs !== undefined ? { antiClickMs: Number(item.antiClickMs) } : {}),
      });
    }
  }

  // Resolve shot-relative HUD bindings (`shot.hud` + `anchorShotId`/`offsetSec` + legacy `shotId`/`offsetAt`)
  const resolveCueWindow = (cue, fallbackShotId, overlayType, fallbackUsesAnchor, ovLabel) =>
    resolveOpenFilmCueWindow(cue, {
      fallbackShotId, overlayType, fallbackUsesAnchor, ovLabel,
      lookupShot: id => shotById.get(id), lookupAnchorShot, shiftAbsoluteTimestamp,
    });

  const hudDefaults = 读取项目同步规则(ctx?.dir)?.hudDefaults || {};
  const rawOverlays = addOrbitDebuts([...(timeline.overlays || []), ...collectOpenFilmInlineOverlays(timeline)], timeline, hudDefaults);
  const overlaysInput = rawOverlays.map((raw, index) => {
    const ov = !raw.id && (raw.type === 'live_hud' || raw.type === 'loc_badge' || raw.type === 'char_badge')
      ? { ...raw, id: `ov_${raw.type}_${index + 1}` }
      : raw;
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
            const end = c.endAnchorShotId
              ? Math.max(0, Number((lookupAnchorShot(c.endAnchorShotId, `${ovLabel} comment 结束`).endAt + Number(c.offsetEnd ?? 0)).toFixed(6)))
              : Number.isFinite(toFiniteOpt(c.end)) ? shiftAbsoluteTimestamp(Number(c.end), Boolean(c.compensateTransitionShift)) : undefined;
            const comment = end === undefined ? c : { ...c, end };
            if (c.anchorShotId) {
              const cShot = lookupAnchorShot(c.anchorShotId, `${ovLabel} comment`);
              const relAt = Number(c.offsetSec ?? c.offsetAt ?? 0);
              return { ...comment, at: Math.max(0, Number((cShot.at + relAt).toFixed(6))) };
            }
            const rawCommentAt = toFiniteOpt(c.at);
            if (Number.isFinite(rawCommentAt)) {
              return { ...comment, at: shiftAbsoluteTimestamp(rawCommentAt, Boolean(c.compensateTransitionShift)) };
            }
            const cShot = c.shotId ? shotById.get(c.shotId) : wShot;
            const anchor = Number.isFinite(rw.start) ? rw.start : (cShot?.at ?? 0);
            const relAt = Number(c.offsetSec ?? c.offsetAt ?? 0);
            return { ...comment, at: Math.max(0, Number((anchor + relAt).toFixed(6))) };
          });
          return { ...rw, comments };
        }),
      };
    }
    if (ov.type === 'sys_bar' || ov.type === 'loc_badge' || ov.type === 'char_badge') {
      return {
        ...ov,
        cues: (ov.cues || []).map(c => {
          if (usesOrbit(ov, hudDefaults)) {
            const autoLength = c.end == null && c.duration == null && c.durationSec == null && c.endShot == null
              && c.endAnchorShotId == null && c.offsetEnd == null && c.offsetOut == null && !c.followShotEnd;
            const bound = c.shotId || c.anchorShotId || ovFallbackId;
            c = { ...(bound && !c.allowCrossShot ? { clampToShotEnd: true } : {}), ...c,
              ...(autoLength ? { duration: ov.duration ?? 2.5 } : {}) };
          }
          return resolveCueWindow(c, ovFallbackId, ov.type, ovUsesAnchor, ovLabel);
        }),
      };
    }
    if (ov.type === 'legacy_reference' && ov.anchorShotId) {
      const rw = resolveCueWindow(ov, ov.anchorShotId, 'legacy_reference', true, ovLabel);
      return { ...rw, at: Number.isFinite(rw.start) ? rw.start : Number(ov.at || 0) };
    }
    return ov;
  });

  const locBadgeCues = [];
  const charBadgeCues = [];
  for (const ov of overlaysInput) {
    if (ov.type === 'loc_badge') {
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
    } else if (ov.type === 'char_badge') {
      const defSide = String(ov.side || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left';
      for (let cIdx = 0; cIdx < (ov.cues || []).length; cIdx++) {
        const c = ov.cues[cIdx];
        const sVal = toFiniteOpt(c.start);
        const eVal = toFiniteOpt(c.end);
        if (!Number.isFinite(sVal) || !Number.isFinite(eVal)) continue;
        const name = String(c.name || c.text || '').trim();
        const role = String(c.role ?? c.title ?? c.subLabel ?? '').trim();
        charBadgeCues.push({
          overlayId: ov.id || 'char_badge',
          id: c.id || `${ov.id || 'char'}_${cIdx + 1}`,
          name,
          role,
          text: role ? `${name} · ${role}` : name,
          side: String(c.side || defSide).trim().toLowerCase() === 'right' ? 'right' : 'left',
          y: Number.isFinite(Number(c.y ?? ov.y)) ? Number(c.y ?? ov.y) : 684,
          start: sVal,
          end: eVal,
          anchorShotId: c.anchorShotId ?? c.startShot ?? c.shotId ?? ov.anchorShotId ?? ov._boundShotId ?? null,
          endAnchorShotId: c.endAnchorShotId ?? c.endShot ?? null,
          allowCrossShot: Boolean(c.allowCrossShot),
        });
      }
    }
  }

  if (parallaxCues.length > 0) {
    overlaysInput.push({ id: 'ov_parallax_25d', type: 'parallax_25d', cues: parallaxCues });
  }

  const overlayPages = [];
  const overlayRenderSpecs = [];
  const hasTopRightHud = overlaysInput.some(ov => ov.type === 'live_hud' || ov.type === 'sys_bar');
  let orbitCount = 0;
  for (let i = 0; i < overlaysInput.length; i++) {
    const ov = overlaysInput[i];
    if (ov.type === 'legacy_reference' && ov.sourcePage) {
      const cleanSourcePage = String(ov.sourcePage).split('#')[0].split('?')[0];
      const srcPageAbs = path.resolve(projDir, cleanSourcePage);
      if (fs.existsSync(srcPageAbs)) {
        const pageId = ov.id || path.basename(srcPageAbs, '.html');
        registerOverrides(pageId, ov.overrides);
        let pageHtml = fs.readFileSync(srcPageAbs, 'utf8');

        const srcProjDir = path.dirname(path.dirname(srcPageAbs));
        const subRefRe = /(?:src|href|url)\s*\(\s*["']?([^"')#?]+)["']?\s*\)|(?:src|href)\s*=\s*["']([^"'#?]+)["']/giu;
        for (const rm of pageHtml.matchAll(subRefRe)) {
          const rawRef = (rm[1] ?? rm[2] ?? '').split('#')[0].split('?')[0].trim();
          if (!rawRef || /^(?:https?:|data:|javascript:|mailto:|#)/i.test(rawRef)) continue;
          const refAbs = path.resolve(path.dirname(srcPageAbs), rawRef);
          const relFromSrcProj = path.relative(srcProjDir, refAbs).replace(/\\/g, '/');
          if (fs.existsSync(refAbs) && fs.statSync(refAbs).isFile() && relFromSrcProj.startsWith('assets/')) {
            const copied = tx.copy(refAbs, relFromSrcProj);
            if (copied !== relFromSrcProj) {
              const to = path.posix.relative('pages', copied);
              pageHtml = pageHtml.replaceAll(rawRef, to);
            }
            keepAssetRels.add(copied);
          }
        }
        const pageRel = tx.write(`pages/${pageId}.html`, pageHtml);
        keepPageRels.add(pageRel);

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
    const hudStyle = ov.hudStyle ?? hudDefaults.hudStyle;
    const starTrack = usesOrbit(ov, hudDefaults);
    const clearHud = !starTrack && isClearGlassStyle(hudStyle) && width === 1920 && height === 1080
      && (ov.type === 'live_hud' || ov.type === 'loc_badge' || ov.type === 'char_badge');
    const glassBlur = ov.tuning?.backdropBlurPx ?? (clearHud ? 6.5 : undefined);
    let hudVoices;
    if (ov.type === 'live_hud') {
      if (clearHud) {
        // 正片从已解算音轨读发声区间。无语音的演示工程可显式给出样例时窗。
        hudVoices = danmakuVoices.length
          ? buildHudVoices(ov.windows || [], danmakuVoices, bins)
          : (Array.isArray(ov.hudVoices) ? ov.hudVoices : []);
      }
      htmlStr = renderLiveHudPage({
        ...hudDefaults, ...ov, hudStyle, ...(hudVoices ? { hudVoices } : {}),
        duration: totalDuration, fps, width, height,
      });
      windows = (ov.windows || []).map(w => ({
        start: Number(w.start),
        end: Number(w.end),
        backdropBlurPx: w.tuning?.backdropBlurPx ?? glassBlur,
      }));
    } else if (ov.type === 'sys_bar') {
      htmlStr = renderSysBarPage({ ...hudDefaults, ...ov, duration: totalDuration, fps, width, height });
      windows = (ov.cues || []).map(c => ({
        start: Number(c.start),
        end: Number(c.end),
        backdropBlurPx: c.tuning?.backdropBlurPx ?? ov.tuning?.backdropBlurPx,
      }));
    } else if (ov.type === 'loc_badge') {
      htmlStr = renderLocBadgePage({ ...ov, hudStyle, duration: totalDuration, fps, width, height });
      windows = (ov.cues || []).map(c => ({
        start: Number(c.start),
        end: Number(c.end),
        backdropBlurPx: c.tuning?.backdropBlurPx ?? glassBlur,
      }));
    } else if (ov.type === 'char_badge') {
      if (starTrack) {
        const bundle = compileOrbit(ctx.dir, ov, { duration: totalDuration, fps, width, height }, (src, name) => {
          const rel = tx.copy(src, 'assets/' + name);
          keepAssetRels.add(rel);
          return path.posix.relative('pages', rel);
        });
        htmlStr = bundle.html;
        const reports = charBadgeCues.filter(c => c.overlayId === ov.id);
        windows = bundle.cues.map(({ start, end, box }, index) => {
          Object.assign(reports[index], box, { start, end });
          return { start, end, backdropBlurPx: 0 };
        });
        for (const { at, volume, pcm } of bundle.sounds) {
          const id = 'ui_orbit_' + (++orbitCount);
          const rel = tx.write('assets/' + id + '.wav', pcm);
          keepAssetRels.add(rel);
          const duration = (pcm.length - 44) / (48000 * 6);
          audioEvents.push({ id, section: 'track_sfx_ui', srcRel: rel, absPath: path.join(projDir, rel),
            at, in: 0, out: duration, duration, speed: 1, volume, antiClick: false });
        }
      } else {
        htmlStr = renderCharBadgePage({ ...hudDefaults, ...ov, hudStyle, duration: totalDuration, fps, width, height });
        windows = (ov.cues || []).map(c => ({
          start: Number(c.start),
          end: Number(c.end),
          backdropBlurPx: c.tuning?.backdropBlurPx ?? glassBlur,
        }));
      }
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
    registerOverrides(pageId, ov.overrides);
    if (fontRel !== OPENFILM_BOLD_FONT_REL) htmlStr = htmlStr.replaceAll(OPENFILM_BOLD_FONT_REL, fontRel);
    if (htmlStr.includes('vendor/three.module.js') && fs.existsSync(THREE_VENDOR_DIR)) {
      const core = path.join(THREE_VENDOR_DIR, 'three.core.js');
      const vendor = path.join(THREE_VENDOR_DIR, 'three.module.js');
      if (fs.existsSync(core) && fs.existsSync(vendor)) {
        const relCore = tx.copy(core, 'pages/vendor/three.core.js');
        const module = fs.readFileSync(vendor, 'utf8').replaceAll('./three.core.js', './' + path.posix.basename(relCore));
        const relModule = tx.write('pages/vendor/three.module.js', module);
        htmlStr = htmlStr.replaceAll('vendor/three.module.js', path.posix.relative('pages', relModule));
        keepPageRels.add(relCore);
        keepPageRels.add(relModule);
      }
    }
    const pageRel = tx.write(`pages/${pageId}.html`, htmlStr);
    keepPageRels.add(pageRel);
    const dependencies = collectOpenFilmDependencies(projDir, `<iframe src="${escapeFilmAttr(pageRel)}"></iframe>`, { readFile: tx.read });
    dependencies.references.delete(pageRel);
    const dependencyHash = openFilmDependencyHash(dependencies.references, hashStagedFile);
    overlayPages.push({ id: pageId, src: pageRel, at: 0, pageHash: SHA(htmlStr), dependencyHash });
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
          dependencyHash,
          fps,
          ovBaseCfg,
          ...(clearHud ? {
            hudDefaults,
            hudVoices: hudVoices?.filter(v => winIntervalsOverlap(v.voice.at, v.voice.end, w.start, w.end)),
          } : {}),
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
      sfxSrc = ensureDefaultUiSfxWav(tx.working(`work/default_${cue.kind}_v2.wav`), cue.kind);
    }
    const rel = tx.copy(sfxSrc, `assets/${cue.id}.wav`);
    const dst = path.join(projDir, rel);
    keepAssetRels.add(rel);
    const dur = probeMedia(bins.ffprobe, sfxSrc, bins.env).duration;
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

  // Resolve V2 Cutaway B-Roll / reaction shots (overlay over V1 picture while keeping V1 main dialogue untouched)
  const resolvedCutaways = resolvedRefs.cutaways ?? {};
  const solvedCutaways = [];
  for (let ci = 0; ci < (timeline.cutaways || []).length; ci++) {
    const cw = timeline.cutaways[ci];
    const { id: cwRawKey, filmId: cwId, video: cwVideo } = timelineCutaway(cw, ci);
    if (!cwVideo?.src) continue;
    const cwRef = resolvedCutaways[cwRawKey];
    const cwNormAbs = normalizedPath(cwRef);
    const rawAbs = path.resolve(projDir, cwVideo.src);
    const useAbs = cwNormAbs ?? rawAbs;
    if (!fs.existsSync(useAbs)) {
      throw new Error(`V2 切镜 (${cwRawKey}) 找不到源视频文件: ${rawAbs}`);
    }
    registerOverrides(cwId, cwVideo.overrides ?? cw.overrides);
    const win = resolveCueWindow(cw, cw.anchorShotId ?? null, 'cutaway', Boolean(cw.anchorShotId), `V2切镜 ${cwId}`);
    const cwStart = Number.isFinite(win.start) ? win.start : Number(cw.at ?? 0);
    const cwProbe = probeMedia(bins.ffprobe, useAbs, bins.env);
    const usedNormCw = Boolean(cwNormAbs && useAbs === cwNormAbs);
    const cwOffset = usedNormCw ? Number(cwRef?.sourceOffset ?? cwRef?.trimStart ?? 0) : 0;
    const cwScale = usedNormCw ? Number(cwRef?.timeScale ?? 1) : 1;
    const cwIn = Math.max(0, Number((((Number(cwVideo.in ?? 0) - cwOffset) * cwScale)).toFixed(6)));
    const cwExplicitOut = cwVideo.out !== undefined
      ? Math.min(cwProbe.duration, Math.max(cwIn, (Number(cwVideo.out) - cwOffset) * cwScale))
      : cwProbe.duration;
    const cwSpeed = Math.max(0.25, Math.min(4, Number(cwVideo.speed ?? 1) || 1));
    const cwAvail = Math.max(0, cwExplicitOut - cwIn) / cwSpeed;
    const cwDurRaw = Number.isFinite(win.end) && win.end > cwStart
      ? (win.end - cwStart)
      : Number(cw.duration ?? cwAvail);
    const cwDurationFrames = Math.max(1, Math.round(Math.min(cwDurRaw, Math.max(0.04, totalDuration - cwStart)) * fps));
    const cwStartFrame = Math.max(0, Math.round(cwStart * fps));
    const cwSnappedStart = Number((cwStartFrame / fps).toFixed(6));
    const cwEndFrame = Math.min(totalFrames, cwStartFrame + cwDurationFrames);
    const cwActualDurationFrames = Math.max(1, cwEndFrame - cwStartFrame);
    const cwActualDuration = Number((cwActualDurationFrames / fps).toFixed(6));
    const cwEnd = Number((cwEndFrame / fps).toFixed(6));
    if (cwSnappedStart >= totalDuration - 1e-4 || cwActualDuration <= 0.02) continue;
    const cwRel = tx.copy(useAbs, `assets/cut_${cwId}${path.extname(useAbs) || '.mp4'}`);
    const cwDst = path.join(projDir, cwRel);
    keepAssetRels.add(cwRel);
    const cwGrade = mergeShotGrade(timeline.postGrade, cw.grade);
    const maxOutCap = Math.min(cwProbe.duration || (cwIn + cwActualDuration * cwSpeed), cwExplicitOut || Infinity);
    solvedCutaways.push({
      id: cwId,
      at: cwSnappedStart,
      endAt: cwEnd,
      startFrame: cwStartFrame,
      endFrame: cwEndFrame,
      duration: cwActualDuration,
      durationFrames: cwActualDurationFrames,
      assetRel: cwRel,
      absVideoPath: cwDst,
      rawVideoAbs: rawAbs,
      sourceOffset: cwOffset,
      timeScale: cwScale,
      clipIn: cwIn,
      clipOut: Number(Math.min(maxOutCap, cwIn + cwActualDuration * cwSpeed).toFixed(6)),
      speed: cwSpeed,
      ...(cwGrade ? { grade: cwGrade } : {}),
      ...(cw.fitMode ?? timeline.fitMode ? { fitMode: String(cw.fitMode ?? timeline.fitMode) } : {}),
      ...(cw.reframe ? { reframe: cw.reframe } : {}),
      ...(cw.transform ? { transform: cw.transform } : {}),
      ...(cw.fadeIn !== undefined ? { fadeIn: Number(cw.fadeIn) } : {}),
      ...(cw.fadeOut !== undefined ? { fadeOut: Number(cw.fadeOut) } : {}),
    });
  }

  // Resolve audioMix.silenceDrops anchorShotId + offsetSec -> absolute seconds
  let resolvedAudioMix = timeline.audioMix || null;
  if (resolvedAudioMix && Array.isArray(resolvedAudioMix.silenceDrops) && resolvedAudioMix.silenceDrops.length) {
    const resolvedDrops = resolvedAudioMix.silenceDrops.map((drop, dIdx) => {
      if (!drop || typeof drop !== 'object') return drop;
      if (drop.anchorShotId) {
        const anchor = lookupAnchorShot(drop.anchorShotId, `silenceDrop #${dIdx + 1}`);
        const offset = Number(drop.offsetSec ?? drop.offsetAt ?? 0);
        const at = Math.max(0, Number((anchor.at + offset).toFixed(6)));
        return { ...drop, at };
      }
      const rawAt = toFiniteOpt(drop.at ?? drop.start);
      if (Number.isFinite(rawAt)) {
        const shiftedAt = shiftAbsoluteTimestamp(rawAt, Boolean(drop.compensateTransitionShift));
        const rawEnd = toFiniteOpt(drop.end);
        const hasDur = Number.isFinite(toFiniteOpt(drop.duration ?? drop.durationSec));
        if (!hasDur && Number.isFinite(rawEnd) && rawEnd > rawAt) {
          const span = Number((rawEnd - rawAt).toFixed(6));
          return { ...drop, at: shiftedAt, end: Number((shiftedAt + span).toFixed(6)) };
        }
        return { ...drop, at: shiftedAt };
      }
      return drop;
    });
    resolvedAudioMix = { ...resolvedAudioMix, silenceDrops: resolvedDrops };
  }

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
  const overlaySectionHtml = overlayPages.map((page, i) => {
    const lane = i === 0 ? 'layer_overlays' : `layer_overlays_${i + 1}`;
    return `<section id="${lane}">\n  <iframe id="${escapeFilmAttr(page.id)}" src="${escapeFilmAttr(page.src)}" at="${Number(page.at ?? 0).toFixed(3)}"></iframe>\n</section>\n`;
  }).join('');
  const cutawayVideoHtml = solvedCutaways.length
    ? `\n<section id="track_v2_cutaways">\n${solvedCutaways.map(cw => {
        const spdAttr = Math.abs(cw.speed - 1) > 0.001 ? ` speed="${cw.speed}"` : '';
        return `  <video id="${escapeFilmAttr(cw.id)}" src="${escapeFilmAttr(cw.assetRel)}#t=${cw.clipIn.toFixed(3)},${cw.clipOut.toFixed(3)}" at="${cw.at.toFixed(3)}"${spdAttr} muted data-cutaway="true"></video>`;
      }).join('\n')}\n</section>`
    : '';
  const nativeTracks = await buildNativeShotTracks({
    solvedShots, fps, width, height, totalDuration, projDir, bins, keepAssetRels, keepPageRels, writeFFmpegAsset,
    writeGeneratedAsset: (rel, content) => tx.write(rel, content),
  });
  compileWarnings.push(...nativeTracks.warnings);

  const audioSectionsHtml = sectionOrder.map(sec => {
    const items = audioEvents.filter(a => a.section === sec);
    if (!items.length) return '';
    return `<section id="${sec}">\n${items.map(a => {
      const spdAttr = Math.abs((a.speed ?? 1) - 1) > 0.001 ? ` speed="${a.speed}"` : '';
      const faded = a.fadeIn !== undefined || a.fadeOut !== undefined;
      const fades = faded ? JSON.stringify([Number(a.fadeIn ?? 0), Number(a.fadeOut ?? 0)]) : '';
      const override = faded ? ` overrides="${escapeFilmAttr('[{"fade":' + fades + '}]')}" data-generated-fade="${escapeFilmAttr(fades)}"` : '';
      const syncAttr = a.syncShotId ? ` data-sync-shot="${escapeFilmAttr(a.syncShotId)}"` : '';
      const anchorAttr = a.anchorShotId ? ` data-anchor-shot="${escapeFilmAttr(a.anchorShotId)}"` : '';
      const offsetAttr = (a.offsetSec !== undefined && Number.isFinite(Number(a.offsetSec))) ? ` data-anchor-offset="${Number(a.offsetSec)}"` : '';
      const bridgeAttr = a.bridgeOk ? ' data-bridge-ok="true"' : '';
      return `  <audio id="${escapeFilmAttr(a.id)}" src="${escapeFilmAttr(a.srcRel)}#t=${a.in.toFixed(3)},${a.out.toFixed(3)}" at="${a.at.toFixed(3)}"${spdAttr} volume="${a.volume}"${syncAttr}${anchorAttr}${offsetAttr}${bridgeAttr}${override}></audio>`;
    }).join('\n')}\n</section>`;
  }).filter(Boolean).join('\n');

  const filmHtml = applyDeclaredOpenFilmOverrides(`<!doctype html>
<html data-fps="${fps}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${width}, height=${height}">
<title>${escapeFilmAttr(timeline.title || timeline.episodeId || 'OpenFilm工程')}</title>
${nativeTracks.styleHtml}
</head>
<body>
${overlaySectionHtml}${nativeTracks.impactHtml}${cutawayVideoHtml}${nativeTracks.pictureHtml}
${nativeTracks.audioHtml}${audioSectionsHtml}
</body>
</html>
`, declaredOverrides);
  const oldPlanText = tx.read('.pipeline-cache/compiled_plan.json');
  let previousBaseline;
  let sameTimeline = false;
  try {
    const oldPlan = oldPlanText ? JSON.parse(oldPlanText) : null;
    previousBaseline = oldPlan?.nativeClipBaseline;
    sameTimeline = Boolean(oldPlan?.timelineSha256 && oldPlan.timelineSha256 === tx.timelineHash);
  } catch { compileWarnings.push('旧编译计划无法读取，保留可识别的 Studio 手工属性'); }
  const nativeById = new Map(nativeTracks.nativeAudioEvents.map(event => [event.id, event]));
  const mergedFilm = mergeOpenFilmDocument(tx.previous, filmHtml, {
    previousBaseline,
    sameTimeline,
    protectedPaths: tx.protectedPaths,
    readPage: rel => tx.read(decodeURIComponent(rel)),
    manualAudioBinding: (old, next) => {
      const event = nativeById.get(next.id);
      const span = openFilmClipSpan(old);
      if (!event || !Number.isFinite(span.at + span.duration) || span.at < 0 || span.duration <= 0
        || span.at + span.duration > totalDuration + 1 / fps || span.in < 0
        || (span.src !== next.attrs.src.split('#')[0] && !tx.protectedPaths.has(span.src))) return false;
      const abs = tx.find(span.src);
      if (!fs.existsSync(abs) || 文件摘要(abs).sha256 !== event.sourceSha) return false;
      const input = probeMedia(bins.ffprobe, abs, bins.env);
      if (span.out > input.duration + 1 / fps) return false;
      const shot = shotById.get(event.sourceShotId);
      return !(shot?.protectedAudioWindows ?? []).some(([start, end]) => start < event.out && event.in < end
        && (span.in > Math.max(start, event.in) + 0.001 || span.out < Math.min(end, event.out) - 0.001
          || span.speed > 1.05 + 0.001 || span.muted));
    },
  });
  const finalMergedHtml = mergedFilm.html;
  tx.write('film.html', finalMergedHtml, { resource: false });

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
    const hostAlreadyTwoLines = overlappingHost && String(overlappingHost.text || '').includes('\\N');
    const routeAsTopSignNote = reqCue.kind === '特定外文标识' && Boolean(overlappingHost);
    if (overlappingHost && normalizeSubtitleMatchText(overlappingHost.text) && !hostAlreadyTwoLines && !routeAsTopSignNote) {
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
        style: routeAsTopSignNote ? 'sign_note' : 'main',
      });
    }
  }
  const shotCutPoints = solvedShots.slice(1).filter(s => !s.transitionIn).map(s => s.at);
  const effectiveSubHygieneOpts = timeline.subtitleOptions || null;
  const rawBottomSubs = baseSubs.filter(s => s.style !== 'sign_note').sort((a, b) => a.start - b.start);
  const rawTopSignSubs = baseSubs.filter(s => s.style === 'sign_note').sort((a, b) => a.start - b.start);
  const sanitizedBottomSubs = sanitizeSubtitlesForProHygiene(rawBottomSubs, {
    cutPoints: shotCutPoints,
    fps,
    options: effectiveSubHygieneOpts,
  });
  const sanitizedTopSignSubs = sanitizeSubtitlesForProHygiene(rawTopSignSubs, {
    cutPoints: shotCutPoints,
    fps,
    options: effectiveSubHygieneOpts,
  });
  const finalSubs = [...sanitizedBottomSubs, ...sanitizedTopSignSubs].sort((a, b) => a.start - b.start);
  const exportsDir = path.join(projDir, 'exports');
  const epBase = timeline.episodeId || path.basename(projDir);
  const subtitleDir = formal || fs.existsSync(path.join(exportsDir, 'render_provenance.json')) ? '.pipeline-cache' : 'exports';
  const assRel = `${subtitleDir}/${epBase}_1080p_手机字幕.ass`;
  const vttRel = `${subtitleDir}/${epBase}_1080p_手机字幕.vtt`;
  const assFontFamily = fontSrc ? readAssFontFamily(fontSrc) : 'Noto Sans SC';
  const effectiveSubtitleStyle = effectiveSubtitleStyleOf(timeline, 读取项目同步规则(ctx?.dir));
  tx.write(
    assRel,
    buildAssContent(timeline.title || epBase, finalSubs, effectiveSubtitleStyle, { width, height, fontFamily: assFontFamily }),
    { resource: false },
  );
  tx.write(vttRel, buildVttContent(finalSubs), { resource: false });

  // Defect handoff pack (Markdown + CSV + JSON + clips + FCP7 XML + EDL)
  const defects = solvedShots.filter(s => s.mode === 'defect');
  const defectRel = `${subtitleDir}/defect_pack`;
  const defectDir = path.join(projDir, defectRel);

  for (const d of defects) {
    if (d.voiceRel && fs.existsSync(tx.find(d.voiceRel))) {
      const vExt = path.extname(d.voiceAbs) || '.wav';
      tx.copy(tx.find(d.voiceRel), `${defectRel}/clips/${d.id}_voice${vExt}`, { resource: false });
    }
    if (d.rawVideoAbs && fs.existsSync(d.rawVideoAbs)) {
      tx.copy(d.rawVideoAbs, `${defectRel}/clips/${d.id}_raw${path.extname(d.rawVideoAbs)}`, { resource: false });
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
  tx.write(`${defectRel}/defect_manifest.json`, JSON.stringify(defectManifest, null, 2) + '\n', { resource: false });
  const csvRows = ['shotId,atSec,endSec,durationSec,smpteIn,smpteOut,reason,voiceClip,rawVideoClip'];
  for (const d of defectManifest) {
    csvRows.push([d.shotId, d.atSec, d.endSec, d.durationSec, d.smpteIn, d.smpteOut, `"${d.reason.replace(/"/g, '""')}"`, d.voiceClip, d.rawVideoClip].join(','));
  }
  tx.write(`${defectRel}/defect_manifest.csv`, '\uFEFF' + csvRows.join('\n') + '\n', { resource: false });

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
  tx.write(`${defectRel}/人工兜底清单.md`, mdLines.join('\n') + '\n', { resource: false });
  tx.write(
    `${defectRel}/timeline_fcp7.xml`,
    buildFcp7Xml({ title: timeline.title || epBase, fps, width, height, totalFrames, solvedShots, audioClips: audioEvents, defects }),
    { resource: false },
  );
  tx.write(`${defectRel}/timeline.edl`, buildEdlContent(timeline.title || epBase, fps, solvedShots), { resource: false });

  // Persist compiled_plan.json for renderer
  const compiledPlan = {
    schemaVersion: '1.1',
    timelineSha256: tx.timelineHash,
    mediaDigest: computeTimelineMediaDigest(projDir, timeline, ctx?.dir, keepAssetRels),
    episodeId: epBase,
    title: timeline.title || epBase,
    fps,
    width,
    height,
    totalDuration,
    compileTier: formal ? 'master' : 'preview',
    totalFrames,
    loudnessTargetLufs: Number(timeline.loudnessTargetLufs ?? -14),
    audioMix: resolvedAudioMix,
    postGrade: timeline.postGrade || null,
    hasTopRightHud,
    assRel,
    vttRel,
    subtitleFontRel: fontSrc ? fontRel : null,
    solvedShots,
    solvedCutaways,
    audioEvents,
    nativeAudioEvents: nativeTracks.nativeAudioEvents,
    nativeClipBaseline: nativeClipBaseline(filmHtml, hashStagedFile),
    nativeCompile: {
      ...mergedFilm.report,
      filmSha256: SHA(finalMergedHtml),
      protectedPaths: [...tx.protectedPaths].sort(),
      remappedPaths: Object.fromEntries(tx.remappedPaths),
    },
    overlayPages,
    overlayRenderSpecs,
    locBadgeCues,
    charBadgeCues,
    subtitleCount: finalSubs.length,
    subtitles: finalSubs,
    editorialOverlays: overlaysInput.filter(overlay => overlay.type === 'live_hud'),
  };
  compiledPlan.editorialHandoff = auditOpenFilmHandoff({ ctx, projDir, timeline, plan: compiledPlan, html: finalMergedHtml, formal });
  if (compiledPlan.editorialHandoff.errors.length) throw new Error(compiledPlan.editorialHandoff.errors.join('；'));
  for (const shot of solvedShots) delete shot.sourceVideoPath;
  const compileIssues = [
    ...mergedFilm.report.unresolvedSelectors.map(issue => `OpenFilm 页内覆盖待修：${issue}`),
    ...mergedFilm.report.bindingConflicts.map(issue => `OpenFilm 手工原声绑定已失效：${issue}`),
  ];
  if (formal && mergedFilm.report.bindingConflicts.length) {
    throw new Error(`OpenFilm 手工原声绑定已失效：${mergedFilm.report.bindingConflicts.join('、')}`);
  }
  compileWarnings.push(...compileIssues);
  tx.write('.pipeline-cache/compiled_plan.json', JSON.stringify(compiledPlan, null, 2) + '\n', { resource: false });

  if (totalTransitionOverlapFrames > 0 && unanchoredPostTransitionCount > 0 && !compensateAbsForTr) {
    const cumSec = (totalTransitionOverlapFrames / fps).toFixed(3);
    compileWarnings.push(
      `叠化转场绝对时码偏移提示: 本集 transitionIn 累计重叠缩短时间轴 ${cumSec}s，发现 ${unanchoredPostTransitionCount} 处转场后事件使用未绑 anchorShotId 的绝对秒数（若按未叠化粗剪秒数填写，请改绑 anchorShotId + offsetSec 或在 timeline.json 顶层开启 compensateAbsoluteAtForTransitions: true）`,
    );
  }

  let qcWarnings = [];
  let qcReport = null;
  let skill;
  tx.commit({ validate: () => {
    if (!req.跳过体检) {
      qcReport = auditOpenFilmProjectDir(projDir, { tier: req.档位, ctx, bins });
      if (qcReport.状态 !== 'passed') throw new Error(`编译后 OpenFilm 体检未通过: ${qcReport.错误.join('；')}`);
      qcWarnings = qcReport.警告;
    }
    skill = syncOpenFilmProjectSkill(projDir);
  } });
  if (!cleanUnusedOpenFilmFiles(projDir, finalMergedHtml, keepAssetRels, keepPageRels, tx.protectedPaths)) {
    compileWarnings.push('Studio 在提交后保存了新版本，暂停清理旧素材。');
  }

  let studioOpen = null;
  let handoffPath = null;
  if (req.打开工作台) {
    studioOpen = await openOpenFilmStudio(bins, projDir);
    ({ handoffPath } = writeWorkbenchHandoff(projDir, {
      timelineSha256: tx.timelineHash,
      filmSha256: compiledPlan.nativeCompile.filmSha256,
      compileTier: formal ? 'master' : 'preview',
      studioOpened: studioOpen.opened,
    }));
  }

  const compileResult = {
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
    自动UI音效数: uiSfxCues.length + orbitCount,
    字幕条数: finalSubs.length,
    交接包目录: defectDir,
    OpenFilm合并: compiledPlan.nativeCompile,
    工程技能: skill,
    ...(studioOpen?.studioUrl ? { 工作台地址: studioOpen.studioUrl } : {}),
    ...(studioOpen ? { 工作台推送: studioOpen } : {}),
    ...(handoffPath ? { 送审凭据: handoffPath } : {}),
    体检警告: [...compileWarnings, ...uiWarnings, ...qcWarnings],
  };
  Object.defineProperties(compileResult, {
    _qcReport: { value: qcReport, enumerable: false },
    _filmSha256: { value: compiledPlan.nativeCompile.filmSha256, enumerable: false },
    _timelineSha256: { value: tx.timelineHash, enumerable: false },
    _mediaDigest: { value: compiledPlan.mediaDigest, enumerable: false },
    _tier: { value: formal ? 'master' : 'preview', enumerable: false },
  });
  return compileResult;
}
