import path from 'node:path';
import { 读取项目同步规则 } from '../存储.mjs';

export const DEFAULT_AI_NOTICE_TEXT = 'AI生成｜本片画面与声音由人工智能辅助生成';

const PLACEHOLDER_CREDIT_RE = /^(?:待填|<待填[^>]*>|【?待填[^】]*】?|TBD|TODO|未填|占位|待定)$/iu;
const DIALECT_OR_LYRIC_TAG_RE = /(?:\[|〔|【)\s*(?:方言|粤语|川渝话|东北话|闽南语|吴语|湘语|客家话|唱词|戏腔|民谣|外语|外文|英文|英语|日文|日语|韩文|法文|俄文|拉丁语)[^\]〕】]*(?:\]|〕|】)/iu;
const FOREIGN_SCRIPT_RE = /[\u3040-\u30FF]{2,}|[\uAC00-\uD7AF]{2,}|[\u0400-\u04FF]{2,}/u;
// 连续 >=2 个英文词（歌词/外文台词/外文标识），或整句无汉字且含 >=3 字母英文词（排除单个 35mm/1080p/VIP/HUD 技术缩写混在中文句内）
const MULTI_LATIN_WORDS_RE = /\b[A-Za-z]{2,}(?:['’][A-Za-z]+)?(?:\s+[A-Za-z]{2,}(?:['’][A-Za-z]+)?)+/u;
const SINGLE_LATIN_WORD_RE = /\b[A-Za-z]{3,}\b/u;
const HAN_CHAR_RE = /\p{Script=Han}/u;
// 方言生僻口语纯注音/未规范转写黑名单提示（如纯拼音缩写代汉字）
const NON_STANDARD_DIALECT_RAW_RE = /(?:\[方言原文未转写\]|\[未译外文\])/u;

export function formatAssTime(sec) {
  const totalCs = Math.max(0, Math.round(Number(sec || 0) * 100));
  const h = Math.floor(totalCs / 360000);
  const m = Math.floor((totalCs % 360000) / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * 识别当前时间线是否属于首集（需片头主创署名槽位）或末集（需片尾主创署名槽位）。
 * 注意：预告片/模板目录不自动强制按首集拦截，除非显式声明 isFirstEpisode / isFinale / credits。
 */
export function detectEpisodeCreditRole(timeline = {}, projDir = '') {
  const idText = [
    timeline?.episodeId,
    timeline?.episode,
    timeline?.title,
    projDir ? path.basename(projDir) : '',
  ].filter(Boolean).join(' ');

  const isTrailerOrTemplate = /(?:预告|trailer|模板|template)/iu.test(idText);

  let isFirstEpisode = false;
  if (timeline?.isFirstEpisode === true) {
    isFirstEpisode = true;
  } else if (timeline?.isFirstEpisode !== false && !isTrailerOrTemplate) {
    if (Number(timeline?.episodeIndex) === 1) {
      isFirstEpisode = true;
    } else if (/(?:^|[^0-9a-zA-Z])(?:EP0*1|第\s*0*1\s*集|S\d+E0*1)(?:[^0-9a-zA-Z]|_|$)/iu.test(idText)) {
      isFirstEpisode = true;
    }
  }

  let isFinale = false;
  if (timeline?.isFinale === true) {
    isFinale = true;
  } else if (timeline?.isFinale !== false && !isTrailerOrTemplate) {
    if (
      Number.isInteger(timeline?.episodeIndex)
      && Number.isInteger(timeline?.totalEpisodes)
      && timeline.totalEpisodes > 0
      && timeline.episodeIndex === timeline.totalEpisodes
    ) {
      isFinale = true;
    } else if (/(?:大结局|终章|完结篇|收官集|末集)/u.test(idText)) {
      isFinale = true;
    }
  }

  const explicitSlot = timeline?.credits?.slot || timeline?.compliance?.creditsSlot || null;
  let requiredCreditsSlot = null;
  if (explicitSlot === 'intro' || explicitSlot === 'outro') {
    requiredCreditsSlot = explicitSlot;
  } else if (isFirstEpisode) {
    requiredCreditsSlot = 'intro';
  } else if (isFinale) {
    requiredCreditsSlot = 'outro';
  }

  return { isFirstEpisode, isFinale, requiredCreditsSlot };
}

export function normalizeCreditItems(rawCredits, syncRuleCredits = null) {
  const source = rawCredits?.items
    ?? (Array.isArray(rawCredits) ? rawCredits : null)
    ?? (rawCredits && typeof rawCredits === 'object' && !('slot' in rawCredits) ? rawCredits : null)
    ?? syncRuleCredits
    ?? null;

  const list = [];
  if (Array.isArray(source)) {
    for (const item of source) {
      if (!item || typeof item !== 'object') continue;
      const role = String(item.role ?? item.职务 ?? '').trim();
      const name = String(item.name ?? item.姓名 ?? item.value ?? '').trim();
      if (role) list.push({ role, name: name || '待填' });
    }
  } else if (source && typeof source === 'object') {
    for (const [k, v] of Object.entries(source)) {
      if (['slot', 'start', 'end', 'duration'].includes(k)) continue;
      const role = String(k).trim();
      const name = String(v ?? '').trim();
      if (role) list.push({ role, name: name || '待填' });
    }
  }

  if (!list.some(x => /编剧/u.test(x.role))) {
    list.unshift({ role: '编剧', name: '待填' });
  }
  if (!list.some(x => /导演/u.test(x.role))) {
    const writerIdx = list.findIndex(x => /编剧/u.test(x.role));
    list.splice(writerIdx + 1, 0, { role: '导演', name: '待填' });
  }

  const hasPlaceholder = list.some(
    x => (/编剧|导演/u.test(x.role)) && (!x.name || PLACEHOLDER_CREDIT_RE.test(x.name)),
  );
  return { items: list, hasPlaceholder };
}

export function isPlaceholderCreditName(name) {
  const s = String(name ?? '').trim();
  return !s || PLACEHOLDER_CREDIT_RE.test(s);
}

/**
 * 统一解析本集 2026 后期三项合规配置（零占用编导注意力，缺省全自动补齐）。
 */
export function resolveComplianceConfig(timeline = {}, { projDir = '', syncRuleCredits = null, totalDuration = 4.0 } = {}) {
  const comp = (timeline?.compliance && typeof timeline.compliance === 'object') ? timeline.compliance : {};
  const enabled = comp.enabled !== false;
  const effDur = Math.max(0.5, Number(totalDuration) || 4.0);

  const explicitAiOverlay = (timeline?.overlays || []).find(o => o?.type === 'ai_notice') || null;
  const hasExplicitAiOverlay = Boolean(explicitAiOverlay);
  const aiNoticeEnabled = enabled && comp.aiNotice !== false && comp.autoAiNotice !== false;
  const aiNoticeText = String(explicitAiOverlay?.text || comp.aiNoticeText || DEFAULT_AI_NOTICE_TEXT).trim() || DEFAULT_AI_NOTICE_TEXT;
  const explicitAiCue = Array.isArray(explicitAiOverlay?.cues) && explicitAiOverlay.cues[0]
    && Number.isFinite(Number(explicitAiOverlay.cues[0].start))
    && Number.isFinite(Number(explicitAiOverlay.cues[0].end))
    ? {
        start: Number(Number(explicitAiOverlay.cues[0].start).toFixed(3)),
        end: Number(Number(explicitAiOverlay.cues[0].end).toFixed(3)),
      }
    : null;
  const aiNoticeWindow = explicitAiCue || { start: 0, end: Number(effDur.toFixed(3)) };

  const roleInfo = detectEpisodeCreditRole(timeline, projDir);
  const explicitCreditsOverlay = (timeline?.overlays || []).find(o => o?.type === 'credits_slot') || null;
  const hasExplicitCreditsOverlay = Boolean(explicitCreditsOverlay);
  const explicitCreditsObj = explicitCreditsOverlay?.items
    ? { slot: explicitCreditsOverlay.slot, items: explicitCreditsOverlay.items }
    : (timeline?.credits || comp.credits || null);
  const creditsEnabled = enabled
    && comp.creditsSlot !== false
    && (Boolean(roleInfo.requiredCreditsSlot) || Boolean(explicitCreditsObj) || hasExplicitCreditsOverlay);

  const rawSlot = explicitCreditsOverlay?.slot
    || timeline?.credits?.slot
    || (comp.creditsSlot === 'intro' || comp.creditsSlot === 'outro' ? comp.creditsSlot : null);
  const slot = rawSlot === 'intro' || rawSlot === 'outro'
    ? rawSlot
    : (roleInfo.requiredCreditsSlot || ((!roleInfo.isFirstEpisode && roleInfo.isFinale) ? 'outro' : 'intro'));

  const { items: creditItems, hasPlaceholder: hasPlaceholderCredits } = normalizeCreditItems(explicitCreditsObj, syncRuleCredits);
  const cardSpan = Math.min(4.0, effDur);
  const explicitCreditsCue = Array.isArray(explicitCreditsOverlay?.cues) && explicitCreditsOverlay.cues[0]
    && Number.isFinite(Number(explicitCreditsOverlay.cues[0].start))
    && Number.isFinite(Number(explicitCreditsOverlay.cues[0].end))
    ? {
        start: Number(Number(explicitCreditsOverlay.cues[0].start).toFixed(3)),
        end: Number(Number(explicitCreditsOverlay.cues[0].end).toFixed(3)),
      }
    : null;
  const creditsWindow = explicitCreditsCue || (slot === 'outro'
    ? { start: Number(Math.max(0, effDur - cardSpan).toFixed(3)), end: Number(effDur.toFixed(3)) }
    : {
        start: Number(Math.min(0.20, Math.max(0, effDur - cardSpan)).toFixed(3)),
        end: Number(Math.min(effDur, 0.20 + cardSpan).toFixed(3)),
      });

  return {
    enabled,
    aiNoticeEnabled,
    hasExplicitAiOverlay,
    aiNoticeText,
    aiNoticeWindow,
    creditsRequiredByRole: Boolean(roleInfo.requiredCreditsSlot),
    isFirstEpisode: roleInfo.isFirstEpisode,
    isFinale: roleInfo.isFinale,
    creditsEnabled,
    hasExplicitCreditsOverlay,
    creditsSlot: slot,
    creditItems,
    hasPlaceholderCredits,
    creditsWindow,
  };
}

/**
 * 生成用于 FFmpeg 原生高速烧录的合规叠层 ASS（同时覆盖纯净母版与手机字幕版，0 Chromium 启动开销）。
 */
export function buildComplianceAssContent({ title = 'Compliance', width = 1920, height = 1080, complianceResolved }) {
  if (!complianceResolved?.enabled) return '';
  const playW = Number.isFinite(Number(width)) && Number(width) > 0 ? Math.round(Number(width)) : 1920;
  const playH = Number.isFinite(Number(height)) && Number(height) > 0 ? Math.round(Number(height)) : 1080;
  const isVertical = playH > playW;

  // 16:9 挂右上公播安全角标位（避开左上 loc_badge 与底部硬字幕）；9:16 挂左上顶栏下方安全位（避开右侧 140px 点赞栏与底部 260px 文案区）
  const aiAlign = isVertical ? 7 : 9;
  const aiFontSize = isVertical ? 26 : 24;
  const aiMarginL = isVertical ? 40 : 48;
  const aiMarginR = isVertical ? 148 : 48;
  const aiMarginV = isVertical ? 104 : 32;

  const crFontSize = isVertical ? 34 : 32;
  const crMarginV = isVertical ? 176 : 86;

  const events = [];
  if (complianceResolved.aiNoticeEnabled) {
    const cleanAi = String(complianceResolved.aiNoticeText || DEFAULT_AI_NOTICE_TEXT)
      .replace(/\{/g, '｛')
      .replace(/\}/g, '｝');
    const w = complianceResolved.aiNoticeWindow;
    // 片头前 4s 醒目高对比展示，后续保持清晰可读安全角标直至集尾
    const introEnd = Math.min(w.end, w.start + 4.0);
    if (introEnd > w.start + 0.05) {
      events.push(`Dialogue: 5,${formatAssTime(w.start)},${formatAssTime(introEnd)},AiNoticeProminent,,0,0,0,,${cleanAi}`);
    }
    if (w.end > introEnd + 0.05) {
      events.push(`Dialogue: 5,${formatAssTime(introEnd)},${formatAssTime(w.end)},AiNoticeSteady,,0,0,0,,${cleanAi}`);
    }
  }

  if (complianceResolved.creditsEnabled && complianceResolved.creditItems?.length) {
    const cw = complianceResolved.creditsWindow;
    const text = complianceResolved.creditItems
      .map(it => `${it.role}：${it.name}`)
      .join('　｜　')
      .replace(/\{/g, '｛')
      .replace(/\}/g, '｝');
    if (cw.end > cw.start + 0.05) {
      events.push(`Dialogue: 6,${formatAssTime(cw.start)},${formatAssTime(cw.end)},CreditsBanner,,0,0,0,,${text}`);
    }
  }

  if (!events.length) return '';

  return [
    '[Script Info]',
    `Title: ${title} Compliance`,
    'ScriptType: v4.00+',
    `PlayResX: ${playW}`,
    `PlayResY: ${playH}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: AiNoticeProminent,Noto Sans SC,${aiFontSize},&H00F5FCFF,&H000000FF,&H6418100A,&H7818100A,-1,0,0,0,100,100,1.5,0,3,7,0,${aiAlign},${aiMarginL},${aiMarginR},${aiMarginV},1`,
    `Style: AiNoticeSteady,Noto Sans SC,${Math.max(20, aiFontSize - 2)},&H38F0FAFF,&H000000FF,&H9618100A,&HA818100A,-1,0,0,0,100,100,1.2,0,3,5,0,${aiAlign},${aiMarginL},${aiMarginR},${aiMarginV},1`,
    `Style: CreditsBanner,Noto Sans SC,${crFontSize},&H00FFFFFF,&H000000FF,&H581C120A,&H6E1C120A,-1,0,0,0,100,100,2.5,0,3,10,0,8,64,64,${crMarginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

function isForeignOrDialectText(text, meta = {}) {
  const s = String(text || '').trim();
  if (meta.dialect === true || meta.isDialect === true) return '方言台词/唱词';
  if (meta.isLyric === true && (meta.foreign === true || (meta.lang && !/^(?:zh|cmn|zh-cn|mandarin|普通话|国语)$/iu.test(String(meta.lang))))) {
    return '外文歌词';
  }
  if (meta.foreign === true || (meta.lang && !/^(?:zh|cmn|zh-cn|mandarin|普通话|国语)$/iu.test(String(meta.lang)))) {
    return meta.isLyric ? '外文歌词' : '外文台词';
  }
  if (meta.isLyric === true && DIALECT_OR_LYRIC_TAG_RE.test(s)) {
    return '方言/外文唱词';
  }
  if (!s) return null;
  if (DIALECT_OR_LYRIC_TAG_RE.test(s)) return '方言/唱词/外语标记台词';
  if (FOREIGN_SCRIPT_RE.test(s)) return '外文台词/歌词';
  if (MULTI_LATIN_WORDS_RE.test(s)) return '英文/外文歌词或短语';
  if (!HAN_CHAR_RE.test(s) && SINGLE_LATIN_WORD_RE.test(s)) return '纯外文词句';
  return null;
}

export function normalizeSubtitleMatchText(rawText) {
  return String(rawText ?? '')
    .replace(/\{[^}]*\}/gu, '')
    .replace(/\\N/gu, '')
    .replace(DIALECT_OR_LYRIC_TAG_RE, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
}

function toFiniteOptNum(v) {
  return (v === undefined || v === null || v === '') ? NaN : Number(v);
}

/**
 * 与 `编译与分流.mjs` 共用同一套外挂音频落点坐标解算：
 * 支持 `anchorShotId` / `shotId` + `offsetSec` / `offsetAt`、`endAnchorShotId` / `clampToShotEnd`、
 * `speed`、`(out - in) / speed`，并在存在已编译 `resolvedAudioEvents` 时优先使用精确落点。
 */
export function resolveTimelineAudioEventWindow(
  item,
  shotWindowById = new Map(),
  {
    bucket = '',
    index = 0,
    resolvedAudioById = null,
    shiftAbsoluteTimestamp = null,
  } = {},
) {
  if (!item || typeof item !== 'object') return null;
  const itemId = item.id ? String(item.id).trim() : '';
  if (itemId && resolvedAudioById && resolvedAudioById.has(itemId)) {
    const ev = resolvedAudioById.get(itemId);
    const s = Number(ev.at ?? ev.start ?? 0);
    const d = Number(ev.duration ?? (Number(ev.end ?? 0) - s));
    if (Number.isFinite(s) && Number.isFinite(d) && d > 0) {
      return { start: s, end: s + d, eventId: itemId };
    }
  }

  const explicitAnchor = item.anchorShotId ?? null;
  const rawAbsAt = toFiniteOptNum(item.at);
  const anchorId = explicitAnchor || (!Number.isFinite(rawAbsAt) ? (item.shotId ?? null) : null);

  let start = 0;
  if (anchorId) {
    const anchorWin = shotWindowById.get(anchorId);
    const anchorStart = Number.isFinite(anchorWin?.start) ? anchorWin.start : Number(anchorWin?.at ?? 0);
    const offsetSec = Number(item.offsetSec ?? item.offsetAt ?? 0);
    start = Math.max(0, Number((anchorStart + offsetSec).toFixed(6)));
  } else if (Number.isFinite(rawAbsAt)) {
    const shifted = typeof shiftAbsoluteTimestamp === 'function'
      ? shiftAbsoluteTimestamp(rawAbsAt, Boolean(item.compensateTransitionShift))
      : rawAbsAt;
    start = Math.max(0, shifted);
  }

  const spd = Number(item.speed ?? 1) || 1;
  const rawSpan = (item.out !== undefined && Number(item.out) > Number(item.in || 0))
    ? (Number(item.out) - Math.max(0, Number(item.in || 0))) / spd
    : NaN;
  let dur = Number.isFinite(toFiniteOptNum(item.duration)) && Number(item.duration) > 0
    ? Number(item.duration)
    : (Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1.5);

  const clampFlag = Boolean(item.clampToShotEnd || item.clipToShotEnd || item.followShotEnd);
  const endAnchorId = item.endAnchorShotId ?? item.endShot ?? (clampFlag ? anchorId : null);
  if (endAnchorId && shotWindowById.has(endAnchorId)) {
    const endWin = shotWindowById.get(endAnchorId);
    const endBase = Number.isFinite(endWin?.end) ? endWin.end : Number(endWin?.endAt ?? 0);
    const cutAt = endBase + Number(item.offsetEnd ?? item.offsetOut ?? 0);
    dur = Math.min(dur, Math.max(0, cutAt - start));
  }

  return {
    start,
    end: start + Math.max(0.3, dur),
    eventId: itemId || `audioTracks.${bucket}[${index}]`,
  };
}

/**
 * 采集时间线中所有必须 100% 对齐规范中文字幕的触发区间：
 * 1. 方言台词 / 方言唱词；
 * 2. 英文等外文歌词 / 外文台词；
 * 3. 画面特定外文标识（foreignSigns）。
 */
export function collectMandatoryChineseSubtitleCues(
  timeline = {},
  shotWindowById = new Map(),
  {
    resolvedAudioEvents = null,
    shiftAbsoluteTimestamp = null,
  } = {},
) {
  const required = [];
  if (!timeline || typeof timeline !== 'object') return required;

  const resolvedAudioById = new Map();
  for (const ev of resolvedAudioEvents || []) {
    if (ev?.id) resolvedAudioById.set(String(ev.id).trim(), ev);
  }

  const resolveShotWin = (shotId, fallbackIdx = -1) => {
    if (shotId && shotWindowById.has(shotId)) return shotWindowById.get(shotId);
    if (fallbackIdx >= 0) {
      const arr = [...shotWindowById.values()];
      if (arr[fallbackIdx]) return arr[fallbackIdx];
    }
    return null;
  };

  (timeline.shots || []).forEach((sh, idx) => {
    const win = resolveShotWin(sh?.id, idx);
    const shotStart = Number.isFinite(win?.start) ? win.start : Number(sh?.at || 0);
    const shotDur = Number.isFinite(win?.end) && Number.isFinite(win?.start)
      ? (win.end - win.start)
      : Number(sh?.duration || sh?.video?.out || 2.0);
    const shotEnd = shotStart + Math.max(0.2, shotDur);

    if (sh?.voice) {
      const v = sh.voice;
      const reason = isForeignOrDialectText(v.text, v);
      if (reason) {
        const vId = v.id ? String(v.id).trim() : '';
        const ev = (vId && resolvedAudioById.get(vId)) || resolvedAudioById.get(`vo_${sh.id}`) || null;
        let start;
        let end;
        if (ev && Number.isFinite(Number(ev.at ?? ev.start))) {
          start = Number(ev.at ?? ev.start);
          const d = Number(ev.duration ?? (Number(ev.end ?? 0) - start));
          end = start + Math.max(0.3, Number.isFinite(d) && d > 0 ? d : 1.0);
        } else {
          const vOff = Math.max(0, Number(v.offsetSec ?? sh.padPre ?? 0));
          const vDur = (v.out !== undefined && Number(v.out) > Number(v.in || 0))
            ? (Number(v.out) - Number(v.in || 0)) / (Number(v.speed || 1) || 1)
            : Math.max(0.4, shotEnd - (shotStart + vOff));
          start = shotStart + vOff;
          end = Math.min(shotEnd + 0.25, start + Math.max(0.3, vDur));
        }
        const sourceId = `${sh.id || `shot_${idx + 1}`}.voice`;
        required.push({
          kind: reason,
          sourceId,
          eventId: vId || sourceId,
          start,
          end,
          rawText: String(v.text || '').trim(),
          zhText: String(v.zhText ?? v.zhSubtitle ?? v.translation ?? '').trim(),
        });
      }
    }

    for (const [sIdx, sign] of (sh?.foreignSigns || []).entries()) {
      if (!sign) continue;
      const start = Number.isFinite(toFiniteOptNum(sign.start))
        ? Number(sign.start)
        : (shotStart + Math.max(0, Number(sign.offsetSec || 0)));
      const end = Number.isFinite(toFiniteOptNum(sign.end))
        ? Number(sign.end)
        : (Number.isFinite(toFiniteOptNum(sign.duration)) ? start + Number(sign.duration) : shotEnd);
      if (end > start) {
        const sourceId = `${sh.id || `shot_${idx + 1}`}.foreignSigns[${sIdx}]`;
        required.push({
          kind: '特定外文标识',
          sourceId,
          eventId: sign.id ? String(sign.id).trim() : sourceId,
          start,
          end,
          rawText: String(sign.rawText ?? sign.text ?? '').trim(),
          zhText: String(sign.zhText ?? sign.zhSubtitle ?? sign.translation ?? '').trim(),
        });
      }
    }
  });

  for (const [sIdx, sign] of (timeline.foreignSigns || []).entries()) {
    if (!sign) continue;
    const anchor = sign.anchorShotId ? shotWindowById.get(sign.anchorShotId) : null;
    const start = Number.isFinite(toFiniteOptNum(sign.start))
      ? Number(sign.start)
      : ((anchor?.start ?? 0) + Math.max(0, Number(sign.offsetSec || 0)));
    const end = Number.isFinite(toFiniteOptNum(sign.end))
      ? Number(sign.end)
      : (Number.isFinite(toFiniteOptNum(sign.duration)) ? start + Number(sign.duration) : (anchor?.end ?? start + 2.0));
    if (end > start) {
      const sourceId = `timeline.foreignSigns[${sIdx}]`;
      required.push({
        kind: '特定外文标识',
        sourceId,
        eventId: sign.id ? String(sign.id).trim() : sourceId,
        start,
        end,
        rawText: String(sign.rawText ?? sign.text ?? '').trim(),
        zhText: String(sign.zhText ?? sign.zhSubtitle ?? sign.translation ?? '').trim(),
      });
    }
  }

  for (const [bucket, items] of Object.entries(timeline.audioTracks || {})) {
    for (const [iIdx, item] of (items || []).entries()) {
      if (!item) continue;
      const itemWin = resolveTimelineAudioEventWindow(item, shotWindowById, {
        bucket,
        index: iIdx,
        resolvedAudioById,
        shiftAbsoluteTimestamp,
      });
      const baseStart = itemWin ? itemWin.start : Math.max(0, Number(item.at || 0));
      const baseEnd = itemWin ? itemWin.end : (baseStart + 1.5);
      const reason = isForeignOrDialectText(item.text, item);
      if (reason) {
        const sourceId = `audioTracks.${bucket}[${iIdx}]`;
        required.push({
          kind: reason,
          sourceId,
          eventId: item.id ? String(item.id).trim() : sourceId,
          start: baseStart,
          end: baseEnd,
          rawText: String(item.text || '').trim(),
          zhText: String(item.zhText ?? item.zhSubtitle ?? item.translation ?? '').trim(),
        });
      }
      for (const [lIdx, lyr] of (item.lyricCues || []).entries()) {
        if (!lyr) continue;
        const lyrReason = isForeignOrDialectText(lyr.text, { ...lyr, isLyric: true }) || (lyr.dialect ? '方言唱词' : null);
        if (!lyrReason) continue;
        const lyrAnchor = lyr.anchorShotId ? shotWindowById.get(lyr.anchorShotId) : null;
        const start = lyrAnchor
          ? Math.max(0, lyrAnchor.start + Number(lyr.offsetSec ?? lyr.offsetAt ?? 0))
          : (Number.isFinite(toFiniteOptNum(lyr.start))
            ? Number(lyr.start)
            : (baseStart + Number(lyr.offsetSec ?? lyr.offsetAt ?? 0)));
        const end = Number.isFinite(toFiniteOptNum(lyr.end))
          ? Number(lyr.end)
          : (start + Number(lyr.duration || 2.0));
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
          const sourceId = `audioTracks.${bucket}[${iIdx}].lyricCues[${lIdx}]`;
          required.push({
            kind: lyrReason,
            sourceId,
            eventId: lyr.id ? String(lyr.id).trim() : sourceId,
            start,
            end,
            rawText: String(lyr.text || '').trim(),
            zhText: String(lyr.zhText ?? lyr.zhSubtitle ?? lyr.translation ?? '').trim(),
          });
        }
      }
    }
  }

  return required;
}

function isValidStandardChineseSubtitleText(rawSubText) {
  const stripped = String(rawSubText || '')
    .replace(/\{[^}]*\}/gu, '')
    .replace(/\\N/gu, ' ')
    .replace(DIALECT_OR_LYRIC_TAG_RE, '')
    .trim();
  if (!stripped) return false;
  if (NON_STANDARD_DIALECT_RAW_RE.test(stripped)) return false;
  return HAN_CHAR_RE.test(stripped);
}

export function subtitleMatchesMandatoryCue(sub, req) {
  if (!sub || !isValidStandardChineseSubtitleText(sub.text)) return false;
  const subBindId = String(sub.cueId ?? sub.forId ?? sub.eventId ?? sub.sourceId ?? '').trim();
  const idMatched = Boolean(
    subBindId && (subBindId === req.eventId || subBindId === req.sourceId),
  );
  const expectedNorm = normalizeSubtitleMatchText(req.zhText);
  if (expectedNorm) {
    const actualNorm = normalizeSubtitleMatchText(sub.text);
    return actualNorm.includes(expectedNorm);
  }
  return idMatched;
}

/**
 * 核验所有方言台词/唱词、英文等外文歌词及特定外文标识是否 100% 对齐指定规范中文字幕译文（或显式绑定事件 ID），
 * 拒绝同时间窗里碰巧出现的无关汉字，并拦截任何“纯外文无规范中文对照”的裸外文字幕行。
 */
export function auditChineseSubtitleAlignment({
  timeline = null,
  subtitles = [],
  shotWindowById = new Map(),
  resolvedAudioEvents = null,
} = {}) {
  const errors = [];

  // 1. 扫描现有字幕轨：严禁出现纯外文/无规范汉字的裸外文字幕行
  for (let i = 0; i < subtitles.length; i++) {
    const sub = subtitles[i];
    const clean = String(sub?.text || '').replace(/\{[^}]*\}/gu, '').replace(/\\N/gu, ' ').trim();
    if (!clean) continue;
    const hasForeign = FOREIGN_SCRIPT_RE.test(clean) || MULTI_LATIN_WORDS_RE.test(clean) || SINGLE_LATIN_WORD_RE.test(clean);
    const hasRawDialectTag = NON_STANDARD_DIALECT_RAW_RE.test(clean) || (DIALECT_OR_LYRIC_TAG_RE.test(clean) && !isValidStandardChineseSubtitleText(clean));
    if ((hasForeign && !HAN_CHAR_RE.test(clean)) || hasRawDialectTag) {
      errors.push(
        `外文/方言字幕未对齐规范中文阻断: 字幕 #${i + 1} "${clean.slice(0, 28)}" [${Number(sub.start).toFixed(2)}–${Number(sub.end).toFixed(2)}s] 缺少规范汉字字幕翻译/转写`,
      );
    }
  }

  // 2. 扫描时间线所有方言台词/唱词、外文歌词与特定外文标识触发窗：必须 100% 由匹配的指定译文或绑定 ID 的规范汉字字幕覆盖
  const requiredCues = collectMandatoryChineseSubtitleCues(timeline, shotWindowById, { resolvedAudioEvents });
  const validZhSubs = subtitles.filter(s => isValidStandardChineseSubtitleText(s.text));

  for (const req of requiredCues) {
    const reqSpan = Math.max(0.05, req.end - req.start);
    let coveredSec = 0;
    const overlaps = [];
    for (const sub of validZhSubs) {
      if (!subtitleMatchesMandatoryCue(sub, req)) continue;
      const os = Math.max(req.start, sub.start);
      const oe = Math.min(req.end, sub.end);
      if (oe > os) overlaps.push([os, oe]);
    }
    overlaps.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [s, e] of overlaps) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1] + 0.16) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    for (const [s, e] of merged) coveredSec += (e - s);

    // 允许头尾合计 0.30s 的呼吸气口防闪切微缩（如 Netflix 2帧切点避让），其余时段须完整覆盖
    const effectiveReqSpan = Math.max(0.1, reqSpan - Math.min(0.30, reqSpan * 0.22));
    if (coveredSec + 1e-4 < effectiveReqSpan) {
      const zhHint = req.zhText
        ? `（期望指定译文「${req.zhText.slice(0, 20)}」）`
        : `（未声明 zhText 指定译文，亦无 cueId="${req.eventId}" 显式绑定的翻译字幕）`;
      errors.push(
        `方言/外文未100%对齐规范中文字幕阻断: ${req.kind} (${req.sourceId}${req.rawText ? ` "${req.rawText.slice(0, 22)}"` : ''}) [${req.start.toFixed(2)}–${req.end.toFixed(2)}s] 规范中文字幕覆盖不足（已匹配覆盖 ${coveredSec.toFixed(2)}s / 需对齐 ${reqSpan.toFixed(2)}s）${zhHint}`,
      );
    }
  }

  return errors;
}

/**
 * 读取项目配置/同步规则.json 中的可选主创默认署名（creditsDefaults）。
 */
export function loadProjectCreditsDefaults(ctxDir) {
  return 读取项目同步规则(ctxDir)?.creditsDefaults || null;
}
