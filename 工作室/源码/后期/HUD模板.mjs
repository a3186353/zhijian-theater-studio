import fs from 'node:fs';
import path from 'node:path';

/**
 * 电影级 HUD 光学质感顶部可调常量（默认：电影光学克制档）
 * 可直接修改本常量全局生效，也可在单条 overlay JSON 中传 `tuning: { ... }` 局部覆盖。
 */
export const HUD_OPTICAL_TUNING = Object.freeze({
  // 1. 光影与底板材质
  glowIntensity: 1.0,       // 双层光学辉光强度倍率（0 = 关闭，1.0 = 电影光学克制默认）
  backdropBlurPx: 14,       // 毛玻璃模糊半径 px（FFmpeg 合流 gblur 同步换算）
  noiseOpacity: 0.042,      // 微噪点纹理透明度（推荐 0.03~0.05）
  scanlineOpacity: 0.044,   // 细密扫描线透明度（推荐 0.03~0.05）
  plateBgAlpha: 0.48,       // 深色半透明底板不透明度（降饱和、留透气感）
  edgeHairlineAlpha: 0.90,  // 极细 1px 亮边不透明度

  // 2. 光学融合与空间感
  perspectivePx: 1200,      // 3D 透视景深（px）
  tiltYDeg: 4.0,            // 左右顶栏对称内倾角（度，形成弧面视窗包裹感）
  tiltXDeg: 1.5,            // 轻微俯仰倾角（度）
  danmakuTiltYDeg: 0.0,     // 弹幕区倾角（默认 0° 保手机端小字锐利清晰）
  floatAmpPx: 1.8,          // 正弦呼吸悬浮幅度（px）
  floatPeriodSec: 5.6,      // 正弦呼吸悬浮周期（秒）
  chromaOffsetPx: 0.75,     // 核心边框与主标题红蓝光学色散偏移（0.5px~1px）

  // 3. 排版与视觉层级
  primaryInkAlpha: 0.98,    // 主数值 / 关键结论高亮不透明度（95%~100%）
  secondaryInkAlpha: 0.44,  // 次级参数 / 装饰编号 / 刻度压暗透明度（35%~50%）

  // 4. 粒子与动效物理感（纯时间 t + 固定种子无状态确定性计算）
  entryScanFrames: 4,       // 入场扫描展开帧数（按 24fps ≈ 0.167s，零白闪安全）
  entryGlitchAmpPx: 3.0,    // 入场前几帧克制微抖位移（px）
  particleDensity: 1.0,     // 粒子密度倍率（边框溢出 + 入场微爆 + 缓慢上浮微光尘埃）
  particleSeed: 20261202,   // 固定随机种子（确保 frame(t) 100% 确定性）
  parallaxMoteCount: 38,    // 2.5D 静帧补救层散景尘埃基数
});

/**
 * 内置配色主题表（100% 兼容旧版 variant / cls / voiceVip，同时支持 cfg.theme 预设名或自定义色板）
 */
export const HUD_THEMES = Object.freeze({
  cyan: Object.freeze({
    plateTopRgb: '7, 18, 29',
    plateMidRgb: '4, 11, 20',
    plateDeepRgb: '3, 8, 15',
    accentHex: '#6ee7ff',
    accentRgb: '110, 231, 255',
    glowCoreRgb: '148, 242, 255',
    glowOuterRgb: '24, 168, 232',
    secondaryRgb: '164, 208, 226',
    highlightHex: '#ffe28a',
    highlightRgb: '255, 226, 138',
    chromaRedRgb: '255, 76, 110',
    chromaBlueRgb: '56, 228, 255',
    signalRgb: '68, 242, 192',
    particleRgb: '176, 238, 255',
  }),
  gold: Object.freeze({
    plateTopRgb: '24, 17, 7',
    plateMidRgb: '15, 10, 4',
    plateDeepRgb: '10, 7, 3',
    accentHex: '#ffd97d',
    accentRgb: '255, 217, 125',
    glowCoreRgb: '255, 236, 178',
    glowOuterRgb: '232, 154, 42',
    secondaryRgb: '226, 204, 162',
    highlightHex: '#fff4d2',
    highlightRgb: '255, 244, 210',
    chromaRedRgb: '255, 96, 82',
    chromaBlueRgb: '92, 216, 255',
    signalRgb: '255, 210, 104',
    particleRgb: '255, 224, 148',
  }),
  amber: Object.freeze({
    plateTopRgb: '25, 16, 8',
    plateMidRgb: '16, 10, 5',
    plateDeepRgb: '11, 7, 4',
    accentHex: '#ffb84d',
    accentRgb: '255, 184, 77',
    glowCoreRgb: '255, 214, 138',
    glowOuterRgb: '228, 118, 32',
    secondaryRgb: '224, 194, 164',
    highlightHex: '#ffe8b6',
    highlightRgb: '255, 232, 182',
    chromaRedRgb: '255, 78, 72',
    chromaBlueRgb: '82, 208, 255',
    signalRgb: '255, 184, 77',
    particleRgb: '255, 204, 128',
  }),
  crimson: Object.freeze({
    plateTopRgb: '30, 9, 13',
    plateMidRgb: '19, 6, 9',
    plateDeepRgb: '13, 4, 6',
    accentHex: '#ff6e66',
    accentRgb: '255, 110, 102',
    glowCoreRgb: '255, 154, 142',
    glowOuterRgb: '230, 46, 38',
    secondaryRgb: '228, 166, 164',
    highlightHex: '#ffd89a',
    highlightRgb: '255, 216, 154',
    chromaRedRgb: '255, 62, 86',
    chromaBlueRgb: '78, 210, 255',
    signalRgb: '255, 94, 84',
    particleRgb: '255, 166, 152',
  }),
});

export function resolveHudTuning(overrides) {
  const merged = { ...HUD_OPTICAL_TUNING };
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (k in merged && Number.isFinite(Number(v))) {
        merged[k] = Number(v);
      }
    }
  }
  return merged;
}

export function resolveHudTheme(themeInput, fallbackPreset = 'cyan') {
  const base = HUD_THEMES[fallbackPreset] || HUD_THEMES.cyan;
  if (!themeInput) return { ...base };
  if (typeof themeInput === 'string') {
    return { ...(HUD_THEMES[themeInput] || base) };
  }
  if (typeof themeInput === 'object') {
    const presetBase = themeInput.preset && HUD_THEMES[themeInput.preset] ? HUD_THEMES[themeInput.preset] : base;
    return { ...presetBase, ...themeInput };
  }
  return { ...base };
}

// Inline deterministic fractal noise SVG data URI (base64-encoded so OpenFilm体检 never misreads url(#n))
const MICRO_NOISE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" seed="7" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="160" height="160" filter="url(#n)" opacity="1"/></svg>`;
const MICRO_NOISE_DATA_URI = `url("data:image/svg+xml;base64,${Buffer.from(MICRO_NOISE_SVG, 'utf8').toString('base64')}")`;

function buildThemeCssVars(theme, tuning) {
  const pAlpha = Number(tuning.plateBgAlpha).toFixed(3);
  const pMidAlpha = Math.max(0.18, tuning.plateBgAlpha * 0.78).toFixed(3);
  const pDeepAlpha = Math.max(0.14, tuning.plateBgAlpha * 0.62).toFixed(3);
  const g = Math.max(0, tuning.glowIntensity);
  const ca = Number(tuning.chromaOffsetPx).toFixed(2);
  return `
:root {
  --plate-top: rgba(${theme.plateTopRgb}, ${pAlpha});
  --plate-mid: rgba(${theme.plateMidRgb}, ${pMidAlpha});
  --plate-deep: rgba(${theme.plateDeepRgb}, ${pDeepAlpha});
  --accent-hex: ${theme.accentHex};
  --accent-rgb: ${theme.accentRgb};
  --glow-core-rgb: ${theme.glowCoreRgb};
  --glow-outer-rgb: ${theme.glowOuterRgb};
  --secondary-rgb: ${theme.secondaryRgb};
  --highlight-hex: ${theme.highlightHex};
  --highlight-rgb: ${theme.highlightRgb};
  --chroma-red-rgb: ${theme.chromaRedRgb};
  --chroma-blue-rgb: ${theme.chromaBlueRgb};
  --signal-rgb: ${theme.signalRgb};
  --hud-blur: ${tuning.backdropBlurPx}px;
  --hud-noise-op: ${tuning.noiseOpacity};
  --hud-scanline-op: ${tuning.scanlineOpacity};
  --hud-edge-op: ${tuning.edgeHairlineAlpha};
  --hud-glow-mult: ${g.toFixed(3)};
  --hud-primary-alpha: ${tuning.primaryInkAlpha};
  --hud-secondary-alpha: ${tuning.secondaryInkAlpha};
  --hud-chroma-px: ${ca}px;
  --hud-persp: ${tuning.perspectivePx}px;
}
`;
}

const SHARED_STYLE_HEAD = `
@font-face {
  font-family: "VerifiedNotoSC";
  src: url("../fonts/NotoSansSC-Bold.ttf") format("truetype");
  font-weight: 100 900;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 1920px;
  height: 1080px;
  overflow: hidden;
  background: transparent;
  font-family: "VerifiedNotoSC", "Noto Sans SC", sans-serif;
  user-select: none;
  -webkit-font-smoothing: antialiased;
}
.num-tabular {
  font-variant-numeric: tabular-nums;
}

/* Dual-pass rendering modes:
   - combined (default): standalone preview / film.html (note: iframe backdrop-filter does NOT pierce parent <video>; real frosted glass is composited by FFmpeg in 渲染.mjs)
   - base: FFmpeg Pass 1 (--alpha) smoked glass plate + crisp typography (zero bloom alpha fringe, backdrop-filter disabled)
   - glow: FFmpeg Pass 2 transparent additive bloom/particles layered over #000000 stage canvas */
html[data-pass="glow"], html[data-pass="glow"] body {
  background: transparent !important;
}
html[data-pass="base"] .plate-bg {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="base"] .bubble-bg {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="base"] .glow-only,
html[data-pass="base"] #fxGlowCanvas {
  display: none !important;
}
html[data-pass="combined"] .glow-only,
html[data-pass="combined"] #fxGlowCanvas {
  mix-blend-mode: screen;
}
html[data-pass="glow"] .base-only {
  visibility: hidden !important;
}
html[data-pass="glow"] .plate-bg,
html[data-pass="glow"] .bubble-bg {
  opacity: 0 !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="glow"] .base-text-hide {
  color: transparent !important;
  text-shadow: none !important;
}
html[data-pass="glow"] .base-box-hide {
  opacity: 0 !important;
}

/* Shared glass surface texture: smoked gradient + frosted backdrop + scanlines + fractal micro-grain.
   Kept on dedicated .plate-bg child so outer .plate-frame-svg double-layer bloom is NEVER clipped! */
.holo-plate-surface {
  position: relative;
}
.plate-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background: linear-gradient(142deg, var(--plate-top) 0%, var(--plate-mid) 56%, var(--plate-deep) 100%);
  backdrop-filter: blur(var(--hud-blur)) saturate(114%);
  -webkit-backdrop-filter: blur(var(--hud-blur)) saturate(114%);
  clip-path: polygon(12px 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0 calc(100% - 12px), 0 12px);
  box-shadow: inset 0 1px 0 rgba(226, 248, 255, 0.22), inset 0 -1px 0 rgba(0, 0, 0, 0.34);
}
.plate-bg::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    repeating-linear-gradient(
      to bottom,
      transparent 0px,
      transparent 2px,
      rgba(220, 244, 255, var(--hud-scanline-op)) 2px,
      rgba(220, 244, 255, var(--hud-scanline-op)) 3px
    ),
    linear-gradient(180deg, rgba(220, 246, 255, 0.085) 0%, transparent 36%, rgba(0, 0, 0, 0.14) 100%);
}
.plate-bg::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: ${MICRO_NOISE_DATA_URI};
  background-size: 160px 160px;
  opacity: var(--hud-noise-op);
}
.holo-plate-surface > :not(.plate-bg):not(.plate-frame-svg):not(.scan-beam) {
  position: relative;
  z-index: 2;
}
.plate-frame-svg {
  position: absolute;
  inset: -18px;
  width: calc(100% + 36px);
  height: calc(100% + 36px);
  pointer-events: none;
  overflow: visible;
  z-index: 4;
}
.scan-beam {
  position: absolute;
  top: -6px;
  bottom: -6px;
  width: 28px;
  pointer-events: none;
  opacity: 0;
  z-index: 6;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.32) 45%, rgba(var(--glow-core-rgb), 0.72) 78%, transparent 100%);
  filter: blur(2.5px);
}
.micro-tag {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: rgba(var(--secondary-rgb), var(--hud-secondary-alpha));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
#fxGlowCanvas {
  position: fixed;
  inset: 0;
  width: 1920px;
  height: 1080px;
  pointer-events: none;
  z-index: 18;
}
`;

const SHARED_RUNTIME_JS = `
const RENDER_PASS = document.documentElement.dataset.pass
  || new URLSearchParams(location.search).get('pass')
  || 'combined';
document.documentElement.dataset.pass = RENDER_PASS;

const clamp01 = v => Math.max(0, Math.min(1, v));
// Critically damped exponential ease-out (fast entry, silky cinematic settle)
const easeDamped = x => {
  const c = clamp01(x);
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return (1 - Math.pow(2, -10 * c)) / (1 - Math.pow(2, -10));
};
const easeOut = easeDamped;

function winEnv(t, s, e, fi = 0.16, fo = 0.18) {
  if (t <= s || t >= e) return 0;
  let op = 1;
  if (fi > 0 && t < s + fi) op = Math.min(op, easeDamped((t - s) / fi));
  if (fo > 0 && t > e - fo) op = Math.min(op, 1 - easeDamped((t - (e - fo)) / fo));
  return clamp01(op);
}

// Deterministic seeded PRNG (Mulberry32)
function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic hash in [-1, 1] for restrained entry micro-glitch
function detHash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return (s - Math.floor(s)) * 2 - 1;
}

// Compute entry scan-reveal clip-path + restrained 2-frame glitch offset (never triggers white flash)
function computeEntryFx(t, start, fps, scanFrames, glitchAmpPx, skipExpand) {
  if (skipExpand) {
    return { clip: 'none', glitchX: 0, flickerMul: 1, beamPct: -1, beamOp: 0 };
  }
  const dt = t - start;
  const scanDur = Math.max(0.06, scanFrames / Math.max(12, fps));
  if (dt <= 0) {
    return { clip: 'inset(0 100% 0 0)', glitchX: 0, flickerMul: 0, beamPct: 0, beamOp: 0 };
  }
  if (dt >= scanDur) {
    return { clip: 'none', glitchX: 0, flickerMul: 1, beamPct: 100, beamOp: 0 };
  }
  const p = easeDamped(dt / scanDur);
  const rightInset = ((1 - p) * 100).toFixed(2);
  const frameIdx = Math.floor(dt * fps);
  const decay = 1 - dt / scanDur;
  const glitchX = frameIdx < Math.max(2, Math.floor(scanFrames * 0.65))
    ? detHash(frameIdx * 19 + Math.round(start * 100)) * glitchAmpPx * decay
    : 0;
  // Subtle opacity dip (0.78..1.0), strictly <= 1.0 to avoid look --full white-flash false positives
  const flickerMul = frameIdx === 1 ? 0.82 : (frameIdx === 2 ? 0.94 : 1.0);
  const beamOp = Math.sin(clamp01(dt / scanDur) * Math.PI) * 0.78;
  return {
    clip: \`inset(-24px \${rightInset}% -24px -24px)\`,
    glitchX,
    flickerMul,
    beamPct: p * 100,
    beamOp,
  };
}

// Build pixel-exact 45-degree chamfered SVG border (hairline core + chromatic split + dual-layer optical bloom + micro ticks)
function syncChamferFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(60, Math.round(plateEl.offsetWidth));
  const h = Math.max(32, Math.round(plateEl.offsetHeight));
  const pad = 18;
  const c = opts.chamfer ?? 12;
  const ca = opts.chromaPx ?? 0.75;
  const g = Math.max(0, opts.glowIntensity ?? 1.0);
  const edgeOp = opts.edgeOp ?? 0.9;
  const secOp = opts.secOp ?? 0.44;
  const id = opts.id || 'pf';
  const accentRgb = opts.accentRgb || '110, 231, 255';
  const glowCoreRgb = opts.glowCoreRgb || '148, 242, 255';
  const glowOuterRgb = opts.glowOuterRgb || '24, 168, 232';
  const redRgb = opts.chromaRedRgb || '255, 76, 110';
  const blueRgb = opts.chromaBlueRgb || '56, 228, 255';
  const secRgb = opts.secondaryRgb || '164, 208, 226';

  const pts = (dx = 0, dy = 0) => [
    \`\${pad + c + dx},\${pad + 0.5 + dy}\`,
    \`\${pad + w - c + dx},\${pad + 0.5 + dy}\`,
    \`\${pad + w - 0.5 + dx},\${pad + c + dy}\`,
    \`\${pad + w - 0.5 + dx},\${pad + h - c + dy}\`,
    \`\${pad + w - c + dx},\${pad + h - 0.5 + dy}\`,
    \`\${pad + c + dx},\${pad + h - 0.5 + dy}\`,
    \`\${pad + 0.5 + dx},\${pad + h - c + dy}\`,
    \`\${pad + 0.5 + dx},\${pad + c + dy}\`,
  ].join(' ');

  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);

  // Subtle top/bottom micro-calibration tick marks (35%-45% muted)
  let ticks = '';
  const tickCount = Math.min(7, Math.max(3, Math.floor((w - 80) / 56)));
  for (let i = 0; i < tickCount; i++) {
    const tx = pad + 26 + i * 7;
    ticks += \`<line x1="\${tx}" y1="\${pad + h - 4.5}" x2="\${tx}" y2="\${pad + h - 1.2}" stroke="rgba(\${secRgb},\${(secOp * 0.85).toFixed(2)})" stroke-width="1"/>\`;
  }
  const topAccentLen = Math.min(54, Math.max(22, Math.round(w * 0.14)));

  const nearOp = Math.min(0.85, 0.52 * g).toFixed(3);
  const farOp = Math.min(0.55, 0.28 * g).toFixed(3);

  svgEl.innerHTML = \`
    <defs>
      <linearGradient id="\${id}_rim" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="rgba(\${glowCoreRgb},\${edgeOp})"/>
        <stop offset="28%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.52).toFixed(2)})"/>
        <stop offset="72%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.36).toFixed(2)})"/>
        <stop offset="100%" stop-color="rgba(\${glowCoreRgb},\${(edgeOp * 0.82).toFixed(2)})"/>
      </linearGradient>
      <filter id="\${id}_near" x="-30%" y="-40%" width="160%" height="180%">
        <feGaussianBlur stdDeviation="2.1"/>
      </filter>
      <filter id="\${id}_far" x="-40%" y="-60%" width="180%" height="220%">
        <feGaussianBlur stdDeviation="8.5"/>
      </filter>
    </defs>
    <!-- Dual-layer additive optical glow (near crisp core + wide soft scatter) -->
    <g class="glow-only">
      <polygon points="\${pts()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="4.2" filter="url(#\${id}_far)"/>
      <polygon points="\${pts()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="1.6" filter="url(#\${id}_near)"/>
      <polygon points="\${pts(-ca, 0)}" fill="none" stroke="rgba(\${redRgb},\${(0.30 * g).toFixed(3)})" stroke-width="0.9"/>
      <polygon points="\${pts(ca, 0)}" fill="none" stroke="rgba(\${blueRgb},\${(0.36 * g).toFixed(3)})" stroke-width="0.9"/>
      <line x1="\${pad + c + 6}" y1="\${pad + 0.5}" x2="\${pad + c + 6 + topAccentLen}" y2="\${pad + 0.5}" stroke="rgba(\${glowCoreRgb},\${Math.min(0.95, 0.82 * g).toFixed(2)})" stroke-width="2" filter="url(#\${id}_near)"/>
    </g>
    <!-- Crisp 1px glass hairline + subtle chromatic split + muted micro-ticks -->
    <g class="base-only">
      <polygon points="\${pts(-ca * 0.85, 0)}" fill="none" stroke="rgba(\${redRgb},0.22)" stroke-width="0.75"/>
      <polygon points="\${pts(ca * 0.85, 0)}" fill="none" stroke="rgba(\${blueRgb},0.26)" stroke-width="0.75"/>
      <polygon points="\${pts()}" fill="none" stroke="url(#\${id}_rim)" stroke-width="1.05"/>
      <path d="M \${pad + 0.5} \${pad + c + 12} L \${pad + 0.5} \${pad + c} L \${pad + c} \${pad + 0.5} L \${pad + c + 14} \${pad + 0.5}" fill="none" stroke="rgba(\${glowCoreRgb},0.92)" stroke-width="1.6"/>
      <path d="M \${pad + w - 0.5} \${pad + h - c - 12} L \${pad + w - 0.5} \${pad + h - c} L \${pad + w - c} \${pad + h - 0.5} L \${pad + w - c - 14} \${pad + h - 0.5}" fill="none" stroke="rgba(\${glowCoreRgb},0.85)" stroke-width="1.6"/>
      \${ticks}
    </g>
  \`;
}

// Draw a soft radial-gradient optical mote (zero hard circle edges)
function drawOpticalMote(ctx, x, y, r, rgb, alpha) {
  if (alpha <= 0.004 || r <= 0.2) return;
  const outerR = r * 3.2;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, outerR);
  grad.addColorStop(0, \`rgba(255,255,255,\${Math.min(1, alpha * 1.15).toFixed(3)})\`);
  grad.addColorStop(0.28, \`rgba(\${rgb},\${(alpha * 0.82).toFixed(3)})\`);
  grad.addColorStop(0.65, \`rgba(\${rgb},\${(alpha * 0.22).toFixed(3)})\`);
  grad.addColorStop(1, \`rgba(\${rgb},0)\`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, outerR, 0, Math.PI * 2);
  ctx.fill();
}

// Stateless deterministic particle painter: ambient upward motes + border edge bleed + entry micro-bursts
function createHudParticleSystem({ seed, density, glowIntensity, rgb, goldRgb, zones }) {
  const rng = makeRng(seed);
  const d = Math.max(0, density);
  const g = Math.max(0, glowIntensity);
  const ambientCount = Math.round(14 * d);
  const edgeCount = Math.round(10 * d);

  const ambient = Array.from({ length: ambientCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      u: rng(), v: rng(),
      vy: 10 + rng() * 14,
      swayAmp: 3 + rng() * 7,
      swayFreq: 0.6 + rng() * 1.2,
      phase: rng() * Math.PI * 2,
      r: 1.0 + rng() * 1.45,
      a: (0.24 + rng() * 0.28) * g,
      isGold: rng() < 0.18,
    };
  });

  const edgeBleed = Array.from({ length: edgeCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    const side = Math.floor(rng() * 4);
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      side,
      pos: rng(),
      life: 1.4 + rng() * 1.6,
      phase: rng() * 3.0,
      drift: 10 + rng() * 16,
      r: 0.9 + rng() * 1.2,
      a: (0.28 + rng() * 0.30) * g,
    };
  });

  const burstTemplates = Array.from({ length: 10 }, () => ({
    angle: rng() * Math.PI * 2,
    speed: 45 + rng() * 95,
    r: 1.05 + rng() * 1.45,
    a: (0.52 + rng() * 0.36) * g,
    life: 0.28 + rng() * 0.18,
  }));

  return function paint(ctx, t, globalAlpha, bursts = []) {
    ctx.clearRect(0, 0, 1920, 1080);
    if (d <= 0 || g <= 0 || globalAlpha <= 0.005) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 1. Slow upward-drifting micro luminous dust
    for (const m of ambient) {
      const spanH = m.zh + 64;
      const yRel = ((m.v * spanH - t * m.vy) % spanH + spanH) % spanH;
      const x = m.zx + m.u * m.zw + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp;
      const y = m.zy - 26 + yRel;
      const edgeFade = Math.sin(clamp01(yRel / spanH) * Math.PI);
      const twinkle = 0.65 + 0.35 * Math.sin(t * 2.8 + m.phase);
      drawOpticalMote(ctx, x, y, m.r, m.isGold ? goldRgb : rgb, m.a * edgeFade * twinkle * globalAlpha);
    }

    // 2. Restrained panel-border edge bleed sparks
    for (const e of edgeBleed) {
      const p = ((t + e.phase) % e.life) / e.life;
      const dist = easeDamped(p) * e.drift;
      let x = e.zx + e.pos * e.zw;
      let y = e.zy;
      if (e.side === 0) { x = e.zx + e.pos * e.zw; y = e.zy - dist; }
      else if (e.side === 1) { x = e.zx + e.zw + dist; y = e.zy + e.pos * e.zh; }
      else if (e.side === 2) { x = e.zx + e.pos * e.zw; y = e.zy + e.zh + dist; }
      else { x = e.zx - dist; y = e.zy + e.pos * e.zh; }
      const fade = Math.sin(p * Math.PI) * (1 - p * 0.45);
      drawOpticalMote(ctx, x, y, e.r * (1 - p * 0.35), rgb, e.a * fade * globalAlpha);
    }

    // 3. Entry / VIP arrival micro-bursts (fast exponential air drag)
    const burstLimit = Math.max(4, Math.min(burstTemplates.length, Math.round(8 * d)));
    for (const b of bursts) {
      const dt = t - b.at;
      if (dt < 0 || dt > 0.55) continue;
      const bRgb = b.rgb || rgb;
      const bMul = b.mul ?? 1;
      for (let i = 0; i < burstLimit; i++) {
        const sp = burstTemplates[i];
        if (dt > sp.life) continue;
        const p = dt / sp.life;
        const travel = sp.speed * (1 - Math.exp(-7.5 * dt)) / 7.5;
        const x = b.x + Math.cos(sp.angle + (b.seedOffset || 0)) * travel * 1.4;
        const y = b.y + Math.sin(sp.angle + (b.seedOffset || 0)) * travel * 0.72 - dt * 12;
        const alpha = sp.a * bMul * (1 - p) * (1 - p) * Math.min(1, dt / 0.03);
        drawOpticalMote(ctx, x, y, sp.r * (1 - p * 0.45), bRgb, alpha * globalAlpha);
      }
    }

    ctx.restore();
  };
}
`;

function safeJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/');
}

/**
 * 1080p deterministic public livestream HUD + scrolling danmaku + VIP voice cards.
 */
export function renderLiveHudPage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'cyan');
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    channel: cfg.channel || '蓝星联播 · 主频道',
    nation: cfg.nation || '龙国',
    player: cfg.player || '田啸',
    tempText: cfg.tempText || '冻林 -18℃',
    codeTag: cfg.codeTag || 'CH-01 // LIVE',
    windows: Array.isArray(cfg.windows) ? cfg.windows : [],
    tuning,
    theme,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${buildThemeCssVars(theme, tuning)}${SHARED_STYLE_HEAD}
#liveLayer {
  position: fixed;
  inset: 0;
  width: 1920px;
  height: 1080px;
  opacity: 0;
  pointer-events: none;
}
.hud-svg {
  position: fixed;
  inset: 0;
  width: 1920px;
  height: 1080px;
  z-index: 6;
  pointer-events: none;
}
.dock-stage {
  position: fixed;
  z-index: 10;
  perspective: var(--hud-persp);
  transform-style: preserve-3d;
}
.live-dock { top: 32px; left: 50px; }
.telemetry-dock { top: 32px; right: 50px; }
.danmaku-dock { left: 50px; bottom: 124px; width: 1120px; height: 296px; }

.holo-plate {
  position: relative;
  height: 68px;
  display: inline-flex;
  align-items: center;
  transform-style: preserve-3d;
  will-change: transform, clip-path;
}
.live-plate { gap: 15px; padding: 0 26px 0 20px; transform-origin: left center; }
.telemetry-plate { gap: 15px; padding: 0 24px 0 22px; transform-origin: right center; }

.live-signal { display: inline-flex; align-items: center; gap: 10px; }
.cyan-orb-wrap { position: relative; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; }
.cyan-orb-core {
  width: 9px; height: 9px; border-radius: 50%;
  background: #d6fbff;
  box-shadow: 0 0 6px rgba(var(--glow-core-rgb), 0.95);
}
.cyan-orb-glow {
  position: absolute; width: 28px; height: 28px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.78) 0%, rgba(var(--glow-outer-rgb), 0.28) 48%, transparent 72%);
  pointer-events: none;
}
.cyan-orb-ring {
  position: absolute; width: 20px; height: 20px; border-radius: 50%;
  border: 1.5px solid rgba(var(--accent-rgb), 0.85);
}

.live-word {
  color: rgba(var(--accent-rgb), 0.94);
  font-size: 19px;
  font-weight: 900;
  letter-spacing: 0.16em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.34),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.42),
    0 2px 6px rgba(0, 0, 0, 0.85);
}
.live-word-glow {
  position: absolute; inset: 0; color: rgba(var(--glow-core-rgb), 0.48);
  filter: blur(5px); pointer-events: none;
}
.tick-sep {
  width: 1px;
  height: 26px;
  background: linear-gradient(to bottom, transparent, rgba(var(--secondary-rgb), 0.48), transparent);
}
.nation-badge {
  color: rgba(var(--secondary-rgb), 0.56);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85);
}
.player-name {
  color: rgba(248, 253, 255, var(--hud-primary-alpha));
  font-size: 31px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.30),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.38),
    0 2px 8px rgba(0, 0, 0, 0.92);
}
.viewer-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.viewer-num {
  color: rgba(246, 252, 255, 0.96);
  font-size: 24px;
  font-weight: 900;
  letter-spacing: 0.02em;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.9);
}
.viewer-unit {
  color: rgba(var(--secondary-rgb), var(--hud-secondary-alpha));
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.08em;
}
.eq-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 18px;
  margin-left: 4px;
  align-self: center;
}
.eq-bars span {
  width: 2.5px;
  border-radius: 1px;
  background: linear-gradient(to top, rgba(var(--glow-outer-rgb), 0.45), rgba(var(--glow-core-rgb), 0.92));
}

.link-dot-wrap { position: relative; width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; }
.link-dot { width: 8px; height: 8px; border-radius: 50%; background: rgba(var(--signal-rgb), 0.96); }
.link-dot-glow {
  position: absolute; width: 24px; height: 24px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--signal-rgb), 0.72) 0%, rgba(var(--signal-rgb), 0.16) 52%, transparent 72%);
}
.sig-bars { display: inline-flex; align-items: flex-end; gap: 3px; height: 16px; }
.sig-bars i { display: block; width: 3px; border-radius: 1px; }
.channel-col { display: inline-flex; flex-direction: column; gap: 1px; }
.channel-name {
  color: rgba(242, 250, 255, 0.94);
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.05em;
  line-height: 1.1;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.9);
}
.temp-txt {
  color: rgba(var(--highlight-rgb), 0.95);
  font-size: 23px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.75) 0 0 rgba(var(--chroma-red-rgb), 0.24),
    calc(var(--hud-chroma-px) * 0.75) 0 0 rgba(var(--chroma-blue-rgb), 0.30),
    0 2px 6px rgba(0, 0, 0, 0.9);
}

.danmaku-caption-wrap {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
.danmaku-caption {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 16px 6px 12px;
  border: 1px solid rgba(var(--accent-rgb), 0.38);
  border-radius: 4px;
  color: rgba(var(--secondary-rgb), 0.62);
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.14em;
}
.danmaku-caption .plate-bg {
  clip-path: none;
  border-radius: 4px;
}
.dc-tick {
  width: 10px;
  height: 2.5px;
  background: rgba(var(--glow-core-rgb), 0.92);
}
.danmaku-viewport {
  position: relative;
  width: 1120px;
  height: 244px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
}
.bubble {
  position: absolute;
  left: 0;
  bottom: 0;
  max-width: 1100px;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 9px 40px 9px 18px;
  border-radius: 6px;
  overflow: visible;
  opacity: 0;
}
.bubble > :not(.bubble-bg):not(.b-border):not(.b-glow-rim) {
  position: relative;
  z-index: 2;
}
.bubble-bg {
  position: absolute;
  inset: 0;
  border-radius: 6px;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
  background: linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.56) 0%, rgba(${theme.plateMidRgb}, 0.36) 66%, transparent 98%);
  backdrop-filter: blur(calc(var(--hud-blur) * 0.72)) saturate(110%);
  -webkit-backdrop-filter: blur(calc(var(--hud-blur) * 0.72)) saturate(110%);
}
.bubble-bg::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(
    to bottom,
    transparent 0px,
    transparent 2px,
    rgba(220, 244, 255, calc(var(--hud-scanline-op) * 0.75)) 2px,
    rgba(220, 244, 255, calc(var(--hud-scanline-op) * 0.75)) 3px
  );
}
.b-border {
  position: absolute;
  inset: 0;
  border: 1px solid rgba(var(--accent-rgb), 0.42);
  border-left: 2.5px solid rgba(var(--glow-core-rgb), 0.78);
  border-radius: 6px;
  pointer-events: none;
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.86) 0%, rgba(0, 0, 0, 0.32) 64%, transparent 96%);
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.86) 0%, rgba(0, 0, 0, 0.32) 64%, transparent 96%);
}
.b-glow-rim {
  position: absolute;
  left: 0;
  top: 2px;
  bottom: 2px;
  width: 6px;
  background: rgba(var(--glow-core-rgb), 0.65);
  filter: blur(4px);
  pointer-events: none;
}
/* Hierarchy: muted 42%~56% metadata vs luminous 98% viewer message */
.b-lvl {
  font-size: 16px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: rgba(var(--secondary-rgb), var(--hud-secondary-alpha));
}
.b-nation {
  font-size: 18px;
  font-weight: 700;
  color: rgba(110, 206, 236, 0.52);
}
.nation-us .b-nation { color: rgba(142, 186, 245, 0.56); }
.nation-jp .b-nation { color: rgba(202, 168, 245, 0.56); }
.nation-sys .b-nation { color: rgba(255, 218, 128, 0.72); }
.b-user {
  color: rgba(var(--secondary-rgb), 0.58);
  font-size: 20px;
  font-weight: 700;
}
.b-msg {
  color: rgba(250, 253, 255, var(--hud-primary-alpha));
  font-size: 27px;
  font-weight: 700;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.96);
}
.bubble.voice-vip .bubble-bg {
  background: linear-gradient(90deg, rgba(28, 18, 6, 0.64) 0%, rgba(16, 10, 4, 0.38) 72%, transparent 100%);
}
.bubble.voice-vip .b-border {
  border: 1px solid rgba(255, 214, 114, 0.62);
  border-left: 3px solid rgba(255, 224, 134, 0.92);
}
.bubble.voice-vip .b-glow-rim {
  background: rgba(255, 216, 112, 0.85);
  filter: blur(6px);
}
.bubble.voice-vip .b-lvl {
  padding: 2px 9px;
  background: linear-gradient(135deg, #e5aa2b, #ffe084);
  border-radius: 3px;
  color: #1f1202;
  font-weight: 900;
}
.bubble.voice-vip .b-nation { color: rgba(255, 222, 138, 0.68); }
.bubble.voice-vip .b-user { color: rgba(255, 216, 124, 0.78); font-weight: 800; }
.bubble.voice-vip .b-msg {
  color: rgba(255, 252, 242, 0.99);
  font-size: 29px;
  font-weight: 800;
  text-shadow:
    -0.6px 0 0 rgba(255, 116, 86, 0.28),
    0.6px 0 0 rgba(120, 226, 255, 0.24),
    0 2px 9px rgba(0, 0, 0, 0.96);
}
.post-speaker { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 22px; }
</style>
</head>
<body>
<div id="liveLayer">
  <svg class="hud-svg" viewBox="0 0 1920 1080" fill="none">
    <defs>
      <filter id="cornerNear" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.4"/></filter>
      <filter id="cornerFar" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="9.5"/></filter>
    </defs>
    <!-- Dual-layer optical bloom on 4 viewport corner brackets -->
    <g class="glow-only">
      <g stroke="rgba(${theme.glowOuterRgb},${(0.32 * tuning.glowIntensity).toFixed(3)})" stroke-width="5" filter="url(#cornerFar)">
        <path d="M 22 76 L 22 30 L 34 18 L 88 18"/>
        <path d="M 1898 76 L 1898 30 L 1886 18 L 1832 18"/>
        <path d="M 22 1004 L 22 1050 L 34 1062 L 88 1062"/>
        <path d="M 1898 1004 L 1898 1050 L 1886 1062 L 1832 1062"/>
      </g>
      <g stroke="rgba(${theme.glowCoreRgb},${(0.56 * tuning.glowIntensity).toFixed(3)})" stroke-width="1.8" filter="url(#cornerNear)">
        <path d="M 22 76 L 22 30 L 34 18 L 88 18"/>
        <path d="M 1898 76 L 1898 30 L 1886 18 L 1832 18"/>
        <path d="M 22 1004 L 22 1050 L 34 1062 L 88 1062"/>
        <path d="M 1898 1004 L 1898 1050 L 1886 1062 L 1832 1062"/>
      </g>
    </g>
    <!-- Crisp 1.4px brackets + subtle RGB chromatic edge + muted corner ticks -->
    <g class="base-only">
      <g transform="translate(-${tuning.chromaOffsetPx},0)" stroke="rgba(${theme.chromaRedRgb},0.26)" stroke-width="1.0">
        <path d="M 22 76 L 22 30 L 34 18 L 88 18"/>
        <path d="M 1898 76 L 1898 30 L 1886 18 L 1832 18"/>
        <path d="M 22 1004 L 22 1050 L 34 1062 L 88 1062"/>
        <path d="M 1898 1004 L 1898 1050 L 1886 1062 L 1832 1062"/>
      </g>
      <g transform="translate(${tuning.chromaOffsetPx},0)" stroke="rgba(${theme.chromaBlueRgb},0.32)" stroke-width="1.0">
        <path d="M 22 76 L 22 30 L 34 18 L 88 18"/>
        <path d="M 1898 76 L 1898 30 L 1886 18 L 1832 18"/>
        <path d="M 22 1004 L 22 1050 L 34 1062 L 88 1062"/>
        <path d="M 1898 1004 L 1898 1050 L 1886 1062 L 1832 1062"/>
      </g>
      <g stroke="rgba(${theme.glowCoreRgb},0.84)" stroke-width="1.5">
        <path d="M 22 76 L 22 30 L 34 18 L 88 18"/>
        <path d="M 1898 76 L 1898 30 L 1886 18 L 1832 18"/>
        <path d="M 22 1004 L 22 1050 L 34 1062 L 88 1062"/>
        <path d="M 1898 1004 L 1898 1050 L 1886 1062 L 1832 1062"/>
      </g>
      <!-- Muted optical ruler ticks at 40% -->
      <g stroke="rgba(${theme.secondaryRgb},${tuning.secondaryInkAlpha})" stroke-width="1">
        <line x1="96" y1="18" x2="112" y2="18"/><line x1="1808" y1="18" x2="1824" y2="18"/>
        <line x1="96" y1="1062" x2="112" y2="1062"/><line x1="1808" y1="1062" x2="1824" y2="1062"/>
      </g>
    </g>
  </svg>

  <div class="dock-stage live-dock">
    <div id="livePlate" class="holo-plate holo-plate-surface live-plate">
      <div class="plate-bg base-only"></div>
      <svg id="liveFrameSvg" class="plate-frame-svg" fill="none"></svg>
      <div id="liveScanBeam" class="scan-beam glow-only"></div>
      <span class="live-signal">
        <span class="cyan-orb-wrap">
          <span class="cyan-orb-glow glow-only"></span>
          <span id="cyanOrbRing" class="cyan-orb-ring base-only"></span>
          <span class="cyan-orb-core base-only"></span>
        </span>
        <span style="position:relative;display:inline-flex;flex-direction:column;gap:1px;">
          <span class="live-word base-text-hide">LIVE</span>
          <span class="live-word-glow glow-only">LIVE</span>
          <span id="liveCodeTag" class="micro-tag base-only"></span>
        </span>
      </span>
      <span class="tick-sep base-box-hide"></span>
      <span id="nationBadge" class="nation-badge base-text-hide"></span>
      <span id="playerName" class="player-name base-text-hide"></span>
      <span class="tick-sep base-box-hide"></span>
      <span class="viewer-wrap num-tabular">
        <span id="viewerVal" class="viewer-num base-text-hide">1.28亿</span>
        <span class="viewer-unit base-text-hide">在线</span>
        <span class="eq-bars base-box-hide"><span id="eq1"></span><span id="eq2"></span><span id="eq3"></span><span id="eq4"></span></span>
      </span>
    </div>
  </div>

  <div class="dock-stage telemetry-dock">
    <div id="telPlate" class="holo-plate holo-plate-surface telemetry-plate">
      <div class="plate-bg base-only"></div>
      <svg id="telFrameSvg" class="plate-frame-svg" fill="none"></svg>
      <div id="telScanBeam" class="scan-beam glow-only"></div>
      <span class="link-dot-wrap">
        <span class="link-dot-glow glow-only"></span>
        <span class="link-dot base-only"></span>
      </span>
      <span class="sig-bars base-box-hide">
        <i style="height:5px;background:rgba(${theme.signalRgb},0.55)"></i>
        <i style="height:8px;background:rgba(${theme.signalRgb},0.72)"></i>
        <i style="height:12px;background:rgba(${theme.accentRgb},0.84)"></i>
        <i style="height:16px;background:rgba(${theme.glowCoreRgb},0.96)"></i>
      </span>
      <span class="channel-col">
        <span id="channelName" class="channel-name base-text-hide"></span>
        <span class="micro-tag base-only">FEED.SYNC // 1080P</span>
      </span>
      <span class="tick-sep base-box-hide"></span>
      <span id="tempTxt" class="temp-txt num-tabular base-text-hide"></span>
    </div>
  </div>

  <div class="dock-stage danmaku-dock">
    <div id="danmakuStage" style="transform-origin:left bottom;">
      <div class="danmaku-caption-wrap">
        <div class="danmaku-caption holo-plate-surface base-box-hide">
          <div class="plate-bg base-only"></div>
          <span class="dc-tick"></span><span>全球实时弹幕</span>
          <span class="micro-tag" style="margin-left:6px;">STREAM.LIVE</span>
        </div>
      </div>
      <div id="danmakuViewport" class="danmaku-viewport"></div>
    </div>
  </div>

  <canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
</div>
<script type="module">
${SHARED_RUNTIME_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;

document.getElementById('nationBadge').textContent = TIMELINE_CFG.nation;
document.getElementById('playerName').textContent = TIMELINE_CFG.player;
document.getElementById('channelName').textContent = TIMELINE_CFG.channel;
document.getElementById('tempTxt').textContent = TIMELINE_CFG.tempText;
document.getElementById('liveCodeTag').textContent = TIMELINE_CFG.codeTag;

const liveLayer = document.getElementById('liveLayer');
const livePlate = document.getElementById('livePlate');
const telPlate = document.getElementById('telPlate');
const liveFrameSvg = document.getElementById('liveFrameSvg');
const telFrameSvg = document.getElementById('telFrameSvg');
const liveScanBeam = document.getElementById('liveScanBeam');
const telScanBeam = document.getElementById('telScanBeam');
const danmakuStage = document.getElementById('danmakuStage');
const cyanOrbRing = document.getElementById('cyanOrbRing');
const viewerVal = document.getElementById('viewerVal');
const tempTxtEl = document.getElementById('tempTxt');
const viewport = document.getElementById('danmakuViewport');
const eqs = ['eq1', 'eq2', 'eq3', 'eq4'].map(id => document.getElementById(id));
const fxCanvas = document.getElementById('fxGlowCanvas');
const fxCtx = fxCanvas.getContext('2d');

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const winEls = TIMELINE_CFG.windows.map(w => {
  const list = (w.comments || []).map(c => {
    const el = document.createElement('div');
    const cls = c.cls || 'nation-cn';
    el.className = \`bubble \${cls}\${c.voiceVip ? ' voice-vip' : ''}\`;
    el.innerHTML = \`<div class="bubble-bg base-only"></div><div class="b-border base-only"></div><div class="b-glow-rim glow-only"></div><span class="b-lvl num-tabular base-box-hide">LV.\${String(c.lvl ?? 12).padStart(2,'0')}</span><span class="b-nation base-text-hide">[\${esc(c.nation || '龙国')}]</span><span class="b-user base-text-hide">\${esc(c.user || '观众')}</span>\${c.voiceVip ? '<span class="post-speaker base-box-hide"><svg width="24" height="20" viewBox="0 0 22 18" fill="none"><path d="M2.5 6.5H6L10.5 2.5V15.5L6 11.5H2.5V6.5Z" fill="#ffe696"/><path d="M13.5 5.6C14.8 6.8 14.8 11.2 13.5 12.4" stroke="#ffeba6" stroke-width="1.6" stroke-linecap="round"/><path d="M16.2 3.4C18.3 5.8 18.3 12.2 16.2 14.6" stroke="#ffd970" stroke-width="1.6" stroke-linecap="round"/></svg></span>' : ''}<span class="b-msg base-text-hide">\${esc(c.msg)}</span>\`;
    viewport.appendChild(el);
    return { el, c };
  });
  return { w, list };
});

let lastFrameSig = '';
function ensureFrames(force = false) {
  const sig = \`\${livePlate.offsetWidth}x\${livePlate.offsetHeight}|\${telPlate.offsetWidth}x\${telPlate.offsetHeight}\`;
  if (!force && sig === lastFrameSig) return;
  lastFrameSig = sig;
  const common = {
    chamfer: 12,
    chromaPx: T.chromaOffsetPx,
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    secOp: T.secondaryInkAlpha,
    accentRgb: TH.accentRgb,
    glowCoreRgb: TH.glowCoreRgb,
    glowOuterRgb: TH.glowOuterRgb,
    chromaRedRgb: TH.chromaRedRgb,
    chromaBlueRgb: TH.chromaBlueRgb,
    secondaryRgb: TH.secondaryRgb,
  };
  syncChamferFrame(livePlate, liveFrameSvg, { ...common, id: 'lp' });
  syncChamferFrame(telPlate, telFrameSvg, { ...common, id: 'tp' });
}

const paintParticles = createHudParticleSystem({
  seed: T.particleSeed,
  density: T.particleDensity,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '255, 224, 140',
  zones: [
    { x: 46, y: 28, w: 500, h: 76 },
    { x: 1410, y: 28, w: 460, h: 76 },
    { x: 46, y: 690, w: 680, h: 250 },
  ],
});

const ROW_STEP = 68;
const fontReady = document.fonts.load('700 27px VerifiedNotoSC').then(() => {
  lastFrameSig = '';
  ensureFrames(true);
});

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: fontReady,
  frame(t) {
    ensureFrames();
    let activeGroup = null;
    let liveOp = 0;
    for (const g of winEls) {
      const fi = g.w.skipExpand ? 0 : (g.w.fi ?? 0.16);
      const fo = g.w.skipCollapse ? 0 : (g.w.fo ?? 0.18);
      const op = winEnv(t, g.w.start, g.w.end, fi, fo);
      if (op > 0) { activeGroup = g; liveOp = op; break; }
    }

    if (!activeGroup) {
      liveLayer.style.opacity = '0';
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const entry = computeEntryFx(
      t,
      activeGroup.w.start,
      TIMELINE_CFG.fps,
      T.entryScanFrames,
      T.entryGlitchAmpPx,
      Boolean(activeGroup.w.skipExpand),
    );
    const effOp = liveOp * entry.flickerMul;
    liveLayer.style.opacity = effOp.toFixed(3);

    // Subtle sinusoidal breathing float + inward curved 3D visor tilt
    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatL = Math.sin(t * floatOmega) * T.floatAmpPx;
    const floatR = Math.sin(t * floatOmega + 1.35) * T.floatAmpPx;
    const breathRx = Math.cos(t * floatOmega * 0.7) * 0.25;

    livePlate.style.transform = \`translate3d(\${entry.glitchX.toFixed(2)}px, \${floatL.toFixed(2)}px, 0) rotateY(\${T.tiltYDeg.toFixed(2)}deg) rotateX(\${(T.tiltXDeg + breathRx).toFixed(2)}deg)\`;
    livePlate.style.clipPath = entry.clip === 'none' ? '' : entry.clip;

    telPlate.style.transform = \`translate3d(\${(-entry.glitchX).toFixed(2)}px, \${floatR.toFixed(2)}px, 0) rotateY(\${(-T.tiltYDeg).toFixed(2)}deg) rotateX(\${(T.tiltXDeg - breathRx).toFixed(2)}deg)\`;
    telPlate.style.clipPath = entry.clip === 'none' ? '' : entry.clip;

    if (T.danmakuTiltYDeg !== 0) {
      danmakuStage.style.transform = \`rotateY(\${T.danmakuTiltYDeg.toFixed(2)}deg)\`;
    } else {
      danmakuStage.style.transform = 'none';
    }

    if (entry.beamOp > 0.01) {
      liveScanBeam.style.opacity = entry.beamOp.toFixed(3);
      liveScanBeam.style.left = \`\${entry.beamPct.toFixed(1)}%\`;
      telScanBeam.style.opacity = entry.beamOp.toFixed(3);
      telScanBeam.style.left = \`\${entry.beamPct.toFixed(1)}%\`;
    } else {
      liveScanBeam.style.opacity = '0';
      telScanBeam.style.opacity = '0';
    }

    const orbPhase = (t % 1.15) / 1.15;
    cyanOrbRing.style.transform = \`scale(\${(0.75 + orbPhase * 0.92).toFixed(2)})\`;
    cyanOrbRing.style.opacity = ((1 - orbPhase) * 0.85).toFixed(2);
    eqs[0].style.height = (5 + Math.abs(Math.sin(t * 8.4)) * 12).toFixed(1) + 'px';
    eqs[1].style.height = (6 + Math.abs(Math.cos(t * 10.6 + 1.0)) * 11).toFixed(1) + 'px';
    eqs[2].style.height = (4 + Math.abs(Math.sin(t * 12.2 + 2.2)) * 13).toFixed(1) + 'px';
    eqs[3].style.height = (5 + Math.abs(Math.cos(t * 9.5 + 0.5)) * 11).toFixed(1) + 'px';

    const bursts = [];
    if (!activeGroup.w.skipExpand) {
      bursts.push({ at: activeGroup.w.start, x: 96, y: 66, seedOffset: 0.4, mul: 0.9 });
      bursts.push({ at: activeGroup.w.start, x: 1810, y: 66, seedOffset: 2.1, mul: 0.9 });
    }

    for (const g of winEls) {
      if (g !== activeGroup) {
        for (const item of g.list) item.el.style.opacity = '0';
        continue;
      }
      if (g.w.tempText && tempTxtEl.textContent !== g.w.tempText) {
        tempTxtEl.textContent = g.w.tempText;
        ensureFrames();
      }
      const baseYi = Number(g.w.baseYi ?? 1.28);
      viewerVal.textContent = \`\${(baseYi + (t - g.w.start) * 0.004).toFixed(2)}亿\`;
      const act = g.list.map(item => {
        const dt = t - Number(item.c.at || 0);
        return dt < 0 ? { item, vis: false, enter: 0, dt } : { item, vis: true, enter: easeDamped(dt / 0.16), dt };
      });
      for (let i = 0; i < act.length; i++) {
        const cur = act[i];
        if (!cur.vis) { cur.item.el.style.opacity = '0'; continue; }
        let rowsAbove = 0;
        for (let j = i + 1; j < act.length; j++) if (act[j].vis) rowsAbove += act[j].enter;
        const retire = rowsAbove <= 2.0 ? 1 : clamp01(1 - (rowsAbove - 2.0) / 0.55);
        const y = -(rowsAbove * ROW_STEP) + (1 - cur.enter) * 18;
        const xSlide = (1 - cur.enter) * -14;
        cur.item.el.style.opacity = (cur.enter * retire).toFixed(3);
        cur.item.el.style.transform = \`translate3d(\${xSlide.toFixed(1)}px, \${y.toFixed(1)}px, 0)\`;
        if (cur.item.c.voiceVip && cur.dt >= 0 && cur.dt <= 0.55) {
          bursts.push({ at: Number(cur.item.c.at || 0), x: 86, y: 924 + y, rgb: '255, 224, 140', seedOffset: i * 1.7, mul: 1.05 });
        }
      }
    }

    if (RENDER_PASS !== 'base') {
      paintParticles(fxCtx, t, effOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic private system bar / national fortune counter / score ticker.
 */
export function renderSysBarPage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const normalTheme = resolveHudTheme(cfg.theme, 'cyan');
  const warnTheme = resolveHudTheme(cfg.warnTheme, 'crimson');
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    codeTag: cfg.codeTag || 'SYS.NODE // 01',
    warnCodeTag: cfg.warnCodeTag || 'ALERT // CRIT',
    cues: Array.isArray(cfg.cues) ? cfg.cues : [],
    tuning,
    normalTheme,
    warnTheme,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${buildThemeCssVars(normalTheme, tuning)}${SHARED_STYLE_HEAD}
.sys-stage {
  position: fixed;
  top: 34px;
  right: 52px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.sys-bar {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 14px;
  min-height: 62px;
  padding: 10px 26px 10px 20px;
  transform-origin: right center;
  opacity: 0;
}
.sys-bar.warn {
  --plate-top: rgba(${warnTheme.plateTopRgb}, ${Math.min(0.68, tuning.plateBgAlpha + 0.08).toFixed(3)});
  --plate-mid: rgba(${warnTheme.plateMidRgb}, ${(tuning.plateBgAlpha * 0.85).toFixed(3)});
  --plate-deep: rgba(${warnTheme.plateDeepRgb}, ${(tuning.plateBgAlpha * 0.68).toFixed(3)});
  --accent-hex: ${warnTheme.accentHex};
  --accent-rgb: ${warnTheme.accentRgb};
  --glow-core-rgb: ${warnTheme.glowCoreRgb};
  --glow-outer-rgb: ${warnTheme.glowOuterRgb};
  --secondary-rgb: ${warnTheme.secondaryRgb};
  --highlight-hex: ${warnTheme.highlightHex};
  --highlight-rgb: ${warnTheme.highlightRgb};
}
.sys-accent-blade {
  width: 3.5px;
  height: 28px;
  border-radius: 1.5px;
  background: linear-gradient(to bottom, rgba(var(--glow-core-rgb), 0.98), rgba(var(--glow-outer-rgb), 0.72));
}
.sys-accent-blade-glow {
  position: absolute;
  left: 16px;
  top: 14px;
  width: 12px;
  height: 34px;
  background: rgba(var(--glow-core-rgb), 0.65);
  filter: blur(6px);
  pointer-events: none;
}
.sys-orb-wrap { position: relative; width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; }
.sys-orb { width: 8px; height: 8px; border-radius: 50%; background: rgba(var(--glow-core-rgb), 0.98); }
.sys-orb-glow {
  position: absolute; width: 26px; height: 26px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.80) 0%, rgba(var(--glow-outer-rgb), 0.24) 50%, transparent 74%);
}
.sys-copy { display: inline-flex; flex-direction: column; gap: 1px; }
.sys-txt {
  color: rgba(236, 248, 255, 0.82);
  font-size: 21px;
  font-weight: 700;
  letter-spacing: 0.05em;
  line-height: 1.12;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92);
}
.sys-val-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
}
.sys-val {
  color: rgba(var(--highlight-rgb), var(--hud-primary-alpha));
  font-size: 29px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.32),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.36),
    0 2px 8px rgba(0, 0, 0, 0.94);
}
.sys-val-glow {
  position: absolute;
  inset: 0;
  color: rgba(var(--highlight-rgb), 0.44);
  font-size: 29px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  filter: blur(6px);
  pointer-events: none;
}
</style>
</head>
<body>
<div class="sys-stage">
  <div id="sysBar" class="sys-bar holo-plate-surface">
    <div class="plate-bg base-only"></div>
    <svg id="sysFrameSvg" class="plate-frame-svg" fill="none"></svg>
    <div id="sysScanBeam" class="scan-beam glow-only"></div>
    <span class="sys-accent-blade base-box-hide"></span>
    <span class="sys-accent-blade-glow glow-only"></span>
    <span class="sys-orb-wrap">
      <span class="sys-orb-glow glow-only"></span>
      <span class="sys-orb base-only"></span>
    </span>
    <span class="sys-copy">
      <span id="sysCode" class="micro-tag base-only"></span>
      <span id="sysTxt" class="sys-txt base-text-hide"></span>
    </span>
    <span id="sysValWrap" class="sys-val-wrap">
      <span id="sysVal" class="sys-val num-tabular base-text-hide"></span>
      <span id="sysValGlow" class="sys-val-glow num-tabular glow-only"></span>
    </span>
  </div>
</div>
<canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const bar = document.getElementById('sysBar');
const frameSvg = document.getElementById('sysFrameSvg');
const scanBeam = document.getElementById('sysScanBeam');
const codeEl = document.getElementById('sysCode');
const txt = document.getElementById('sysTxt');
const valWrap = document.getElementById('sysValWrap');
const valEl = document.getElementById('sysVal');
const valGlowEl = document.getElementById('sysValGlow');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');

let lastLayoutSig = '';
function syncSysFrame(isWarn) {
  const th = isWarn ? TIMELINE_CFG.warnTheme : TIMELINE_CFG.normalTheme;
  const sig = \`\${isWarn ? 'w' : 'n'}:\${bar.offsetWidth}x\${bar.offsetHeight}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncChamferFrame(bar, frameSvg, {
    id: isWarn ? 'sbw' : 'sbn',
    chamfer: 12,
    chromaPx: T.chromaOffsetPx,
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    secOp: T.secondaryInkAlpha,
    accentRgb: th.accentRgb,
    glowCoreRgb: th.glowCoreRgb,
    glowOuterRgb: th.glowOuterRgb,
    chromaRedRgb: th.chromaRedRgb,
    chromaBlueRgb: th.chromaBlueRgb,
    secondaryRgb: th.secondaryRgb,
  });
}

const paintCyanParticles = createHudParticleSystem({
  seed: T.particleSeed + 101,
  density: T.particleDensity * 0.72,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.normalTheme.particleRgb,
  goldRgb: '255, 226, 140',
  zones: [{ x: 1420, y: 26, w: 460, h: 86 }],
});
const paintWarnParticles = createHudParticleSystem({
  seed: T.particleSeed + 202,
  density: T.particleDensity * 0.85,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.warnTheme.particleRgb,
  goldRgb: '255, 196, 132',
  zones: [{ x: 1420, y: 26, w: 460, h: 86 }],
});

const fontReady = document.fonts.load('700 24px VerifiedNotoSC');
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: fontReady,
  frame(t) {
    let active = null;
    let op = 0;
    for (const c of TIMELINE_CFG.cues) {
      const envOp = winEnv(t, c.start, c.end, c.fi ?? 0.16, c.fo ?? 0.18);
      if (envOp > 0) { active = c; op = envOp; break; }
    }
    if (!active) {
      bar.style.opacity = '0';
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const isWarn = active.variant === 'warn';
    bar.classList.toggle('warn', isWarn);
    codeEl.textContent = active.codeTag || (isWarn ? TIMELINE_CFG.warnCodeTag : TIMELINE_CFG.codeTag);
    txt.textContent = active.text || '';

    if (Number.isFinite(active.fromValue) && Number.isFinite(active.toValue)) {
      const dur = Math.max(0.1, Number(active.animDur ?? (active.end - active.start) * 0.45));
      const p = easeDamped(clamp01((t - active.start - 0.10) / dur));
      const cur = Math.round(active.fromValue + (active.toValue - active.fromValue) * p);
      const formatted = \`\${cur}\${active.unit || ''}\`;
      valWrap.style.display = 'inline-flex';
      valEl.textContent = formatted;
      valEl.style.display = 'inline';
      valGlowEl.textContent = formatted;
      valGlowEl.style.display = 'inline';
    } else {
      valWrap.style.display = 'none';
      valEl.textContent = '';
      valEl.style.display = 'none';
      valGlowEl.textContent = '';
      valGlowEl.style.display = 'none';
    }

    syncSysFrame(isWarn);

    const entry = computeEntryFx(
      t,
      active.start,
      TIMELINE_CFG.fps,
      T.entryScanFrames,
      T.entryGlitchAmpPx,
      Boolean(active.skipExpand),
    );
    const effOp = op * entry.flickerMul;
    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatY = Math.sin(t * floatOmega + 0.9) * T.floatAmpPx;
    const enterDrop = -6 * (1 - op);

    bar.style.opacity = effOp.toFixed(3);
    bar.style.clipPath = entry.clip === 'none' ? '' : entry.clip;
    bar.style.transform = \`translate3d(\${(-entry.glitchX).toFixed(2)}px, \${(enterDrop + floatY).toFixed(2)}px, 0) rotateY(\${(-T.tiltYDeg).toFixed(2)}deg) rotateX(\${T.tiltXDeg.toFixed(2)}deg)\`;

    if (entry.beamOp > 0.01) {
      scanBeam.style.opacity = entry.beamOp.toFixed(3);
      scanBeam.style.left = \`\${entry.beamPct.toFixed(1)}%\`;
    } else {
      scanBeam.style.opacity = '0';
    }

    if (RENDER_PASS !== 'base') {
      const painter = isWarn ? paintWarnParticles : paintCyanParticles;
      const bursts = active.skipExpand
        ? []
        : [{ at: active.start, x: 1848 - bar.offsetWidth * 0.5, y: 66, seedOffset: isWarn ? 3.2 : 1.1, mul: 0.95 }];
      painter(fxCtx, t, effOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic location / time corner badge.
 */
export function renderLocBadgePage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'cyan');
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    subLabel: cfg.subLabel || 'LOC.PIN // TELEMETRY',
    cues: Array.isArray(cfg.cues) ? cfg.cues : [],
    tuning,
    theme,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${buildThemeCssVars(theme, tuning)}${SHARED_STYLE_HEAD}
.loc-stage {
  position: fixed;
  top: 38px;
  left: 52px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.loc-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 14px;
  min-height: 60px;
  padding: 10px 26px 10px 18px;
  transform-origin: left center;
  opacity: 0;
}
.loc-bar {
  width: 3.5px;
  height: 28px;
  border-radius: 1.5px;
  background: linear-gradient(to bottom, rgba(var(--glow-core-rgb), 0.98), rgba(var(--glow-outer-rgb), 0.72));
}
.loc-bar-glow {
  position: absolute;
  left: 14px;
  top: 13px;
  width: 12px;
  height: 34px;
  background: rgba(var(--glow-core-rgb), 0.68);
  filter: blur(6px);
  pointer-events: none;
}
.loc-copy { display: inline-flex; flex-direction: column; gap: 1px; }
.loc-text {
  color: rgba(246, 252, 255, var(--hud-primary-alpha));
  font-size: 25px;
  font-weight: 800;
  letter-spacing: 0.08em;
  line-height: 1.14;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.9) 0 0 rgba(var(--chroma-red-rgb), 0.28),
    calc(var(--hud-chroma-px) * 0.9) 0 0 rgba(var(--chroma-blue-rgb), 0.34),
    0 2px 7px rgba(0, 0, 0, 0.92);
}
</style>
</head>
<body>
<div class="loc-stage">
  <div id="locBadge" class="loc-badge holo-plate-surface">
    <div class="plate-bg base-only"></div>
    <svg id="locFrameSvg" class="plate-frame-svg" fill="none"></svg>
    <div id="locScanBeam" class="scan-beam glow-only"></div>
    <span class="loc-bar base-box-hide"></span>
    <span class="loc-bar-glow glow-only"></span>
    <span class="loc-copy">
      <span id="locSub" class="micro-tag base-only"></span>
      <span id="locText" class="loc-text base-text-hide"></span>
    </span>
  </div>
</div>
<canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;
const badge = document.getElementById('locBadge');
const frameSvg = document.getElementById('locFrameSvg');
const scanBeam = document.getElementById('locScanBeam');
const locSub = document.getElementById('locSub');
const locText = document.getElementById('locText');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');

let lastLayoutSig = '';
function syncLocFrame() {
  const sig = \`\${badge.offsetWidth}x\${badge.offsetHeight}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncChamferFrame(badge, frameSvg, {
    id: 'locf',
    chamfer: 12,
    chromaPx: T.chromaOffsetPx,
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    secOp: T.secondaryInkAlpha,
    accentRgb: TH.accentRgb,
    glowCoreRgb: TH.glowCoreRgb,
    glowOuterRgb: TH.glowOuterRgb,
    chromaRedRgb: TH.chromaRedRgb,
    chromaBlueRgb: TH.chromaBlueRgb,
    secondaryRgb: TH.secondaryRgb,
  });
}

const paintParticles = createHudParticleSystem({
  seed: T.particleSeed + 303,
  density: T.particleDensity * 0.65,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '255, 224, 140',
  zones: [{ x: 46, y: 28, w: 480, h: 86 }],
});

const fontReady = document.fonts.load('700 25px VerifiedNotoSC');
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: fontReady,
  frame(t) {
    let active = null;
    let op = 0;
    for (const c of TIMELINE_CFG.cues) {
      const envOp = winEnv(t, c.start, c.end, c.fi ?? 0.20, c.fo ?? 0.22);
      if (envOp > 0) { active = c; op = envOp; break; }
    }
    if (!active) {
      badge.style.opacity = '0';
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    locSub.textContent = active.subLabel || TIMELINE_CFG.subLabel;
    locText.textContent = active.text || '';
    syncLocFrame();

    const entry = computeEntryFx(
      t,
      active.start,
      TIMELINE_CFG.fps,
      T.entryScanFrames,
      T.entryGlitchAmpPx,
      Boolean(active.skipExpand),
    );
    const effOp = op * entry.flickerMul;
    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatY = Math.sin(t * floatOmega + 0.4) * T.floatAmpPx;
    const enterDrop = -6 * (1 - op);

    badge.style.opacity = effOp.toFixed(3);
    badge.style.clipPath = entry.clip === 'none' ? '' : entry.clip;
    badge.style.transform = \`translate3d(\${entry.glitchX.toFixed(2)}px, \${(enterDrop + floatY).toFixed(2)}px, 0) rotateY(\${T.tiltYDeg.toFixed(2)}deg) rotateX(\${T.tiltXDeg.toFixed(2)}deg)\`;

    if (entry.beamOp > 0.01) {
      scanBeam.style.opacity = entry.beamOp.toFixed(3);
      scanBeam.style.left = \`\${entry.beamPct.toFixed(1)}%\`;
    } else {
      scanBeam.style.opacity = '0';
    }

    if (RENDER_PASS !== 'base') {
      const bursts = active.skipExpand
        ? []
        : [{ at: active.start, x: 52 + badge.offsetWidth * 0.42, y: 68, seedOffset: 0.8, mul: 0.85 }];
      paintParticles(fxCtx, t, effOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic 2.5D static-image Ken Burns + optical bokeh particle salvage overlay.
 */
export function renderParallax25dPage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'cyan');
  const cues = Array.isArray(cfg.cues) ? cfg.cues : [];
  const data = {
    duration: Number(cfg.duration || 4),
    fps: Number(cfg.fps || 24),
    cues,
    tuning,
    theme,
  };
  const preloadTags = [...new Set(cues.flatMap(c => [c.bgSrc, c.fgSrc]).filter(Boolean))]
    .map(src => `<link rel="preload" as="image" href="${String(src).replace(/"/g, '&quot;')}">`)
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${preloadTags}
<style>${buildThemeCssVars(theme, tuning)}${SHARED_STYLE_HEAD}
#stage { position: fixed; inset: 0; width: 1920px; height: 1080px; overflow: hidden; opacity: 0; }
#bgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; }
#fgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; display: none; }
#dust { position: absolute; inset: 0; width: 1920px; height: 1080px; pointer-events: none; mix-blend-mode: screen; }
</style>
</head>
<body>
<div id="stage">
  <img id="bgImg" alt="" />
  <img id="fgImg" alt="" />
  <canvas id="dust" width="1920" height="1080"></canvas>
</div>
<script type="module">
${SHARED_RUNTIME_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;
const stage = document.getElementById('stage');
const bgImg = document.getElementById('bgImg');
const fgImg = document.getElementById('fgImg');
const canvas = document.getElementById('dust');
const ctx = canvas.getContext('2d');

const rng = makeRng(T.particleSeed + 707);
const moteCount = Math.round(T.parallaxMoteCount * Math.max(0, T.particleDensity));
const MOTES = Array.from({ length: moteCount }, () => {
  const depth = rng(); // 0 = far tiny slow, 1 = near soft bokeh
  return {
    x0: rng() * 1920,
    y0: rng() * 1080,
    vx: 6 + depth * 18,
    vy: -(10 + depth * 20),
    swayAmp: 6 + depth * 14,
    swayFreq: 0.45 + rng() * 0.9,
    phase: rng() * Math.PI * 2,
    r: 1.0 + depth * 2.8,
    a: (0.14 + depth * 0.24) * T.glowIntensity,
    warm: rng() < 0.24,
  };
});

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: Promise.resolve(),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t >= c.start && t <= c.end) { active = c; break; }
    }
    if (!active) { stage.style.opacity = '0'; return; }
    stage.style.opacity = '1';
    if (bgImg.getAttribute('src') !== active.bgSrc) bgImg.setAttribute('src', active.bgSrc || '');
    if (active.fgSrc) {
      fgImg.style.display = 'block';
      if (fgImg.getAttribute('src') !== active.fgSrc) fgImg.setAttribute('src', active.fgSrc);
    } else {
      fgImg.style.display = 'none';
    }
    const dur = Math.max(0.1, active.end - active.start);
    const p = clamp01((t - active.start) / dur);
    const sFrom = active.scaleFrom ?? 1.0;
    const sTo = active.scaleTo ?? 1.08;
    const tx = (active.panX ?? 0) * p;
    const ty = (active.panY ?? 0) * p;
    bgImg.style.transform = \`translate(\${(tx * 0.6).toFixed(1)}px, \${(ty * 0.6).toFixed(1)}px) scale(\${(sFrom + (sTo - sFrom) * p).toFixed(4)})\`;
    fgImg.style.transform = \`translate(\${tx.toFixed(1)}px, \${ty.toFixed(1)}px) scale(\${(sFrom + (sTo - sFrom) * p * 1.35).toFixed(4)})\`;

    ctx.clearRect(0, 0, 1920, 1080);
    if (active.particles !== false && T.glowIntensity > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const m of MOTES) {
        const x = ((m.x0 + m.vx * t + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp) % 1920 + 1920) % 1920;
        const y = ((m.y0 + m.vy * t) % 1080 + 1080) % 1080;
        const shimmer = 0.62 + 0.38 * Math.sin(t * 2.1 + m.phase);
        const edgeY = Math.min(1, Math.min(y, 1080 - y) / 80);
        drawOpticalMote(ctx, x, y, m.r, m.warm ? '255, 226, 158' : TH.particleRgb, m.a * shimmer * edgeY);
      }
      ctx.restore();
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * Synthesize clean 48kHz stereo PCM WAV UI sound effects so HUD cues never fail due to missing SFX files.
 */
export function ensureDefaultUiSfxWav(outPath, kind = 'hud_open') {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 44) return outPath;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const sr = 48000;
  const presets = {
    hud_open: { dur: 0.24, f0: 680, f1: 1260, gain: 0.18 },
    sys_chime: { dur: 0.28, f0: 980, f1: 1480, gain: 0.22 },
    sys_warn: { dur: 0.34, f0: 520, f1: 380, gain: 0.24 },
    danmaku_ding: { dur: 0.16, f0: 1320, f1: 1760, gain: 0.16 },
  };
  const p = presets[kind] || presets.hud_open;
  const frames = Math.round(sr * p.dur);
  const dataBytes = frames * 4; // stereo 16-bit
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const env = Math.min(1, t / 0.012) * Math.exp(-t * 14);
    const freq = p.f0 + (p.f1 - p.f0) * (t / p.dur);
    const val = Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(2 * Math.PI * freq * 1.5 * t) * 0.3;
    const sample = Math.max(-32767, Math.min(32767, Math.round(val * env * p.gain * 32767)));
    buf.writeInt16LE(sample, 44 + i * 4);
    buf.writeInt16LE(sample, 44 + i * 4 + 2);
  }
  fs.writeFileSync(outPath, buf);
  return outPath;
}

/**
 * Automatically bind deterministic UI sound-effect timestamps to HUD trigger frames.
 */
export function deriveHudUiSfx(overlays = []) {
  const cues = [];
  const vipVoiceTimes = [];

  for (const ov of overlays) {
    if (ov.type === 'live_hud') {
      for (const w of ov.windows || []) {
        if (!w.skipExpand && Number.isFinite(w.start)) {
          cues.push({
            id: `ui_hud_open_${cues.length + 1}`,
            kind: 'hud_open',
            src: w.openSfx || ov.openSfx || null,
            at: Number(w.start),
            volume: 0.25,
          });
        }
        for (const c of w.comments || []) {
          if (c.voiceVip && Number.isFinite(c.at)) {
            vipVoiceTimes.push({ at: Number(c.at), msg: c.msg || '', dur: Number(c.dur || 0) });
            cues.push({
              id: `ui_dm_ding_${cues.length + 1}`,
              kind: 'danmaku_ding',
              src: c.dingSfx || ov.dingSfx || null,
              at: Math.max(0, Number((c.at - 0.08).toFixed(3))),
              volume: 0.24,
            });
          }
        }
      }
    } else if (ov.type === 'sys_bar') {
      for (const c of ov.cues || []) {
        if (Number.isFinite(c.start)) {
          const isWarn = c.variant === 'warn';
          cues.push({
            id: `ui_sys_${cues.length + 1}`,
            kind: isWarn ? 'sys_warn' : 'sys_chime',
            src: c.sfx || ov.sfx || null,
            at: Number(c.start),
            volume: isWarn ? 0.32 : 0.28,
          });
        }
      }
    }
  }

  // Validate 0ms zero-overlap on VIP danmaku voices when durations are provided
  vipVoiceTimes.sort((a, b) => a.at - b.at);
  const warnings = [];
  for (let i = 1; i < vipVoiceTimes.length; i++) {
    const prev = vipVoiceTimes[i - 1];
    const cur = vipVoiceTimes[i];
    if (prev.dur > 0 && prev.at + prev.dur > cur.at - 0.07) {
      warnings.push(`VIP 语音弹幕间隔不足 70ms: [${prev.at.toFixed(2)}s+${prev.dur.toFixed(2)}s] 与 [${cur.at.toFixed(2)}s]`);
    }
  }

  return { cues, warnings };
}
