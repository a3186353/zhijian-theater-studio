import fs from 'node:fs';
import path from 'node:path';

// 只在项目或单个 char_badge 选用星轨时读取素材。其他 UI 继续使用 hudStyle。
export const orbitRoot = dir => path.join(dir, '制作资料', '界面与特效', '星轨人物标签_v4', 'assets');
export const orbitFiles = ['screen.html', 'serif.ttf', 'sans.ttf', 'home.wav', 'frost.wav', 'family.wav', 'bing.wav', 'lily.wav'];
export const usesOrbit = (ov, defaults) => ov?.type === 'char_badge'
  && (ov.charBadgeStyle ?? defaults?.charBadgeStyle) === 'orbit-v4';

// 仅消费明确给出时窗的首秀声明。纯名单沿用现有漏挂检查，不猜正脸镜头。
// 已有手排和镜内绑定优先，同一个名字只补一次。
export function addOrbitDebuts(overlays, timeline, defaults) {
  if (defaults?.charBadgeStyle !== 'orbit-v4' || !Array.isArray(timeline.debutCharacters)) return overlays;
  const getName = c => String(c?.name || c?.text || '').trim();
  const seen = new Set(overlays.filter(o => o.type === 'char_badge').flatMap(o => (o.cues || []).map(getName)));
  const cues = [];
  for (const c of timeline.debutCharacters) {
    if (!getName(c) || seen.has(getName(c)) || c.voiceOnly || c.isOffscreenVoiceOnly || c.isEpisodeDebut === false) continue;
    const anchorShotId = c.anchorShotId || c.shotId;
    if (!anchorShotId && c.start == null) continue;
    seen.add(getName(c));
    cues.push({ ...c, ...(anchorShotId ? { anchorShotId } : {}) });
  }
  return cues.length ? [...overlays, { type: 'char_badge', id: 'ov_orbit_debuts', cues }] : overlays;
}

// 同一个纯函数也供离线预览调用。位置是标签中心，原画基准为 1920 × 1080。
export function orbitCue(c, ov, fps, width, height) {
  const name = String(c.name || c.text || '').trim();
  const role = String(c.role ?? c.title ?? c.subLabel ?? '').trim();
  if (!name || /[\r\n]/u.test(name + role)) throw Error('星轨人物名必填，姓名和身份各限一行');
  const side = String(c.side ?? ov.side ?? 'left').toLowerCase() === 'right' ? 'right' : 'left';
  const requested = c.preset ?? ov.preset ?? (c.theme === 'foreign' || c.theme === 'amber' ? 'home' : 'frost');
  const profiles = {
    frost: [1.08,20,1], home: [.94,11,1.31], family: [.944,18,1],
    lily: [.88,20,1], bing: [.818,20,1],
  };
  if (!Object.hasOwn(profiles, requested)) throw Error('星轨场景请用 frost、home、family、lily 或 bing');
  const [base, tail, rate] = profiles[requested];
  const from = Math.round(Number(c.start) * fps), to = Math.round(Number(c.end) * fps);
  const count = to - from;
  if (!Number.isFinite(count) || from < 0 || count < 3 || count > 6 * fps)
    throw Error('星轨人物「' + name + '」需要有效时窗，最长 6 秒');
  // 短镜头压缩动作，常规镜头只加减中间停留。24 帧/秒时还原第四版的逐帧位置。
  const fit = Math.min(1, (count - 1) * 24 / (fps * (tail + 30 / rate)));
  const out = Math.max(1, Math.round(tail * fps * fit / 24));
  const factor = Math.min(width / 1920, height / 1080);
  const size = Number(c.scale ?? ov.scale ?? base);
  const volume = Number(c.sfxVolume ?? ov.sfxVolume ?? 1);
  const px = Number(c.x ?? ov.x ?? (side === 'left' ? width * .20 : width * .80));
  const py = Number(c.y ?? ov.y ?? height * .40);
  if (![px, py, size, volume].every(Number.isFinite) || size <= 0 || volume < 0)
    throw Error('星轨人物「' + name + '」的位置、缩放或音量无效');
  const letters = Array.from(name).length;
  const span = letters <= 2 ? 107 : (letters === 3 ? 132 : 151);
  const unit = Math.min(1.92 * factor * size, width * .94 / (span * 2), height * .92 / 164);
  const halfW = Math.ceil(span * unit), halfH = Math.ceil(82 * unit);
  const x = Math.max(halfW, Math.min(width-halfW, px)), y = Math.max(halfH, Math.min(height-halfH, py));
  return { name, role, side, preset: requested, x, y, unit, from, to, out, rate: rate * 24 / fps / fit,
    start: from/fps, end: to/fps, volume, muted: Boolean(c.muteDefaultSfx ?? ov.muteDefaultSfx) || !!(c.sfx || ov.sfx) || volume === 0,
    box: { x: Math.floor(x-halfW), y: Math.floor(y-halfH), w: 2*halfW, h: 2*halfH } };
}

// 24-bit PCM，按两端对齐。常规时长直接复用原采样，中间补静音，不给音色变调。
export function orbitPcm(wav, cue, fps) {
  const srcFrames = wav.length - 44;
  const src = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (srcFrames <= 0 || src.getUint32(36) !== 0x64617461 || src.getUint16(20,true) !== 1 || src.getUint16(22,true) !== 2 ||
      src.getUint32(24,true) !== 48000 || src.getUint16(34,true) !== 24 || srcFrames % 6) throw Error('星轨音效源格式错误');
  const n = Math.round((cue.to-cue.from)*48000/fps);
  const release = Math.round(cue.out * 48000 / fps);
  const end = Math.round((cue.to-cue.from-1)*48000 / fps);
  const srcEnd = srcFrames/6 - 2000;
  const srcTail = ({ home:11, family:18 })[cue.preset] ?? 20;
  const head = Math.min(srcEnd - srcTail * 2000, cue.preset === 'home' ? Math.round(60000/1.31) : 60000);
  const result = new Uint8Array(44+n*6);
  result.set(wav.subarray(0,44));
  const dst = new DataView(result.buffer);
  dst.setUint32(4,result.length-8,true);
  dst.setUint32(40,result.length-44,true);
  const read24 = at => (wav[at] | wav[at+1]<<8 | wav[at+2]<<16)<<8>>8;
  function put(start, len, at, frames) {
    if (frames === len) {
      result.set(wav.subarray(44+start*6,44+(start+len)*6),44+at*6);
      return;
    }
    for (let i=0; i<frames; i++) {
      const r=i*(len-1)/Math.max(1,frames-1), a=Math.floor(r);
      for (const ch of [0,3]) {
        const offset=44+(start+a)*6+ch;
        const x=read24(offset), y=read24(offset+6);
        const sample = Math.round(x+(y-x)*(r-a)), pos=44+(at+i)*6+ch;
        result[pos]=sample; result[pos+1]=sample>>8; result[pos+2]=sample>>16;
      }
    }
  }
  put(0,head,0,Math.min(head,end-release));
  put(srcEnd-srcTail*2000,srcTail*2000,end-release,release);
  return result;
}

export function compileOrbit(dir, ov, { width, height, fps, duration }, copyFont) {
  const root = orbitRoot(dir);
  const cues = (ov.cues || []).map(c => orbitCue(c, ov, fps, width, height));
  const sounds = [];
  for (const cue of cues) {
    if (cue.to > Math.round(duration*fps)) throw Error('星轨人物「' + cue.name + '」超出时间线');
    if (!cue.muted) {
      const wav = fs.readFileSync(path.join(root, cue.preset + '.wav'));
      sounds.push({ at: cue.start, volume: cue.volume, pcm: Buffer.from(orbitPcm(wav, cue, fps)) });
    }
  }
  const cfg = JSON.stringify({ width, height, fps, duration, cues }).replaceAll('<', '\\u003c');
  let html = fs.readFileSync(path.join(root,'screen.html'),'utf8')
    .replace('/*__CUES__*/null', () => cfg);
  for (const name of ['serif.ttf', 'sans.ttf']) {
    html = html.replaceAll('url("'+name+'")', 'url("'+copyFont(path.join(root,name),'orbit_'+name)+'")');
  }
  return { html, sounds, cues };
}

// 局部补标时也使用相同的 WAV。静音或旧样式保留压缩音轨直拷。
export function patchOrbitAudio(sounds, { compArgs, filters, stageProj, nextInputIdx, totalDuration, hasAudio, split }) {
  if (!sounds?.length) return () => hasAudio ? ['-map', '0:a:0', '-c:a', 'copy'] : ['-an'];
  const audio = [];
  const format = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  if (hasAudio) {
    filters.push('[0:a:0]' + format + '[orbit_base]');
    audio.push('[orbit_base]');
  }
  for (const [i, { pcm, at, volume }] of sounds.entries()) {
    const dst = path.join(stageProj, 'orbit_' + i + '.wav');
    fs.writeFileSync(dst, pcm);
    compArgs.push('-i', dst);
    const channel = '[orbit_' + i + ']';
    filters.push('[' + (nextInputIdx+i) + ':a]' + format + ',volume=' + volume
      + ',adelay=' + Math.round(at*48000) + 'S:all=1' + channel);
    audio.push(channel);
  }
  filters.push(audio.join('') + 'amix=inputs=' + audio.length + ':normalize=0:duration=longest,apad,atrim=duration='
    + totalDuration + ',alimiter=limit=0.85:level=0:latency=1' + (split ? ',asplit=2[orbitA0][orbitA1]' : '[orbitA0]'));
  return index => ['-map', '[orbitA' + index + ']', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000'];
}
