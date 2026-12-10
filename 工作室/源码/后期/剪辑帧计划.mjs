const rounded = value => Number(value.toFixed(9));

export function audioExtensionSeconds(video, side, fps) {
  const seconds = video?.[`audio${side}Sec`];
  const frames = video?.[`audio${side}Frames`];
  const amount = Number(seconds ?? (Number(frames ?? 0) / fps));
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

function protectedWindows(shot, key) {
  return (Array.isArray(shot[key]) ? shot[key] : [])
    .map(window => Array.isArray(window) ? window : [window?.start, window?.end])
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start);
}

export function buildImpactFramePlan(shot, fps, mediaEnd = shot.clipOut) {
  const { impact, durationFrames, id } = shot;
  if (!impact) return null;
  const speed = Number(shot.speed || 1);
  const clipIn = Number(shot.clipIn || 0);
  const sourceSecond = frame => rounded(clipIn + frame * speed / fps);
  const hit = impact.atFrame;
  const windupCount = impact.windup ? Math.min(hit, Math.round(impact.windup.durationSec * fps)) : 0;
  const windupStart = hit - windupCount;
  const windupOutput = windupCount ? Math.max(1, Math.round(windupCount / impact.windup.speed)) : 0;
  const hitAtFrame = windupStart + windupOutput;
  const hold = impact.holdTotal;
  const resumeSource = hit + (hold ? 1 : 0);
  const resumeFrame = hitAtFrame + hold;
  const resumeEnd = resumeSource + durationFrames - resumeFrame;
  const shakeFrames = Math.min(impact.shakeFrames, durationFrames - resumeFrame);
  const availableEnd = Number(mediaEnd);
  if (resumeFrame >= durationFrames || (Number.isFinite(availableEnd) && sourceSecond(resumeEnd) > availableEnd + 0.00001)) {
    throw new Error(`镜头 ${id} 的撞击点、挥击提速和顿帧无法在可用画面内凑齐 ${durationFrames} 帧，请调整撞击或裁点`);
  }

  const cuts = [];
  const add = (role, first, end, atFrame, outputFrames) => {
    if (outputFrames <= 0) return;
    cuts.push({ role, first, end, atFrame, outputFrames, in: sourceSecond(first), out: sourceSecond(end), speed: rounded((end - first) * speed / outputFrames) });
  };
  add('pre', 0, windupStart, 0, windupStart);
  add('windup', windupStart, hit, windupStart, windupOutput);
  add('hold', hit, hit + 1, hitAtFrame, hold);
  add('post', resumeSource, resumeEnd, resumeFrame, durationFrames - resumeFrame);

  const eps = 0.00001;
  const adjustedTail = Math.min(Number(shot.clipOut), sourceSecond(resumeEnd));
  for (const [lo, hi] of protectedWindows(shot, 'protectedPictureWindows')) {
    if (lo < clipIn - eps || hi > adjustedTail + eps) {
      throw new Error(`镜头 ${id} 的撞击计划裁掉了画面保护窗 ${lo}–${hi}s`);
    }
  }
  for (const [lo, hi] of protectedWindows(shot, 'protectedAudioWindows')) {
    const windup = cuts.find(cut => cut.role === 'windup');
    if (windup?.speed > 1.05 && hi > windup.in + eps && lo < windup.out - eps) {
      throw new Error(`镜头 ${id} 的挥击提速 ${windup.speed}× 与对白保护窗 ${lo}–${hi}s 冲突`);
    }
    const pauseAt = sourceSecond(resumeSource);
    if ((hold > 1 && lo < pauseAt - eps && hi > pauseAt + eps) || lo < clipIn - eps || hi > adjustedTail + eps) {
      throw new Error(`镜头 ${id} 的撞击定格或裁点截断了对白保护窗 ${lo}–${hi}s`);
    }
  }
  return {
    cuts,
    hitAtFrame,
    hitSrcSec: sourceSecond(hit),
    resumeFrame,
    shakeFrames,
    durationFrames,
  };
}

export function computeNativeAudioWindow(shot, probe, totalDuration, fps) {
  const speed = Number(shot.speed || 1);
  const lead = audioExtensionSeconds(shot, 'Lead', fps);
  const tail = audioExtensionSeconds(shot, 'Tail', fps);
  const audioStart = Math.max(0, Number(probe.audioStartTime || 0));
  const audioEnd = probe.audioDuration > 0 ? audioStart + probe.audioDuration : Number(probe.duration || 0);
  const clipOut = shot.impactFramePlan?.cuts.at(-1)?.out ?? shot.clipOut;
  const actualLead = Math.max(0, Math.min(lead, shot.at, (shot.clipIn - audioStart) / speed));
  const actualTail = Math.max(0, Math.min(tail, totalDuration - shot.endAt, (audioEnd - clipOut) / speed));
  return { lead, tail, actualLead, actualTail, audioStart, audioEnd };
}

export function allocateNativeTracks(items, prefix) {
  const ends = [];
  const clips = [...items].sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
  for (const item of clips) {
    let index = ends.findIndex(end => end <= item.at + 0.000001);
    if (index < 0) index = ends.length;
    ends[index] = item.at + item.duration;
    item.nativeSection = `${prefix}_${index < 26 ? String.fromCharCode(97 + index) : index + 1}`;
  }
  return clips;
}

export function impactShakeOffset(frame, frames, pixels) {
  const decay = Math.exp(-2.8 * frame / frames);
  return [Math.round(pixels * decay * Math.cos(frame * 2.4)), Math.round(Math.max(1, Math.round(pixels * 0.7)) * decay * Math.sin(frame * 3.1))];
}
