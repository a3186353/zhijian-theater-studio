import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { AUDIO_PRESETS, buildAudioEventFilterChain, iterTimelineAudioTracks } from './剪辑精修.mjs';
import { openFilmGainPoints, ownClipSettings } from './原生工程.mjs';

const RATE = 48000;
const EPS = 1e-6;

// timeline.audioReview 可选，id 对应 film.html 中唯一且生效的外挂音频。
// 秒数均相对裁切、变速后的片段起点。对白可省略起止点；音效取终点前两个等长窗。
// [{id:'vo_A',lineId:'L1',start:0,end:1}, {id:'hit',tailSec:0.2}, {id:'room',start:1,end:2}]
function reviewSpan(cue, item) {
  const duration = (item.clipEnd - item.clipStart) / item.speed;
  const { start = 0, end = duration, lineId, tailSec } = cue;
  const section = item.section;
  if (![duration, start, end].every(Number.isFinite) || start < 0 || end > duration + EPS
    || Math.round(end * RATE) <= Math.round(start * RATE)) throw new Error('时间窗无效或越界');
  if (/^track_vo_(?:main|system|cosmic)$/u.test(section) && typeof lineId === 'string' && lineId.trim() && tailSec === undefined) {
    return { kind: 'line', lineId: lineId.trim(), start, end };
  }
  if (/^track_sfx(?:_ui)?$/u.test(section) && lineId === undefined && cue.start === undefined
    && Number.isFinite(tailSec) && tailSec >= 1 / RATE && end >= 2 * tailSec - EPS) {
    return { kind: 'tail', start: Math.max(0, end - 2 * tailSec), split: end - tailSec, end };
  }
  if (section === 'track_ambience' && cue.start !== undefined && cue.end !== undefined && lineId === undefined && tailSec === undefined) {
    return { kind: 'room', start, end };
  }
  throw new Error('请核对分轨与标注，主对白需 lineId，音效需 tailSec 和等长前窗，环境需 start、end');
}

// 仅执行内置声场和已校验的原生音量曲线。体检不执行项目提供的外部滤镜或脉冲响应。
function reviewEvent(item, meta) {
  const { attrs, clipStart, clipEnd, speed, volume } = item;
  const errors = [];
  const own = ownClipSettings(item, errors);
  const preset = String(meta?.preset ?? '').trim().toLowerCase();
  if (errors.length || item.stream !== 1 || Object.hasOwn(attrs, 'reverse') || meta?.af || meta?.reverb
    || (preset && !Object.hasOwn(AUDIO_PRESETS, preset))) throw new Error('含不支持的声道、滤镜、预设或原生编辑');
  if (![clipStart, clipEnd, speed, volume].every(Number.isFinite) || clipStart < 0 || speed < 0.25 || speed > 4
    || volume <= 0 || !item.audible.length) throw new Error('音频无有效可听段');
  return {
    at: 0, in: clipStart, out: clipEnd, duration: (clipEnd - clipStart) / speed, speed, volume, preset,
    nativeFade: own.fade, nativeVolume: own.volume && openFilmGainPoints(own.volume, { in: clipStart, speed }),
    fadeIn: meta?.fadeIn, fadeOut: meta?.fadeOut, pan: meta?.pan,
    antiClick: meta?.antiClick, antiClickMs: meta?.antiClickMs,
  };
}

// 一次解码同时量前、尾窗。给 astats 实例命名，避免按 FFmpeg 输出顺序配错峰值。
function measure(bins, file, event, span) {
  const points = [span.start, ...(span.kind === 'tail' ? [span.split] : []), span.end].map(s => Math.round(s * RATE));
  const graph = [buildAudioEventFilterChain(event, 0, 'clip')];
  if (span.kind === 'tail') graph.push('[clip]asplit=2[w0][w1]');
  const maps = [];
  for (let i = 0; i < points.length - 1; i++) {
    const input = span.kind === 'tail' ? 'w' + i : 'clip';
    graph.push(`[${input}]atrim=start_sample=${points[i]}:end_sample=${points[i + 1]},astats@qc${i}=measure_perchannel=none:measure_overall=Number_of_samples+RMS_level+Peak_level[o${i}]`);
    maps.push('-map', '[o' + i + ']');
  }
  const result = spawnSync(bins.ffmpeg, [
    '-nostdin', '-hide_banner', '-nostats', '-protocol_whitelist', 'file',
    '-ss', event.in.toFixed(6), '-to', event.out.toFixed(6), '-i', file,
    '-filter_complex', graph.join(';'), ...maps, '-f', 'null', '-',
  ], { env: bins.env, encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (result.status !== 0 || result.error) throw new Error('FFmpeg 测量失败');
  const values = [{}, {}];
  for (const [, i, key, raw] of result.stderr.matchAll(/\[astats@qc([01]) @[^\]]*\] (RMS level dB|Peak level dB|Number of samples): (\S+)/gu)) {
    values[i][key] = raw === '-inf' ? null : Number(raw);
  }
  return points.slice(1).map((end, i) => {
    const { 'RMS level dB': rmsDb, 'Peak level dB': peakDb, 'Number of samples': samples } = values[i];
    if (samples !== end - points[i] || ![rmsDb, peakDb].every(x => x === null || Number.isFinite(x))) {
      throw new Error('样本数不足或统计不可读');
    }
    return { samples, rmsDb, peakDb };
  });
}

export function audioReviewWarnings(measurements) {
  const warnings = [];
  const lines = new Map();
  for (const { id, kind, start, end, lineId, windows } of measurements) {
    const [a, b] = windows;
    const label = `${id} [${start.toFixed(3)}–${end.toFixed(3)}s]`;
    if (kind === 'room') {
      if (a.rmsDb === null || a.rmsDb < -46 - EPS || a.rmsDb > -38 + EPS) {
        const rms = a.rmsDb === null ? '数字静音' : a.rmsDb.toFixed(2) + ' dBFS';
        warnings.push(`[底噪复听] ${label} 单轨 RMS ${rms}，参考 -46 至 -38 dBFS`);
      }
    } else if (kind === 'tail') {
      if (a.peakDb === null) warnings.push(`[尾峰未比对] ${label} 前窗静音，无法计算升幅`);
      else if (b.peakDb !== null && b.peakDb - a.peakDb > 3 + EPS) {
        warnings.push(`[尾峰复听] ${label} 单轨采样峰值突增 ${(b.peakDb - a.peakDb).toFixed(2)} dB，超过 3 dB`);
      }
    } else if (a.rmsDb === null) {
      warnings.push(`[对白未比对] ${label} ${lineId} 标注窗静音`);
    } else {
      if (!lines.has(lineId)) lines.set(lineId, []);
      lines.get(lineId).push({ ...a, label });
    }
  }
  const averages = [];
  for (const [lineId, parts] of lines) {
    parts.sort((a, b) => a.rmsDb - b.rmsDb);
    const delta = parts.at(-1).rmsDb - parts[0].rmsDb;
    if (delta > 1 + EPS) {
      warnings.push(`[同句复听] ${lineId} ${parts[0].label} 与 ${parts.at(-1).label} 单轨 RMS 相差 ${delta.toFixed(2)} dB，超过 1 dB`);
    }
    // 拆句按样本数合并能量，不能直接平均 dB，也不能把同一句的两半拿去做跨句比较。
    const energy = parts.reduce((sum, x) => sum + x.samples * 10 ** (x.rmsDb / 10), 0);
    const samples = parts.reduce((sum, x) => sum + x.samples, 0);
    averages.push({ lineId, rmsDb: 10 * Math.log10(energy / samples) });
  }
  averages.sort((a, b) => a.rmsDb - b.rmsDb);
  if (averages.length > 1) {
    const delta = averages.at(-1).rmsDb - averages[0].rmsDb;
    if (delta > 4 + EPS) {
      const level = delta > 4.5 + EPS ? '超过 4.5 dB' : '位于 4–4.5 dB 提醒区间';
      warnings.push(`[跨句复听] ${averages[0].lineId} 与 ${averages.at(-1).lineId} 单轨 RMS 相差 ${delta.toFixed(2)} dB，${level}`);
    }
  }
  return warnings;
}

export function auditAudioReviewWindows({ timeline, items, getBins }) {
  const measurements = [];
  const warnings = [];
  if (!Array.isArray(timeline.audioReview)) return { measurements, warnings: ['[声画未测] audioReview 需要数组'] };
  const meta = new Map();
  const register = (id, value) => meta.set(id, meta.has(id) ? null : value);
  for (const shot of timeline.shots ?? []) {
    if (shot?.voice) register(shot.voice.id || 'vo_' + shot.id, shot.voice);
  }
  for (const [, tracks] of iterTimelineAudioTracks(timeline.audioTracks)) {
    for (const track of tracks) {
      if (!track?.id && typeof track?.src !== 'string') continue;
      // 与编译器为未指定 id 的外挂音频生成的名称一致。
      register(track.id || path.basename(track.src, path.extname(track.src)).replace(/[^a-zA-Z0-9_-]/g, '_'), track);
    }
  }
  for (const [index, cue] of timeline.audioReview.entries()) {
    const id = cue?.id;
    try {
      const matches = items.filter(item => item.id === id);
      if (matches.length !== 1 || meta.get(id) === null) throw new Error('找不到唯一的活动音频');
      const [item] = matches;
      const event = reviewEvent(item, meta.get(id));
      const span = reviewSpan(cue, item);
      const windows = measure(getBins(), item.absPath, event, span);
      measurements.push({ id, ...span, preset: event.preset, windows });
    } catch (error) {
      warnings.push(`[声画未测] audioReview #${index + 1} ${typeof id === 'string' ? id : ''} ${error.message}`);
    }
  }
  warnings.push(...audioReviewWarnings(measurements));
  return { measurements, warnings };
}
