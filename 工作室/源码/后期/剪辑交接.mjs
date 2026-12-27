import { reviewScopeErrors } from './终审材料.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { extractCanonicalShotKey, parseEpisodeNumber } from '../连戏与批处理门禁.mjs';
import { SHA, 文件摘要, 读取项目同步规则 } from '../存储.mjs';
import { auditCharacterDebuts } from '../人物首秀.mjs';
import { iterTimelineAudioTracks, timelineCutaway } from './剪辑精修.mjs';
import { openFilmClipSpan, parseOpenFilmDocument } from './原生工程.mjs';
import { editorialSourceWindow, editorialText, isEditorialSha, readAdoptedEditorialHandoff } from './采用版剪辑交接.mjs';

export const REVIEW_PASSES = Object.freeze({
  silentStory: '静音看因果与动作衔接',
  isolatedAudio: '独立 WAV 复听尾字和气口',
  continuousPlayback: '高清连片 1× 带声核对声画',
});

const validFrames = value => editorialSourceWindow(value) && value.every(Number.isInteger);
const contains = (outer, inner, epsilon = 0) => outer[0] <= inner[0] + epsilon && outer[1] + epsilon >= inner[1];
const intersects = (a, b) => a[0] < b[1] && b[0] < a[1];
const frameText = frames => frames?.join('–') ?? '?';
const mentions = (a, b) => a && b && a.replace(/\s|\\N/gu, '').includes(b.replace(/\s|\\N/gu, ''));

export function sameEditorialIdentity(a, b) {
  return Boolean(a && b && ['projectId', 'episode', 'episodeAssetId', 'episodeVersion', 'episodeManifestSha256', 'snapshot'].every(key => a[key] === b[key])
    && ['assetId', 'version', 'sha256'].every(key => a.script?.[key] === b.script?.[key]));
}

function getOriginalClips(timeline) {
  const clips = new Map();
  for (const shot of timeline.shots ?? []) {
    clips.set(shot.id, { video: shot.video ?? shot, shot });
    if (shot.voice?.src) clips.set(shot.voice.id || `vo_${shot.id}`, { audio: shot.voice, shot });
  }
  for (const [index, shot] of (timeline.cutaways ?? []).entries()) {
    const { id, filmId, video } = timelineCutaway(shot, index);
    if (video?.src) clips.set(id, { video, shot, cutawayId: filmId });
  }
  for (const [, items] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const item of items) if (item.id) clips.set(item.id, { audio: item, shot: null });
  }
  return clips;
}

function clipsInFilm(html) {
  return parseOpenFilmDocument(html).tracks.flatMap((track, layer) => track.clips.map(clip => {
    const { attrs, tag } = clip;
    const span = openFilmClipSpan(clip);
    if (tag === 'img' && attrs['data-impact-source']) {
      span.in = Number(attrs['data-impact-source-in']);
      span.out = Number(attrs['data-impact-source-out']);
      span.duration = Number(attrs.duration);
    }
    const visible = !Object.hasOwn(track.attrs, 'hidden') && !Object.hasOwn(attrs, 'disabled')
      && !/(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?=\s*(?:;|$)))/iu.test(attrs.style ?? '');
    return {
      ...clip, ...span, layer, section: track.id,
      visible, muted: Object.hasOwn(track.attrs, 'muted') || span.muted,
      visual: ['video', 'img', 'iframe'].includes(tag),
    };
  }));
}

// 保护窗可只覆盖长镜后半场。用整条画面裁点找被完全剪走的导演段，不能拿声音或窄绑定代替画面。
export function collectSkippedPictureWarnings({ pictureWindows, timeline, beats = [], plan, clips, byClip = getOriginalClips(timeline) }) {
  if (!pictureWindows?.length) return [];
  const used = new Map();
  // 同集补切常只有短号。多集重号时不猜，显式集号也不跨集归并。
  const aliases = new Map();
  for (const { seg } of pictureWindows) {
    const full = extractCanonicalShotKey(seg), short = full.replace(/^EP\d+-/u, '');
    aliases.set(short, aliases.has(short) ? null : full);
  }
  const canonical = id => {
    const key = extractCanonicalShotKey(id);
    return aliases.get(key) ?? key;
  };
  const solved = new Map([...(plan?.solvedShots ?? []), ...(plan?.solvedCutaways ?? [])].map(shot => [shot.id, shot]));
  const bindings = Array.isArray(timeline.beatBindings) ? timeline.beatBindings : [];
  for (const [id, { shot, video, cutawayId }] of byClip) {
    if (!video?.src) continue;
    const seg = shot.adoptedShotId ?? bindings.find(b => b?.clipId === id && b.channel === 'picture')?.adoptedShotId ?? id;
    const key = canonical(seg);
    const windows = used.get(key) ?? [];
    used.set(key, windows);
    const filmId = cutawayId ?? id;
    const active = solved.get(filmId);
    if (active?.nativeHidden || active?.mode === 'defect' || shot.mode === 'defect') continue;
    if (clips) {
      const scale = active?.timeScale ?? active?.sourceTimeScale ?? 1;
      const offset = active?.sourceOffset ?? 0;
      const src = plan?.nativeClipBaseline?.[filmId]?.attrs.src?.split('#')[0] ?? active?.assetRel ?? active?.srcRel;
      for (const clip of clips) {
        if (src && clip.src !== src && !(clip.tag === 'img' && clip.attrs['data-impact-source'] === src)) continue;
        if (!clip.visible || !clip.visual || (clip.id !== filmId && clip.attrs['data-impact-group'] !== filmId)) continue;
        windows.push([clip.in / scale + offset, clip.out / scale + offset]);
      }
    } else {
      const start = Number(video.in ?? 0);
      windows.push([start, Number(video.out ?? start + Number(shot.duration) * Number(video.speed ?? 1))]);
    }
  }
  const missing = [];
  const seconds = ranges => ranges.map(pair => pair.map(t => Number(t.toFixed(3))).join('–')).join('、');
  for (const { seg, windows } of pictureWindows) {
    const key = extractCanonicalShotKey(seg);
    const decisions = beats.filter(beat => Array.isArray(beat?.shotIds) && beat.shotIds.some(id => canonical(id) === key));
    const ranges = used.get(key) ?? [];
    if (decisions.length && !decisions.some(beat => Array.isArray(beat.channels) && beat.channels.includes('picture')
      && (ranges.length ? ['required', 'replaceable'].includes(beat.kind) : beat.kind === 'required' && beat.shotIds.length === 1))) continue;
    if (!ranges.every(editorialSourceWindow)) continue;
    const skipped = windows.filter(win => !ranges.some(range => intersects(win, range)));
    if (skipped.length) missing.push(seg + ' ' + seconds(skipped) + (ranges.length ? '（实取 ' + seconds(ranges) + '）' : '（整镜未取）'));
  }
  return missing.length ? ['[留戏待核] 导演秒段与画面取用无交集（原片秒）：' + missing.join('；') + '。回看情绪拍或主击是否另有落点。'] : [];
}

function checkBinding({ binding, original, beat, projDir, fps, aspect, hash, errors }) {
  const { beatId, clipId, channel, sourceSha256, sourceWindowSec, frames } = binding;
  const label = `节拍 ${beatId} / ${clipId || '?'}`;
  const media = channel === 'sound' ? (original?.audio ?? original?.video) : (original?.video ?? original?.audio);
  if (!media?.src) {
    errors.push(`${label} 缺少采用片源；已有可用素材时走 6_edit_recover`);
    return false;
  }
  if (!validFrames(frames) || binding.aspect !== aspect || !editorialSourceWindow(sourceWindowSec) || !isEditorialSha(sourceSha256)) {
    errors.push(`${label} 缺少合法帧窗、源秒窗、源 SHA-256 或画幅 ${aspect}`);
    return false;
  }
  const diskHash = hash(path.resolve(projDir, media.src));
  if (diskHash !== sourceSha256) {
    errors.push(`${label} 片源缺失或 SHA-256 已漂移：${media.src}`);
    return false;
  }
  const declaredKey = extractCanonicalShotKey(original?.shot?.adoptedShotId ?? original?.shot?.id ?? media.adoptedShotId ?? binding.adoptedShotId);
  if (!beat.shotIds?.some(shot => extractCanonicalShotKey(shot) === declaredKey)) {
    errors.push(`${label} 未绑定导演交接的采用镜头：${declaredKey || '(空)'}`);
    return false;
  }
  const approved = beat.protectedSources?.filter(source => source.channel === channel) ?? [];
  if ((beat.kind === 'required' && !approved.length) || (approved.length && !approved.some(source =>
    source.sha256 === sourceSha256 && contains(sourceWindowSec, source.windowSec, 0.0005)))) {
    errors.push(`${label} 未覆盖采用保护片源或源秒窗：${frameText(sourceWindowSec)}`);
    return false;
  }
  const nativeSound = channel === 'sound' && !original.audio;
  const lead = nativeSound ? Number(media.audioLeadSec ?? (media.audioLeadFrames ?? 0) / fps) * Number(media.speed ?? 1) : 0;
  const tail = nativeSound ? Number(media.audioTailSec ?? (media.audioTailFrames ?? 0) / fps) * Number(media.speed ?? 1) : 0;
  if (Number(media.in ?? 0) - lead > sourceWindowSec[0] + 0.001 || (media.out !== undefined && Number(media.out) + tail + 0.001 < sourceWindowSec[1])) {
    errors.push(`${label} 保护源秒窗 ${frameText(sourceWindowSec)} 被裁掉；走 6_edit_recover`);
    return false;
  }
  if (channel === 'sound' && (media.muted || Number(media.volume ?? 1) <= 0 || Number(media.speed ?? 1) > 1.05 + 0.0001)) {
    errors.push(`${label} 关键同期声被静音或加速超过 1.05×`);
    return false;
  }
  return true;
}

function mediaFrames(clip, fps) {
  return [Math.round(clip.at * fps), Math.round((clip.at + clip.duration) * fps)];
}

function coveredByFullPicture(clips, clip, related, frames, fps) {
  return clips.some(top => top.visible && top.layer < clip.layer
    && top.tag === 'video' && !related.includes(top) && !top.attrs.style && !top.attrs['data-transition-in']
    && !clip.attrs['data-transition-in'] && intersects(frames, mediaFrames(top, fps)));
}

function evalVolumeCurveAt(points, t) {
  if (!points.length) return 1;
  if (t <= points[0][0]) return Number(points[0][1]);
  const last = points[points.length - 1];
  if (t >= last[0]) return Number(last[1]);
  for (let i = 0; i < points.length - 1; i++) {
    const [t0, v0] = points[i];
    const [t1, v1] = points[i + 1];
    if (t >= t0 && t <= t1) {
      if (t1 <= t0) return Math.min(Number(v0), Number(v1));
      const ratio = (t - t0) / (t1 - t0);
      return Number(v0) + (Number(v1) - Number(v0)) * ratio;
    }
  }
  return 1;
}

function hasAudibleGain(clip, sourceWindow) {
  if (clip.muted || !(Number(clip.attrs.volume ?? 1) > 0)) return false;
  try {
    const volume = JSON.parse(clip.attrs.overrides ?? '[]').find(item => item.at === undefined && item.volume)?.volume;
    if (!volume) return true;
    if (!Array.isArray(volume)) return false;
    const points = volume
      .filter(point => Array.isArray(point) && point.length >= 2 && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
      .map(point => [Number(point[0]), Number(point[1])])
      .sort((a, b) => a[0] - b[0]);
    if (!points.length) return true;
    const zero = points.filter(point => point[1] <= 0);
    if (zero.length === points.length) return false;
    const [wStart, wEnd] = sourceWindow;
    if (zero.some(point => point[0] > wStart && point[0] < wEnd)) return false;
    // Check if the window (or its midpoint / endpoints when clamped to zero segment) sits inside a muted span
    const mid = (wStart + wEnd) / 2;
    if (evalVolumeCurveAt(points, mid) <= 1e-6) return false;
    if (evalVolumeCurveAt(points, wStart) <= 1e-6 && evalVolumeCurveAt(points, wEnd) <= 1e-6) return false;
    return true;
  } catch {
    return false;
  }
}

function solvedVideoClip(plan, original, clipId) {
  return original.cutawayId
    ? plan.solvedCutaways?.find(s => s.id === original.cutawayId)
    : plan.solvedShots?.find(s => s.id === clipId);
}

function effectiveBinding({ binding, original, plan, clips, fps, errors }) {
  const { beatId, clipId, channel, frames, sourceWindowSec } = binding;
  const label = `节拍 ${beatId} / ${clipId}，成片帧 ${frameText(frames)}`;
  if (frames[1] > plan.totalFrames) {
    errors.push(`${label} 越出成片总帧数 ${plan.totalFrames}`);
    return false;
  }
  if (channel === 'subtitle') {
    const cue = plan.subtitles?.find(s => (s.id === binding.cueId || s.cueId === binding.cueId)
      && mentions(s.text, binding.text) && contains([Math.round(s.start * fps), Math.round(s.end * fps)], frames));
    if (!editorialText(binding.cueId) || !editorialText(binding.text) || !cue) {
      errors.push(`${label} 最终硬字幕缺失、文字不符或帧窗被修短`);
      return false;
    }
    return true;
  }
  const shot = solvedVideoClip(plan, original, clipId);
  const audio = plan.audioEvents?.find(event => event.id === clipId);
  const expected = original.audio ? audio : shot;
  const media = original.audio ?? original.video;
  const filmId = original.cutawayId ?? clipId;
  const baseline = plan.nativeClipBaseline?.[filmId];
  const expectedSrc = baseline?.attrs.src?.split('#')[0] ?? expected?.assetRel ?? expected?.srcRel;
  if (!expected || !expectedSrc || expected.status === 'defect' || expected.mode === 'defect') {
    errors.push(`${label} 无有效编译片源；占位镜无法兑现剧情`);
    return false;
  }
  const related = clips.filter(clip => clip.visible && (clip.id === filmId || clip.attrs['data-impact-group'] === filmId
    || (channel === 'sound' && clip.attrs['data-jl-source'] === clipId)));
  const pieces = [];
  const protectedSrc = [];
  const offset = expected.sourceOffset ?? (original.audio && audio?.sourceSpeed !== audio?.speed ? Number(media.in ?? 0) : 0);
  const timeScale = expected.timeScale ?? expected.sourceTimeScale
    ?? (original.audio && audio?.sourceSpeed !== audio?.speed ? 1 / audio.sourceSpeed : 1);
  const sourceWindow = sourceWindowSec.map(t => (t - offset) * timeScale);
  const epsilon = timeScale * 0.002 + 0.5 / fps;
  for (const clip of related) {
    const impactImage = clip.tag === 'img' && clip.attrs['data-impact-source'] === expectedSrc;
    if (clip.src !== expectedSrc && !impactImage) continue;
    if ((channel === 'picture' && !clip.visual) || (channel === 'sound' && !['audio', 'video'].includes(clip.tag))) continue;
    if (!Number.isFinite(clip.duration) || clip.duration <= 0) continue;
    const liveWindow = mediaFrames(clip, fps);
    if (!intersects(liveWindow, frames)) continue;
    if (channel === 'sound' && (!hasAudibleGain(clip, sourceWindow) || clip.speed / timeScale > 1.05 + 0.0001)) continue;
    const used = [Math.max(frames[0], liveWindow[0]), Math.min(frames[1], liveWindow[1])];
    const localAt = (used[0] - liveWindow[0]) / fps * clip.speed;
    const localOut = (used[1] - liveWindow[0]) / fps * clip.speed;
    const sourceShown = impactImage ? [clip.in, clip.out] : (Object.hasOwn(clip.attrs, 'reverse')
      ? [clip.out - localOut, clip.out - localAt] : [clip.in + localAt, Math.min(clip.out, clip.in + localOut)]);
    if (channel === 'picture' && coveredByFullPicture(clips, clip, related, used, fps)) {
      errors.push(`${label} 被更上层全画幅视频挡住`);
      return false;
    }
    if (channel === 'sound' && clip.tag === 'video' && shot?.replaceWindows?.some(win =>
      intersects(used, [(shot.at + win.start) * fps, (shot.at + win.end) * fps]))) {
      errors.push(`${label} 关键原声进入替音窗`);
      return false;
    }
    pieces.push(used);
    protectedSrc.push(sourceShown);
  }
  if (!covers(pieces, frames, 0) || !covers(protectedSrc, sourceWindow, epsilon)) {
    errors.push(`${label} 最终轨道隐藏、静音、偏移或裁掉保护窗 ${frameText(sourceWindowSec)}；走 6_edit_recover`);
    return false;
  }
  return true;
}

function covers(parts, window, epsilon) {
  let cursor = window[0];
  for (const part of [...parts].sort((a, b) => a[0] - b[0])) {
    if (part[0] > cursor + epsilon) break;
    cursor = Math.max(cursor, part[1]);
    if (cursor >= window[1] - epsilon) return true;
  }
  return false;
}

function auditComments({ timeline, editorial, plan, clips, beats, hash, projDir, fps, errors }) {
  if (!plan) return [];
  const byId = new Map((Array.isArray(timeline.comments) ? timeline.comments : []).map(comment => [comment.commentId, comment]));
  if (Array.isArray(timeline.comments) && byId.size !== timeline.comments.length) errors.push('弹幕 commentId 重复');
  const used = new Set();
  const receipts = [];
  const shotById = new Map((timeline.shots ?? []).map(shot => [shot.id, shot]));
  const domainWindows = (plan.solvedShots ?? []).map(shot => ({
    ...shot, domain: shotById.get(shot.id)?.pictureDomain, frames: [shot.startFrame, shot.endFrame],
  }));
  if (editorial?.publicOverlayDomains && domainWindows.some(shot => !editorialText(shot.domain))) {
    errors.push('公播画域已启用；每个主画面镜头都须标 pictureDomain');
  }
  const visibleOn = (shotId, frames) => {
    const related = clips.filter(clip => clip.visual && clip.visible
      && (clip.id === shotId || clip.attrs['data-impact-group'] === shotId));
    const pieces = [];
    for (const clip of related) {
      const actual = mediaFrames(clip, fps);
      if (!intersects(actual, frames)) continue;
      const used = [Math.max(actual[0], frames[0]), Math.min(actual[1], frames[1])];
      if (!coveredByFullPicture(clips, clip, related, used, fps)) pieces.push(used);
    }
    return covers(pieces, frames, 0);
  };
  const allowed = new Set(editorial?.publicOverlayDomains ?? ['live']);
  const checkDomain = (id, frames, trigger) => {
    for (const shot of domainWindows) {
      if (!allowed.has(shot.domain) && intersects(frames, shot.frames)) {
        errors.push(`弹幕 ${id} 画域 ${shot.domain ?? '(未注明)'} (${shot.id}) 无权限；触发帧 ${trigger ?? '?'}，实际帧 ${frameText(frames)}`);
      }
    }
  };
  for (const ov of plan.editorialOverlays ?? []) {
    const page = clips.find(clip => clip.visible && clip.tag === 'iframe' && clip.id === ov.id);
    if (!page) {
      if (ov.windows?.some(w => w.comments?.length)) errors.push(`弹幕页 ${ov.id || '(无 ID)'} 未入轨或被禁用`);
      continue;
    }
    const windowFrames = (start, end) => [Math.ceil((page.at + start) * fps - 1e-5), Math.ceil((page.at + end) * fps - 1e-5)];
    for (const window of ov.windows ?? []) {
      checkDomain(window.id ?? ov.id, windowFrames(window.start, window.end));
      for (const cue of window.comments ?? []) {
        const id = cue.commentId;
        const contract = byId.get(id);
        const textFrames = windowFrames(Math.max(cue.at, window.start), Math.min(cue.end ?? window.end, window.end));
        checkDomain(id || '(未登记)', textFrames, contract?.trigger?.frame);
        if (!editorialText(id) || used.has(id) || !contract) {
          errors.push(`弹幕 ${id || '(空)'} 未绑定唯一事件；实际帧 ${frameText(textFrames)}`);
          continue;
        }
        used.add(id);
        const { trigger, revealFrame, phase, voice } = contract;
        const point = beats.find(beat => beat.beatId === trigger?.beatId);
        const reveal = beats.find(beat => beat.beatId === contract.revealBeatId);
        const detail = `弹幕 ${id}（触发帧 ${trigger?.frame ?? '?'}、实际文字帧 ${frameText(textFrames)}）`;
        const triggerFrames = Number.isInteger(trigger?.frame) ? [trigger.frame, trigger.frame + 1] : null;
        const heard = trigger?.audience === 'heard';
        const publicTrigger = triggerFrames && point?.bindings?.some(binding =>
          binding.channel === (heard ? 'sound' : 'picture') && contains(binding.frames, triggerFrames)
          && domainWindows.some(shot => (heard || shot.id === binding.clipId)
            && allowed.has(shot.domain) && contains(shot.frames, triggerFrames) && visibleOn(shot.id, triggerFrames)));
        if (!editorialText(trigger?.action) || !publicTrigger || !['heard', 'visible'].includes(trigger?.audience)) {
          errors.push(`${detail} 缺少有效的观众可见/可听动作锚点`);
        }
        if (!validFrames(textFrames) || !validFrames(contract.textFrames)
          || !contains(contract.textFrames, textFrames) || !contains(textFrames, contract.textFrames) || !editorialText(cue.msg)
          || cue.msg !== contract.text) errors.push(`${detail} 文字或字幕帧窗与绑定不符`);
        if (textFrames[0] < trigger?.frame) errors.push(`${detail} 早于直播观众收到触发信息`);
        if (phase && !['afterTrigger', 'beforeReveal'].includes(phase)) errors.push(`${detail} 先后关系 phase 无效`);
        const reactions = Array.isArray(contract.reactionWindows) ? contract.reactionWindows : [];
        if (contract.reactionWindows !== undefined && !Array.isArray(contract.reactionWindows)) {
          errors.push(`${detail} 实景反应镜须按镜号和帧窗记录`);
        }
        for (const reaction of reactions) {
          const shot = domainWindows.find(item => item.id === reaction?.shotId);
          if (!shot || !validFrames(reaction.frames) || !contains(shot.frames, reaction.frames)
            || !visibleOn(shot.id, reaction.frames)) {
            errors.push(`${detail} 实景反应镜 ${reaction?.shotId ?? '?'} 帧 ${frameText(reaction?.frames)} 被剪掉、遮挡或移位`);
          }
        }
        if (phase === 'beforeReveal' && (!Number.isInteger(revealFrame) || !reveal?.bindings?.some(binding =>
          binding.channel !== 'subtitle' && contains(binding.frames, [revealFrame, revealFrame + 1]))
          || textFrames[1] > revealFrame)) {
          errors.push(`${detail} 未在揭晓帧 ${revealFrame ?? '?'} 前结束，或揭晓已移出实际轨道`);
        }
        const voiceClip = clips.find(clip => clip.id === voice?.eventId && clip.tag === 'audio' && clip.visible);
        const event = plan.audioEvents?.find(item => item.id === voice?.eventId);
        const voiceBaselineSrc = plan.nativeClipBaseline?.[voice?.eventId]?.attrs?.src?.split('#')[0] ?? event?.srcRel;
        let voiceFrames = null;
        if (cue.voiceVip || voice?.disposition === 'voiced') {
          const original = getOriginalClips(timeline).get(voice?.eventId)?.audio;
          voiceFrames = voiceClip ? mediaFrames(voiceClip, fps) : null;
          const digest = original?.src ? hash(path.resolve(projDir, original.src)) : null;
          if (voice?.disposition !== 'voiced' || cue.voiceVip !== true || !voiceClip || !voiceFrames || !validFrames(voiceFrames)
            || !hasAudibleGain(voiceClip, [voiceClip.in, voiceClip.out])
            || !voiceBaselineSrc || voiceClip.src !== voiceBaselineSrc || !isEditorialSha(voice?.sourceSha256) || digest !== voice.sourceSha256
            || original?.commentId !== id || !editorialText(voice?.speaker) || cue.user !== voice.speaker
            || original?.speaker !== voice.speaker) {
            errors.push(`${detail} 有声弹幕绑音、说话者或源哈希不符`);
          }
          if (voiceFrames) {
            const bridge = voice?.bridge?.sameAction === true && editorialText(voice.bridge.evidence) ? (voice.bridge.shotIds ?? []) : [];
            checkDomain(id, voiceFrames, trigger?.frame);
            const overlapsProtected = beats.some(beat => beat.bindings.some(b => b.channel === 'sound' && intersects(b.frames, voiceFrames)));
            const activeShots = domainWindows.filter(shot => intersects(voiceFrames, shot.frames));
            if (!validFrames(voice?.allowedFrames) || !contains(voice.allowedFrames, voiceFrames) || voiceFrames[0] < trigger?.frame
              || (phase === 'beforeReveal' && voiceFrames[1] > revealFrame) || overlapsProtected
              || (activeShots.length > 1 && !activeShots.slice(1).every(shot => bridge.includes(shot.id)))) {
              errors.push(`${detail} 有声帧 ${frameText(voiceFrames)} 越出许可声区、跨揭晓或盖住保护对白`);
            }
          }
        } else if (voice?.disposition === 'text-only') {
          if (voiceClip && hasAudibleGain(voiceClip, [voiceClip.in, voiceClip.out])) errors.push(`${detail} 降为纯字后仍有发声轨`);
          const downgraded = ['reason', 'reviewedBy', 'eventId', 'sourceSha256', 'allowedFrames'].some(key => Object.hasOwn(voice, key));
          if (downgraded && (!editorialText(voice.reviewedBy) || !['dry-failed', 'mix-failed'].includes(voice.reason))) {
            errors.push(`${detail} 语音降级缺少实际处置原因或复核人`);
          }
        }
        receipts.push({
          commentId: id, text: cue.msg, textFrames, trigger, phase, revealFrame, revealBeatId: contract.revealBeatId,
          reactionWindows: reactions, voice, voiceFrames, disposition: voice?.disposition ?? 'text-only', reason: voice?.reason ?? null,
        });
      }
    }
  }
  for (const [id] of byId) if (!used.has(id)) errors.push(`弹幕 ${id || '(空)'} 无实际字卡轨道`);
  const voicedEvents = new Set([...byId.values()].filter(c => c.voice?.disposition === 'voiced').map(c => c.voice.eventId));
  for (const clip of clips) {
    if (clip.tag === 'audio' && clip.visible && !clip.muted && /^track_(?:vo_)?danmaku(?:_|$)/iu.test(clip.section) && !voicedEvents.has(clip.id)) {
      errors.push(`有声弹幕 ${clip.id} 缺少 commentId；实际帧 ${frameText(mediaFrames(clip, fps))}`);
    }
  }
  return receipts;
}

export function auditOpenFilmHandoff({ ctx, projDir, timeline, plan, html, formal = false }) {
  // 编译、体检、发布核验共用，预览工程即使还未绑定采用版也要检查。
  const policy = 读取项目同步规则(ctx?.dir, { strict: true });
  const badgeErrors = auditCharacterDebuts(policy, timeline, projDir, plan);
  const issues = (Array.isArray(timeline?.importWarnings) ? timeline.importWarnings : [])
    .map(warning => `工程导入待复核：${warning}`);
  for (const shot of plan?.solvedShots ?? timeline?.shots ?? []) {
    if (shot.mode === 'defect' || shot.status === 'defect') {
      issues.push(`镜头 ${shot.id} 仍为缺片占位，仅可预览，请补齐素材后重新编译`);
    }
  }
  const beats = [];
  let truth = { errors: [] };
  const identity = timeline?.editorialIdentity;
  const shouldCheck = Boolean(identity || formal || timeline?.beatBindings?.length);
  if (!shouldCheck) return { status: badgeErrors.length ? 'blocked' : 'pending', errors: badgeErrors, warnings: issues, adopted: null, beats, comments: [], digest: null };
  try {
    truth = readAdoptedEditorialHandoff(ctx, identity?.episodeAssetId, timeline?.episodeNumber ?? timeline?.episodeId);
  } catch (error) {
    issues.push(`采用快照读取失败：${error.message}`);
  }
  issues.push(...truth.errors);
  const identityMatches = sameEditorialIdentity(identity, truth.adopted);
  if (!identityMatches) {
    issues.push(`工程剪辑锁版与当前采用版不一致（工程=${identity?.episodeAssetId ?? '?'}@${identity?.episodeVersion ?? '?'}，采用=${truth.adopted?.episodeAssetId ?? '?'}@${truth.adopted?.episodeVersion ?? '?'}）`);
  }
  const byClip = getOriginalClips(timeline ?? {});

  if (!truth.editorial && truth.adoptedShots?.length) {
    const locators = [...byClip.values()].filter(clip => clip.video).flatMap(clip =>
      [clip.shot?.adoptedShotId, clip.shot?.id, clip.video.src].filter(editorialText).map(extractCanonicalShotKey));
    const absent = truth.adoptedShots.filter(shot => {
      const key = extractCanonicalShotKey(shot).replace(/^EP\d+-/u, '');
      return !locators.some(locator => {
        const local = locator.replace(/^EP\d+-/u, '');
        return local === key || local.startsWith(key + '-');
      });
    });
    if (absent.length) issues.push(`历史采用镜头缺候选定位（${absent.join('、')}），须由导演确认逐节拍落点`);
  }
  const fps = Number(plan?.fps ?? timeline?.fps ?? 24);
  const width = Number(plan?.width ?? timeline?.width ?? 1920);
  const height = Number(plan?.height ?? timeline?.height ?? 1080);
  const aspect = width >= height ? '16:9' : '9:16';
  const hashes = new Map();
  const hash = target => {
    if (!hashes.has(target)) {
      try { hashes.set(target, 文件摘要(target).sha256); }
      catch { hashes.set(target, null); }
    }
    return hashes.get(target);
  };
  const clips = plan && html ? clipsInFilm(html) : [];
  // 采用单优先。改工作副本的模式名、删一个字段或从旧 HTML 反推都不能解除已登记的源帧限制。
  const marked=c=>c && (Object.hasOwn(c,'sourceFrames') || Object.hasOwn(c,'takeKey'));
  const sourceFramesMode=truth.draft?.frameCuts!==undefined || timeline?.sourceMode==='frame_cuts' ||
    [...byClip.values()].some(({shot,audio,video})=>marked(shot)||marked(video)||marked(audio));
  const candidates=truth.draft?.candidates??[];
  const registeredFor=(shot,media)=>{
    if (shot?.adoptedShotId) {
      const exact=candidates.filter(c=>c.seg===shot.adoptedShotId);
      if (exact.length) return exact;
      const key=extractCanonicalShotKey(shot.adoptedShotId);
      return key ? candidates.filter(c=>extractCanonicalShotKey(c.seg)===key) : [];
    }
    const key=extractCanonicalShotKey(shot?.id);
    const named=candidates.filter(c=>extractCanonicalShotKey(c.seg)===key ||
      extractCanonicalShotKey(c.seg).replace(/^EP\d+-/u,'')===key);
    if (named.length) return named;
    const fallback=extractCanonicalShotKey(media?.src??'');
    return candidates.filter(c=>extractCanonicalShotKey(c.seg)===fallback);
  };
  if (sourceFramesMode && truth.draft?.fps!==undefined && truth.draft.fps!==fps) issues.push('采用取段单与工程帧率不符');
  for (const [id,original] of byClip) {
    const {shot,audio,video}=original;
    const media=audio||video;
    const src=media?.src && path.resolve(projDir,media.src);
    const registered=!audio && candidates.length ? registeredFor(shot,media) : [];
    const legacyWindow=!sourceFramesMode && registered.length && media?.src;
    if ((sourceFramesMode && !original.cutawayId && (!audio||marked(audio)||audio.adoptedShotId)) ||
        registered.length || marked(audio) || marked(video)) {
      const take=legacyWindow ? {adoptedShotId:registered[0].seg,sourceSha256:hash(src),
        sourceFrames:[Number(media.in??0)*fps,media.out*fps].map(f=>Math.round(f))} : audio||shot;
      if (!take?.adoptedShotId || !validFrames(take.sourceFrames) || !src || hash(src)!==take.sourceSha256 ||
          !(Math.abs(Number(media.in??0)*fps-take.sourceFrames[0])<0.001) ||
          !(Math.abs(media.out*fps-take.sourceFrames[1])<0.001)) issues.push('选条来源或帧段已变，请重核实际取段 '+id);
      const seg=take?.adoptedShotId;
      if (!truth.adoptedShots?.includes(seg)) issues.push('选条镜号不在本集采用版 '+id);
      // 有逐帧登记时，正式画面可以再修短，不能私自越出留用区或换条。声音可跨画面，由独立实听窗保护。
      if (!audio && plan && validFrames(take.sourceFrames)) {
        const filmId=original.cutawayId??id;
        const solved=solvedVideoClip(plan,original,id);
        if (!solved) issues.push('最终轨缺已登记取段 '+id);
        else if (!solved.nativeHidden && !solved.videoDisabled) {
          const scale=solved.timeScale??1,offset=solved.sourceOffset??0;
          const windows=[[solved.clipIn,solved.clipOut],...clips.filter(c=>c.visual && c.visible &&
            (c.id===filmId || c.attrs['data-impact-group']===filmId)).map(c=>[c.in,c.out])];
          // 工作台可以再收短。反算原片坐标，越过一个登记帧也不能靠仍覆盖剧情窄窗过关。
          if (!(scale>0) || windows.some(pair=>!pair.every(Number.isFinite) || pair[0]>=pair[1] ||
            !contains(take.sourceFrames,pair.map(v=>(v/scale+offset)*fps),0.002*fps))) {
            issues.push('最终画面超出选定源帧，重核取段 '+id);
          }
        }
      }
      if (!audio && registered?.length && (!validFrames(take.sourceFrames) || !registered.some(c=>
          c.source.sha256===take.sourceSha256 && contains(c.frames,take.sourceFrames)))) issues.push('画面超出本镜登记来源或帧段 '+id);
    }
    if (!audio?.heardFrames) continue;
    const [a,b]=Array.isArray(audio.heardFrames)?audio.heardFrames:[];
    if (!validFrames(audio.heardFrames) || !editorialText(audio.heardBy) || !src || !isEditorialSha(audio.heardSha256)
        || hash(src)!==audio.heardSha256 || Number(audio.in||0)>a/fps || !(audio.out>=b/fps)
        || audio.muted || !(Number(audio.volume??1)>0) || !Number.isFinite(audio.at)) {
      issues.push('实听确认已过期或尾字被裁 '+id);
      continue;
    }
    if (plan && html) {
      const frames=[a,b].map(f=>Math.round((audio.at+(f/fps-Number(audio.in||0))/Number(audio.speed??1))*fps));
      effectiveBinding({binding:{beatId:'实听尾字',clipId:id,channel:'sound',frames,sourceWindowSec:[a/fps,b/fps]},
        original,plan,clips,fps,errors:issues});
    }
  }
  if (plan && !html) issues.push('缺少最终 film.html，无法核对实际轨道及声画开关');
  const bindings = Array.isArray(timeline?.beatBindings) ? timeline.beatBindings : [];
  const directorBeats = truth.editorial?.beats ?? [];
  for (const binding of bindings) {
    if (!directorBeats.some(beat => beat?.beatId === binding?.beatId)) issues.push(`剪辑表中的节拍 ${binding?.beatId ?? '(空)'} 未获采用版确认`);
  }
  for (const beat of directorBeats.filter(beat => beat?.kind === 'required' || beat?.kind === 'replaceable')) {
    const verified = [];
    for (const channel of Array.isArray(beat.channels) ? beat.channels : []) {
      const selections = bindings.filter(binding => binding?.beatId === beat.beatId && binding.channel === channel);
      if (!selections.length) issues.push(`必兑现节拍 ${beat.beatId}「${beat.fact}」缺少 ${channel} 落点；现有素材漏剪走 6_edit_recover`);
      for (const binding of selections) {
        const original = byClip.get(binding.clipId);
        if (!checkBinding({ binding, original, beat, projDir, fps, aspect, hash, errors: issues })) continue;
        if (channel==='sound' && (beat.listen===true || sourceFramesMode)) {
          const media=original.audio??original.video;
          const heard=media.heardFrames;
          if (sourceFramesMode && !original.audio && !heard) {
            issues.push('关键声拍 '+beat.beatId+' 即使原声随画也须在 frameCuts 的 '+binding.clipId+' 显式填写 sound.frames、heardFrames、heardBy、heardSha256，按实听保护尾字');
            continue;
          }
          const protectedSound=(beat.protectedSources??[]).filter(p=>p.channel==='sound');
          const heardWindow=validFrames(heard)?heard.map(f=>f/fps):null;
          if (!validFrames(heard)||media.heardSha256!==binding.sourceSha256||!editorialText(media.heardBy)
            || !contains(binding.sourceWindowSec,heardWindow,0.0005)
            || (protectedSound.length
              ? !protectedSound.some(p=>p.sha256===binding.sourceSha256 && contains(heardWindow,p.windowSec,0.0005))
              : !contains(heardWindow,binding.sourceWindowSec,0.0005))) {
            issues.push('关键声拍 '+beat.beatId+' 需绑定实际听到的源帧窗、片源摘要和听者，保住尾字');
            continue;
          }
        }
        if (plan && !effectiveBinding({ binding, original, plan, clips, fps, errors: issues })) continue;
        verified.push(binding);
      }
    }
    beats.push({ beatId: beat.beatId, fact: beat.fact, bindings: verified });
  }
  const comments = auditComments({ timeline: timeline ?? {}, editorial: truth.editorial, plan, clips, beats, hash, projDir, fps, errors: issues });
  const warnings = formal ? [] : [...issues];
  if (identityMatches) warnings.push(...collectSkippedPictureWarnings({
    pictureWindows: truth.pictureWindows, timeline, beats: directorBeats, plan, clips: plan && html ? clips : null, byClip,
  }));
  const report = { adopted: truth.adopted ?? null, beats, comments };
  return { ...report, digest: SHA(JSON.stringify(report)),
    status: badgeErrors.length || (formal && issues.length) ? 'blocked' : issues.length ? 'pending' : (plan ? 'passed' : 'bound'),
    errors: formal ? [...badgeErrors, ...issues] : badgeErrors, warnings,
  };
}

export function auditOpenFilmReleaseEvidence({ projDir, handoff, outputs, receipt, receiptFile = 'final_review.json', signedBy,
  batchKey, totalFrames, stems, archive }) {
  const errors = [];
  const receiptPath = path.join(projDir, receiptFile);
  let receiptSha256;
  if (!receipt) {
    try {
      const bytes = fs.readFileSync(receiptPath);
      receipt = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
      receiptSha256 = SHA(bytes);
    } catch (error) {
      if (error.code === 'ENOENT' && !receiptFile.includes('/') && !receiptFile.includes('\\')) {
        const misplaced = path.join(projDir, 'exports', receiptFile);
        if (fs.existsSync(misplaced)) {
          return {
            errors: [`缺少工程根目录的独立终审回执 ${receiptFile}（工程根 final_review.json 为唯一工作真源；检测到误放在 exports/${receiptFile}，请移至工程根目录后再重跑母版渲染）`],
            status: 'pending',
            review: null,
          };
        }
      }
      return { errors: [`缺少可读的独立终审回执 ${receiptFile}（工程根 final_review.json 为唯一工作真源，勿放 exports/）`], status: error.code === 'ENOENT' ? 'pending' : 'blocked', review: null };
    }
  }
  if (receipt && Object.hasOwn(receipt, 'rootSha256') && !isEditorialSha(receipt.rootSha256)) {
    errors.push('终审回执归档副本的 rootSha256 摘要格式无效');
  }
  // 只对既有 v2 归档原字节保留兼容。新工作回执和内存传入的对象都走当前契约。
  const legacy = receiptFile==='exports/final_review.json' && archive?.schemaVersion===2 && !!receiptSha256 &&
    archive.finalReview?.receiptSha256===receiptSha256 && archive.batchKey===batchKey && archive.editorialHandoff?.digest===handoff?.digest;
  errors.push(...reviewScopeErrors({batchKey,totalFrames,outputs,stems,handoff,receipt,legacy}));
  if (handoff?.status !== 'passed' || receipt?.handoffSha256 !== handoff?.digest) errors.push('终审回执未绑定当前通过的节拍、剪辑窗和采用版本');
  if (!editorialText(receipt?.reviewedBy) || (signedBy !== undefined && (!editorialText(signedBy) || receipt.reviewedBy.trim() === signedBy.trim()))
    || !Number.isFinite(Date.parse(receipt?.reviewedAt))
    || receipt?.verdict !== 'PASS') {
    errors.push('独立终审须记录评审者、时间和通过结论');
  }
  for (const [key, check] of Object.entries(REVIEW_PASSES)) {
    if (receipt?.passes?.[key] !== true) errors.push('独立终审未通过 ' + key + '，需' + check);
  }
  for (const role of ['cleanMaster', 'subMaster']) {
    if (!isEditorialSha(outputs?.[role]?.sha256) || outputs[role].sha256 !== receipt?.masters?.[role]?.sha256) {
      errors.push(`终审回执 ${role} 的母版哈希与当前成片不一致`);
    }
  }
  if (outputs?.cleanMaster?.sha256 && outputs.cleanMaster.sha256 === outputs.subMaster?.sha256) {
    errors.push('纯净母版与硬字幕发布版必须分别验收');
  }
  for (const beat of handoff?.beats ?? []) {
    const item = Array.isArray(receipt?.beats) && receipt.beats.find(candidate => candidate?.beatId === beat.beatId);
    if (item?.verdict !== 'PASS' || !editorialText(item.evidence) || !Array.isArray(item.windows) || !beat.bindings.every(binding =>
      item.windows.some(window => validFrames(window?.frames) && window.channel === binding.channel && contains(window.frames, binding.frames)))) {
      errors.push(`终审节拍 ${beat.beatId}「${beat.fact}」缺少有效画音帧窗和证据`);
    }
  }
  for (const comment of handoff?.comments ?? []) {
    const item = Array.isArray(receipt?.comments) && receipt.comments.find(candidate => candidate?.commentId === comment.commentId);
    if (item?.verdict !== 'PASS' || !validFrames(item.textFrames) || !contains(item.textFrames, comment.textFrames)
      || !editorialText(item.evidence) || (comment.voiceFrames && (item.dryAudio !== 'PASS' || item.mixedAudio !== 'PASS'
        || !validFrames(item.voiceFrames) || !contains(item.voiceFrames, comment.voiceFrames)))
      || ((comment.reason || item.reason) && (item.disposition !== 'text-only' || item.reason !== comment.reason))
      || (comment.reactionWindows?.length && !comment.reactionWindows.every(reaction =>
        Array.isArray(item.reactionWindows) && item.reactionWindows.some(window => window?.shotId === reaction.shotId
          && validFrames(window?.frames) && contains(window.frames, reaction.frames))))) {
      errors.push(`终审弹幕 ${comment.commentId} 缺少字卡/实景反应帧窗、逐条干声/混音验收或降级回执`);
    }
  }
  return { errors, status: errors.length ? 'blocked' : 'passed', review: errors.length ? null : {
    reviewedBy: receipt.reviewedBy, reviewedAt: receipt.reviewedAt, receiptSha256: receiptSha256 ?? SHA(JSON.stringify(receipt)),
    ...(isEditorialSha(receipt?.rootSha256) ? { rootSha256: receipt.rootSha256 } : {}),
    handoffSha256: handoff.digest, masters: receipt.masters, batchKey,
    materialSha256: receipt.firstLook?.materialSha256 ?? null, routeStatus: legacy && !receipt.modelRoute ? '历史未核' : '字段一致',
  } };
}
