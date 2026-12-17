function toFiniteOpt(value) {
  return value === undefined || value === null || value === '' ? NaN : Number(value);
}

export function collectOpenFilmInlineOverlays(timeline) {
  const inline = [];
  for (const shot of timeline?.shots || []) {
    if (!shot.hud) continue;
    const specs = Array.isArray(shot.hud) ? shot.hud : [shot.hud];
    specs.forEach((spec, index) => {
      if (!spec?.type) return;
      const key = spec.type === 'live_hud' ? 'windows' : 'cues';
      const items = Array.isArray(spec[key]) ? spec[key] : [spec];
      inline.push({
        ...spec,
        id: spec.id || `ov_inline_${shot.id}_${index + 1}`,
        _boundShotId: shot.id,
        [key]: items.map(item => ({ ...item, shotId: item.shotId || shot.id })),
      });
    });
  }
  return inline;
}

// Clip anchors use output time. Only unanchored absolute times use the transition map.
export function resolveOpenFilmCueWindow(cue, {
  fallbackShotId = null, overlayType = '', fallbackUsesAnchor = false, ovLabel = 'overlay',
  lookupShot, lookupAnchorShot = lookupShot, shiftAbsoluteTimestamp = time => time,
}) {
  const explicitAnchorStart = cue.anchorShotId ?? (fallbackUsesAnchor ? fallbackShotId : null);
  const explicitAnchorEnd = cue.endAnchorShotId ?? null;
  const startShotId = explicitAnchorStart ?? cue.startShot ?? cue.shotId ?? fallbackShotId;
  const endShotId = explicitAnchorEnd ?? cue.endShot ?? explicitAnchorStart ?? cue.shotId ?? fallbackShotId;
  const startShot = explicitAnchorStart
    ? lookupAnchorShot(explicitAnchorStart, ovLabel)
    : (startShotId ? lookupShot(startShotId) : null);
  const endShot = explicitAnchorEnd
    ? lookupAnchorShot(explicitAnchorEnd, `${ovLabel} (endAnchor)`)
    : (endShotId ? lookupShot(endShotId) : null);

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
    || ((overlayType === 'loc_badge' || overlayType === 'char_badge') && Boolean(explicitAnchorStart || explicitAnchorEnd) && cue.clampToShotEnd !== false);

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
}
