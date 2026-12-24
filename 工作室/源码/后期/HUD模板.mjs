import fs from 'node:fs';
import path from 'node:path';
import { OPENFILM_BOLD_FONT_REL } from './环境与锁.mjs';
import { CLEAR_GLASS_MARKER, isClearGlassStyle } from './清透采光.mjs';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 电影级战术全息 HUD v5（冰原深海高能全息 · 轻框通透悬浮字效）顶部可调常量
 * 修改本常量全局生效，也可在单条 overlay JSON 中传 `tuning: { ... }` 局部覆盖。
 */
export const HUD_OPTICAL_TUNING = Object.freeze({
  // 1. 光影与冰原深海光学玻璃材质
  glowIntensity: 1.62,      // 双层光学辉光强度倍率（高能科技华丽感，通透而不死白）
  backdropBlurPx: 14,       // 毛玻璃模糊半径 px（CSS 与 FFmpeg 合流 gblur 同步换算）
  noiseOpacity: 0.028,      // 胶片细颗粒纹理透明度
  scanlineOpacity: 0.026,   // 极细冰青微扫描纹透明度（完全不糊字）
  gridOpacity: 0,           // 默认彻底关闭正交方格，保留字段名兼容外部覆盖
  plateBgAlpha: 0.44,       // 轻薄通透深青黑磨砂渐变托底不透明度
  edgeHairlineAlpha: 0.96,  // 极细单边引导光轨核心不透明度

  // 2. 光学融合与空间感
  perspectivePx: 1200,      // 3D 透视景深（px）
  tiltYDeg: 4.5,            // 左右顶栏对称微内倾角（度，形成弧面全息视窗包裹感）
  tiltXDeg: 1.5,            // 轻微俯仰倾角（度）
  danmakuTiltYDeg: 0.0,     // 弹幕区倾角（默认 0° 保手机端小字锐利清晰）
  floatAmpPx: 2.2,          // 正弦呼吸悬浮幅度（px）
  floatPeriodSec: 5.0,      // 正弦呼吸悬浮周期（秒）
  chromaOffsetPx: 0.88,     // 核心光轨与主标题红蓝光学色散偏移（0.5px~1px）

  // 3. 排版与视觉层级
  primaryInkAlpha: 0.99,    // 主数值 / 关键结论高亮不透明度（95%~100%）
  secondaryInkAlpha: 0.48,  // 次级参数 / 装饰编号 / 刻度压暗透明度（35%~50%）

  // 4. 动效编排与确定性粒子（纯时间 t + 固定种子无状态计算）
  entryScanFrames: 5,       // 入场光刃扫描展开帧数（按 24fps ≈ 0.21s，零白闪安全）
  entryGlitchAmpPx: 3.4,    // 入场前几帧克制微抖位移（px）
  rimSweepPeriodSec: 2.8,   // 单边光轨游走等离子扫光周期（秒）
  rimSweepIntensity: 1.0,   // 光轨游走扫光强度
  collapseDurationSec: 0.34,// 四步同频坍缩退场总时长（秒）
  particleDensity: 1.55,    // 高能粒子密度倍率（光轨溢出 + 入场/退场微爆 + 上浮冰蓝光尘）
  particleSeed: 20261202,   // 固定随机种子（确保 frame(t) 100% 确定性）
  parallaxMoteCount: 48,    // 2.5D 静帧补救层冰蓝散景尘埃基数
  showLikesDefault: true,   // 公播直播右下角高能全息晶心点赞默认开关（可用 showLikes 覆盖）
});

/**
 * 内置配色主题表（v5 主推 glacial / cyan / crimson，100% 向后兼容 gold / amber / copper / brLive）
 */
export const HUD_THEMES = Object.freeze({
  glacial: Object.freeze({
    plateTopRgb: '5, 24, 38',
    plateMidRgb: '3, 15, 26',
    plateDeepRgb: '2, 9, 17',
    accentHex: '#4ee6ff',
    accentRgb: '78, 230, 255',
    glowCoreRgb: '180, 250, 255',
    glowOuterRgb: '14, 168, 246',
    secondaryRgb: '158, 220, 240',
    highlightHex: '#b8f8ff',
    highlightRgb: '184, 248, 255',
    chromaRedRgb: '255, 72, 108',
    chromaBlueRgb: '64, 238, 255',
    signalRgb: '68, 246, 214',
    liveCoralRgb: '255, 36, 68',
    particleRgb: '150, 242, 255',
  }),
  cyan: Object.freeze({
    plateTopRgb: '4, 26, 40',
    plateMidRgb: '3, 16, 28',
    plateDeepRgb: '2, 10, 19',
    accentHex: '#5ceaff',
    accentRgb: '92, 234, 255',
    glowCoreRgb: '190, 252, 255',
    glowOuterRgb: '18, 184, 250',
    secondaryRgb: '156, 224, 242',
    highlightHex: '#d8fcff',
    highlightRgb: '216, 252, 255',
    chromaRedRgb: '255, 68, 106',
    chromaBlueRgb: '56, 238, 255',
    signalRgb: '64, 248, 206',
    liveCoralRgb: '92, 234, 255',
    particleRgb: '164, 244, 255',
  }),
  crimson: Object.freeze({
    plateTopRgb: '32, 8, 16',
    plateMidRgb: '18, 6, 12',
    plateDeepRgb: '10, 4, 8',
    accentHex: '#ff4e64',
    accentRgb: '255, 78, 100',
    glowCoreRgb: '255, 168, 174',
    glowOuterRgb: '242, 34, 58',
    secondaryRgb: '238, 174, 182',
    highlightHex: '#ffdea8',
    highlightRgb: '255, 222, 168',
    chromaRedRgb: '255, 54, 86',
    chromaBlueRgb: '72, 228, 255',
    signalRgb: '255, 92, 104',
    liveCoralRgb: '255, 78, 100',
    particleRgb: '255, 134, 144',
  }),
  gold: Object.freeze({
    plateTopRgb: '26, 20, 9',
    plateMidRgb: '15, 12, 6',
    plateDeepRgb: '9, 7, 4',
    accentHex: '#ffd978',
    accentRgb: '255, 217, 120',
    glowCoreRgb: '255, 242, 192',
    glowOuterRgb: '236, 162, 48',
    secondaryRgb: '230, 210, 168',
    highlightHex: '#fff6da',
    highlightRgb: '255, 246, 218',
    chromaRedRgb: '255, 96, 80',
    chromaBlueRgb: '92, 224, 255',
    signalRgb: '255, 216, 108',
    liveCoralRgb: '255, 138, 92',
    particleRgb: '255, 230, 154',
  }),
  amber: Object.freeze({
    plateTopRgb: '28, 17, 8',
    plateMidRgb: '17, 10, 5',
    plateDeepRgb: '12, 7, 4',
    accentHex: '#ffb648',
    accentRgb: '255, 182, 72',
    glowCoreRgb: '255, 216, 140',
    glowOuterRgb: '234, 120, 30',
    secondaryRgb: '226, 194, 160',
    highlightHex: '#ffe8b4',
    highlightRgb: '255, 232, 180',
    chromaRedRgb: '255, 76, 70',
    chromaBlueRgb: '82, 212, 255',
    signalRgb: '255, 184, 74',
    liveCoralRgb: '255, 116, 78',
    particleRgb: '255, 206, 128',
  }),
  copper: Object.freeze({
    plateTopRgb: '26, 17, 11',
    plateMidRgb: '16, 11, 8',
    plateDeepRgb: '10, 7, 6',
    accentHex: '#e69b54',
    accentRgb: '230, 155, 84',
    glowCoreRgb: '255, 206, 146',
    glowOuterRgb: '214, 112, 40',
    secondaryRgb: '214, 184, 152',
    highlightHex: '#fff0cc',
    highlightRgb: '255, 240, 204',
    chromaRedRgb: '255, 92, 76',
    chromaBlueRgb: '82, 214, 236',
    signalRgb: '92, 224, 218',
    liveCoralRgb: '255, 102, 92',
    particleRgb: '255, 206, 148',
  }),
  brLive: Object.freeze({
    plateTopRgb: '20, 17, 16',
    plateMidRgb: '13, 11, 12',
    plateDeepRgb: '8, 8, 10',
    accentHex: '#e5b884',
    accentRgb: '229, 184, 132',
    glowCoreRgb: '255, 222, 178',
    glowOuterRgb: '204, 126, 62',
    secondaryRgb: '202, 188, 174',
    highlightHex: '#ffe4a8',
    highlightRgb: '255, 228, 168',
    chromaRedRgb: '255, 96, 86',
    chromaBlueRgb: '92, 218, 238',
    signalRgb: '98, 224, 220',
    liveCoralRgb: '255, 102, 92',
    particleRgb: '255, 214, 164',
  }),
  xianxia: Object.freeze({
    plateTopRgb: '12, 28, 26',
    plateMidRgb: '8, 19, 18',
    plateDeepRgb: '5, 12, 12',
    accentHex: '#72e6c8',
    accentRgb: '114, 230, 200',
    glowCoreRgb: '248, 238, 196',
    glowOuterRgb: '78, 196, 162',
    secondaryRgb: '188, 226, 212',
    highlightHex: '#ffe9aa',
    highlightRgb: '255, 233, 170',
    chromaRedRgb: '245, 146, 86',
    chromaBlueRgb: '96, 224, 198',
    signalRgb: '122, 238, 204',
    liveCoralRgb: '240, 186, 84',
    particleRgb: '234, 246, 204',
  }),
  wasteland: Object.freeze({
    plateTopRgb: '30, 18, 12',
    plateMidRgb: '20, 12, 9',
    plateDeepRgb: '12, 8, 6',
    accentHex: '#f08b3c',
    accentRgb: '240, 139, 60',
    glowCoreRgb: '255, 212, 146',
    glowOuterRgb: '216, 98, 32',
    secondaryRgb: '216, 182, 152',
    highlightHex: '#ffe2ad',
    highlightRgb: '255, 226, 173',
    chromaRedRgb: '255, 86, 56',
    chromaBlueRgb: '120, 196, 188',
    signalRgb: '240, 162, 68',
    liveCoralRgb: '242, 74, 48',
    particleRgb: '255, 188, 122',
  }),
  modern: Object.freeze({
    plateTopRgb: '16, 20, 28',
    plateMidRgb: '11, 14, 21',
    plateDeepRgb: '7, 9, 14',
    accentHex: '#9ad0ff',
    accentRgb: '154, 208, 255',
    glowCoreRgb: '226, 242, 255',
    glowOuterRgb: '92, 158, 245',
    secondaryRgb: '186, 202, 224',
    highlightHex: '#e6f4ff',
    highlightRgb: '230, 244, 255',
    chromaRedRgb: '255, 82, 128',
    chromaBlueRgb: '82, 192, 255',
    signalRgb: '116, 234, 216',
    liveCoralRgb: '255, 66, 102',
    particleRgb: '184, 220, 255',
  }),
});

export function resolveHudTuning(overrides) {
  const merged = { ...HUD_OPTICAL_TUNING };
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (!(k in merged)) continue;
      if (typeof merged[k] === 'boolean') {
        merged[k] = Boolean(v);
      } else if (Number.isFinite(Number(v))) {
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
  const pMidAlpha = Math.max(0.22, tuning.plateBgAlpha * 0.80).toFixed(3);
  const pDeepAlpha = Math.max(0.16, tuning.plateBgAlpha * 0.66).toFixed(3);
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
  --live-coral-rgb: ${theme.liveCoralRgb || '255, 102, 92'};
  --hud-blur: ${tuning.backdropBlurPx}px;
  --hud-noise-op: ${tuning.noiseOpacity};
  --hud-scanline-op: ${tuning.scanlineOpacity};
  --hud-grid-op: ${tuning.gridOpacity};
  --hud-edge-op: ${tuning.edgeHairlineAlpha};
  --hud-glow-mult: ${g.toFixed(3)};
  --hud-primary-alpha: ${tuning.primaryInkAlpha};
  --hud-secondary-alpha: ${tuning.secondaryInkAlpha};
  --hud-chroma-px: ${ca}px;
  --hud-persp: ${tuning.perspectivePx}px;
}
`;
}

function resolveHudViewport(cfg) {
  const W = Number.isFinite(Number(cfg?.width)) && Number(cfg.width) > 0 ? Math.round(Number(cfg.width)) : 1920;
  const H = Number.isFinite(Number(cfg?.height)) && Number(cfg.height) > 0 ? Math.round(Number(cfg.height)) : 1080;
  return { W, H, isVertical: H > W };
}

function buildSharedStyleHead(W = 1920, H = 1080) {
  return `
@font-face {
  font-family: "VerifiedNotoSC";
  src: url("../${OPENFILM_BOLD_FONT_REL}") format("truetype");
  font-weight: 100 900;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: ${W}px;
  height: ${H}px;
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
   - base: FFmpeg Pass 1 (--alpha) smoked glass plate + tactical grid + crisp typography (zero bloom alpha fringe, backdrop-filter disabled)
   - glow: FFmpeg Pass 2 transparent additive bloom + rim sweep + particles over #000000 stage canvas */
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

/* Dedicated .plate-bg holds ultra-thin glacial smoked frosted glass + diagonal cold optical reflection + micro scanlines + film grain
   so outer .plate-frame-svg double-layer bloom is NEVER clipped! (Zero orthogonal grid lines!) */
.holo-plate-surface {
  position: relative;
}
.plate-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background:
    linear-gradient(118deg, transparent 12%, rgba(190, 246, 255, 0.085) 28%, rgba(210, 250, 255, 0.025) 42%, transparent 56%),
    linear-gradient(135deg, var(--plate-top) 0%, var(--plate-mid) 58%, var(--plate-deep) 100%);
  backdrop-filter: blur(var(--hud-blur)) saturate(118%);
  -webkit-backdrop-filter: blur(var(--hud-blur)) saturate(118%);
  box-shadow: inset 0 1px 0 rgba(192, 248, 255, 0.16), inset 0 -1px 0 rgba(0, 12, 24, 0.36);
}
.plate-bg::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: repeating-linear-gradient(
    to bottom,
    transparent 0px,
    transparent 2px,
    rgba(190, 246, 255, var(--hud-scanline-op)) 2px,
    rgba(190, 246, 255, var(--hud-scanline-op)) 3px
  );
  background-size: 100% 3px;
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
.abs-layer {
  position: absolute !important;
  pointer-events: none;
}
.holo-plate-surface > :not(.abs-layer) {
  position: relative;
  z-index: 2;
}
.plate-frame-svg {
  position: absolute;
  inset: -26px;
  width: calc(100% + 52px);
  height: calc(100% + 52px);
  pointer-events: none;
  overflow: visible;
  z-index: 4;
}
.scan-beam {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 24px;
  pointer-events: none;
  opacity: 0;
  z-index: 6;
  transform: skewX(-16deg);
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.36) 38%, rgba(235, 253, 255, 0.92) 72%, transparent 100%);
  filter: blur(2.2px);
}
.collapse-line {
  position: absolute;
  left: 4%;
  right: 4%;
  top: 50%;
  height: 2px;
  margin-top: -1px;
  pointer-events: none;
  opacity: 0;
  z-index: 7;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.88) 20%, rgba(235, 253, 255, 0.98) 50%, rgba(var(--glow-outer-rgb), 0.88) 80%, transparent 100%);
  box-shadow: 0 0 14px rgba(var(--glow-core-rgb), 0.96);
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
  width: ${W}px;
  height: ${H}px;
  pointer-events: none;
  z-index: 18;
}
#threeFxCanvas {
  position: fixed;
  inset: 0;
  width: ${W}px;
  height: ${H}px;
  pointer-events: none;
  z-index: 17;
}
html[data-pass="combined"] #threeFxCanvas {
  mix-blend-mode: normal;
}
html.three-active .fallback-2d-icon,
html.three-active .fallback-2d-stream {
  opacity: 0 !important;
  visibility: hidden !important;
}
`;
}

const SHARED_RUNTIME_JS = `
const RENDER_PASS = document.documentElement.dataset.pass
  || new URLSearchParams(location.search).get('pass')
  || 'combined';
document.documentElement.dataset.pass = RENDER_PASS;

const clamp01 = v => Math.max(0, Math.min(1, v));
// Critically damped exponential ease-out (fast arrival, silky cinematic settle)
const easeDamped = x => {
  const c = clamp01(x);
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return (1 - Math.pow(2, -10 * c)) / (1 - Math.pow(2, -10));
};
const easeInCubic = x => Math.pow(clamp01(x), 3);
const easeOutBack = x => {
  const c1 = 1.45;
  const c3 = c1 + 1;
  const c = clamp01(x);
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
};
const easeOut = easeDamped;

function winEnv(t, s, e, fi = 0.16, fo = 0.18) {
  if (t < s - 1e-5 || t >= e - 1e-5) return 0;
  let op = 1;
  const relIn = Math.max(0, t - s);
  if (fi > 0 && relIn < fi) op = Math.min(op, easeDamped(relIn / fi));
  if (fo > 0 && t > e - fo) op = Math.min(op, 1 - easeInCubic((t - (e - fo)) / fo));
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

function detHash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return (s - Math.floor(s)) * 2 - 1;
}

/**
 * Full choreographed lifecycle per HUD window/cue:
 * - 3-stage staggered mechanical entry (brackets lock -> clip scan + laser + 2-frame glitch -> content stagger)
 * - 4-step synchronized implosion exit (indicators off -> text dim -> plate horizontal pinch + hairline -> dust burst)
 */
function computeLifecycle(t, start, end, opts) {
  const fps = Math.max(12, opts.fps || 24);
  const scanFrames = opts.scanFrames ?? 5;
  const glitchAmpPx = opts.glitchAmpPx ?? 3.6;
  const collapseDur = opts.skipCollapse ? 0 : Math.min(opts.collapseDur ?? 0.34, Math.max(0.16, (end - start) * 0.28));
  const rawDtIn = t - start;
  const dtOut = end - t;

  if (rawDtIn < -1e-5 || dtOut <= 1e-5) {
    return {
      active: false, plateOp: 0, contentOp: 0, indicatorOp: 0,
      clip: 'inset(0 100% 0 0)', glitchX: 0, scaleX: 0.05, scaleY: 0.85,
      contentShiftX: 0, beamPct: 0, beamOp: 0, collapseLineOp: 0, collapseLineScaleX: 0,
      collapseP: 0, collapseBurstAt: end - collapseDur * 0.72,
    };
  }
  const dtIn = Math.max(0, rawDtIn);

  // Entry stages
  let clip = 'none';
  let glitchX = 0;
  let flickerMul = 1;
  let beamPct = 100;
  let beamOp = 0;
  let contentIn = 1;
  let indicatorIn = 1;
  let plateIn = 1;

  if (!opts.skipExpand) {
    const scanDur = Math.max(0.08, scanFrames / fps);
    plateIn = easeDamped(dtIn / (scanDur * 0.75));
    if (dtIn < scanDur) {
      const p = easeDamped(dtIn / scanDur);
      clip = \`inset(-28px \${((1 - p) * 100).toFixed(2)}% -28px -28px)\`;
      const frameIdx = Math.floor(dtIn * fps);
      const decay = 1 - dtIn / scanDur;
      if (frameIdx < Math.max(2, Math.floor(scanFrames * 0.6))) {
        glitchX = detHash(frameIdx * 19 + Math.round(start * 100)) * glitchAmpPx * decay;
      }
      flickerMul = opts.disableFlicker ? 1.0 : (frameIdx === 1 ? 0.80 : (frameIdx === 2 ? 0.94 : 1.0));
      beamPct = p * 100;
      beamOp = Math.sin(clamp01(dtIn / scanDur) * Math.PI) * 0.88;
    }
    // Staggered internal content settle (starts at 35% of scanDur)
    contentIn = easeDamped((dtIn - scanDur * 0.30) / (scanDur * 0.95));
    indicatorIn = easeDamped((dtIn - scanDur * 0.15) / (scanDur * 0.65));
  }

  // 4-Step Synchronized Implosion Collapse
  let collapseP = 0;
  let indicatorOut = 1;
  let contentOut = 1;
  let plateOut = 1;
  let scaleX = 1;
  let scaleY = 1;
  let collapseLineOp = 0;
  let collapseLineScaleX = 1;

  if (!opts.skipCollapse && collapseDur > 0 && dtOut < collapseDur) {
    collapseP = clamp01(1 - dtOut / collapseDur);
    if (opts.smoothExit) {
      // Synchronized silky dissolve: indicator, text, and glass plate fade together with zero squish or hairline flash
      const outFade = 1 - easeInCubic(collapseP);
      indicatorOut = outFade;
      contentOut = outFade;
      plateOut = outFade;
      scaleX = 1;
      scaleY = 1;
      collapseLineOp = 0;
      collapseLineScaleX = 0;
    } else {
      // Step 1 (0.00 -> 0.32): indicator LEDs & micro icons extinguish first
      indicatorOut = 1 - clamp01(collapseP / 0.32);
      // Step 2 (0.14 -> 0.56): text & numbers dim and micro-retract
      contentOut = 1 - easeInCubic((collapseP - 0.14) / 0.42);
      // Step 3 (0.30 -> 0.96): glass plate implodes horizontally into thin glowing core line
      const pinchP = easeInCubic((collapseP - 0.30) / 0.66);
      scaleX = Math.max(0.04, 1 - pinchP * 0.94);
      scaleY = Math.max(0.18, 1 - pinchP * 0.72);
      plateOut = 1 - easeInCubic((collapseP - 0.48) / 0.52);
      // Center hairline flash during pinch (0.28 -> 0.94), controlled <= 0.86 to avoid white flash
      const linePhase = clamp01((collapseP - 0.28) / 0.66);
      collapseLineOp = Math.sin(linePhase * Math.PI) * 0.86;
      collapseLineScaleX = Math.max(0.06, 1 - easeInCubic(linePhase) * 0.92);
    }
  }

  return {
    active: true,
    plateOp: clamp01(plateIn * plateOut * flickerMul),
    contentOp: clamp01(contentIn * contentOut * flickerMul),
    indicatorOp: clamp01(indicatorIn * indicatorOut * flickerMul),
    clip,
    glitchX,
    scaleX,
    scaleY,
    contentShiftX: (1 - contentIn) * 14,
    beamPct,
    beamOp,
    collapseLineOp,
    collapseLineScaleX,
    collapseP,
    collapseBurstAt: end - collapseDur * 0.70,
  };
}

// Open right-anchored floating holographic rail for private system / warning bar (light-frame, airy, high-energy bloom)
function syncChamferFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(80, Math.round(plateEl.offsetWidth));
  const h = Math.max(36, Math.round(plateEl.offsetHeight));
  const pad = 26;
  const c = opts.chamfer ?? 12;
  const ca = opts.chromaPx ?? 0.88;
  const g = Math.max(0, opts.glowIntensity ?? 1.62);
  const edgeOp = opts.edgeOp ?? 0.96;
  const secOp = opts.secOp ?? 0.48;
  const id = opts.id || 'pf';
  const accentRgb = opts.accentRgb || '92, 234, 255';
  const glowCoreRgb = opts.glowCoreRgb || '190, 252, 255';
  const glowOuterRgb = opts.glowOuterRgb || '18, 184, 250';
  const redRgb = opts.chromaRedRgb || '255, 68, 106';
  const blueRgb = opts.chromaBlueRgb || '56, 238, 255';
  const secRgb = opts.secondaryRgb || '156, 224, 242';

  // Open right-anchored floating energy rail: bottom rail extends 96% leftward fading out, climbs 45-deg chamfer on right, short upper hook
  const railLeftX = pad + Math.round(w * 0.04);
  const topHookLeftX = pad + Math.round(w * 0.56);
  const railD = (dx = 0, dy = 0) => [
    \`M \${railLeftX + dx} \${pad + h - 0.5 + dy}\`,
    \`L \${pad + w - c + dx} \${pad + h - 0.5 + dy}\`,
    \`L \${pad + w - 0.5 + dx} \${pad + h - c + dy}\`,
    \`L \${pad + w - 0.5 + dx} \${pad + c + dy}\`,
    \`L \${pad + w - c + dx} \${pad + 0.5 + dy}\`,
    \`L \${topHookLeftX + dx} \${pad + 0.5 + dy}\`,
  ].join(' ');

  // Secondary delicate inner echo line along bottom-right
  const echoD = \`M \${pad + Math.round(w * 0.28)} \${pad + h - 5.5} L \${pad + w - c - 2} \${pad + h - 5.5} L \${pad + w - 5.5} \${pad + h - c - 2} L \${pad + w - 5.5} \${pad + c + 6}\`;

  // Precision telemetry micro-ticks along right half of bottom rail
  let ticks = '';
  const tickCount = Math.min(10, Math.max(5, Math.floor((w - 80) / 36)));
  for (let i = 0; i < tickCount; i++) {
    const tx = pad + w - c - 14 - i * 8;
    const th = i % 3 === 0 ? 5.2 : 2.6;
    ticks += \`<line x1="\${tx}" y1="\${pad + h - th - 1.5}" x2="\${tx}" y2="\${pad + h - 1.5}" stroke="rgba(\${secRgb},\${(secOp * 0.96).toFixed(2)})" stroke-width="1"/>\`;
  }

  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);
  const nearOp = Math.min(0.98, 0.66 * g).toFixed(3);
  const farOp = Math.min(0.76, 0.40 * g).toFixed(3);
  const v1 = [pad + w - c, pad + h - 0.5];
  const v2 = [pad + w - 0.5, pad + c];

  svgEl.innerHTML = \`
    <defs>
      <linearGradient id="\${id}_rail" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="rgba(\${accentRgb},0)"/>
        <stop offset="28%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.68).toFixed(2)})"/>
        <stop offset="82%" stop-color="rgba(\${glowCoreRgb},\${edgeOp})"/>
        <stop offset="100%" stop-color="rgba(242,253,255,\${edgeOp})"/>
      </linearGradient>
      <filter id="\${id}_near" x="-35%" y="-45%" width="170%" height="190%"><feGaussianBlur stdDeviation="2.6"/></filter>
      <filter id="\${id}_far" x="-45%" y="-65%" width="190%" height="230%"><feGaussianBlur stdDeviation="12.0"/></filter>
    </defs>
    <g class="glow-only">
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="6.2" stroke-linecap="round" filter="url(#\${id}_far)"/>
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="2.2" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <path d="\${railD(-ca, 0)}" fill="none" stroke="rgba(\${redRgb},\${Math.min(0.62, 0.38 * g).toFixed(3)})" stroke-width="1.05"/>
      <path d="\${railD(ca, 0)}" fill="none" stroke="rgba(\${blueRgb},\${Math.min(0.68, 0.44 * g).toFixed(3)})" stroke-width="1.05"/>
      <path class="rim-sweep-glow" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(235,253,255,\${Math.min(1, 0.88 * g).toFixed(2)})" stroke-width="3.6" stroke-dasharray="18 82" stroke-dashoffset="0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <circle cx="\${v1[0]}" cy="\${v1[1]}" r="4.2" fill="rgba(\${glowCoreRgb},\${Math.min(0.98, 0.82 * g).toFixed(2)})" filter="url(#\${id}_near)"/>
      <circle cx="\${v2[0]}" cy="\${v2[1]}" r="3.6" fill="rgba(\${glowCoreRgb},\${Math.min(0.95, 0.76 * g).toFixed(2)})" filter="url(#\${id}_near)"/>
    </g>
    <g class="base-only">
      <path d="\${railD(-ca * 0.8, 0)}" fill="none" stroke="rgba(\${redRgb},0.30)" stroke-width="0.85"/>
      <path d="\${railD(ca * 0.8, 0)}" fill="none" stroke="rgba(\${blueRgb},0.34)" stroke-width="0.85"/>
      <path d="\${railD()}" fill="none" stroke="url(#\${id}_rail)" stroke-width="1.45" stroke-linecap="round"/>
      <path d="\${echoD}" fill="none" stroke="rgba(\${accentRgb},0.34)" stroke-width="0.8" stroke-dasharray="14 4 4 4"/>
      <path class="rim-sweep-core" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(246,254,255,0.96)" stroke-width="1.8" stroke-dasharray="16 84" stroke-dashoffset="0" stroke-linecap="round"/>
      <rect x="\${v1[0] - 2.2}" y="\${v1[1] - 2.2}" width="4.4" height="4.4" transform="rotate(45 \${v1[0]} \${v1[1]})" fill="rgba(246,254,255,0.98)"/>
      <circle cx="\${v2[0]}" cy="\${v2[1]}" r="1.9" fill="rgba(246,254,255,0.96)"/>
      \${ticks}
    </g>
  \`;
}

// Open single-side floating broadcast light-rail (zero heavy closed box; directional feather-faded holographic rail)
function syncBroadcastFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(64, Math.round(plateEl.offsetWidth));
  const h = Math.max(36, Math.round(plateEl.offsetHeight));
  const pad = 26;
  const c = opts.corner ?? 11;
  const anchorLeft = opts.slantSide !== 'left';
  const ca = opts.chromaPx ?? 0.88;
  const g = Math.max(0, opts.glowIntensity ?? 1.62);
  const edgeOp = opts.edgeOp ?? 0.96;
  const secOp = opts.secOp ?? 0.48;
  const id = opts.id || 'bf';
  const accentRgb = opts.accentRgb || '78, 230, 255';
  const glowCoreRgb = opts.glowCoreRgb || '180, 250, 255';
  const glowOuterRgb = opts.glowOuterRgb || '14, 168, 246';
  const redRgb = opts.chromaRedRgb || '255, 72, 108';
  const blueRgb = opts.chromaBlueRgb || '64, 238, 255';
  const sigRgb = opts.signalRgb || '68, 246, 214';

  // Main open floating light-rail: vertical luminous spine on outer screen edge + 45-deg elbow + fading bottom optical rail
  const mainRail = (dx = 0, dy = 0) => (
    anchorLeft
      ? \`M \${pad + 0.5 + dx} \${pad + 6 + dy} L \${pad + 0.5 + dx} \${pad + h - c + dy} L \${pad + c + dx} \${pad + h - 0.5 + dy} L \${pad + Math.round(w * 0.96) + dx} \${pad + h - 0.5 + dy}\`
      : \`M \${pad + w - 0.5 + dx} \${pad + 6 + dy} L \${pad + w - 0.5 + dx} \${pad + h - c + dy} L \${pad + w - c + dx} \${pad + h - 0.5 + dy} L \${pad + Math.round(w * 0.04) + dx} \${pad + h - 0.5 + dy}\`
  );
  // Delicate short upper-edge micro guiding hairline (38% width, keeps top completely open & airy)
  const topHair = anchorLeft
    ? \`M \${pad + 0.5} \${pad + 6} L \${pad + 6.5} \${pad + 0.5} L \${pad + Math.round(w * 0.40)} \${pad + 0.5}\`
    : \`M \${pad + w - 0.5} \${pad + 6} L \${pad + w - 6.5} \${pad + 0.5} L \${pad + Math.round(w * 0.60)} \${pad + 0.5}\`;

  const elbowX = anchorLeft ? pad + c : pad + w - c;
  const elbowY = pad + h - 0.5;
  const topPipX = anchorLeft ? pad + Math.round(w * 0.40) : pad + Math.round(w * 0.60);

  // Subtle precision micro-ticks near the anchored elbow
  let ticks = '';
  for (let i = 0; i < 6; i++) {
    const tx = anchorLeft ? (pad + c + 14 + i * 8) : (pad + w - c - 14 - i * 8);
    const th = i % 2 === 0 ? 4.4 : 2.2;
    ticks += \`<line x1="\${tx}" y1="\${pad + h - th - 1.4}" x2="\${tx}" y2="\${pad + h - 1.4}" stroke="rgba(\${accentRgb},\${(secOp * 0.92).toFixed(2)})" stroke-width="1"/>\`;
  }

  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);
  const nearOp = Math.min(0.96, 0.64 * g).toFixed(3);
  const farOp = Math.min(0.74, 0.38 * g).toFixed(3);

  svgEl.innerHTML = \`
    <defs>
      <linearGradient id="\${id}_rim" x1="\${anchorLeft ? '0%' : '100%'}" y1="0%" x2="\${anchorLeft ? '100%' : '0%'}" y2="0%">
        <stop offset="0%" stop-color="rgba(240,254,255,\${edgeOp})"/>
        <stop offset="22%" stop-color="rgba(\${glowCoreRgb},\${edgeOp})"/>
        <stop offset="68%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.58).toFixed(2)})"/>
        <stop offset="100%" stop-color="rgba(\${accentRgb},0)"/>
      </linearGradient>
      <linearGradient id="\${id}_top" x1="\${anchorLeft ? '0%' : '100%'}" y1="0%" x2="\${anchorLeft ? '100%' : '0%'}" y2="0%">
        <stop offset="0%" stop-color="rgba(\${glowCoreRgb},0.85)"/>
        <stop offset="100%" stop-color="rgba(\${accentRgb},0)"/>
      </linearGradient>
      <filter id="\${id}_near" x="-35%" y="-45%" width="170%" height="190%"><feGaussianBlur stdDeviation="2.5"/></filter>
      <filter id="\${id}_far" x="-45%" y="-65%" width="190%" height="230%"><feGaussianBlur stdDeviation="11.5"/></filter>
    </defs>
    <g class="glow-only">
      <path d="\${mainRail()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="6.0" stroke-linecap="round" filter="url(#\${id}_far)"/>
      <path d="\${mainRail()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="2.1" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <path d="\${topHair}" fill="none" stroke="rgba(\${glowCoreRgb},\${(nearOp * 0.62).toFixed(3)})" stroke-width="1.6" filter="url(#\${id}_near)"/>
      <path d="\${mainRail(-ca * 0.85, 0)}" fill="none" stroke="rgba(\${redRgb},\${Math.min(0.52, 0.34 * g).toFixed(3)})" stroke-width="0.95"/>
      <path d="\${mainRail(ca * 0.85, 0)}" fill="none" stroke="rgba(\${blueRgb},\${Math.min(0.58, 0.38 * g).toFixed(3)})" stroke-width="0.95"/>
      <path class="rim-sweep-glow" d="\${mainRail()}" pathLength="100" fill="none" stroke="rgba(235,253,255,\${Math.min(1, 0.86 * g).toFixed(2)})" stroke-width="3.6" stroke-dasharray="17 83" stroke-dashoffset="0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <circle cx="\${elbowX}" cy="\${elbowY}" r="3.8" fill="rgba(\${sigRgb},\${Math.min(0.95, 0.78 * g).toFixed(2)})" filter="url(#\${id}_near)"/>
    </g>
    <g class="base-only">
      <path d="\${mainRail(-ca * 0.72, 0)}" fill="none" stroke="rgba(\${redRgb},0.26)" stroke-width="0.8"/>
      <path d="\${mainRail(ca * 0.72, 0)}" fill="none" stroke="rgba(\${blueRgb},0.30)" stroke-width="0.8"/>
      <path d="\${mainRail()}" fill="none" stroke="url(#\${id}_rim)" stroke-width="1.45" stroke-linecap="round"/>
      <path d="\${topHair}" fill="none" stroke="url(#\${id}_top)" stroke-width="1.1"/>
      <path class="rim-sweep-core" d="\${mainRail()}" pathLength="100" fill="none" stroke="rgba(246,254,255,0.95)" stroke-width="1.8" stroke-dasharray="15 85" stroke-dashoffset="0" stroke-linecap="round"/>
      <rect x="\${elbowX - 2.1}" y="\${elbowY - 2.1}" width="4.2" height="4.2" transform="rotate(45 \${elbowX} \${elbowY})" fill="rgba(244,254,255,0.98)"/>
      <circle cx="\${topPipX}" cy="\${pad + 0.5}" r="1.4" fill="rgba(\${sigRgb},0.85)"/>
      \${ticks}
    </g>
  \`;
}

// Open-ended glacial cinema floating location rail (feather-faded, zero closed box)
function syncOpenCinemaFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(80, Math.round(plateEl.offsetWidth));
  const h = Math.max(36, Math.round(plateEl.offsetHeight));
  const pad = 26;
  const c = 10;
  const ca = opts.chromaPx ?? 0.88;
  const g = Math.max(0, opts.glowIntensity ?? 1.62);
  const edgeOp = opts.edgeOp ?? 0.96;
  const secOp = opts.secOp ?? 0.48;
  const id = opts.id || 'ocf';
  const accentRgb = opts.accentRgb || '78, 230, 255';
  const glowCoreRgb = opts.glowCoreRgb || '180, 250, 255';
  const glowOuterRgb = opts.glowOuterRgb || '14, 168, 246';
  const redRgb = opts.chromaRedRgb || '255, 72, 108';
  const blueRgb = opts.chromaBlueRgb || '64, 238, 255';
  const secRgb = opts.secondaryRgb || '158, 220, 240';

  const botEnd = pad + Math.round(w * 0.98);
  const topAccentEnd = pad + Math.round(w * 0.42);
  const railD = (dx = 0, dy = 0) => \`M \${pad + 0.5 + dx} \${pad + 0.5 + dy} L \${pad + 0.5 + dx} \${pad + h - c + dy} L \${pad + c + dx} \${pad + h - 0.5 + dy} L \${botEnd + dx} \${pad + h - 0.5 + dy}\`;
  const topRailD = \`M \${pad + 0.5} \${pad + 0.5} L \${topAccentEnd} \${pad + 0.5}\`;
  const caPaths = ca > 0.05
    ? \`<path d="\${railD(-ca * 0.75, 0)}" fill="none" stroke="rgba(\${redRgb},0.26)" stroke-width="0.8"/>
      <path d="\${railD(ca * 0.75, 0)}" fill="none" stroke="rgba(\${blueRgb},0.30)" stroke-width="0.8"/>\`
    : '';

  let ticks = '';
  const tickCount = Math.min(8, Math.max(4, Math.floor((w - 110) / 48)));
  for (let i = 0; i < tickCount; i++) {
    const tx = pad + c + 16 + i * 8;
    const th = i % 2 === 0 ? 4.4 : 2.2;
    ticks += \`<line x1="\${tx}" y1="\${pad + h - th - 1.4}" x2="\${tx}" y2="\${pad + h - 1.4}" stroke="rgba(\${secRgb},\${(secOp * 0.95).toFixed(2)})" stroke-width="1"/>\`;
  }

  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);
  const nearOp = Math.min(0.96, 0.64 * g).toFixed(3);
  const farOp = Math.min(0.72, 0.36 * g).toFixed(3);

  svgEl.innerHTML = \`
    <defs>
      <linearGradient id="\${id}_rail" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="rgba(242,254,255,\${edgeOp})"/>
        <stop offset="28%" stop-color="rgba(\${glowCoreRgb},\${edgeOp})"/>
        <stop offset="72%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.52).toFixed(2)})"/>
        <stop offset="100%" stop-color="rgba(\${accentRgb},0)"/>
      </linearGradient>
      <linearGradient id="\${id}_top" gradientUnits="userSpaceOnUse" x1="\${pad + 0.5}" y1="\${pad + 0.5}" x2="\${topAccentEnd}" y2="\${pad + 0.5}">
        <stop offset="0%" stop-color="rgba(242,254,255,\${edgeOp})"/>
        <stop offset="28%" stop-color="rgba(\${glowCoreRgb},\${(edgeOp * 0.85).toFixed(2)})"/>
        <stop offset="100%" stop-color="rgba(\${accentRgb},0)"/>
      </linearGradient>
      <linearGradient id="\${id}_top_glow" gradientUnits="userSpaceOnUse" x1="\${pad + 0.5}" y1="\${pad + 0.5}" x2="\${topAccentEnd}" y2="\${pad + 0.5}">
        <stop offset="0%" stop-color="rgba(\${glowCoreRgb},\${nearOp})"/>
        <stop offset="100%" stop-color="rgba(\${glowOuterRgb},0)"/>
      </linearGradient>
      <filter id="\${id}_near" x="-35%" y="-45%" width="170%" height="190%"><feGaussianBlur stdDeviation="2.5"/></filter>
      <filter id="\${id}_far" x="-45%" y="-65%" width="190%" height="230%"><feGaussianBlur stdDeviation="11.5"/></filter>
    </defs>
    <g class="glow-only">
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="5.6" stroke-linecap="round" filter="url(#\${id}_far)"/>
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="2.0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <path d="\${topRailD}" fill="none" stroke="url(#\${id}_top_glow)" stroke-width="2.0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <path class="rim-sweep-glow" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(235,253,255,\${Math.min(1, 0.86 * g).toFixed(2)})" stroke-width="3.4" stroke-dasharray="18 82" stroke-dashoffset="0" stroke-linecap="round" opacity="0" filter="url(#\${id}_near)"/>
      <circle cx="\${pad + c}" cy="\${pad + h - 0.5}" r="3.8" fill="rgba(\${glowCoreRgb},0.88)" filter="url(#\${id}_near)"/>
      <circle cx="\${pad + 0.5}" cy="\${pad + 0.5}" r="2.6" fill="rgba(\${glowCoreRgb},0.82)" filter="url(#\${id}_near)"/>
    </g>
    <g class="base-only">
      \${caPaths}
      <path d="\${railD()}" fill="none" stroke="url(#\${id}_rail)" stroke-width="1.4" stroke-linecap="round"/>
      <path d="\${topRailD}" fill="none" stroke="url(#\${id}_top)" stroke-width="1.4" stroke-linecap="round"/>
      <path class="rim-sweep-core" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(246,254,255,0.95)" stroke-width="1.7" stroke-dasharray="16 84" stroke-dashoffset="0" stroke-linecap="round" opacity="0"/>
      <rect x="\${pad + c - 2.0}" y="\${pad + h - 2.5}" width="4.0" height="4.0" transform="rotate(45 \${pad + c} \${pad + h - 0.5})" fill="rgba(246,254,255,0.98)"/>
      <circle cx="\${pad + 0.5}" cy="\${pad + 0.5}" r="1.7" fill="rgba(\${glowCoreRgb},0.94)"/>
      \${ticks}
    </g>
  \`;
}

// Symmetric octagonal holographic broadcast plate frame (calm clean double-line bevel, zero moving rim sweep)
function syncOctPlateFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(64, Math.round(plateEl.offsetWidth));
  const h = Math.max(36, Math.round(plateEl.offsetHeight));
  const pad = 12;
  const c = opts.corner ?? 11;
  const isLeft = opts.slantSide !== 'left';
  const g = Math.max(0, opts.glowIntensity ?? 1.15);
  const edgeOp = opts.edgeOp ?? 0.90;
  const id = opts.id || 'oct';
  const accentRgb = opts.accentRgb || '54, 206, 255';
  const glowCoreRgb = opts.glowCoreRgb || '180, 250, 255';
  const glowOuterRgb = opts.glowOuterRgb || '34, 190, 255';

  const outerD = [
    \`M \${pad + c} \${pad + 0.8}\`,
    \`L \${pad + w - c} \${pad + 0.8}\`,
    \`L \${pad + w - 0.8} \${pad + c}\`,
    \`L \${pad + w - 0.8} \${pad + h - c}\`,
    \`L \${pad + w - c} \${pad + h - 0.8}\`,
    \`L \${pad + c} \${pad + h - 0.8}\`,
    \`L \${pad + 0.8} \${pad + h - c}\`,
    \`L \${pad + 0.8} \${pad + c} Z\`,
  ].join(' ');
  const innerD = [
    \`M \${pad + c + 2} \${pad + 4.0}\`,
    \`L \${pad + w - c - 2} \${pad + 4.0}\`,
    \`L \${pad + w - 4.0} \${pad + c + 2}\`,
    \`L \${pad + w - 4.0} \${pad + h - c - 2}\`,
    \`L \${pad + w - c - 2} \${pad + h - 4.0}\`,
    \`L \${pad + c + 2} \${pad + h - 4.0}\`,
    \`L \${pad + 4.0} \${pad + h - c - 2}\`,
    \`L \${pad + 4.0} \${pad + c + 2} Z\`,
  ].join(' ');

  const dot1 = isLeft ? [pad + c, pad + 1.2] : [pad + w - c, pad + 1.2];
  const dot2 = isLeft ? [pad + w - c, pad + h - 1.2] : [pad + c, pad + h - 1.2];
  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);
  const auraOp = Math.min(0.65, 0.36 * g).toFixed(3);
  const dotGlowOp = Math.min(0.85, 0.58 * g).toFixed(3);

  svgEl.innerHTML = \`
    <defs>
      <filter id="\${id}_blur" x="-25%" y="-35%" width="150%" height="170%"><feGaussianBlur stdDeviation="2.5"/></filter>
    </defs>
    <g class="glow-only">
      <path d="\${outerD}" fill="none" stroke="rgba(\${glowOuterRgb},\${auraOp})" stroke-width="2.8" filter="url(#\${id}_blur)"/>
      <circle cx="\${dot1[0]}" cy="\${dot1[1]}" r="3.0" fill="rgba(\${glowCoreRgb},\${dotGlowOp})" filter="url(#\${id}_blur)"/>
      <circle cx="\${dot2[0]}" cy="\${dot2[1]}" r="3.0" fill="rgba(\${glowCoreRgb},\${dotGlowOp})" filter="url(#\${id}_blur)"/>
    </g>
    <g class="base-only">
      <path d="\${outerD}" fill="none" stroke="rgba(\${accentRgb},\${Math.min(0.86, edgeOp).toFixed(2)})" stroke-width="1.45"/>
      <path d="\${innerD}" fill="none" stroke="rgba(86,218,255,0.28)" stroke-width="0.85"/>
      <circle cx="\${dot1[0]}" cy="\${dot1[1]}" r="1.9" fill="rgba(216,252,255,0.96)"/>
      <circle cx="\${dot2[0]}" cy="\${dot2[1]}" r="1.9" fill="rgba(216,252,255,0.96)"/>
    </g>
  \`;
}

function updateRimSweep(svgEl, t, periodSec, intensity, phaseOffset = 0) {
  if (!svgEl || periodSec <= 0 || intensity <= 0) return;
  const offset = -(((t / periodSec) + phaseOffset) % 1) * 100;
  const core = svgEl.querySelector('.rim-sweep-core');
  const glow = svgEl.querySelector('.rim-sweep-glow');
  if (core) {
    core.setAttribute('stroke-dashoffset', offset.toFixed(2));
    core.style.opacity = Math.min(1, intensity).toFixed(2);
  }
  if (glow) {
    glow.setAttribute('stroke-dashoffset', offset.toFixed(2));
    glow.style.opacity = Math.min(1, intensity).toFixed(2);
  }
}

function drawOpticalMote(ctx, x, y, r, rgb, alpha) {
  if (alpha <= 0.004 || r <= 0.2) return;
  const outerR = r * 3.3;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, outerR);
  grad.addColorStop(0, \`rgba(255,255,255,\${Math.min(1, alpha * 1.18).toFixed(3)})\`);
  grad.addColorStop(0.28, \`rgba(\${rgb},\${(alpha * 0.85).toFixed(3)})\`);
  grad.addColorStop(0.65, \`rgba(\${rgb},\${(alpha * 0.24).toFixed(3)})\`);
  grad.addColorStop(1, \`rgba(\${rgb},0)\`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, outerR, 0, Math.PI * 2);
  ctx.fill();
}

function createHudParticleSystem({ seed, density, glowIntensity, rgb, goldRgb, zones }) {
  const rng = makeRng(seed);
  const d = Math.max(0, density);
  const g = Math.max(0, glowIntensity);
  const ambientCount = Math.round(22 * d);
  const edgeCount = Math.round(16 * d);

  const ambient = Array.from({ length: ambientCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      u: rng(), v: rng(),
      vy: 14 + rng() * 18,
      swayAmp: 4.0 + rng() * 9.0,
      swayFreq: 0.70 + rng() * 1.35,
      phase: rng() * Math.PI * 2,
      r: 1.0 + rng() * 1.85,
      a: Math.min(0.82, (0.28 + rng() * 0.30) * g),
      isAlt: rng() < 0.24,
    };
  });

  const edgeBleed = Array.from({ length: edgeCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    const side = Math.floor(rng() * 4);
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      side,
      pos: rng(),
      life: 1.15 + rng() * 1.45,
      phase: rng() * 3.0,
      drift: 16 + rng() * 24,
      r: 0.95 + rng() * 1.4,
      a: Math.min(0.84, (0.32 + rng() * 0.30) * g),
    };
  });

  const burstTemplates = Array.from({ length: 18 }, () => ({
    angle: rng() * Math.PI * 2,
    speed: 65 + rng() * 135,
    r: 1.1 + rng() * 1.75,
    a: Math.min(0.96, (0.54 + rng() * 0.36) * g),
    life: 0.32 + rng() * 0.24,
  }));

  return function paint(ctx, t, globalAlpha, bursts = []) {
    ctx.clearRect(0, 0, ctx.canvas.width || 1920, ctx.canvas.height || 1080);
    if (d <= 0 || g <= 0 || (globalAlpha <= 0.005 && bursts.length === 0)) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (globalAlpha > 0.005) {
      for (const m of ambient) {
        const spanH = m.zh + 88;
        const yRel = ((m.v * spanH - t * m.vy) % spanH + spanH) % spanH;
        const x = m.zx + m.u * m.zw + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp;
        const y = m.zy - 34 + yRel;
        const edgeFade = Math.sin(clamp01(yRel / spanH) * Math.PI);
        const twinkle = 0.56 + 0.44 * Math.sin(t * 3.2 + m.phase);
        drawOpticalMote(ctx, x, y, m.r, m.isAlt ? goldRgb : rgb, m.a * edgeFade * twinkle * globalAlpha);
      }

      for (const e of edgeBleed) {
        const p = ((t + e.phase) % e.life) / e.life;
        const dist = easeDamped(p) * e.drift;
        let x = e.zx + e.pos * e.zw;
        let y = e.zy;
        if (e.side === 0) { x = e.zx + e.pos * e.zw; y = e.zy - dist; }
        else if (e.side === 1) { x = e.zx + e.zw + dist; y = e.zy + e.pos * e.zh; }
        else if (e.side === 2) { x = e.zx + e.pos * e.zw; y = e.zy + e.zh + dist; }
        else { x = e.zx - dist; y = e.zy + e.pos * e.zh; }
        const fade = Math.sin(p * Math.PI) * (1 - p * 0.40);
        drawOpticalMote(ctx, x, y, e.r * (1 - p * 0.32), rgb, e.a * fade * globalAlpha);
      }
    }

    const burstLimit = Math.max(6, Math.min(burstTemplates.length, Math.round(11 * d)));
    for (const b of bursts) {
      const dt = t - b.at;
      if (dt < 0 || dt > 0.62) continue;
      const bRgb = b.rgb || rgb;
      const bMul = b.mul ?? 1;
      const spreadX = b.spreadX ?? 1.55;
      const spreadY = b.spreadY ?? 0.78;
      const baseAlpha = b.ignoreGlobalAlpha ? 1 : Math.max(globalAlpha, 0.35);
      for (let i = 0; i < burstLimit; i++) {
        const sp = burstTemplates[i];
        if (dt > sp.life) continue;
        const p = dt / sp.life;
        const travel = sp.speed * (1 - Math.exp(-6.8 * dt)) / 6.8;
        const x = b.x + Math.cos(sp.angle + (b.seedOffset || 0)) * travel * spreadX;
        const y = b.y + Math.sin(sp.angle + (b.seedOffset || 0)) * travel * spreadY - dt * 18;
        const alpha = sp.a * bMul * (1 - p) * (1 - p) * Math.min(1, dt / 0.024) * baseAlpha;
        drawOpticalMote(ctx, x, y, sp.r * (1 - p * 0.42), bRgb, alpha);
      }
    }

    ctx.restore();
  };
}
`;

/**
 * Deterministic Three.js WebGL 3D Hologram & GLSL Shader Engine
 * - 100% stateless frame(t) rendering (ZERO requestAnimationFrame, ZERO Math.random)
 * - Pixel-aligned 1920x1080 PerspectiveCamera (z=0 maps 1:1 to screen px)
 * - Dual-pass aware: base pass renders crisp 3D structural cores/wireframes;
 *   glow/combined pass renders HDR THREE.AdditiveBlending volumetric bloom, orbital rings & 3D GPU bokeh dust!
 */
function buildSharedThreeJs(clear = false) {
  return `
async function initThreeHudEngine(canvasEl, { seed, density, glowIntensity, rgb, altRgb, zones, pass }) {
  if (!canvasEl) return null;
  if (pass === 'combined' && typeof getComputedStyle === 'function' && getComputedStyle(canvasEl).display === 'none') {
    return null;
  }
  let THREE = null;
  try {
    THREE = await import('./vendor/three.module.js');
  } catch {
    return null;
  }
  let renderer = null;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: canvasEl,
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }
  if (!renderer || !renderer.getContext()) return null;

  const STAGE_W = Number(canvasEl.width) || 1920;
  const STAGE_H = Number(canvasEl.height) || 1080;
  const HALF_W = STAGE_W * 0.5;
  const HALF_H = STAGE_H * 0.5;

  renderer.setPixelRatio(1);
  renderer.setSize(STAGE_W, STAGE_H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NoToneMapping;

  const FOV_DEG = 40;
  const CAM_Z = HALF_H / Math.tan((FOV_DEG * Math.PI) / 360);
  const camera = new THREE.PerspectiveCamera(FOV_DEG, STAGE_W / STAGE_H, 10, Math.max(4500, Math.ceil(CAM_Z * 2.4)));
  camera.position.set(0, 0, CAM_Z);
  camera.lookAt(0, 0, 0);

  const scene = new THREE.Scene();
  const baseGroup = new THREE.Group();
  const glowGroup = new THREE.Group();
  scene.add(baseGroup);
  scene.add(glowGroup);

  const toWorld = (sx, sy, z = 0) => new THREE.Vector3(sx - HALF_W, HALF_H - sy, z);
  const rgbStrToVec3 = (s, fallback = [0.35, 0.92, 1.0]) => {
    const parts = String(s || '').split(',').map(v => Number(v.trim()));
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return new THREE.Vector3(parts[0] / 255, parts[1] / 255, parts[2] / 255);
    }
    return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
  };

  // Custom GLSL 3D Fresnel Hologram Shader (supports both crisp base & HDR AdditiveBlending glow!)
  function makeHoloFresnelMat({ colorA, colorB, rimColor, opacity = 0.85, additive = false, fresnelPow = 2.0, scanDensity = 0.42 }) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: opacity },
        uColorA: { value: new THREE.Color(colorA) },
        uColorB: { value: new THREE.Color(colorB) },
        uRimColor: { value: new THREE.Color(rimColor) },
        uFresnelPow: { value: fresnelPow },
        uScanDensity: { value: scanDensity },
      },
      vertexShader: \`
        varying vec3 vNormalV;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        void main() {
          vLocalPos = position;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      \`,
      fragmentShader: \`
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        uniform vec3 uRimColor;
        uniform float uFresnelPow;
        uniform float uScanDensity;
        varying vec3 vNormalV;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        void main() {
          float ndv = abs(dot(normalize(vNormalV), normalize(vViewDir)));
          float fresnel = pow(clamp(1.0 - ndv, 0.0, 1.0), uFresnelPow);
          float grad = clamp(vLocalPos.y * 0.032 + 0.52, 0.0, 1.0);
          float scan = 0.86 + 0.14 * sin(vLocalPos.y * uScanDensity - uTime * 8.5);
          vec3 col = mix(uColorB, uColorA, grad) * (0.62 + 0.38 * ndv) + uRimColor * fresnel * 1.45;
          ${clear ? clearSource('水晶心.glsl') : 'float alpha = uOpacity * (0.28 + 0.72 * fresnel) * scan;'}
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      \`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
  }

  // Soft Volumetric Optical Halo Billboard Shader (THREE.AdditiveBlending)
  function makeHaloBillboard(radius, colorHex, intensity = 0.75) {
    const geo = new THREE.PlaneGeometry(radius * 2, radius * 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(colorHex) },
        uAlpha: { value: intensity },
      },
      vertexShader: \`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      \`,
      fragmentShader: \`
        uniform vec3 uColor;
        uniform float uAlpha;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float core = exp(-d * d * 5.2);
          float halo = exp(-d * d * 1.65) * 0.45;
          float mask = smoothstep(1.0, 0.72, d);
          float a = (core + halo) * mask * uAlpha;
          vec3 col = mix(uColor, vec3(0.92, 0.99, 1.0), core * 0.65);
          gl_FragColor = vec4(col * a, a);
        }
      \`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return new THREE.Mesh(geo, mat);
  }

  // Build beveled 3D faceted heart geometry centered cleanly at (0,0,0)
  function createFacetedHeartGeometry(scale = 1.0) {
    const sh = new THREE.Shape();
    sh.moveTo(0, -14 * scale);
    sh.lineTo(-14.5 * scale, 1.2 * scale);
    sh.lineTo(-14.5 * scale, 8.2 * scale);
    sh.lineTo(-8.2 * scale, 13.8 * scale);
    sh.lineTo(-3.2 * scale, 13.8 * scale);
    sh.lineTo(0, 9.2 * scale);
    sh.lineTo(3.2 * scale, 13.8 * scale);
    sh.lineTo(8.2 * scale, 13.8 * scale);
    sh.lineTo(14.5 * scale, 8.2 * scale);
    sh.lineTo(14.5 * scale, 1.2 * scale);
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: 6.0 * scale,
      bevelEnabled: true,
      bevelThickness: 4.0 * scale,
      bevelSize: 3.2 * scale,
      bevelSegments: 2,
      curveSegments: 4,
    });
    geo.center();
    return geo;
  }

  // Smooth sculpted 3D crystal heart geometry (full rounded lobes + faceted glass bevel, zero blocky polygon corners)
  function createSmoothCrystalHeartGeometry(scale = 1.0) {
    const s = scale;
    const sh = new THREE.Shape();
    sh.moveTo(0, -14.2 * s);
    sh.bezierCurveTo(-5.5 * s, -9.8 * s, -15.2 * s, -3.4 * s, -15.2 * s, 4.6 * s);
    sh.bezierCurveTo(-15.2 * s, 11.4 * s, -9.4 * s, 14.8 * s, -4.4 * s, 14.2 * s);
    sh.bezierCurveTo(-1.8 * s, 13.9 * s, -0.4 * s, 11.8 * s, 0, 10.2 * s);
    sh.bezierCurveTo(0.4 * s, 11.8 * s, 1.8 * s, 13.9 * s, 4.4 * s, 14.2 * s);
    sh.bezierCurveTo(9.4 * s, 14.8 * s, 15.2 * s, 11.4 * s, 15.2 * s, 4.6 * s);
    sh.bezierCurveTo(15.2 * s, -3.4 * s, 5.5 * s, -9.8 * s, 0, -14.2 * s);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: 5.4 * s,
      bevelEnabled: true,
      bevelThickness: 4.2 * s,
      bevelSize: 3.2 * s,
      bevelSegments: 4,
      curveSegments: 24,
    });
    geo.center();
    return geo;
  }

  // Deterministic 3D GPU Volumetric Additive Bokeh Dust Field (pure vertex shader driven by uTime!)
  const rng = makeRng(seed || 20261202);
  const gMul = Math.max(0, glowIntensity ?? 1.5);
  const dMul = Math.max(0, density ?? 1.2);
  const dustCount = Math.max(24, Math.round(90 * dMul));
  const dustPos = new Float32Array(dustCount * 3);
  const dustZone = new Float32Array(dustCount * 4);
  const dustMeta = new Float32Array(dustCount * 4);
  const dustCol = new Float32Array(dustCount * 3);
  const cMain = rgbStrToVec3(rgb, [0.58, 0.94, 1.0]);
  const cAlt = rgbStrToVec3(altRgb, [1.0, 0.56, 0.72]);
  const zList = (zones && zones.length) ? zones : [{ x: 0, y: 0, w: STAGE_W, h: STAGE_H }];

  for (let i = 0; i < dustCount; i++) {
    const z = zList[Math.floor(rng() * zList.length)];
    const u = rng();
    const v = rng();
    const depthZ = -180 + rng() * 280;
    dustPos[i * 3 + 0] = z.x + u * z.w - HALF_W;
    dustPos[i * 3 + 1] = HALF_H - (z.y + v * z.h);
    dustPos[i * 3 + 2] = depthZ;
    dustZone[i * 4 + 0] = z.x - HALF_W;
    dustZone[i * 4 + 1] = HALF_H - (z.y + z.h);
    dustZone[i * 4 + 2] = z.w;
    dustZone[i * 4 + 3] = z.h + 90;
    dustMeta[i * 4 + 0] = v;
    dustMeta[i * 4 + 1] = 16 + rng() * 28; // rise speed px/s
    dustMeta[i * 4 + 2] = rng() * Math.PI * 2; // phase
    dustMeta[i * 4 + 3] = 5.5 + rng() * 11.5; // point size
    const useAlt = rng() < 0.24;
    const c = useAlt ? cAlt : cMain;
    dustCol[i * 3 + 0] = c.x;
    dustCol[i * 3 + 1] = c.y;
    dustCol[i * 3 + 2] = c.z;
  }

  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('aZone', new THREE.BufferAttribute(dustZone, 4));
  dustGeo.setAttribute('aMeta', new THREE.BufferAttribute(dustMeta, 4));
  dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dustCol, 3));

  const dustMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uGlow: { value: gMul },
    },
    vertexShader: \`
      attribute vec4 aZone;
      attribute vec4 aMeta;
      attribute vec3 aColor;
      uniform float uTime;
      varying vec3 vColor;
      varying float vFade;
      void main() {
        float spanH = max(40.0, aZone.w);
        float yRel = mod(aMeta.x * spanH + uTime * aMeta.y, spanH);
        float sway = sin(uTime * 1.15 + aMeta.z) * 10.5;
        vec3 p = vec3(position.x + sway, aZone.y - 30.0 + yRel, position.z);
        float edge = sin(clamp(yRel / spanH, 0.0, 1.0) * 3.14159265);
        float twinkle = 0.56 + 0.44 * sin(uTime * 3.4 + aMeta.z);
        vFade = edge * twinkle;
        vColor = aColor;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aMeta.w * (1480.0 / max(200.0, -mv.z)), 2.0, 26.0);
      }
    \`,
    fragmentShader: \`
      uniform float uAlpha;
      uniform float uGlow;
      varying vec3 vColor;
      varying float vFade;
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;
        float core = exp(-d * d * 8.5);
        float bokeh = exp(-d * d * 2.4) * 0.46;
        float crossGlint = exp(-abs(uv.x) * 18.0) * exp(-abs(uv.y) * 5.0) * 0.35
                         + exp(-abs(uv.y) * 18.0) * exp(-abs(uv.x) * 5.0) * 0.35;
        float a = clamp((core + bokeh + crossGlint) * vFade * uAlpha * min(1.35, 0.55 * uGlow), 0.0, 1.0);
        vec3 col = mix(vColor, vec3(0.95, 0.99, 1.0), clamp(core * 0.85, 0.0, 1.0));
        gl_FragColor = vec4(col * a, a);
      }
    \`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  glowGroup.add(dustPoints);

  // Deterministic 3D Burst Pool (up to 160 additive 3D shards driven purely by t)
  const MAX_BURST_PTS = 160;
  const bPos = new Float32Array(MAX_BURST_PTS * 3);
  const bCol = new Float32Array(MAX_BURST_PTS * 3);
  const bSize = new Float32Array(MAX_BURST_PTS);
  const bAlpha = new Float32Array(MAX_BURST_PTS);
  const bGeo = new THREE.BufferGeometry();
  bGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  bGeo.setAttribute('aColor', new THREE.BufferAttribute(bCol, 3));
  bGeo.setAttribute('aSize', new THREE.BufferAttribute(bSize, 1));
  bGeo.setAttribute('aAlpha', new THREE.BufferAttribute(bAlpha, 1));
  const bMat = new THREE.ShaderMaterial({
    vertexShader: \`
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * (1480.0 / max(200.0, -mv.z)), 1.0, 30.0);
      }
    \`,
    fragmentShader: \`
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        if (vAlpha <= 0.004) discard;
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;
        float core = exp(-d * d * 7.2);
        float halo = exp(-d * d * 2.1) * 0.48;
        float a = clamp((core + halo) * vAlpha, 0.0, 1.0);
        vec3 col = mix(vColor, vec3(1.0), core * 0.72);
        gl_FragColor = vec4(col * a, a);
      }
    \`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const burstPoints = new THREE.Points(bGeo, bMat);
  glowGroup.add(burstPoints);

  const burstDirs = Array.from({ length: 24 }, () => {
    const theta = rng() * Math.PI * 2;
    const phi = (rng() - 0.5) * 1.1;
    return {
      dx: Math.cos(theta) * Math.cos(phi),
      dy: Math.sin(theta) * Math.cos(phi),
      dz: Math.sin(phi) * 0.85,
      speed: 75 + rng() * 145,
      size: 7.5 + rng() * 10.5,
      life: 0.34 + rng() * 0.24,
    };
  });

  function updateBursts(t, globalAlpha, bursts = []) {
    let idx = 0;
    for (const b of bursts) {
      const dt = t - b.at;
      if (dt < 0 || dt > 0.62) continue;
      const col = rgbStrToVec3(b.rgb, [cMain.x, cMain.y, cMain.z]);
      const mul = (b.mul ?? 1.0) * Math.min(1.4, 0.75 * gMul);
      const sx = b.spreadX ?? 1.5;
      const sy = b.spreadY ?? 0.9;
      const baseA = b.ignoreGlobalAlpha ? 1 : Math.max(globalAlpha, 0.35);
      const count = Math.min(20, burstDirs.length);
      for (let i = 0; i < count && idx < MAX_BURST_PTS; i++) {
        const sp = burstDirs[i];
        if (dt > sp.life) continue;
        const p = dt / sp.life;
        const travel = sp.speed * (1 - Math.exp(-6.5 * dt)) / 6.5;
        const rot = b.seedOffset || 0;
        const rx = sp.dx * Math.cos(rot) - sp.dy * Math.sin(rot);
        const ry = sp.dx * Math.sin(rot) + sp.dy * Math.cos(rot);
        bPos[idx * 3 + 0] = (b.x - HALF_W) + rx * travel * sx;
        bPos[idx * 3 + 1] = (HALF_H - b.y) + ry * travel * sy + dt * 22;
        bPos[idx * 3 + 2] = 28 + sp.dz * travel * 1.1;
        bCol[idx * 3 + 0] = col.x;
        bCol[idx * 3 + 1] = col.y;
        bCol[idx * 3 + 2] = col.z;
        bSize[idx] = sp.size * (1 - p * 0.45);
        bAlpha[idx] = Math.min(1, mul * (1 - p) * (1 - p) * Math.min(1, dt / 0.022) * baseA);
        idx++;
      }
    }
    for (let i = idx; i < MAX_BURST_PTS; i++) {
      bAlpha[i] = 0;
    }
    bGeo.attributes.position.needsUpdate = true;
    bGeo.attributes.aColor.needsUpdate = true;
    bGeo.attributes.aSize.needsUpdate = true;
    bGeo.attributes.aAlpha.needsUpdate = true;
  }

  function renderFrame(t, globalAlpha, bursts = []) {
    baseGroup.visible = (pass !== 'glow');
    glowGroup.visible = (pass !== 'base');
    dustMat.uniforms.uTime.value = t;
    dustMat.uniforms.uAlpha.value = Math.max(0, globalAlpha);
    if (pass !== 'base') {
      updateBursts(t, globalAlpha, bursts);
    }
    renderer.render(scene, camera);
  }

  document.documentElement.classList.add('three-active');
  return {
    THREE,
    scene,
    camera,
    renderer,
    baseGroup,
    glowGroup,
    toWorld,
    makeHoloFresnelMat,
    makeHaloBillboard,
    createFacetedHeartGeometry,
    createSmoothCrystalHeartGeometry,
    renderFrame,
  };
}
`;
}
const SHARED_THREE_JS = buildSharedThreeJs();

// 在出页时把固定样式与动效内联，离线工程仍只需原有的字体和 Three.js。
const CLEAR_TUNING = { backdropBlurPx: 6.5, noiseOpacity: 0.012, scanlineOpacity: 0.007 };
function clearSource(name) {
  return fs.readFileSync(new URL('./清透公播/' + name, import.meta.url), 'utf8');
}

function clearHud(cfg, W, H, live) {
  if (!isClearGlassStyle(cfg.hudStyle) || W !== 1920 || H !== 1080) return null;
  const pulses = Array.isArray(cfg.hudPulses)
    ? cfg.hudPulses.filter(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) && p[1] > 0 && p[2] > 0)
    : [];
  return {
    meta: CLEAR_GLASS_MARKER + '\n',
    css: clearSource('釉层.css'),
    runtime: ['节奏.js', '反射.js', '细节.js', '光效.js'].map(clearSource).join('\n'),
    data: {
      hudPulses: pulses,
      ...(live && Array.isArray(cfg.hudVoices) ? { hudVoices: cfg.hudVoices.filter(Boolean) } : {}),
    },
  };
}

function safeJson(obj) {
  return JSON.stringify(obj, null, 2)
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--');
}

/**
 * 1080p deterministic public livestream HUD (v6: refined transparent cyan glass + 3D crystal globe/heart + legacy corner brackets).
 */
export function renderLiveHudPage(cfg) {
  const { W, H, isVertical } = resolveHudViewport(cfg);
  const clear = clearHud(cfg, W, H, true);
  const spacious = clear && cfg.danmakuLayout === 'spacious';
  const danmakuLeft = isVertical ? 36 : 50;
  const danmakuBottom = Number.isFinite(Number(cfg.danmakuBottom))
    ? Math.max(40, Math.round(Number(cfg.danmakuBottom)))
    : (isVertical ? 380 : 168);
  const danmakuHeight = Number.isFinite(Number(cfg.danmakuHeight))
    ? Math.max(140, Math.round(Number(cfg.danmakuHeight)))
    : (spacious ? 296 : 220);
  const hasDanmakuWidth = cfg.danmakuWidth != null && cfg.danmakuWidth !== '' && typeof cfg.danmakuWidth !== 'boolean' && Number.isFinite(Number(cfg.danmakuWidth));
  const danmakuDockW = hasDanmakuWidth
    ? Math.max(520, Math.min(W - danmakuLeft * 2, Math.round(Number(cfg.danmakuWidth))))
    : (isVertical ? Math.max(520, W - 216) : 980);
  const danmakuViewportW = hasDanmakuWidth
    ? Math.min(W - danmakuLeft * 2, danmakuDockW + 80)
    : (isVertical ? Math.max(520, W - 196) : 1060);
  const danmakuBubbleMaxW = hasDanmakuWidth
    ? Math.min(W - danmakuLeft * 2 - 20, danmakuViewportW - 20)
    : (isVertical ? Math.max(500, W - 216) : 1040);
  const danmakuViewportH = Math.max(112, danmakuHeight - (spacious ? 40 : 28));
  const danmakuRowStep = isVertical ? 60 : (spacious ? 68 : 56);
  const liveBaseTuning = {
    glowIntensity: 1.15,
    backdropBlurPx: 9,
    plateBgAlpha: 0.34,
    edgeHairlineAlpha: 0.90,
    perspectivePx: 1400,
    tiltYDeg: 1.8,
    tiltXDeg: 0,
    danmakuTiltYDeg: 0,
    floatAmpPx: 0,
    chromaOffsetPx: 0,
    rimSweepPeriodSec: 3.6,
    rimSweepIntensity: 0,
    particleDensity: 0.55,
    collapseDurationSec: 0.34,
  };
  const tuning = resolveHudTuning({ ...liveBaseTuning, ...(clear && CLEAR_TUNING), ...(cfg.tuning || {}) });
  const theme = resolveHudTheme(cfg.theme, 'glacial');
  const showLikes = cfg.showLikes !== undefined ? Boolean(cfg.showLikes) : tuning.showLikesDefault;
  const player = cfg.player ?? cfg.playerName ?? '主角';
  const defaultChannel = cfg.channel ?? cfg.channelName ?? `公播直播 · ${player}频道`;
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    channel: defaultChannel,
    nation: cfg.nation ?? '',
    danmakuCaption: cfg.danmakuCaption ?? '实时弹幕',
    nationStyles: Array.isArray(cfg.nationStyles) ? cfg.nationStyles : null,
    player,
    tempText: cfg.tempText ?? '',
    baseLikesWan: Number(cfg.baseLikesWan ?? 842.6),
    showLikes,
    soloDimWindows: Array.isArray(cfg.soloDimWindows) ? cfg.soloDimWindows : [],
    windows: Array.isArray(cfg.windows) ? cfg.windows : [],
    tuning,
    theme,
    ...clear?.data,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${clear?.meta ?? ''}<link rel="modulepreload" href="vendor/three.module.js">
<style>${buildThemeCssVars(theme, tuning)}${buildSharedStyleHead(W, H)}
html, body {
  font-family: "VerifiedNotoSC", "Noto Sans SC", "Meiryo", "Yu Gothic UI", "Segoe UI", sans-serif;
}
/* live_hud combined preview: disable useless iframe backdrop-filter & mix-blend-mode:screen to prevent D3D11 DirectComposition MPO flicker over hardware <video> (1080p frosted glass & bloom are composited by FFmpeg dual-pass) */
html[data-pass="combined"] .plate-bg,
html[data-pass="combined"] .bubble-bg {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="combined"] .glow-only,
html[data-pass="combined"] #fxGlowCanvas {
  mix-blend-mode: normal !important;
}
#liveLayer {
  position: fixed;
  left: 0;
  top: 0;
  width: ${W}px;
  height: ${H}px;
  opacity: 0;
  pointer-events: none;
}
#liveLayer > #threeFxCanvas,
#liveLayer > #fxGlowCanvas {
  position: absolute;
  left: 0;
  top: 0;
}
.hud-svg {
  position: absolute;
  left: 0;
  top: 0;
  width: ${W}px;
  height: ${H}px;
  z-index: 6;
  pointer-events: none;
}
.corner-group {
  transform-box: fill-box;
  transform-origin: center;
}
.dock-stage {
  position: absolute;
  z-index: 10;
}
.live-dock { top: ${isVertical ? 156 : 32}px; left: ${isVertical ? 36 : 50}px; }
.telemetry-dock { top: ${isVertical ? 236 : 32}px; right: ${isVertical ? 36 : 50}px; }
.danmaku-dock { left: ${danmakuLeft}px; bottom: ${danmakuBottom}px; width: ${danmakuDockW}px; height: ${danmakuHeight}px; display: flex; flex-direction: column; justify-content: flex-end; }
.likes-dock {
  position: absolute;
  right: ${isVertical ? 148 : 50}px;
  bottom: ${isVertical ? 380 : 42}px;
  width: 156px;
  height: 344px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  pointer-events: none;
  z-index: 11;
}

/* Transparent sapphire-cyan holographic projection plates (never muddy dark blocks) */
.holo-plate {
  position: relative;
  height: 68px;
  display: inline-flex;
  align-items: center;
  will-change: transform;
}
.live-plate { gap: 15px; padding: 0 26px 0 20px; transform-origin: left center; }
.telemetry-plate { gap: 13px; padding: 0 22px 0 18px; transform-origin: right center; }
.holo-plate .plate-bg {
  clip-path: polygon(11px 0, calc(100% - 11px) 0, 100% 11px, 100% calc(100% - 11px), calc(100% - 11px) 100%, 11px 100%, 0 calc(100% - 11px), 0 11px);
  background:
    linear-gradient(118deg, transparent 10%, rgba(196, 248, 255, 0.11) 25%, rgba(216, 252, 255, 0.03) 40%, transparent 54%),
    linear-gradient(135deg, rgba(8, 36, 68, ${Number(tuning.plateBgAlpha).toFixed(2)}) 0%, rgba(4, 18, 36, ${(tuning.plateBgAlpha * 0.76).toFixed(2)}) 60%, rgba(2, 12, 26, ${(tuning.plateBgAlpha * 0.58).toFixed(2)}) 100%);
  box-shadow: inset 0 1px 0 rgba(190, 248, 255, 0.20), inset 0 -1px 0 rgba(0, 14, 28, 0.30);
}
.holo-plate .plate-frame-svg {
  inset: -12px;
  width: calc(100% + 24px);
  height: calc(100% + 24px);
}

/* Top-Left: Crisp Ruby-Crimson Broadcast LED + Single Vector Pulse Ring (strict dual-pass separation) */
.live-signal { display: inline-flex; align-items: center; gap: 10px; }
.cyan-orb-wrap { position: relative; width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.cyan-orb-core {
  position: relative;
  z-index: 2;
  width: 10px; height: 10px; border-radius: 50%;
  background: radial-gradient(circle at 35% 32%, #ff9aa8 0%, #ff2644 38%, #d90b2c 82%, #9e0620 100%);
  box-shadow: inset 0 0 0 0.75px rgba(255, 198, 208, 0.55);
}
.cyan-orb-glow {
  position: absolute; width: 22px; height: 22px; border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 36, 68, 0.76) 0%, rgba(255, 22, 54, 0.24) 44%, transparent 72%);
  pointer-events: none;
}
.live-ring-svg {
  position: absolute; width: 30px; height: 30px; left: 50%; top: 50%;
  transform: translate(-50%, -50%); pointer-events: none; overflow: visible; z-index: 1;
}
.live-word {
  color: #f4fbff;
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0.15em;
  text-shadow:
    0 0 8px rgba(78, 224, 255, 0.26),
    0 2px 5px rgba(0, 0, 0, 0.92);
}
.live-word-glow {
  position: absolute; left: 0; top: 0; color: rgba(140, 236, 255, 0.24);
  font-size: 20px; font-weight: 900; letter-spacing: 0.15em;
  filter: blur(3.5px); pointer-events: none;
}
.tick-sep {
  width: 1px;
  height: 26px;
  background: linear-gradient(to bottom, transparent, rgba(56, 206, 255, 0.72), transparent);
}
.nation-badge {
  color: #66deff;
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.90);
}
.player-name {
  color: #f6fcff;
  font-size: 31px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-shadow: 0 0 12px rgba(88, 216, 255, 0.24), 0 2px 7px rgba(0, 0, 0, 0.94);
}
.viewer-wrap { display: inline-flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
.viewer-num {
  display: inline-block;
  text-align: right;
  white-space: nowrap;
  color: #d4f2ff;
  font-size: 22px;
  font-weight: 800;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.90);
}
.viewer-unit {
  color: rgba(182, 232, 255, 0.84);
  font-size: 16px;
  font-weight: 700;
}
.eq-bars {
  display: inline-flex; align-items: flex-end; gap: 3px; height: 19px; margin-left: 2px; align-self: center;
}
.eq-bars span {
  width: 3px; height: 18px; border-radius: 1px;
  transform-origin: center bottom;
  will-change: transform;
  background: linear-gradient(to top, #149cf0, #88ecff);
  box-shadow: 0 0 6px rgba(42, 194, 255, 0.74);
}

/* Top-Right: A01 Star-Orbit Globe + Signal Bars + Channel + Temp */
.globe-slot {
  position: relative; width: 44px; height: 42px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.link-dot-wrap { position: relative; width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; }
.link-dot {
  width: 6.5px; height: 6.5px; border-radius: 50%;
  background: radial-gradient(circle at 35% 32%, #d8fff2 0%, #3df2be 52%, #18b88c 100%);
  box-shadow: none;
}
.link-dot-glow {
  position: absolute; width: 16px; height: 16px; border-radius: 50%;
  background: radial-gradient(circle, rgba(61, 242, 190, 0.56) 0%, rgba(61, 242, 190, 0.16) 48%, transparent 74%);
}
.sig-bars { display: inline-flex; align-items: flex-end; gap: 3px; height: 17px; }
.sig-bars i { display: block; width: 3px; border-radius: 1px; box-shadow: 0 0 6px rgba(42, 194, 255, 0.72); }
.channel-name {
  color: #eef9ff;
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92);
}
.temp-txt {
  display: inline-block;
  text-align: right;
  white-space: nowrap;
  color: #c2f2ff;
  font-size: 21px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.90);
}

/* Bottom-Left: Minimal Caption + Ultra-Transparent Rounded Fading Danmaku */
.danmaku-caption {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 0 3px; margin-bottom: 6px;
  color: rgba(110, 218, 255, 0.94); font-size: 16px; font-weight: 800; letter-spacing: 0.12em;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.94);
}
.dc-tick { width: 11px; height: 3px; background: #2bc2ff; box-shadow: 0 0 9px #18a8ff; }
.danmaku-viewport {
  position: relative; width: ${danmakuViewportW}px; height: ${danmakuViewportH}px; overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.16) 10%, rgba(0, 0, 0, 0.72) 26%, rgba(0, 0, 0, 0.96) 42%, #000 54%);
  mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.16) 10%, rgba(0, 0, 0, 0.72) 26%, rgba(0, 0, 0, 0.96) 42%, #000 54%);
}
.bubble {
  position: absolute; left: 0; bottom: 0; max-width: ${danmakuBubbleMaxW}px; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 9px; padding: 6.5px 44px 6.5px 15px;
  border-radius: 13px; overflow: hidden; opacity: 0; transform-origin: left bottom;
}
.bubble > :not(.bubble-bg):not(.b-border):not(.b-sweep-clip):not(.b-glow-rim) { position: relative; z-index: 2; }
.bubble-bg {
  position: absolute; inset: 0; pointer-events: none; z-index: 0;
  border-radius: 14px;
  background: linear-gradient(90deg, rgba(4, 20, 38, 0.24) 0%, rgba(4, 20, 38, 0.10) 58%, transparent 94%);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
.b-border {
  position: absolute; inset: 0; border-radius: 14px; pointer-events: none; z-index: 1;
  border: 1.4px solid rgba(114, 228, 255, 0.60);
  border-left: 2.5px solid rgba(114, 232, 255, 0.82);
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.84) 0%, rgba(0, 0, 0, 0.72) 26%, rgba(0, 0, 0, 0.34) 62%, transparent 96%);
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.84) 0%, rgba(0, 0, 0, 0.72) 26%, rgba(0, 0, 0, 0.34) 62%, transparent 96%);
}
.b-glow-rim {
  position: absolute; left: -2px; top: 4px; bottom: 4px; width: 7px; border-radius: 4px;
  background: rgba(114, 232, 255, 0.78); filter: blur(4.5px); pointer-events: none;
}
.b-sweep-clip {
  position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 3; border-radius: 14px;
}
.b-sweep {
  position: absolute; left: 0; top: -15%; bottom: -15%; width: 96px;
  background: linear-gradient(105deg, transparent 0%, rgba(255, 226, 138, 0.30) 50%, transparent 100%);
  transform: translate3d(-96px, 0, 0) skewX(-16deg); opacity: 0;
  will-change: transform, opacity;
}
.b-lvl {
  flex-shrink: 0; font-size: 16px; font-weight: 900; font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em; color: #7ae4ff;
  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.96), 0 0 10px rgba(0, 0, 0, 0.78);
}
.lvl-low { color: #b4e2fa; }
.lvl-mid { color: #40d0ff; }
.lvl-high { color: #7ae4ff; }
.b-nation {
  flex-shrink: 0; font-size: 17px; font-weight: 800;
  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.96), 0 0 10px rgba(0, 0, 0, 0.78);
}
.nation-cn .b-nation { color: #40d4ff; }
.nation-us .b-nation { color: #84b6ff; }
.nation-jp .b-nation { color: #cca8ff; }
.nation-ru .b-nation { color: #54ecbe; }
.nation-kr .b-nation { color: #a8c6ff; }
.nation-sys .b-nation { color: #ffd978; }
.b-user {
  flex-shrink: 0; color: #96e4ff; font-size: 19px; font-weight: 800;
  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.96), 0 0 10px rgba(0, 0, 0, 0.78);
}
.b-msg {
  color: #ffffff; font-size: 23px; font-weight: 700;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.98), 0 0 12px rgba(0, 10, 22, 0.85);
}
.b-sub {
  margin-left: 4px; font-size: 18px; font-weight: 700; color: rgba(164, 232, 255, 0.92);
  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.96);
}
.bubble.voice-vip { padding: 7.5px 44px 7.5px 15px; }
.bubble.voice-vip .bubble-bg {
  background: linear-gradient(90deg, rgba(38, 24, 6, 0.22) 0%, rgba(20, 14, 4, 0.08) 62%, transparent 96%);
}
.bubble.voice-vip .b-border {
  border: 1.6px solid rgba(250, 204, 86, 0.74);
  border-left: 3px solid rgba(255, 212, 92, 0.90);
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.88) 0%, rgba(0, 0, 0, 0.78) 30%, rgba(0, 0, 0, 0.38) 66%, transparent 96%);
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.88) 0%, rgba(0, 0, 0, 0.78) 30%, rgba(0, 0, 0, 0.38) 66%, transparent 96%);
}
.bubble.voice-vip .b-glow-rim { background: rgba(255, 220, 118, 0.92); filter: blur(5.5px); }
.bubble.voice-vip .b-lvl {
  padding: 2px 9px;
  background: linear-gradient(90deg, #f5b82e, #ffdf73);
  border-radius: 5px; color: #241400; font-weight: 900; text-shadow: none;
}
.bubble.voice-vip .b-nation { color: #ffde82; }
.bubble.voice-vip .b-user { color: #ffd466; font-size: 20px; font-weight: 900; }
.bubble.voice-vip .b-msg {
  color: #fffdf5; font-size: 24px; font-weight: 800;
  text-shadow: 0 2px 7px rgba(0, 0, 0, 0.98), 0 0 12px rgba(24, 14, 0, 0.70);
}
.post-speaker { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 22px; flex-shrink: 0; }

/* Bottom-Right: Rounded Rose-Cyan Glass Box + Three.js 3D Crystal Heart + 4-Tint Sci-Fi Floating Gems */
.likes-stream { position: relative; width: 156px; height: 215px; }
.float-react { position: absolute; left: 50%; bottom: 0; pointer-events: none; opacity: 0; }
.like-node-wrap {
  position: relative; width: 74px; height: 74px;
  display: flex; align-items: center; justify-content: center;
  transform-origin: center center;
}
.like-ripple {
  position: absolute; inset: 0; border-radius: 21px;
  border: 1.4px solid rgba(255, 138, 174, 0.56); filter: blur(1.2px); opacity: 0;
}
.like-holo-box {
  position: relative; width: 74px; height: 74px;
  display: flex; align-items: center; justify-content: center;
}
.like-holo-box .plate-bg {
  border-radius: 21px;
  background: linear-gradient(145deg, rgba(48, 18, 34, 0.28) 0%, rgba(10, 32, 58, 0.28) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 224, 236, 0.22);
}
.like-box-svg {
  position: absolute; inset: 0; width: 74px; height: 74px; pointer-events: none; z-index: 3;
}
.likes-count-tag {
  position: relative; padding: 3px 15px;
  border: 1.2px solid rgba(255, 168, 192, 0.54);
  border-radius: 999px;
  color: #f4f9ff; font-size: 18px; font-weight: 800; font-variant-numeric: tabular-nums;
  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.94);
}
.likes-count-tag .plate-bg {
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(36, 16, 28, 0.34), rgba(6, 22, 42, 0.34));
  box-shadow: none;
}
${clear?.css ?? ''}${spacious ? clearSource('宽松弹幕.css') : ''}</style>
</head>
<body>
<div id="liveLayer">
  <!-- Legacy 4-Corner Glowing Cyan L-Brackets (adaptive viewport coordinates) -->
  <svg class="hud-svg" viewBox="0 0 ${W} ${H}" fill="none">
    <defs>
      <filter id="glowBlue" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.6"/></filter>
    </defs>
    <g id="cornerTL" class="corner-group">
      <g class="glow-only">
        <path d="M 21 82 L 21 30 L 33 18 L 93 18" stroke="rgba(34,190,255,0.68)" stroke-width="4.2" filter="url(#glowBlue)"/>
        <circle cx="21" cy="88" r="3.8" fill="rgba(106,232,255,0.72)" filter="url(#glowBlue)"/>
      </g>
      <g class="base-only">
        <path d="M 21 82 L 21 30 L 33 18 L 93 18" stroke="#22beff" stroke-width="3.0"/>
        <path d="M 30 67 L 30 34.5 L 39 25.5 L 75 25.5" stroke="rgba(86,216,255,0.62)" stroke-width="1.2"/>
        <circle cx="21" cy="88" r="2.8" fill="#6ae8ff"/>
        <line x1="48" y1="18" x2="48" y2="14" stroke="rgba(140,234,255,0.65)" stroke-width="1.2"/>
        <line x1="58" y1="18" x2="58" y2="14" stroke="rgba(140,234,255,0.45)" stroke-width="1.2"/>
        <line x1="68" y1="18" x2="68" y2="14" stroke="rgba(140,234,255,0.65)" stroke-width="1.2"/>
      </g>
    </g>
    <g id="cornerTR" class="corner-group">
      <g class="glow-only">
        <path d="M ${W - 21} 82 L ${W - 21} 30 L ${W - 33} 18 L ${W - 93} 18" stroke="rgba(34,190,255,0.68)" stroke-width="4.2" filter="url(#glowBlue)"/>
        <circle cx="${W - 21}" cy="88" r="3.8" fill="rgba(106,232,255,0.72)" filter="url(#glowBlue)"/>
      </g>
      <g class="base-only">
        <path d="M ${W - 21} 82 L ${W - 21} 30 L ${W - 33} 18 L ${W - 93} 18" stroke="#22beff" stroke-width="3.0"/>
        <path d="M ${W - 30} 67 L ${W - 30} 34.5 L ${W - 39} 25.5 L ${W - 75} 25.5" stroke="rgba(86,216,255,0.62)" stroke-width="1.2"/>
        <circle cx="${W - 21}" cy="88" r="2.8" fill="#6ae8ff"/>
        <line x1="${W - 48}" y1="18" x2="${W - 48}" y2="14" stroke="rgba(140,234,255,0.65)" stroke-width="1.2"/>
        <line x1="${W - 58}" y1="18" x2="${W - 58}" y2="14" stroke="rgba(140,234,255,0.45)" stroke-width="1.2"/>
        <line x1="${W - 68}" y1="18" x2="${W - 68}" y2="14" stroke="rgba(140,234,255,0.65)" stroke-width="1.2"/>
      </g>
    </g>
    <g id="cornerBL" class="corner-group">
      <g class="glow-only">
        <path d="M 21 ${H - 82} L 21 ${H - 30} L 33 ${H - 18} L 93 ${H - 18}" stroke="rgba(34,190,255,0.68)" stroke-width="4.2" filter="url(#glowBlue)"/>
        <circle cx="21" cy="${H - 88}" r="3.8" fill="rgba(106,232,255,0.72)" filter="url(#glowBlue)"/>
      </g>
      <g class="base-only">
        <path d="M 21 ${H - 82} L 21 ${H - 30} L 33 ${H - 18} L 93 ${H - 18}" stroke="#22beff" stroke-width="3.0"/>
        <path d="M 30 ${H - 67} L 30 ${H - 34.5} L 39 ${H - 25.5} L 75 ${H - 25.5}" stroke="rgba(86,216,255,0.62)" stroke-width="1.2"/>
        <circle cx="21" cy="${H - 88}" r="2.8" fill="#6ae8ff"/>
      </g>
    </g>
    <g id="cornerBR" class="corner-group">
      <g class="glow-only">
        <path d="M ${W - 21} ${H - 82} L ${W - 21} ${H - 30} L ${W - 33} ${H - 18} L ${W - 93} ${H - 18}" stroke="rgba(34,190,255,0.68)" stroke-width="4.2" filter="url(#glowBlue)"/>
        <circle cx="${W - 21}" cy="${H - 88}" r="3.8" fill="rgba(106,232,255,0.72)" filter="url(#glowBlue)"/>
      </g>
      <g class="base-only">
        <path d="M ${W - 21} ${H - 82} L ${W - 21} ${H - 30} L ${W - 33} ${H - 18} L ${W - 93} ${H - 18}" stroke="#22beff" stroke-width="3.0"/>
        <path d="M ${W - 30} ${H - 67} L ${W - 30} ${H - 34.5} L ${W - 39} ${H - 25.5} L ${W - 75} ${H - 25.5}" stroke="rgba(86,216,255,0.62)" stroke-width="1.2"/>
        <circle cx="${W - 21}" cy="${H - 88}" r="2.8" fill="#6ae8ff"/>
      </g>
    </g>
  </svg>

  <div class="dock-stage live-dock">
    <div id="livePlate" class="holo-plate holo-plate-surface live-plate">
      <div class="plate-bg abs-layer base-only"></div>
      <svg id="liveFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
      <div id="liveCollapseLine" class="collapse-line abs-layer glow-only"></div>
      <span id="liveIndicator" class="live-signal">
        <span class="cyan-orb-wrap">
          <span id="liveOrbGlow" class="cyan-orb-glow glow-only"></span>
          <svg class="live-ring-svg base-only" viewBox="0 0 30 30" fill="none">
            <circle id="livePulseRing" cx="15" cy="15" r="5.6" stroke="#ff3d5c" stroke-width="1.35" stroke-opacity="0"/>
          </svg>
          <span class="cyan-orb-core base-only"></span>
        </span>
        <span style="position:relative;display:inline-flex;align-items:center;">
          <span class="live-word base-text-hide">LIVE</span>
          <span class="live-word-glow glow-only">LIVE</span>
        </span>
      </span>
      <span class="tick-sep base-box-hide"></span>
      <span id="liveContent" style="display:inline-flex;align-items:center;gap:15px;">
        <span id="nationBadge" class="nation-badge base-text-hide"></span>
        <span id="playerName" class="player-name base-text-hide"></span>
        <span class="tick-sep base-box-hide"></span>
        <span class="viewer-wrap num-tabular">
          <svg class="base-box-hide" width="19" height="13" viewBox="0 0 22 14" fill="none">
            <path d="M1.5 7C4 2.8 7.6 1 11 1C14.4 1 18 2.8 20.5 7C18 11.2 14.4 13 11 13C7.6 13 4 11.2 1.5 7Z" stroke="#7ce4ff" stroke-width="1.5"/>
            <circle cx="11" cy="7" r="2.6" fill="#d8f9ff"/>
          </svg>
          <span id="viewerVal" class="viewer-num base-text-hide">1.28亿</span>
          <span class="viewer-unit base-text-hide">在线</span>
          <span class="eq-bars base-box-hide"><span id="eq1"></span><span id="eq2"></span><span id="eq3"></span><span id="eq4"></span></span>
        </span>
      </span>
    </div>
  </div>

  <div class="dock-stage telemetry-dock">
    <div id="telPlate" class="holo-plate holo-plate-surface telemetry-plate">
      <div class="plate-bg abs-layer base-only"></div>
      <svg id="telFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
      <div id="telCollapseLine" class="collapse-line abs-layer glow-only"></div>
      <span id="telIndicator" style="display:inline-flex;align-items:center;gap:11px;">
        <span id="globeSlot" class="globe-slot">
          <svg class="base-box-hide fallback-2d-icon" width="42" height="42" viewBox="0 0 42 42" fill="none">
            <circle cx="21" cy="21" r="12.5" fill="rgba(12,48,96,0.72)" stroke="#76e4ff" stroke-width="1.4"/>
            <ellipse cx="21" cy="21" rx="6" ry="12.5" stroke="rgba(168,244,255,0.72)" stroke-width="1.05"/>
            <line x1="8.5" y1="21" x2="33.5" y2="21" stroke="rgba(168,244,255,0.72)" stroke-width="1.05"/>
            <ellipse cx="21" cy="21" rx="18" ry="6" transform="rotate(-24 21 21)" stroke="#d8f9ff" stroke-width="1.3"/>
            <circle cx="34" cy="14.5" r="2.0" fill="#ffffff"/>
          </svg>
        </span>
        <span class="link-dot-wrap">
          <span class="link-dot-glow glow-only"></span>
          <span id="linkDot" class="link-dot base-only"></span>
        </span>
        <span id="sigBars" class="sig-bars base-box-hide">
          <i style="height:5px;background:#3df2be"></i>
          <i style="height:9px;background:#46e8d4"></i>
          <i style="height:13px;background:#52d8f8"></i>
          <i style="height:17px;background:#8eeaff"></i>
        </span>
      </span>
      <span id="telContent" style="display:inline-flex;align-items:center;gap:14px;">
        <span id="channelName" class="channel-name base-text-hide"></span>
        <span class="tick-sep base-box-hide" id="tempSep"></span>
        <span id="tempTxt" class="temp-txt num-tabular base-text-hide"></span>
      </span>
    </div>
  </div>

  <div class="dock-stage danmaku-dock">
    <div id="danmakuStage" style="transform-origin:left bottom;">
      <div class="danmaku-caption base-box-hide">
        <span class="dc-tick"></span><span>${escapeHtml(data.danmakuCaption)}</span>
      </div>
      <div id="danmakuViewport" class="danmaku-viewport"></div>
    </div>
  </div>

  <div id="likesDock" class="likes-dock" style="${showLikes ? '' : 'display:none;'}">
    <div id="likesStream" class="likes-stream"></div>
    <div class="like-node-wrap">
      <div id="likeRipple" class="like-ripple glow-only"></div>
      <div id="likeHoloBox" class="like-holo-box holo-plate-surface">
        <div class="plate-bg abs-layer base-only"></div>
        <svg class="like-box-svg abs-layer" viewBox="0 0 74 74" fill="none">
          <defs>
            <linearGradient id="likeRimGrad" x1="0" y1="0" x2="74" y2="74" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ff9ab4" stop-opacity="0.90"/>
              <stop offset="52%" stop-color="#ffa8be" stop-opacity="0.48"/>
              <stop offset="100%" stop-color="#58dcff" stop-opacity="0.82"/>
            </linearGradient>
            <filter id="lkGlow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.6"/></filter>
          </defs>
          <g class="glow-only">
            <rect x="1.5" y="1.5" width="71" height="71" rx="21" stroke="url(#likeRimGrad)" stroke-width="2.2" filter="url(#lkGlow)"/>
          </g>
          <g class="base-only">
            <rect x="1.2" y="1.2" width="71.6" height="71.6" rx="21" stroke="url(#likeRimGrad)" stroke-width="1.6"/>
          </g>
        </svg>
        <svg class="base-box-hide fallback-2d-icon" width="34" height="31" viewBox="0 0 24 22" fill="none" style="position:relative;z-index:2;filter:drop-shadow(0 0 10px rgba(255,82,126,0.75));">
          <defs>
            <linearGradient id="crystalHeart" x1="4" y1="2" x2="20" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ffd2de"/>
              <stop offset="48%" stop-color="#ff5882"/>
              <stop offset="100%" stop-color="#cc1c4e"/>
            </linearGradient>
          </defs>
          <path d="M12 20.4C12 20.4 2.5 14.2 2.5 7.4C2.5 4.2 5 1.8 8 1.8C9.9 1.8 11.4 2.8 12 4.1C12.6 2.8 14.1 1.8 16 1.8C19 1.8 21.5 4.2 21.5 7.4C21.5 14.2 12 20.4 12 20.4Z" fill="url(#crystalHeart)" stroke="rgba(255,232,240,0.92)" stroke-width="1.0"/>
          <path d="M6.2 5.2C5.2 6.0 4.8 7.2 5.2 8.4" stroke="rgba(255,250,252,0.92)" stroke-width="1.2" stroke-linecap="round"/>
        </svg>
      </div>
    </div>
    <div id="likesCountTag" class="likes-count-tag holo-plate-surface base-box-hide"><div class="plate-bg abs-layer base-only"></div><span id="likesCountText" class="num-tabular" style="position:relative;z-index:2;">842.6万</span></div>
  </div>

  <canvas id="threeFxCanvas" width="${W}" height="${H}"></canvas>
  <canvas id="fxGlowCanvas" width="${W}" height="${H}"></canvas>
</div>
<script type="module">
${SHARED_RUNTIME_JS}
${clear ? buildSharedThreeJs(true) : SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;${clear?.runtime ?? ''}

const nationBadgeEl = document.getElementById('nationBadge');
nationBadgeEl.textContent = TIMELINE_CFG.nation;
nationBadgeEl.style.display = TIMELINE_CFG.nation ? '' : 'none';
document.getElementById('playerName').textContent = TIMELINE_CFG.player;
document.getElementById('channelName').textContent = TIMELINE_CFG.channel;
const tempSepEl = document.getElementById('tempSep');
const tempInitEl = document.getElementById('tempTxt');
tempInitEl.textContent = TIMELINE_CFG.tempText;
tempInitEl.style.display = TIMELINE_CFG.tempText ? '' : 'none';
tempSepEl.style.display = TIMELINE_CFG.tempText ? '' : 'none';

const liveLayer = document.getElementById('liveLayer');
const corners = [
  { el: document.getElementById('cornerTL'), dx: -1, dy: -1 },
  { el: document.getElementById('cornerTR'), dx: 1, dy: -1 },
  { el: document.getElementById('cornerBL'), dx: -1, dy: 1 },
  { el: document.getElementById('cornerBR'), dx: 1, dy: 1 },
];
const livePlate = document.getElementById('livePlate');
const telPlate = document.getElementById('telPlate');
const liveFrameSvg = document.getElementById('liveFrameSvg');
const telFrameSvg = document.getElementById('telFrameSvg');
const liveCollapseLine = document.getElementById('liveCollapseLine');
const telCollapseLine = document.getElementById('telCollapseLine');
const liveIndicator = document.getElementById('liveIndicator');
const liveContent = document.getElementById('liveContent');
const telIndicator = document.getElementById('telIndicator');
const telContent = document.getElementById('telContent');
const globeSlot = document.getElementById('globeSlot');
const linkDot = document.getElementById('linkDot');
const sigBars = Array.from(document.querySelectorAll('#sigBars i'));
const danmakuStage = document.getElementById('danmakuStage');
const liveOrbGlow = document.getElementById('liveOrbGlow');
const livePulseRing = document.getElementById('livePulseRing');
const viewerVal = document.getElementById('viewerVal');
const tempTxtEl = document.getElementById('tempTxt');
const viewport = document.getElementById('danmakuViewport');
const eqs = ['eq1', 'eq2', 'eq3', 'eq4'].map(id => document.getElementById(id));
const likesDock = document.getElementById('likesDock');
const likesStream = document.getElementById('likesStream');
const likeHoloBox = document.getElementById('likeHoloBox');
const likeRipple = document.getElementById('likeRipple');
const likesCountText = document.getElementById('likesCountText');
const fxCanvas = document.getElementById('fxGlowCanvas');
const fxCtx = fxCanvas.getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function getLevelClass(lvl) {
  if (lvl >= 30) return 'lvl-high';
  if (lvl >= 10) return 'lvl-mid';
  return 'lvl-low';
}
function resolveNationClass(c) {
  if (c.cls || c.nationCls) return c.cls || c.nationCls;
  const n = String(c.nation || '');
  if (Array.isArray(TIMELINE_CFG.nationStyles)) {
    for (const rule of TIMELINE_CFG.nationStyles) {
      if (!rule?.pattern || !rule?.cls) continue;
      try {
        if (new RegExp(rule.pattern).test(n)) return rule.cls;
      } catch {}
    }
  }
  if (/北熊|熊国|俄/.test(n)) return 'nation-ru';
  if (/漂亮|灯塔|星旗|鹰国|美/.test(n)) return 'nation-us';
  if (/樱花|海东|樱国|日/.test(n)) return 'nation-jp';
  if (/泡菜|寒国|西半岛|韩/.test(n)) return 'nation-kr';
  if (/系统|宇宙/.test(n)) return 'nation-sys';
  return 'nation-cn';
}

const winEls = TIMELINE_CFG.windows.map(w => {
  const list = (w.comments || []).map(c => {
    const el = document.createElement('div');
    const cls = resolveNationClass(c);${clear ? "\n    const voice = clearVoice(c, w);\n    if (c.voiceVip && !voice) c = { ...c, voiceVip: false };" : ''}
    const lvl = Number(c.lvl ?? 12);
    const subTxt = c.sub || c.translation || '';
    el.className = \`bubble \${cls}\${c.voiceVip ? ' voice-vip' : ''}\`;
    const nationLabel = c.nation || TIMELINE_CFG.nation || '';
    const nationHtml = nationLabel ? \`<span class="b-nation base-text-hide">[\${esc(nationLabel)}]</span>\` : '';
    el.innerHTML = \`<div class="bubble-bg base-only"></div><div class="b-border base-only"></div><div class="b-glow-rim glow-only"></div>\${c.voiceVip ? '<div class="b-sweep-clip glow-only"><div class="b-sweep"></div></div>' : ''}<span class="b-lvl \${getLevelClass(lvl)} num-tabular base-box-hide">LV.\${String(lvl).padStart(2,'0')}</span>\${nationHtml}<span class="b-user base-text-hide">\${esc(c.user || '观众')}</span>\${c.voiceVip ? '<span class="post-speaker base-box-hide"><svg width="26" height="22" viewBox="0 0 22 18" fill="none"><path d="M2.5 6.5H6L10.5 2.5V15.5L6 11.5H2.5V6.5Z" fill="#ffe696" stroke="#fff9de" stroke-width="0.9" stroke-linejoin="round"/><path class="wave1" d="M13.5 5.6C14.8 6.8 14.8 11.2 13.5 12.4" stroke="#ffeba6" stroke-width="1.7" stroke-linecap="round"/><path class="wave2" d="M16.2 3.4C18.3 5.8 18.3 12.2 16.2 14.6" stroke="#ffd970" stroke-width="1.7" stroke-linecap="round"/></svg></span>' : ''}<span class="b-msg base-text-hide">\${esc(c.msg)}</span>\${subTxt ? \`<span class="b-sub base-text-hide">（译 \${esc(subTxt)}）</span>\` : ''}\`;
    viewport.appendChild(el);
    return {
      el,
      c,${clear ? "\n      voice," : ''}
      sw: el.querySelector('.b-sweep'),
      w1: el.querySelector('.wave1'),
      w2: el.querySelector('.wave2'),
    };
  });
  return { w, list };
});

// Fine champagne-gold motes strictly along the outer bottom edge of speaking VIP cards (never over text!)
const gmRng = makeRng(T.particleSeed + 313);
const GOLD_RIM_MOTES = Array.from({ length: 14 }, () => ({
  oxRatio: 0.06 + gmRng() * 0.84,
  oyOffset: 1 + gmRng() * 4,
  vx: 16 + gmRng() * 24,
  vy: 2 + gmRng() * 5,
  r: 1.3 + gmRng() * 1.5,
  phase: gmRng() * Math.PI * 2,
}));

// 4-Tint Sci-Fi Ice-Crystal Floating Reactions (coral-rose, ice-cyan, aurora-mint, star-white — zero muddy cartoon colors!)
const reactRng = makeRng(T.particleSeed + 555);
const REACT_PALETTES = [
  ['#ffb4ca', '#ff3c6e'],
  ['#a8f4ff', '#22b4f2'],
  ['#9efae2', '#26cfa6'],
  ['#f4fdff', '#7ce6ff'],
];
const FLOAT_REACTIONS = TIMELINE_CFG.showLikes
  ? Array.from({ length: 12 }, (_, i) => {
      const el = document.createElement('div');
      el.className = 'float-react base-box-hide';
      const [c1, c2] = REACT_PALETTES[i % REACT_PALETTES.length];
      const gid = \`rg\${i}\`;
      const isStar = i % 3 === 1;
      el.innerHTML = isStar
        ? \`<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="\${gid}" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}" stop-opacity="0.92"/><stop offset="100%" stop-color="\${c2}" stop-opacity="0.84"/></linearGradient></defs><path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" fill="url(#\${gid})" stroke="rgba(240,254,255,0.88)" stroke-width="0.9"/></svg>\`
        : \`<svg width="24" height="22" viewBox="0 0 28 25" fill="none"><defs><linearGradient id="\${gid}" x1="3" y1="2" x2="25" y2="23" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}" stop-opacity="0.92"/><stop offset="100%" stop-color="\${c2}" stop-opacity="0.84"/></linearGradient></defs><path d="M14 23.2L3.2 12.2L3.2 7.2L7.4 2.8L11.6 2.8L14 5.8L16.4 2.8L20.6 2.8L24.8 7.2L24.8 12.2Z" fill="url(#\${gid})" stroke="rgba(240,254,255,0.88)" stroke-width="1.05" stroke-linejoin="round"/></svg>\`;
      likesStream.appendChild(el);
      return {
        el,
        phase: i / 12,
        amp: 16 + reactRng() * 20,
        freq: 4.2 + reactRng() * 3.0,
        rotAmp: (reactRng() > 0.5 ? 1 : -1) * (10 + reactRng() * 12),
        baseScale: 0.64 + reactRng() * 0.36,
      };
    })
  : [];

let lastFrameSig = '';
let lastTempText = tempTxtEl.textContent;
let lastHasTemp = Boolean(lastTempText);
let lastViewerText = viewerVal.textContent;
let lastLikesText = likesCountText ? likesCountText.textContent : '';
const geom = {
  globeBaseX: ${W - 540},
  globeBaseY: ${isVertical ? 270 : 66},
  heartBaseX: ${W - (isVertical ? 226 : 128)},
  heartBaseY: ${H - (isVertical ? 440 : 118)},
  vpBottomY: ${H - danmakuBottom},
  vpTopY: ${H - danmakuBottom - danmakuViewportH},
  vpLeftX: ${danmakuLeft},
};

function ensureFrames(force = false) {
  const sig = \`\${livePlate.offsetWidth}x\${livePlate.offsetHeight}|\${telPlate.offsetWidth}x\${telPlate.offsetHeight}\`;
  if (!force && sig === lastFrameSig) return;
  lastFrameSig = sig;
  const common = {
    corner: 11,
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    accentRgb: '54, 206, 255',
    glowCoreRgb: TH.glowCoreRgb,
    glowOuterRgb: '34, 190, 255',
  };
  syncOctPlateFrame(livePlate, liveFrameSvg, { ...common, id: 'lp', slantSide: 'right' });
  syncOctPlateFrame(telPlate, telFrameSvg, { ...common, id: 'tp', slantSide: 'left' });
}

function measureStaticGeometry() {
  const layerRect = liveLayer.getBoundingClientRect();
  const prevTelTf = telPlate.style.transform;
  telPlate.style.transform = 'translate3d(0px, 0, 0)';
  const gr = globeSlot.getBoundingClientRect();
  if (gr.width > 10 && gr.height > 10) {
    geom.globeBaseX = gr.left - layerRect.left + gr.width * 0.5;
    geom.globeBaseY = gr.top - layerRect.top + gr.height * 0.5;
  }
  telPlate.style.transform = prevTelTf;

  if (TIMELINE_CFG.showLikes && likesDock && likeHoloBox) {
    const prevDockTf = likesDock.style.transform;
    const prevBoxTf = likeHoloBox.style.transform;
    likesDock.style.transform = 'none';
    likeHoloBox.style.transform = 'none';
    const hr = likeHoloBox.getBoundingClientRect();
    if (hr.width > 10 && hr.height > 10) {
      geom.heartBaseX = hr.left - layerRect.left + hr.width * 0.5;
      geom.heartBaseY = hr.top - layerRect.top + hr.height * 0.5;
    }
    likesDock.style.transform = prevDockTf;
    likeHoloBox.style.transform = prevBoxTf;
  }

  const prevDmTf = danmakuStage.style.transform;
  danmakuStage.style.transform = 'none';
  const vr = viewport.getBoundingClientRect();
  if (vr.height > 10 && vr.width > 10) {
    geom.vpBottomY = vr.bottom - layerRect.top;
    geom.vpTopY = vr.top - layerRect.top;
    geom.vpLeftX = vr.left - layerRect.left;
  }
  for (const g of winEls) {
    for (const item of g.list) {
      if (!item.c.voiceVip) continue;
      const prevElTf = item.el.style.transform;
      item.el.style.transform = 'none';
      const bw = item.el.offsetWidth;
      if (bw > 10) item.cachedWidth = bw;
      item.el.style.transform = prevElTf;
    }
  }
  danmakuStage.style.transform = prevDmTf;
}

function lockStablePlateWidths() {
  // Lock #tempTxt width to max across global & all window tempText values so telPlate never resizes across windows
  const tempCandidates = new Set();
  if (TIMELINE_CFG.tempText) tempCandidates.add(String(TIMELINE_CFG.tempText));
  for (const g of winEls) {
    if (g.w.tempText) tempCandidates.add(String(g.w.tempText));
  }
  if (tempCandidates.size > 0) {
    const prevText = tempTxtEl.textContent;
    const prevDisp = tempTxtEl.style.display;
    tempTxtEl.style.width = 'auto';
    tempTxtEl.style.display = 'inline-block';
    let maxTempW = 0;
    for (const cand of tempCandidates) {
      tempTxtEl.textContent = cand;
      const wPx = tempTxtEl.offsetWidth + 1;
      if (wPx > maxTempW) maxTempW = wPx;
    }
    tempTxtEl.textContent = prevText;
    tempTxtEl.style.width = maxTempW > 0 ? \`\${maxTempW}px\` : '';
    tempTxtEl.style.display = prevDisp;
  }

  // Lock #viewerVal width so livePlate never shifts when viewer counter ticks
  const viewerCandidates = new Set([viewerVal.textContent || '1.28亿']);
  for (const g of winEls) {
    const baseYi = Number(g.w.baseYi ?? 1.28);
    const dur = Math.max(0, Number(g.w.end) - Number(g.w.start));
    const s0 = \`\${baseYi.toFixed(2)}亿\`;
    const s1 = \`\${(baseYi + dur * 0.004).toFixed(2)}亿\`;
    viewerCandidates.add(s0);
    viewerCandidates.add(s1);
    viewerCandidates.add(s1.replace(/\\d/g, '8'));
  }
  const prevViewer = viewerVal.textContent;
  viewerVal.style.width = 'auto';
  let maxViewerW = 0;
  for (const cand of viewerCandidates) {
    viewerVal.textContent = cand;
    const wPx = viewerVal.offsetWidth + 1;
    if (wPx > maxViewerW) maxViewerW = wPx;
  }
  viewerVal.textContent = prevViewer;
  if (maxViewerW > 0) viewerVal.style.width = \`\${maxViewerW}px\`;

  // Lock #likesCountText width so bottom-right pill never shifts
  if (TIMELINE_CFG.showLikes && likesCountText) {
    const likesCandidates = new Set([likesCountText.textContent || '842.6万']);
    let accSec = 0;
    for (const g of winEls) {
      const dur = Math.max(0, Number(g.w.end) - Number(g.w.start));
      const baseL = Number.isFinite(Number(g.w.baseLikesWan)) ? Number(g.w.baseLikesWan) : TIMELINE_CFG.baseLikesWan;
      const sEnd = \`\${(baseL + (accSec + dur) * 4.8).toFixed(1)}万\`;
      likesCandidates.add(sEnd);
      likesCandidates.add(sEnd.replace(/\\d/g, '8'));
      accSec += dur;
    }
    const prevLikes = likesCountText.textContent;
    likesCountText.style.display = 'inline-block';
    likesCountText.style.textAlign = 'center';
    likesCountText.style.width = 'auto';
    let maxLikesW = 0;
    for (const cand of likesCandidates) {
      likesCountText.textContent = cand;
      const wPx = likesCountText.offsetWidth + 1;
      if (wPx > maxLikesW) maxLikesW = wPx;
    }
    likesCountText.textContent = prevLikes;
    if (maxLikesW > 0) likesCountText.style.width = \`\${maxLikesW}px\`;
  }
}

function initStableLayoutAndGeometry(force = false) {
  lockStablePlateWidths();
  ensureFrames(force);
  measureStaticGeometry();
}

// Outer 16% edges strictly below top HUD plates (y>=160px after dust spanH rise; never crosses livePlate/telPlate!)
const LIVE_ZONES = ${isVertical
  ? `[
  { x: 16, y: 340, w: ${Math.min(200, Math.round(W * 0.16))}, h: ${Math.max(300, H - 560)} },
  { x: ${W - 16 - Math.min(200, Math.round(W * 0.16))}, y: 340, w: ${Math.min(200, Math.round(W * 0.16))}, h: ${Math.max(300, H - 560)} },
]`
  : `[
  { x: 16, y: 220, w: 220, h: 660 },
  { x: 1684, y: 220, w: 220, h: 660 },
]`};
const paintParticles = createHudParticleSystem({
  seed: T.particleSeed,
  density: T.particleDensity * 0.75,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '92, 242, 206',
  zones: LIVE_ZONES,
});

// Restrained Three.js WebGL Engine: 3D Star-Orbit Globe + 3D Fresnel Crystal Heart + Outer-Edge Bokeh Dust (zero gyro rings / zero shockwave!)
let threeCtx = null;
let globeRig = null;
let heartRig = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed,
  density: T.particleDensity * 0.48,
  glowIntensity: T.glowIntensity * 0.85,
  rgb: TH.particleRgb,
  altRgb: '92, 242, 206',
  zones: LIVE_ZONES,
  pass: RENDER_PASS,
}).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup, makeHoloFresnelMat, makeHaloBillboard, createSmoothCrystalHeartGeometry } = eng;

  // 1. Top-Right Analytic GLSL Deep-Sapphire Star-Orbit Globe (A01 reference, 100% pixel-smooth, true 3D occlusion)
  const globeVert = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}',
  ].join('\\n');

  const globeFrag = [
    'uniform float uTime;',
    'uniform float uAlpha;',
    'uniform float uPass;',
    'varying vec2 vUv;',
    'vec2 rot2(vec2 v, float a) {',
    '  float c = cos(a), s = sin(a);',
    '  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);',
    '}',
    'vec3 rotY3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c*v.x + s*v.z, v.y, -s*v.x + c*v.z); }',
    'vec3 rotX3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, c*v.y - s*v.z, s*v.y + c*v.z); }',
    'vec3 rotZ3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c*v.x - s*v.y, s*v.x + c*v.y, v.z); }',
    'vec3 planetToView(vec3 v, float t) { return rotZ3(rotX3(rotY3(v, t * 0.55), 0.30), -0.28); }',
    'float sphereArc(vec3 n, float signZ, vec3 mv, float off, vec2 p, float R, float nz) {',
    '  vec2 grad = (mv.xy - mv.z * signZ * (p / (R * max(0.24, nz)))) / R;',
    '  float distPx = abs(dot(n, mv) - off) / max(0.0001, length(grad));',
    '  return 1.0 - smoothstep(0.45, 1.45, distPx);',
    '}',
    'float evalGrid(vec3 n, float signZ, vec2 p, float R, float nz, float t) {',
    '  vec3 m1 = planetToView(vec3(1.0, 0.0, 0.0), t);',
    '  vec3 m2 = planetToView(vec3(0.5, 0.0, 0.8660254), t);',
    '  vec3 m3 = planetToView(vec3(-0.5, 0.0, 0.8660254), t);',
    '  vec3 eq = planetToView(vec3(0.0, 1.0, 0.0), t);',
    '  float g = 0.0;',
    '  g = max(g, sphereArc(n, signZ, m1, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, m2, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, m3, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, eq, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, eq, 0.58, p, R, nz) * 0.72);',
    '  g = max(g, sphereArc(n, signZ, eq, -0.58, p, R, nz) * 0.72);',
    '  return g;',
    '}',
    'float ellipseDist(vec2 rp, float a, float b) {',
    '  float k0 = length(rp / vec2(a, b));',
    '  float k1 = length(rp / vec2(a * a, b * b));',
    '  return abs(k0 - 1.0) * max(k0, 0.25) / max(0.0001, k1);',
    '}',
    'void main() {',
    '  vec2 p = (vUv - 0.5) * 54.0;',
    '  float r = length(p);',
    '  float quadFade = smoothstep(26.2, 23.6, r);',
    '  if (quadFade <= 0.001 || uAlpha <= 0.001) discard;',
    '  float R = 13.0;',
    '  float sphereMask = smoothstep(R + 0.85, R - 0.65, r);',
    '  float rClamp = min(r, R - 0.001);',
    '  float nz = sqrt(max(0.0, 1.0 - (rClamp * rClamp) / (R * R)));',
    '  vec3 nFront = vec3(p / R, nz);',
    '  vec3 nBack = vec3(p / R, -nz);',
    '  float gridFront = evalGrid(nFront, 1.0, p, R, nz, uTime) * sphereMask;',
    '  float gridBack = evalGrid(nBack, -1.0, p, R, nz, uTime) * sphereMask;',
    '  float fresnel = pow(clamp(1.0 - nz, 0.0, 1.0), 2.5) * sphereMask;',
    '  float rimLine = (1.0 - smoothstep(0.35, 1.15, abs(r - R))) * 0.92;',
    '  // Surface telemetry nodes disabled (eliminates sub-pixel white blinking at 540p preview scale)',
    '  float surfNodes = 0.0;',
    '  // Primary tilted orbit (inc=1.18 -> b=a*cos(inc) ~ 7.38, roll=-0.44 rad)',
    '  float a1 = 19.4, b1 = 7.38, roll1 = -0.44;',
    '  vec2 rp1 = rot2(p, -roll1);',
    '  float dRing1 = ellipseDist(rp1, a1, b1);',
    '  float occ1 = mix(1.0, 1.0 - sphereMask * 0.88, smoothstep(-0.6, 0.8, rp1.y));',
    '  float ring1Base = (1.0 - smoothstep(0.40, 1.40, dRing1)) * occ1;',
    '  float ring1Glow = exp(-dRing1 * dRing1 / 3.8) * mix(1.0, 1.0 - sphereMask * 0.85, smoothstep(-0.6, 0.8, rp1.y));',
    '  // Secondary delicate counter-orbit',
    '  float a2 = 16.6, b2 = 7.82, roll2 = 0.52;',
    '  vec2 rp2 = rot2(p, -roll2);',
    '  float dRing2 = ellipseDist(rp2, a2, b2);',
    '  float occ2 = mix(1.0, 1.0 - sphereMask * 0.90, smoothstep(-0.6, 0.8, rp2.y));',
    '  float ring2Base = (1.0 - smoothstep(0.36, 1.24, dRing2)) * occ2 * 0.42;',
    '  float ring2Glow = exp(-dRing2 * dRing2 / 3.2) * occ2 * 0.34;',
    '  // Orbiting satellite (smooth limb occlusion + restrained glow, zero strobe spikes)',
    '  float satAng = ${clear ? "uTime * 1.16 + 0.9 + 0.18 * sin(1.8 * uTime)" : "uTime * 1.25 + 0.9"};',
    '  vec2 satRp = vec2(a1 * cos(satAng), b1 * sin(satAng));',
    '  float satBackMask = smoothstep(-0.8, 1.4, satRp.y) * smoothstep(R + 1.4, R - 1.4, length(satRp));',
    '  float satBack = mix(1.0, 0.22, satBackMask);',
    '  vec2 ds = rp1 - satRp;',
    '  float dSat = length(ds);',
    '  float satCore = (1.0 - smoothstep(0.60, 2.20, dSat)) * satBack * 0.88;',
    '  float starCross = (exp(-abs(ds.x) * 0.85) * exp(-abs(ds.y) * 0.42) + exp(-abs(ds.y) * 0.85) * exp(-abs(ds.x) * 0.42)) * 0.24;',
    '  float satHalo = (exp(-dSat * dSat / 7.0) * 0.45 + starCross) * satBack;',
    '  if (uPass < 0.5) {',
    '    // Base pass: deep-sapphire glass planet + crisp lat/lon + rim + depth-occluded orbit',
    ${clear ? safeJson(clearSource('星球.glsl')) + ',' : `'    vec3 glassCol = mix(vec3(0.024, 0.094, 0.220), vec3(0.055, 0.275, 0.560), 0.35 + 0.65 * fresnel);',
    '    float spec = pow(max(0.0, dot(nFront, normalize(vec3(-0.48, 0.52, 0.70)))), 14.0) * sphereMask;',
    '    vec3 col = glassCol + vec3(0.30, 0.78, 1.0) * spec * 0.32;',
    '    float bodyA = sphereMask * mix(0.76, 0.96, fresnel);',
    '    col = mix(col, vec3(0.16, 0.58, 0.92), gridBack * 0.36);',
    '    col = mix(col, vec3(0.44, 0.92, 1.00), clamp(gridFront * 0.80, 0.0, 1.0));',`}
    '    col += vec3(0.64, 0.95, 1.00) * (fresnel * 0.36 + rimLine * 0.72);',
    '    col = mix(col, vec3(0.88, 0.99, 1.00), surfNodes * 0.82);',
    '    float a = bodyA;',
    '    float rTot = clamp(max(ring1Base, ring2Base), 0.0, 1.0);',
    '    vec3 ringCol = mix(vec3(0.42, 0.88, 1.0), vec3(0.86, 0.98, 1.0), ring1Base);',
    '    col = mix(col, ringCol, rTot);',
    '    a = max(a, rTot * 0.92);',
    '    col = mix(col, vec3(1.0), satCore);',${clear ? "\n    '    col += vec3(0.37,0.48,0.55) * starCross * satBack;'," : ''}
    '    a = max(a, satCore);',
    '    gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '  } else {',
    '    // Glow pass: restrained rim halo + soft orbit bloom + 4-point satellite star flare',
    '    float atmoHalo = exp(-pow((r - R) / 3.1, 2.0)) * 0.38;',
    '    vec3 col = vec3(0.18, 0.76, 1.0) * (atmoHalo + fresnel * 0.24 + gridFront * 0.16);',
    '    col += vec3(0.46, 0.92, 1.0) * (ring1Glow * 0.38 + ring2Glow * 0.28 + surfNodes * 0.22);',
    '    col += vec3(0.82, 0.98, 1.0) * satHalo * 0.68;',
    '    float a = clamp(atmoHalo + fresnel * 0.24 + gridFront * 0.16 + ring1Glow * 0.38 + ring2Glow * 0.28 + surfNodes * 0.22 + satHalo * 0.70, 0.0, 1.0);',
    '    gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '  }',
    '}',
  ].join('\\n');

  const globeQuadGeo = new THREE.PlaneGeometry(54, 54);
  const globeBaseMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uAlpha: { value: 1 }, uPass: { value: 0 } },
    vertexShader: globeVert,
    fragmentShader: globeFrag,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
  const globeGlowMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uAlpha: { value: 1 }, uPass: { value: 1 } },
    vertexShader: globeVert,
    fragmentShader: globeFrag,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const globeBaseQuad = new THREE.Mesh(globeQuadGeo, globeBaseMat);
  const globeGlowQuad = new THREE.Mesh(globeQuadGeo, globeGlowMat);
  globeBaseQuad.renderOrder = 1;
  globeGlowQuad.renderOrder = 2;
  const globeBase = new THREE.Group();
  const globeGlow = new THREE.Group();
  globeBase.add(globeBaseQuad);
  globeGlow.add(globeGlowQuad);
  baseGroup.add(globeBase);
  glowGroup.add(globeGlow);
  globeRig = { globeBase, globeGlow, globeBaseMat, globeGlowMat };

  // 2. Bottom-Right 3D Sculpted Fresnel Crystal Heart (gentle beat + +/-10deg tilt; NO gyro rings or shockwaves!)
  if (TIMELINE_CFG.showLikes) {
    const heartBaseRoot = new THREE.Group();
    const heartGlowRoot = new THREE.Group();
    baseGroup.add(heartBaseRoot);
    glowGroup.add(heartGlowRoot);

    const heartGeo = createSmoothCrystalHeartGeometry(1.12);
    const heartCoreMat = makeHoloFresnelMat({
      colorA: '#ffb8cc',
      colorB: '#c81c50',
      rimColor: '#f4feff',
      opacity: 0.94,
      additive: false,
      fresnelPow: 2.1,
      scanDensity: 0.28,
    });
    const heartGlowMat = makeHoloFresnelMat({
      colorA: '#ff6c96',
      colorB: '#d62258',
      rimColor: '#9cf6ff',
      opacity: 0.42,
      additive: true,
      fresnelPow: 2.5,
      scanDensity: 0.28,
    });
    const heartBaseMesh = new THREE.Mesh(heartGeo, heartCoreMat);
    const heartGlowMesh = new THREE.Mesh(heartGeo, heartGlowMat);
    const haloRose = makeHaloBillboard(38, '#ff4e82', 0.48);
    haloRose.position.z = -12;
    heartBaseRoot.add(heartBaseMesh);${clear ? "\n    cueFX.init(eng, heartBaseRoot);" : ''}
    heartGlowRoot.add(heartGlowMesh, haloRose);
    heartRig = { heartBaseRoot, heartGlowRoot, heartBaseMesh, heartGlowMesh, heartCoreMat, heartGlowMat, haloRose };
  }
});

const ROW_STEP = ${danmakuRowStep};
// Steady calm telemetry indicators locked once at init (zero 24fps dirtying of #telPlate!)
sigBars.forEach(barEl => { barEl.style.opacity = '0.96'; });
linkDot.style.opacity = '0.95';
liveCollapseLine.style.opacity = '0';
telCollapseLine.style.opacity = '0';

let wasActive = true;
let fxDirty = true;
let lastLayerOp = '';
let lastCornerSig = '';
let lastLivePlateOp = '';
let lastLivePlateTf = '';
let lastLiveIndOp = '';
let lastLiveCntOp = '';
let lastTelPlateOp = '';
let lastTelPlateTf = '';
let lastTelIndOp = '';
let lastTelCntOp = '';
let lastDmOp = '';
let lastDmTf = '';

initStableLayoutAndGeometry(true);
const fontReady = document.fonts.load('700 26px VerifiedNotoSC').then(() => {
  lastFrameSig = '';
  initStableLayoutAndGeometry(true);
});

window.film = {
  duration: TIMELINE_CFG.duration,
  width: ${W},
  height: ${H},
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    let activeGroup = null;${clear ? "\n    window.focusName = '';" : ''}
    for (const g of winEls) {
      if (t >= g.w.start - 1e-5 && t < g.w.end - 1e-5) { activeGroup = g; break; }
    }

    if (!activeGroup) {
      if (wasActive) {
        wasActive = false;
        lastLayerOp = '0';
        liveLayer.style.opacity = '0';
        liveLayer.style.visibility = 'hidden';
        if (threeCtx) {
          if (globeRig) { globeRig.globeBase.visible = false; globeRig.globeGlow.visible = false; }
          if (heartRig) { heartRig.heartBaseRoot.visible = false; heartRig.heartGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
        if (RENDER_PASS !== 'base' && fxDirty) {
          fxCtx.clearRect(0, 0, ${W}, ${H});
          fxDirty = false;
        }
      }
      return;
    }

    const w = activeGroup.w;${clear ? "\n    const motion = cueFX.state(t);" : ''}
    // Update window-level tempText BEFORE transforms; only rebuild SVG/geometry if visibility actually toggled
    const nextTempText = w.tempText ?? TIMELINE_CFG.tempText ?? '';
    const nextHasTemp = Boolean(nextTempText);
    if (nextTempText !== lastTempText) {
      lastTempText = nextTempText;
      tempTxtEl.textContent = nextTempText;
    }
    if (nextHasTemp !== lastHasTemp) {
      lastHasTemp = nextHasTemp;
      tempTxtEl.style.display = nextHasTemp ? 'inline-block' : 'none';
      tempSepEl.style.display = nextHasTemp ? '' : 'none';
      ensureFrames(true);
      measureStaticGeometry();
    }

    const lc = computeLifecycle(t, w.start, w.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: 0,
      collapseDur: T.collapseDurationSec,
      skipExpand: Boolean(w.skipExpand),
      skipCollapse: Boolean(w.skipCollapse),
      disableFlicker: true,
      smoothExit: true,
    });

    if (!lc.active) {
      if (wasActive) {
        wasActive = false;
        lastLayerOp = '0';
        liveLayer.style.opacity = '0';
        liveLayer.style.visibility = 'hidden';
        if (threeCtx) {
          if (globeRig) { globeRig.globeBase.visible = false; globeRig.globeGlow.visible = false; }
          if (heartRig) { heartRig.heartBaseRoot.visible = false; heartRig.heartGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
        if (RENDER_PASS !== 'base' && fxDirty) {
          fxCtx.clearRect(0, 0, ${W}, ${H});
          fxDirty = false;
        }
      }
      return;
    }
    if (!wasActive) liveLayer.style.visibility = 'visible';
    wasActive = true;

    // soloDimWindows: smoothly dim HUD during protagonist dialogue/inner voice without collapsing
    let dimMul = 1;
    const allDimWins = [...(TIMELINE_CFG.soloDimWindows || []), ...(w.soloDimWindows || [])];
    for (const dw of allDimWins) {
      const ds = Number(dw.start ?? dw.s);
      const de = Number(dw.end ?? dw.e);
      if (Number.isFinite(ds) && Number.isFinite(de) && t > ds && t < de) {
        const targetDim = Number(dw.dimAlpha ?? 0.36);
        const fade = Math.min(clamp01((t - ds) / 0.18), clamp01((de - t) / 0.18));
        dimMul = Math.min(dimMul, 1 - (1 - targetDim) * fade);
      }
    }

    const nextLayerOp = dimMul.toFixed(3);
    if (nextLayerOp !== lastLayerOp) {
      lastLayerOp = nextLayerOp;
      liveLayer.style.opacity = nextLayerOp;
    }

    // 4 Corner Brackets glide gently from slightly outward into locked corners (zero overshoot / never crosses plates)
    const dtIn = t - w.start;
    const dtOut = w.end - t;
    const cExpand = w.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.26));
    const cCollapse = w.skipCollapse ? 0 : easeInCubic(clamp01((T.collapseDurationSec - dtOut) / T.collapseDurationSec));
    const cOp = lc.plateOp;
    const gatherX = (1 - cExpand) * 16 + cCollapse * 16;
    const gatherY = (1 - cExpand) * 10 + cCollapse * 10;
    const nextCornerSig = \`\${cOp.toFixed(3)}|\${gatherX.toFixed(1)}|\${gatherY.toFixed(1)}\`;
    if (nextCornerSig !== lastCornerSig) {
      lastCornerSig = nextCornerSig;
      const cOpStr = cOp.toFixed(3);
      for (const c of corners) {
        c.el.style.opacity = cOpStr;
        c.el.style.transform = \`translate(\${(c.dx * gatherX).toFixed(1)}px, \${(c.dy * gatherY).toFixed(1)}px)\`;
      }
    }

    // Top plates: pure 2D synchronized slide with change-guards (zero 3D rotateY/preserve-3d GPU MPO conflict!)
    const pCollapse = w.skipCollapse ? 0 : easeInCubic(clamp01((T.collapseDurationSec - dtOut) / T.collapseDurationSec));
    const pExpand = w.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.26));
    const shiftL = (1 - pExpand) * -16 - pCollapse * 16;
    const shiftR = (1 - pExpand) * 16 + pCollapse * 16;

    const plateOpStr = lc.plateOp.toFixed(3);
    const indOpStr = lc.indicatorOp.toFixed(3);
    const cntOpStr = lc.contentOp.toFixed(3);
    const nextLiveTf = \`translate3d(\${shiftL.toFixed(1)}px, 0, 0)\`;
    const nextTelTf = \`translate3d(\${shiftR.toFixed(1)}px, 0, 0)\`;

    if (plateOpStr !== lastLivePlateOp) { lastLivePlateOp = plateOpStr; livePlate.style.opacity = plateOpStr; }
    if (nextLiveTf !== lastLivePlateTf) { lastLivePlateTf = nextLiveTf; livePlate.style.transform = nextLiveTf; }
    if (indOpStr !== lastLiveIndOp) { lastLiveIndOp = indOpStr; liveIndicator.style.opacity = indOpStr; }
    if (cntOpStr !== lastLiveCntOp) { lastLiveCntOp = cntOpStr; liveContent.style.opacity = cntOpStr; }

    if (plateOpStr !== lastTelPlateOp) { lastTelPlateOp = plateOpStr; telPlate.style.opacity = plateOpStr; }
    if (nextTelTf !== lastTelPlateTf) { lastTelPlateTf = nextTelTf; telPlate.style.transform = nextTelTf; }
    if (indOpStr !== lastTelIndOp) { lastTelIndOp = indOpStr; telIndicator.style.opacity = indOpStr; }
    if (cntOpStr !== lastTelCntOp) { lastTelCntOp = cntOpStr; telContent.style.opacity = cntOpStr; }

    const orbCycle = (t % 1.45) / 1.45;
    if (orbCycle < 0.78) {
      const lp = ${clear ? "1 - Math.pow(1 - clamp01(orbCycle / 0.78), 1.9)" : "easeDamped(clamp01(orbCycle / 0.78))"};
      livePulseRing.setAttribute('r', (5.6 + lp * 7.8).toFixed(2));
      livePulseRing.setAttribute('stroke-opacity', ((1 - lp) * 0.92).toFixed(3));
    } else {
      livePulseRing.setAttribute('stroke-opacity', '0');
    }
    if (liveOrbGlow) {
      liveOrbGlow.style.opacity = (0.72 + 0.28 * Math.sin(orbCycle * Math.PI * 2 + 0.4)).toFixed(2);
    }
    // Pure compositor scaleY animation (zero per-frame layout reflow)
    eqs[0].style.transform = \`scaleY(\${((5 + Math.abs(Math.sin(t * 8.4)) * 13) / 18).toFixed(3)})\`;
    eqs[1].style.transform = \`scaleY(\${((6 + Math.abs(Math.cos(t * 10.6 + 1.0)) * 12) / 18).toFixed(3)})\`;
    eqs[2].style.transform = \`scaleY(\${((4 + Math.abs(Math.sin(t * 12.2 + 2.2)) * 14) / 18).toFixed(3)})\`;
    eqs[3].style.transform = \`scaleY(\${((5 + Math.abs(Math.cos(t * 9.5 + 0.5)) * 12) / 18).toFixed(3)})\`;

    const dmShiftY = (1 - lc.plateOp) * 20;
    const nextDmTf = \`translate3d(0, \${dmShiftY.toFixed(1)}px, 0)\`;
    if (plateOpStr !== lastDmOp) { lastDmOp = plateOpStr; danmakuStage.style.opacity = plateOpStr; }
    if (nextDmTf !== lastDmTf) { lastDmTf = nextDmTf; danmakuStage.style.transform = nextDmTf; }

    let lkShiftY = 0;
    if (TIMELINE_CFG.showLikes) {
      const lkOp = lc.plateOp;
      lkShiftY = (1 - lkOp) * 20;
      likesDock.style.opacity = lkOp.toFixed(3);
      likesDock.style.transform = \`translate3d(0, \${lkShiftY.toFixed(1)}px, 0)\`;
      let baseLikes = Number(w.baseLikesWan);
      let priorActiveSec = 0;
      if (!Number.isFinite(baseLikes)) {
        baseLikes = TIMELINE_CFG.baseLikesWan;
        for (const gPrev of winEls) {
          if (gPrev === activeGroup) break;
          priorActiveSec += Math.max(0, Number(gPrev.w.end) - Number(gPrev.w.start));
        }
      }
      const nextLikesText = \`\${(baseLikes + (priorActiveSec + dtIn) * 4.8).toFixed(1)}万\`;
      if (nextLikesText !== lastLikesText) {
        lastLikesText = nextLikesText;
        likesCountText.textContent = nextLikesText;
      }
      ${clear ? "const tapCycle = motion.p;\n      const btnScale = 1 + .042 * motion.tap;" : "const tapCycle = (t % 0.38) / 0.38;\n      const btnScale = tapCycle < 0.32 ? (1 + 0.11 * Math.sin((tapCycle / 0.32) * Math.PI)) : 1;"}
      likeHoloBox.style.transform = \`scale(\${btnScale.toFixed(3)})\`;
      if (tapCycle < 0.74) {
        const rp = tapCycle / 0.74;
        likeRipple.style.opacity = ((1 - rp) * (1 - rp) * 0.50 * lc.indicatorOp).toFixed(3);
        likeRipple.style.transform = \`scale(\${(1 + rp * 0.28).toFixed(3)})\`;
      } else {
        likeRipple.style.opacity = '0';
      }
      for (const fr of FLOAT_REACTIONS) {
        const p = ${clear ? "(t * (.49 + .17 * fr.phase) + fr.phase) % 1" : "((t * 0.74 + fr.phase) % 1)"};
        const y = -p * 206;
        const x = -11 + Math.sin(p * fr.freq + fr.phase * 7) * fr.amp;
        const rot = Math.sin(p * fr.freq * 0.8 + fr.phase * 5) * fr.rotAmp;
        const op = Math.sin(Math.pow(p, 0.82) * Math.PI) * 0.90 * lc.contentOp;
        const sc = fr.baseScale * (0.66 + 0.44 * Math.sin(p * Math.PI * 0.72));
        fr.el.style.opacity = op.toFixed(3);
        fr.el.style.transform = \`translate(\${x.toFixed(1)}px, \${y.toFixed(1)}px) rotate(\${rot.toFixed(1)}deg) scale(\${sc.toFixed(2)})\`;
      }
    }
${clear ? `
    const speaker = drawOptics(t, w, motion);
    window.focusName = speaker?.c.user ?? '';
` : ''}
    if (RENDER_PASS !== 'base' && fxDirty) {
      fxCtx.clearRect(0, 0, ${W}, ${H});
      fxDirty = false;
    }

    for (const g of winEls) {
      if (g !== activeGroup) {
        for (const item of g.list) item.el.style.opacity = '0';
        continue;
      }
      const baseYi = Number(g.w.baseYi ?? 1.28);
      const nextViewerText = \`\${(baseYi + (t - g.w.start) * 0.004).toFixed(2)}亿\`;
      if (nextViewerText !== lastViewerText) {
        lastViewerText = nextViewerText;
        viewerVal.textContent = nextViewerText;
      }
      const act = g.list.map(item => {
        const dt = t - Number(item.c.at || 0);
        const inWindow = dt >= 0 && t < Number(item.c.end ?? g.w.end);
        return { item, vis: inWindow, enter: inWindow ? ${clear ? "1 - Math.pow(1 - clamp01(dt / .218), 3)" : "easeDamped(dt / 0.16)"} : 0, dt };
      });
      for (let i = 0; i < act.length; i++) {
        const cur = act[i];
        if (!cur.vis) { cur.item.el.style.opacity = '0'; continue; }
        let rowsAbove = 0;
        for (let j = i + 1; j < act.length; j++) if (act[j].vis) rowsAbove += act[j].enter;
        const y = -(rowsAbove * ROW_STEP) + (1 - cur.enter) * 18;
        const sc = cur.item.c.voiceVip ? (0.98 + 0.02 * cur.enter) : (0.97 + 0.03 * cur.enter);
        cur.item.el.style.opacity = (cur.enter * lc.contentOp).toFixed(3);
        cur.item.el.style.transform = \`translate3d(0, \${y.toFixed(1)}px, 0) scale(\${sc.toFixed(3)})\`;

        if (${clear ? 'cur.item === speaker' : 'cur.item.c.voiceVip'}) {
          if (cur.item.sw) {
            if (cur.dt >= 0 && cur.dt < 0.74) {
              const swP = cur.dt / 0.74;
              cur.item.sw.style.opacity = (Math.sin(swP * Math.PI) * 0.94).toFixed(3);
              cur.item.sw.style.transform = \`translate3d(\${(-96 + swP * 860).toFixed(1)}px, 0, 0) skewX(-16deg)\`;
            } else {
              cur.item.sw.style.opacity = '0';
            }
          }
${clear ? '' : `          if (cur.item.w1 && cur.item.w2) {
            const ph = (cur.dt * 3.2) % 1;
            cur.item.w1.style.opacity = (ph > 0.15 ? 1 : 0.25).toFixed(2);
            cur.item.w2.style.opacity = (ph > 0.45 && ph < 0.90 ? 1 : 0.20).toFixed(2);
          }
          const speakDur = Number(cur.item.c.voiceDur ?? cur.item.c.dur ?? 1.8);
          const isSpeaking = cur.dt >= 0.04 && cur.dt <= speakDur + 0.04;
          if (cur.item.lastSpeaking !== isSpeaking) {
            cur.item.lastSpeaking = isSpeaking;
            cur.item.el.style.boxShadow = isSpeaking ? '0 0 20px rgba(255, 206, 84, 0.28)' : 'none';
          }
`}
          // GOLD_RIM_MOTES strictly along outer bottom edge of active VIP card (zero per-frame reflow!)
          if (RENDER_PASS !== 'base' && cur.dt >= 0 && cur.dt < 0.95 && lc.contentOp > 0.2) {
            const dockBottomY = geom.vpBottomY;
            const vpTopY = geom.vpTopY;
            const baseCardY = dockBottomY + dmShiftY + y;
            if (baseCardY >= vpTopY && baseCardY <= dockBottomY + dmShiftY + 4) {
              const ga = Math.sin((cur.dt / 0.95) * Math.PI) * 0.72 * lc.contentOp * dimMul;
              const cardLeft = geom.vpLeftX;
              const cardWidth = (cur.item.cachedWidth || 680) * sc;
              fxDirty = true;
              fxCtx.save();
              fxCtx.globalCompositeOperation = 'lighter';
              for (const gm of GOLD_RIM_MOTES) {
                const gx = Math.min(cardLeft + cardWidth - 6, cardLeft + gm.oxRatio * cardWidth + ${clear ? "gm.vx * cur.dt * .65);" : "gm.vx * cur.dt);"}
                const gy = baseCardY + ${clear ? "2 + gm.oyOffset * .5 + gm.vy * cur.dt * .32 + Math.sin(cur.dt * 6 + gm.phase) * 1.7;" : "gm.oyOffset + gm.vy * cur.dt + Math.sin(cur.dt * 6 + gm.phase) * 2;"}
                const grad = fxCtx.createRadialGradient(gx, gy, 0, gx, gy, gm.r * ${clear ? 1.83 : 2.3});
                grad.addColorStop(0, \`rgba(255, 250, 224, \${ga.toFixed(3)})\`);
                grad.addColorStop(0.5, \`rgba(255, 214, 108, \${(ga * 0.65).toFixed(3)})\`);
                grad.addColorStop(1, 'rgba(255, 214, 108, 0)');
                fxCtx.fillStyle = grad;
                fxCtx.beginPath();
                fxCtx.arc(gx, gy, gm.r * ${clear ? 1.83 : 2.3}, 0, Math.PI * 2);
                fxCtx.fill();
              }
              fxCtx.restore();
            }
          }
        }
      }
    }

    if (threeCtx) {
      if (globeRig) {
        const gx = geom.globeBaseX + shiftR;
        const gy = geom.globeBaseY;
        const gPos = threeCtx.toWorld(gx, gy, 0);
        const gVis = lc.indicatorOp > 0.01;
        globeRig.globeBase.visible = gVis;
        globeRig.globeGlow.visible = gVis;
        if (gVis) {
          const gSc = 0.88 + 0.12 * lc.indicatorOp;
          globeRig.globeBase.position.copy(gPos);
          globeRig.globeGlow.position.copy(gPos);
          globeRig.globeBase.scale.setScalar(gSc);
          globeRig.globeGlow.scale.setScalar(gSc);
          const gAlpha = lc.indicatorOp * dimMul;
          globeRig.globeBaseMat.uniforms.uTime.value = ${clear ? 'motion.orbit' : 't'};
          globeRig.globeBaseMat.uniforms.uAlpha.value = gAlpha;
          globeRig.globeGlowMat.uniforms.uTime.value = ${clear ? 'motion.orbit' : 't'};
          globeRig.globeGlowMat.uniforms.uAlpha.value = gAlpha;
        }
      }
      if (heartRig && TIMELINE_CFG.showLikes) {
        const cx = geom.heartBaseX;
        const cy = geom.heartBaseY + lkShiftY;
        const pos = threeCtx.toWorld(cx, cy, 0);
        const vis = lc.plateOp > 0.01;
        heartRig.heartBaseRoot.visible = vis;
        heartRig.heartGlowRoot.visible = vis;
        if (vis) {
          ${clear ? "const pulse = 1 + .103 * motion.tap;" : "const tapCycle = (t % 0.38) / 0.38;\n          const pulse = tapCycle < 0.32 ? (1 + 0.12 * Math.sin((tapCycle / 0.32) * Math.PI)) : 1;"}
          const lifeSc = 0.88 + 0.12 * lc.plateOp;
          heartRig.heartBaseRoot.position.copy(pos);
          heartRig.heartGlowRoot.position.copy(pos);${clear ? "\n          cueFX.lift(t, heartRig, threeCtx, lc.contentOp * dimMul, motion);" : ''}
          heartRig.heartBaseRoot.scale.setScalar(lifeSc);
          heartRig.heartGlowRoot.scale.setScalar(lifeSc);

          // Gentle +/-10deg breathing tilt (never spins wildly!)
          const rx = Math.sin(t * 1.5) * 0.07;
          const ry = ${clear ? "Math.sin(t * 1.89) * .22 + .11 * motion.tap" : "Math.sin(t * 1.35) * 0.17"};
          const rz = Math.cos(t * 1.1) * 0.04;
          heartRig.heartBaseMesh.rotation.set(rx, ry, rz);
          heartRig.heartGlowMesh.rotation.set(rx, ry, rz);
          heartRig.heartBaseMesh.scale.setScalar(pulse);
          heartRig.heartGlowMesh.scale.setScalar(pulse);
          heartRig.heartCoreMat.uniforms.uTime.value = t;
          heartRig.heartCoreMat.uniforms.uOpacity.value = 0.94 * lc.plateOp * dimMul;
          heartRig.heartGlowMat.uniforms.uTime.value = t;
          heartRig.heartGlowMat.uniforms.uOpacity.value = 0.42 * lc.plateOp * dimMul;
          heartRig.haloRose.material.uniforms.uAlpha.value = (0.44 + 0.16 * (pulse - 1) * 8) * lc.plateOp * dimMul;
        }
      }
      threeCtx.renderFrame(t, lc.plateOp * dimMul, []);
    } else if (RENDER_PASS !== 'base') {
      fxDirty = true;
      paintParticles(fxCtx, t, lc.plateOp * dimMul, []);
    }
  }
};
${clear ? 'const drawOptics = initClearOptics(winEls);\n' : ''}window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic private system bar / national fortune counter / score ticker / crimson warning pod.
 */
export function renderSysBarPage(cfg) {
  const { W, H, isVertical } = resolveHudViewport(cfg);
  const sysBarBaseTuning = {
    glowIntensity: 1.18,
    backdropBlurPx: 10,
    plateBgAlpha: 0.42,
    edgeHairlineAlpha: 0.88,
    perspectivePx: 1400,
    tiltYDeg: 1.8,
    tiltXDeg: 0,
    floatAmpPx: 0,
    chromaOffsetPx: 0,
    rimSweepIntensity: 0,
    particleDensity: 0,
    collapseDurationSec: 0.28,
  };
  const tuning = resolveHudTuning({ ...sysBarBaseTuning, ...(cfg.tuning || {}) });
  const normalTheme = resolveHudTheme(cfg.theme, 'cyan');
  const warnTheme = resolveHudTheme(cfg.warnTheme, 'crimson');
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    codeTag: cfg.codeTag ?? '系统状态',
    warnCodeTag: cfg.warnCodeTag ?? '系统高危预警',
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
<link rel="modulepreload" href="vendor/three.module.js">
<style>${buildThemeCssVars(normalTheme, tuning)}${buildSharedStyleHead(W, H)}
.sys-stage {
  position: fixed;
  top: ${isVertical ? 156 : 34}px;
  right: ${isVertical ? 36 : 48}px;
  max-width: ${W - (isVertical ? 72 : 96)}px;
  z-index: 12;
  perspective: var(--hud-persp);
  transform-style: preserve-3d;
  pointer-events: none;
}
.sys-bar {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 18px;
  min-height: 88px;
  padding: 14px 28px 18px 24px;
  transform-origin: right center;
  will-change: transform, opacity;
  opacity: 0;
}
.sys-bar .plate-bg {
  clip-path: polygon(11px 0, calc(100% - 11px) 0, 100% 11px, 100% calc(100% - 11px), calc(100% - 11px) 100%, 11px 100%, 0 calc(100% - 11px), 0 11px);
  background:
    linear-gradient(118deg, transparent 10%, rgba(196, 248, 255, 0.10) 26%, rgba(216, 252, 255, 0.03) 42%, transparent 56%),
    linear-gradient(135deg, rgba(${normalTheme.plateTopRgb}, 0.56) 0%, rgba(${normalTheme.plateMidRgb}, 0.42) 60%, rgba(${normalTheme.plateDeepRgb}, 0.34) 100%);
  box-shadow: inset 0 1px 0 rgba(196, 248, 255, 0.22), inset 0 -1px 0 rgba(0, 14, 28, 0.32);
}
.sys-bar .plate-frame-svg {
  inset: -12px;
  width: calc(100% + 24px);
  height: calc(100% + 24px);
}
.sys-bar.warn {
  --plate-top: rgba(${warnTheme.plateTopRgb}, 0.64);
  --plate-mid: rgba(${warnTheme.plateMidRgb}, 0.48);
  --plate-deep: rgba(${warnTheme.plateDeepRgb}, 0.38);
  --accent-hex: ${warnTheme.accentHex};
  --accent-rgb: ${warnTheme.accentRgb};
  --glow-core-rgb: ${warnTheme.glowCoreRgb};
  --glow-outer-rgb: ${warnTheme.glowOuterRgb};
  --secondary-rgb: ${warnTheme.secondaryRgb};
  --highlight-hex: ${warnTheme.highlightHex};
  --highlight-rgb: ${warnTheme.highlightRgb};
}
.sys-bar.warn .plate-bg {
  background:
    linear-gradient(118deg, transparent 10%, rgba(255, 176, 188, 0.11) 26%, rgba(255, 204, 210, 0.03) 42%, transparent 56%),
    linear-gradient(135deg, rgba(${warnTheme.plateTopRgb}, 0.64) 0%, rgba(${warnTheme.plateMidRgb}, 0.48) 60%, rgba(${warnTheme.plateDeepRgb}, 0.38) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 188, 198, 0.24), inset 0 -1px 0 rgba(20, 2, 8, 0.36);
}
.sys-icon-slot {
  position: relative; width: 44px; height: 44px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.sys-copy { display: inline-flex; flex-direction: column; gap: 3px; }
.sys-bar .micro-tag {
  font-size: 15px; font-weight: 800; letter-spacing: 0.12em;
  color: rgba(var(--secondary-rgb), 0.88);
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.92);
}
.sys-bar.warn .micro-tag {
  color: rgba(255, 186, 194, 0.92);
}
.sys-txt {
  color: #f4fcff; font-size: 30px; font-weight: 800;
  letter-spacing: 0.05em; line-height: 1.15;
  text-shadow: 0 2px 8px rgba(0, 6, 14, 0.96);
  white-space: nowrap;
}
.sys-val-wrap {
  position: relative; display: inline-flex; align-items: center; margin-left: 12px;
  transform-origin: center center;
}
.sys-val {
  color: rgba(var(--highlight-rgb), var(--hud-primary-alpha)); font-size: 46px; font-weight: 900;
  line-height: 1; font-variant-numeric: tabular-nums; letter-spacing: 0.02em;
  text-shadow:
    0 0 12px rgba(var(--glow-outer-rgb), 0.34),
    0 2px 9px rgba(0, 6, 14, 0.96);
}
.sys-val-glow {
  position: absolute; inset: 0; color: rgba(var(--highlight-rgb), 0.56);
  font-size: 46px; font-weight: 900; line-height: 1;
  font-variant-numeric: tabular-nums; letter-spacing: 0.02em;
  filter: blur(6px); pointer-events: none;
}
.sys-energy-track {
  position: absolute; left: 24px; right: 24px; bottom: 6px; height: 3px;
  background: rgba(var(--accent-rgb), 0.18); border-radius: 2px; overflow: hidden; z-index: 3;
}
.sys-energy-fill {
  height: 100%; width: 0%;
  border-radius: 2px;
  background: linear-gradient(90deg, rgba(var(--glow-outer-rgb), 0.55), rgba(var(--glow-core-rgb), 0.95), #ffffff);
}
.sys-bar.warn .sys-energy-fill {
  background: linear-gradient(90deg, rgba(224, 30, 56, 0.55), #ff3854 78%, #ffd898 100%);
}
.sys-lock-flash {
  position: absolute; inset: 0; pointer-events: none; opacity: 0; z-index: 5;
  clip-path: polygon(11px 0, calc(100% - 11px) 0, 100% 11px, 100% calc(100% - 11px), calc(100% - 11px) 100%, 11px 100%, 0 calc(100% - 11px), 0 11px);
  background: radial-gradient(ellipse at 82% 50%, rgba(var(--highlight-rgb), 0.52) 0%, rgba(var(--glow-core-rgb), 0.18) 48%, transparent 76%);
}
</style>
</head>
<body>
<div class="sys-stage">
  <div id="sysBar" class="sys-bar holo-plate-surface">
    <div class="plate-bg abs-layer base-only"></div>
    <svg id="sysFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
    <div id="sysLockFlash" class="sys-lock-flash abs-layer glow-only"></div>
    <span id="sysIconSlot" class="sys-icon-slot">
      <!-- Normal mode: rotating glacial crystal diamond node (2D fallback when WebGL unavailable) -->
      <svg id="iconNormal" class="base-box-hide fallback-2d-icon" width="44" height="44" viewBox="0 0 44 44" fill="none">
        <circle cx="22" cy="22" r="17" stroke="rgba(${normalTheme.accentRgb},0.56)" stroke-width="1.3" stroke-dasharray="12 6"/>
        <g id="diamondSpin" style="transform-origin:22px 22px;">
          <polygon points="22,6 34,22 22,38 10,22" fill="rgba(8,36,74,0.82)" stroke="rgba(${normalTheme.glowCoreRgb},0.96)" stroke-width="1.6"/>
          <polygon points="22,14 28.5,22 22,30 15.5,22" fill="rgba(235,253,255,0.92)"/>
        </g>
      </svg>
      <!-- Warn mode: crimson warning triangle + 4 corner lock brackets (2D fallback when WebGL unavailable) -->
      <svg id="iconWarn" class="base-box-hide fallback-2d-icon" width="44" height="44" viewBox="0 0 44 44" fill="none" style="display:none;">
        <g id="warnLockBrackets" stroke="rgba(${warnTheme.glowCoreRgb},0.94)" stroke-width="1.6" style="transform-origin:22px 22px;">
          <path d="M 4 12 L 4 4 L 12 4"/>
          <path d="M 32 4 L 40 4 L 40 12"/>
          <path d="M 40 32 L 40 40 L 32 40"/>
          <path d="M 12 40 L 4 40 L 4 32"/>
        </g>
        <g id="warnTri">
          <path d="M 22 9 L 35.5 33 L 8.5 33 Z" fill="rgba(48,8,18,0.84)" stroke="#ff3c58" stroke-width="1.8" stroke-linejoin="round"/>
          <line x1="22" y1="16.5" x2="22" y2="25" stroke="#fff0dc" stroke-width="2.4" stroke-linecap="round"/>
          <circle cx="22" cy="29.2" r="1.5" fill="#fff0dc"/>
        </g>
      </svg>
    </span>
    <span id="sysContent" style="display:inline-flex;align-items:center;">
      <span class="sys-copy">
        <span id="sysCode" class="micro-tag base-only"></span>
        <span id="sysTxt" class="sys-txt base-text-hide"></span>
      </span>
      <span id="sysValWrap" class="sys-val-wrap">
        <span id="sysVal" class="sys-val num-tabular base-text-hide"></span>
        <span id="sysValGlow" class="sys-val-glow num-tabular glow-only"></span>
      </span>
    </span>
    <div id="sysEnergyTrack" class="sys-energy-track abs-layer base-box-hide"><div id="sysEnergyFill" class="sys-energy-fill"></div></div>
  </div>
</div>
<canvas id="threeFxCanvas" width="${W}" height="${H}"></canvas>
<canvas id="fxGlowCanvas" width="${W}" height="${H}"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const bar = document.getElementById('sysBar');
const frameSvg = document.getElementById('sysFrameSvg');
const lockFlash = document.getElementById('sysLockFlash');
const iconSlot = document.getElementById('sysIconSlot');
const iconNormal = document.getElementById('iconNormal');
const iconWarn = document.getElementById('iconWarn');
const diamondSpin = document.getElementById('diamondSpin');
const warnLockBrackets = document.getElementById('warnLockBrackets');
const warnTri = document.getElementById('warnTri');
const sysContent = document.getElementById('sysContent');
const codeEl = document.getElementById('sysCode');
const txt = document.getElementById('sysTxt');
const valWrap = document.getElementById('sysValWrap');
const valEl = document.getElementById('sysVal');
const valGlowEl = document.getElementById('sysValGlow');
const energyFill = document.getElementById('sysEnergyFill');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

let lastLayoutSig = '';
function syncSysFrame(isWarn) {
  const th = isWarn ? TIMELINE_CFG.warnTheme : TIMELINE_CFG.normalTheme;
  const sig = \`\${isWarn ? 'w' : 'n'}:\${bar.offsetWidth}x\${bar.offsetHeight}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncOctPlateFrame(bar, frameSvg, {
    id: isWarn ? 'sbw' : 'sbn',
    corner: 11,
    slantSide: 'left',
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    accentRgb: th.accentRgb,
    glowCoreRgb: th.glowCoreRgb,
    glowOuterRgb: th.glowOuterRgb,
  });
}

// Analytic GLSL 3D Hologram Emblem Shader for sys_bar (pixel-exact SDF triangle/diamond + corner lock brackets at z=0)
let threeCtx = null;
let sysRig = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed + 101,
  density: 0,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.normalTheme.particleRgb,
  altRgb: TIMELINE_CFG.warnTheme.particleRgb,
  zones: [{ x: ${Math.max(0, W - 560)}, y: ${isVertical ? 144 : 22}, w: ${Math.min(520, W - 64)}, h: 110 }],
  pass: RENDER_PASS,
}).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup } = eng;

  const sysEmblemVert = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}',
  ].join('\\n');

  const sysEmblemFrag = [
    'uniform float uTime;',
    'uniform float uAlpha;',
    'uniform float uWarn;',
    'uniform float uEntry;',
    'uniform float uPass;',
    'uniform vec3 uNormAccent;',
    'uniform vec3 uNormCore;',
    'uniform vec3 uWarnAccent;',
    'uniform vec3 uWarnCore;',
    'varying vec2 vUv;',
    'vec2 rot2(vec2 v, float a) {',
    '  float c = cos(a), s = sin(a);',
    '  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);',
    '}',
    'float sdTri(vec2 p, float r) {',
    '  const float k = 1.7320508;',
    '  p.x = abs(p.x) - r;',
    '  p.y = p.y + r / k;',
    '  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) * 0.5;',
    '  p.x -= clamp(p.x, -2.0 * r, 0.0);',
    '  return -length(p) * sign(p.y);',
    '}',
    'float evalBrackets(vec2 ap, float bOff, float arm, float thick) {',
    '  float dH = length(ap - vec2(clamp(ap.x, bOff - arm, bOff), bOff)) - thick;',
    '  float dV = length(ap - vec2(bOff, clamp(ap.y, bOff - arm, bOff))) - thick;',
    '  return 1.0 - smoothstep(0.0, 0.80, min(dH, dV));',
    '}',
    'void main() {',
    '  vec2 p = (vUv - 0.5) * 54.0;',
    '  float quadFade = smoothstep(26.2, 23.4, length(p));',
    '  if (quadFade <= 0.001 || uAlpha <= 0.001) discard;',
    '  vec2 ap = abs(p);',
    '  if (uWarn > 0.5) {',
    '    vec2 pt = p - vec2(0.0, -2.5);',
    '    float dTri = sdTri(pt, 11.2) - 1.4;',
    '    float fillMask = smoothstep(0.65, -0.85, dTri);',
    '    float rimMask = 1.0 - smoothstep(0.45, 1.35, abs(dTri));',
    '    float rimGlow = exp(-dTri * dTri / 5.2);',
    '    float dDot = length(pt - vec2(0.0, -4.6)) - 1.38;',
    '    float dBar = length(pt - vec2(0.0, clamp(pt.y, -1.6, 4.4))) - 1.25;',
    '    float excl = smoothstep(0.60, -0.45, min(dBar, dDot));',
    '    float bOff = mix(18.5, 15.5, uEntry);',
    '    float brk = evalBrackets(ap, bOff, 5.4, 0.62);',
    '    float brkPulse = 0.78 + 0.22 * sin(uTime * 5.0);',
    '    if (uPass < 0.5) {',
    '      float grad = clamp((pt.y + 9.0) / 21.0, 0.0, 1.0);',
    '      vec3 bodyCol = mix(vec3(0.165, 0.024, 0.063), vec3(0.322, 0.043, 0.102), grad);',
    '      vec3 col = bodyCol;',
    '      float a = fillMask * 0.84;',
    '      col = mix(col, vec3(1.0, 0.235, 0.345), rimMask);',
    '      a = max(a, rimMask * 0.96);',
    '      col = mix(col, vec3(1.0, 0.941, 0.863), excl);',
    '      a = max(a, excl);',
    '      vec3 brkCol = mix(uWarnAccent, uWarnCore, 0.55);',
    '      col = mix(col, brkCol, brk * brkPulse);',
    '      a = max(a, brk * brkPulse * 0.92);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    } else {',
    '      vec3 col = vec3(1.0, 0.16, 0.28) * (rimGlow * 0.42 + brk * brkPulse * 0.18);',
    '      col += vec3(1.0, 0.92, 0.82) * excl * 0.20;',
    '      float a = clamp(rimGlow * 0.42 + brk * brkPulse * 0.18 + excl * 0.20, 0.0, 1.0);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    }',
    '  } else {',
    '    vec2 dp = rot2(p, uTime * 0.42);',
    '    float dDiam = (abs(dp.x) + abs(dp.y)) * 0.70710678 - 10.4;',
    '    float dInner = (abs(dp.x) + abs(dp.y)) * 0.70710678 - 4.6;',
    '    float fillMask = smoothstep(0.65, -0.85, dDiam);',
    '    float rimMask = 1.0 - smoothstep(0.42, 1.28, abs(dDiam));',
    '    float rimGlow = exp(-dDiam * dDiam / 4.8);',
    '    float facetPulse = 0.65 + 0.35 * sin(uTime * 2.8);',
    '    float innerFacet = smoothstep(0.60, -0.60, dInner) * facetPulse;',
    '    float r = length(p);',
    '    float ang = atan(p.y, p.x) - uTime * 0.9;',
    '    float arcGap = smoothstep(0.25, 0.75, abs(sin(ang * 1.5)));',
    '    float outerArc = (1.0 - smoothstep(0.32, 1.05, abs(r - 15.8))) * arcGap * 0.68;',
    '    float bOff = mix(19.0, 16.2, uEntry);',
    '    float brk = evalBrackets(ap, bOff, 4.2, 0.52) * 0.78;',
    '    if (uPass < 0.5) {',
    '      float grad = clamp((dp.y + 11.0) / 22.0, 0.0, 1.0);',
    '      vec3 bodyCol = mix(vec3(0.031, 0.141, 0.290), mix(uNormAccent, vec3(0.071, 0.314, 0.541), 0.72), grad);',
    '      vec3 col = bodyCol;',
    '      float a = fillMask * 0.80;',
    '      col = mix(col, mix(uNormAccent, uNormCore, 0.55), rimMask);',
    '      a = max(a, rimMask * 0.95);',
    '      col = mix(col, mix(uNormCore, vec3(0.95, 0.99, 1.0), 0.5), innerFacet * 0.85);',
    '      a = max(a, innerFacet * 0.85);',
    '      col = mix(col, uNormAccent, max(outerArc, brk));',
    '      a = max(a, max(outerArc, brk));',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    } else {',
    '      vec3 col = uNormAccent * (rimGlow * 0.34 + outerArc * 0.24 + brk * 0.16);',
    '      col += uNormCore * innerFacet * 0.22;',
    '      float a = clamp(rimGlow * 0.34 + outerArc * 0.24 + brk * 0.16 + innerFacet * 0.22, 0.0, 1.0);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    }',
    '  }',
    '}',
  ].join('\\n');

  const normAccentCol = new THREE.Color(TIMELINE_CFG.normalTheme.accentHex);
  const normCoreCol = new THREE.Color(TIMELINE_CFG.normalTheme.highlightHex);
  const warnAccentCol = new THREE.Color(TIMELINE_CFG.warnTheme.accentHex);
  const warnCoreCol = new THREE.Color(TIMELINE_CFG.warnTheme.highlightHex);

  const mkSysMat = (passVal, additive) => new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 1 },
      uWarn: { value: 0 },
      uEntry: { value: 1 },
      uPass: { value: passVal },
      uNormAccent: { value: normAccentCol },
      uNormCore: { value: normCoreCol },
      uWarnAccent: { value: warnAccentCol },
      uWarnCore: { value: warnCoreCol },
    },
    vertexShader: sysEmblemVert,
    fragmentShader: sysEmblemFrag,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  const quadGeo = new THREE.PlaneGeometry(54, 54);
  const sysBaseMat = mkSysMat(0.0, false);
  const sysGlowMat = mkSysMat(1.0, true);
  const sysBaseQuad = new THREE.Mesh(quadGeo, sysBaseMat);
  const sysGlowQuad = new THREE.Mesh(quadGeo, sysGlowMat);
  sysBaseQuad.renderOrder = 1;
  sysGlowQuad.renderOrder = 2;
  const sysBaseRoot = new THREE.Group();
  const sysGlowRoot = new THREE.Group();
  sysBaseRoot.add(sysBaseQuad);
  sysGlowRoot.add(sysGlowQuad);
  baseGroup.add(sysBaseRoot);
  glowGroup.add(sysGlowRoot);

  sysRig = { sysBaseRoot, sysGlowRoot, sysBaseMat, sysGlowMat };
});

const fontReady = document.fonts.load('800 30px VerifiedNotoSC').then(() => {
  lastLayoutSig = '';
});
let sysWasActive = true;
window.film = {
  duration: TIMELINE_CFG.duration,
  width: ${W},
  height: ${H},
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t >= c.start - 1e-5 && t < c.end - 1e-5) { active = c; break; }
    }
    if (!active) {
      if (sysWasActive) {
        sysWasActive = false;
        bar.style.opacity = '0';
        if (threeCtx) {
          if (sysRig) { sysRig.sysBaseRoot.visible = sysRig.sysGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
        if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, ${W}, ${H});
      }
      return;
    }

    const lc = computeLifecycle(t, active.start, active.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: 0,
      collapseDur: T.collapseDurationSec,
      skipExpand: true,
      skipCollapse: true,
    });

    if (!lc.active) {
      if (sysWasActive) {
        sysWasActive = false;
        bar.style.opacity = '0';
        if (threeCtx) {
          if (sysRig) { sysRig.sysBaseRoot.visible = sysRig.sysGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
        if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, ${W}, ${H});
      }
      return;
    }
    sysWasActive = true;

    const isWarn = active.variant === 'warn';
    bar.classList.toggle('warn', isWarn);
    iconNormal.style.display = isWarn ? 'none' : 'block';
    iconWarn.style.display = isWarn ? 'block' : 'none';
    const nextCode = active.codeTag !== undefined
      ? active.codeTag
      : (isWarn ? TIMELINE_CFG.warnCodeTag : TIMELINE_CFG.codeTag);
    codeEl.textContent = nextCode || '';
    codeEl.style.display = nextCode ? '' : 'none';
    txt.textContent = active.text || '';

    // 2D fallback animation when WebGL unavailable
    const dtIn = t - active.start;
    const dtOut = active.end - t;
    const entryLockP = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.26));
    if (isWarn) {
      warnTri.style.opacity = (0.78 + 0.22 * Math.sin(t * 5.0)).toFixed(2);
      const brkSc = 1.15 - 0.15 * entryLockP;
      warnLockBrackets.style.transform = \`scale(\${brkSc.toFixed(3)})\`;
    } else {
      diamondSpin.style.transform = \`rotate(\${((t * 42) % 360).toFixed(1)}deg)\`;
    }

    // Value ticker + semantic energy progress rail + clean subtle settle flash
    let lockFlashOp = 0;
    let valScale = 1;
    let valGlowOp = 0.28;
    if (Number.isFinite(active.fromValue) && Number.isFinite(active.toValue)) {
      const delay = Number.isFinite(Number(active.animDelay)) ? Math.max(0, Number(active.animDelay)) : 0.12;
      const dur = Math.max(0.1, Number(active.animDur ?? (active.end - active.start) * 0.45));
      const rawP = clamp01((t - active.start - delay) / dur);
      const deltaAbs = Math.abs(active.toValue - active.fromValue);
      const p = deltaAbs <= 5 ? rawP : easeDamped(rawP);
      const cur = Math.round(active.fromValue + (active.toValue - active.fromValue) * p);
      const formatted = \`\${cur}\${active.unit || ''}\`;
      const maxLen = Math.max(
        \`\${Math.round(active.fromValue)}\${active.unit || ''}\`.length,
        \`\${Math.round(active.toValue)}\${active.unit || ''}\`.length,
      );
      valWrap.style.display = 'inline-flex';
      valWrap.style.minWidth = \`\${Math.max(3, maxLen) * 28}px\`;
      valWrap.style.justifyContent = 'flex-end';
      valEl.textContent = formatted;
      valEl.style.display = 'inline';
      valGlowEl.textContent = formatted;
      valGlowEl.style.display = 'inline';

      // Semantic progress: drain smoothly on value drop/penalty, fill smoothly on value gain
      const isDrop = active.toValue < active.fromValue;
      const pct = isDrop ? (86 - p * 28) : (22 + p * 70);
      energyFill.style.width = \`\${pct.toFixed(1)}%\`;

      const lockAt = active.start + delay + dur;
      const dtLock = t - lockAt;
      if (dtLock >= 0 && dtLock <= 0.34) {
        const lp = dtLock / 0.34;
        const pulse = Math.sin(lp * Math.PI);
        valScale = 1 + 0.09 * pulse;
        lockFlashOp = pulse * 0.48;
        valGlowOp = 0.28 + 0.48 * pulse;
      }
      valWrap.style.transform = \`scale(\${valScale.toFixed(3)})\`;
      valGlowEl.style.opacity = valGlowOp.toFixed(2);
    } else {
      valWrap.style.display = 'none';
      valWrap.style.transform = 'scale(1)';
      valEl.textContent = '';
      valEl.style.display = 'none';
      valGlowEl.textContent = '';
      valGlowEl.style.display = 'none';
      energyFill.style.width = (56 + 14 * Math.sin(t * 2.1)).toFixed(1) + '%';
    }

    syncSysFrame(isWarn);

    // Clean unified slide-in / fade-in and retract / dissolve exit (zero squashing, zero clip slice, zero snow bursts)
    const outDur = Math.min(T.collapseDurationSec, Math.max(0.14, (active.end - active.start) * 0.26));
    const inOp = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.20));
    const outP = active.skipCollapse ? 0 : easeInCubic(clamp01((outDur - dtOut) / outDur));
    const cardOp = clamp01(inOp * (1 - outP));
    const shiftX = (active.skipExpand ? 0 : (1 - entryLockP) * 32) + outP * 22;

    bar.style.opacity = cardOp.toFixed(3);
    bar.style.transform = \`translate3d(\${shiftX.toFixed(1)}px, 0, 0) rotateY(\${(-T.tiltYDeg).toFixed(2)}deg)\`;
    iconSlot.style.opacity = '1';
    sysContent.style.opacity = '1';
    sysContent.style.transform = 'none';
    lockFlash.style.opacity = lockFlashOp.toFixed(3);

    if (threeCtx && sysRig) {
      const r = iconSlot.getBoundingClientRect();
      const ix = r.width > 4 ? (r.left + r.width * 0.5) : (${W - (isVertical ? 36 : 48)} - bar.offsetWidth + 46);
      const iy = r.height > 4 ? (r.top + r.height * 0.5) : ${isVertical ? 200 : 78};
      const pos = threeCtx.toWorld(ix, iy, 0);
      const vis = cardOp > 0.01;
      sysRig.sysBaseRoot.visible = vis;
      sysRig.sysGlowRoot.visible = vis;
      if (vis) {
        sysRig.sysBaseRoot.position.copy(pos);
        sysRig.sysGlowRoot.position.copy(pos);
        const wFlag = isWarn ? 1.0 : 0.0;
        sysRig.sysBaseMat.uniforms.uTime.value = t;
        sysRig.sysBaseMat.uniforms.uAlpha.value = cardOp;
        sysRig.sysBaseMat.uniforms.uWarn.value = wFlag;
        sysRig.sysBaseMat.uniforms.uEntry.value = entryLockP;
        sysRig.sysGlowMat.uniforms.uTime.value = t;
        sysRig.sysGlowMat.uniforms.uAlpha.value = cardOp;
        sysRig.sysGlowMat.uniforms.uWarn.value = wFlag;
        sysRig.sysGlowMat.uniforms.uEntry.value = entryLockP;
      }
      threeCtx.renderFrame(t, 0, []);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic location / time / character corner badge with open L-rail, feathered smoked glass,
 * semantic Chinese sub-labels, and pixel-exact GLSL holographic emblem at z=0.
 */
export function renderLocBadgePage(cfg) {
  const { W, H, isVertical } = resolveHudViewport(cfg);
  const clear = clearHud(cfg, W, H, false);
  const locBadgeBaseTuning = {
    glowIntensity: 1.20,
    backdropBlurPx: 10,
    plateBgAlpha: 0.56,
    edgeHairlineAlpha: 0.92,
    perspectivePx: 1400,
    tiltYDeg: 1.8,
    tiltXDeg: 0,
    floatAmpPx: 0,
    chromaOffsetPx: 0,
    rimSweepPeriodSec: 4.2,
    rimSweepIntensity: 0.26,
    particleDensity: 0,
    collapseDurationSec: 0.26,
  };
  const tuning = resolveHudTuning({ ...locBadgeBaseTuning, ...(clear && CLEAR_TUNING), ...(cfg.tuning || {}) });
  const theme = resolveHudTheme(cfg.theme, 'glacial');
  const normalizeSubLabel = (raw) => {
    if (raw === undefined || raw === null) return null;
    const trimmed = String(raw).trim();
    if (trimmed === 'LOC.PIN // TELEMETRY') return null;
    return trimmed;
  };
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    subLabel: normalizeSubLabel(cfg.subLabel),
    cues: Array.isArray(cfg.cues)
      ? cfg.cues.map(c => ({
        ...c,
        ...(c && c.subLabel !== undefined ? { subLabel: normalizeSubLabel(c.subLabel) } : {}),
      }))
      : [],
    tuning,
    theme,
    ...clear?.data,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${clear?.meta ?? ''}<link rel="modulepreload" href="vendor/three.module.js">
<style>${buildThemeCssVars(theme, tuning)}${buildSharedStyleHead(W, H)}
/* loc_badge combined preview: disable iframe backdrop-filter & mix-blend-mode:screen to prevent Windows D3D11 DirectComposition MPO flicker over hardware <video> (1080p frosted glass & bloom are composited by FFmpeg dual-pass) */
html[data-pass="combined"] .plate-bg {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="combined"] .glow-only,
html[data-pass="combined"] #fxGlowCanvas {
  mix-blend-mode: normal !important;
}
html[data-pass="combined"] #threeFxCanvas {
  display: none !important;
}
.loc-stage {
  position: fixed;
  top: ${isVertical ? 156 : 32}px;
  left: ${isVertical ? 36 : 50}px;
  z-index: 12;
  pointer-events: none;
}
.loc-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 15px;
  min-height: 74px;
  padding: 11px 40px 14px 18px;
  transform-origin: left center;
  will-change: transform, opacity;
  opacity: 0;
}
.loc-badge.single-line {
  min-height: 64px;
  padding: 10px 40px 12px 18px;
}
.loc-badge .plate-bg {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 10px 100%, 0 calc(100% - 10px));
  background:
    linear-gradient(118deg, transparent 10%, rgba(190, 248, 255, 0.085) 26%, rgba(210, 252, 255, 0.025) 42%, transparent 56%),
    linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.66) 0%, rgba(${theme.plateMidRgb}, 0.54) 76%, rgba(${theme.plateDeepRgb}, 0.24) 92%, transparent 100%);
  box-shadow: inset 0 1px 0 rgba(192, 248, 255, 0.14);
  mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
}
.loc-reticle-slot {
  position: relative; width: 42px; height: 42px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.loc-copy { display: inline-flex; flex-direction: column; gap: 3px; }
.loc-badge .micro-tag {
  font-size: 14px; font-weight: 700; letter-spacing: 0.14em; line-height: 1.1;
  color: rgba(var(--secondary-rgb), 0.86);
  text-shadow: 0 1px 4px rgba(0, 6, 14, 0.92);
}
.loc-text {
  color: rgba(244, 253, 255, var(--hud-primary-alpha)); font-size: 28px; font-weight: 800;
  letter-spacing: 0.06em; line-height: 1.15; white-space: nowrap;
  text-shadow:
    0 0 10px rgba(var(--glow-outer-rgb), 0.28),
    0 2px 7px rgba(0, 6, 14, 0.96);
}
${clear?.css ?? ''}</style>
</head>
<body>
<div class="loc-stage">
  <div id="locBadge" class="loc-badge holo-plate-surface">
    <div class="plate-bg abs-layer base-only"></div>
    <svg id="locFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
    <span id="locReticleSlot" class="loc-reticle-slot">
      <svg class="base-box-hide fallback-2d-icon" width="42" height="42" viewBox="0 0 42 42" fill="none">
        <g id="reticleOuter" style="transform-origin:21px 21px;">
          <circle cx="21" cy="21" r="16.5" stroke="rgba(${theme.accentRgb},0.78)" stroke-width="1.3" stroke-dasharray="14 6 4 6"/>
        </g>
        <g id="reticleInner" style="transform-origin:21px 21px;">
          <path d="M 21 9 A 12 12 0 0 1 33 21" stroke="rgba(${theme.signalRgb},0.94)" stroke-width="2.0" stroke-linecap="round"/>
          <path d="M 21 33 A 12 12 0 0 1 9 21" stroke="rgba(${theme.glowCoreRgb},0.68)" stroke-width="1.3" stroke-linecap="round"/>
        </g>
        <line x1="21" y1="12.5" x2="21" y2="16.5" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="21" y1="25.5" x2="21" y2="29.5" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="12.5" y1="21" x2="16.5" y2="21" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="25.5" y1="21" x2="29.5" y2="21" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <circle id="reticleCore" cx="21" cy="21" r="2.5" fill="#eefdff"/>
      </svg>
    </span>
    <span id="locCopy" class="loc-copy">
      <span id="locSub" class="micro-tag base-only"></span>
      <span id="locText" class="loc-text base-text-hide"></span>
    </span>
  </div>
</div>
<canvas id="threeFxCanvas" width="${W}" height="${H}"></canvas>
<canvas id="fxGlowCanvas" width="${W}" height="${H}"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;${clear?.runtime ?? ''}
const badge = document.getElementById('locBadge');
const frameSvg = document.getElementById('locFrameSvg');
const reticleSlot = document.getElementById('locReticleSlot');
const reticleOuter = document.getElementById('reticleOuter');
const reticleInner = document.getElementById('reticleInner');
const reticleCore = document.getElementById('reticleCore');
const locCopy = document.getElementById('locCopy');
const locSub = document.getElementById('locSub');
const locText = document.getElementById('locText');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

const LOC_SUB_DEFAULTS = {
  location: '场景定位',
  time: '时间推进',
  person: '人物档案',
};
function inferLocKind(text, explicitKind) {
  if (explicitKind === 'location' || explicitKind === 'time' || explicitKind === 'person') {
    return explicitKind;
  }
  const s = String(text || '').trim();
  if (!/·/u.test(s) && /(?:小时|分钟|天|日|刻|片刻|不久|次日|翌日|同夜|凌晨|拂晓|清晨|午夜|傍晚|当晚|随后|之后|以后)后?$|^约.+后$/u.test(s)) {
    return 'time';
  }
  if (/(?:安置区|社区|小区|院落|大楼|大厦|中心|基地|指挥席|指挥部|实验室|研究院|旧居|大厅|会议室|冻林|雪林|森林|山洞|河岸|省|市|区|县|镇|村)$/u.test(s)) {
    return 'location';
  }
  if (/选手|身份/u.test(s)) {
    return 'person';
  }
  return 'location';
}
function rgbTripletToColor(THREE, rgbStr, fallbackHex) {
  const parts = String(rgbStr || '').split(',').map(v => Number(v.trim()));
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return new THREE.Color(parts[0] / 255, parts[1] / 255, parts[2] / 255);
  }
  return new THREE.Color(fallbackHex);
}

let lastLayoutSig = '';
let cachedReticlePos = { x: ${isVertical ? 75 : 89}, y: ${isVertical ? 192 : 68} };
function syncLocFrame() {
  const sig = \`\${badge.offsetWidth}x\${badge.offsetHeight}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncOpenCinemaFrame(badge, frameSvg, {
    id: 'locf',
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
  const stageTop = ${isVertical ? 156 : 32};
  const stageLeft = ${isVertical ? 36 : 50};
  if (reticleSlot.offsetWidth > 4) {
    cachedReticlePos = {
      x: stageLeft + reticleSlot.offsetLeft + reticleSlot.offsetWidth * 0.5,
      y: stageTop + reticleSlot.offsetTop + reticleSlot.offsetHeight * 0.5,
    };
  }
}

// Analytic GLSL SDF Holographic Emblem Shader at z=0 (location globe / time clock-dial / person lock crystal)
let threeCtx = null;
let locRig = null;
const threeReady = (RENDER_PASS === 'combined' ? Promise.resolve(null) : initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed + 303,
  density: 0,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  altRgb: TH.signalRgb,
  zones: [{ x: ${isVertical ? 32 : 42}, y: ${isVertical ? 144 : 22}, w: ${Math.min(540, W - 64)}, h: 104 }],
  pass: RENDER_PASS,
})).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup } = eng;

  const locEmblemVert = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}',
  ].join('\\n');

  const locEmblemFrag = [
    'uniform float uTime;',
    'uniform float uAlpha;',
    'uniform float uKind;',
    'uniform float uEntry;',
    'uniform float uPass;',
    'uniform vec3 uAccent;',
    'uniform vec3 uCore;',
    'uniform vec3 uSignal;',
    'varying vec2 vUv;',
    'vec2 rot2(vec2 v, float a) {',
    '  float c = cos(a), s = sin(a);',
    '  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);',
    '}',
    'vec3 rotY3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c*v.x + s*v.z, v.y, -s*v.x + c*v.z); }',
    'vec3 rotX3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, c*v.y - s*v.z, s*v.y + c*v.z); }',
    'vec3 rotZ3(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c*v.x - s*v.y, s*v.x + c*v.y, v.z); }',
    'vec3 planetToView(vec3 v, float t) { return rotZ3(rotX3(rotY3(v, t * 0.55), 0.30), -0.26); }',
    'float sphereArc(vec3 n, float signZ, vec3 mv, float off, vec2 p, float R, float nz) {',
    '  vec2 grad = (mv.xy - mv.z * signZ * (p / (R * max(0.24, nz)))) / R;',
    '  float distPx = abs(dot(n, mv) - off) / max(0.0001, length(grad));',
    '  return 1.0 - smoothstep(0.32, 1.05, distPx);',
    '}',
    'float evalGrid(vec3 n, float signZ, vec2 p, float R, float nz, float t) {',
    '  vec3 m1 = planetToView(vec3(1.0, 0.0, 0.0), t);',
    '  vec3 m2 = planetToView(vec3(0.5, 0.0, 0.8660254), t);',
    '  vec3 m3 = planetToView(vec3(-0.5, 0.0, 0.8660254), t);',
    '  vec3 eq = planetToView(vec3(0.0, 1.0, 0.0), t);',
    '  float g = 0.0;',
    '  g = max(g, sphereArc(n, signZ, m1, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, m2, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, m3, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, eq, 0.0, p, R, nz));',
    '  g = max(g, sphereArc(n, signZ, eq, 0.58, p, R, nz) * 0.72);',
    '  g = max(g, sphereArc(n, signZ, eq, -0.58, p, R, nz) * 0.72);',
    '  return g;',
    '}',
    'float ellipseDist(vec2 rp, float a, float b) {',
    '  float k0 = length(rp / vec2(a, b));',
    '  float k1 = length(rp / vec2(a * a, b * b));',
    '  return abs(k0 - 1.0) * max(k0, 0.25) / max(0.0001, k1);',
    '}',
    'float evalBrackets(vec2 ap, float bOff, float arm, float thick) {',
    '  float dH = length(ap - vec2(clamp(ap.x, bOff - arm, bOff), bOff)) - thick;',
    '  float dV = length(ap - vec2(bOff, clamp(ap.y, bOff - arm, bOff))) - thick;',
    '  return 1.0 - smoothstep(0.0, 0.78, min(dH, dV));',
    '}',
    'void main() {',
    '  vec2 p = (vUv - 0.5) * 48.0;',
    '  float r = length(p);',
    '  float quadFade = smoothstep(22.8, 20.2, r);',
    '  if (quadFade <= 0.001 || uAlpha <= 0.001) discard;',
    '  if (uKind < 0.5) {',
    '    float R = 11.4;',
    '    float sphereMask = smoothstep(R + 0.78, R - 0.62, r);',
    '    float rClamp = min(r, R - 0.001);',
    '    float nz = sqrt(max(0.0, 1.0 - (rClamp * rClamp) / (R * R)));',
    '    vec3 nFront = vec3(p / R, nz);',
    '    vec3 nBack = vec3(p / R, -nz);',
    '    float gridFront = evalGrid(nFront, 1.0, p, R, nz, uTime) * sphereMask;',
    '    float gridBack = evalGrid(nBack, -1.0, p, R, nz, uTime) * sphereMask;',
    '    float fresnel = pow(clamp(1.0 - nz, 0.0, 1.0), 2.3) * sphereMask;',
    '    float rimLine = (1.0 - smoothstep(0.32, 1.05, abs(r - R))) * 0.90;',
    '    float a1 = 15.8, b1 = 5.5, roll1 = -0.40;',
    '    vec2 rp1 = rot2(p, -roll1);',
    '    float dRing = ellipseDist(rp1, a1, b1);',
    '    float occ = rp1.y > 0.0 ? (1.0 - sphereMask * 0.88) : 1.0;',
    '    float ringBase = (1.0 - smoothstep(0.30, 1.05, dRing)) * occ;',
    '    float ringGlow = exp(-dRing * dRing / 3.4) * occ;',
    '    float rOuter = mix(19.6, 17.6, uEntry);',
    '    float ang = ${clear ? "atan(p.y, p.x) + uTime * 0.28 + 2.25 * uEntry" : "atan(p.y, p.x) + uTime * 0.55"};',
    '    float arcGap = smoothstep(0.24, 0.78, abs(sin(ang * 2.0)));',
    '    float outerArc = (1.0 - smoothstep(0.30, 0.95, abs(r - rOuter))) * arcGap * 0.76;',
    '    if (uPass < 0.5) {',
    '      vec3 body = mix(vec3(0.025, 0.110, 0.235), mix(uAccent, vec3(0.08, 0.36, 0.58), 0.55), fresnel);',
    '      vec3 col = body;',
    '      float a = sphereMask * 0.76;',
    '      float gAmt = clamp(gridFront * 0.84 + gridBack * 0.20, 0.0, 1.0);',
    '      col = mix(col, mix(uAccent, uCore, 0.45), gAmt);',
    '      a = max(a, gAmt * 0.92);',
    '      col = mix(col, uCore, rimLine);',
    '      a = max(a, rimLine * 0.94);',
    '      col = mix(col, mix(uSignal, uCore, 0.40), ringBase);',
    '      a = max(a, ringBase * 0.90);',
    '      col = mix(col, uAccent, outerArc);',
    '      a = max(a, outerArc * 0.85);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    } else {',
    '      float rimG = exp(-abs(r - R) * abs(r - R) / 3.4);',
    '      vec3 col = uAccent * (rimG * 0.28 + outerArc * 0.22 + gridFront * 0.18);',
    '      col += mix(uSignal, uCore, 0.4) * ringGlow * 0.26;',
    '      float a = clamp(rimG * 0.28 + outerArc * 0.22 + gridFront * 0.18 + ringGlow * 0.26, 0.0, 1.0);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    }',
    '  } else if (uKind < 1.5) {',
    '    float R = 12.4;',
    '    float faceMask = smoothstep(R + 0.75, R - 0.65, r);',
    '    float rimMask = 1.0 - smoothstep(0.32, 1.05, abs(r - R));',
    '    float ang = atan(p.y, p.x);',
    '    float tickAng = 1.0 - smoothstep(0.10, 0.24, abs(sin(ang * 6.0)));',
    '    float tickRad = smoothstep(8.7, 9.4, r) * smoothstep(11.6, 10.9, r);',
    '    float ticks = tickAng * tickRad * 0.78;',
    '    float aMin = ${clear ? "6.2831853 * uEntry;" : "uTime * 1.15;"}',
    '    vec2 dMinV = vec2(sin(aMin), cos(aMin));',
    '    float dMin = length(p - dMinV * clamp(dot(p, dMinV), 0.0, 8.2)) - 0.62;',
    '    float minHand = smoothstep(0.55, -0.45, dMin);',
    '    float aHr = ${clear ? "0.52359878 * (1.0 + uEntry);" : "uTime * 0.18 + 1.05;"}',
    '    vec2 dHrV = vec2(sin(aHr), cos(aHr));',
    '    float dHr = length(p - dHrV * clamp(dot(p, dHrV), 0.0, 5.2)) - 0.80;',
    '    float hrHand = smoothstep(0.55, -0.45, dHr);',
    '    float pivot = smoothstep(0.55, -0.45, length(p) - 1.50);',
    '    float rOuter = mix(19.6, 17.2, uEntry);',
    '    float arcGap = smoothstep(0.22, 0.78, abs(sin((ang - uTime * 0.90) * 1.5)));',
    '    float outerArc = (1.0 - smoothstep(0.30, 0.98, abs(r - rOuter))) * arcGap * 0.74;',
    '    if (uPass < 0.5) {',
    '      vec3 body = mix(vec3(0.025, 0.115, 0.240), uAccent * 0.34, clamp(r / R, 0.0, 1.0) * 0.65);',
    '      vec3 col = body;',
    '      float a = faceMask * 0.76;',
    '      col = mix(col, mix(uAccent, uCore, 0.45), max(rimMask, ticks));',
    '      a = max(a, max(rimMask * 0.94, ticks * 0.82));',
    '      col = mix(col, uSignal, outerArc);',
    '      a = max(a, outerArc * 0.86);',
    '      float hands = max(max(minHand, hrHand), pivot);',
    '      col = mix(col, uCore, hands);',
    '      a = max(a, hands * 0.98);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    } else {',
    '      float rimG = exp(-abs(r - R) * abs(r - R) / 3.4);',
    '      float hands = max(max(minHand, hrHand), pivot);',
    '      vec3 col = uAccent * (rimG * 0.28 + outerArc * 0.22) + uCore * hands * 0.24;',
    '      float a = clamp(rimG * 0.28 + outerArc * 0.22 + hands * 0.24, 0.0, 1.0);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    }',
    '  } else {',
    '    vec2 dp = rot2(p, uTime * 0.35);',
    '    float dDiam = (abs(dp.x) + abs(dp.y)) * 0.70710678 - 8.6;',
    '    float dInner = (abs(dp.x) + abs(dp.y)) * 0.70710678 - 3.8;',
    '    float fillMask = smoothstep(0.60, -0.75, dDiam);',
    '    float rimMask = 1.0 - smoothstep(0.35, 1.10, abs(dDiam));',
    '    float rimGlow = exp(-dDiam * dDiam / 4.2);',
    '    float innerFacet = smoothstep(0.55, -0.55, dInner) * (0.68 + 0.32 * sin(uTime * 2.6));',
    '    float ang = atan(p.y, p.x) - uTime * 0.75;',
    '    float arcGap = smoothstep(0.24, 0.76, abs(sin(ang * 2.0)));',
    '    float outerArc = (1.0 - smoothstep(0.30, 0.98, abs(r - 16.8))) * arcGap * 0.70;',
    '    float bOff = mix(17.5, 14.2, uEntry);',
    '    float brk = evalBrackets(abs(p), bOff, 3.8, 0.50) * 0.84;',
    '    if (uPass < 0.5) {',
    '      vec3 body = mix(vec3(0.030, 0.130, 0.270), uAccent * 0.52, clamp((dp.y + 9.0) / 18.0, 0.0, 1.0));',
    '      vec3 col = body;',
    '      float a = fillMask * 0.80;',
    '      col = mix(col, mix(uAccent, uCore, 0.55), rimMask);',
    '      a = max(a, rimMask * 0.95);',
    '      col = mix(col, mix(uCore, vec3(0.95, 0.99, 1.0), 0.5), innerFacet * 0.86);',
    '      a = max(a, innerFacet * 0.86);',
    '      col = mix(col, uSignal, max(outerArc, brk));',
    '      a = max(a, max(outerArc, brk));',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    } else {',
    '      vec3 col = uAccent * (rimGlow * 0.28 + outerArc * 0.20 + brk * 0.18) + uCore * innerFacet * 0.20;',
    '      float a = clamp(rimGlow * 0.28 + outerArc * 0.20 + brk * 0.18 + innerFacet * 0.20, 0.0, 1.0);',
    '      gl_FragColor = vec4(col, clamp(a * uAlpha * quadFade, 0.0, 1.0));',
    '    }',
    '  }',
    '}',
  ].join('\\n');

  const accentCol = new THREE.Color(TH.accentHex);
  const coreCol = new THREE.Color(TH.highlightHex);
  const signalCol = rgbTripletToColor(THREE, TH.signalRgb, TH.accentHex);
  const mkLocMat = (passVal, additive) => new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 1 },
      uKind: { value: 0 },
      uEntry: { value: 1 },
      uPass: { value: passVal },
      uAccent: { value: accentCol },
      uCore: { value: coreCol },
      uSignal: { value: signalCol },
    },
    vertexShader: locEmblemVert,
    fragmentShader: locEmblemFrag,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  const quadGeo = new THREE.PlaneGeometry(48, 48);
  const locBaseMat = mkLocMat(0.0, false);
  const locGlowMat = mkLocMat(1.0, true);
  const locBaseQuad = new THREE.Mesh(quadGeo, locBaseMat);
  const locGlowQuad = new THREE.Mesh(quadGeo, locGlowMat);
  locBaseQuad.renderOrder = 1;
  locGlowQuad.renderOrder = 2;
  const locBaseRoot = new THREE.Group();
  const locGlowRoot = new THREE.Group();
  locBaseRoot.add(locBaseQuad);
  locGlowRoot.add(locGlowQuad);
  baseGroup.add(locBaseRoot);
  glowGroup.add(locGlowRoot);
  locRig = { locBaseRoot, locGlowRoot, locBaseMat, locGlowMat };
});

const fontReady = document.fonts.load('700 28px VerifiedNotoSC').then(() => {
  lastLayoutSig = '';
  syncLocFrame();
});
let locWasActive = true;
let lastLocSub = null;
let lastLocText = null;
let lastBadgeOp = '';
let lastBadgeTf = '';
if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, ${W}, ${H});
window.film = {
  duration: TIMELINE_CFG.duration,
  width: ${W},
  height: ${H},
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t >= c.start - 1e-5 && t < c.end - 1e-5) { active = c; break; }
    }
    if (!active) {
      if (locWasActive) {
        locWasActive = false;
        lastBadgeOp = '0';
        badge.style.opacity = '0';
        badge.style.visibility = 'hidden';
        if (threeCtx) {
          if (locRig) { locRig.locBaseRoot.visible = locRig.locGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
      }
      return;
    }

    const lc = computeLifecycle(t, active.start, active.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: 0,
      collapseDur: T.collapseDurationSec,
      skipExpand: true,
      skipCollapse: true,
    });

    if (!lc.active) {
      if (locWasActive) {
        locWasActive = false;
        lastBadgeOp = '0';
        badge.style.opacity = '0';
        badge.style.visibility = 'hidden';
        if (threeCtx) {
          if (locRig) { locRig.locBaseRoot.visible = locRig.locGlowRoot.visible = false; }
          threeCtx.renderFrame(t, 0, []);
        }
      }
      return;
    }
    if (!locWasActive) badge.style.visibility = 'visible';
    locWasActive = true;

    const kind = inferLocKind(active.text, active.kind);
    const kindFloat = kind === 'time' ? 1.0 : (kind === 'person' ? 2.0 : 0.0);
    const cueSub = active.subLabel !== undefined ? active.subLabel : TIMELINE_CFG.subLabel;
    const resolvedSub = cueSub === null ? LOC_SUB_DEFAULTS[kind] : String(cueSub).trim();
    const resolvedText = active.text || '';

    if (resolvedSub !== lastLocSub || resolvedText !== lastLocText) {
      lastLocSub = resolvedSub;
      lastLocText = resolvedText;
      locSub.textContent = resolvedSub;
      locSub.style.display = resolvedSub ? '' : 'none';
      badge.classList.toggle('single-line', !resolvedSub);
      locText.textContent = resolvedText;
      syncLocFrame();
    }
    if (T.rimSweepIntensity > 0) {
      updateRimSweep(frameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.65);
    }

    // 2D fallback rotation when WebGL is unavailable or skipped in combined preview
    reticleOuter.style.transform = \`rotate(\${((t * 36) % 360).toFixed(1)}deg)\`;
    reticleInner.style.transform = \`rotate(\${((-(t * 64)) % 360).toFixed(1)}deg)\`;
    reticleCore.style.opacity = (0.72 + 0.28 * Math.sin(t * 4.2)).toFixed(2);

    // Clean unified 2D slide-in / fade-in and retract / dissolve exit (zero 3D rotateY/preserve-3d GPU MPO conflict!)
    const dtIn = t - active.start;
    const dtOut = active.end - t;
    const entryP = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.24));
    const inOp = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.20));
    const outDur = Math.min(T.collapseDurationSec, Math.max(0.14, (active.end - active.start) * 0.26));
    const outP = active.skipCollapse ? 0 : easeInCubic(clamp01((outDur - dtOut) / outDur));
    const cardOp = clamp01(inOp * (1 - outP));
    const shiftX = (active.skipExpand ? 0 : -(1 - entryP) * 22) - outP * 16;

    const nextBadgeOp = cardOp.toFixed(3);
    const nextBadgeTf = \`translate3d(\${shiftX.toFixed(1)}px, 0, 0)\`;
    if (nextBadgeOp !== lastBadgeOp) { lastBadgeOp = nextBadgeOp; badge.style.opacity = nextBadgeOp; }
    if (nextBadgeTf !== lastBadgeTf) { lastBadgeTf = nextBadgeTf; badge.style.transform = nextBadgeTf; }
    reticleSlot.style.opacity = '1';
    locCopy.style.opacity = '1';
    locCopy.style.transform = 'none';

    if (threeCtx && locRig) {
      const rx = cachedReticlePos.x + shiftX;
      const ry = cachedReticlePos.y;
      const pos = threeCtx.toWorld(rx, ry, 0);
      const vis = cardOp > 0.01;
      locRig.locBaseRoot.visible = vis;
      locRig.locGlowRoot.visible = vis;
      if (vis) {
        locRig.locBaseRoot.position.copy(pos);${clear ? "\n        const lock = active.skipExpand ? 1 : 1 - Math.pow(1 - clamp01(dtIn / .52), 2.15);" : ''}
        locRig.locGlowRoot.position.copy(pos);
        locRig.locBaseMat.uniforms.uTime.value = t;
        locRig.locBaseMat.uniforms.uAlpha.value = cardOp;
        locRig.locBaseMat.uniforms.uKind.value = kindFloat;
        locRig.locBaseMat.uniforms.uEntry.value = ${clear ? 'lock' : 'entryP'};
        locRig.locGlowMat.uniforms.uTime.value = t;
        locRig.locGlowMat.uniforms.uAlpha.value = cardOp;
        locRig.locGlowMat.uniforms.uKind.value = kindFloat;
        locRig.locGlowMat.uniforms.uEntry.value = ${clear ? 'lock' : 'entryP'};
      }
      threeCtx.renderFrame(t, 0, []);
    }${clear ? '\n    drawOptics(t, active, cueFX.state(t));' : ''}
  }
};
${clear ? 'const drawOptics = initClearOptics();\n' : ''}window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic lower-third dual-line clear-glass character introduction nameplate (`type: 'char_badge'`).
 * Replicates the approved `左右标签一览` clear-frosted double-line character plate (`name` + ice-cyan `role`,
 * `side: 'left' | 'right'`, default `y = 684` avoiding actor faces & bottom subtitle safe zone, dual-pass real frosted glass).
 */
export function renderCharBadgePage(cfg = {}) {
  const { W, H, isVertical } = resolveHudViewport(cfg);
  const clear = clearHud(cfg, W, H, false);
  const charBadgeBaseTuning = {
    glowIntensity: 1.18,
    backdropBlurPx: 10,
    plateBgAlpha: 0.54,
    edgeHairlineAlpha: 0.92,
    perspectivePx: 1400,
    tiltYDeg: 0,
    tiltXDeg: 0,
    floatAmpPx: 0,
    chromaOffsetPx: 0,
    rimSweepPeriodSec: 4.0,
    rimSweepIntensity: 0.28,
    particleDensity: 0,
    collapseDurationSec: 0.28,
  };
  const tuning = resolveHudTuning({ ...charBadgeBaseTuning, ...(clear && CLEAR_TUNING), ...(cfg.tuning || {}) });
  const theme = resolveHudTheme(cfg.theme, 'glacial');
  const defaultSide = String(cfg.side || 'left').trim().toLowerCase() === 'right' ? 'right' : 'left';
  const defaultY = Number.isFinite(Number(cfg.y))
    ? Math.max(40, Math.min(H - 120, Math.round(Number(cfg.y))))
    : (isVertical ? Math.round(H * 0.67) : 684);
  const defaultMarginX = Number.isFinite(Number(cfg.marginX ?? cfg.x))
    ? Math.max(24, Math.round(Number(cfg.marginX ?? cfg.x)))
    : (isVertical ? 42 : 82);

  const normalizeCue = (c) => {
    const rawName = String(c?.name ?? '').trim();
    const rawRole = String(c?.role ?? c?.title ?? c?.subLabel ?? '').trim();
    const rawText = String(c?.text ?? '').trim();
    let name = rawName;
    let role = rawRole;
    if (!name && rawText) {
      const parts = rawText.split(/\s*[｜|／/]\s*|\s+·\s+/u).map(s => s.trim()).filter(Boolean);
      name = parts[0] || rawText;
      if (!role && parts.length > 1) role = parts.slice(1).join(' · ');
    }
    const side = String(c?.side || defaultSide).trim().toLowerCase() === 'right' ? 'right' : 'left';
    const y = Number.isFinite(Number(c?.y)) ? Math.max(40, Math.min(H - 120, Math.round(Number(c.y)))) : defaultY;
    const marginX = Number.isFinite(Number(c?.marginX ?? c?.x)) ? Math.max(24, Math.round(Number(c.marginX ?? c.x))) : defaultMarginX;
    return {
      ...c,
      name,
      role,
      side,
      y,
      marginX,
    };
  };

  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    defaultSide,
    defaultY,
    defaultMarginX,
    cues: Array.isArray(cfg.cues) ? cfg.cues.map(normalizeCue) : [],
    tuning,
    theme,
    ...clear?.data,
  };

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${clear?.meta ?? ''}<style>${buildThemeCssVars(theme, tuning)}${buildSharedStyleHead(W, H)}
html[data-pass="combined"] .plate-bg {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-pass="combined"] .glow-only,
html[data-pass="combined"] #fxGlowCanvas {
  mix-blend-mode: normal !important;
}
.char-stage {
  position: fixed;
  top: ${defaultY}px;
  left: ${defaultMarginX}px;
  z-index: 14;
  pointer-events: none;
}
.char-stage.side-right {
  left: auto;
  right: ${defaultMarginX}px;
}
.char-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 16px;
  min-width: 320px;
  min-height: 92px;
  padding: 13px 46px 15px 20px;
  transform-origin: left center;
  will-change: transform, opacity;
  opacity: 0;
}
.char-stage.side-right .char-badge {
  flex-direction: row-reverse;
  padding: 13px 20px 15px 46px;
  transform-origin: right center;
}
.char-badge .plate-bg {
  clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 12px 100%, 0 calc(100% - 12px));
  background:
    linear-gradient(118deg, transparent 8%, rgba(196, 250, 255, 0.095) 26%, rgba(214, 252, 255, 0.028) 44%, transparent 60%),
    linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.64) 0%, rgba(${theme.plateMidRgb}, 0.50) 74%, rgba(${theme.plateDeepRgb}, 0.20) 92%, transparent 100%);
  box-shadow: inset 0 1px 0 rgba(202, 250, 255, 0.18), inset 0 -1px 0 rgba(2, 18, 34, 0.34);
  mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
}
.char-stage.side-right .char-badge .plate-bg {
  clip-path: polygon(14px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 14px);
  background:
    linear-gradient(242deg, transparent 8%, rgba(196, 250, 255, 0.095) 26%, rgba(214, 252, 255, 0.028) 44%, transparent 60%),
    linear-gradient(270deg, rgba(${theme.plateTopRgb}, 0.64) 0%, rgba(${theme.plateMidRgb}, 0.50) 74%, rgba(${theme.plateDeepRgb}, 0.20) 92%, transparent 100%);
  mask-image: linear-gradient(270deg, #000 0%, #000 84%, transparent 100%);
  -webkit-mask-image: linear-gradient(270deg, #000 0%, #000 84%, transparent 100%);
}
.char-emblem-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.char-stage.side-right .char-emblem-wrap {
  flex-direction: row-reverse;
}
.char-pillar {
  width: 3px;
  height: 50px;
  border-radius: 2px;
  background: linear-gradient(180deg, rgba(224, 253, 255, 0.96), rgba(${theme.accentRgb}, 0.85) 55%, rgba(${theme.glowOuterRgb}, 0.25));
  box-shadow: 0 0 8px rgba(${theme.accentRgb}, 0.62);
}
.char-emblem {
  width: 44px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.char-copy {
  display: inline-flex;
  flex-direction: column;
  gap: 5px;
  min-width: 180px;
}
.char-stage.side-right .char-copy {
  align-items: flex-end;
  text-align: right;
}
.char-name-row {
  display: inline-flex;
  align-items: baseline;
  gap: 10px;
}
.char-stage.side-right .char-name-row {
  flex-direction: row-reverse;
}
.char-name {
  color: rgba(247, 254, 255, var(--hud-primary-alpha));
  font-size: 33px;
  font-weight: 900;
  letter-spacing: 0.10em;
  line-height: 1.12;
  white-space: nowrap;
  text-shadow:
    0 0 11px rgba(var(--glow-outer-rgb), 0.30),
    0 2px 7px rgba(0, 6, 14, 0.96);
}
.char-ticks {
  display: inline-flex;
  gap: 3px;
  opacity: 0.76;
}
.char-ticks i {
  display: inline-block;
  width: 4px;
  height: 9px;
  transform: skewX(-20deg);
  background: rgba(${theme.accentRgb}, 0.85);
}
.char-ticks i:nth-child(2) { opacity: 0.58; }
.char-ticks i:nth-child(3) { opacity: 0.32; }
.char-rule {
  position: relative;
  width: 100%;
  height: 1.5px;
  background: linear-gradient(90deg, rgba(${theme.glowCoreRgb}, 0.88) 0%, rgba(${theme.accentRgb}, 0.42) 68%, transparent 100%);
}
.char-stage.side-right .char-rule {
  background: linear-gradient(270deg, rgba(${theme.glowCoreRgb}, 0.88) 0%, rgba(${theme.accentRgb}, 0.42) 68%, transparent 100%);
}
.char-role {
  color: rgba(168, 240, 255, 0.94);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.11em;
  line-height: 1.18;
  white-space: nowrap;
  text-shadow: 0 1.5px 5px rgba(0, 6, 14, 0.94);
}
${clear?.css ?? ''}
.char-badge .plate-bg {
  clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 12px 100%, 0 calc(100% - 12px));
  mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 84%, transparent 100%);
}
.char-stage.side-right .char-badge .plate-bg {
  clip-path: polygon(14px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 14px);
  mask-image: linear-gradient(270deg, #000 0%, #000 84%, transparent 100%);
  -webkit-mask-image: linear-gradient(270deg, #000 0%, #000 84%, transparent 100%);
}
.char-badge .plate-bg canvas.lens {
  display: none !important;
}</style>
</head>
<body>
<div id="charStage" class="char-stage">
  <div id="charBadge" class="char-badge holo-plate holo-plate-surface">
    <div class="plate-bg abs-layer base-only"></div>
    <svg id="charFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
    <span class="char-emblem-wrap">
      <span class="char-pillar base-box-hide"></span>
      <span class="char-emblem">
        <svg class="base-box-hide" width="44" height="44" viewBox="0 0 44 44" fill="none">
          <g id="charRingOuter" style="transform-origin:22px 22px;">
            <polygon points="22,4 37.6,13 37.6,31 22,40 6.4,31 6.4,13" stroke="rgba(${theme.accentRgb},0.82)" stroke-width="1.35" stroke-dasharray="12 4"/>
          </g>
          <g id="charRingInner" style="transform-origin:22px 22px;">
            <circle cx="22" cy="22" r="11.5" stroke="rgba(${theme.signalRgb},0.92)" stroke-width="1.5" stroke-dasharray="18 7"/>
          </g>
          <polygon id="charCore" points="22,15.5 28.5,22 22,28.5 15.5,22" fill="rgba(230,253,255,0.92)" stroke="rgba(${theme.glowCoreRgb},0.95)" stroke-width="1"/>
        </svg>
      </span>
    </span>
    <span id="charCopy" class="char-copy">
      <span class="char-name-row">
        <span id="charName" class="char-name base-text-hide"></span>
        <span class="char-ticks base-only"><i></i><i></i><i></i></span>
      </span>
      <span class="char-rule base-box-hide"></span>
      <span id="charRole" class="char-role base-only"></span>
    </span>
  </div>
</div>
<canvas id="fxGlowCanvas" width="${W}" height="${H}"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;${clear?.runtime ?? ''}
const stage = document.getElementById('charStage');
const badge = document.getElementById('charBadge');
const frameSvg = document.getElementById('charFrameSvg');
const ringOuter = document.getElementById('charRingOuter');
const ringInner = document.getElementById('charRingInner');
const coreDiamond = document.getElementById('charCore');
const charNameEl = document.getElementById('charName');
const charRoleEl = document.getElementById('charRole');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');

let lastLayoutSig = '';
function syncCharFrame() {
  const isRight = stage.classList.contains('side-right');
  const sig = \`\${badge.offsetWidth}x\${badge.offsetHeight}:\${isRight ? 'R' : 'L'}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncBroadcastFrame(badge, frameSvg, {
    id: 'charf',
    slantSide: isRight ? 'left' : 'right',
    chromaPx: T.chromaOffsetPx,
    glowIntensity: T.glowIntensity,
    edgeOp: T.edgeHairlineAlpha,
    secOp: T.secondaryInkAlpha,
    accentRgb: TH.accentRgb,
    glowCoreRgb: TH.glowCoreRgb,
    glowOuterRgb: TH.glowOuterRgb,
    chromaRedRgb: TH.chromaRedRgb,
    chromaBlueRgb: TH.chromaBlueRgb,
    signalRgb: TH.signalRgb,
  });
}

const fontReady = document.fonts.load('900 33px VerifiedNotoSC').then(() => {
  lastLayoutSig = '';
  syncCharFrame();
});

let wasActive = true;
let lastSig = '';
let lastOp = '';
let lastTf = '';
if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, ${W}, ${H});

window.film = {
  duration: TIMELINE_CFG.duration,
  width: ${W},
  height: ${H},
  ready: fontReady,
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t >= c.start - 1e-5 && t < c.end - 1e-5) { active = c; break; }
    }
    if (!active) {
      if (wasActive) {
        wasActive = false;
        lastOp = '0';
        badge.style.opacity = '0';
        badge.style.visibility = 'hidden';
      }
      return;
    }
    if (!wasActive) badge.style.visibility = 'visible';
    wasActive = true;

    const side = active.side === 'right' ? 'right' : 'left';
    const cueY = Number.isFinite(Number(active.y)) ? Number(active.y) : TIMELINE_CFG.defaultY;
    const cueMx = Number.isFinite(Number(active.marginX)) ? Number(active.marginX) : TIMELINE_CFG.defaultMarginX;
    const curSig = \`\${side}|\${cueY}|\${cueMx}|\${active.name || ''}|\${active.role || ''}\`;
    if (curSig !== lastSig) {
      lastSig = curSig;
      stage.classList.toggle('side-right', side === 'right');
      stage.style.top = \`\${cueY}px\`;
      if (side === 'right') {
        stage.style.left = 'auto';
        stage.style.right = \`\${cueMx}px\`;
      } else {
        stage.style.right = 'auto';
        stage.style.left = \`\${cueMx}px\`;
      }
      charNameEl.textContent = active.name || '';
      charRoleEl.textContent = active.role || '';
      charRoleEl.style.display = active.role ? '' : 'none';
      lastLayoutSig = '';
      syncCharFrame();
    }

    if (T.rimSweepIntensity > 0) {
      updateRimSweep(frameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.68);
    }
    ringOuter.style.transform = \`rotate(\${((t * 28) % 360).toFixed(1)}deg)\`;
    ringInner.style.transform = \`rotate(\${((-(t * 52)) % 360).toFixed(1)}deg)\`;
    coreDiamond.style.opacity = (0.76 + 0.24 * Math.sin(t * 4.4)).toFixed(2);

    const dtIn = Math.max(0, t - active.start);
    const dtOut = Math.max(0, active.end - t);
    // 保留定版前 12 帧展开与主副字错峰出现节奏，收尾 8 帧干净收拢
    const entryP = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.46));
    const roleP = active.skipExpand ? 1 : easeDamped(clamp01((dtIn - 0.09) / 0.38));
    const inOp = active.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.24));
    const outDur = Math.min(T.collapseDurationSec, Math.max(0.16, (active.end - active.start) * 0.22));
    const outP = active.skipCollapse ? 0 : easeInCubic(clamp01((outDur - dtOut) / outDur));
    const cardOp = clamp01(inOp * (1 - outP));
    const dir = side === 'right' ? 1 : -1;
    const shiftX = dir * ((active.skipExpand ? 0 : (1 - entryP) * 26) + outP * 18);

    const nextOp = cardOp.toFixed(3);
    const nextTf = \`translate3d(\${shiftX.toFixed(1)}px, 0, 0)\`;
    if (nextOp !== lastOp) { lastOp = nextOp; badge.style.opacity = nextOp; }
    if (nextTf !== lastTf) { lastTf = nextTf; badge.style.transform = nextTf; }
    charRoleEl.style.opacity = (roleP * (1 - outP)).toFixed(3);${clear ? '\n    drawOptics(t, active, cueFX.state(t));' : ''}
  }
};
${clear ? 'const drawOptics = initClearOptics();\n' : ''}window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic 2.5D static-image Ken Burns + glacial optical bokeh particle salvage overlay.
 */
export function renderParallax25dPage(cfg) {
  const { W, H } = resolveHudViewport(cfg);
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'glacial');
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
<link rel="modulepreload" href="vendor/three.module.js">
${preloadTags}
<style>${buildThemeCssVars(theme, tuning)}${buildSharedStyleHead(W, H)}
#stage { position: fixed; inset: 0; width: ${W}px; height: ${H}px; overflow: hidden; opacity: 0; }
#bgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; }
#fgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; display: none; }
#dust { position: absolute; inset: 0; width: ${W}px; height: ${H}px; pointer-events: none; mix-blend-mode: screen; }
</style>
</head>
<body>
<div id="stage">
  <img id="bgImg" alt="" />
  <img id="fgImg" alt="" />
  <canvas id="threeFxCanvas" width="${W}" height="${H}"></canvas>
  <canvas id="dust" width="${W}" height="${H}"></canvas>
</div>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;
const stage = document.getElementById('stage');
const bgImg = document.getElementById('bgImg');
const fgImg = document.getElementById('fgImg');
const canvas = document.getElementById('dust');
const ctx = canvas.getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

const rng = makeRng(T.particleSeed + 707);
const moteCount = Math.round(T.parallaxMoteCount * Math.max(0, T.particleDensity));
const MOTES = Array.from({ length: moteCount }, () => {
  const depth = rng();
  return {
    x0: rng() * ${W},
    y0: rng() * ${H},
    vx: 6 + depth * 18,
    vy: -(10 + depth * 22),
    swayAmp: 6 + depth * 15,
    swayFreq: 0.45 + rng() * 0.9,
    phase: rng() * Math.PI * 2,
    r: 1.1 + depth * 3.0,
    a: Math.min(0.62, (0.15 + depth * 0.24) * T.glowIntensity),
    warm: rng() < 0.26,
  };
});

let threeCtx = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed + 707,
  density: T.particleDensity * 1.15,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  altRgb: '216, 250, 255',
  zones: [{ x: 0, y: 0, w: ${W}, h: ${H} }],
  pass: 'combined',
}).then(eng => { threeCtx = eng; });

const preloadCuesReady = Promise.all(
  [...new Set((TIMELINE_CFG.cues || []).flatMap(c => [c.bgSrc, c.fgSrc]).filter(Boolean))].map(src =>
    new Promise(resolve => {
      const img = new Image();
      img.onload = () => (typeof img.decode === 'function' ? img.decode().catch(() => {}).finally(resolve) : resolve());
      img.onerror = () => resolve();
      img.src = src;
    })
  )
);

window.film = {
  duration: TIMELINE_CFG.duration,
  width: ${W},
  height: ${H},
  ready: Promise.all([threeReady, preloadCuesReady]),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t >= c.start && t <= c.end) { active = c; break; }
    }
    if (!active) {
      stage.style.opacity = '0';
      if (threeCtx) threeCtx.renderFrame(t, 0, []);
      return;
    }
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

    if (threeCtx) {
      threeCtx.renderFrame(t, active.particles !== false && T.glowIntensity > 0 ? 1 : 0, []);
      ctx.clearRect(0, 0, ${W}, ${H});
    } else {
      ctx.clearRect(0, 0, ${W}, ${H});
      if (active.particles !== false && T.glowIntensity > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const m of MOTES) {
          const x = ((m.x0 + m.vx * t + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp) % ${W} + ${W}) % ${W};
          const y = ((m.y0 + m.vy * t) % ${H} + ${H}) % ${H};
          const shimmer = 0.62 + 0.38 * Math.sin(t * 2.1 + m.phase);
          const edgeY = Math.min(1, Math.min(y, ${H} - y) / 80);
          drawOpticalMote(ctx, x, y, m.r, m.warm ? '148, 228, 255' : TH.particleRgb, m.a * shimmer * edgeY);
        }
        ctx.restore();
      }
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

// Deterministic PRNG for clean filtered noise transients in procedural cinema UI SFX
function makeSfxRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/**
 * Synthesize cinema-grade 48kHz stereo crystalline hologram UI sound effects
 * (multi-harmonic glass resonance + pneumatic sub-thump + filtered air transient + stereo Haas spread).
 */
export function ensureDefaultUiSfxWav(outPath, kind = 'hud_open') {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 44) return outPath;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const sr = 48000;
  const durMap = {
    hud_open: 0.42,
    sys_chime: 0.38,
    sys_warn: 0.48,
    danmaku_ding: 0.24,
  };
  const dur = durMap[kind] || 0.42;
  const frames = Math.round(sr * dur);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const rng = makeSfxRng(kind === 'sys_warn' ? 9103 : (kind === 'sys_chime' ? 7301 : 4201));

  // Helper: add stereo crystalline harmonic partial with soft attack & exponential tail
  const addTone = ({ startSec = 0, freq0, freq1 = freq0, amp, attack = 0.004, decay = 12, pan = 0 }) => {
    const gL = Math.cos((pan + 1) * Math.PI * 0.25);
    const gR = Math.sin((pan + 1) * Math.PI * 0.25);
    const startIdx = Math.max(0, Math.round(startSec * sr));
    let phase = 0;
    for (let i = startIdx; i < frames; i++) {
      const dt = (i - startIdx) / sr;
      const env = Math.min(1, dt / Math.max(0.001, attack)) * Math.exp(-dt * decay);
      if (env < 1e-4 && dt > attack) break;
      const glide = Math.min(1, dt / 0.16);
      const f = freq0 + (freq1 - freq0) * (1 - Math.exp(-glide * 5));
      phase += (2 * Math.PI * f) / sr;
      const s = Math.sin(phase) * env * amp;
      left[i] += s * gL;
      right[i] += s * gR;
    }
  };

  // Helper: add softly band-shaped filtered air/glass micro-transient
  const addAirBurst = ({ startSec = 0, amp, attack = 0.003, decay = 42, hpAlpha = 0.85, lpAlpha = 0.28 }) => {
    const startIdx = Math.max(0, Math.round(startSec * sr));
    let prevIn = 0;
    let hp = 0;
    let lp = 0;
    for (let i = startIdx; i < frames; i++) {
      const dt = (i - startIdx) / sr;
      const env = Math.min(1, dt / Math.max(0.001, attack)) * Math.exp(-dt * decay);
      if (env < 1e-4 && dt > attack) break;
      const n = rng();
      hp = hpAlpha * (hp + n - prevIn);
      prevIn = n;
      lp = lp + lpAlpha * (hp - lp);
      const s = lp * env * amp;
      left[i] += s * 0.92;
      right[i] += s * 1.04;
    }
  };

  if (kind === 'hud_open') {
    // Pneumatic sub-thump + delicate glass click + ethereal major-9th crystalline shimmer
    addTone({ startSec: 0.0, freq0: 112, freq1: 68, amp: 0.22, attack: 0.005, decay: 16, pan: 0 });
    addAirBurst({ startSec: 0.0, amp: 0.18, attack: 0.004, decay: 36, hpAlpha: 0.92, lpAlpha: 0.35 });
    addTone({ startSec: 0.006, freq0: 880, freq1: 880, amp: 0.14, attack: 0.004, decay: 11, pan: -0.22 });
    addTone({ startSec: 0.022, freq0: 1318.5, freq1: 1318.5, amp: 0.12, attack: 0.005, decay: 10, pan: 0.22 });
    addTone({ startSec: 0.044, freq0: 1975.5, freq1: 1975.5, amp: 0.085, attack: 0.006, decay: 9.5, pan: -0.14 });
    addTone({ startSec: 0.056, freq0: 2637, freq1: 2637, amp: 0.045, attack: 0.008, decay: 11, pan: 0.18 });
  } else if (kind === 'sys_chime') {
    // Crisp ascending fifth crystalline confirmation (C6 -> G6)
    addAirBurst({ startSec: 0.0, amp: 0.12, attack: 0.002, decay: 55, hpAlpha: 0.94, lpAlpha: 0.38 });
    addTone({ startSec: 0.0, freq0: 1046.5, freq1: 1046.5, amp: 0.16, attack: 0.003, decay: 14, pan: -0.18 });
    addTone({ startSec: 0.0, freq0: 2093, freq1: 2093, amp: 0.055, attack: 0.003, decay: 18, pan: -0.18 });
    addTone({ startSec: 0.054, freq0: 1568, freq1: 1568, amp: 0.17, attack: 0.004, decay: 10.5, pan: 0.20 });
    addTone({ startSec: 0.054, freq0: 3136, freq1: 3136, amp: 0.045, attack: 0.004, decay: 15, pan: 0.20 });
  } else if (kind === 'sys_warn') {
    // Cinema-grade deep tactical dual-pulse alert (warm rounded sub + subtle radar ping, zero harsh buzz)
    for (const offset of [0.0, 0.168]) {
      addTone({ startSec: offset, freq0: 138, freq1: 118, amp: 0.24, attack: 0.006, decay: 15, pan: 0 });
      addTone({ startSec: offset, freq0: 276, freq1: 258, amp: 0.13, attack: 0.005, decay: 16, pan: -0.15 });
      addTone({ startSec: offset, freq0: 414, freq1: 392, amp: 0.065, attack: 0.004, decay: 19, pan: 0.15 });
      addTone({ startSec: offset + 0.004, freq0: 1396, freq1: 1396, amp: 0.048, attack: 0.003, decay: 26, pan: 0.12 });
      addAirBurst({ startSec: offset, amp: 0.10, attack: 0.003, decay: 44, hpAlpha: 0.88, lpAlpha: 0.24 });
    }
  } else {
    // Whisper-soft crystalline bubble chime for VIP danmaku
    addAirBurst({ startSec: 0.0, amp: 0.09, attack: 0.002, decay: 64, hpAlpha: 0.95, lpAlpha: 0.40 });
    addTone({ startSec: 0.0, freq0: 1318.5, freq1: 1318.5, amp: 0.14, attack: 0.003, decay: 18, pan: -0.16 });
    addTone({ startSec: 0.022, freq0: 1975.5, freq1: 1975.5, amp: 0.11, attack: 0.004, decay: 16, pan: 0.18 });
  }

  // Gentle soft-clipping headroom safety + 10ms tail fade-out (zero click, target peak ~ -7 dBFS)
  const fadeOutSamples = Math.min(frames, Math.round(sr * 0.015));
  const dataBytes = frames * 4;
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
    const tail = i >= frames - fadeOutSamples ? (frames - i) / fadeOutSamples : 1;
    const sL = Math.tanh(left[i] * 1.15) * 0.44 * tail;
    const sR = Math.tanh(right[i] * 1.15) * 0.44 * tail;
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sL * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sR * 32767))), 44 + i * 4 + 2);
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
    if (ov.muteDefaultSfx === true) continue;
    if (ov.type === 'live_hud') {
      for (const w of ov.windows || []) {
        if (w.muteDefaultSfx === true) continue;
        if (!w.skipExpand && Number.isFinite(w.start)) {
          cues.push({
            id: `ui_hud_open_${cues.length + 1}`,
            kind: 'hud_open',
            src: w.openSfx || ov.openSfx || null,
            at: Number(w.start),
            volume: 0.42,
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
              volume: 0.34,
            });
          }
        }
      }
    } else if (ov.type === 'sys_bar') {
      for (const c of ov.cues || []) {
        if (c.muteDefaultSfx === true) continue;
        if (Number.isFinite(c.start)) {
          const isWarn = c.variant === 'warn';
          cues.push({
            id: `ui_sys_${cues.length + 1}`,
            kind: isWarn ? 'sys_warn' : 'sys_chime',
            src: c.sfx || ov.sfx || null,
            at: Number(c.start),
            volume: isWarn ? 0.46 : 0.40,
          });
        }
      }
    } else if (ov.type === 'char_badge') {
      for (const c of ov.cues || []) {
        if (c.muteDefaultSfx === true) continue;
        const explicitSfx = c.sfx || ov.sfx || null;
        if (explicitSfx && Number.isFinite(c.start)) {
          cues.push({
            id: `ui_char_${cues.length + 1}`,
            kind: 'hud_open',
            src: explicitSfx,
            at: Number(c.start),
            volume: Number.isFinite(Number(c.sfxVolume ?? ov.sfxVolume)) ? Number(c.sfxVolume ?? ov.sfxVolume) : 0.34,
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

function escapeHtmlText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
