#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const BG_DIST_THRESHOLD = 45;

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

function splitFourViewOutputs({ origPath, blurPath, outDir, prefix, cols, W, H, ffmpeg, ffprobe, blurSplitFaces = false, neutralBg = false }) {
  const crops = computeSplitCrops(cols, W, H);
  fs.mkdirSync(outDir, { recursive: true });
  const specs = [
    { key: 'face', src: origPath, file: path.join(outDir, `${prefix}_脸部特写.png`), crop: crops.face },
    {
      key: 'front',
      src: blurSplitFaces ? blurPath : origPath,
      file: path.join(outDir, blurSplitFaces ? `${prefix}_正面全身_面部模糊.png` : `${prefix}_正面全身.png`),
      crop: crops.front,
    },
    {
      key: 'side',
      src: blurSplitFaces ? blurPath : origPath,
      file: path.join(outDir, blurSplitFaces ? `${prefix}_侧面全身_面部模糊.png` : `${prefix}_侧面全身.png`),
      crop: crops.side,
    },
    { key: 'back', src: origPath, file: path.join(outDir, `${prefix}_背面全身.png`), crop: crops.back },
  ];
  const files = {};
  const sizes = {};
  const neutralFiles = {};
  for (const s of specs) {
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', s.src,
      '-vf', `format=rgb24,crop=${s.crop.w}:${s.crop.h}:${s.crop.x}:${s.crop.y}`,
      '-frames:v', '1',
      s.file,
    ]);
    const sz = probeImageSize(s.file, ffprobe);
    if (sz.width !== s.crop.w || sz.height !== s.crop.h) {
      throw new Error(`单图裁切尺寸异常 (${s.key}): ${sz.width}x${sz.height} != ${s.crop.w}x${s.crop.h}`);
    }
    const bytes = fs.statSync(s.file).size;
    const minEdgePx = Math.min(sz.width, sz.height);
    files[s.key] = s.file;
    sizes[s.key] = {
      width: sz.width,
      height: sz.height,
      minEdgePx,
      belowMinDim300: minEdgePx < 300,
      bytes,
      sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)),
    };

    if (neutralBg) {
      // 导出真 18% 中性灰底（#7F7F7F）、偶数分辨率且消除抗锯齿发丝白边的送模副本：
      // 自适应识别单图实测亮底色，对连通背景及抗锯齿半透明白混色边缘做连续 alpha 去白边合成（不误伤人物眼白与面部内区）
      const padW = Math.ceil(Math.max(s.crop.w, s.crop.h * 0.65) / 2) * 2;
      const padH = Math.ceil(s.crop.h / 2) * 2;
      const ox = Math.floor((padW - s.crop.w) / 2);
      const oy = Math.floor((padH - s.crop.h) / 2);
      const nFile = s.file.replace(/\.png$/iu, '_中性灰送模.png');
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
      neutralFiles[s.key] = nFile;
    }
  }
  return { dir: outDir, prefix, crops, files, sizes, ...(neutralBg ? { neutralFiles } : {}) };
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
  const normCmp = p => (process.platform === 'win32' ? p.toLowerCase() : p);
  let realIn = absIn;
  let realOut = absOut;
  try { realIn = fs.realpathSync(absIn); } catch {}
  if (fs.existsSync(absOut)) {
    try { realOut = fs.realpathSync(absOut); } catch {}
  }
  const isSameFile = normCmp(absIn) === normCmp(absOut) || normCmp(realIn) === normCmp(realOut);
  if (isSameFile) {
    throw new Error(`输出路径禁止与输入原图相同（防止覆盖或异常回滚误删清晰四视图母版）: ${absOut}`);
  }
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
  let diff;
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
    fs.renameSync(tmpOut, absOut);
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }

  if (previewPath) {
    buildCropPreview(absIn, absOut, path.resolve(previewPath), W, H, plan, ffmpeg);
  }

  let splitInfo = null;
  if (split || splitDir) {
    const cleanedCustom = splitPrefix != null ? stripFourViewTokens(splitPrefix) : '';
    const prefix = cleanedCustom || cleanSplitPrefix(absIn);
    const outDir = path.resolve(splitDir || path.join(path.dirname(absOut), `${prefix}_单图送模`));
    splitInfo = splitFourViewOutputs({
      origPath: absIn,
      blurPath: absOut,
      outDir,
      prefix,
      cols: plan.cols,
      W,
      H,
      ffmpeg,
      ffprobe,
      blurSplitFaces: Boolean(blurSplitFaces),
      neutralBg: Boolean(neutralBg),
    });
  }

  const bytes = fs.statSync(absOut).size;
  return {
    ok: true,
    input: absIn,
    output: absOut,
    width: W,
    height: H,
    bytes,
    sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)),
    sizeOver10MiB: bytes >= DEFAULT_MAX_BYTES,
    sigma: usedSigma,
    sideDir: plan.sideDir,
    warnings: plan.usedColumnFallback
      ? ['四栏投影存在粘连，已回退默认比例切分（请肉眼检查裁切边是否擦到手肘/发梢）']
      : [],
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
    if (res.split) {
      console.log(`   路径 A 单图拆出: ${res.split.dir} (face/front/side/back 共 4 张)`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
