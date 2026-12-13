import { markdownTables } from './卡片表格.mjs';
import { splitOpenFilmSrc } from './后期/原生工程.mjs';

const video = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/iu;
const still = /\.(?:png|jpe?g|webp|bmp|tiff?)$/iu;

function sourceInfo(cell) {
  const dest = cell.match(/\]\(\s*(?:<([^>]+)>|([^)]*?))\s*\)/u);
  const target = (dest?.[1] ?? dest?.[2] ?? cell).trim();
  const file = target.match(/^(.*\.[a-z][a-z0-9]{1,4})(?=\s|[@，,（(#?]|\/\d+:|$)/iu)?.[1] ?? target.split(/[?#]/u)[0];
  let name = file.split(/[\\/]/u).at(-1).trim();
  if (dest) {
    try { name = decodeURIComponent(name); }
    catch { name = ''; }
  }
  return { name, rest: cell.replace(file, '') };
}

function readTimes(text, frame) {
  const source = text.replace(/(?<=\d)\s*,\s*(?=[-\d])/gu, ',');
  const spans = [...source.matchAll(/#t=\s*([^#\s&)\]〉>，。；;）]*)/gu)].map(m => m[1]);
  if (frame && !spans.length) {
    const point = text.match(/(?:^|[\s/@（(，,]|时码[：:]?)(-?\d+(?::\d+){1,2}(?:\.\d+)?|-?\d+(?:\.\d+)?(?=秒|s\b|\s*$))(?=$|[\s）)秒]|s\b)/iu);
    if (point) spans.push(point[1]);
  }
  return spans;
}

// 文件列仅供匹配，不解析本机路径或访问链接。手录表与 ffprobe 自动扫描表使用不同的时间精度。
export function auditReuseIndex({ markdown, clips }) {
  const errors = [], warnings = [];
  const metrics = { clips: 0, frames: 0, scanned: 0, matched: 0, ranges: 0 };
  const result = { errors, warnings, metrics };
  if (typeof markdown !== 'string' || !markdown.trim()) {
    errors.push('缺少原片索引正文');
    return result;
  }
  const catalog = new Map();
  if (clips !== undefined) {
    if (!Array.isArray(clips)) errors.push('原片目录须为数组');
    else for (const c of clips) {
      if (typeof c?.clipId !== 'string' || !c.clipId.trim() || c.clipId.trim() !== c.clipId
          || /[\\/:<>"|?*\x00-\x1f]/u.test(c.clipId) || /^\.+$/u.test(c.clipId)
          || !Number.isFinite(c.videoDurationSec) || c.videoDurationSec <= 0
          || (c.durationSec !== undefined && (!Number.isFinite(c.durationSec) || c.durationSec <= 0))) {
        errors.push('原片目录需单一文件名和正数画面时长，容器时长如提供也须为正数');
        break;
      }
      const key = c.clipId.toLowerCase();
      if (catalog.has(key)) { errors.push('原片目录重名，无法唯一核对'); break; }
      catalog.set(key, c);
    }
    if (errors.length) return result;
  }
  let recognized = false;
  for (const { headers, rows } of markdownTables(markdown)) {
    const frame = headers.findIndex(s => /实?末帧来源/u.test(s));
    const range = headers.findIndex(s => /可用区间/u.test(s));
    const scan = headers.includes('规范镜号') && headers.includes('时长');
    const file = frame >= 0 ? frame : headers.findIndex(s => s.includes('文件名'));
    if (file < 0 || (frame < 0 && range < 0 && !scan)) continue;
    recognized = true;
    const shot = headers.findIndex(s => /集数.*镜号|^镜号$/u.test(s));
    for (const { cells, line } of rows) {
      const loc = '[原片索引] L' + line + ' ';
      if (scan && cells[headers.indexOf('规范镜号')] === '*(未扫描到视频文件)*' && cells[file] === '—') continue;
      metrics[frame >= 0 ? 'frames' : scan ? 'scanned' : 'clips']++;
      if (frame >= 0 && !/(?:EP\d+|第\d+集|预告|TRAILER)[\-_/·\s]*(?:(?:SEG|SHOT|S)\d+|\d+镜)/iu.test(cells[shot] || '')) {
        warnings.push(loc + '未识别集数和镜号');
      }
      const cell = cells[file] || '';
      const { name, rest } = sourceInfo(cell);
      if (frame >= 0 && still.test(name)) continue;
      const clip = catalog.get(name.toLowerCase());
      const duration = clip?.videoDurationSec;
      if (clip) {
        metrics.matched++;
        if (clip.clipId !== name) warnings.push(loc + '文件名大小写与目录不一致');
      } else if (!video.test(name)) warnings.push(loc + '未识别原片文件或截图');
      else if (clips !== undefined) errors.push(loc + '目录中没有这份原片');
      else warnings.push(loc + '缺少原片目录，未核文件及画面时长');
      if (scan) {
        const raw = cells[headers.indexOf('时长')] || '';
        if (!/^\d+(?:\.\d+)?s$/u.test(raw)) warnings.push(loc + '未识别扫描时长');
        else if (clip && Number(raw.slice(0, -1)) !== Number((clip.durationSec ?? duration).toFixed(2))) {
          if (clip.durationSec !== undefined) errors.push(loc + '扫描时长与容器时长不符');
          else warnings.push(loc + '扫描时长与画面时长不同，未提供容器时长，需核对音频尾部');
        }
        continue;
      }
      const times = readTimes(rest + ' ' + (cells[range] || ''), frame >= 0);
      if (!times.length) warnings.push(loc + (frame >= 0 ? '缺少可核的末帧时码' : '缺少可核的 #t=in,out'));
      for (const span of times) {
        const { start, end } = splitOpenFilmSrc('#t=' + span);
        if (span.split(',').length > 2 || [start, end].some(v => v !== null && !Number.isFinite(v))
            || (end !== null && end <= (start ?? 0))) {
          errors.push(loc + '原片时码无效或出点不晚于入点');
        } else if (duration !== undefined && ((start ?? 0) >= duration || (end ?? 0) > duration)) {
          errors.push(loc + '原片时码超出画面范围');
        } else if (start === null || (frame < 0 && end === null)) {
          warnings.push(loc + '未登记完整裁点');
        } else if (end !== null) metrics.ranges++;
      }
    }
  }
  if (!recognized) warnings.push('未识别原片或实末帧表头');
  else if (!metrics.clips && !metrics.frames && !metrics.scanned) warnings.push('原片索引为空，未核素材');
  return result;
}
