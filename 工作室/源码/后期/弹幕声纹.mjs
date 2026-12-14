import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { buildAtempoChain } from './剪辑精修.mjs';

// 与清透版 HUD 的插值时钟一致，每秒 48 个 RMS 值，24fps 下每帧两点。
const RATE = 12000;
const STEP = RATE / 48;

function readEnvelope(event, start, end, bins) {
  const { id, absPath, at, in: from = 0, out, speed = 1, volume = 1 } = event;
  const tempo = Math.abs(speed - 1) > 0.001 ? ['-af', buildAtempoChain(speed).join(',')] : [];
  const result = spawnSync(bins.ffmpeg, [
    '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
    '-ss', String(from), '-t', String(out - from), '-i', absPath,
    '-map', '0:a:0', ...tempo, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1',
  ], { env: bins.env, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`弹幕声纹解码失败（${id}）`, { cause: result.error || new Error(result.stderr.toString()) });
  }

  const pcm = result.stdout;
  const first = Math.max(0, Math.round((start - at) * RATE));
  const last = Math.min(Math.floor(pcm.length / 4), Math.round((end - at) * RATE));
  const levels = [];
  let peak = 0;
  for (let i = first; i < last; i += STEP) {
    let power = 0;
    for (let j = i; j < Math.min(i + STEP, last); j++) {
      const sample = pcm.readFloatLE(j * 4);
      power += sample * sample;
    }
    const rms = Math.sqrt(power / STEP) * volume;
    levels.push(rms);
    peak = Math.max(peak, rms);
  }
  if (!(peak > 0)) return null;
  const amp = levels.map(rms => Math.round(Math.sqrt(rms / Math.max(0.001, peak)) * 100));
  return { id, at: start, end, amp };
}

function matches(comment, event) {
  if (comment.commentId || event.commentId) return comment.commentId === event.commentId;
  // 旧集没有编号，使用时间线与 film.html 四舍五入到毫秒产生的容差。
  return Math.abs(comment.at - event.at) < 0.001 && (!event.speaker || event.speaker === comment.user);
}

/** 仅接收已解算的 track_vo_danmaku。外层 at 属于弹幕，voice.at 属于实际发声。 */
export function buildHudVoices(windows, events, bins) {
  const sources = [];
  for (const event of events) {
    const { at, in: from = 0, out, speed = 1, volume = 1 } = event;
    if (![at, from, out, speed, volume].every(Number.isFinite) || from < 0 || out <= from ||
        speed <= 0 || volume <= 0 || !event.absPath || !existsSync(event.absPath)) continue;
    sources.push({ event, end: at + (out - from) / speed });
  }

  // 双向唯一才绑定。跳过缺声、纯文字、同刻多条无编号语音和重复占用同一声源的弹幕。
  const pairs = new Map();
  for (const window of windows) {
    for (const c of window.comments || []) {
      if (!c.voiceVip || !Number.isFinite(c.at)) continue;
      const visible = Math.max(window.start, c.at);
      const until = Math.min(window.end, c.end ?? window.end);
      if (!(visible < until)) continue;
      const candidates = sources.filter(({ event, end }) =>
        event.at < until && end > visible && matches(c, event));
      if (candidates.length !== 1) continue;
      const { event, end } = candidates[0];
      pairs.set(event, pairs.has(event) ? null : {
        c, start: Math.max(window.start, event.at), end: Math.min(until, end),
      });
    }
  }

  const voices = [];
  for (const [event, pair] of pairs) {
    if (!pair) continue;
    const { c, start, end } = pair;
    const voice = readEnvelope(event, start, end, bins);
    if (voice) voices.push({ user: c.user, commentId: c.commentId || event.id, at: c.at, voice });
  }
  return voices;
}
