#!/usr/bin/env node
import fs from 'node:fs';
import { isHeadlessMannequinAsset } from './连戏与批处理门禁.mjs';
import { checkRequiredRefs } from './声明参考核验.mjs';
import { commitFileBatchAtomically } from './分集派生与核验.mjs';
import { 文件摘要 } from './存储.mjs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

export const imageTooLarge = bytes => bytes >= 10 * 1024 * 1024;
const BG_DIST_THRESHOLD = 45;

export function imageReadiness(width, height, bytes) {
  const minEdgePx = Math.min(width, height);
  return {
    minEdgePx,
    belowMinDim300: minEdgePx < 300,
    belowPreferred768: minEdgePx < 768,
    sendable: minEdgePx >= 300 && !imageTooLarge(bytes),
  };
}

function artAsset(value) {
  const m = typeof value === 'string' && /^([A-Z][A-Z0-9_-]{1,39})-(CHAR|GRP|MEDIA|LOC|PROP)-\d+(?:@\d+(?:\.\d+){0,2})?$/u.exec(value);
  if (m) return { project:m[1], kind:m[2], id:value.split('@')[0] };
}

function imageAsset(ref, label, errors) {
  const a = artAsset(ref?.asset_id), b = artAsset(ref?.assetId);
  if (a && b && a.id !== b.id) errors.push(label + '编号冲突');
  return a ?? b;
}

function checkWardrobe({ mainColors, collar, fourView, prompt = '' }, errors, warnings) {
  if (mainColors !== undefined) {
    const palette = Array.isArray(mainColors) ? mainColors : [];
    const colors = palette.map(c => typeof c === 'string' ? c.normalize('NFKC').trim().toLowerCase() : '');
    if (!colors.length || colors.includes('')) warnings.push('服装主色表有空项或格式无效，待核');
    const count = new Set(colors.filter(Boolean)).size;
    if (count > 3) errors.push('服装主色去重后有 ' + count + ' 种，上限 3 种');
  }
  // 只取独立的正向祈使句，跳过否定、引语和“勿写露锁骨”等模板说明。
  const clauses = prompt.normalize('NFKC').replace(/“[^”]*”|"[^"]*"|「[^」]*」/gu, '')
    .split(/[。.!?;\n]/u).filter(s => !/^\s*(?:负面(?:词|提示词|清单|约束)?|禁止项?|严禁|不允许|禁用|不要|避免|反向提示词)\s*:/u.test(s))
    .flatMap(s => s.split(',')).map(s => s.trim());
  const expose = clauses.some(s => /^(?:正面(?:栏|全身)?[: ]*)?(?:要求|必须|需|清晰|自然|微微)?露(?:出)?锁骨(?:线条)?$/u.test(s));
  if (expose && collar === '高领') errors.push('高领服装与露锁骨指令冲突，请改用不遮挡肩部与前胸结构');
  else if (expose && collar == null && clauses.some(s => /^(?:服装:|领型:|身穿|穿着)?高领/u.test(s))) {
    warnings.push('疑似高领与露锁骨冲突，请核实是否为同一套服装');
  }
  if (fourView === undefined) return;
  const order = [/^(?:胸上正脸特写|脸部特写)$/u, /^正面全身$/u, /^(?:右侧|侧面|正侧面)全身$/u, /^(?:正背|背面|正背面)全身$/u];
  const { columns, sideDeg, sideFacing, armDeg, pose, emptyHands } = fourView ?? {};
  if (!Array.isArray(columns) || columns.length !== 4 || columns.some((v, i) => typeof v !== 'string' || !order[i].test(v.trim()))) {
    warnings.push('四视图栏序待核，左起应为胸上正脸特写、正面全身、右侧全身、正背全身');
  }
  if (sideDeg !== 90 || !['right', '朝右', '右'].includes(sideFacing)) warnings.push('四视图正侧角待核，应为朝右 90°');
  if (armDeg !== 25 || !['A-Pose', 'A姿'].includes(pose) || emptyHands !== true) warnings.push('四视图站姿待核，建议空手 A-Pose、双臂离体约 25°');
}

// 只匹配模板原样槽位，不把填好的〔文字〕、版式标题或动作标记一并拦下。
let artSlots;
export function checkArtPrompt(request, errors, warnings) {
  const { prompt, images, ownerTag, role, requiredMasters } = request;
  if (prompt?.includes('〔')) {
    artSlots ??= new Set(fs.readFileSync(new URL('../资料来源/角色与场景生图实战模板.md', import.meta.url), 'utf8')
      .match(/〔[^〔〕\r\n]+〕/gu));
    for (const slot of artSlots) if (prompt.includes(slot)) errors.push('生图模板未替换 ' + slot);
  }
  const target = artAsset(ownerTag);
  const owner = target?.project;
  const anchors = images.filter(i => typeof i?.role === 'string' && /^画风锚点(?:纯图)?$/u.test(i.role.trim()));
  checkWardrobe(request, errors, warnings);
  const refine = /^(?:关键帧)?二(?:轮|次)(?:精修|重绘)$/u.test(role);
  if (refine && requiredMasters === undefined) {
    if (['CHAR', 'PROP'].includes(target?.kind)) {
      // ownerTag 指向本次产物，不能拿它的版本号代替原母版版号。
      checkRequiredRefs([{ assetId:target.id }], images, '精修母版', errors, warnings, { masters:true });
      warnings.push('精修母版未指定原版号，版本待核');
    } else warnings.push('精修未列明主体固定母版，待核');
  } else checkRequiredRefs(requiredMasters, images, '精修母版', errors, warnings, { masters:true });
  const comedy = ['夸张喜剧', '夸张颜艺', '超现实喜剧'].includes(role);
  if (!prompt && !comedy && !refine) return;
  if (comedy && !images.some(i => /^(?:夸张)?(?:表情|动作|表情\/动作)(?:垫图|参考图?)$/u.test(i?.role))) {
    errors.push('夸张喜剧缺表情或动作垫图');
  }
  if (role === '双参考换装') {
    if (images[0]?.role !== '清晰四视图' || images[1]?.role !== '服装正背图') errors.push('双参考换装需图 1 清晰四视图、图 2 服装正背图');
    const original = imageAsset(images[0], '图 1 角色', errors);
    if (target?.kind !== 'CHAR' || original?.kind !== 'CHAR') warnings.push('图 1 与换装对象缺少可核对的角色编号');
    else if (original.id !== target.id) errors.push('图 1 的角色编号与换装对象不符');
  }
  if ((comedy || ['CHAR', 'GRP'].includes(target?.kind)) && !anchors.length) {
    if (role === '立项首图') warnings.push('请核实立项首图豁免，未核拍板记录。');
    else errors.push('人物生图或返修缺本剧画风锚点纯图');
  }
  if (!anchors.length) return;
  const first = prompt?.trim().split(/[。！？!?\n]/u, 1)[0];
  if (prompt && (!/(?:只|仅)(?:参考|继承|沿用|借鉴).*(?:画风|风格|笔触|材质)/u.test(first)
    || !/(?:不|禁止|严禁)(?:拷贝|复制|照搬|继承|沿用).*(?:身份|人物|角色)/u.test(first))) {
    warnings.push('已附画风锚点，请核首句是否声明仅继承画风材质、不拷贝角色身份。');
  }
  for (const ref of anchors) {
    const source = imageAsset(ref, ref.name + ' 锚点', errors)?.project;
    if (source && owner && source !== owner) errors.push(ref.name + ' 画风锚点归属 ' + source + ' 与 ' + owner + ' 不符');
    else if (!source || !owner) warnings.push(ref.name + ' 画风锚点缺少可核对的归属编号');
  }
}

// 已过 imageHeader 的非交错 8 位 RGB/RGBA PNG。按行还原 PNG 滤波，只统计高亮白色横纵线。
// 不可解码、非支持编码、白墙和较粗亮带均留给人工，不凭像素推断实景机位。
function centeredWhiteCross(bytes, { type, width: w, height: h }) {
  if (type !== 'image/png' || bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[28] !== 0
    || w * h > 16 * 1024 * 1024) return null;
  const channels = bytes[25] === 2 ? 3 : 4;
  const stride = 1 + w * channels;
  const chunks = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const n = bytes.readUInt32BE(at);
    const tag = bytes.toString('latin1', at + 4, at + 8);
    if (tag === 'IEND') break;
    if (tag === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + n));
    at += n + 12;
  }
  let pixels;
  try { pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * h }); }
  catch { return null; }
  if (pixels.length !== stride * h) return null;
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    const start = y * stride + 1, filter = pixels[start - 1];
    if (filter > 4) return null;
    for (let i = start; filter && i < start + w * channels; i++) {
      const a = i >= start + channels ? pixels[i - channels] : 0;
      const b = y ? pixels[i - stride] : 0;
      const c = y && i >= start + channels ? pixels[i - stride - channels] : 0;
      if (filter === 4) {
        const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
        pixels[i] += da <= db && da <= dc ? a : db <= dc ? b : c;
      } else pixels[i] += filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
    }
    for (let x = 0, i = start; x < w; x++, i += channels) {
      if (pixels[i] >= 245 && pixels[i + 1] >= 245 && pixels[i + 2] >= 245 && (channels === 3 || pixels[i + 3] >= 245)) {
        rows[y]++;
        cols[x]++;
      }
    }
  }
  const thinCenter = (counts, span) => {
    const half = counts.length / 2;
    const radius = Math.max(2, Math.ceil(counts.length * 0.01));
    const line = i => counts[i] >= span * 0.98;
    return (line(Math.floor(half)) || line(Math.ceil(half) - 1))
      && !line(Math.floor(half) - radius) && !line(Math.floor(half) + radius);
  };
  return thinCenter(rows, w) && thinCenter(cols, h);
}

export function checkArtBoard({ name, role }, bytes, header, warnings) {
  const scene = role === '常驻空景' || /(?:^|_)常驻空景\.(?:png|jpe?g)$/iu.test(name);
  if (!scene && role !== '清晰四视图' && !/(?:^|_)清晰四视图\.(?:png|jpe?g)$/iu.test(name)) return;
  if (Math.abs(header.width * 9 / (header.height * 16) - 1) > 0.01) warnings.push(name + ' 母版偏离横向 16:9');
  if (scene && !imageTooLarge(bytes.length)) {
    const cross = centeredWhiteCross(bytes, header);
    if (cross === false) warnings.push(name + ' 未识别居中细白十字线，请复核 2×2 等分空景');
    if (cross === null) warnings.push(name + ' 未核分隔线，请人工确认 2×2 等分空景');
  }
}

function imageNames(ref) {
  return [ref.rel, ref.file, ref.path].filter(p => typeof p === 'string').map(p => path.win32.basename(p));
}

// onScreenCast 只收明确的同框人物。未登记的图槽只能列待核，不能拿其他角色或其他镜头的图补位。
function checkCastImages(seg, cast, refs, errors, warnings) {
  const charId = value => typeof value === 'string' && /^[A-Z][A-Z0-9_-]{1,39}-CHAR-\d+$/u.test(value) ? value : null;
  function resolveId(value) {
    const ids = new Set([value?.asset_id, value?.assetId, value?.characterId].map(charId).filter(Boolean));
    if (ids.size > 1) {
      errors.push(seg + ' 角色编号冲突 ' + [...ids].join(' / '));
      return false;
    }
    return ids.values().next().value ?? null;
  }
  const ids = cast == null ? [] : Array.isArray(cast) ? cast.map(resolveId) : [null];
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    warnings.push(seg + ' 同框角色资产号缺失或重复，分人绑图待核');
    return;
  }
  const slots = [];
  const view = /_(脸部特写|送模四视图|清晰四视图|[正侧背]面全身)(?:_面部模糊)?(?:_中性灰送模)?\.(?:png|jpe?g)$/iu;
  for (const ref of refs ?? []) {
    if (!ref || ref.isKeyFrame || ref.mediaType === 'audio' || ref.mediaType === 'video') continue;
    const id = resolveId(ref);
    if (id === false) continue;
    const views = new Set(imageNames(ref).map(name => view.exec(name)?.[1]).filter(Boolean));
    if (views.size > 1) {
      errors.push(seg + ' 图槽视角冲突 ' + [...views].join(' / '));
      continue;
    }
    const split = views.values().next().value;
    const label = typeof ref.role === 'string' ? ref.role.trim() : '';
    const role = /^(?:角色|人物)(?:图|参考图?|定妆)?$/u.test(label) ? '' : label;
    if (split && role && split !== role) continue;
    slots.push({ id, role:split || role, image:ref.mediaType === 'image' });
  }
  for (const [i, id] of ids.entries()) {
    const { closeUpFace, colorTag } = cast[i];
    if (closeUpFace != null && typeof closeUpFace !== 'boolean') warnings.push(seg + ' ' + id + ' 近景露脸标记无效，脸图待核');
    if (ids.length === 2) {
      if (colorTag == null) warnings.push(seg + ' ' + id + ' 双人服装主色待核');
      else if (typeof colorTag !== 'string' || ![3,4,5].includes([...colorTag.replace(/\s/gu,'')].length)) {
        errors.push(seg + ' ' + id + ' 服装主色须为 3–5 字');
      }
    }
    const need = ids.length >= 3 ? '送模四视图' : closeUpFace === true ? '脸部特写' : null;
    if (!need || slots.some(s => s.image && s.role === need && s.id === id)) continue;
    const uncertain = !Array.isArray(refs) || slots.some(s => (!s.id || s.id === id) && (!s.role || s.role === need));
    const label = seg + ' ' + id + ' ' + need;
    if (uncertain) warnings.push(label + ' 待核，图槽未标全角色编号、类型或用途');
    else errors.push(label + ' 缺失，请核对同镜实绑');
  }
}

export function auditBoundImageRefs(items) {
  const errors = [];
  const warnings = [];
  const bindings = new Map();
  for (const { seg, ownerTag, refs, onScreenCast } of items) {
    checkCastImages(seg, onScreenCast, refs, errors, warnings);
    const owner = typeof ownerTag === 'string'
      && /^([A-Z][A-Z0-9_-]{1,39}?)-(?:EP|SHOT)-\d+(?:@\d+(?:\.\d+){0,2})?$/u.exec(ownerTag)?.[1];
    for (const ref of refs ?? []) {
      if (ref?.mediaType !== 'image') continue;
      if (imageNames(ref).some(isHeadlessMannequinAsset)
        || (typeof ref.role === 'string' && /^(?:无头(?:空气|服装)?|空气|服装)人台$/u.test(ref.role.trim()))) {
        errors.push(seg + ' 无头服装人台仅供静态换装，禁止传入视频参考');
      }
      const asset = ref.asset_id || ref.assetId;
      const source = typeof asset === 'string'
        && /^([A-Z][A-Z0-9_-]{1,39}?)-(?:MEDIA|CHAR|LOC|PROP)-\d+$/u.exec(asset)?.[1];
      if (owner && source && owner !== source && typeof ref.role === 'string' && /^画风锚点(?:纯图)?$/u.test(ref.role.trim())) {
        warnings.push(`${seg} 画风锚图来自 ${source}，请核对与本剧 ${owner} 的归属。`);
      }
      const rel = ref.rel ?? ref.file ?? ref.path;
      const { version, sha256 } = ref;
      if (![asset, version, rel, sha256].every(v => typeof v === 'string' && v.trim())
        || !/^[a-f0-9]{64}$/i.test(sha256.trim())) continue;
      const key = JSON.stringify([asset, version, path.posix.normalize(rel.replaceAll('\\', '/'))]);
      const sha = sha256.trim().toLowerCase();
      const first = bindings.get(key);
      if (!first) bindings.set(key, { seg, sha });
      else if (first.sha !== sha) {
        errors.push(`${first.seg} 与 ${seg} 的 ${asset}@${version} 同图 ${rel} 声明了不同 SHA-256。`);
      }
    }
  }
  return { errors, warnings };
}

/** Locate working ffmpeg and ffprobe executables on this machine. */
export function resolveMediaTools() {
  const candidates = [
    process.env.FFMPEG_PATH,
    process.env.OPENFILM_FFMPEG_DIR && path.join(process.env.OPENFILM_FFMPEG_DIR, 'ffmpeg.exe'),
    'D:/openfilm/resources/runtime/ffmpeg/ffmpeg.exe',
    'D:/stable/data/ffmpeg/ffmpeg.exe',
    'ffmpeg',
  ].filter(Boolean);

  for (const ff of candidates) {
    if (ff === 'ffmpeg' || fs.existsSync(ff)) {
      const fp = process.env.FFPROBE_PATH || (ff === 'ffmpeg' ? 'ffprobe' : path.join(path.dirname(ff), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'));
      if (ff === 'ffmpeg' || fs.existsSync(fp)) return { ffmpeg: ff, ffprobe: fp };
      return { ffmpeg: ff, ffprobe: 'ffprobe' };
    }
  }
  throw new Error('未找到 ffmpeg，请设置 FFMPEG_PATH 或安装 ffmpeg。');
}

/** Query exact image width and height via ffprobe. */
export function probeImageSize(filePath, ffprobe) {
  const out = execFileSync(ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0:s=x',
    filePath,
  ], { encoding: 'utf8' }).trim();
  const [w, h] = out.split('x').map(Number);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error(`无法读取图片尺寸: ${filePath} (${out})`);
  }
  return { width: w, height: h };
}

/** Decode any image to a raw rgb24 Buffer at its original resolution. */
export function decodeRgb24(filePath, ffmpeg) {
  return execFileSync(ffmpeg, [
    '-v', 'error',
    '-i', filePath,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    'pipe:1',
  ], { maxBuffer: 256 * 1024 * 1024 });
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Sample background color from corners and top-edge midpoints. */
function detectBackgroundColor(rgb, W, H) {
  const pts = [
    [2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3],
    [Math.floor(W * 0.37), 2], [Math.floor(W * 0.56), 2], [Math.floor(W * 0.76), 2],
  ];
  const rs = [], gs = [], bs = [];
  for (const [x, y] of pts) {
    const cx = Math.max(0, Math.min(W - 1, x));
    const cy = Math.max(0, Math.min(H - 1, y));
    const i = (cy * W + cx) * 3;
    rs.push(rgb[i]);
    gs.push(rgb[i + 1]);
    bs.push(rgb[i + 2]);
  }
  return [median(rs), median(gs), median(bs)];
}

function isFg(rgb, idx, bg) {
  return Math.abs(rgb[idx] - bg[0]) + Math.abs(rgb[idx + 1] - bg[1]) + Math.abs(rgb[idx + 2] - bg[2]) > BG_DIST_THRESHOLD;
}

/** Split canvas into 4 horizontal character columns using foreground projection. */
function detectFourColumns(rgb, W, H, bg) {
  const colCounts = new Int32Array(W);
  const yStart = Math.floor(H * 0.01);
  const yEnd = Math.floor(H * 0.99);
  for (let y = yStart; y < yEnd; y += 2) {
    const rowOff = y * W * 3;
    for (let x = 0; x < W; x++) {
      if (isFg(rgb, rowOff + x * 3, bg)) colCounts[x]++;
    }
  }
  const minRunPx = Math.max(3, Math.floor((yEnd - yStart) * 0.02));
  const gapMerge = Math.max(4, Math.floor(W * 0.008));
  const rawSegs = [];
  let inSeg = false;
  let segStart = 0;
  for (let x = 0; x < W; x++) {
    const active = colCounts[x] >= minRunPx;
    if (active && !inSeg) {
      inSeg = true;
      segStart = x;
    } else if (!active && inSeg) {
      inSeg = false;
      rawSegs.push([segStart, x - 1]);
    }
  }
  if (inSeg) rawSegs.push([segStart, W - 1]);

  const merged = [];
  for (const seg of rawSegs) {
    if (!merged.length || seg[0] - merged[merged.length - 1][1] > gapMerge) {
      merged.push([...seg]);
    } else {
      merged[merged.length - 1][1] = seg[1];
    }
  }

  const valid = merged.filter(([a, b]) => b - a >= W * 0.04);
  if (valid.length === 4) {
    const res = valid.map(([x1, x2]) => ({ x1, x2 }));
    res.usedFallback = false;
    return res;
  }

  // Fallback: locate actual low-density valleys in 3 split windows before falling back to fixed ratios.
  const findValley = (loRatio, hiRatio, defaultRatio) => {
    const lo = Math.max(4, Math.floor(W * loRatio));
    const hi = Math.min(W - 5, Math.floor(W * hiRatio));
    if (lo > hi) return Math.floor(W * defaultRatio);
    let bestX = Math.floor(W * defaultRatio);
    let bestVal = Infinity;
    const center = (lo + hi) / 2;
    for (let x = lo; x <= hi; x++) {
      const score = colCounts[x] + Math.abs(x - center) * 0.01;
      if (score < bestVal) {
        bestVal = score;
        bestX = x;
      }
    }
    return bestX;
  };
  const v1 = findValley(0.21, 0.39, 0.36);
  const v2 = Math.max(v1 + 16, findValley(0.45, 0.61, 0.56));
  const v3 = Math.max(v2 + 16, findValley(0.68, 0.83, 0.76));
  const fallback = [
    { x1: 0, x2: Math.max(1, v1 - 1) },
    { x1: Math.min(W - 4, v1 + 1), x2: Math.max(v1 + 2, v2 - 1) },
    { x1: Math.min(W - 3, v2 + 1), x2: Math.max(v2 + 2, v3 - 1) },
    { x1: Math.min(W - 2, v3 + 1), x2: W - 1 },
  ];
  fallback.usedFallback = true;
  return fallback;
}

function isSkinPixel(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // 排除极高饱和纯金/明黄发色（g 接近 r 且 b 极低），降低金发误吸进肤色框的风险
  if (g > r * 0.86 && b < 85 && (r - b) > 100) return false;
  return r > 90 && g > 40 && b > 20 && (max - min) > 12 && r > g && r > b && (r - g) >= 6 && (r - b) >= 14;
}

function getColumnHeadInfo(rgb, W, H, bg, xStart, xEnd) {
  let figTop = H;
  let figBottom = 0;
  for (let y = 2; y < H - 2; y += 2) {
    const rowOff = y * W * 3;
    for (let x = xStart; x <= xEnd; x += 2) {
      if (isFg(rgb, rowOff + x * 3, bg)) {
        if (y < figTop) figTop = y;
        if (y > figBottom) figBottom = y;
      }
    }
  }
  if (figTop >= figBottom) {
    throw new Error(`未在列 [${xStart}..${xEnd}] 内检测到前景人物。`);
  }
  const figH = figBottom - figTop;
  const searchYEnd = Math.min(H - 2, figTop + Math.round(figH * 0.22));
  const geomYEnd = Math.min(H - 2, figTop + Math.round(figH * 0.135));

  let hx1 = xEnd, hx2 = xStart, hy1 = geomYEnd, hy2 = figTop;
  let fgSumX = 0, fgCnt = 0;
  const skinPts = [];

  for (let y = figTop; y <= searchYEnd; y++) {
    const rowOff = y * W * 3;
    for (let x = xStart; x <= xEnd; x++) {
      const i = rowOff + x * 3;
      if (isFg(rgb, i, bg)) {
        if (y <= geomYEnd) {
          if (x < hx1) hx1 = x;
          if (x > hx2) hx2 = x;
          if (y < hy1) hy1 = y;
          if (y > hy2) hy2 = y;
        }
        fgSumX += x;
        fgCnt++;
        if (isSkinPixel(rgb[i], rgb[i + 1], rgb[i + 2])) {
          skinPts.push([x, y]);
        }
      }
    }
  }

  let skinBox = null;
  if (skinPts.length >= 25) {
    let minY = searchYEnd;
    for (const [, y] of skinPts) if (y < minY) minY = y;
    const maxFaceY = minY + Math.round(figH * 0.105);
    const facePts = skinPts.filter(([, y]) => y <= maxFaceY);
    if (facePts.length >= 20) {
      let sx1 = xEnd, sx2 = xStart, sy1 = maxFaceY, sy2 = minY, sumX = 0, sumY = 0;
      for (const [x, y] of facePts) {
        if (x < sx1) sx1 = x;
        if (x > sx2) sx2 = x;
        if (y < sy1) sy1 = y;
        if (y > sy2) sy2 = y;
        sumX += x;
        sumY += y;
      }
      skinBox = {
        x1: sx1, x2: sx2, y1: sy1, y2: sy2,
        avgX: sumX / facePts.length,
        avgY: sumY / facePts.length,
        count: facePts.length,
      };
    }
  }

  return {
    x1: hx1, x2: hx2, y1: hy1, y2: hy2,
    figTop, figBottom, figH,
    fgAvgX: fgCnt ? fgSumX / fgCnt : (hx1 + hx2) / 2,
    skinBox,
  };
}

/** Infer whether the side-profile head faces left or right using skin-vs-head centroid or skull geometry. */
function detectSideFacing(rgb, W, bg, info, explicitDir) {
  if (explicitDir === 'left' || explicitDir === 'right') return explicitDir;
  if (info.skinBox) {
    return info.skinBox.avgX < info.fgAvgX ? 'left' : 'right';
  }
  const h = Math.max(10, info.y2 - info.y1);
  const upY1 = info.y1 + Math.round(h * 0.12);
  const upY2 = info.y1 + Math.round(h * 0.44);
  const lowY1 = info.y1 + Math.round(h * 0.46);
  const lowY2 = info.y1 + Math.round(h * 0.86);

  const scanRange = (yA, yB) => {
    let minX = info.x2;
    let maxX = info.x1;
    for (let y = yA; y <= yB; y++) {
      const rowOff = y * W * 3;
      for (let x = info.x1; x <= info.x2; x++) {
        if (isFg(rgb, rowOff + x * 3, bg)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    return { minX, maxX };
  };
  const up = scanRange(upY1, upY2);
  const low = scanRange(lowY1, lowY2);
  return (low.minX - up.minX) >= (up.maxX - low.maxX) ? 'right' : 'left';
}

function clampEllipse(el, minX, maxX, H) {
  const rx = Math.max(8, Math.round(el.rx));
  const ry = Math.max(8, Math.round(el.ry));
  const cx = Math.max(minX + rx + 2, Math.min(maxX - rx - 2, Math.round(el.cx)));
  const cy = Math.max(ry + 2, Math.min(H - ry - 2, Math.round(el.cy)));
  return { cx, cy, rx, ry };
}

/** Auto-compute front and side face blur ellipses with strict protection bounds for Col 0 & Col 3. */
export function computeFaceBlurPlan(rgb, W, H, options = {}) {
  const bg = detectBackgroundColor(rgb, W, H);
  const cols = detectFourColumns(rgb, W, H, bg);
  const protectLeftEndX = cols[0].x2 + 2;
  const protectRightStartX = cols[3].x1 - 2;

  const frontInfo = getColumnHeadInfo(rgb, W, H, bg, cols[1].x1, cols[1].x2);
  const sideInfo = getColumnHeadInfo(rgb, W, H, bg, cols[2].x1, cols[2].x2);
  const sideDir = detectSideFacing(rgb, W, bg, sideInfo, options.sideDir || 'auto');

  const frontRBase = frontInfo.figH * 0.041;
  const sideRBase = sideInfo.figH * 0.036;

  const autoFront = clampEllipse(frontInfo.skinBox ? {
    cx: (frontInfo.skinBox.x1 + frontInfo.skinBox.x2) / 2,
    cy: frontInfo.skinBox.y1 + Math.max(frontInfo.figH * 0.022, (frontInfo.skinBox.y2 - frontInfo.skinBox.y1) * 0.43),
    rx: Math.max(frontRBase, (frontInfo.skinBox.x2 - frontInfo.skinBox.x1) * 0.62),
    ry: Math.max(frontRBase * 1.05, (frontInfo.skinBox.y2 - frontInfo.skinBox.y1) * 0.56),
  } : {
    cx: (frontInfo.x1 + frontInfo.x2) / 2,
    cy: frontInfo.y1 + Math.max(16, frontInfo.y2 - frontInfo.y1) * 0.50,
    rx: frontRBase,
    ry: frontRBase * 1.05,
  }, protectLeftEndX, protectRightStartX, H);

  const autoSide = clampEllipse(sideInfo.skinBox ? {
    cx: sideDir === 'right'
      ? Math.max(sideInfo.skinBox.avgX, sideInfo.skinBox.x2 - sideRBase * 0.45)
      : Math.min(sideInfo.skinBox.avgX, sideInfo.skinBox.x1 + sideRBase * 0.45),
    cy: sideInfo.skinBox.y1 + Math.max(sideInfo.figH * 0.022, (sideInfo.skinBox.y2 - sideInfo.skinBox.y1) * 0.43),
    rx: sideRBase,
    ry: sideRBase * 1.15,
  } : {
    cx: sideDir === 'right' ? sideInfo.x2 - sideRBase * 0.85 : sideInfo.x1 + sideRBase * 0.85,
    cy: sideInfo.y1 + Math.max(16, sideInfo.y2 - sideInfo.y1) * 0.49,
    rx: sideRBase,
    ry: sideRBase * 1.15,
  }, protectLeftEndX, protectRightStartX, H);

  return {
    bg,
    cols,
    usedColumnFallback: Boolean(cols.usedFallback),
    protectLeftEndX,
    protectRightStartX,
    sideDir,
    front: options.front || autoFront,
    side: options.side || autoSide,
    frontInfo,
    sideInfo,
  };
}

function parseEllipseArg(raw, label) {
  if (!raw) return null;
  const parts = String(raw).split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`${label} 参数格式应为 cx,cy,rx,ry，实际收到: ${raw}`);
  }
  return { cx: Math.round(parts[0]), cy: Math.round(parts[1]), rx: Math.round(parts[2]), ry: Math.round(parts[3]) };
}

/** Verify zero pixel drift in protected left/back columns and active blur inside both target ellipses. */
export function verifyPixelDiff(origRgb, outRgb, W, H, plan) {
  let leftMaxDiff = 0;
  let backMaxDiff = 0;
  let frontChanged = 0;
  let sideChanged = 0;

  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 3;
    for (let x = 0; x <= plan.protectLeftEndX && x < W; x++) {
      const i = rowOff + x * 3;
      const d = Math.max(Math.abs(origRgb[i] - outRgb[i]), Math.abs(origRgb[i + 1] - outRgb[i + 1]), Math.abs(origRgb[i + 2] - outRgb[i + 2]));
      if (d > leftMaxDiff) leftMaxDiff = d;
    }
    for (let x = Math.max(0, plan.protectRightStartX); x < W; x++) {
      const i = rowOff + x * 3;
      const d = Math.max(Math.abs(origRgb[i] - outRgb[i]), Math.abs(origRgb[i + 1] - outRgb[i + 1]), Math.abs(origRgb[i + 2] - outRgb[i + 2]));
      if (d > backMaxDiff) backMaxDiff = d;
    }
  }

  const countDiffInEllipse = (el) => {
    let changed = 0;
    const x1 = Math.max(0, el.cx - el.rx);
    const x2 = Math.min(W - 1, el.cx + el.rx);
    const y1 = Math.max(0, el.cy - el.ry);
    const y2 = Math.min(H - 1, el.cy + el.ry);
    for (let y = y1; y <= y2; y++) {
      const rowOff = y * W * 3;
      for (let x = x1; x <= x2; x++) {
        const i = rowOff + x * 3;
        if (origRgb[i] !== outRgb[i] || origRgb[i + 1] !== outRgb[i + 1] || origRgb[i + 2] !== outRgb[i + 2]) changed++;
      }
    }
    return changed;
  };
  frontChanged = countDiffInEllipse(plan.front);
  sideChanged = countDiffInEllipse(plan.side);

  return { leftMaxDiff, backMaxDiff, frontChanged, sideChanged };
}

function defaultOutputPath(inputPath) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  if (base.includes('清晰四视图')) {
    return path.join(dir, `${base.replace('清晰四视图', '送模四视图')}.png`);
  }
  return path.join(dir, `${base}_送模四视图.png`);
}

/** Strip clear/blur 4-view tokens and stray edge delimiters from a name or path stem. */
function stripFourViewTokens(raw) {
  return String(raw || '')
    .replace(/(?:[_\-\s]*(?:清晰四视图|送模四视图|四视图))+/gu, '')
    .replace(/^[_\-\s]+|[_\-\s]+$/gu, '');
}

/** Strip clear/blur 4-view markers so split single-view outputs never trigger clear4ViewPatterns. */
export function cleanSplitPrefix(inputPath) {
  const base = path.basename(String(inputPath || ''), path.extname(String(inputPath || '')));
  return stripFourViewTokens(base) || '角色';
}

/** Compute 4 non-overlapping column crop rectangles spanning the full canvas width [0..W). */
export function computeSplitCrops(cols, W, H) {
  if (!Array.isArray(cols) || cols.length !== 4) {
    throw new Error('需要 4 栏边界才能拆出单图。');
  }
  const preferEven = W % 2 === 0 && W >= 16;
  const cuts = [];
  for (let i = 0; i < 3; i++) {
    const minCut = Math.max(i + 1, cols[i].x2 + 1);
    const maxCut = Math.min(W - (3 - i), cols[i + 1].x1);
    let cut = Math.round((cols[i].x2 + 1 + cols[i + 1].x1) / 2);
    if (preferEven) cut = Math.round(cut / 2) * 2;
    if (minCut <= maxCut) {
      cut = Math.max(minCut, Math.min(maxCut, cut));
      if (preferEven && cut % 2 !== 0) {
        if (cut + 1 <= maxCut) cut += 1;
        else if (cut - 1 >= minCut) cut -= 1;
      }
    } else {
      const prev = i > 0 ? cuts[i - 1] + (preferEven ? 2 : 1) : (preferEven ? 2 : 1);
      cut = Math.max(prev, Math.min(W - (3 - i) * (preferEven ? 2 : 1), cut));
    }
    cuts.push(cut);
  }
  const bounds = [0, ...cuts, W];
  const keys = ['face', 'front', 'side', 'back'];
  const crops = {};
  for (let i = 0; i < 4; i++) {
    crops[keys[i]] = { x: bounds[i], y: 0, w: bounds[i + 1] - bounds[i], h: H };
  }
  return crops;
}

function planSplitFiles(input, output, { splitDir, splitPrefix, blurSplitFaces, neutralBg }) {
  const prefix = stripFourViewTokens(splitPrefix) || cleanSplitPrefix(input);
  if (/[/\\]/u.test(prefix)) throw new Error('拆图前缀禁止包含目录分隔符');
  const outDir = path.resolve(splitDir || path.join(path.dirname(output), `${prefix}_单图送模`));
  const names = { face: '脸部特写', front: '正面全身', side: '侧面全身', back: '背面全身' };
  const specs = Object.entries(names).map(([key, name]) => {
    const blur = blurSplitFaces && (key === 'front' || key === 'side');
    const stem = path.join(outDir, `${prefix}_${name}${blur ? '_面部模糊' : ''}`);
    return { key, src: blur ? output : input, file: stem + '.png', neutralFile: neutralBg ? stem + '_中性灰送模.png' : null };
  });
  return { outDir, prefix, specs };
}

function checkOutputPaths(input, outputs) {
  const paths = new Set();
  const ids = new Set();
  for (const file of [input, ...outputs.filter(Boolean)]) {
    const stat = file === input ? fs.statSync(file, { bigint: true })
      : fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (file !== input && stat && (stat.isSymbolicLink() || stat.nlink > 1n)) {
      throw new Error(`禁止写入符号链接或多重硬链接输出：${file}`);
    }
    const id = stat?.ino ? stat.dev + ':' + stat.ino : null;
    let ancestor = file;
    while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
    const actual = path.join(fs.realpathSync(ancestor), path.relative(ancestor, file));
    const canonical = process.platform === 'win32' ? actual.toLowerCase() : actual;
    if (paths.has(canonical) || (id && ids.has(id))) {
      throw new Error(`输出路径禁止与输入原图相同或与其他输出重合：${file}`);
    }
    paths.add(canonical);
    if (id) ids.add(id);
  }
}

function measuredSplitSize(file, key, w, h, ffprobe) {
  const { width, height } = probeImageSize(file, ffprobe);
  if (width !== w || height !== h) {
    throw new Error(`单图裁切尺寸异常 (${key}): ${width}x${height} != ${w}x${h}`);
  }
  const bytes = fs.statSync(file).size;
  return { width, height, ...imageReadiness(width, height, bytes), bytes, sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)) };
}

export function commitSplitImages(images, sheet) {
  const writes = [];
  for (const { targetPath, content } of images) {
    if (!fs.existsSync(targetPath)) {
      writes.push({ targetPath, content, expectedSha256: null });
    } else if (!fs.readFileSync(targetPath).equals(content)) {
      throw Error('已有拆图与本次内容不同，禁止覆盖旧图，请另选拆图前缀或目录：' + targetPath);
    }
  }
  if (sheet) writes.push(sheet);
  commitFileBatchAtomically(writes);
}

function splitFourViewOutputs({ outDir, prefix, specs }, cols, W, H, ffmpeg, ffprobe, tempDir) {
  const crops = computeSplitCrops(cols, W, H);
  const images = [];
  const files = {};
  const sizes = {};
  const neutralFiles = {};
  const neutralSizes = {};
  for (const spec of specs) {
    const s = { ...spec, crop: crops[spec.key], file: path.join(tempDir, spec.key + '.png') };
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', s.src,
      '-vf', `format=rgb24,crop=${s.crop.w}:${s.crop.h}:${s.crop.x}:${s.crop.y}`,
      '-frames:v', '1',
      s.file,
    ]);
    files[s.key] = spec.file;
    sizes[s.key] = measuredSplitSize(s.file, s.key, s.crop.w, s.crop.h, ffprobe);
    images.push({ targetPath: spec.file, content: fs.readFileSync(s.file) });

    if (s.neutralFile) {
      // 导出真 18% 中性灰底（#7F7F7F）、偶数分辨率且消除抗锯齿发丝白边的送模副本：
      // 自适应识别单图实测亮底色，对连通背景及抗锯齿半透明白混色边缘做连续 alpha 去白边合成（不误伤人物眼白与面部内区）
      const padW = Math.ceil(Math.max(s.crop.w, s.crop.h * 0.65) / 2) * 2;
      const padH = Math.ceil(s.crop.h / 2) * 2;
      const ox = Math.floor((padW - s.crop.w) / 2);
      const oy = Math.floor((padH - s.crop.h) / 2);
      const nFile = path.join(tempDir, spec.key + '_neutral.png');
      const w = s.crop.w;
      const h = s.crop.h;
      const rawRgb = execFileSync(ffmpeg, [
        '-v', 'error', '-i', s.file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
      ], { maxBuffer: Math.max(16 * 1024 * 1024, w * h * 4) });
      const bg = detectBackgroundColor(rawRgb, w, h);
      const bgMin = Math.min(bg[0], bg[1], bg[2]);
      const useAdaptiveBg = bgMin >= 195;
      const refBg = useAdaptiveBg ? bg : [255, 255, 255];
      const bgDist = (idx) => {
        const p = idx * 3;
        return Math.max(
          Math.abs(rawRgb[p] - refBg[0]),
          Math.abs(rawRgb[p + 1] - refBg[1]),
          Math.abs(rawRgb[p + 2] - refBg[2]),
        );
      };
      const visited = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      let qHead = 0;
      let qTail = 0;
      const CORE_BG_DIST = 22;
      const HALO_MAX_DIST = 78;
      const enqueue = (x, y) => {
        const idx = y * w + x;
        if (visited[idx] || bgDist(idx) > CORE_BG_DIST) return;
        visited[idx] = 1;
        queue[qTail++] = idx;
      };
      for (let x = 0; x < w; x++) { enqueue(x, 0); enqueue(x, h - 1); }
      for (let y = 1; y < h - 1; y++) { enqueue(0, y); enqueue(w - 1, y); }
      while (qHead < qTail) {
        const idx = queue[qHead++];
        const x = idx % w;
        const y = (idx - x) / w;
        if (x > 0) enqueue(x - 1, y);
        if (x + 1 < w) enqueue(x + 1, y);
        if (y > 0) enqueue(x, y - 1);
        if (y + 1 < h) enqueue(x, y + 1);
      }
      // 额外吸收下半身/手臂叉腰围出的闭合纯底色小空隙（仅限 y > 0.28H 以绝对保护眼白与牙齿）
      const safeHollowY = Math.floor(h * 0.28);
      for (let y = safeHollowY; y < h; y++) {
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const idx = rowOff + x;
          if (!visited[idx] && bgDist(idx) <= 8) visited[idx] = 1;
        }
      }
      // 计算紧邻背景边界 2px 内的抗锯齿消白边带（halo mask）
      const nearBgRing = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const idx = rowOff + x;
          if (visited[idx]) continue;
          let touchesBg = false;
          for (let dy = -2; dy <= 2 && !touchesBg; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= h) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = x + dx;
              if (nx >= 0 && nx < w && visited[ny * w + nx]) {
                touchesBg = true;
                break;
              }
            }
          }
          if (touchesBg) nearBgRing[idx] = 1;
        }
      }
      const outRgb = Buffer.alloc(padW * padH * 3, 0x7F);
      for (let y = 0; y < h; y++) {
        const rowSrc = y * w;
        const rowDst = (y + oy) * padW + ox;
        for (let x = 0; x < w; x++) {
          const idx = rowSrc + x;
          if (visited[idx]) continue;
          const sp = idx * 3;
          const dp = (rowDst + x) * 3;
          let r = rawRgb[sp];
          let g = rawRgb[sp + 1];
          let b = rawRgb[sp + 2];
          if (nearBgRing[idx]) {
            const d = bgDist(idx);
            if (d < HALO_MAX_DIST) {
              const alpha = Math.max(0.08, Math.min(1, (d - CORE_BG_DIST * 0.5) / (HALO_MAX_DIST - CORE_BG_DIST * 0.5)));
              const unmix = (c, bgC) => Math.max(0, Math.min(255, Math.round((c - (1 - alpha) * bgC) / alpha)));
              const fgR = unmix(r, refBg[0]);
              const fgG = unmix(g, refBg[1]);
              const fgB = unmix(b, refBg[2]);
              r = Math.round(fgR * alpha + 0x7F * (1 - alpha));
              g = Math.round(fgG * alpha + 0x7F * (1 - alpha));
              b = Math.round(fgB * alpha + 0x7F * (1 - alpha));
            }
          }
          outRgb[dp] = r;
          outRgb[dp + 1] = g;
          outRgb[dp + 2] = b;
        }
      }
      execFileSync(ffmpeg, [
        '-y', '-v', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${padW}x${padH}`, '-i', 'pipe:0',
        '-frames:v', '1',
        nFile,
      ], { input: outRgb });
      neutralFiles[s.key] = spec.neutralFile;
      neutralSizes[s.key] = measuredSplitSize(nFile, s.key, padW, padH, ffprobe);
      images.push({ targetPath: spec.neutralFile, content: fs.readFileSync(nFile) });
    }
  }
  return { images, info: { dir: outDir, prefix, crops, files, sizes, ...(Object.keys(neutralFiles).length ? { neutralFiles, neutralSizes } : {}) } };
}

function buildCropPreview(origPath, outPath, previewPath, W, H, plan, ffmpeg) {
  const makeCropSpec = (el) => {
    const cw = Math.min(W, Math.max(120, Math.round(el.rx * 3.6)));
    const ch = Math.min(H, Math.max(120, Math.round(el.ry * 3.6)));
    const cx = Math.max(0, Math.min(W - cw, el.cx - Math.floor(cw / 2)));
    const cy = Math.max(0, Math.min(H - ch, el.cy - Math.floor(ch / 2)));
    return { cw, ch, cx, cy };
  };
  const fc = makeCropSpec(plan.front);
  const sc = makeCropSpec(plan.side);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '4vblur-'));
  try {
    const fOrig = path.join(tmpDir, 'f0.png');
    const fOut = path.join(tmpDir, 'f1.png');
    const sOrig = path.join(tmpDir, 's0.png');
    const sOut = path.join(tmpDir, 's1.png');
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', origPath, '-vf', `crop=${fc.cw}:${fc.ch}:${fc.cx}:${fc.cy},scale=360:360:flags=lanczos`, fOrig]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${fc.cw}:${fc.ch}:${fc.cx}:${fc.cy},scale=360:360:flags=lanczos`, fOut]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', origPath, '-vf', `crop=${sc.cw}:${sc.ch}:${sc.cx}:${sc.cy},scale=360:360:flags=lanczos`, sOrig]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${sc.cw}:${sc.ch}:${sc.cx}:${sc.cy},scale=360:360:flags=lanczos`, sOut]);
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', fOrig, '-i', fOut, '-i', sOrig, '-i', sOut,
      '-filter_complex', 'xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0',
      previewPath,
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Generate a video-safe 4-view sheet by blurring only the small front and side faces at native resolution. */
export function makeVideoSafeFourView({
  inputPath,
  outputPath = null,
  sigma = null,
  sideDir = 'auto',
  front = null,
  side = null,
  previewPath = null,
  split = false,
  blurSplitFaces = false,
  neutralBg = false,
  splitDir = null,
  splitPrefix = null,
} = {}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`输入图片不存在: ${inputPath}`);
  }
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath || defaultOutputPath(absIn));
  const splitPlan = (split || splitDir)
    ? planSplitFiles(absIn, absOut, { splitDir, splitPrefix, blurSplitFaces, neutralBg }) : null;
  checkOutputPaths(absIn, [
    absOut, previewPath && path.resolve(previewPath),
    ...(splitPlan?.specs.flatMap(s => [s.file, s.neutralFile]) || []),
  ]);
  const sheetHash = splitPlan && fs.existsSync(absOut) ? 文件摘要(absOut).sha256 : null;
  const { ffmpeg, ffprobe } = resolveMediaTools();
  const { width: W, height: H } = probeImageSize(absIn, ffprobe);
  const origRgb = decodeRgb24(absIn, ffmpeg);

  const plan = computeFaceBlurPlan(origRgb, W, H, { sideDir, front, side });
  const usedSigma = Number.isFinite(sigma) && sigma > 0 ? sigma : Math.max(6, Math.round(W * 0.0095));

  const xGateMin = plan.protectLeftEndX + 1;
  const xGateMax = plan.protectRightStartX - 1;
  const lumExpr = `if(between(X,${xGateMin},${xGateMax}),255*max(clip(1.6-1.6*hypot((X-${plan.front.cx})/${plan.front.rx},(Y-${plan.front.cy})/${plan.front.ry}),0,1),clip(1.6-1.6*hypot((X-${plan.side.cx})/${plan.side.rx},(Y-${plan.side.cy})/${plan.side.ry}),0,1)),0)`;
  const filterComplex = `split[a][b];[b]gblur=sigma=${usedSigma}[blur];color=c=black:s=${W}x${H}:r=1,format=gray,geq=lum='${lumExpr}'[mask];[blur][mask]alphamerge[bmask];[a][bmask]overlay=shortest=1:format=rgb`;

  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = path.join(
    path.dirname(absOut),
    `.tmp_4view_${process.pid}_${Date.now()}_${path.basename(absOut)}`,
  );
  let diff, splitInfo = null;
  try {
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', absIn,
      '-filter_complex', filterComplex,
      '-frames:v', '1',
      tmpOut,
    ]);

    const outSizeInfo = probeImageSize(tmpOut, ffprobe);
    if (outSizeInfo.width !== W || outSizeInfo.height !== H) {
      throw new Error(`分辨率漂移: ${W}x${H} -> ${outSizeInfo.width}x${outSizeInfo.height}`);
    }
    const outRgb = decodeRgb24(tmpOut, ffmpeg);
    diff = verifyPixelDiff(origRgb, outRgb, W, H, plan);
    if (diff.leftMaxDiff !== 0 || diff.backMaxDiff !== 0) {
      throw new Error(`保护区像素受损! leftMaxDiff=${diff.leftMaxDiff}, backMaxDiff=${diff.backMaxDiff}`);
    }
    if (diff.frontChanged === 0 || diff.sideChanged === 0) {
      throw new Error(`目标小脸未生效! frontChanged=${diff.frontChanged}, sideChanged=${diff.sideChanged}`);
    }
    if (splitPlan) {
      const stage = fs.mkdtempSync(path.join(os.tmpdir(), '4vsplit-'));
      try {
        for (const spec of splitPlan.specs) if (spec.src === absOut) spec.src = tmpOut;
        const { images, info } = splitFourViewOutputs(splitPlan, plan.cols, W, H, ffmpeg, ffprobe, stage);
        commitSplitImages(images, { targetPath: absOut, content: fs.readFileSync(tmpOut), expectedSha256: sheetHash });
        splitInfo = info;
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    } else fs.renameSync(tmpOut, absOut);
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }

  if (previewPath) {
    buildCropPreview(absIn, absOut, path.resolve(previewPath), W, H, plan, ffmpeg);
  }

  const warnings = [];
  if (Math.abs(W * 9 / (H * 16) - 1) > 0.01) warnings.push(`母版 ${W}×${H} 偏离 16:9，请核对版式。`);
  if (Math.min(...plan.bg) < 245) warnings.push(`边角采样 RGB(${plan.bg.join(',')})，请核对母版白底。`);
  if (plan.usedColumnFallback) {
    warnings.push('四栏投影存在粘连，已回退默认比例切分（请肉眼检查裁切边是否擦到手肘/发梢）');
  } else {
    const back = plan.cols[3];
    let bottom = H - 3;
    for (; bottom >= 2; bottom--) {
      let found = false;
      for (let x = back.x1; x <= back.x2; x++) {
        if (isFg(origRgb, (bottom * W + x) * 3, plan.bg)) { found = true; break; }
      }
      if (found) break;
    }
    const feet = [plan.frontInfo.figBottom, plan.sideInfo.figBottom, bottom];
    if (Math.max(...feet) - Math.min(...feet) > H * 0.03) {
      warnings.push(`正、侧、背三栏下沿为 ${feet.join('/')}px，请核对脚底基线。`);
    }
  }
  function checkSize(file, size) {
    const name = path.basename(file);
    if (size.belowMinDim300) warnings.push(name + ' 短边 ' + size.minEdgePx + 'px < 300px，不可送模，须补 ≥768px 纯白底独立单视角图。');
    else if (size.belowPreferred768) warnings.push(`${name} 短边 ${size.minEdgePx}px，优先使用 ≥768px 独立图。`);
    if (imageTooLarge(size.bytes)) warnings.push(`${name} 达到 10 MiB，不可送模。`);
  }
  for (const [key, size] of Object.entries(splitInfo?.sizes || {})) checkSize(splitInfo.files[key], size);
  for (const [key, size] of Object.entries(splitInfo?.neutralSizes || {})) checkSize(splitInfo.neutralFiles[key], size);
  const bytes = fs.statSync(absOut).size;
  return {
    ok: true,
    input: absIn,
    output: absOut,
    width: W,
    height: H,
    bytes,
    sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)),
    sizeOver10MiB: imageTooLarge(bytes),
    sigma: usedSigma,
    sideDir: plan.sideDir,
    warnings,
    frontEllipse: plan.front,
    sideEllipse: plan.side,
    protectedBounds: { leftMaxX: plan.protectLeftEndX, backMinX: plan.protectRightStartX },
    diff,
    preview: previewPath ? path.resolve(previewPath) : null,
    split: splitInfo,
  };
}

function runCli() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', short: 'i' },
      output: { type: 'string', short: 'o' },
      sigma: { type: 'string', short: 's' },
      'side-dir': { type: 'string' },
      front: { type: 'string' },
      side: { type: 'string' },
      preview: { type: 'string' },
      split: { type: 'boolean' },
      'blur-split-faces': { type: 'boolean' },
      'neutral-bg': { type: 'boolean' },
      'split-dir': { type: 'string' },
      'split-prefix': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help || !values.input) {
    console.log('用法: node 工作室/源码/制作送模四视图.mjs --input <清晰四视图路径> [--output <输出路径>] [--sigma <模糊半径>] [--side-dir auto|left|right] [--front cx,cy,rx,ry] [--side cx,cy,rx,ry] [--preview <对比拼图路径>] [--split] [--blur-split-faces] [--split-dir <单图输出目录>] [--split-prefix <前缀>] [--json]');
    process.exit(values.help ? 0 : 1);
  }

  const res = makeVideoSafeFourView({
    inputPath: values.input,
    outputPath: values.output,
    sigma: values.sigma ? Number(values.sigma) : null,
    sideDir: values['side-dir'] || 'auto',
    front: parseEllipseArg(values.front, '--front'),
    side: parseEllipseArg(values.side, '--side'),
    previewPath: values.preview || null,
    split: Boolean(values.split),
    blurSplitFaces: Boolean(values['blur-split-faces']),
    neutralBg: Boolean(values['neutral-bg']),
    splitDir: values['split-dir'] || null,
    splitPrefix: values['split-prefix'] || null,
  });

  if (values.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✅ 送模四视图生成并校验通过: ${res.output}`);
    console.log(`   分辨率: ${res.width}x${res.height} | 体积: ${res.sizeMiB} MiB | sigma=${res.sigma} | 侧面朝向=${res.sideDir}`);
    console.log(`   椭圆坐标: 正面(${res.frontEllipse.cx},${res.frontEllipse.cy},${res.frontEllipse.rx},${res.frontEllipse.ry}) / 侧面(${res.sideEllipse.cx},${res.sideEllipse.cy},${res.sideEllipse.rx},${res.sideEllipse.ry})`);
    console.log(`   差分门禁: leftMaxDiff=${res.diff.leftMaxDiff}, backMaxDiff=${res.diff.backMaxDiff}, frontChanged=${res.diff.frontChanged}, sideChanged=${res.diff.sideChanged}`);
    for (const message of res.warnings) console.warn(message);
    if (res.split) {
      console.log(`   路径 A 单图拆出: ${res.split.dir} (face/front/side/back 共 4 张)`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
