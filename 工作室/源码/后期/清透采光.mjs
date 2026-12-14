import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 仅在公播叠层的临时渲染页上附加测光结果。底片不用进入模板或用户工程的 HTML。
export const CLEAR_GLASS_MARKER = '<meta name="hud-style" content="clear-glass">';
export const LIGHT_VERSION = 1;

export function isClearGlassStyle(style) {
  return typeof style === 'string' && /^(?:clear|clear-glass|[a-z0-9_-]+-clear)$/iu.test(style.trim());
}

export function hasClearGlassMarker(html) {
  return typeof html === 'string'
    && /<meta\s+name="hud-style"\s+content="(?:clear|clear-glass|[a-z0-9_-]+-clear)"\s*>/iu.test(html);
}

export function measureGlassLight(rgb, frames) {
  if (rgb.length !== frames * 48 * 27 * 3) throw new Error('清透公播测光帧数与底片不符');
  function sample(f, left, top, right, bottom) {
    let power = 0, warm = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const j = 3 * ((f * 27 + y) * 48 + x);
        const r = rgb[j], g = rgb[j + 1], b = rgb[j + 2];
        power += ((r * .23 + g * .68 + b * .09) / 255) ** 2;
        // 洞火只在中下部出现明亮的暖光时染到玻璃，避开暗色衣料和冷色雪面。
        if (r > 110 && r > g && g > b) warm += Math.max(0, (r - b - 24) / 180) * Math.min(1, g / 120);
      }
    }
    const area = (right - left) * (bottom - top);
    return [Math.sqrt(power / area), warm / area];
  }
  const levels = Array.from({ length: frames }, (_, f) => [
    sample(f, 1, 0, 14, 4)[0], sample(f, 33, 0, 47, 4)[0],
    sample(f, 1, 17, 22, 23)[0], Math.min(1, 3.7 * sample(f, 15, 14, 33, 26)[1]),
  ]);
  return levels.map((row, i) => row.map((value, j) => {
    let sum = 0, weight = 0;
    for (let k = -3; k <= 3; k++) {
      const other = levels[i + k];
      if (!other || Math.abs(other[j] - value) > .195) continue;
      sum += other[j] * (4 - Math.abs(k));
      weight += 4 - Math.abs(k);
    }
    return +(sum / weight).toFixed(4);
  }));
}

// 一个叠层窗口只解码一次。上沿图带只送到玻璃层，辉光层仅使用四个亮度值。
export function sampleGlassWindow({ video, dir, fps, start, end, bins }) {
  const first = Math.max(0, Math.round(start * fps));
  const frames = Math.max(1, Math.round(end * fps) - first);
  const gridFile = path.join(dir, 'meter.rgb');
  const stripFile = i => path.join(dir, 'glass_' + i + '.jpg');
  const padFrames = Math.max(2, frames);
  execFileSync(bins.ffmpeg, [
    '-v', 'error', '-nostdin', '-y', '-threads', '4', '-ss', (first / fps).toFixed(7), '-i', video,
    '-filter_complex', `[0:v]tpad=stop_mode=clone:stop=${padFrames},split[whole][top];` +
      '[whole]scale=48:27:flags=area,format=rgb24[grid];' +
      '[top]crop=1920:200:0:0,scale=960:100:flags=area,format=yuvj444p[strip]',
    '-map', '[grid]', '-frames:v', String(frames), '-fps_mode', 'passthrough', '-f', 'rawvideo', gridFile,
    '-map', '[strip]', '-frames:v', String(frames), '-fps_mode', 'passthrough',
    '-q:v', '3', '-c:v', 'mjpeg', '-start_number', '0', stripFile('%d'),
  ], { env: bins.env, windowsHide: true });
  const levels = measureGlassLight(fs.readFileSync(gridFile), frames);
  const strips = levels.map((_, i) => fs.readFileSync(stripFile(i), 'base64'));
  return { first, fps, levels, strips };
}

export function attachGlassLight(html, light, pass, offset = 0) {
  if (!hasClearGlassMarker(html)) return html;
  const { first, fps, levels, strips } = light;
  // OpenFilm 传入 iframe 局部时间。恢复工程帧号，避免移动轨道后错取第一帧。
  const script = [
    '<script type="module">',
    'const levels=' + JSON.stringify(levels) + ';',
    'const strips=' + (pass === 'base' ? JSON.stringify(strips) : 'null') + ';',
    'const draw = window.film.frame.bind(window.film);',
    'window.film.frame = async (t, ...args) => {',
    '  const frame = Math.round((t + ' + (Number(offset) || 0) + ') * ' + fps + ') - ' + first + ';',
    '  const i = Math.max(0, Math.min(levels.length - 1, frame));',
    '  await window.sampleLight({meter: levels[i], src: strips ? "data:image/jpeg;base64," + strips[i] : null});',
    '  return draw(t, ...args);',
    '};',
    '</script>',
  ].join('\n');
  if (!/<\/body>/iu.test(html)) throw new Error('清透公播页缺失 body 结束标签');
  return html.replace(/<\/body>/iu, () => script + '\n</body>');
}
